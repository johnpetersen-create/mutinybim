/**
 * @jest-environment node
 *
 * A model with 260 hard clashes, read whole through `bim_run_script`'s
 * `clashes` option, which lists 100 at most: `offset` reads on, and `ids`,
 * `involving`, `id_prefix` and `only_rules` narrow it. `checks.clashReport`
 * takes the same inside a script.
 */
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asRevision } from "@permitzip/bim-kernel";
import { LOCAL_SCHEMAS, createBimToolServer } from "../src";
import { createLocalHost, startInMemoryModelServer, type LocalModelServer } from "../src/local";
import { GRID_DUCTS, GRID_PIPES, crossingGridModel } from "../testing/crossing-grid";
import { withSuiteRunner } from "../testing/local-runner";

const REPO_ROOT = resolve(__dirname, "../../..");
const ALL = GRID_DUCTS * GRID_PIPES;
const runner = withSuiteRunner(REPO_ROOT);

interface Report {
  readonly total: number;
  readonly filtered_by?: readonly string[];
  readonly shown: number;
  readonly offset?: number;
  readonly next_offset?: number;
  readonly revision?: number;
  readonly scope: string;
  readonly warning?: string;
  readonly ids?: unknown;
  readonly findings: readonly { readonly rule: string; readonly elementIds: readonly string[] }[];
}
interface Answer {
  readonly status: string;
  readonly message?: string;
  readonly clashes?: Report;
  readonly report?: readonly { readonly value: unknown }[];
  readonly apply_with?: { readonly tool: string; readonly args: Record<string, unknown> };
}

/** Reports what `body` returns; it changes nothing. */
const script = (body: string) => `import { checks, defineScript } from "@permitzip/bim-script";
export default defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run(ctx) { ctx.report("answer", (() => { ${body} })()); } });
`;
const NOTHING = script("return 0;");

let models: LocalModelServer;
let host: ReturnType<typeof createLocalHost>;
let client: Client;
beforeAll(async () => {
  installFirstPartyAddOns();
  models = startInMemoryModelServer();
  await models.seed(crossingGridModel("grid"));
  host = createLocalHost({ server: models, repoRoot: REPO_ROOT, runner, approve: "auto" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  client = new Client({ name: "read-every-clash", version: "1.0.0" });
  await Promise.all([createBimToolServer({ schemas: LOCAL_SCHEMAS, host }).connect(b), client.connect(a)]);
}, 60_000);
afterAll(async () => {
  await client.close();
  host.dispose();
  await models.close();
});

async function run(source: string, clashes?: Record<string, unknown>, modelId = "grid"): Promise<Answer> {
  const answer = await client.callTool({ name: "bim_run_script", arguments: { model_id: modelId, script: { source }, ...(clashes ? { clashes } : {}) } });
  return JSON.parse((answer.content as { readonly text?: string }[])[0]?.text ?? "") as Answer;
}
async function clashesOf(options: Record<string, unknown>, modelId?: string): Promise<Report> {
  const answer = await run(NOTHING, options, modelId);
  if (!answer.clashes) throw new Error(JSON.stringify(answer));
  return answer.clashes;
}
const pair = (f: { readonly elementIds: readonly string[] }) => [...f.elementIds].sort().join(" ");

it("reads every one of 260 hard clashes, 100 at a time, each once", async () => {
  const pages: Report[] = [];
  for (let offset: number | undefined = 0; offset !== undefined && pages.length < 10; offset = pages.at(-1)?.next_offset) {
    pages.push(await clashesOf({ scope: "all", only_rules: ["clash-hard"], max_findings: 100, ...(offset > 0 ? { offset } : {}) }));
  }
  expect(pages.map((p) => [p.total, p.offset, p.shown, p.next_offset])).toEqual([[ALL, undefined, 100, 100], [ALL, 100, 100, 200], [ALL, 200, 60, undefined]]);
  expect(pages.map((p) => p.filtered_by)).toEqual([["rules"], ["rules"], ["rules"]]);
  const read = pages.flatMap((p) => p.findings.map(pair));
  const expected = Array.from({ length: GRID_DUCTS }, (_, d) => Array.from({ length: GRID_PIPES }, (_u, p) => `duct-${String(d + 1).padStart(2, "0")}-s1 pipe-${String(p + 1).padStart(2, "0")}-s1`)).flat();
  expect([...read].sort()).toEqual(expected.sort());
  // A script walks the same list in the same order.
  const { report } = await run(script(`
    const pairs = [];
    for (let offset = 0; offset !== undefined;) {
      const page = checks.clashReport(ctx, { onlyRules: ["clash-hard"], maxFindings: 70, offset });
      for (const f of page.findings) pairs.push([...f.elementIds].sort().join(" "));
      offset = page.next_offset;
    }
    return { count: pairs.length, first: pairs.slice(0, 3), last: pairs.at(-1) };`));
  expect(report?.[0]?.value).toEqual({ count: ALL, first: read.slice(0, 3), last: read.at(-1) });
}, 120_000);

it("gives the full total and the next offset whenever findings are left out, and names no filter when there is none", async () => {
  const report = await clashesOf({ scope: "all" });
  expect(report.total).toBeGreaterThanOrEqual(ALL);
  expect(report).toMatchObject({ shown: 20, next_offset: 20 });
  expect(report.filtered_by).toBeUndefined();
  // Asking again gives the same findings in the same order.
  expect((await clashesOf({ scope: "all" })).findings).toEqual(report.findings);
}, 60_000);

it("uses the same filter and offset for the script and tool comparison", async () => {
  const answer = await run(script(`
    return checks.clashReport(ctx, { idPrefix: "duct-03", onlyRules: ["clash-hard"], compare: true, maxFindings: 1, offset: 1 }).changes;
  `), { id_prefix: "duct-03", only_rules: ["clash-hard"], compare: true, max_findings: 1, offset: 1 });
  expect(answer.clashes).toMatchObject({ scope: "all", total: GRID_PIPES, changes: {
    introduced: 0, retained: GRID_PIPES, resolved: 0, next_offset: 2,
    findings: [{ change: "retained", elementIds: answer.clashes?.findings[0]?.elementIds }],
  } });
  expect(answer.clashes).toMatchObject({ changes: answer.report?.[0]?.value });
}, 120_000);

it("narrows to an id prefix, to named elements and to a rule, in the whole model unless told otherwise", async () => {
  const one = await clashesOf({ id_prefix: "duct-03", only_rules: ["clash-hard"] });
  expect(one).toMatchObject({ scope: "all", total: GRID_PIPES, filtered_by: ["id prefix", "rules"], shown: 20 });
  expect(one.next_offset).toBeUndefined();
  expect(one.findings.every((f) => f.elementIds.includes("duct-03-s1"))).toBe(true);

  const two = await clashesOf({ ids: ["duct-03-s1", "pipe-07-s1"], involving: true, only_rules: ["clash-hard"], max_findings: 100 });
  // Duct 3's 20 and pipe 7's 13, their own crossing counted once.
  expect(two).toMatchObject({ scope: "all", total: GRID_PIPES + GRID_DUCTS - 1, ids: { match: "involving", given: 2 } });
  // The last duct's rows sort past the first 100, so the filter must run before the limit.
  const last = await clashesOf({ id_prefix: `duct-${GRID_DUCTS}`, only_rules: ["clash-hard"], max_findings: 15 });
  expect(last).toMatchObject({ total: GRID_PIPES, shown: 15, next_offset: 15 });
  // The two filters together: duct 3's rows that also name a pipe-1x.
  expect((await clashesOf({ ids: ["duct-03-s1"], involving: true, id_prefix: "pipe-1", only_rules: ["clash-hard"] })).total).toBe(10);

  const rules = await clashesOf({ scope: "all", only_rules: ["clash-self"] });
  expect(rules).toMatchObject({ total: 0, findings: [] });

  const { report } = await run(script(`return [
    checks.clashReport(ctx, { idPrefix: "duct-03", onlyRules: ["clash-hard"], detail: "summary" }).total,
    checks.clashes(ctx, { idPrefix: "pipe-0", onlyRules: ["clash-hard"] }).length,
  ];`));
  expect(report?.[0]?.value).toEqual([GRID_PIPES, 9 * GRID_DUCTS]);
}, 120_000);

it("gives the model's revision with each part, so a change between two calls shows", async () => {
  const options = { scope: "all", only_rules: ["clash-hard"], max_findings: 100 };
  await models.seed({ ...crossingGridModel("moving"), revision: asRevision(7) });
  const first = await clashesOf(options, "moving");
  const second = await clashesOf({ ...options, offset: 100 }, "moving");
  expect([first.revision, second.revision]).toEqual([7, 7]);
  const saved = await run(script("return 0;").replace("ctx.report(", 'ctx.edit({ type: "create_level", levelId: "L2", name: "Level 2", elevationMm: 6000 }); ctx.report('), undefined, "moving");
  const applied = JSON.parse(((await client.callTool({ name: saved.apply_with!.tool, arguments: saved.apply_with!.args })).content as { text: string }[])[0]!.text) as Answer;
  expect(applied.status).toBe("saved");
  expect((await clashesOf({ ...options, offset: 200 }, "moving")).revision).toBeGreaterThan(7);
  // A list given whole needs no revision to hold its parts together.
  expect((await clashesOf({ ids: ["duct-03-s1"], involving: true, only_rules: ["clash-hard"] })).revision).toBeUndefined();
}, 120_000);

it("says so when an offset is past the end or no id has the prefix, and refuses what it can't use", async () => {
  expect(await clashesOf({ scope: "all", only_rules: ["clash-hard"], offset: 300 })).toMatchObject({ total: ALL, shown: 0, findings: [], warning: "offset 300 is past the last finding: there are 260." });
  expect(await clashesOf({ id_prefix: "dcut-", only_rules: ["clash-hard"] })).toMatchObject({ total: 0, warning: 'No element id starts with "dcut-".' });
  expect((await run(NOTHING, { scope: "all", max_findings: 250 })).message).toBe("Invalid clashes config: max_findings: is at most 100. Read the rest with offset: each report gives the next_offset.");
  expect((await run(NOTHING, { scope: "all", offset: -1 })).message).toBe("Invalid clashes option: offset is how many findings to skip: 0, or the next_offset of the page before; -1 isn't one.");
  expect((await run(script(`return checks.clashReport(ctx, { idPrefix: "" });`))).message).toContain('idPrefix is the start of an element id, e.g. "duct-"; "" isn\'t one.');
}, 120_000);
