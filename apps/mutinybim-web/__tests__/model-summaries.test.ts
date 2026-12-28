/**
 * @jest-environment node
 *
 * Lists of models read a small record beside each model's file. Without it, the first list after a restart parsed every
 * model whole on the server's own thread. A record that is missing, damaged or about another file never counts, and never
 * reads as an empty model.
 */
import { copyFile, mkdtemp, open, readFile, readdir, rename, rm, stat, truncate, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Actor, Command } from "@permitzip/bim-kernel";
import { ModelStore } from "../src/models";
import { ModelRecords } from "../src/model-summary";
import { SummaryReader } from "../src/summary-reader";
import { mainOf } from "../src/saved-part";

const sam: Actor = { id: "sam", name: "Sam", kind: "human" };
const level = (id: string, elevationMm: number): Command => ({ type: "create_level", levelId: id, name: id, elevationMm });

let dir: string;
let stores: ModelStore[] = [];
const start = () => {
  const store = new ModelStore(dir);
  stores.push(store);
  return store;
};
const fileOf = (id: string) => path.join(dir, `${id}.json`);
const recordOf = (id: string) => path.join(dir, "records", `${id}.json`);
const warned = () => jest.mocked(console.warn).mock.calls.map(([said]) => String(said));

/** Every text of a model's size parsed on this thread. */
let parsed: number[];
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "mutiny-summaries-"));
  for (const method of ["log", "warn", "error"] as const) jest.spyOn(console, method).mockImplementation(() => {});
  parsed = [];
  const parse = JSON.parse;
  jest.spyOn(JSON, "parse").mockImplementation((text: string, reviver?: Parameters<typeof JSON.parse>[1]): unknown => {
    if (text.includes("\"elements\":{")) parsed.push(text.length);
    return parse(text, reviver);
  });
});
afterEach(async () => {
  for (const store of stores) await store.flush();
  stores = [];
  jest.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});

/** Saved with Main at `edits` levels more than it started with, and one branch, then stopped. */
async function saved(id: string, edits: number): Promise<void> {
  const store = start();
  await store.create(id, "blank");
  const host = await store.host(id);
  for (let i = 1; i <= edits; i++) {
    const done = await host.main.sequencer.submit({ idempotencyKey: `${id}-${i}`, baseRevision: i - 1, actor: sam, command: level(`level-${id}-${i}`, i * 3000) });
    expect(done.status).toBe("committed");
  }
  await host.registry.create({ baseModelId: id, name: "Study", createdBy: "Sam", baseRevision: edits });
  await store.flush();
}
const ids = Array.from({ length: 12 }, (_, i) => `m-listed-${String(i).padStart(3, "0")}`);

test("after a restart, a list of many models parses none of them on the server's thread, with or without their records", async () => {
  for (const [i, id] of ids.entries()) await saved(id, i % 4);
  const expected = ids.map((_, i) => ({ revision: i % 4, elements: 1 + i % 4, byKind: { level: 1 + i % 4 }, connections: 0 }));
  expect((await readdir(path.join(dir, "records"))).sort()).toEqual(ids.map((id) => `${id}.json`));

  parsed = [];
  const again = start();
  expect(await Promise.all(ids.map((id) => again.summaryOf(id)))).toMatchObject(expected);
  expect(parsed).toEqual([]);

  // As on the first start with this version: no model has a record yet.
  await rm(path.join(dir, "records"), { recursive: true });
  const first = start();
  expect(await Promise.all(ids.map((id) => first.summaryOf(id)))).toMatchObject(expected);
  expect(await first.revisionOf("m-listed-003", null)).toBe(3);
  await first.flush();
  expect(parsed).toEqual([]);
  expect(await readdir(path.join(dir, "records"))).toHaveLength(ids.length);
  // The check can see one being parsed.
  await start().head("m-listed-003");
  expect(parsed).toHaveLength(1);
}, 60_000);

test("a damaged record, one of another version and one about an older file are made again, never read as empty", async () => {
  await saved("m-record-001", 2);
  const good = await readFile(recordOf("m-record-001"), "utf8");
  const { summary, ...rest } = JSON.parse(good) as { summary: object };
  for (const bad of ["", "{}", "null", good.slice(0, 40), good.replace('"version":1', '"version":2'), JSON.stringify(rest), JSON.stringify({ ...rest, summary: { ...summary, elements: "none" } })]) {
    await writeFile(recordOf("m-record-001"), bad);
    const store = start();
    expect(await store.summaryOf("m-record-001")).toMatchObject({ revision: 2, elements: 3 });
    await store.flush();
    expect(JSON.parse(await readFile(recordOf("m-record-001"), "utf8"))).toEqual(JSON.parse(good));
  }
  expect(warned().filter((said) => said.includes("damaged or from another version"))).toHaveLength(7);

  // Another file came to this place, as from a backup, with the old record still there.
  await saved("m-record-002", 4);
  await copyFile(fileOf("m-record-002"), fileOf("m-record-001"));
  expect(await start().summaryOf("m-record-001")).toMatchObject({ revision: 4, elements: 5 });
}, 60_000);

test("a model that is open answers for itself, and its record follows its saves", async () => {
  await saved("m-record-003", 1);
  const store = start();
  const host = await store.host("m-record-003");
  await host.main.sequencer.submit({ idempotencyKey: "one-more", baseRevision: 1, actor: sam, command: level("level-more", 9000) });
  expect(await store.summaryOf("m-record-003")).toMatchObject({ revision: 2, elements: 3 });
  await store.flush();
  expect(JSON.parse(await readFile(recordOf("m-record-003"), "utf8"))).toMatchObject({ version: 1, summary: { revision: 2, elements: 3 }, stamp: { ino: String((await stat(fileOf("m-record-003"))).ino) } });
});

test("a model file that is damaged, cut short or gone is an error, not a summary", async () => {
  await saved("m-broken-001", 2);
  await rm(path.join(dir, "records"), { recursive: true });
  const { size } = await stat(fileOf("m-broken-001"));
  await truncate(fileOf("m-broken-001"), size - 20);
  await expect(start().summaryOf("m-broken-001")).rejects.toThrow();
  await writeFile(fileOf("m-broken-001"), '{"format":"mutinybim-web/model@2","host":{"main":{}}}');
  await expect(start().summaryOf("m-broken-001")).rejects.toThrow("is not a model");
  await expect(start().summaryOf("m-missing-01")).rejects.toThrow();
  expect(await readdir(path.join(dir, "records")).catch(() => [])).toEqual([]);
});

test.each(["last brace", "unsupported format"])("the summary and full reader reject a valid Main with a damaged envelope: %s", async (damage) => {
  const id = "m-bad-save-01";
  await saved(id, 1);
  await rm(path.join(dir, "records"), { recursive: true });
  const source = (await readFile(fileOf(id), "utf8")).trimEnd();
  expect(source.endsWith("}")).toBe(true);
  const broken = damage === "last brace" ? source.slice(0, -1) : source.replace("mutinybim-web/model@2", "mutinybim-web/model@99");
  expect(broken).not.toBe(source);
  await writeFile(fileOf(id), broken);
  await expect(start().head(id)).rejects.toThrow();
  await expect(start().summaryOf(id)).rejects.toThrow();
  await expect(stat(recordOf(id))).rejects.toThrow("ENOENT");
});

test("removing a model removes its record", async () => {
  await saved("m-record-004", 1);
  await start().remove("m-record-004");
  await expect(stat(recordOf("m-record-004"))).rejects.toThrow("ENOENT");
});

/** Hold the result after the worker has finished with the original file. */
function holdFirstSummary() {
  const ready = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  jest.spyOn(SummaryReader.prototype, "read").mockImplementationOnce(async function (this: SummaryReader, file: string) {
    // The one-shot mock has been consumed. Run the real reader and delay delivery only.
    const made = await this.read(file);
    ready.resolve();
    await release.promise;
    return made;
  });
  return { ready: ready.promise, release: release.resolve };
}

test("a second list cannot use a shared result from before a replacement", async () => {
  const id = "m-replace-01";
  const next = fileOf(id) + ".next";
  await saved(id, 2);
  await rename(fileOf(id), next);
  await saved(id, 1);
  await rm(recordOf(id));
  const store = start();
  const held = holdFirstSummary();
  const first = store.summaryOf(id);
  await held.ready;
  await rename(next, fileOf(id));

  // Let the second request stat the new file and look for its record before the first result arrives.
  const checked = Promise.withResolvers<void>();
  jest.spyOn(ModelRecords.prototype, "read").mockImplementationOnce(async () => {
    checked.resolve();
    return null;
  });
  const second = store.summaryOf(id);
  await checked.promise;
  held.release();
  await expect(Promise.all([first, second])).resolves.toMatchObject([{ revision: 2 }, { revision: 2 }]);
  await store.flush();
  expect(JSON.parse(await readFile(recordOf(id), "utf8"))).toMatchObject({ summary: { revision: 2 } });
}, 60_000);

test("a worker finishing after deletion cannot publish the old summary again", async () => {
  const id = "m-removed-01";
  const store = start();
  await store.create(id, "blank");
  const held = holdFirstSummary();
  const listing = store.summaryOf(id);
  await held.ready;
  await store.remove(id);
  held.release();
  await expect(listing).rejects.toMatchObject({ code: "ENOENT" });
  await store.flush();
  await expect(stat(recordOf(id))).rejects.toMatchObject({ code: "ENOENT" });
}, 60_000);

test("a broken records directory cannot prevent archiving or hide an archive error", async () => {
  const id = "m-archive-01";
  const store = start();
  await store.create(id, "blank");
  await writeFile(path.join(dir, "records"), "not a directory");
  await store.remove(id);
  expect((await readdir(dir)).some((name) => name.startsWith(id + ".json.deleted-"))).toBe(true);
  await expect(store.remove(id)).rejects.toMatchObject({ code: "ENOENT", syscall: "rename" });
});

describe("finding Main in a file", () => {
  async function found(text: string, piece = 1 << 20) {
    const file = path.join(dir, "part.json");
    await writeFile(file, text);
    const handle = await open(file, "r");
    try { return await mainOf(handle, piece); } finally { await handle.close(); }
  }

  it("follows keys through text that looks like structure, at any split", async () => {
    const value = { modelId: "m-test", elements: {}, connections: [], revision: 3, text: JSON.stringify({ "é中": "},]" }), n: -1.5e3 };
    const file = { format: "mutinybim-web/model@2", list: ["host", { host: { main: { head: 9 } } }],
      host: { registry: {}, copies: {}, main: { before: ["head"], head: value, history: [{ after: "x" }] } } };
    for (const piece of [1, 2, 3, 7, 1 << 20]) expect(await found(JSON.stringify(file), piece)).toEqual(value);
    expect(await found(JSON.stringify(file, null, 2))).toEqual(value);
    await expect(found(JSON.stringify(file).replace('[{"after":"x"}]', '[{"after":}]'), 3)).rejects.toThrow();
  });

  it("rejects a missing, misplaced or incomplete Main", async () => {
    for (const text of ["", "[]", "{}", "7", '{"host":5,"main":{"head":1}}', '{"host":{"x":1},"main":{"head":1}}', '{"host":["main"],"x":{"main":{"head":1}}}', '{"host":{"main":{"x":"head"}},"head":1}', '{"host":{"main":{"head":{"cut":1'])
      await expect(found(text)).rejects.toThrow();
  });

  it("reads the first files this app wrote, which held only Main", async () => {
    await writeFile(path.join(dir, "bare.json"), '{"connections":[],"elements":{},"modelId":"m-bare-0001","revision":3}');
    const handle = await open(path.join(dir, "bare.json"), "r");
    try { expect(await mainOf(handle)).toMatchObject({ revision: 3 }); } finally { await handle.close(); }
  });
});
