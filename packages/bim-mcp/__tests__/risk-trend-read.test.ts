/**
 * @jest-environment node
 *
 * #2282 (Later Step 1): `checks.riskTrend` through the core MCP tools.
 * A script declares `reads.riskTrend` with ordered saved versions; the host
 * resolves them through `version_list`, reconstructs each snapshot via
 * `changed_between` and `state_at`, evaluates each with `evaluateRiskReport`
 * and `evaluateRiskTrend`, and returns the compact trend to the runner.
 * Unknown, backwards, partial-model, and >10-version requests are refused in
 * plain words. Nothing is saved or restored.
 */
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { asElementId, type Actor, type Command } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { AgentSession } from "@permitzip/bim-sync";
import { LOCAL_SCHEMAS, createBimToolServer } from "@permitzip/bim-mcp";
import { LOCAL_RUNS_WHERE, createLocalHost, startInMemoryModelServer, starterModel, type LocalModelServer } from "@permitzip/bim-mcp/local";
import { KIT_EXAMPLE_SOURCES, type RiskTrendReport } from "@permitzip/bim-script";
import { runConnectedScript, runScriptThroughCoreTools } from "../src/examples";

const REPO_ROOT = resolve(__dirname, "../../..");
const MODEL = "risk-trend-model";
const avery: Actor = { id: "user-avery", name: "Avery", kind: "human" };
const FT = 304.8;
const IN = 25.4;
const at = (xFt: number, yFt: number) => ({ x: Math.round(xFt * FT), y: Math.round(yFt * FT) });
const square = (xFt: number, yFt: number) => [at(xFt, yFt), at(xFt + 20, yFt), at(xFt + 20, yFt + 20), at(xFt, yFt + 20)];

function trendScript(versions: readonly string[], sources: readonly string[] = ["clashes", "questions:open"]): string {
  return `import { checks, defineScript } from "@permitzip/bim-script";
export default defineScript({
  kind: "layout",
  reads: { riskTrend: { versions: ${JSON.stringify(versions)}, sources: ${JSON.stringify(sources)} } },
  parameters: {},
  run(ctx) {
    const trend = checks.riskTrend(ctx, { versions: ${JSON.stringify(versions)} });
    ctx.report("Trend", trend);
  },
});
`;
}

let models: LocalModelServer;
let client: Client;
let dispose: () => void;
let versions: { issue1: string; issue2: string; issue3: string };

beforeAll(async () => {
  installFirstPartyAddOns();
  models = startInMemoryModelServer({ branches: true, seededModelsOnly: true });
  await models.seed(starterModel(MODEL));
  const session = await AgentSession.open({ url: models.url, token: "local", modelId: MODEL, actor: avery, socketFactory: models.socketFactory });
  let n = 0;
  const edit = async (command: Command) => {
    const out = await session.edit(command, { idempotencyKey: `risk-trend-${++n}` });
    if (out.status !== "saved") throw new Error(JSON.stringify(out));
  };
  const save = async (name: string) => {
    const answer = await session.request({ type: "version_save", name });
    if (answer.type !== "version_saved") throw new Error(JSON.stringify(answer));
    return answer.version.versionId;
  };
  const ductSize = { shape: "rect", width: Math.round(20 * IN), height: Math.round(12 * IN) } as const;
  const duct = (idPrefix: string, kind: "supply_air" | "return_air", from: { x: number; y: number }, to: { x: number; y: number }): Command => ({
    type: "route_run",
    idPrefix,
    levelId: asElementId("level-1"),
    domain: "duct",
    size: ductSize,
    elevationMm: Math.round(9 * FT),
    system: { id: `sys-${idPrefix}`, kind, name: idPrefix },
    points: [from, to],
  });

  // Issue 1: Plant room (2 crossings + 1 open question) and Store room (1 open question).
  await edit({
    type: "add_architecture",
    levelId: asElementId("level-1"),
    walls: [],
    openings: [],
    casework: [],
    rooms: [
      { roomId: asElementId("rt-plant"), number: "101", name: "Plant", outline: square(0, 0) },
      { roomId: asElementId("rt-store"), number: "102", name: "Store", outline: square(20, 0) },
    ],
  });
  await edit(duct("rt-sup-a", "supply_air", at(2, 6), at(10, 6)));
  await edit(duct("rt-ret-a", "return_air", at(6, 2), at(6, 10)));
  await edit(duct("rt-sup-b", "supply_air", at(10, 14), at(18, 14)));
  await edit(duct("rt-ret-b", "return_air", at(14, 10), at(14, 18)));
  await edit({
    type: "add_question",
    questions: [
      { questionId: asElementId("rt-q-plant"), number: "RT-Q1", text: "Drop supply duct in Plant?", askOf: "Mechanical", anchor: { elementIds: [asElementId("rt-sup-a-s1")] } },
      { questionId: asElementId("rt-q-store"), number: "RT-Q2", text: "Store ceiling height?", askOf: "Architect", anchor: { point: { levelId: asElementId("level-1"), position: at(30, 10) } } },
    ],
  });
  const issue1 = await save("Issue 1");

  // Issue 2: Resolve second Plant crossing, answer Store question, add Office with 1 open question.
  await edit({ type: "delete_elements", ids: [asElementId("rt-sup-b-s1"), asElementId("rt-ret-b-s1")], policy: "refuse" } as Command);
  await edit({ type: "answer_question", questionId: asElementId("rt-q-store"), answer: "9 ft." } as Command);
  await edit({
    type: "add_architecture",
    levelId: asElementId("level-1"),
    walls: [],
    openings: [],
    casework: [],
    rooms: [{ roomId: asElementId("rt-office"), number: "103", name: "Office", outline: square(40, 0) }],
  });
  await edit({
    type: "add_question",
    questions: [{ questionId: asElementId("rt-q-office"), number: "RT-Q3", text: "Office diffuser spacing?", askOf: "Mechanical", anchor: { point: { levelId: asElementId("level-1"), position: at(50, 10) } } }],
  });
  const issue2 = await save("Issue 2");

  // Issue 3: Delete Store room and resolve remaining Plant crossing (leaving only Plant's open question).
  await edit({ type: "delete_elements", ids: [asElementId("rt-store"), asElementId("rt-ret-a-s1")], policy: "refuse" } as Command);
  const issue3 = await save("Issue 3");

  versions = { issue1, issue2, issue3 };
  session.close();

  const host = createLocalHost({ server: models, repoRoot: REPO_ROOT });
  dispose = () => host.dispose();
  const server = createBimToolServer({ host, schemas: LOCAL_SCHEMAS, runsWhere: LOCAL_RUNS_WHERE });
  client = new Client({ name: "risk-trend-test", version: "1.0.0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(b), client.connect(a)]);
}, 120_000);

afterAll(async () => {
  await client?.close();
  dispose?.();
  await models?.close();
});

const reportOf = async (source: string, extraArgs: Record<string, unknown> = {}) => {
  const run = await runConnectedScript(client, { model_id: MODEL, ...extraArgs } as { model_id: string }, source, { apply: false, acceptReports: true });
  return { run, report: Object.fromEntries(((run.preview?.report ?? []) as { label: string; value: unknown }[]).map((r) => [r.label, r.value])) };
};

it("computes the multi-version risk trend across saved versions without modifying the model", async () => {
  const before = await models.head(MODEL);
  const { run, report } = await reportOf(trendScript(["Issue 1", versions.issue2, "Issue 3"]));
  expect(run.ok).toBe(true);
  const trend = report["Trend"] as RiskTrendReport;
  expect(trend.milestones.map((m) => [m.label, m.versionId])).toEqual([
    ["Issue 1", versions.issue1],
    ["Issue 2", versions.issue2],
    ["Issue 3", versions.issue3],
  ]);
  const byKey = Object.fromEntries(trend.buckets.map((b) => [b.key, b]));

  // Plant: Issue 1 had 2 clashes + 1 question -> Issue 2 had 1 clash + 1 question -> Issue 3 had 0 clashes + 1 question.
  expect(byKey["room:rt-plant"]).toMatchObject({ status: "kept", direction: "down" });
  expect(byKey["room:rt-plant"]!.points.map((p) => [p.counts["questions:open"], p.direction])).toEqual([
    [1, null],
    [1, "down"],
    [1, "down"],
  ]);
  expect(byKey["room:rt-plant"]!.netDeltaBySource?.clashes).toBeLessThan(0);

  // Store: resolved at Issue 2 (still present with area 400 -> density 0), removed at Issue 3 (present false).
  expect(byKey["room:rt-store"]).toMatchObject({ status: "removed", latestTotal: 0, direction: "resolved" });
  expect(byKey["room:rt-store"]!.points.map((p) => [p.present, p.total, p.direction])).toEqual([
    [true, 1, null],
    [true, 0, "resolved"],
    [false, 0, "unchanged"],
  ]);

  // Office: added at Issue 2 with 1 open question, unchanged at Issue 3.
  expect(byKey["room:rt-office"]).toMatchObject({ status: "added", latestTotal: 1, latestDensity: 2.5, direction: "new" });

  // Head must remain completely untouched.
  expect(await models.head(MODEL)).toEqual(before);
}, 120_000);

it("refuses unknown versions, backwards order, partial-model scope, and >10 versions in plain words", async () => {
  const unknown = await reportOf(trendScript(["Issue 1", "NoSuchVersion"]));
  expect(JSON.stringify(unknown.run.preview)).toContain('There is no saved version \\"NoSuchVersion\\" on this model');

  const backwards = await reportOf(trendScript(["Issue 2", "Issue 1"]));
  expect(JSON.stringify(backwards.run.preview)).toContain("chronological order");

  const partial = await reportOf(trendScript(["Issue 1", "Issue 2"]), { level: "level-1" });
  expect(JSON.stringify(partial.run.preview)).toContain("loaded only part of the model");

  const tooMany = await reportOf(trendScript(Array.from({ length: 11 }, (_, i) => `V${i + 1}`)));
  expect(tooMany.run.ok).toBe(false);
}, 120_000);

it("falls back cleanly in design-risk-trend when the host keeps no saved versions", async () => {
  const run = await runScriptThroughCoreTools(starterModel("plain-trend"), KIT_EXAMPLE_SOURCES["design-risk-trend"] ?? "", { repoRoot: REPO_ROOT, apply: false, acceptReports: true });
  expect(run.ok).toBe(true);
  const reports = Object.fromEntries(((run.preview?.report ?? []) as { label: string; value: unknown }[]).map((r) => [r.label, r.value]));
  expect(reports["Saved versions"]).toEqual({ read: false, reason: expect.stringContaining("doesn't keep saved versions") });
  expect(reports["Risk trend by room"]).toMatchObject({
    milestones: [
      { label: "Sample Issue 1", total: 4 },
      { label: "Sample Issue 2", total: 3 },
    ],
    overall: { latestTotal: 3, netDeltaTotal: -1, direction: "down" },
  });
}, 120_000);
