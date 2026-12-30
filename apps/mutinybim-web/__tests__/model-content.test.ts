/**
 * @jest-environment node
 *
 * What every store for the files a model's records name has to do, run against each of them: the hosted uploads (in the
 * included store and in the owner's own bucket) and a self-hosted server's own disk.
 */
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { asRevision, DEFAULT_SETTINGS, MESH_FILE_MAX_BYTES, meshFileNamed, meshFileOf, type Command, type ModelState } from "@permitzip/bim-kernel";
import { InMemoryCommitStore, Sequencer } from "@permitzip/bim-sync";
import { diskObjectStore } from "@permitzip/bim-object-store/disk";
import { smallCharacter } from "../__fixtures__/small-character";
import { contentDigest, storedContent, type ModelContent } from "../src/model-content";
import { copyMeshFiles, keepMeshFile } from "../src/model-mesh-files";
import { OfferedFigures } from "@permitzip/bim-script/offered-figures";
import { listOf, offered, smallFigure } from "../../../packages/bim-script/__tests__/support/small-figure";
import { figureBringer } from "../src/offered-figures";
import { hostedStandIn, type OnWrite } from "./hosted-content";

const solid = (size: number) => meshFileOf({ positions: Float64Array.from([0, 0, 0, size, 0, 0, 0, size, 0, 0, 0, size]), indices: Uint32Array.from([0, 2, 1, 0, 1, 3, 1, 2, 3, 0, 3, 2]) });
const stone = solid(900), bench = solid(700);
const { digest } = stone.info;

interface Host {
  readonly content: ModelContent;
  onWrite(write: OnWrite | null): void;
  /** Leaves this much room; absent, for a store without a limit of its own. */
  room?(bytes: number): void;
  /** The bytes that are stored, whichever model they are for. */
  stored(): Promise<Uint8Array[]>;
  /** Changes every stored file behind the app's back. */
  damage(): Promise<void>;
  close?(): Promise<void>;
}
/** Models are m1 and m2 until deleted; each belongs to "owner". */
let models: Set<string>, editors: Set<string>;
const ownerOf = (model: string) => models.has(model) ? "owner" : null;
const mayEdit = (actor: string, model: string) => models.has(model) && editors.has(actor);

function uploads(ownBucket: boolean): Host {
  const { state, open, connect } = hostedStandIn({ ownerOf, mayEdit });
  const bucket = "00000000-0000-4000-8000-000000000001";
  if (ownBucket) connect("owner", bucket);
  const live = () => state.rows.filter((row) => ownerOf(row.model_id) !== null);
  const at = (id: string) => [...state.objects.keys()].find((key) => key.endsWith(`/uploads/${id}/0`))!;
  const store = () => state.buckets.get(bucket)!.store;
  return {
    content: open().content,
    onWrite: (write) => { state.onWrite = write; },
    ...(!ownBucket && { room: (bytes: number) => { state.quota = bytes; } }),
    stored: () => Promise.all(live().map(async ({ id }) => {
      if (!ownBucket) return state.objects.get(at(id))!;
      const read = await store().getBytes(id);
      if (!read.ok || !read.value) throw new Error("not in the bucket");
      return read.value;
    })),
    async damage() {
      for (const { id } of live()) {
        if (ownBucket) await store().put(id, bench.bytes);
        else state.objects.set(at(id), bench.bytes);
      }
    },
  };
}
async function disk(): Promise<Host> {
  const root = await mkdtemp(path.join(os.tmpdir(), "mutinybim-model-content-"));
  let write: OnWrite | null = null, room = Infinity;
  const store = diskObjectStore(root);
  const files = async () => (await readdir(root, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile()).map((entry) => path.join(entry.parentPath, entry.name));
  return {
    content: storedContent({
      db: { accessTo: async (actor, model) => ownerOf(model) ? { access: mayEdit(actor, model) ? "edit" : "view", model: { id: model, owner_id: "owner", name: model, created_at: "", updated_at: "", is_template: false } } : null },
      hasSpace: async (bytes) => bytes <= room,
      store: { ...store, async put(key, body, options) {
        const written = write ? await write(Uint8Array.from(body as Uint8Array)) : body;
        if (!written) throw new Error("the disk is broken");
        return store.put(key, written, options);
      } },
    }),
    onWrite: (next) => { write = next; },
    room: (bytes) => { room = bytes; },
    stored: async () => Promise.all((await files()).map((file) => readFile(file))),
    damage: async () => { for (const file of await files()) await writeFile(file, bench.bytes); },
    close: () => rm(root, { recursive: true, force: true }),
  };
}

describe.each<[string, () => Host | Promise<Host>]>([
  ["hosted uploads, the included store", () => uploads(false)],
  ["hosted uploads, the owner's own bucket", () => uploads(true)],
  ["a server's own disk", disk],
])("%s", (name, make) => {
  let host: Host, content: ModelContent;
  let log: jest.SpyInstance;
  beforeEach(async () => {
    models = new Set(["m1", "m2"]);
    editors = new Set(["owner", "editor"]);
    log = jest.spyOn(console, "error").mockImplementation(() => undefined);
    host = await make();
    content = host.content;
  });
  afterEach(async () => { log.mockRestore(); await host.close?.(); });
  const keep = (actor = "editor", model = "m1") => keepMeshFile(content, actor, model, digest, stone.bytes);

  test("a file is kept once per model, and read back only for that model", async () => {
    await expect(content.read("m1", digest)).resolves.toBeNull();
    await expect(keep()).resolves.toBe("kept");
    await expect(keep("owner")).resolves.toBe("kept");
    expect(await host.stored()).toHaveLength(1);
    expect(Buffer.from((await content.read("m1", digest))!).equals(Buffer.from(stone.bytes))).toBe(true);
    await expect(content.read("m2", digest)).resolves.toBeNull();
    for (const name of ["../x", "", digest.slice(7), digest.toUpperCase(), `sha256:${"0".repeat(64)}`]) await expect(content.read("m1", name)).resolves.toBeNull();
    for (const model of ["..", "", "m2/../m1", "."]) await expect(content.read(model, digest)).resolves.toBeNull();
    expect(log).not.toHaveBeenCalled();
  });

  test("bytes that aren't the digest's, aren't a mesh file or are too big never reach the store", async () => {
    const text = new TextEncoder().encode("not a mesh file at all");
    await expect(keepMeshFile(content, "owner", "m1", digest, bench.bytes)).rejects.toThrow(/its digest names/);
    await expect(content.keep("owner", "m1", [{ digest: "sha256:" + "0".repeat(64), size: stone.bytes.length, read: async () => stone.bytes }])).rejects.toThrow(/its digest names/);
    await expect(keepMeshFile(content, "owner", "m1", digest, text)).rejects.toThrow(/isn't a mesh file/);
    await expect(keepMeshFile(content, "owner", "m1", digest, new Uint8Array(MESH_FILE_MAX_BYTES + 1))).rejects.toThrow(/at most/);
    expect(await host.stored()).toEqual([]);
  });

  test("a character is kept as a solid is; one that is damaged never reaches the store", async () => {
    const reed = smallCharacter();
    await expect(keepMeshFile(content, "editor", "m1", reed.info.digest, reed.bytes)).resolves.toBe("kept");
    expect(Buffer.from((await content.read("m1", reed.info.digest))!).equals(Buffer.from(reed.bytes))).toBe(true);
    const cut = reed.bytes.slice(0, -4);
    await expect(keepMeshFile(content, "editor", "m1", contentDigest(cut), cut)).rejects.toThrow(/length doesn't match/);
    expect(await host.stored()).toHaveLength(1);
  });

  test("someone who may not edit the model, and a model that is gone, store nothing", async () => {
    await expect(keep("viewer")).resolves.toBe("denied");
    await expect(keep("owner", "gone")).resolves.toBe("denied");
    expect(await host.stored()).toEqual([]);
  });

  test("a store without room says so, and keeps nothing", async () => {
    if (!host.room) return expect(content.hasRoom("owner", 1e15)).resolves.toBe(true);
    host.room(stone.bytes.length - 1);
    await expect(keep()).resolves.toBe("full");
    expect(await host.stored()).toEqual([]);
    await expect(content.hasRoom("owner", stone.bytes.length)).resolves.toBe(false);
    host.room(stone.bytes.length);
    await expect(content.hasRoom("owner", stone.bytes.length)).resolves.toBe(true);
    await expect(keep()).resolves.toBe("kept");
  });

  test("files that come together are all kept or none, and what the model had stays", async () => {
    const had = solid(500), read = jest.fn();
    const set = [stone, bench].map(({ info, bytes }) => ({ digest: info.digest, size: bytes.length, read: async () => { read(info.digest); return bytes; } }));
    const keepSet = () => content.keep("editor", "m1", [...set, ...set]);
    const onlyHad = async () => {
      expect(await host.stored()).toHaveLength(1);
      expect((await content.read("m1", had.info.digest))?.byteLength).toBe(had.bytes.length);
      for (const one of set) await expect(content.read("m1", one.digest)).resolves.toBeNull();
    };
    expect(await keepMeshFile(content, "editor", "m1", had.info.digest, had.bytes)).toBe("kept");
    if (host.room) {
      // The hosted limit counts what is there; a disk says what is left.
      const used = name.startsWith("hosted") ? had.bytes.length : 0;
      host.room(used + stone.bytes.length + bench.bytes.length - 1);
      await expect(keepSet()).resolves.toBe("full");
      expect(read).not.toHaveBeenCalled();
      await onlyHad();
      host.room(used + stone.bytes.length + bench.bytes.length);
    }
    let writes = 0;
    host.onWrite((bytes) => (++writes === 2 ? null : bytes));
    await expect(keepSet()).rejects.toThrow();
    await onlyHad();
    writes = 0;
    host.onWrite((bytes) => { if (++writes === 2) editors.delete("editor"); return bytes; });
    await expect(keepSet()).resolves.toBe("denied");
    await onlyHad();
    editors.add("editor");
    host.onWrite(null);
    await expect(keepSet()).resolves.toBe("kept");
    expect(await host.stored()).toHaveLength(3);
  });

  test("a write that fails, or that stores other bytes, or an access that ends meanwhile, keeps nothing", async () => {
    host.onWrite(() => null);
    await expect(keep()).rejects.toThrow();
    expect(await host.stored()).toEqual([]);
    host.onWrite((bytes) => { const other = Uint8Array.from(bytes); other[20]! ^= 1; return other; });
    await expect(keep()).rejects.toThrow(/wasn't stored whole/);
    expect(await host.stored()).toEqual([]);
    host.onWrite((bytes) => { editors.clear(); return bytes; });
    await expect(keep()).resolves.toBe("denied");
    expect(await host.stored()).toEqual([]);
    host.onWrite((bytes) => { models.delete("m1"); return bytes; });
    editors.add("editor");
    await expect(keep()).resolves.toBe("denied");
    expect(await host.stored()).toEqual([]);
    host.onWrite(null);
    models.add("m1");
    await expect(keep()).resolves.toBe("kept");
  });

  test("two requests with the same file at once: neither is told it is kept before it is", async () => {
    const answers = await Promise.all([keep(), keep("owner"), keep()]);
    expect(answers).toContain("kept");
    expect(answers.every((answer) => answer === "kept" || answer === "busy")).toBe(true);
    expect(await host.stored()).toHaveLength(1);
  });

  test("a stored file that changed isn't given out, isn't called kept, and is replaced by the right one", async () => {
    await keep();
    await host.damage();
    await expect(content.read("m1", digest)).resolves.toBeNull();
    expect(log).toHaveBeenCalledTimes(1);
    await expect(keep()).resolves.toBe("kept");
    expect((await content.read("m1", digest))?.byteLength).toBe(stone.bytes.length);
    expect(await host.stored()).toHaveLength(1);
  });

  test("a copy gets its own files, skips one the original has lost, and keeps them when the original is deleted", async () => {
    await keep();
    for (let i = 0; i < 2; i++) await expect(copyMeshFiles(content, "owner", "m1", "m2", [bench.info, stone.info])).resolves.toBe("kept");
    expect(await host.stored()).toHaveLength(2);
    models.delete("m1");
    await content.remove("m1");
    await expect(content.read("m1", digest)).resolves.toBeNull();
    expect(await host.stored()).toHaveLength(1);
    expect((await content.read("m2", digest))?.byteLength).toBe(stone.bytes.length);
    // Nothing was kept for it: still not an error.
    await content.remove("m1");
  });
});

describe("hosted uploads", () => {
  const first = "00000000-0000-4000-8000-000000000001", second = "00000000-0000-4000-8000-000000000002";
  let owner = "owner";
  const host = () => hostedStandIn({ ownerOf: (model) => models.has(model) ? owner : null, mayEdit });
  beforeEach(() => { models = new Set(["m1", "m2"]); editors = new Set(["owner", "editor", "heir"]); owner = "owner"; });

  test("the model's owner is charged, whoever brings the file, and it is none of the files a person uploaded", async () => {
    const { state, open } = host();
    const { content, usage, list, find } = open();
    expect(await keepMeshFile(content, "editor", "m1", digest, stone.bytes)).toBe("kept");
    expect(await usage("owner")).toMatchObject({ used: stone.bytes.length, reserved: 0 });
    expect(await usage("editor")).toMatchObject({ used: 0 });
    expect(await list("m1", "owner")).toEqual([]);
    expect(await find("m1", state.rows[0]!.id, "owner")).toBeNull();
    expect(await find("m1", state.rows[0]!.id, "owner", "owner")).toBeNull();
  });

  test("two people placed at once with room for one use no storage, and both fit once there is room", async () => {
    const { state, open } = host();
    const { content, usage } = open();
    const [reed, sedge] = [smallFigure(1700), smallFigure(1500)];
    const figures = new OfferedFigures([listOf(offered("firm.reed", reed), offered("firm.sedge", sedge))], { get: async (d) => [reed, sedge].find((f) => f.info.digest === d)?.bytes ?? null });
    const bring = figureBringer(figures, content, { modelById: async (id: string) => ({ id, owner_id: "owner", name: id, created_at: "", updated_at: "", is_template: false }) });
    const digests = [reed.info.digest, sedge.info.digest], both = reed.bytes.length + sedge.bytes.length;
    state.quota = both - 1;
    expect(await bring("m1", digests)).toEqual({ refused: expect.stringMatching(/isn't enough storage/) });
    expect(await usage("owner")).toMatchObject({ used: 0, reserved: 0 });
    state.quota = both;
    expect(await bring("m1", digests)).toEqual(new Map([[reed.info.digest, reed.info], [sedge.info.digest, sedge.info]]));
    expect(await usage("owner")).toMatchObject({ used: both, reserved: 0 });
  });

  test("a mismatch on the second publication leaves both placements, their quota and a previously kept file untouched", async () => {
    const { state, open } = host();
    const { content, usage } = open();
    expect(await keepMeshFile(content, "owner", "m1", digest, stone.bytes)).toBe("kept");
    const [reed, sedge] = [smallFigure(1700), smallFigure(1500)];
    const figures = new OfferedFigures([listOf(offered("firm.reed", reed), offered("firm.sedge", sedge))], { get: async (d) => [reed, sedge].find((f) => f.info.digest === d)?.bytes ?? null });
    const previewed = await figures.partTypes(["firm.reed", "firm.sedge"]);
    if (!("partTypes" in previewed)) throw new Error("not offered");
    const level = { id: "L1", kind: "level", version: 1, authoredRev: {}, name: "Level 1", elevationMm: 0 };
    const sequencer = await Sequencer.start(new InMemoryCommitStore({ modelId: "m1", revision: asRevision(0), settings: DEFAULT_SETTINGS, connections: [], elements: { L1: level } } as unknown as ModelState));
    sequencer.setUpgradePolicy(() => true);
    sequencer.setFileBringer(figureBringer(figures, content, { modelById: async (id: string) => ({ id, owner_id: "owner", name: id, created_at: "", updated_at: "", is_template: false }) }));
    const commands = ["firm.reed", "firm.sedge"].map((typeId, i) => ({ type: "place_part", partId: "figure-" + i, typeId, partType: previewed.partTypes[typeId], levelId: "L1", position: { x: i * 2000, y: 0 } }));
    const save = (key: string) => sequencer.submit({ idempotencyKey: key, baseRevision: 0, actor: { id: "editor", name: "Ann", kind: "human" },
      command: { type: "batch_edits", label: "Place two people", commands } as Command }, { fileAccountId: "editor" });
    let writes = 0, attempts = 0;
    state.onWrite = (bytes) => { writes++; return bytes; };
    state.beforeCommit = (rows) => {
      attempts++;
      const secondPending = rows.filter((row) => !row.committed)[1];
      if (secondPending) secondPending.content_digest = null;
    };
    expect(await save("refuse-pair")).toMatchObject({ status: "rejected" });
    expect([writes, attempts]).toEqual([2, 1]);
    expect(state.rows.map((row) => row.content_digest)).toEqual([digest]);
    expect(await usage("owner")).toMatchObject({ used: stone.bytes.length, reserved: 0 });
    expect((await sequencer.head()).revision).toBe(0);
    expect(Object.keys((await sequencer.head()).elements)).toEqual(["L1"]);
    state.beforeCommit = () => { editors.delete("editor"); };
    expect(await save("revoke-editor")).toMatchObject({ status: "rejected" });
    expect(writes).toBe(4);
    expect(await usage("owner")).toMatchObject({ used: stone.bytes.length, reserved: 0 });
    expect((await sequencer.head()).revision).toBe(0);
    state.beforeCommit = null;
    editors.add("editor");
    expect(await save("retry-pair")).toMatchObject({ status: "committed" });
    expect(await usage("owner")).toMatchObject({ used: stone.bytes.length + reed.bytes.length + sedge.bytes.length, reserved: 0 });
    expect((await content.read("m1", digest))?.byteLength).toBe(stone.bytes.length);
  });

  test("somebody whose file is lost or damaged between the preview and the save is refused, and nothing changes", async () => {
    const { open } = host();
    const { content, usage } = open();
    const log = jest.spyOn(console, "error").mockImplementation(() => undefined);
    const reed = smallFigure(1700);
    let stored: Uint8Array | null = reed.bytes;
    const figures = new OfferedFigures([listOf(offered("firm.reed", reed))], { get: async () => stored });
    const previewed = await figures.partTypes(["firm.reed"]);
    if (!("partTypes" in previewed)) throw new Error("not offered");
    const level = { id: "L1", kind: "level", version: 1, authoredRev: {}, name: "Level 1", elevationMm: 0 };
    const sequencer = await Sequencer.start(new InMemoryCommitStore({ modelId: "m1", revision: asRevision(0), settings: DEFAULT_SETTINGS, connections: [], elements: { L1: level } } as unknown as ModelState));
    sequencer.setUpgradePolicy(() => true);
    sequencer.setFileBringer(figureBringer(figures, content, { modelById: async (id: string) => ({ id, owner_id: "owner", name: id, created_at: "", updated_at: "", is_template: false }) }));
    let sent = 0;
    const save = () => sequencer.submit({ idempotencyKey: `lost-file-${sent += 1}`, baseRevision: 0, actor: { id: "u1", name: "Ann", kind: "human" },
      command: { type: "place_part", partId: "reed", typeId: "firm.reed", partType: previewed.partTypes["firm.reed"], levelId: "L1", position: { x: 0, y: 0 } } as Command });
    for (const [bytes, why] of [[null, /doesn't have the file/], [reed.bytes.slice(1), /can't be used/]] as const) {
      stored = bytes;
      expect(await save()).toMatchObject({ status: "rejected", error: { message: expect.stringMatching(why) } });
      const head = await sequencer.head();
      expect(head.revision).toBe(0);
      expect(Object.keys(head.elements)).toEqual(["L1"]);
      expect(await usage("owner")).toMatchObject({ used: 0, reserved: 0 });
    }
    stored = reed.bytes;
    expect(await save()).toMatchObject({ status: "committed" });
    expect(meshFileNamed((await sequencer.head()).elements, reed.info.digest)).not.toBeNull();
    log.mockRestore();
  });

  test("a file goes in the owner's own bucket, never in that of whoever brings it, and counts against nobody", async () => {
    const { state, open, connect, used } = host();
    const { content } = open();
    connect("editor", second);
    expect(await keepMeshFile(content, "editor", "m1", digest, stone.bytes)).toBe("kept");
    connect("owner", first);
    expect(await keepMeshFile(content, "editor", "m1", bench.info.digest, bench.bytes)).toBe("kept");
    expect(state.rows.map((row) => row.storage_backend_id)).toEqual(["test", "personal-" + first]);
    expect(used("owner", true)).toBe(stone.bytes.length);
    // Disconnected, or handed over: what is there stays readable, and the next file goes where the owner is now.
    connect("owner", null);
    owner = "heir";
    connect("heir", second);
    expect(await content.read("m1", bench.info.digest)).toEqual(bench.bytes);
    const other = solid(300);
    expect(await keepMeshFile(content, "editor", "m1", other.info.digest, other.bytes)).toBe("kept");
    expect(state.rows[2]).toMatchObject({ user_id: "heir", storage_backend_id: "personal-" + second });
  });

  test("a bucket that changes while a file is on its way in: the file goes to the new one", async () => {
    const { state, open, connect } = host();
    const uploads = open();
    connect("owner", first);
    const active = uploads.personal!.active;
    let looks = 0;
    uploads.personal!.active = async (user) => { const found = await active(user); if (++looks === 1) connect("owner", second); return found; };
    expect(await keepMeshFile(uploads.content, "owner", "m1", digest, stone.bytes)).toBe("kept");
    expect(state.rows.map((row) => row.storage_backend_id)).toEqual(["personal-" + second]);
  });

  test("a bucket that can't be reached is an error, never a reason to use another store or to forget the file", async () => {
    const { state, open, connect } = host();
    const { content } = open();
    connect("owner", first);
    await keepMeshFile(content, "owner", "m1", digest, stone.bytes);
    state.buckets.delete(first);
    await expect(content.read("m1", digest)).rejects.toThrow("Bucket unavailable.");
    await expect(keepMeshFile(content, "owner", "m1", digest, stone.bytes)).rejects.toThrow("Bucket unavailable.");
    expect(state.rows).toHaveLength(1);
  });

  test("without the migration uploads work, these files are off, the log says once what to do, and applying it is enough", async () => {
    const { state, open } = host();
    const { content, contentReady, list, find } = open();
    state.migrated = false;
    state.rows.push({ id: "00000000-0000-4000-8000-000000000009", user_id: "owner", model_id: "m1", content_digest: null, size_bytes: 5, committed: true, storage_backend_id: "test", name: "plan.pdf", category: "drawing" });
    const log = jest.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      expect(await contentReady()).toBe(false);
      expect(await keepMeshFile(content, "owner", "m1", digest, stone.bytes)).toBe("off");
      expect(await content.read("m1", digest)).toBeNull();
      expect((await list("m1", "owner")).map((item) => item.name)).toEqual(["plan.pdf"]);
      expect(await find("m1", "00000000-0000-4000-8000-000000000009", "owner")).toMatchObject({ name: "plan.pdf" });
      expect(log.mock.calls).toEqual([[expect.stringContaining("20261227000000_model_mesh_files.sql")]]);
    } finally { log.mockRestore(); }
    state.migrated = true;
    expect(await contentReady()).toBe(true);
    expect(await keepMeshFile(content, "owner", "m1", digest, stone.bytes)).toBe("kept");
  });
});
