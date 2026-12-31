/**
 * @jest-environment node
 *
 * #2298 Later Steps 1 & 2 through the MCP core tools:
 * - `reads.metricsSeries` resolves saved versions via `version_list`, `changed_between`,
 *   and `state_at`, evaluates `documents.metricsSeries(ctx)` with consecutive deltas
 *   (never gap-filling unavailable values), and exports `metrics-series-json`.
 * - Two independent runs on the same saved versions reproduce the exact same sha512 digest.
 * - Unknown version names, backwards order, partial level loads, and hosts without saved
 *   versions are refused cleanly in words.
 * - `documents.verifySignedMetricsPackage` verifies an ML-DSA-87 signed metrics report
 *   inside a script and fails closed on any mutation.
 */
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  asElementId,
  base64UrlEncode,
  generateMlDsa87Key,
  metricsReportManifest,
  signMetricsReport,
  writeSignatureEnvelope,
  type Actor,
  type Command,
  type MetricSet,
  type MetricsPackageSeries,
} from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { AgentSession } from "@permitzip/bim-sync";
import { LOCAL_SCHEMAS, createBimToolServer } from "@permitzip/bim-mcp";
import { LOCAL_RUNS_WHERE, createLocalHost, startInMemoryModelServer, starterModel, type LocalModelServer } from "@permitzip/bim-mcp/local";
import { KIT_EXAMPLE_SOURCES } from "@permitzip/bim-script";
import { withMlDsa } from "../../bim-kernel/__tests__/ml-dsa-runtime";
import { runConnectedScript, runScriptThroughCoreTools } from "../src/examples";

const REPO_ROOT = resolve(__dirname, "../../..");
const MODEL = "metrics-series-2298";
const avery: Actor = { id: "user-avery", name: "Avery", kind: "human" };

const SET: MetricSet = {
  id: "ipd-milestones",
  label: "IPD milestones",
  metrics: [
    { id: "wall_count", read: "elements.count", label: "Walls", kinds: ["wall"] },
    { id: "wall_length", read: "quantity.total", label: "Wall length", kinds: ["wall"], measure: "qto.length" },
    { id: "slab_area", read: "quantity.total", label: "Slab area", kinds: ["slab"], measure: "qto.area" },
  ],
};

function wall(id: string, y: number, length: number): Command {
  return {
    type: "create_element",
    elementId: asElementId(id),
    kind: "wall",
    levelId: asElementId("level-1"),
    placement: { kind: "line", start: { x: 0, y }, end: { x: length, y } },
    size: { thicknessMm: 200 },
  } as Command;
}

function seriesScript(milestones: readonly (string | number)[], exportFile = false): string {
  return `import { defineScript, documents } from "@permitzip/bim-script";
export default defineScript({
  kind: "layout",
  reads: { metricsSeries: { set: ${JSON.stringify(SET)}, milestones: ${JSON.stringify(milestones)} } },
  parameters: {},
  run(ctx) {
    const series = documents.metricsSeries(ctx);
    ctx.report("Series", series);
    ${exportFile ? `documents.exportModel(ctx, { format: "metrics-series-json", series, fileName: "ipd-milestones.json" });` : ""}
  },
});
`;
}

let models: LocalModelServer;
let client: Client;
let dispose: () => void;
let versions: { first: string; second: string };

beforeAll(async () => {
  installFirstPartyAddOns();
  models = startInMemoryModelServer({ branches: true, seededModelsOnly: true });
  await models.seed(starterModel(MODEL));
  const session = await AgentSession.open({ url: models.url, token: "local", modelId: MODEL, actor: avery, socketFactory: models.socketFactory });
  let n = 0;
  const edit = async (command: Command) => {
    const out = await session.edit(command, { idempotencyKey: `metrics-series-${++n}` });
    if (out.status !== "saved") throw new Error(JSON.stringify(out));
  };
  const save = async (name: string) => {
    const answer = await session.request({ type: "version_save", name });
    if (answer.type !== "version_saved") throw new Error(JSON.stringify(answer));
    return answer.version.versionId;
  };
  await edit(wall("w-1", 0, 4000));
  const first = await save("Issue 1");
  await edit(wall("w-2", 3000, 6000));
  const second = await save("Issue 2");
  versions = { first, second };
  session.close();

  const host = createLocalHost({ server: models, repoRoot: REPO_ROOT });
  dispose = () => host.dispose();
  const server = createBimToolServer({ host, schemas: LOCAL_SCHEMAS, runsWhere: LOCAL_RUNS_WHERE });
  client = new Client({ name: "metrics-series-test", version: "1.0.0" });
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
  return {
    run,
    report: Object.fromEntries(((run.preview?.report ?? []) as { label: string; value: unknown }[]).map((r) => [r.label, r.value])),
  };
};

describe("#2298 metricsSeries through MCP core tools", () => {
  it("resolves saved versions, computes deltas without gap-filling, and reproduces the exact sha512 digest across runs", async () => {
    const before = await models.head(MODEL);
    const firstRun = await reportOf(seriesScript(["Issue 1", versions.second], true));
    expect(firstRun.run.ok).toBe(true);
    const series = firstRun.report["Series"] as MetricsPackageSeries;
    expect(series.format).toBe("mutinybim.metrics-package-series");
    expect(series.milestones.map((m) => [m.label, m.versionId])).toEqual([
      ["Issue 1", versions.first],
      ["Issue 2", versions.second],
    ]);
    expect(series.steps).toHaveLength(1);
    const step = series.steps[0]!;
    expect(step.deltas.find((d) => d.id === "wall_count")).toMatchObject({ state: "computed", from: 1, to: 2, delta: 1, percentChange: 100, unit: "ea" });
    expect(step.deltas.find((d) => d.id === "wall_length")).toMatchObject({ state: "computed", from: 4, to: 10, delta: 6, percentChange: 150, unit: "m" });
    expect(step.deltas.find((d) => d.id === "slab_area")).toMatchObject({ state: "not_available" });
    expect(series.digest).toMatch(/^sha512:[0-9a-f]{128}$/);

    // Second independent run produces the exact same digest.
    const secondRun = await reportOf(seriesScript(["Issue 1", "Issue 2"], false));
    expect(secondRun.run.ok).toBe(true);
    expect((secondRun.report["Series"] as MetricsPackageSeries).digest).toBe(series.digest);
    expect(await models.head(MODEL)).toEqual(before);
  }, 120_000);

  it("refuses unknown version names, backwards order, and partial level loads", async () => {
    const unknown = await reportOf(seriesScript(["Issue 1", "NoSuchVersion"]));
    expect(JSON.stringify(unknown.run.preview)).toContain('There is no saved version \\"NoSuchVersion\\" on this model');
    const backwards = await reportOf(seriesScript(["Issue 2", "Issue 1"]));
    expect(JSON.stringify(backwards.run.preview)).toContain("Put milestones in revision order");
    const partial = await reportOf(seriesScript(["Issue 1", "Issue 2"]), { level: "level-1" });
    expect(JSON.stringify(partial.run.preview)).toContain("loaded only part of the model");
  }, 120_000);

  it("runs the metrics-series example cleanly on a host without saved versions", async () => {
    const run = await runScriptThroughCoreTools(starterModel("plain-series"), KIT_EXAMPLE_SOURCES["metrics-series"] ?? "", {
      repoRoot: REPO_ROOT,
      apply: false,
      acceptReports: true,
    });
    expect(run.ok).toBe(true);
    expect(run.preview?.report).toEqual([
      { label: "Metrics series", value: { evaluated: false, reason: expect.stringContaining("doesn't keep saved versions") } },
    ]);
  }, 120_000);

  withMlDsa("verifies an ML-DSA-87 signed metrics series inside a script via documents.verifySignedMetricsPackage", async () => {
    const res = await reportOf(seriesScript(["Issue 1", "Issue 2"]));
    expect(res.run.ok).toBe(true);
    const series = res.report["Series"] as MetricsPackageSeries;
    const key = await generateMlDsa87Key();
    const trusted = { subject: "pe-1", displayName: "R. Engineer", keyId: key.keyId, publicKey: base64UrlEncode(key.publicKey) };
    const manifest = metricsReportManifest(series, {
      name: "Formal Milestone Series Report",
      source: { version: "Issue 2" },
      issuedAt: "2026-12-30T15:00:00Z",
    });
    const env = writeSignatureEnvelope(
      await signMetricsReport(manifest, {
        signer: { provider: "record-key", subject: "pe-1", kind: "person", displayName: "R. Engineer" },
        privateKey: key.privateKey,
        publicKey: key.publicKey,
        signedAt: "2026-12-30T15:00:00Z",
      }),
    );
    const verifyScript = `import { defineScript, documents } from "@permitzip/bim-script";
export default defineScript({
  kind: "layout",
  reads: {},
  parameters: {},
  async run(ctx) {
    const series = ${JSON.stringify(series)};
    const manifest = ${JSON.stringify(manifest)};
    const sig = ${JSON.stringify(env)};
    const trustedKeys = [${JSON.stringify(trusted)}];
    const ok = await documents.verifySignedMetricsPackage(series, manifest, sig, { trustedKeys });
    const tampered = await documents.verifySignedMetricsPackage({ ...series, modelId: "forged" }, manifest, sig, { trustedKeys });
    ctx.report("Verified", { okStatus: ok.status, okAlg: ok.alg, tamperedStatus: tampered.status });
  },
});
`;
    const checked = await reportOf(verifyScript);
    expect(checked.run.ok).toBe(true);
    expect(checked.report["Verified"]).toEqual({ okStatus: "signed", okAlg: "ml-dsa-87", tamperedStatus: "broken" });
  }, 120_000);
});
