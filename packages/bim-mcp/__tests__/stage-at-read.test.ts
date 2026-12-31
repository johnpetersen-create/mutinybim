/**
 * @jest-environment node
 *
 * #2350: `schedule.stageAt` through the core tools. A script declares
 * `reads.stageAt` with element ids and saved revisions; the host resolves them
 * on the model server (`version_list`) and reads only those elements and the
 * stages they store at each revision (`state_at`). The runner gets one row per
 * element: assigned (with the stage as saved then), unassigned, absent or
 * unread. Undeclared revisions or ids, an unknown version and a host without
 * saved versions are refused in words. Nothing is saved.
 */
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { asElementId, type Actor, type Command } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { AgentSession } from "@permitzip/bim-sync";
import { LOCAL_SCHEMAS, createBimToolServer } from "@permitzip/bim-mcp";
import { LOCAL_RUNS_WHERE, createLocalHost, startInMemoryModelServer, starterModel, type LocalModelServer } from "@permitzip/bim-mcp/local";
import { KIT_EXAMPLE_SOURCES, modelSliceSchema, sliceModel } from "@permitzip/bim-script";
import { runConnectedScript, runScriptThroughCoreTools } from "../src/examples";

const REPO_ROOT = resolve(__dirname, "../../..");
const MODEL = "stage-at";
const avery: Actor = { id: "user-avery", name: "Avery", kind: "human" };

function wall(id: string, y: number): Command {
  return { type: "create_element", elementId: asElementId(id), kind: "wall", levelId: asElementId("level-1"), placement: { kind: "line", start: { x: 0, y }, end: { x: 4000, y } }, size: { thicknessMm: 200 } } as Command;
}

/** A report-only script reading stages at saved revisions. */
function script(reads: { ids: string[]; at: (string | number)[] }, body: string): string {
  return `import { defineScript, schedule } from "@permitzip/bim-script";
export default defineScript({
  kind: "layout",
  reads: { stageAt: ${JSON.stringify(reads)} },
  parameters: {},
  run(ctx) {
    ${body}
  },
});
`;
}

let models: LocalModelServer;
let client: Client;
let dispose: () => void;
let saved: { early: string; late: string; lateRevision: number };

beforeAll(async () => {
  installFirstPartyAddOns();
  models = startInMemoryModelServer({ branches: true, seededModelsOnly: true });
  await models.seed(starterModel(MODEL));
  const session = await AgentSession.open({ url: models.url, token: "local", modelId: MODEL, actor: avery, socketFactory: models.socketFactory });
  let n = 0;
  const edit = async (command: Command) => {
    const out = await session.edit(command, { idempotencyKey: `stage-at-${++n}` });
    if (out.status !== "saved") throw new Error(JSON.stringify(out));
  };
  const save = async (name: string) => {
    const answer = await session.request({ type: "version_save", name });
    if (answer.type !== "version_saved") throw new Error(JSON.stringify(answer));
    return answer.version;
  };
  await edit({ type: "add_construction_stage", stageId: "shell", name: "Shell", plannedStart: "2027-01-05", plannedFinish: "2027-02-20" } as Command);
  await edit({ type: "add_construction_stage", stageId: "fitout", name: "Fit-out" } as Command);
  await edit(wall("w-1", 0));
  await edit(wall("w-2", 3000));
  await edit(wall("w-4", 9000));
  await edit({ type: "set_construction_stage", elementIds: ["w-1", "w-4"], stageId: "shell" } as Command);
  const early = await save("Stage plan A");
  await edit({ type: "set_construction_stage", elementIds: ["w-1"], stageId: "fitout" } as Command);
  await edit({ type: "set_construction_stage", elementIds: ["w-2"], stageId: "shell" } as Command);
  await edit(wall("w-3", 6000));
  const late = await save("Stage plan B");
  saved = { early: early.versionId, late: late.versionId, lateRevision: late.revision };
  session.close();
  const host = createLocalHost({ server: models, repoRoot: REPO_ROOT });
  dispose = () => host.dispose();
  const server = createBimToolServer({ host, schemas: LOCAL_SCHEMAS, runsWhere: LOCAL_RUNS_WHERE });
  client = new Client({ name: "stage-at-test", version: "1.0.0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(b), client.connect(a)]);
}, 120_000);

afterAll(async () => {
  await client?.close();
  dispose?.();
  await models?.close();
});

const reportOf = async (source: string) => {
  const run = await runConnectedScript(client, { model_id: MODEL }, source, { apply: false, acceptReports: true });
  return { run, report: Object.fromEntries(((run.preview?.report ?? []) as { label: string; value: unknown }[]).map((r) => [r.label, r.value])) };
};

type Row = { id: string; state: string; stageId?: string; stage?: { name: string } | null };

it("reads each element's stage at two saved versions, by name and by revision number, and saves nothing", async () => {
  const before = await models.head(MODEL);
  const { run, report } = await reportOf(script({ ids: ["w-1", "w-2", "w-3"], at: ["Stage plan A", saved.lateRevision] }, `
    ctx.report("A", schedule.stageAt(ctx, { at: "Stage plan A" }));
    ctx.report("B", schedule.stageAt(ctx, { at: ${saved.lateRevision}, ids: ["w-1"] }));
  `));
  expect(run.ok).toBe(true);
  const a = report["A"] as { versionId: string; name: string; rows: Row[]; notAssessed: string[] };
  expect(a).toMatchObject({ versionId: saved.early, name: "Stage plan A", notAssessed: [] });
  expect(a.rows).toEqual([
    { id: "w-1", state: "assigned", kind: "wall", stageId: "shell", stage: { id: "shell", name: "Shell", order: 0, start: "2027-01-05", finish: "2027-02-20" } },
    { id: "w-2", state: "unassigned", kind: "wall" },
    { id: "w-3", state: "absent" },
  ]);
  const b = report["B"] as { revision: number; versionId: string; rows: Row[] };
  expect(b).toMatchObject({ revision: saved.lateRevision, versionId: saved.late });
  expect(b.rows).toEqual([{ id: "w-1", state: "assigned", kind: "wall", stageId: "fitout", stage: { id: "fitout", name: "Fit-out", order: 1 } }]);
  expect(await models.head(MODEL)).toEqual(before);
}, 120_000);

it("compares two saved versions with schedule.stageChanges and filters with onlyChanged", async () => {
  const before = await models.head(MODEL);
  const { run, report } = await reportOf(script({ ids: ["w-1", "w-2", "w-3", "w-4"], at: ["Stage plan A", "Stage plan B"] }, `
    ctx.report("all", schedule.stageChanges(ctx, { from: "Stage plan A", to: "Stage plan B" }));
    ctx.report("changed", schedule.stageChanges(ctx, { from: "Stage plan A", to: "Stage plan B", onlyChanged: true }));
    ctx.report("same", schedule.stageChanges(ctx, { from: "Stage plan A", to: "Stage plan A", onlyChanged: true }));
  `));
  expect(run.ok).toBe(true);
  const all = report["all"] as {
    from: { versionId: string; name: string };
    to: { versionId: string; name: string };
    onlyChanged: boolean;
    counts: { changed: number; unchanged: number; unread: number };
    rows: { id: string; status: string; from: Row; to: Row }[];
    notAssessed: string[];
  };
  expect(all).toMatchObject({
    from: { versionId: saved.early, name: "Stage plan A" },
    to: { versionId: saved.late, name: "Stage plan B" },
    onlyChanged: false,
    counts: { changed: 3, unchanged: 1, unread: 0 },
    notAssessed: [],
  });
  expect(all.rows.map((r) => [r.id, r.status, r.from.state, r.to.state])).toEqual([
    ["w-1", "changed", "assigned", "assigned"],
    ["w-2", "changed", "unassigned", "assigned"],
    ["w-3", "changed", "absent", "unassigned"],
    ["w-4", "unchanged", "assigned", "assigned"],
  ]);
  const changed = report["changed"] as typeof all;
  expect(changed.onlyChanged).toBe(true);
  expect(changed.counts).toEqual({ changed: 3, unchanged: 1, unread: 0 });
  expect(changed.rows.map((r) => r.id)).toEqual(["w-1", "w-2", "w-3"]);
  expect(changed.rows[0]?.from.stage?.name).toBe("Shell");
  expect(changed.rows[0]?.to.stage?.name).toBe("Fit-out");
  const same = report["same"] as typeof all;
  expect(same.counts).toEqual({ changed: 0, unchanged: 4, unread: 0 });
  expect(same.rows).toEqual([]);
  expect(await models.head(MODEL)).toEqual(before);
}, 120_000);

it("feeds saved stage history into installed-status progress via schedule.progressVsBaseline without mutating the model", async () => {
  const before = await models.head(MODEL);
  const source = `import { defineScript, schedule } from "@permitzip/bim-script";
export default defineScript({
  kind: "layout",
  reads: { all: true, stageAt: { ids: ["w-1", "w-2", "w-3", "w-4"], at: ["Stage plan A"] } },
  parameters: {},
  run(ctx) {
    const baseline = schedule.stageAt(ctx, { at: "Stage plan A" });
    ctx.report("pv", schedule.progressVsBaseline(ctx, { on: "2027-03-01", baseline }));
  },
});
`;
  const { run, report } = await reportOf(source);
  expect(run.ok).toBe(true);
  const pv = report["pv"] as {
    baseline: { versionId: string; name: string } | null;
    stageHistory: {
      totals: { assessed: number; changed: number; unchanged: number; reassignedOut: number; reassignedIn: number; newlyStaged: number; deferredIncomplete: number };
      stages: { stageId: string; deferredIncompleteCount: number; reassignedOut: { elementId: string; deferredIncomplete: boolean }[] }[];
    };
  };
  expect(pv.baseline).toMatchObject({ versionId: saved.early, name: "Stage plan A" });
  expect(pv.stageHistory.totals).toMatchObject({
    assessed: 4,
    changed: 3,
    unchanged: 1,
    reassignedOut: 1,
    reassignedIn: 1,
    newlyStaged: 1,
    deferredIncomplete: 1,
  });
  const shell = pv.stageHistory.stages.find((s) => s.stageId === "shell");
  expect(shell?.deferredIncompleteCount).toBe(1);
  expect(shell?.reassignedOut[0]).toMatchObject({ elementId: "w-1", deferredIncomplete: true });
  expect(await models.head(MODEL)).toEqual(before);
}, 120_000);

it("refuses an undeclared revision or id, an unknown version and an empty ids list in words", async () => {
  const undeclaredAt = await reportOf(script({ ids: ["w-1"], at: ["Stage plan A"] }, `schedule.stageAt(ctx, { at: "Stage plan B" });`));
  expect(JSON.stringify(undeclaredAt.run)).toContain("this script reads");
  const undeclaredId = await reportOf(script({ ids: ["w-1"], at: ["Stage plan A"] }, `schedule.stageAt(ctx, { at: "Stage plan A", ids: ["w-9"] });`));
  expect(JSON.stringify(undeclaredId.run)).toContain("isn't declared");
  const empty = await reportOf(script({ ids: ["w-1"], at: ["Stage plan A"] }, `schedule.stageAt(ctx, { at: "Stage plan A", ids: [] });`));
  expect(JSON.stringify(empty.run)).toContain("ids is empty");
  const unknown = await reportOf(script({ ids: ["w-1"], at: ["Plan Z"] }, `schedule.stageAt(ctx, { at: "Plan Z" });`));
  expect(JSON.stringify(unknown.run)).toContain('There is no saved version \\"Plan Z\\" on this model');
}, 120_000);

it("says a host without saved versions has nothing to read (the example's start)", async () => {
  const run = await runScriptThroughCoreTools(starterModel("plain"), KIT_EXAMPLE_SOURCES["stage-at"] ?? "", { repoRoot: REPO_ROOT, apply: false, acceptReports: true });
  if (!run.ok) throw new Error(JSON.stringify(run).slice(0, 2000));
  const report = (run.preview?.report ?? []) as { label: string; value: unknown }[];
  expect(report.find((r) => r.label === "Saved stages")?.value).toEqual({ read: false, reason: expect.stringContaining("doesn't keep saved versions") });
}, 120_000);

it("keeps the stage read through the runner boundary", () => {
  const reads = { stageAt: { ids: ["w-1"], at: ["Stage plan A", 3] } };
  const stageAt = { modelId: MODEL, head: 4, notAssessed: [], revisions: [
    { at: "Stage plan A", revision: 2, versionId: "v1", name: "Stage plan A", rows: [{ id: "w-1", state: "absent" as const }] },
    { at: 3, revision: 3, rows: [{ id: "w-1", state: "unassigned" as const, kind: "wall" }] },
  ] };
  const slice = modelSliceSchema.parse(sliceModel(starterModel(MODEL), reads, [], [], {}, { stageAt }));
  expect(slice.reads).toEqual(reads);
  expect(slice.stageAt).toEqual(stageAt);
  // Not declared: not carried.
  expect(modelSliceSchema.parse(sliceModel(starterModel(MODEL), {}, [], [], {}, { stageAt })).stageAt).toBeUndefined();
});
