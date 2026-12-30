/**
 * @jest-environment node
 *
 * A clash check of only what a script edited reported 0 while two pipes it never touched were
 * crossing (#273). Every report now says what it covered, and a 0 from part of the model says so
 * and how to check the rest. The default scope and the findings are unchanged.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, asRevision, executeCommand, withUpgradePolicy, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { serverProtocol } from "@permitzip/bim-sync";
import { checks, defineScript, evaluateClashReport, previewDuplicateReport, routes, runScript, sliceModel, units, type ClashReport, type ClashReportSpec, type RawClashReportOptions, type ScriptContext, type ScriptOutput } from "../src";

installFirstPartyAddOns();

type P = { x: number; y: number };
function pipe(model: ModelState, idPrefix: string, from: P, to: P): ModelState {
  const res = executeCommand(model, {
    type: "route_run", idPrefix, levelId: "L1", domain: "pipe", size: routes.pipe(units.in(2), "copper"), elevationMm: 2600,
    system: { id: `sys-${idPrefix}`, kind: "domestic_cold_water", name: `DCW ${idPrefix}` }, points: [from, to],
  }, { actorId: "clash-coverage-273" });
  if (!res.ok) throw new Error(res.error.message);
  return res.model;
}

/** Two crossing pipes that were there before, and a third pipe 60 m away with no clash. */
function model(): ModelState {
  const level = { id: "L1", version: 1, authoredRev: {}, kind: "level", name: "Level 1", elevationMm: 0 } as unknown as BimElement;
  let m: ModelState = { modelId: "clash-coverage-273", revision: asRevision(1), elements: { L1: level }, connections: [], settings: DEFAULT_SETTINGS };
  m = pipe(m, "old1", { x: 0, y: 1000 }, { x: 2000, y: 1000 });
  m = pipe(m, "old2", { x: 1000, y: 0 }, { x: 1000, y: 2000 });
  return pipe(m, "far", { x: 60000, y: 1000 }, { x: 62000, y: 1000 });
}

const HARD: RawClashReportOptions = { types: ["hard"] };
const base = model();
const edited = pipe(base, "new", { x: 60000, y: 9000 }, { x: 62000, y: 9000 });
const TOUCHED = Object.keys(edited.elements).filter((id) => !(id in base.elements));
const report = (options: RawClashReportOptions, touched: readonly string[] = TOUCHED, input = base): ClashReport =>
  withUpgradePolicy(() => true, () => evaluateClashReport(edited, { ...HARD, ...options }, touched, input));

describe("what a clash report covered", () => {
  it("a touched report misses an untouched clash, says so, and the whole-model check it names finds it", () => {
    const touched = report({ scope: "touched" });
    expect(touched).toMatchObject({ scope: "touched", total: 0, coverage: { whole_model: false, limited_by: ["touched elements"], elements: TOUCHED.length } });
    expect(touched.coverage.note).toBe("This 0 does not clear the model.");
    expect(touched.coverage.whole_model_check).toContain('scope: "all"');

    const whole = report({ scope: "all" });
    expect(whole).toMatchObject({ total: 1, coverage: { whole_model: true } });
    expect(whole.coverage).toEqual({ whole_model: true });
    expect((whole.findings as readonly { elements: readonly string[] }[])[0]!.elements).toEqual(["old1-s1", "old2-s1"]);
  });

  it("the default scope is still the whole model, and a clean whole model gets no warning", () => {
    expect(report({})).toMatchObject({ scope: "all", total: 1, coverage: { whole_model: true } });
    const clean = report({ onlyRules: ["duplicate-run"], types: undefined });
    expect(clean).toMatchObject({ total: 0, coverage: { whole_model: true } });
    expect(clean).not.toHaveProperty("warning");
  });

  it("says nothing was checked when a touched check has no edits", () => {
    const none = report({ scope: "touched" }, []);
    expect(none).toMatchObject({ total: 0, coverage: { whole_model: false, elements: 0 } });
    expect(none.coverage.looked_at).toBe("nothing, because no element was edited");
  });

  it.each<[string, RawClashReportOptions, readonly string[]]>([
    ["ids", { ids: ["far-s1"] }, ["ids"]],
    ["ids the model doesn't have", { ids: ["gone"] }, ["ids"]],
    ["an id prefix", { idPrefix: "far-" }, ["id prefix"]],
    ["a level and ids", { level: "Level 1", ids: ["far-s1"] }, ["ids", "level"]],
    ["a partial host read", { partialModel: true, ids: ["far-s1"] }, ["ids", "partial read"]],
  ])("a 0 held to %s is flagged", (_, options, limited_by) => {
    const got = report(options);
    expect(got).toMatchObject({ total: 0, coverage: { whole_model: false, limited_by } });
    expect(got.coverage.note).toBe("This 0 does not clear the model.");
  });

  it("a limited check that finds something says what it covered without the note about 0", () => {
    const got = report({ ids: ["old1-s1"] });
    expect(got).toMatchObject({ total: 1, coverage: { whole_model: false, limited_by: ["ids"], elements: 1 } });
    expect(got.coverage).not.toHaveProperty("note");
  });

  it("the automatic duplicate review states its coverage and adds no warning", () => {
    // Duplicate review only runs for some edits; when it does, it is a touched check.
    const review = withUpgradePolicy(() => true, () => previewDuplicateReport(base, edited, TOUCHED));
    expect(review).toMatchObject({ total: 0, coverage: { whole_model: false, limited_by: ["touched elements"] } });
    expect(review).not.toHaveProperty("warning");
  });
});

describe("inside a script", () => {
  const run = (body: (ctx: ScriptContext) => void, reads: Parameters<typeof defineScript>[0]["reads"] = { all: true }): Promise<ScriptOutput> => {
    const script = defineScript({ kind: "layout", parameters: {}, reads, run: body });
    const slice = sliceModel(base, script.manifest.reads, [], serverProtocol().features);
    return withUpgradePolicy(() => true, () => runScript(script, { slice, values: {}, scriptHash: "sha256:clash-coverage-273" }));
  };
  const add = (ctx: ScriptContext) => ctx.edit({
    type: "route_run", idPrefix: "added", levelId: "L1", domain: "pipe", size: routes.pipe(units.in(2), "copper"), elevationMm: 2600,
    system: { id: "sys-added", kind: "domestic_cold_water", name: "Added" }, points: [{ x: 60000, y: 9000 }, { x: 62000, y: 9000 }],
  });
  const rows = (output: ScriptOutput, label: string) => (output.report ?? []).filter((r) => r.label === label).map((r) => r.value);
  const clash = (ctx: ScriptContext, spec: ClashReportSpec) => checks.clashReport(ctx, { types: ["hard"], ...spec });

  it("checks.clashReport carries the same coverage, and a slice of some kinds is never the whole model", async () => {
    const whole = await run((ctx) => { add(ctx); ctx.report("touched", clash(ctx, { scope: "touched" })); ctx.report("all", clash(ctx, {})); });
    expect(rows(whole, "touched")).toMatchObject([{ total: 0, coverage: { whole_model: false } }]);
    expect(rows(whole, "all")).toMatchObject([{ total: 1, coverage: { whole_model: true } }]);
    const part = await run((ctx) => ctx.report("all", clash(ctx, {})), { kinds: ["level"] });
    expect(rows(part, "all")).toMatchObject([{ coverage: { whole_model: false, limited_by: ["partial read"] } }]);
  });

  it("checks.clashes notes an empty touched list once, and leaves other scopes alone", async () => {
    const out = await run((ctx) => {
      add(ctx);
      for (let i = 0; i < 2; i++) ctx.report("touched", checks.clashes(ctx, { types: ["hard"], scope: "touched" }).length);
      checks.clashes(ctx, { types: ["hard"], ids: ["far-s1"] });
    });
    expect(rows(out, "touched")).toEqual([0, 0]);
    expect(rows(out, "Clash check scope")).toEqual([expect.stringContaining("This 0 does not clear the model")]);
  });
});
