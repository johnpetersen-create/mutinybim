// SPDX-License-Identifier: Apache-2.0
/**
 * What every ObjectStore must do, as a Jest suite. Run it against a new
 * backend with `describeObjectStore("my store", () => myStore())`; `make` is
 * called once per test and must return an empty store.
 */
import type { ObjectStore } from "../src/object-store";
import { listFolder } from "../src/list-folder";
import { ok, valueOrThrow } from "../src/result";
import { readAll, streamOf } from "../src/streams";

const bytes = (text: string) => new TextEncoder().encode(text);
const text = (data: Uint8Array | null) => (data ? new TextDecoder().decode(data) : null);
/** A promise and the function that settles it, for a result produced inside a callback. */
function deferred<T>() {
  let resolve: (value: T | PromiseLike<T>) => void = () => {};
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}
const invalidKey = { ok: false, error: expect.objectContaining({ _tag: "InvalidObjectKey" }) };

/**
 * Register the ObjectStore contract tests for one backend.
 *
 * @param name - The backend's name, shown in test titles.
 * @param make - Makes an empty store for one test.
 */
export function describeObjectStore(name: string, make: () => ObjectStore | Promise<ObjectStore>): void {
  describe(`${name} store`, () => {
    it("stores, reads and describes an object", async () => {
      const store = await make();
      expect(await store.put("a/b/c.txt", bytes("hello"), { contentType: "text/plain" })).toEqual(ok({ existed: false }));
      expect(text(valueOrThrow(await store.getBytes("a/b/c.txt")))).toBe("hello");
      const head = valueOrThrow(await store.head("a/b/c.txt"));
      const { contentType, ...described } = head ?? { contentType: undefined };
      expect(described).toEqual({ key: "a/b/c.txt", sizeBytes: 5, modifiedAt: expect.any(String) });
      // A backend that keeps content types gives back the one stored.
      expect([undefined, "text/plain"]).toContain(contentType);
      expect(Number.isNaN(Date.parse(head?.modifiedAt ?? ""))).toBe(false);
      const got = valueOrThrow(await store.get("a/b/c.txt"));
      expect(got?.info).toEqual(head);
      expect(text(got ? await readAll(got.body) : null)).toBe("hello");
    });

    it("answers null for what isn't stored, including folders", async () => {
      const store = await make();
      await store.put("a/b.txt", bytes("x"));
      for (const key of ["nothing", "a", "a/b.txt/c"]) {
        expect(await store.head(key)).toEqual(ok(null));
        expect(await store.get(key)).toEqual(ok(null));
        expect(await store.getBytes(key)).toEqual(ok(null));
      }
    });

    it("stores a stream", async () => {
      const store = await make();
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(bytes("one "));
          c.enqueue(bytes("two"));
          c.close();
        },
      });
      await store.put("streamed.bin", body);
      expect(text(valueOrThrow(await store.getBytes("streamed.bin")))).toBe("one two");
    });

    it("writes once with ifAbsent and overwrites without it", async () => {
      const store = await make();
      expect(await store.put("k", bytes("first"), { ifAbsent: true })).toEqual(ok({ existed: false }));
      expect(await store.put("k", bytes("second"), { ifAbsent: true })).toEqual(ok({ existed: true }));
      expect(await store.put("k", streamOf(bytes("third")), { ifAbsent: true })).toEqual(ok({ existed: true }));
      expect(text(valueOrThrow(await store.getBytes("k")))).toBe("first");
      expect(await store.put("k", bytes("fourth"))).toEqual(ok({ existed: false }));
      expect(text(valueOrThrow(await store.getBytes("k")))).toBe("fourth");
    });

    it("lets one of two racing write-once puts win, with its whole bytes", async () => {
      const store = await make();
      const first = "a".repeat(50_000);
      const second = "b".repeat(70_000);
      const chunked = (whole: string) => new ReadableStream<Uint8Array>({
        start(c) {
          for (let at = 0; at < whole.length; at += 10_000) c.enqueue(bytes(whole.slice(at, at + 10_000)));
          c.close();
        },
      });
      const results = await Promise.all([store.put("race", chunked(first), { ifAbsent: true }), store.put("race", chunked(second), { ifAbsent: true })]);
      expect(results.map(valueOrThrow).filter((r) => !r.existed)).toHaveLength(1);
      // Whole: one writer's bytes, never a mix or a part.
      expect([first, second]).toContain(text(valueOrThrow(await store.getBytes("race"))));
    });

    it.each([["a put", {}], ["a write-once put", { ifAbsent: true }]])("shows nothing under a key until %s's stream is complete", async (_, putOptions) => {
      const store = await make();
      const started = deferred<void>();
      const finished = deferred<void>();
      let pulls = 0;
      // The second pull means the store has taken the first half and is waiting for more.
      const body = new ReadableStream<Uint8Array>({
        async pull(c) {
          pulls += 1;
          if (pulls === 1) return c.enqueue(bytes("first half "));
          started.resolve();
          await finished.promise;
          c.enqueue(bytes("second half"));
          c.close();
        },
      }, { highWaterMark: 0 });
      const writing = store.put("slow.bin", body, putOptions);
      await started.promise;
      expect(await store.head("slow.bin")).toEqual(ok(null));
      expect(await store.getBytes("slow.bin")).toEqual(ok(null));
      expect(valueOrThrow(await store.list("")).objects).toEqual([]);
      finished.resolve();
      expect(await writing).toEqual(ok({ existed: false }));
      expect(text(valueOrThrow(await store.getBytes("slow.bin")))).toBe("first half second half");
    });

    it("refuses to read whole an object larger than maxBytes", async () => {
      const store = await make();
      await store.put("big.json", bytes("0123456789"));
      expect(text(valueOrThrow(await store.getBytes("big.json", { maxBytes: 10 })))).toBe("0123456789");
      expect(await store.getBytes("big.json", { maxBytes: 9 })).toEqual({
        ok: false,
        error: expect.objectContaining({ _tag: "ObjectTooLarge", key: "big.json", sizeBytes: 10, maxBytes: 9 }),
      });
      expect(await store.getBytes("missing.json", { maxBytes: 9 })).toEqual(ok(null));
    });

    it("lists what is directly under a folder, in name order", async () => {
      const store = await make();
      await store.put("top.txt", bytes("1"));
      await store.put("f/b.txt", bytes("22"));
      await store.put("f/a.txt", bytes("333"));
      await store.put("f/sub/deep.txt", bytes("4"));
      await store.put("f/sub2/x/y.txt", bytes("5"));
      const listed = valueOrThrow(await store.list("f"));
      expect(listed.objects.map((o) => [o.name, o.key, o.sizeBytes])).toEqual([["a.txt", "f/a.txt", 3], ["b.txt", "f/b.txt", 2]]);
      expect(listed.folders).toEqual(["sub", "sub2"]);
      const top = valueOrThrow(await store.list(""));
      expect(top.objects.map((o) => o.key)).toEqual(["top.txt"]);
      expect(top.folders).toEqual(["f"]);
      expect(await store.list("missing")).toEqual(ok({ objects: [], folders: [] }));
      expect(await store.list("top.txt")).toEqual(ok({ objects: [], folders: [] }));
    });

    it("lists a folder a page at a time, in key order, and listFolder reads every page", async () => {
      const store = await make();
      for (const name of ["e", "a", "c", "b"]) await store.put(`f/${name}.txt`, bytes(name));
      await store.put("f/d/x.txt", bytes("x"));
      const first = valueOrThrow(await store.list("f", { limit: 2 }));
      expect([first.objects.map((o) => o.name), first.folders]).toEqual([["a.txt", "b.txt"], []]);
      expect(first.nextCursor).toEqual(expect.any(String));
      const second = valueOrThrow(await store.list("f", { limit: 2, cursor: first.nextCursor }));
      expect([second.objects.map((o) => o.name), second.folders]).toEqual([["c.txt"], ["d"]]);
      const last = valueOrThrow(await store.list("f", { limit: 2, cursor: second.nextCursor }));
      expect([last.objects.map((o) => o.name), last.folders, last.nextCursor]).toEqual([["e.txt"], [], undefined]);
      const all = valueOrThrow(await listFolder(store, "f"));
      expect([all.objects.map((o) => o.name), all.folders]).toEqual([["a.txt", "b.txt", "c.txt", "e.txt"], ["d"]]);
    });

    it("orders a folder as its prefix, as a bucket does", async () => {
      const store = await make();
      // "d.txt" < "d/" because "." sorts before "/".
      await store.put("f/d/x.txt", bytes("x"));
      await store.put("f/d.txt", bytes("d"));
      await store.put("f/d-e.txt", bytes("e"));
      const seen: string[] = [];
      let cursor: string | undefined;
      do {
        const page = valueOrThrow(await store.list("f", { limit: 1, ...(cursor === undefined ? {} : { cursor }) }));
        seen.push(...page.objects.map((o) => o.name), ...page.folders.map((name) => `${name}/`));
        cursor = page.nextCursor;
      } while (cursor !== undefined);
      expect(seen).toEqual(["d-e.txt", "d.txt", "d/"]);
    });

    it("orders names by UTF-8 bytes, as S3 does", async () => {
      const store = await make();
      // UTF-16 code units put U+10000 (a surrogate pair, 0xD800…) first; UTF-8 bytes put U+E000 first.
      await store.put("u/\u{10000}", bytes("2"));
      await store.put("u/\uE000", bytes("1"));
      await store.put("u/z", bytes("0"));
      const first = valueOrThrow(await store.list("u", { limit: 2 }));
      const rest = valueOrThrow(await store.list("u", { limit: 2, cursor: first.nextCursor }));
      expect([...first.objects, ...rest.objects].map((o) => o.name)).toEqual(["z", "\uE000", "\u{10000}"]);
    });

    it("answers a write-once retry without reading its body", async () => {
      const store = await make();
      await store.put("kept", bytes("first"));
      let pulled = false;
      const failing = new ReadableStream<Uint8Array>({
        pull() {
          pulled = true;
          throw new Error("this body should never be read");
        },
      }, { highWaterMark: 0 });
      expect(await store.put("kept", failing, { ifAbsent: true })).toEqual(ok({ existed: true }));
      expect(pulled).toBe(false);
      expect(text(valueOrThrow(await store.getBytes("kept")))).toBe("first");
    });

    it("reads a folder of more than one default page", async () => {
      const store = await make();
      const names = Array.from({ length: 1001 }, (_, i) => `n${String(i).padStart(4, "0")}`);
      await Promise.all(names.map((name) => store.put(`many/${name}`, bytes("."))));
      const first = valueOrThrow(await store.list("many"));
      expect([first.objects.length, first.nextCursor]).toEqual([1000, expect.any(String)]);
      expect(valueOrThrow(await listFolder(store, "many")).objects.map((o) => o.name)).toEqual(names);
      expect(await store.deletePrefix("many")).toEqual(ok(undefined));
      expect(valueOrThrow(await store.list("many")).objects).toEqual([]);
    });

    it("deletes an object and a folder, and ignores what isn't there", async () => {
      const store = await make();
      await store.put("f/a.txt", bytes("1"));
      await store.put("f/sub/b.txt", bytes("2"));
      await store.put("g/c.txt", bytes("3"));
      await store.put("fg/d.txt", bytes("4"));
      expect(await store.delete("f/a.txt")).toEqual(ok(undefined));
      expect(await store.delete("f/a.txt")).toEqual(ok(undefined));
      expect(await store.head("f/a.txt")).toEqual(ok(null));
      expect(await store.deletePrefix("f")).toEqual(ok(undefined));
      expect(await store.deletePrefix("f")).toEqual(ok(undefined));
      expect(await store.head("f/sub/b.txt")).toEqual(ok(null));
      expect(text(valueOrThrow(await store.getBytes("g/c.txt")))).toBe("3");
      expect(text(valueOrThrow(await store.getBytes("fg/d.txt")))).toBe("4");
    });

    it("refuses keys that would leave the store, as a value, before touching anything", async () => {
      const store = await make();
      for (const key of ["../escape", "/abs", "a/../../b", "a\\b"]) {
        expect(await store.put(key, bytes("x"))).toEqual(invalidKey);
        expect(await store.head(key)).toEqual(invalidKey);
        expect(await store.get(key)).toEqual(invalidKey);
        expect(await store.getBytes(key)).toEqual(invalidKey);
        expect(await store.delete(key)).toEqual(invalidKey);
        expect(await store.list(key)).toEqual(invalidKey);
        expect(await store.deletePrefix(key)).toEqual(invalidKey);
      }
      expect(await store.deletePrefix("")).toEqual(invalidKey);
      expect(valueOrThrow(await store.list(""))).toEqual({ objects: [], folders: [] });
    });
  });
}
