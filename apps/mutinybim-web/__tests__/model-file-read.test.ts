/** @jest-environment node */
import { constants } from "node:buffer";
import { mkdtemp, open, readFile, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Actor, BimElement, Changeset, Command } from "@permitzip/bim-kernel";
import { readInsideSavedJson } from "@permitzip/bim-mcp/saved-json";
import type { InMemoryBranchHost, InMemoryHostSnapshot } from "@permitzip/bim-sync";
import { writeParts } from "../src/model-file-bytes";
import { readModelFile } from "../src/model-file-read";
import { ModelStore } from "../src/models";

/** #2824: a model that saved could not be opened again once its file passed what one string holds. */
const sam: Actor = { id: "sam", name: "Sam \u201cé\u201d", kind: "human" };
const modelId = "m-file-read";
let dir: string;
let file: string;
let seq = 0;

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "mutiny-file-read-"));
  file = path.join(dir, `${modelId}.json`);
});
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

async function edit(host: InMemoryBranchHost, on: string, command: Command): Promise<number> {
  const { sequencer } = (await host.open(on)) ?? host.main;
  const outcome = await sequencer.submit({ idempotencyKey: `file-read-${(seq += 1)}`, baseRevision: (await sequencer.head()).revision, actor: sam, command });
  expect(outcome).toMatchObject({ status: "committed" });
  return (await sequencer.head()).revision;
}
const scale = (value: number): Command => ({ type: "set_view_properties", viewId: "plan", props: { scale: value } });
const hiddenElementIds = Array.from({ length: 50 }, (_, i) => `part-${i}`);

/** A view with a long list, its scale changed three times on Main and twice on a branch. */
async function saved() {
  const store = new ModelStore(dir);
  await store.create(modelId, "blank");
  const host = await store.host(modelId);
  const forked = await edit(host, modelId, { type: "create_view", viewId: "plan", name: "Plan", viewType: "floor_plan", cropMin: { x: 0, y: 0 }, cropMax: { x: 9000, y: 9000 }, props: { level: "Level 1", hiddenElementIds } } as Command);
  const branch = await host.registry.create({ baseModelId: modelId, baseRevision: forked, createdBy: sam.id, name: "Study" });
  for (const value of [48, 96, 24]) await edit(host, modelId, scale(value));
  for (const value of [12, 192]) await edit(host, branch.modelId, scale(value));
  await store.flush();
  return host;
}

test("a saved file past what one string holds opens with all of its history, and gives up its head for a picture", async () => {
  const host = await saved();
  const written = await readFile(file);
  // Spaces between two changesets cost nothing to make and nothing to keep. Reading the file as one string fails on them all the same.
  const middle = written.indexOf(`"history":[`) + `"history":[`.length;
  const spaces = Buffer.alloc(16 * 1024 * 1024, " ");
  const handle = await open(file, "w");
  try {
    await writeParts(handle, [written.subarray(0, middle), ...Array.from({ length: Math.ceil(constants.MAX_STRING_LENGTH / spaces.length) }, () => spaces), written.subarray(middle)]);
  } finally { await handle.close(); }
  expect((await stat(file)).size).toBeGreaterThan(constants.MAX_STRING_LENGTH);
  await expect(readFile(file, "utf8")).rejects.toThrow();

  const reopened = await new ModelStore(dir).host(modelId);
  expect(await reopened.snapshot()).toEqual(await host.snapshot());
  expect(await readInsideSavedJson(file, ["host", "main", "head"])).toEqual(await host.main.sequencer.head());
}, 60_000);

test("a file reads as JSON.parse reads it, wherever a read ends", async () => {
  await saved();
  const text = await readFile(file, "utf8");
  for (const chunkBytes of [5, 1000, undefined]) expect(JSON.stringify(await readModelFile(file, chunkBytes === undefined ? {} : { chunkBytes }))).toBe(text);
});

test("records opened from a file share what a change left alone, as they did before it was saved", async () => {
  await saved();
  const { host } = await readModelFile(file) as { readonly host: InMemoryHostSnapshot };
  const hidden = new Set<unknown>();
  const records = new Set<unknown>();
  const see = (record: BimElement | null | undefined) => {
    if (!record) return;
    records.add(record);
    hidden.add((record as { props?: Record<string, unknown> }).props?.hiddenElementIds);
  };
  const changes: readonly Changeset[] = [...host.main.history, ...Object.values(host.copies).flat()];
  for (const change of changes) {
    see(change.before?.plan);
    change.elements.filter(({ id }) => id === "plan").forEach(see);
  }
  // Six changes wrote the list eleven times. It is in memory once.
  expect(changes).toHaveLength(6);
  expect([...hidden]).toEqual([hiddenElementIds]);
  // What one change left is the very record the next one started from. The branch starts again from an older one.
  const [, second, third, fourth] = host.main.history;
  expect(third!.before!.plan).toBe(second!.elements.find(({ id }) => id === "plan"));
  expect(fourth!.before!.plan).toBe(third!.elements.find(({ id }) => id === "plan"));
  expect(records.size).toBeLessThan(11);
});

test("no write is given 2 GiB at once, which Node can't count", async () => {
  const part = Buffer.alloc(20 * 1000 * 1000);
  const parts = Array.from({ length: 125 }, () => part);
  const calls: number[] = [];
  const handle = {
    writev: async (group: readonly Buffer[]) => {
      const bytesWritten = group.reduce((sum, { length }) => sum + length, 0);
      calls.push(bytesWritten);
      return { bytesWritten };
    },
    write: async () => { throw new Error("nothing was left to write"); },
  } as unknown as Parameters<typeof writeParts>[0];
  await writeParts(handle, parts);
  expect(calls.reduce((sum, size) => sum + size, 0)).toBe(parts.length * part.length);
  expect(Math.max(...calls)).toBeLessThan(2 ** 31);
});
