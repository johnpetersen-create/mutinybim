/**
 * @jest-environment node
 *
 * The hosted app opens models on demand. Without the change every model ever opened stayed in memory until the
 * process ended, any number were read from their files at once, and a list read a whole file for one line.
 *
 * What has to hold: memory comes back, a model is never open twice, and letting go loses no edit, branch or number.
 */
import { mkdtemp, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { constants, PerformanceObserver } from "node:perf_hooks";
import { getHeapStatistics, setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import type { Actor, Command, ModelState } from "@permitzip/bim-kernel";
import { SyncClient, type CommitOutcome, type SyncHub } from "@permitzip/bim-sync";
import { openDb, type Db } from "../src/db";
import { blankModel, ModelStore } from "../src/models";
import { ModelsBusy, OPEN_MODEL_LIMITS, type OpenModelLimits } from "../src/open-models";

const MiB = 1024 * 1024;
const sam: Actor = { id: "sam", name: "Sam", kind: "human" };
const level = (id: string, elevationMm: number): Command => ({ type: "create_level", levelId: id, name: id, elevationMm });
const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

let dir: string;
const stores: ModelStore[] = [];
const clients = new Set<SyncClient>();

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "mutiny-open-models-"));
  for (const method of ["log", "warn"] as const) jest.spyOn(console, method).mockImplementation(() => {});
});
afterEach(async () => {
  for (const client of clients) client.dispose();
  clients.clear();
  for (const store of stores.splice(0)) await store.flush();
  jest.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});

const empty = { used: 0, limit: 1024 * MiB };
/** A heap this test decides, so nothing goes for lack of memory unless the test says so. */
function storeWith(limits: Partial<OpenModelLimits> = {}, db?: Db): ModelStore {
  const store = new ModelStore(dir, undefined, undefined, db, undefined, undefined, { checkMs: 5, idleMs: 20, recheckMs: 2, collectMs: 0, heap: () => empty, ...limits });
  stores.push(store);
  return store;
}

setFlagsFromString("--expose-gc");
const gc = runInNewContext("gc") as () => void;
/** Empties what nothing can reach, and holds everything up meanwhile. A weak reference read in a turn lasts until that turn ends. */
async function collected(): Promise<void> {
  await pause(1);
  gc();
}

/** The same, once what just finished has stopped holding it too. */
async function gone(): Promise<void> {
  for (let i = 0; i < 5; i++) await collected();
}

/** The lines the store writes, by their words. */
const lines = (method: "log" | "warn", words: string) => jest.mocked(console[method]).mock.calls.filter(([said]) => String(said).includes(words));
const letGoLines = () => lines("log", "let go of a model").map(([, facts]) => facts as { why: string; open: number });
async function untilLetGo(count = 1): Promise<void> {
  for (let i = 0; letGoLines().length < count; i++) {
    if (i > 1000) throw new Error(`${letGoLines().length} models were let go, not ${count}`);
    await pause(5);
  }
}

/** A page that has the model and may edit. */
async function page(hub: SyncHub, modelId: string, id: string) {
  const requests: Promise<void>[] = [];
  const outcomes: CommitOutcome[] = [];
  const conn = { id, send: (data: string) => client.receive(data) };
  const client: SyncClient = new SyncClient(
    { send: (data) => void requests.push(hub.handle(conn, data)), close: () => hub.leave(conn) },
    sam, { onOutcome: (_req, outcome) => outcomes.push(outcome) }, 60_000, { clientSessionId: `${id}-session`, meter: null, modelId },
  );
  clients.add(client);
  hub.join(conn, { actorId: sam.id, canWrite: true });
  client.opened();
  const drain = async () => { while (requests.length) await Promise.all(requests.splice(0)); };
  await drain();
  return {
    client, outcomes, drain,
    leave() { client.dispose(); clients.delete(client); hub.leave(conn); },
  };
}

async function hubOf(store: ModelStore, base: string, requested: string | null = null): Promise<SyncHub> {
  const hub = await store.hubFor(base, requested);
  if (!hub) throw new Error("no hub");
  return hub;
}

const revisionIn = async (modelId: string) => (JSON.parse(await readFile(path.join(dir, `${modelId}.json`), "utf8")) as { host: { main: { head: ModelState } } }).host.main.head.revision;

/** Writes a made-up model whose file is about this large. */
async function bigFile(modelId: string, bytes: number): Promise<void> {
  const model = blankModel(modelId);
  const elements: Record<string, unknown> = { ...model.elements };
  const words = "Made-up level for a test. ".repeat(20);
  for (let i = 0; i * 640 < bytes; i++) elements[`level-x${i}`] = { ...model.elements["level-1"], kind: "made_up", id: `level-x${i}`, name: `${words}${i}`, elevationMm: i };
  await writeFile(path.join(dir, `${modelId}.json`), JSON.stringify({ ...model, elements }));
}

/** Two people edit Main and a branch, look at its merges, and leave. Only what is weakly held comes back: this function's own names would keep the model. */
async function usedAndLeft(store: ModelStore, modelId: string): Promise<WeakRef<object>> {
  await store.create(modelId, "blank");
  const a = await page(await hubOf(store, modelId), modelId, "page-a");
  a.client.submit(level("level-2", 3000));
  await a.drain();
  const host = await store.host(modelId);
  const branch = await host.registry.create({ baseModelId: modelId, name: "Try", baseRevision: 1, createdBy: "sam" });
  const b = await page(await hubOf(store, modelId, branch.modelId), branch.modelId, "page-b");
  b.client.submit(level("level-3", 6000));
  await b.drain();
  expect([a, b].map(({ outcomes }) => outcomes.map((o) => o.status))).toEqual([["committed"], ["committed"]]);
  // A page on Main, then only one on a branch, keeps it.
  await pause(60);
  a.leave();
  await pause(60);
  expect(letGoLines()).toEqual([]);
  b.leave();
  return new WeakRef(host);
}

test("a model nobody uses is let go, and its memory comes back", async () => {
  const store = storeWith({}, openDb(":memory:"));
  const host = await usedAndLeft(store, "m-idle-0001");
  await untilLetGo();
  expect(letGoLines()).toMatchObject([{ why: "idle", open: 0 }]);
  await gone();
  expect(host.deref()).toBeUndefined();
});

test("40 models opened in turn stay under a set heap", async () => {
  const bytes = 3 * MiB;
  // Do not include 40 simultaneous JSON writes in the real-heap baseline.
  // If the write buffers are reclaimed during the loop they can mask the
  // entire cost of opening the models and the warning is never exercised.
  for (let i = 0; i < 40; i++) await bigFile(`m-many-${1000 + i}`, bytes);
  await gone();
  const start = getHeapStatistics().used_heap_size;
  // 60 % of this is what they may take together. All 40 take more than twice as much.
  const limit = 96 * MiB;
  const store = storeWith({ idleMs: 60_000, collectEveryMs: 1000, recheckMs: 20, largeFileBytes: 0, heap: () => ({ used: getHeapStatistics().used_heap_size - start, limit }) });
  let most = 0;
  for (let i = 0; i < 40; i++) {
    expect((await store.host(`m-many-${1000 + i}`)).main.hub.connectionCount()).toBe(0);
    if (i % 4 !== 3) continue;
    await collected();
    most = Math.max(most, getHeapStatistics().used_heap_size - start);
  }
  expect(most).toBeLessThan(limit);
  expect(lines("warn", "memory is filling up").length).toBeGreaterThan(0);
  expect(letGoLines().length).toBeGreaterThan(0);
  expect(letGoLines().every(({ why }) => why === "memory")).toBe(true);
}, 120_000);

test("a model being let go loses nothing to an edit that comes at any moment of it", async () => {
  const store = storeWith({ idleMs: 0, checkMs: 1 });
  await store.create("m-race-0001", "blank");
  for (let i = 1; i <= 60; i++) {
    const p = await page(await hubOf(store, "m-race-0001"), "m-race-0001", `page-${i}`);
    p.client.submit(level(`level-r${i}`, 10_000 + i));
    // Some leave before their answer, some after: the model may be let go with the write still out.
    if (i % 3 === 0) p.leave();
    await p.drain();
    if (i % 3 !== 0) {
      expect(p.outcomes.map((o) => o.status)).toEqual(["committed"]);
      p.leave();
    }
    if (i % 4 === 0) await pause(i % 5);
    if (i % 20 === 0) await collected();
  }
  const head = await store.head("m-race-0001");
  expect(head.revision).toBe(60);
  expect(Object.keys(head.elements).filter((id) => id.startsWith("level-r"))).toHaveLength(60);
  await store.flush();
  expect(await revisionIn("m-race-0001")).toBe(60);
  expect(letGoLines().length).toBeGreaterThan(3);
}, 60_000);

test("whoever still holds part of a model gets the same one back, and their late edit is kept", async () => {
  const store = storeWith();
  await store.create("m-held-0001", "blank");
  const branch = await (await store.host("m-held-0001")).registry.create({ baseModelId: "m-held-0001", name: "Try", baseRevision: 0, createdBy: "sam" });
  // A guest link or a merge holds one hub and nothing else, with nobody connected.
  const held = await hubOf(store, "m-held-0001", branch.modelId);
  await untilLetGo();
  await gone();
  const late = await page(held, branch.modelId, "page-late");
  late.client.submit(level("level-late", 3000));
  await late.drain();
  expect(late.outcomes.map((o) => o.status)).toEqual(["committed"]);
  expect(await hubOf(store, "m-held-0001", branch.modelId)).toBe(held);
  expect((await store.headFor("m-held-0001", branch.modelId))?.elements["level-late"]).toBeDefined();
  late.leave();
});

test("coming back after it was let go keeps the revision, the undo, and the branches with their names and numbers", async () => {
  const store = storeWith();
  await store.create("m-back-0001", "blank");
  const a = await page(await hubOf(store, "m-back-0001"), "m-back-0001", "page-a");
  a.client.submit(level("level-2", 3000));
  a.client.submit(level("level-3", 6000));
  await a.drain();
  const host = await store.host("m-back-0001");
  const one = await host.registry.create({ baseModelId: "m-back-0001", name: "Option 1", baseRevision: 1, createdBy: "sam" });
  const b = await page(await hubOf(store, "m-back-0001", one.modelId), one.modelId, "page-b");
  b.client.submit(level("level-b", 9000));
  await b.drain();
  const before = { registry: host.registry.snapshot(), history: host.main.store.headWithHistory(), branch: await store.headFor("m-back-0001", one.modelId) };
  a.leave();
  b.leave();
  await untilLetGo();
  await gone();

  const again = await store.host("m-back-0001");
  expect(again.registry.snapshot()).toEqual(before.registry);
  expect(again.main.store.headWithHistory()).toEqual(before.history);
  expect(await store.headFor("m-back-0001", one.modelId)).toEqual(before.branch);
  const c = await page(await hubOf(store, "m-back-0001"), "m-back-0001", "page-c");
  c.client.submit(level("level-4", 12_000));
  await c.drain();
  expect(c.outcomes).toMatchObject([{ status: "committed", revision: 3 }]);
  c.leave();
});

test("a model with an edit that isn't saved yet stays, however full the memory is", async () => {
  let failing = false;
  const errors = jest.spyOn(console, "error").mockImplementation(() => {});
  const full = { used: 95, limit: 100 };
  const store = new ModelStore(dir, undefined, async (target, data) => {
    if (failing) throw new Error("the disk is full");
    await writeFile(`${target}.tmp`, data);
    await rename(`${target}.tmp`, target);
  }, undefined, undefined, undefined, { checkMs: 2, idleMs: 0, heap: () => full });
  stores.push(store);
  await store.create("m-unsaved-1", "blank");
  const a = await page(await hubOf(store, "m-unsaved-1"), "m-unsaved-1", "page-a");
  await a.drain();
  failing = true;
  a.client.submit(level("level-2", 3000));
  await pause(20);
  a.leave();
  await pause(100);
  expect(errors).toHaveBeenCalled();
  expect(letGoLines()).toEqual([]);
  failing = false;
  await untilLetGo();
  expect(await revisionIn("m-unsaved-1")).toBe(1);
});

test("large files are read one at a time, and small models don't wait for them", async () => {
  await bigFile("m-large-001", 3 * MiB);
  await bigFile("m-large-002", 3 * MiB);
  let room = false;
  const store = storeWith({ largeFileBytes: MiB, waitMs: 60_000, collectEveryMs: 60_000, collect: () => {}, heap: () => (room ? empty : { ...empty, used: empty.limit }) });
  await store.create("m-small-001", "blank");
  const opened: string[] = [];
  const large: Promise<number>[] = [];
  for (const id of ["m-large-001", "m-large-002"]) {
    large.push(store.head(id).then(() => opened.push(id)));
    // Each looks at its file before it joins the line, and two looks can end in either order.
    await pause(20);
  }
  expect((await store.head("m-small-001")).revision).toBe(0);
  expect(opened).toEqual([]);
  room = true;
  await Promise.all(large);
  expect(opened).toEqual(["m-large-001", "m-large-002"]);
});

/** A saved model with 40 changes in its history. */
async function withHistory(modelId: string): Promise<number> {
  const store = storeWith();
  await store.create(modelId, "blank");
  const { sequencer } = (await store.host(modelId)).main;
  for (let i = 1; i <= 40; i++) await sequencer.submit({ idempotencyKey: `h-${i}`, baseRevision: i - 1, actor: { id: "sam", name: "Sam", kind: "human" }, command: level(`level-h${i}`, i * 3000) });
  await store.flush();
  return (await stat(path.join(dir, `${modelId}.json`))).size;
}

test("a file whose guess is more than the whole heap is still read when it fits", async () => {
  const bytes = await withHistory("m-large-007");
  const store = storeWith({ largeFileBytes: 0, waitMs: 50, collect: () => {}, heap: () => ({ used: 0, limit: bytes }) });
  expect((await store.head("m-large-007")).revision).toBe(40);
});

test("memory is collected in steps: what nothing can reach goes, and no collection is forced", async () => {
  const seen: { readonly kind: number; readonly flags: number }[] = [];
  const note = (entries: readonly object[]) => { for (const entry of entries) if ("detail" in entry) seen.push(entry.detail as { kind: number; flags: number }); };
  const observer = new PerformanceObserver((list) => note(list.getEntries()));
  let gone = false;
  const registry = new FinalizationRegistry(() => { gone = true; });
  // In a function of its own, so that nothing here still names it.
  (() => registry.register({ words: "unused ".repeat(1000) }, null))();
  await collected();
  await pause(20);
  gone = false;
  (() => registry.register({ words: "unused ".repeat(1000) }, null))();
  observer.observe({ entryTypes: ["gc"] });
  OPEN_MODEL_LIMITS.collect();
  // Still there: it takes its time, and the server answers meanwhile.
  expect(gone).toBe(false);
  for (let i = 0; !gone && i < 1000; i++) await pause(10);
  note(observer.takeRecords());
  observer.disconnect();
  expect(gone).toBe(true);
  expect(seen.some(({ kind }) => kind === constants.NODE_PERFORMANCE_GC_INCREMENTAL)).toBe(true);
  expect(seen.filter(({ flags }) => (flags & constants.NODE_PERFORMANCE_GC_FLAGS_FORCED) !== 0)).toEqual([]);
}, 20_000);

test("a large model isn't refused while the memory it waits for is still being collected", async () => {
  await bigFile("m-large-009", 2 * MiB);
  let room = false;
  const collect = () => void setTimeout(() => { room = true; }, 100);
  const store = storeWith({ largeFileBytes: MiB, waitMs: 20, collectEveryMs: 60_000, collectMs: 5000, collect, heap: () => (room ? empty : { ...empty, used: empty.limit }) });
  expect((await store.head("m-large-009")).modelId).toBe("m-large-009");
});

test("a large file that fills the heap while it is read is refused, and opens once there is room", async () => {
  await withHistory("m-large-008");
  let looks = 0, room = false;
  const store = storeWith({ largeFileBytes: 0, waitMs: 50, collectEveryMs: 10, collect: () => {}, heap: () => (room || (looks += 1) < 10 ? empty : { ...empty, used: empty.limit }) });
  await expect(store.head("m-large-008")).rejects.toThrow("as many large models open");
  room = true;
  expect((await store.head("m-large-008")).revision).toBe(40);
});

test("full memory alone leaves a model used moments ago, and a large one waiting for room doesn't", async () => {
  await bigFile("m-large-004", 2 * MiB);
  // 70 % full. The large model takes 12 MB to read, which is over 90 %.
  const crowded = { used: 28 * MiB, limit: 40 * MiB };
  const store = storeWith({ idleMs: 60_000, largeFileBytes: MiB, collect: () => {}, heap: () => (letGoLines().length > 0 ? empty : crowded) });
  for (const id of ["m-recent-01", "m-recent-02"]) await store.create(id, "blank");
  await store.head("m-recent-01");
  // Opening another one looks at the memory too.
  await store.head("m-recent-02");
  await pause(100);
  expect(lines("warn", "memory is filling up")).toHaveLength(1);
  expect(letGoLines()).toEqual([]);

  expect((await store.head("m-large-004")).modelId).toBe("m-large-004");
  await untilLetGo(2);
  expect(letGoLines()).toMatchObject([{ why: "memory" }, { why: "memory" }]);
});

test("full memory lets go of a model used a while ago, and of a recent one when it is nearly full", async () => {
  const store = storeWith({ idleMs: 60_000, graceMs: 150, heap: () => ({ used: 70, limit: 100 }) });
  await store.create("m-older-001", "blank");
  await store.head("m-older-001");
  await pause(50);
  expect(letGoLines()).toEqual([]);
  await untilLetGo();

  let heap = { used: 70, limit: 100 };
  const patient = storeWith({ idleMs: 60_000, graceMs: 60_000, heap: () => heap });
  await patient.head("m-older-001");
  await pause(50);
  expect(letGoLines()).toHaveLength(1);
  heap = { used: 95, limit: 100 };
  await untilLetGo(2);
});

/**
 * 550 MB of 1,000 is in use, 100 MB of it by each model in memory, so nothing is let go for that alone. The large model
 * takes 420 MB to read, which makes 970 of the 900 it may be. A model gives its memory back once it is let go and collected.
 */
async function needingRoom(modelId: string, inUse = 550) {
  await bigFile(modelId, 2 * MiB);
  let used = inUse * MiB;
  return {
    checkMs: 60_000, idleMs: 60_000, waitMs: 2000, collectEveryMs: 20, collectMs: 0, largeFileBytes: MiB,
    readPerFileByte: 420 * MiB / (await stat(path.join(dir, `${modelId}.json`))).size,
    collect: () => { used = (inUse - 100 * letGoLines().length) * MiB; },
    heap: () => ({ used, limit: 1000 * MiB }),
  } satisfies Partial<OpenModelLimits>;
}

test("a large model gets the room an unused one holds, though the heap isn't crowded yet", async () => {
  const store = storeWith(await needingRoom("m-large-005"));
  await store.create("m-unused-01", "blank");
  await store.head("m-unused-01");
  expect((await store.head("m-large-005")).modelId).toBe("m-large-005");
  expect(letGoLines()).toMatchObject([{ why: "memory" }]);
});

test("models go one after another until the large one fits", async () => {
  // One of them would count for all the room that is missing, but gives back less.
  const store = storeWith({ ...await needingRoom("m-large-006", 700), keptPerFileByte: 1000 * MiB });
  for (const id of ["m-unused-01", "m-unused-02", "m-unused-03", "m-unused-04"]) {
    await store.create(id, "blank");
    await store.head(id);
  }
  expect((await store.head("m-large-006")).modelId).toBe("m-large-006");
  expect(letGoLines().length).toBeGreaterThanOrEqual(3);
});

test("a large model waiting for room doesn't get it from a model someone is on, or one that isn't saved", async () => {
  let failing = false;
  jest.spyOn(console, "error").mockImplementation(() => {});
  const store = new ModelStore(dir, undefined, async (target, data) => {
    if (failing && target.includes("m-unsaved-2")) throw new Error("the disk is full");
    await writeFile(`${target}.tmp`, data);
    await rename(`${target}.tmp`, target);
  }, undefined, undefined, undefined, { ...await needingRoom("m-large-007"), waitMs: 200, recheckMs: 5 });
  stores.push(store);
  for (const id of ["m-in-use-01", "m-unsaved-2"]) await store.create(id, "blank");
  const on = await page(await hubOf(store, "m-in-use-01"), "m-in-use-01", "page-on");
  const left = await page(await hubOf(store, "m-unsaved-2"), "m-unsaved-2", "page-left");
  failing = true;
  left.client.submit(level("level-2", 3000));
  await pause(20);
  left.leave();
  await expect(store.head("m-large-007")).rejects.toThrow(ModelsBusy);
  expect(letGoLines()).toEqual([]);

  failing = false;
  on.leave();
  expect((await store.head("m-large-007")).modelId).toBe("m-large-007");
  await store.flush();
  expect(await revisionIn("m-unsaved-2")).toBe(1);
});

test("with no room for a large model, it is refused with words to show, and opens once there is", async () => {
  await bigFile("m-large-003", 2 * MiB);
  let room = false;
  let collections = 0;
  const store = storeWith({ largeFileBytes: MiB, waitMs: 40, collectEveryMs: 60_000, collect: () => { collections += 1; }, heap: () => (room ? empty : { ...empty, used: empty.limit }) });
  await expect(store.head("m-large-003")).rejects.toThrow(ModelsBusy);
  expect(collections).toBe(1);
  room = true;
  expect((await store.head("m-large-003")).modelId).toBe("m-large-003");
});

test("a list asks about a model that was let go without opening it, also when its file changed", async () => {
  const store = storeWith();
  await store.create("m-list-0001", "blank");
  await store.head("m-list-0001");
  const summary = await store.summaryOf("m-list-0001");
  expect(summary).toMatchObject({ revision: 0, elements: 1, levels: ["Level 1"] });
  await untilLetGo();
  await gone();
  for (let i = 0; i < 5; i++) expect(await store.summaryOf("m-list-0001")).toEqual(summary);
  expect(await store.revisionOf("m-list-0001", null)).toBe(0);
  // Still the one time it was let go: nothing opened it.
  await pause(60);
  expect(letGoLines()).toHaveLength(1);

  await bigFile("m-list-0001", 2000);
  expect((await store.summaryOf("m-list-0001")).elements).toBeGreaterThan(1);
  await pause(60);
  expect(letGoLines()).toHaveLength(1);
});

test("a model deleted while something still holds it is not written again", async () => {
  const store = storeWith();
  await store.create("m-gone-0001", "blank");
  const held = await hubOf(store, "m-gone-0001");
  await untilLetGo();
  await store.remove("m-gone-0001");
  jest.spyOn(console, "error").mockImplementation(() => {});
  const late = await page(held, "m-gone-0001", "page-late");
  late.client.submit(level("level-late", 3000));
  await late.drain();
  expect(late.outcomes.filter((o) => o.status === "committed")).toEqual([]);
  late.leave();
  await expect(stat(path.join(dir, "m-gone-0001.json"))).rejects.toThrow();
  await expect(store.head("m-gone-0001")).rejects.toThrow();
});
