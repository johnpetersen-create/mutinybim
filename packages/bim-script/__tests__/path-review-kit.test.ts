/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/** #219: a network of walks against the ground and its paving. Every line, slope and limit is made up for the test. */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, withUpgradePolicy, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { building, civil, defineScript, runScript, sliceModel, units, type CivilPathReviewSpec, type ScriptContext, type ScriptDefinition } from "@permitzip/bim-script";
import { serverProtocol } from "@permitzip/bim-sync";
import { searchReference } from "../src/reference";
import example from "../examples/path-network";

installFirstPartyAddOns();
const empty: ModelState = { modelId: "path-review", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
async function run(script: ScriptDefinition): Promise<unknown[]> {
  const slice = sliceModel(empty, script.manifest.reads, [], serverProtocol().features);
  const out = await withUpgradePolicy(() => true, () => runScript(script, { slice, values: {}, scriptHash: "sha256:path-review" }));
  return (out.report ?? []).map((r) => r.value);
}
const { m, mm } = units;
const p = (x: number, y: number) => ({ x: m(x), y: m(y) });
type Spots = readonly (readonly [number, number, number])[];
const make = (spots: Spots, body: (ctx: ScriptContext, level: string, surface: string) => void, reads: ScriptDefinition["manifest"]["reads"] = { all: true }) => run(defineScript({
  kind: "layout", reads, parameters: {},
  run(ctx) {
    const level = building.level(ctx, { name: "Site", elevation: m(0), buildingStory: false });
    const ids = spots.map(([x, y, z], i) => civil.spotElevation(ctx, { id: `s${i}`, role: "grade", basis: "design", level, x: m(x), y: m(y), elevation: m(z) }));
    body(ctx, level, civil.buildGradingSurface(ctx, { name: "Ground", role: "proposed", level, featureLineIds: [], spotElevationIds: ids }));
    ctx.report("Done", true);
  },
}));
/** 4 % up to the east and 1 % up to the north. */
const plane: Spots = ([[-10, -10], [30, -10], [30, 30], [-10, 30]] as const).map(([x, y]) => [x, y, 0.04 * x + 0.01 * y] as const);
const slab = (ctx: ScriptContext, level: string, id: string, x0: number, y0: number, x1: number, y1: number) =>
  building.floor(ctx, { level, id, classId: "civil.site_surface", points: [p(x0, y0), p(x1, y0), p(x1, y1), p(x0, y1)], thickness: mm(100), baseOffset: mm(100) });

describe("civil.pathReview", () => {
  it("runs its example: the steep length, the bare end and the change in quantity", async () => {
    const [legs, loose, paving] = await run(example);
    expect(legs).toEqual(["Main 1: within_limits", "Main 2: over_a_limit (too_steep_along)", "Branch 1: within_limits (not_paved)"]);
    expect(loose).toEqual(["Main start", "Main finish", "Branch finish"]);
    // 420 and 105 sq ft, then 30 more, all 4 in. deep.
    expect(paving).toEqual({ before: 6.48, after: 6.85 });
  });

  it("measures slope along and across, whichever way a walk runs", async () => {
    await make(plane, (ctx, _level, surface) => {
      const got = civil.pathReview(ctx, { surface, paths: [
        { id: "east", line: [p(0, 0), p(10, 0)], width: m(2) }, { id: "north", line: [p(0, 5), p(0, 15)], width: m(2) },
        // A 3-4-5 line: 0.8 x 4 + 0.6 x 1 along, and 0.8 x 1 - 0.6 x 4 across.
        { id: "slant", line: [p(8, 6), p(16, 12)], width: m(2) }] });
      expect(got.legs.map((l) => [l.running?.pct, l.cross?.pct])).toEqual([[4, 1], [1, 4], [3.8, 1.6]]);
      expect(got.legs.every((l) => l.status === "no_limits" && l.notPavedMm2 === null && l.noSurfaceMm2 === 0)).toBe(true);
    });
  });

  it("finds a steep strip that no sample along the middle would meet", async () => {
    // Level but for a ridge line 0.2 m long, 0.6 m off the walk's middle.
    const spots: Spots = [[-10, -10, 0], [20, -10, 0], [20, 20, 0], [-10, 20, 0], [5, 0.5, 0], [5.2, 0.5, 0], [5.1, 0.6, 0.05], [5, 0.7, 0], [5.2, 0.7, 0]];
    await make(spots, (ctx, _level, surface) => {
      const [leg] = civil.pathReview(ctx, { surface, paths: [{ id: "A", line: [p(0, 0), p(10, 0)], width: m(2) }], limits: { runningPct: 5, source: "test" } }).legs;
      expect(leg?.status).toBe("over_a_limit");
      expect(leg?.running?.pct).toBeGreaterThan(20);
      expect(Math.abs((leg?.running?.at.x ?? 0) - 5100)).toBeLessThan(200);
    });
  });

  it("passes a limit met exactly, and won't call a length good with part of its ground missing", async () => {
    await make(plane, (ctx, _level, surface) => {
      const limits = { runningPct: 4, crossPct: 1, width: m(2), source: "test" };
      const got = civil.pathReview(ctx, { surface, limits, paths: [
        { id: "ok", line: [p(0, 0), p(10, 0)], width: m(2) }, { id: "edge", line: [p(25, 0), p(35, 0)], width: m(2) }, { id: "off", line: [p(50, 0), p(60, 0)], width: m(1.9) }] });
      expect(got.legs.map((l) => [l.status, l.problems, l.noSurfaceMm2])).toEqual([
        ["within_limits", [], 0], ["unknown", ["no_surface"], 10e6], ["over_a_limit", ["too_narrow", "no_surface"], 19e6]]);
      expect(got.legs[2]?.running).toBeNull();
      expect(civil.pathReview(ctx, { surface, limits: { crossPct: 0.9, source: "test" }, paths: [{ id: "ok", line: [p(0, 0), p(10, 0)], width: m(2) }] }).legs[0]?.problems).toEqual(["too_steep_across"]);
    });
  });

  it("tells a join, a loose end, a crossing and a walk on its own apart", async () => {
    await make(plane, (ctx, _level, surface) => {
      const got = civil.pathReview(ctx, { surface, paths: [
        { id: "main", line: [p(0, 0), p(20, 0)], width: m(2) },
        { id: "tee", line: [p(5, 0.9), p(5, 8)], width: m(1) },
        { id: "over", line: [p(10, -5), p(10, 5)], width: m(1) },
        { id: "alone", line: [p(0, 20), p(20, 20)], width: m(1) }] });
      expect(got.ends.filter((e) => e.joins.length).map((e) => [e.path, e.end, e.joins])).toEqual([["tee", "start", ["main"]]]);
      expect(got.crossings).toEqual([{ paths: ["main", "over"], at: { x: 10_000, y: 0 } }]);
      expect(got.groups).toEqual([["main", "tee", "over"], ["alone"]]);
    });
  });

  it("keeps separated square ends apart and joins a crossing on an interior vertex once", async () => {
    await make(plane, (ctx, _level, surface) => {
      const got = civil.pathReview(ctx, { surface, paths: [
        { id: "across", line: [p(0, 0), p(5, 0), p(10, 0)], width: m(2) },
        { id: "up", line: [p(5, -5), p(5, 0), p(5, 5)], width: m(2) },
        { id: "past", line: [p(10.5, 0), p(15, 0)], width: m(2) },
      ] });
      expect(got.crossings).toEqual([{ paths: ["across", "up"], at: { x: 5000, y: 0 } }]);
      expect(got.groups).toEqual([["across", "up"], ["past"]]);
      expect(got.ends.every((end) => end.joins.length === 0)).toBe(true);
    });
  });

  it("counts narrow pieces of steep ground and missing ground under 100 square millimetres", async () => {
    await make(plane, (ctx, _level, surface) => {
      const got = civil.pathReview(ctx, { surface, limits: { runningPct: 3, source: "test" }, paths: [
        { id: "steep", line: [p(0, 0), p(0.005, 0)], width: mm(10) },
        { id: "off", line: [p(40, 0), p(40.005, 0)], width: mm(10) },
      ] });
      expect(got.legs[0]).toMatchObject({ status: "over_a_limit", running: { pct: 4 } });
      expect(got.legs[1]).toMatchObject({ status: "unknown", running: null, noSurfaceMm2: 50, problems: ["no_surface"] });
    });
  });

  it("measures paving: what is bare, what overlaps, and quantities that follow an edit", async () => {
    await make(plane, (ctx, level, surface) => {
      const a = slab(ctx, level, "a", 0, -1, 6, 1), b = slab(ctx, level, "b", 5, -1, 9, 1);
      const spec: CivilPathReviewSpec = { surface, paving: [a, b], paths: [{ id: "A", line: [p(0, 0), p(10, 0)], width: m(2) }] };
      const got = civil.pathReview(ctx, spec);
      expect(got.legs[0]?.notPavedMm2).toBe(2e6);
      expect(got.pavingOverlaps).toEqual([{ ids: [a, b], areaMm2: 2e6 }]);
      expect(got.paving.map((x) => [x.areaMm2, x.volumeMm3])).toEqual([[12e6, 12e8], [8e6, 8e8]]);
      ctx.edit({ type: "delete_elements", ids: [b], policy: "disconnect" });
      expect(() => civil.pathReview(ctx, spec)).toThrow(/isn't a slab/);
      const c = slab(ctx, level, "c", 6, -1, 10, 1);
      const after = civil.pathReview(ctx, { ...spec, paving: [a, c] });
      expect(after.legs[0]).toMatchObject({ notPavedMm2: 0, problems: [] });
      expect(after.pavingOverlaps).toEqual([]);
    });
  });

  it("refuses what it can't review", async () => {
    await make(plane, (ctx, _level, surface) => {
      const good: CivilPathReviewSpec = { surface, paths: [{ id: "A", line: [p(0, 0), p(10, 0)], width: m(2) }] };
      const ask = (more: object) => () => civil.pathReview(ctx, { ...good, ...more } as CivilPathReviewSpec);
      expect(ask({ surface: "none" })).toThrow(/isn't a grading surface/);
      expect(ask({ paving: ["none"] })).toThrow(/isn't a slab/);
      expect(ask({ paths: [] })).toThrow(/one or more walks/);
      expect(ask({ paths: [good.paths[0], good.paths[0]] })).toThrow(/same id/);
      expect(ask({ paths: [{ id: "A", line: [p(0, 0), p(0, 0)], width: m(2) }] })).toThrow(/different place/);
      expect(ask({ paths: [{ id: "A", line: [p(0, 0), p(1, 0)], width: m(0) }] })).toThrow(/widthMm/);
      expect(ask({ limits: { runningPct: 5 } })).toThrow(/source/);
      expect(ask({ limits: { source: "x" } })).toThrow(/runningPct, crossPct or width/);
      expect(ask({ limits: { runningPct: -1, source: "x" } })).toThrow(/percent, 0 or more/);
      expect(ask({ slope: 1 })).toThrow(/slope/);
    });
  });

  it("is found by what people ask", () => {
    expect(searchReference("walkway cross slope", 5).map((h) => h.name)).toContain("civil.pathReview");
  });
});
