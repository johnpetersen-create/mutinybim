/**
 * @jest-environment node
 *
 * #2261: `documents.asBuiltDifferences` across saved versions and
 * `documents.feedbackLogSchedule` through the core MCP tools.
 */
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { asElementId, type Actor, type Command } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { AgentSession, SAVED_AS_BUILT_MAX_DIFFERENCES } from "@permitzip/bim-sync";
import { LOCAL_SCHEMAS, createBimToolServer } from "@permitzip/bim-mcp";
import { LOCAL_RUNS_WHERE, createLocalHost, startInMemoryModelServer, starterModel, type LocalModelServer } from "@permitzip/bim-mcp/local";
import { MAX_SLICE_AS_BUILT_DIFFERENCES } from "@permitzip/bim-script";
import { runConnectedScript } from "../src/examples";

const REPO_ROOT = resolve(__dirname, "../../..");
const MODEL = "asbuilt-diff-mcp";
const avery: Actor = { id: "user-avery", name: "Avery", kind: "human" };

function diffScript(from: string, to?: string): string {
  const spec = to ? `{ from: ${JSON.stringify(from)}, to: ${JSON.stringify(to)} }` : `{ from: ${JSON.stringify(from)} }`;
  return `import { documents, defineScript } from "@permitzip/bim-script";
export default defineScript({
  kind: "layout",
  reads: { asBuiltDifferences: ${spec} },
  parameters: {},
  run(ctx) {
    const diff = documents.asBuiltDifferences(ctx);
    ctx.report("AsBuilt", diff);
  },
});
`;
}

let models: LocalModelServer;
let client: Client;
let dispose: () => void;

beforeAll(async () => {
  installFirstPartyAddOns();
  models = startInMemoryModelServer({ branches: true, seededModelsOnly: true });
  await models.seed(starterModel(MODEL));
  const session = await AgentSession.open({ url: models.url, token: "local", modelId: MODEL, actor: avery, socketFactory: models.socketFactory });
  let n = 0;
  const edit = async (command: Command) => {
    const out = await session.edit(command, { idempotencyKey: `asbuilt-${++n}` });
    if (out.status !== "saved") throw new Error(JSON.stringify(out));
  };
  const save = async (name: string) => {
    const answer = await session.request({ type: "version_save", name });
    if (answer.type !== "version_saved") throw new Error(JSON.stringify(answer));
    return answer.version.versionId;
  };

  // Baseline design record
  await edit({ type: "create_element", elementId: asElementId("w-moved"), kind: "wall", levelId: asElementId("level-1"), placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 4000, y: 0 } }, size: { thicknessMm: 150, heightMm: 3000 }, values: { mark: "W-1" } } as Command);
  await edit({ type: "create_element", elementId: asElementId("w-resized"), kind: "wall", levelId: asElementId("level-1"), placement: { kind: "line", start: { x: 0, y: 4000 }, end: { x: 4000, y: 4000 } }, size: { thicknessMm: 150, heightMm: 3000 }, values: { mark: "W-2" } } as Command);
  await save("Design Record");

  // As-built edits: W-1 moved 600 mm north with a field-verify RFI; W-2 resized to 225 mm with NO recorded reason
  await edit({ type: "move_wall", wallId: asElementId("w-moved"), delta: { x: 0, y: 600 } } as Command);
  await edit({
    type: "add_question",
    questions: [{
      questionId: "fv-1",
      type: "field_verify",
      number: "FV-1",
      askOf: "Contractor",
      text: "Shifted W-1 600 mm north to clear existing foundation.",
      anchor: { elementIds: [asElementId("w-moved")] },
    }],
  } as Command);
  await edit({ type: "set_element_thickness", elementIds: [asElementId("w-resized")], thicknessMm: 225 } as Command);
  await save("As-Built");

  session.close();
  const host = createLocalHost({ server: models, repoRoot: REPO_ROOT });
  dispose = () => host.dispose();
  const server = createBimToolServer({ host, schemas: LOCAL_SCHEMAS, runsWhere: LOCAL_RUNS_WHERE });
  client = new Client({ name: "asbuilt-diff-test", version: "1.0.0" });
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

it("reads as-built differences across two saved versions with linked reasons and honesty invariant", async () => {
  const before = await models.head(MODEL);
  const { run, report } = await reportOf(diffScript("Design Record", "As-Built"));
  expect(run.ok).toBe(true);
  const diff = report["AsBuilt"] as {
    from: { name: string };
    to: { name: string };
    counts: { total: number; moved: number; resized: number; withReason: number; withoutReason: number };
    differences: { elementId: string; categories: string[]; movement: { planarMm: number } | null; hasRecordedReason: boolean; reasonSummary: string }[];
  };
  expect(diff.from.name).toBe("Design Record");
  expect(diff.to.name).toBe("As-Built");
  expect(diff.counts).toMatchObject({ total: 2, moved: 1, resized: 1, withReason: 1, withoutReason: 1 });
  const moved = diff.differences.find((d) => d.elementId === "w-moved");
  const resized = diff.differences.find((d) => d.elementId === "w-resized");
  expect(moved).toMatchObject({ categories: ["moved"], movement: { planarMm: 600 }, hasRecordedReason: true });
  expect(moved?.reasonSummary).toContain("FV-1 (open)");
  expect(resized).toMatchObject({ categories: ["resized"], hasRecordedReason: false, reasonSummary: "no recorded reason" });
  expect(await models.head(MODEL)).toEqual(before);
}, 120_000);

it("compares against head when `to` is omitted and refuses unknown or backwards versions", async () => {
  const headRun = await reportOf(diffScript("Design Record"));
  expect(headRun.run.ok).toBe(true);
  expect((headRun.report["AsBuilt"] as { to: { name: string }; counts: { total: number } })).toMatchObject({ to: { name: "Current model" }, counts: { total: 2 } });

  const unknown = await reportOf(diffScript("Design Record", "NoSuchVersion"));
  expect(JSON.stringify(unknown.run.preview)).toContain('There is no saved version \\"NoSuchVersion\\" on this model');

  const backwards = await reportOf(diffScript("As-Built", "Design Record"));
  expect(JSON.stringify(backwards.run.preview)).toContain("Put the earlier version first");
}, 120_000);

it("places a live status-filtered feedback log schedule on a sheet with zero proofSheet collisions", async () => {
  const source = `import { defineScript, documents, units } from "@permitzip/bim-script";
export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    const sheet = documents.sheet(ctx, { id: "sheet-g964", number: "G-964", name: "OPEN FEEDBACK LOG" });
    const log = documents.feedbackLogSchedule(ctx, {
      statuses: ["open"],
      title: "OPEN FEEDBACK LOG",
      sheet,
      at: { x: units.mm(20), y: units.mm(25) },
      maxWidth: units.mm(340),
    });
    const proof = documents.proofSheet(ctx, sheet);
    ctx.report("Log", { total: log.total, labels: log.entries.map((e) => e.label), itemId: log.itemId, proofFindings: proof.findings.length });
  },
});
`;
  const { run, report } = await reportOf(source);
  expect(run.ok).toBe(true);
  expect(report["Log"]).toMatchObject({ total: 1, labels: ["FV-1"], proofFindings: 0 });
}, 120_000);

it("keeps slice and host difference bounds in sync", () => {
  expect(SAVED_AS_BUILT_MAX_DIFFERENCES).toBe(MAX_SLICE_AS_BUILT_DIFFERENCES);
});
