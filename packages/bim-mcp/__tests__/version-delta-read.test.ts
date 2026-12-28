/**
 * @jest-environment node
 *
 * #2274: `cost.versionDelta` through the core tools. A script declares
 * `reads.versionDelta` with two saved versions; the host resolves them on the
 * model server (`version_list`) and reads only what changed between them, the
 * runner gets the lines, and `cost.priceDelta` prices them with the script's
 * own book, unchanged. Another model's version, an unknown name and a host
 * without saved versions are refused in words. Nothing is saved.
 */
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { asElementId, type Actor, type Command } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { AgentSession, SAVED_VERSION_DELTA_MAX_LINES } from "@permitzip/bim-sync";
import { LOCAL_SCHEMAS, createBimToolServer } from "@permitzip/bim-mcp";
import { LOCAL_RUNS_WHERE, createLocalHost, startInMemoryModelServer, starterModel, type LocalModelServer } from "@permitzip/bim-mcp/local";
import { KIT_EXAMPLE_SOURCES, MAX_SLICE_VERSION_DELTA_LINES, modelSliceSchema, sliceModel } from "@permitzip/bim-script";
import { runConnectedScript, runScriptThroughCoreTools } from "../src/examples";

const REPO_ROOT = resolve(__dirname, "../../..");
const MODEL = "version-delta";
const avery: Actor = { id: "user-avery", name: "Avery", kind: "human" };

function wall(id: string, y: number, length: number): Command {
  return { type: "create_element", elementId: asElementId(id), kind: "wall", levelId: asElementId("level-1"), placement: { kind: "line", start: { x: 0, y }, end: { x: length, y } }, size: { thicknessMm: 200 } } as Command;
}

/** A report-only script reading the change between two saved versions, priced with its own book when `price`. */
function script(from: string, to: string, price = false): string {
  return `import { cost, defineScript } from "@permitzip/bim-script";
export default defineScript({
  kind: "layout",
  reads: { versionDelta: { from: ${JSON.stringify(from)}, to: ${JSON.stringify(to)} } },
  parameters: {},
  run(ctx) {
    const change = cost.versionDelta(ctx);
    ctx.report("Change", change);
    ${price ? `const book = {
      id: "gc-book", party: { kind: "gc", id: "gc-1", label: "GC" }, basis: "bid", basisLevel: "detailed_line", currency: "USD",
      effectiveDate: "2026-12-01", visibility: { kind: "party_only" as const },
      rates: () => change.lines.map((l) => ({ groupKey: l.group, measure: l.measure, per: l.unit, unitRate: { minor: 10000, currency: "USD" }, provenance: { ownedBy: { party: "gc-1" }, source: "GC bid", date: "2026-12-01" } })),
    };
    const priced = cost.priceDelta(ctx, change.lines, "gc-book", "gc-1", { sources: [book] });
    ctx.report("Priced", { lines: priced.lines.map((l) => ({ label: l.label, quantity: l.quantity })), noRate: priced.noRate.map((l) => l.label) });` : ""}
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
    const out = await session.edit(command, { idempotencyKey: `version-delta-${++n}` });
    if (out.status !== "saved") throw new Error(JSON.stringify(out));
  };
  const save = async (name: string) => {
    const answer = await session.request({ type: "version_save", name });
    if (answer.type !== "version_saved") throw new Error(JSON.stringify(answer));
    return answer.version.versionId;
  };
  await edit(wall("w-kept", 0, 4000));
  await edit(wall("w-gone", 3000, 4000));
  const first = await save("Issue 1");
  await edit(wall("w-new", 6000, 6000));
  await edit({ type: "delete_elements", ids: [asElementId("w-gone")], policy: "refuse" } as Command);
  const second = await save("Issue 2");
  versions = { first, second };
  session.close();
  const host = createLocalHost({ server: models, repoRoot: REPO_ROOT });
  dispose = () => host.dispose();
  const server = createBimToolServer({ host, schemas: LOCAL_SCHEMAS, runsWhere: LOCAL_RUNS_WHERE });
  client = new Client({ name: "version-delta-test", version: "1.0.0" });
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

it("reads the change between two saved versions by name and prices the lines unchanged with the script's book", async () => {
  const before = await models.head(MODEL);
  const { run, report } = await reportOf(script("Issue 1", versions.second, true));
  expect(run.ok).toBe(true);
  const change = report["Change"] as { fromVersion: string; toVersion: string; changedCount: number; lines: { label: string; measure: string; delta: number; contributors: { elementId: string }[] }[]; digest: string };
  expect(change).toMatchObject({ fromVersion: versions.first, toVersion: versions.second, fromName: "Issue 1", toName: "Issue 2", changedCount: 2 });
  // The same two changed walls, counted from the model diff through the slice.
  expect(change).toMatchObject({ elements: { added: 1, modified: 0, removed: 1, byKind: [{ kind: "wall", added: 1, modified: 0, removed: 1 }] } });
  expect(change.digest).toMatch(/^sha256:[0-9a-f]{64}$/);
  expect(change.lines.length).toBeGreaterThan(0);
  expect(change.lines.flatMap((l) => l.contributors.map((c) => c.elementId)).sort()).toEqual(["w-gone", "w-new"]);
  // 6 m added, 4 m removed: +2 m of wall, about +7 ft.
  expect(change.lines.reduce((sum, l) => sum + (l.measure === "qto.length" ? l.delta : 0), 0)).toBeCloseTo(2, 6);
  const priced = report["Priced"] as { lines: { label: string; quantity: number }[]; noRate: string[] };
  expect(priced.noRate).toEqual([]);
  expect(priced.lines).toEqual(change.lines.map((l) => ({ label: l.label, quantity: l.delta })));
  expect(await models.head(MODEL)).toEqual(before);
}, 120_000);

it("refuses an unknown version and a backwards pair in words", async () => {
  const unknown = await reportOf(script("Issue 1", "v44"));
  expect(JSON.stringify(unknown.run.preview)).toContain('There is no saved version \\"v44\\" on this model');
  const backwards = await reportOf(script("Issue 2", "Issue 1"));
  expect(JSON.stringify(backwards.run.preview)).toContain("Put the earlier version first");
}, 120_000);

it("says a host without saved versions has nothing to compare (the example's read-only start)", async () => {
  const run = await runScriptThroughCoreTools(starterModel("plain"), KIT_EXAMPLE_SOURCES["version-delta"] ?? "", { repoRoot: REPO_ROOT, apply: false, acceptReports: true });
  expect(run.ok).toBe(true);
  expect(run.preview?.report).toEqual([{ label: "Version change", value: { compared: false, reason: expect.stringContaining("doesn't keep saved versions") } }]);
}, 120_000);

it("refuses to compare in a run that loaded only one level, whose hosts it can't see whole", async () => {
  const run = await runConnectedScript(client, { model_id: MODEL, level: "level-1" } as { model_id: string }, script("Issue 1", "Issue 2"), { apply: false, acceptReports: true });
  const words = JSON.stringify(run.preview);
  expect(words).toContain("loaded only part of the model");
  expect(words).not.toContain("qto.length");
}, 120_000);

it("keeps the saved-version read and shared-only scope together through the runner boundary", () => {
  const reads = { sharedOnly: true, versionDelta: { from: "Issue 1", to: "Issue 2" } };
  const versionDelta = { refused: "Only part of the model was loaded" };
  const slice = modelSliceSchema.parse(sliceModel(starterModel(MODEL), reads, [], [], {}, { includePrivateNotes: true, versionDelta }));
  expect(slice.reads).toEqual(reads);
  expect(slice.versionDelta).toEqual(versionDelta);
  expect(slice.includePrivateNotes).not.toBe(true);
});

it("never hands a script more quantity lines than its slice carries", () => {
  expect(SAVED_VERSION_DELTA_MAX_LINES).toBe(MAX_SLICE_VERSION_DELTA_LINES);
});

it("accepts reverted edits but refuses inconsistent totals and duplicate kinds in a host reply", () => {
  const reads = { versionDelta: { from: "Issue 1", to: "Issue 2" } };
  const slice = sliceModel(starterModel(MODEL), reads);
  const row = { kind: "wall", added: 1, modified: 0, removed: 0 };
  const parse = (added: number, byKind: typeof row[]) => modelSliceSchema.safeParse({
    ...slice, versionDelta: {
      modelId: MODEL, from: { versionId: "v1", name: "Issue 1", revision: 1 },
      to: { versionId: "v2", name: "Issue 2", revision: 2 }, changedCount: 2, lines: [], digest: "sample",
      elements: { added, modified: 0, removed: 0, byKind, source: "issued" },
    },
  });
  const extended = { ...row, sourceUnits: "count" };
  expect(parse(1, [extended])).toMatchObject({
    success: true, data: { versionDelta: { elements: { source: "issued", byKind: [extended] } } },
  });
  expect(parse(2, [row]).success).toBe(false);
  expect(parse(2, [row, row]).success).toBe(false);
  expect(parse(3, [{ ...row, added: 3 }]).success).toBe(false);
});
