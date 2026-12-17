/**
 * @jest-environment node
 *
 * `checks.clashes` and `checks.clashReport` with `ids` return only the findings near those
 * elements, also at the default scope "all" and when the ids are scattered across the model.
 * A live run with about 40 new pipe ids spread over a large model got model-wide findings: the
 * lint engine scoped one box around all the ids, which spanned the clashes between them.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, asRevision, executeCommand, withUpgradePolicy, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { serverProtocol } from "@permitzip/bim-sync";
import { checks, defineScript, routes, runScript, sliceModel, units, type ClashReport, type ScriptOutput } from "../src";

installFirstPartyAddOns();

const READS = { levels: true, kinds: ["run_segment", "run_fitting", "mep_system"] };

function pipe(model: ModelState, idPrefix: string, from: { x: number; y: number }, to: { x: number; y: number }): ModelState {
  const res = executeCommand(model, {
    type: "route_run", idPrefix, levelId: "L1", domain: "pipe", size: routes.pipe(units.in(2), "copper"), elevationMm: 2600,
    system: { id: `sys-${idPrefix}`, kind: "domestic_cold_water", name: `DCW ${idPrefix}` }, points: [from, to],
  }, { actorId: "clash-ids-scope" });
  if (!res.ok) throw new Error(res.error.message);
  return res.model;
}

/** Pair A clashes in one corner, pair B 30 m away, and pipe C (no clash) 60 m away. */
function model(): ModelState {
  const level = { id: "L1", version: 1, authoredRev: {}, kind: "level", name: "Level 1", elevationMm: 0 } as unknown as BimElement;
  let m: ModelState = { modelId: "clash-ids-scope", revision: asRevision(1), elements: { L1: level }, connections: [], settings: DEFAULT_SETTINGS };
  m = pipe(m, "a1", { x: 0, y: 1000 }, { x: 2000, y: 1000 });
  m = pipe(m, "a2", { x: 1000, y: 0 }, { x: 1000, y: 2000 });
  m = pipe(m, "b1", { x: 30000, y: 1000 }, { x: 32000, y: 1000 });
  m = pipe(m, "b2", { x: 31000, y: 0 }, { x: 31000, y: 2000 });
  m = pipe(m, "c1", { x: 60000, y: 1000 }, { x: 62000, y: 1000 });
  return m;
}

const PAIR_A = ["a1-s1", "a2-s1"];
const PAIR_B = ["b1-s1", "b2-s1"];

async function run(m: ModelState, body: Parameters<typeof defineScript>[0]["run"]): Promise<ScriptOutput> {
  const script = defineScript({ kind: "layout", parameters: {}, reads: READS, run: body });
  const slice = sliceModel(m, script.manifest.reads, [], serverProtocol().features);
  return withUpgradePolicy(() => true, () => runScript(script, { slice, values: {}, scriptHash: "sha256:clash-ids-scope" }));
}

const report = <T>(output: ScriptOutput, label: string): T => {
  const row = output.report?.find((r) => r.label === label);
  if (!row) throw new Error(`Missing report row '${label}': ${JSON.stringify(output)}`);
  return row.value as T;
};

describe("checks with ids at scope all", () => {
  it("the model has both clashes when no ids are given", async () => {
    const out = await run(model(), (ctx) => {
      ctx.report("all", checks.clashes(ctx, { types: ["hard", "clearance"] }).map((f) => f.elementIds));
    });
    expect(report<string[][]>(out, "all")).toEqual(expect.arrayContaining([PAIR_A, PAIR_B]));
    expect(report<string[][]>(out, "all")).toHaveLength(2);
  });

  it("checks.clashes with one pipe of the first pair returns only that pair's finding", async () => {
    const out = await run(model(), (ctx) => {
      ctx.report("one", checks.clashes(ctx, { ids: ["a1-s1"] }).map((f) => [f.rule, f.elementIds]));
      ctx.report("typed", checks.clashes(ctx, { ids: ["a1-s1"], types: ["hard", "clearance"], includeLinked: true }).map((f) => f.elementIds));
    });
    expect(report<unknown[]>(out, "one")).toEqual([["clash-hard", PAIR_A]]);
    expect(report<unknown[]>(out, "typed")).toEqual([PAIR_A]);
  });

  it("ids scattered across the model do not pull in a clash that lies between them", async () => {
    const out = await run(model(), (ctx) => {
      ctx.report("spread", checks.clashes(ctx, { ids: ["a1-s1", "c1-s1"], types: ["hard", "clearance"], includeLinked: true }).map((f) => f.elementIds));
    });
    expect(report<string[][]>(out, "spread")).toEqual([PAIR_A]);
  });

  it("checks.clashReport with ids at scope all counts and lists only the findings near those ids", async () => {
    const out = await run(model(), (ctx) => {
      ctx.report("report", checks.clashReport(ctx, { scope: "all", ids: ["a1-s1", "c1-s1"], types: ["hard", "clearance"], detail: "compact" }));
    });
    const r = report<ClashReport>(out, "report");
    expect(r).toMatchObject({ scope: "all", total: 1, shown: 1, by_rule: { "clash-hard": 1 } });
    expect(r.findings?.map((f) => ("elements" in f ? f.elements : f.elementIds))).toEqual([PAIR_A]);
  });

  it("scope touched still returns only the clashes of what the script drew", async () => {
    const out = await run(model(), (ctx) => {
      // A new pipe across pair B's corner, far from pair A.
      routes.along(ctx, {
        level: "L1", domain: "pipe", size: routes.pipe(units.in(2), "copper"), height: units.mm(2600),
        system: { id: "sys-new", kind: "domestic_cold_water", name: "DCW new" },
        points: [{ x: units.mm(30500), y: units.mm(0) }, { x: units.mm(30500), y: units.mm(2000) }],
      });
      ctx.report("touched", checks.clashes(ctx, { scope: "touched", types: ["hard", "clearance"] }).map((f) => f.elementIds));
    });
    const touched = report<string[][]>(out, "touched");
    expect(touched).toHaveLength(1);
    expect(touched[0]).toContain("b1-s1");
    expect(touched.flat()).not.toContain("a1-s1");
    expect(touched).not.toContainEqual(PAIR_B);
  });
});
