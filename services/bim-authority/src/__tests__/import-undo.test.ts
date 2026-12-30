/**
 * @jest-environment node
 *
 * A linked model's import is saved in chunks, then its record, then its floor plans, and one undo (`wholeImport`)
 * takes all of them back as one revision. Fails without it: each undo takes back one save, and the later ones object.
 */
import { asElementId, canonicalJson, elementValues, executeCommand, undoneRevisions, type Actor, type Command, type ModelState } from "@permitzip/bim-kernel";
import { commandDigest, InMemoryBranchHost, PROTOCOL_FEATURES, serverProtocol, SyncClient, type ClientMessage } from "@permitzip/bim-sync";
import { previewImport } from "@permitzip/bim-sync/import-land";
import { readIfcSource } from "@permitzip/bim-ifc";
import { architectureAndStructure, hostModel } from "../../../../packages/bim-ifc/__tests__/i9-fixtures";
import { landImportOnBranch } from "../import";

const rao: Actor = { id: "user-rao", name: "J. Rao", kind: "human" };
const kim: Actor = { id: "user-kim", name: "D. Kim", kind: "human" };
const source = readIfcSource(architectureAndStructure().text, { sourceId: "ver-1", label: "Main St shell", disciplines: ["architecture", "structure"] });
const file = { ...source, file: { digest: `sha384:${"a".repeat(96)}`, schema: "IFC4", placement: { dx: 0, dy: 0, dz: 0, rotationDeg: 0 } } };

async function land() {
  const host = await InMemoryBranchHost.start({ ...hostModel(), modelId: "site-1" });
  const main = await host.main.store.head();
  const result = await landImportOnBranch({
    createBranch: (input) => host.registry.create({ baseModelId: "site-1", ...input }),
    closeBranch: async (id) => void (await host.registry.close(id)),
    openBranch: async (id) => {
      const served = await host.open(id);
      if (!served) throw new Error(`branch ${id} not served`);
      return served.sequencer;
    },
  }, { main, source: file, referenceId: "ref-1", sourceKey: "v1", branchName: "Shell", actor: rao, chunkSize: 3, floorPlans: true });
  if (result.status !== "done") throw new Error(`expected done, got ${result.status}`);
  const served = await host.open(result.branch.modelId);
  if (!served) throw new Error("branch not served");
  const first = result.report.firstSave;
  if (!first) throw new Error("the report doesn't say where the import starts");
  let sent = 0;
  const send = async (command: unknown, actor: Actor = rao) => {
    const head = await served.store.head();
    return served.sequencer.submit({ idempotencyKey: `undo-test-${++sent}`, baseRevision: head.revision, actor, clientSessionId: `tab-${actor.id}`, command: command as Command });
  };
  return { main, result, first, send, store: served.store, head: () => served.store.head(), undoAll: (actor?: Actor) => send({ type: "undo", revision: first.revision, wholeImport: true }, actor) };
}

/** What a model holds, whatever number of saves it took. */
const holds = (m: ModelState) => canonicalJson({
  elements: Object.fromEntries(elementValues(m.elements).map((el) => [el.id, { ...el, version: 0, authoredRev: {} }])),
  connections: [...m.connections].sort((a, b) => a.id.localeCompare(b.id)),
  settings: m.settings,
});
const wallOf = (m: ModelState) => {
  const wall = elementValues(m.elements).find((el) => el.kind === "wall" && el.id.startsWith("imp."));
  if (wall?.kind !== "wall") throw new Error("no imported wall");
  return wall;
};

it("one undo takes back every save, leaving the branch as it started, and undoing that brings the import back", async () => {
  const p = await land();
  const imported = await p.head();
  const saves = await p.store.changesSince(p.result.branch.baseRevision);
  expect(new Set(saves.map((cs) => cs.command.type))).toEqual(new Set(["import_elements", "batch_documents"]));
  expect(saves.length).toBeGreaterThan(4);
  expect(p.first).toEqual({ modelId: p.result.branch.modelId, revision: saves[0]?.revision });

  expect(await p.undoAll()).toMatchObject({ status: "committed", revision: imported.revision + 1 });
  expect(holds(await p.head())).toBe(holds(p.main));
  expect([...undoneRevisions(await p.store.changesSince(p.result.branch.baseRevision))].sort((a, b) => a - b)).toEqual(saves.map((cs) => cs.revision));
  expect(await p.undoAll()).toMatchObject({ status: "rejected", error: { code: "undo_refused", message: "This import is already undone" } });

  expect(await p.send({ type: "undo", revision: imported.revision + 1 })).toMatchObject({ status: "committed" });
  expect(holds(await p.head())).toBe(holds(imported));
  expect(await p.undoAll()).toMatchObject({ status: "committed" });
  expect(holds(await p.head())).toBe(holds(p.main));
});

it("a later chunk or the import record cannot stand in for the first save and undo only the tail", async () => {
  const p = await land();
  const before = await p.head();
  const saves = await p.store.changesSince(p.result.branch.baseRevision);
  const later = saves.filter((cs) => cs.command.type === "import_elements" && cs.revision !== p.first.revision);
  expect(later.length).toBeGreaterThan(1);
  for (const { revision } of later) {
    expect(await p.send({ type: "undo", revision, wholeImport: true })).toMatchObject({ status: "rejected" });
    expect((await p.head()).revision).toBe(before.revision);
  }
  expect(holds(await p.head())).toBe(holds(before));
});

it("without it, undoing the first save alone is refused", async () => {
  const p = await land();
  expect(await p.send({ type: "undo", revision: p.first.revision })).toMatchObject({ status: "rejected" });
});

it("a save undone on its own stays undone, and the rest still goes in one step", async () => {
  const p = await land();
  expect(await p.send({ type: "undo", revision: (await p.head()).revision })).toMatchObject({ status: "committed" });
  expect(await p.undoAll()).toMatchObject({ status: "committed" });
  expect(holds(await p.head())).toBe(holds(p.main));
});

it("work done since on what it brought in is never lost: it is refused and nothing changes, until that work is undone", async () => {
  const p = await land();
  const wall = wallOf(await p.head());
  const move = { type: "move_elements", ids: [wall.id], delta: { x: 0, y: 250 } };
  expect(await p.send(move, kim)).toMatchObject({ status: "committed" });
  const edited = await p.head();
  expect(await p.undoAll()).toMatchObject({ status: "rejected", error: { code: "undo_refused", message: expect.stringContaining("D. Kim changed this since") as unknown } });
  expect(holds(await p.head())).toBe(holds(edited));
  expect(await p.send({ type: "undo", revision: edited.revision }, kim)).toMatchObject({ status: "committed" });
  expect(await p.undoAll()).toMatchObject({ status: "committed" });
  expect(holds(await p.head())).toBe(holds(p.main));
});

it("work done since on something else stays", async () => {
  const p = await land();
  expect(await p.send({ type: "create_level", levelId: "lvl-own", name: "Penthouse", elevationMm: 90_000 })).toMatchObject({ status: "committed" });
  expect(await p.undoAll()).toMatchObject({ status: "committed" });
  const left = await p.head();
  expect(left.elements[asElementId("lvl-own")]).toMatchObject({ kind: "level", name: "Penthouse" });
  expect(elementValues(left.elements).filter((el) => el.id.startsWith("imp."))).toEqual([]);
});

it("only the person who imported it can, and only an import can be undone this way", async () => {
  const p = await land();
  expect(await p.undoAll(kim)).toMatchObject({ status: "rejected", error: { message: expect.stringContaining("You can only undo your own changes") as unknown } });
  expect(await p.send({ type: "create_level", levelId: "lvl-own", name: "Penthouse", elevationMm: 90_000 })).toMatchObject({ status: "committed" });
  const { revision } = await p.head();
  expect(await p.send({ type: "undo", revision, wholeImport: true })).toMatchObject({ status: "rejected", error: { message: expect.stringContaining("didn't start a linked model's import") as unknown } });
});

it("a preview saves nothing, so its report names no save to undo", async () => {
  const preview = await previewImport({ main: { ...hostModel(), modelId: "site-1" }, source: file, referenceId: "ref-1", sourceKey: "v1", actor: rao, meshFiles: false });
  if (preview.status !== "done") throw new Error(preview.status);
  expect(preview.report.firstSave).toBeUndefined();
});

it("a whole import retry waits for a compatible server and checks for an earlier save", async () => {
  const p = await land();
  const model = await p.head();
  const sent: ClientMessage[] = [];
  const client = new SyncClient({ send: wire => { sent.push(JSON.parse(wire) as ClientMessage); }, close: () => {} }, rao, {}, 60_000, { modelId: model.modelId, meter: null });
  const key = "retry-conversion";
  const command = { type: "undo", revision: p.first.revision, wholeImport: true } as const;
  const welcome = (supports: boolean) => {
    const protocol = serverProtocol([PROTOCOL_FEATURES.saveReceipts, ...(supports ? [PROTOCOL_FEATURES.historyUndoImport] : [])]);
    client.receive(JSON.stringify({ type: "welcome", protocol, canWrite: true, branch: p.result.branch, model }));
    expect(client.branch()?.modelId).toBe(model.modelId);
    expect(client.confirmedModel()?.revision).toBe(model.revision);
    expect(client.importUndoAvailable()).toBe(supports);
  };
  const commands = () => sent.filter((m) => m.type === "command");
  try {
    client.opened();
    welcome(true);
    client.rememberHistory(await p.store.changesSince(p.result.branch.baseRevision));
    expect(client.submit(command, { idempotencyKey: key })).toMatchObject({ ok: true });
    expect(commands()).toHaveLength(1);
    client.closed();
    client.opened();
    client.resendPending();
    welcome(false);
    client.resendPending();
    expect(commands()).toHaveLength(1);
    expect(client.view()).toBe(client.confirmedModel());
    expect(client.saveState()).toMatchObject({ pending: 1, unconfirmed: true, message: expect.stringMatching(/import/) });
    expect(sent.filter((m) => m.type === "read_save_receipt")).toEqual([{ type: "read_save_receipt", idempotencyKey: key, commandDigest: commandDigest(command) }]);
    client.receive(JSON.stringify({ type: "save_receipt", idempotencyKey: key, outcome: null }));
    expect(client.saveState().pending).toBe(1);
    client.closed();
    client.opened();
    welcome(true);
    expect(commands()).toHaveLength(2);
    expect(commands()[1]).toEqual(commands()[0]);
  } finally {
    client.dispose();
  }
});

it("accepts the first actual save when the preceding input chunk was entirely set aside", async () => {
  const p = await land();
  const model = await p.head();
  const saves = await p.store.changesSince(p.result.branch.baseRevision);
  const [first, ...rest] = saves;
  if (!first?.clientSessionId || first.command.type !== "import_elements") throw new Error("missing first chunk");
  const undo = { type: "undo", revision: first.revision, wholeImport: true } as const;
  const shifted = { ...first, command: { ...first.command, chunk: 2, of: first.command.of + 1 } };
  expect(first.command.startsImport).toBe(true);
  const restored = executeCommand(model, undo, { actorId: rao.id, history: [shifted, ...rest] });
  if (!restored.ok) throw new Error(restored.error.message);
  expect(holds(restored.model)).toBe(holds(p.main));
});
