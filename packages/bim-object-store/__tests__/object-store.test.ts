/**
 * @jest-environment node
 */
// SPDX-License-Identifier: Apache-2.0
import fs, { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { diskFileUrl, diskObjectStore } from "../src/disk";
import { memoryObjectStore } from "../src/memory";
import { isObjectKey, parseObjectKey } from "../src/object-key";
import { ok, valueOrThrow } from "../src/result";
import { scopedObjectStore } from "../src/scoped";
import { describeObjectStore } from "./contract";

const bytes = (text: string) => new TextEncoder().encode(text);
const text = (data: Uint8Array | null) => (data ? new TextDecoder().decode(data) : null);

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "object-store-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("object keys", () => {
  it.each(["x".repeat(1024), "é".repeat(512), "a", "a/b.pdf", ".model-files-backfilled-v1", "alex/sets/projects/p/building-model/x.json"])("accepts %p", (key) => {
    expect(isObjectKey(key)).toBe(true);
    expect(parseObjectKey(key)).toEqual(ok(key));
  });
  it.each(["", "/a", "a/", "a//b", "../a", "a/../b", "a/./b", ".", "..", "a\\b", "a\u0000b", "a\nb", "x".repeat(1025), "é".repeat(513), "a\uD800", "a\uDBFF/b"])("refuses %p, saying why", (key) => {
    expect(isObjectKey(key)).toBe(false);
    const parsed = parseObjectKey(key);
    expect(!parsed.ok && parsed.error._tag === "InvalidObjectKey" && parsed.error.message.startsWith(`"${key}" can't be a stored file's name: `)).toBe(true);
  });
});

describeObjectStore("memory", () => memoryObjectStore());
describeObjectStore("disk", () => diskObjectStore(path.join(dir, "store")));
describeObjectStore("disk without hard links", () => diskObjectStore(path.join(dir, "store"), {
  link: async () => {
    throw Object.assign(new Error("hard links are not supported here"), { code: "EPERM" });
  },
}));
describeObjectStore("scoped", () => scopedObjectStore(memoryObjectStore(), valueOrThrow(parseObjectKey("people/alex"))));

describe("memory store", () => {
  it("pages past an object and a folder of the same name without losing either", async () => {
    // A bucket can hold the key "a" and keys under "a/"; a disk can't.
    const store = memoryObjectStore();
    await store.put("a", bytes("1"));
    await store.put("a/child", bytes("2"));
    const first = valueOrThrow(await store.list("", { limit: 1 }));
    const second = valueOrThrow(await store.list("", { limit: 1, cursor: first.nextCursor }));
    expect([first.objects.map((o) => o.key), first.folders, second.objects, second.folders, second.nextCursor]).toEqual([["a"], [], [], ["a"], undefined]);
  });

  it("keeps its own copy of the bytes it is given", async () => {
    const store = memoryObjectStore();
    const given = Buffer.from("before");
    await store.put("k", given);
    given.write("AFTER!");
    expect(text(valueOrThrow(await store.getBytes("k")))).toBe("before");
  });
});

describe("scoped store", () => {
  it("keeps keys relative to its folder and can't reach outside it", async () => {
    const whole = memoryObjectStore();
    await whole.put("other/secret.txt", bytes("no"));
    const alex = scopedObjectStore(whole, valueOrThrow(parseObjectKey("alex/sets")));
    await alex.put("a/b.pdf", bytes("pdf"));
    expect(text(valueOrThrow(await whole.getBytes("alex/sets/a/b.pdf")))).toBe("pdf");
    expect(valueOrThrow(await alex.head("a/b.pdf"))).toEqual(expect.objectContaining({ key: "a/b.pdf", sizeBytes: 3 }));
    expect(valueOrThrow(await alex.list("a")).objects.map((o) => [o.key, o.name])).toEqual([["a/b.pdf", "b.pdf"]]);
    expect(valueOrThrow(await alex.list("")).folders).toEqual(["a"]);
    expect(await alex.getBytes("../../other/secret.txt")).toEqual({ ok: false, error: expect.objectContaining({ _tag: "InvalidObjectKey" }) });
    await alex.deletePrefix("a");
    expect(whole.size).toBe(1);
    expect(alex.signReadUrl).toBeUndefined();
  });

  it("names the caller's key in failures, and says when the folder makes a key too long", async () => {
    const view = scopedObjectStore(diskObjectStore(path.join(dir, "store")), valueOrThrow(parseObjectKey("audit/view")));
    expect(await view.head(".partial-probe")).toEqual({ ok: false, error: expect.objectContaining({ _tag: "InvalidObjectKey", key: ".partial-probe" }) });
    // Short segments, so the disk's own limit on one name (255 bytes) isn't what refuses it.
    const segments = Array.from({ length: 10 }, () => "k".repeat(100)).join("/");
    const long = `${segments}/abcd`;
    const refused = await view.put(long, bytes("x"));
    expect(!refused.ok && [refused.error.key, refused.error.message]).toEqual([long, expect.stringContaining(`inside "audit/view" it is longer than 1024 bytes`)]);
    expect(await view.put(`${segments}/abc`, bytes("x"))).toEqual(ok({ existed: false }));
  });
});

describe("disk store", () => {
  it("keeps files at their key's path, and never lists or accepts a write in progress", async () => {
    const root = path.join(dir, "store");
    const store = diskObjectStore(root);
    await store.put("a/b.txt", bytes("x"));
    expect(diskFileUrl(root, "a/b.txt")).toEqual(ok(pathToFileURL(path.join(root, "a", "b.txt")).href));
    expect(await readdir(path.join(root, "a"))).toEqual(["b.txt"]);
    await writeFile(path.join(root, "a", ".partial-left-by-a-crash"), "half");
    expect(valueOrThrow(await store.list("a")).objects.map((o) => o.name)).toEqual(["b.txt"]);
    for (const key of [".partial-x", "a/.partial-x", ".partial/x"]) {
      const refused = await store.put(key, bytes("x"));
      expect(!refused.ok && refused.error.message).toMatch(/kept for writes in progress/);
    }
    expect((await store.list(".partial-x")).ok).toBe(false);
    expect(diskFileUrl(root, "../x").ok).toBe(false);
  });

  it("reports a streamed write that fails as a value and leaves nothing under the key", async () => {
    const store = diskObjectStore(path.join(dir, "store"));
    const failing = new ReadableStream<Uint8Array>({
      pull(c) {
        c.enqueue(bytes("part"));
        c.error(new Error("connection dropped"));
      },
    });
    const result = await store.put("half.bin", failing);
    expect(result).toEqual({ ok: false, error: expect.objectContaining({ _tag: "ObjectStoreUnavailable", operation: "put", key: "half.bin", backend: "disk" }) });
    expect(!result.ok && result.error.cause).toEqual(new Error("connection dropped"));
    expect(await store.head("half.bin")).toEqual(ok(null));
    expect(await readdir(path.join(dir, "store"))).toEqual([]);
  });

  it("reports a filesystem failure as a value naming the operation and the error code", async () => {
    const root = path.join(dir, "store");
    await mkdir(root, { recursive: true });
    await writeFile(path.join(root, "a"), "a file where a folder is needed");
    const store = diskObjectStore(root);
    const result = await store.put("a/b.txt", bytes("x"));
    expect(result).toEqual({ ok: false, error: expect.objectContaining({ _tag: "ObjectStoreUnavailable", operation: "put", detail: "the disk answered EEXIST" }) });
  });

  it("reads files that were already on disk", async () => {
    const root = path.join(dir, "store");
    await mkdir(path.join(root, "old"), { recursive: true });
    await writeFile(path.join(root, "old", "set.pdf"), "pdf");
    const store = diskObjectStore(root);
    expect(text(valueOrThrow(await store.getBytes("old/set.pdf")))).toBe("pdf");
    expect(valueOrThrow(await store.list("old")).objects.map((o) => o.name)).toEqual(["set.pdf"]);
  });

  it("leaves nothing under the key when publishing without hard links fails", async () => {
    const root = path.join(dir, "store");
    const store = diskObjectStore(root, {
      // No hard links, and the staged file is gone before it can be moved into place.
      link: async (staged) => {
        await rm(staged);
        throw Object.assign(new Error("hard links are not supported here"), { code: "EPERM" });
      },
    });
    const result = await store.put("once.txt", bytes("first"), { ifAbsent: true });
    expect(result).toEqual({ ok: false, error: expect.objectContaining({ _tag: "ObjectStoreUnavailable", operation: "put", detail: "the disk answered ENOENT" }) });
    expect(await readdir(root)).toEqual([]);
    expect(await store.put("once.txt", bytes("second"), { ifAbsent: true })).toEqual({ ok: false, error: expect.objectContaining({ _tag: "ObjectStoreUnavailable" }) });
  });

  it("follows no symbolic link below its folder, and leaves links out of listings", async () => {
    const root = path.join(dir, "store");
    const outside = path.join(dir, "outside");
    await mkdir(outside, { recursive: true });
    await writeFile(path.join(outside, "secret.txt"), "secret");
    const store = diskObjectStore(root);
    await store.put("alex/own.txt", bytes("alex"));
    await store.put("sam/private.txt", bytes("sam"));
    await symlink(outside, path.join(root, "away"));
    await symlink(path.join(outside, "secret.txt"), path.join(root, "secret.txt"));
    // A link that stays inside the folder is refused too: it could cross from one person's folder to another's.
    await symlink(path.join(root, "sam"), path.join(root, "alex", "sam"));
    const refused = { ok: false, error: expect.objectContaining({ _tag: "ObjectStoreUnavailable", detail: "the path passes through a symbolic link, which the store doesn't follow" }) };
    expect(await store.getBytes("away/secret.txt")).toEqual(refused);
    expect(await store.get("secret.txt")).toEqual(refused);
    expect(await store.head("away/secret.txt")).toEqual(refused);
    expect(await store.put("away/new.txt", bytes("x"))).toEqual(refused);
    expect(await store.list("away")).toEqual(refused);
    expect(await store.delete("secret.txt")).toEqual(refused);
    expect(await store.deletePrefix("away")).toEqual(refused);
    const alex = scopedObjectStore(store, valueOrThrow(parseObjectKey("alex")));
    expect(await alex.getBytes("sam/private.txt")).toEqual(refused);
    expect(valueOrThrow(await alex.list("")).folders).toEqual([]);
    expect(await readdir(outside)).toEqual(["secret.txt"]);
    expect(valueOrThrow(await store.list("")).folders).toEqual(["alex", "sam"]);
    expect(valueOrThrow(await store.list("")).objects).toEqual([]);
  });

  it("can distinguish a missing key from a malformed path before a fallback read", async () => {
    const regular = diskObjectStore(dir);
    const strict = diskObjectStore(dir, { rejectNonFileReads: true });
    await mkdir(path.join(dir, "folder"));
    await writeFile(path.join(dir, "file"), "bytes");
    for (const operation of ["head", "get", "getBytes"] as const) {
      expect(await strict[operation]("missing/child")).toEqual(ok(null));
      for (const key of ["folder", "file/child"]) {
        expect(await regular[operation](key)).toEqual(ok(null));
        expect(await strict[operation](key)).toMatchObject({ ok: false, error: { _tag: "ObjectStoreUnavailable", key } });
      }
    }
  });

  it("stops strict reads at a regular file before looking up its child", async () => {
    const store = diskObjectStore(dir, { rejectNonFileReads: true });
    await writeFile(path.join(dir, "file"), "bytes");
    // A child lookup can return ENOENT on Windows, indistinguishable from a missing PDF.
    const stat = jest.spyOn(fs, "lstat");
    const open = jest.spyOn(fs, "open");
    for (const operation of ["head", "get", "getBytes"] as const) {
      expect(await store[operation]("file/child")).toMatchObject({ ok: false, error: { _tag: "ObjectStoreUnavailable" } });
    }
    const child = path.join(dir, "file", "child");
    expect(stat.mock.calls.map(([file]) => file)).not.toContain(child);
    expect(open.mock.calls.map(([file]) => file)).not.toContain(child);
  });

  it("works when its own folder is reached through a symbolic link", async () => {
    await mkdir(path.join(dir, "real-root"));
    await symlink(path.join(dir, "real-root"), path.join(dir, "linked-root"));
    const store = diskObjectStore(path.join(dir, "linked-root"));
    expect(await store.put("a/b.txt", bytes("x"))).toEqual(ok({ existed: false }));
    expect(text(valueOrThrow(await store.getBytes("a/b.txt")))).toBe("x");
  });

  it("lists only files whose whole key it can open", async () => {
    const root = path.join(dir, "store");
    const deep = Array.from({ length: 5 }, () => "d".repeat(200));
    const store = diskObjectStore(root);
    // 1004 bytes of folders, then a 30-byte name: over the 1024-byte limit only as a whole key.
    const overLimitKey = `${deep.join("/")}/${"n".repeat(25)}.json`;
    const validKey = `${deep.join("/")}/ok.json`;
    let createdLiteral = false;
    try {
      await mkdir(path.join(root, ...deep), { recursive: true });
      await writeFile(path.join(root, ...deep, `${"n".repeat(25)}.json`), "{}");
      await writeFile(path.join(root, ...deep, "ok.json"), "{}");
      createdLiteral = true;
    } catch (error) {
      // macOS PATH_MAX (1024) refuses creating a >1024-byte literal directory; exercise the same listing invariant
      // via the overflow store (over-limit key alongside valid near-limit key) plus a literal unopenable filename.
      if ((error as NodeJS.ErrnoException)?.code !== "ENAMETOOLONG") throw error;
      expect(await store.put(validKey, bytes("{}"))).toEqual(ok({ existed: false }));
      const overflowDir = path.join(root, ".partial-overflow");
      await writeFile(path.join(overflowDir, "overlimit.bin"), "{}");
      await writeFile(path.join(overflowDir, "overlimit.key"), overLimitKey, "utf8");
      await mkdir(path.join(root, "literal"), { recursive: true });
      await writeFile(path.join(root, "literal", "bad\\name.json"), "{}");
      await writeFile(path.join(root, "literal", "ok.json"), "{}");
      expect(valueOrThrow(await store.list("literal")).objects.map((o) => o.name)).toEqual(["ok.json"]);
    }
    const listed = valueOrThrow(await store.list(deep.join("/")));
    expect(listed.objects.map((o) => o.name)).toEqual(["ok.json"]);
    expect((await store.getBytes(listed.objects[0]?.key ?? "")).ok).toBe(true);
    if (createdLiteral) expect(listed.objects[0]?.key).toBe(validKey);
  });

  it("keeps overflow files and directories mutually exclusive in either creation order", async () => {
    const store = diskObjectStore(path.join(dir, "store"));
    const key = "z".repeat(300);
    valueOrThrow(await store.put(key, bytes("file")));
    expect((await store.put(`${key}/nested`, bytes("bad"))).ok).toBe(false);
    expect(text(valueOrThrow(await store.getBytes(key)))).toBe("file");
    valueOrThrow(await store.delete(key));
    valueOrThrow(await store.put(`${key}/nested`, bytes("ok")));
    expect((await store.put(key, bytes("bad"))).ok).toBe(false);
    expect(text(valueOrThrow(await store.getBytes(`${key}/nested`)))).toBe("ok");
  });

  it("refuses linked overflow directories on root listing", async () => {
    const root = path.join(dir, "store");
    const outside = path.join(dir, "elsewhere");
    await mkdir(root);
    await mkdir(outside);
    await symlink(outside, path.join(root, ".partial-overflow"), "junction");
    expect(await diskObjectStore(root).list("")).toMatchObject({ ok: false, error: { _tag: "ObjectStoreUnavailable" } });
  });

  it("does not delete a different prefix through a misfiled overflow label", async () => {
    const root = path.join(dir, "store");
    const store = diskObjectStore(root);
    const key = "z".repeat(300);
    valueOrThrow(await store.put(key, bytes("keep")));
    const overflow = path.join(root, ".partial-overflow");
    const label = (await readdir(overflow)).find(name => name.endsWith(".key"));
    if (!label) throw new Error("missing overflow label");
    await writeFile(path.join(overflow, label), `other/${key}`);
    valueOrThrow(await store.deletePrefix("other"));
    expect(text(valueOrThrow(await store.getBytes(key)))).toBe("keep");
  });

  it("round-trips valid near-limit scoped keys under tight physical path limits (write, read, list, delete, symlink guard)", async () => {
    const root = path.join(dir, "store");
    // Exercise the overflow adapter deterministically on both Linux and macOS (maxPathBytes: 180 forces overflow).
    const store = diskObjectStore(root, { maxPathBytes: 180 });
    const view = scopedObjectStore(store, valueOrThrow(parseObjectKey("audit/view")));
    const segments = Array.from({ length: 10 }, () => "k".repeat(100)).join("/");
    const nearLimit = `${segments}/abc`;
    const sibling = `${segments}/def`;
    const singleLongSegment = "x".repeat(1013); // 1013 + "audit/view/" (11) = 1024 bytes

    expect(await view.put(nearLimit, bytes("hello"))).toEqual(ok({ existed: false }));
    expect(await view.put(nearLimit, bytes("dup"), { ifAbsent: true })).toEqual(ok({ existed: true }));
    expect(await view.put(sibling, bytes("world"))).toEqual(ok({ existed: false }));
    expect(await view.put(singleLongSegment, bytes("single"))).toEqual(ok({ existed: false }));

    expect(valueOrThrow(await view.head(nearLimit))).toEqual(expect.objectContaining({ key: nearLimit, sizeBytes: 5 }));
    expect(text(valueOrThrow(await view.getBytes(nearLimit)))).toBe("hello");
    expect(text(valueOrThrow(await view.getBytes(singleLongSegment)))).toBe("single");
    const streamed = valueOrThrow(await view.get(nearLimit));
    expect(streamed?.info.sizeBytes).toBe(5);
    const reader = streamed?.body.getReader();
    const chunk = await reader?.read();
    expect(text(chunk?.value ?? null)).toBe("hello");
    await reader?.cancel();

    expect(valueOrThrow(await view.list(segments)).objects.map((o) => o.name)).toEqual(["abc", "def"]);
    expect(valueOrThrow(await view.list("")).folders).toContain("k".repeat(100));
    expect(valueOrThrow(await view.list("")).objects.map((o) => o.name)).toContain(singleLongSegment);

    // Deleting one key leaves its sibling intact; deletePrefix removes the rest cleanly.
    expect(await view.delete(nearLimit)).toEqual(ok(undefined));
    expect(await view.head(nearLimit)).toEqual(ok(null));
    expect(text(valueOrThrow(await view.getBytes(sibling)))).toBe("world");
    expect(await view.deletePrefix("k".repeat(100))).toEqual(ok(undefined));
    expect(valueOrThrow(await view.list(segments)).objects).toEqual([]);
    expect(text(valueOrThrow(await view.getBytes(singleLongSegment)))).toBe("single");
    expect(await view.delete(singleLongSegment)).toEqual(ok(undefined));
    expect(valueOrThrow(await view.list("")).objects).toEqual([]);

    // Symlink at an ancestor still blocks overflow reads/writes.
    const outside = path.join(dir, "outside");
    await mkdir(outside, { recursive: true });
    await symlink(outside, path.join(root, "escape"));
    const blocked = await store.put(`escape/${"z".repeat(300)}`, bytes("no"));
    expect(blocked).toEqual({
      ok: false,
      error: expect.objectContaining({ _tag: "ObjectStoreUnavailable", detail: "the path passes through a symbolic link, which the store doesn't follow" }),
    });
  });

  it("refuses to write once over a folder, and deletes only folders by prefix", async () => {
    const store = diskObjectStore(path.join(dir, "store"));
    await store.put("x/inner.txt", bytes("1"));
    await store.put("f", bytes("a file named like a folder"));
    expect(await store.put("x", bytes("2"), { ifAbsent: true })).toEqual({ ok: false, error: expect.objectContaining({ detail: "a folder is stored under that name" }) });
    expect(await store.deletePrefix("f")).toEqual(ok(undefined));
    expect(text(valueOrThrow(await store.getBytes("f")))).toBe("a file named like a folder");
    expect(await store.delete("x")).toEqual(ok(undefined));
    expect(text(valueOrThrow(await store.getBytes("x/inner.txt")))).toBe("1");
  });
});
