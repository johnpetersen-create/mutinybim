// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { asElementId, DEFAULT_SETTINGS, type BimElement, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { qty } from "@permitzip/bim-units";
import { featureLineRecord, type FeatureLine } from "../src/feature-lines";
import { SLOPE_TOO_STEEP_RULE, steepSlopeFindings } from "../src/grading-checks";
import { CIVIL_SLOPE_TIE_IN_READ, slopeTieIn, slopeTieInRuns, slopeTieInSheetSpec, SLOPE_TIE_IN_SHEET, type SlopeTieIn, type SlopeTieInOptions } from "../src/slope-tie-in";
import { gradingSurfaceRecord } from "../src/surfaces";

const id = asElementId;
/** Ground over 0..100 m each way, `rise` metres up for each metre east. */
function ground(z = 0, rise = 0): BimElement {
  const p = (key: string, x: number, y: number) => ({ id: key, easting: qty("length", x, "m"), northing: qty("length", y, "m"), elevation: qty("length", z + rise * x, "m") });
  return gradingSurfaceRecord(id("gs-eg"), { id: "gs-eg", name: "Ground", role: "existing", linearUnit: "m", sourceLinearUnit: "m", points: [p("1", 0, 0), p("2", 100, 0), p("3", 100, 100), p("4", 0, 100)], faces: [{ a: 0, b: 1, c: 2 }, { a: 0, b: 2, c: 3 }] });
}
const edge = (points: readonly (readonly [number, number, number])[], closed = false, extra: Partial<FeatureLine> = {}): BimElement =>
  featureLineRecord(id(extra.id ?? "fl-edge"), { id: extra.id ?? "fl-edge", name: extra.name ?? "Pad edge", role: extra.role ?? "breakline", closed, vertices: points.map(([x, y, z]) => ({ xMm: x * 1000, yMm: y * 1000, elevationMm: z * 1000 })), ...extra });
const model = (...els: readonly BimElement[]): ModelState => ({ modelId: "tie-in", revision: 0 as Revision, elements: Object.fromEntries(els.map((e) => [e.id, e])), connections: [], settings: DEFAULT_SETTINGS });
const ask: SlopeTieInOptions = { lineId: "fl-edge", surfaceId: "gs-eg", side: "right", cutRun: 3, fillRun: 2, maxDistanceMm: 20_000 };
function tie(m: ModelState, o: Partial<SlopeTieInOptions> = {}): SlopeTieIn {
  const t = slopeTieIn(m, { ...ask, ...o });
  if ("refused" in t) throw new Error(t.refused);
  return t;
}
const PAD = [[40, 40, 1], [50, 40, 1], [50, 50, 1], [40, 50, 1]] as const;
const area = (points: readonly { readonly x: number; readonly y: number }[]): number => Math.abs(points.reduce((sum, a, i) => { const b = points[(i + 1) % points.length] ?? a; return sum + (a.x * b.y - b.x * a.y) / 2; }, 0)) / 1e6;

describe("slopeTieIn", () => {
  it("runs 2 m out from an edge 1 m up at 2:1, and 3 m from one 1 m down at 3:1", () => {
    const fill = tie(model(ground(), edge([[20, 50, 1], [60, 50, 1]])));
    expect(fill).toMatchObject({ complete: true, lengthMm: 40_000, furthestCutMm: 0, problems: [] });
    expect(fill.furthestFillMm).toBeCloseTo(2000, 2);
    expect(fill.points.map((p) => [p.kind, Math.round(p.to?.y ?? 0)])).toEqual([["fill", 48_000], ["fill", 48_000]]);
    expect(tie(model(ground(), edge([[20, 50, -1], [60, 50, -1]]))).furthestCutMm).toBeCloseTo(3000, 2);
  });

  it("goes from cut to fill along an edge that crosses the ground", () => {
    // Ground climbs 1 in 10: at x = 20 it is 2 m up, at x = 40 it is 4 m. The edge sits level at 3 m.
    const t = tie(model(ground(0, 0.1), edge([[20, 50, 3], [40, 50, 3]])), { everyMm: 5000 });
    expect(t.points.map((p) => [p.stationMm, p.kind])).toEqual([[0, "fill"], [5000, "fill"], [10_000, "level"], [15_000, "cut"], [20_000, "cut"]]);
    expect(t.points.map((p) => Math.round(p.distanceMm ?? -1))).toEqual([2000, 1000, 0, 1500, 3000]);
  });

  it("keeps the slope round a pad's outside corners", () => {
    const t = tie(model(ground(), edge(PAD, true)));
    // Three directions at each of four corners, all 2 m out.
    expect(t.points).toHaveLength(12);
    for (const p of t.points) expect(p.distanceMm).toBeCloseTo(2000, 2);
    const run = slopeTieInRuns(t);
    expect(run).toMatchObject([{ closed: true }]);
    // The pad, four 10 x 2 m strips, and at each corner two triangles of 2 x 2 x sin 45 / 2.
    expect(area(run[0]?.points ?? [])).toBeCloseTo(100 + 80 + 4 * 2 * Math.SQRT2, 2);
  });

  it("caps the actual horizontal valley ray even when its grade is stretched", () => {
    const m = model(ground(), edge([[20, 20, 1], [40, 20, 1], [40, 40, 1]]));
    const corner = (maxDistanceMm: number) => tie(m, { side: "left", maxDistanceMm }).points.find((p) => p.stationMm === 20_000);
    expect(corner(2500)).toMatchObject({ to: null, why: "not_reached" });
    expect(corner(2900)?.distanceMm).toBeCloseTo(Math.hypot(2000, 2000), 0);
  });

  it("checks the interior of each run while accepting reversed and adjoining legs", () => {
    const line = edge([[20, 50, 1], [60, 50, 1]]);
    const portion = (key: string, a: number, b: number) => edge([[a, 48, 0], [b, 48, 0]], false, {
      id: key, name: key, role: "daylight", parentFeatureLineId: "fl-edge", targetSurfaceId: "gs-eg",
    });
    const check = (start: number) => tie(model(ground(), line, portion("west", 30, 20), portion("east", start, 60)));
    expect(check(50).problems).toMatchObject([{ problem: "line_out_of_date" }]);
    expect(check(30).problems).toEqual([]);
  });

  it("meets in a valley inside a corner, and leaves out what runs past it", () => {
    // Going east then north, the inside of the turn is on the left.
    const t = tie(model(ground(), edge([[20, 20, 1], [40, 20, 1], [40, 40, 1]])), { side: "left", everyMm: 1000 });
    const valley = t.points.find((p) => p.stationMm === 20_000);
    expect(valley?.to?.x).toBeCloseTo(38_000, 1);
    expect(valley?.to?.y).toBeCloseTo(22_000, 1);
    expect(t).toMatchObject({ complete: true, problems: [] });
    expect(t.points.some((p) => p.stationMm === 19_000 || p.stationMm === 21_000)).toBe(false);
  });

  it("lists a slope that never lands and an edge off the surface, and invents neither", () => {
    const off = tie(model(ground(), edge([[20, 1, 1], [60, 1, 1], [60, -5, 1]])));
    expect(off.points.at(-1)).toMatchObject({ to: null, distanceMm: null, why: "no_ground_here" });
    expect(off.points[0]).toMatchObject({ to: null, why: "not_reached" });
    expect(off.complete).toBe(false);
    expect(off.problems.map((p) => p.problem)).toEqual(expect.arrayContaining(["no_ground_here", "not_reached"]));
    // Ground falling 1 in 2 is never met: a 2:1 slope runs beside it.
    const beside = tie(model(ground(0, -0.5), edge([[50, 60, -24], [50, 20, -24]])), { side: "left" });
    expect(beside.points.every((p) => p.why === "not_reached")).toBe(true);
    expect(slopeTieInRuns(beside)).toEqual([]);
  });

  it("starts a closed line's run after its gap", () => {
    const far = { x: 0, y: 0, z: 0 };
    const p = (x: number, lands = true) => ({ stationMm: x, from: far, kind: "fill" as const, to: lands ? { x, y: 0, z: 0 } : null, distanceMm: null, why: null });
    expect(slopeTieInRuns({ closed: true, points: [p(1), p(2), p(3, false), p(4), p(5)] }).map((r) => [r.closed, r.points.map((q) => q.x)])).toEqual([[false, [4, 5, 1, 2]]]);
  });

  it("says when slopes run into each other", () => {
    // A 3 m wide notch with 2 m slopes from both sides.
    const t = tie(model(ground(), edge([[20, 40, 1], [20, 30, 1], [23, 30, 1], [23, 40, 1]])), { side: "left" });
    expect(t.problems.map((p) => p.problem)).toContain("slopes_cross");
  });

  it("finds a landing before the terrain edge without projecting past the boundary", () => {
    const near = (y: number) => tie(model(ground(), edge([[20, y, 0.1], [60, y, 0.1]])));
    expect(near(0.30).points[0]?.distanceMm).toBeCloseTo(200);
    expect(near(0.30).points[0]?.to?.y).toBeCloseTo(100);
    expect(near(0.15).points[0]?.to).toBeNull();
  });

  it("knows its drawn daylight line, and when it no longer fits", () => {
    const daylight = (y: number, z = 0) => edge([[20, y, z], [60, y, z]], false, { id: "fl-dl", name: "Daylight", role: "daylight", parentFeatureLineId: "fl-edge", targetSurfaceId: "gs-eg" });
    const line = edge([[20, 50, 1], [60, 50, 1]]);
    expect(tie(model(ground(), line, daylight(48)))).toMatchObject({ drawnIds: ["fl-dl"], problems: [] });
    expect(tie(model(ground(), line, daylight(47))).problems).toMatchObject([{ problem: "line_out_of_date", ids: ["fl-dl"] }]);
    expect(tie(model(ground(), line, daylight(48, 1))).problems).toMatchObject([{ problem: "line_out_of_date" }]);
    expect(tie(model(ground(), line, daylight(48, 0.01))).problems).toEqual([]);
    // Half the length is in the right place.
    const half = edge([[20, 48, 0], [40, 48, 0]], false, { id: "fl-dl", name: "Daylight", role: "daylight", parentFeatureLineId: "fl-edge", targetSurfaceId: "gs-eg" });
    expect(tie(model(ground(), line, half)).problems).toMatchObject([{ problem: "line_out_of_date" }]);
  });

  it("refuses what it can't work from", () => {
    const m = model(ground(), edge([[20, 50, 1], [60, 50, 1]]));
    const refused = (o: Partial<SlopeTieInOptions>, on = m): string => { const t = slopeTieIn(on, { ...ask, ...o }); return "refused" in t ? t.refused : ""; };
    expect(refused({ lineId: "gs-eg" })).toMatch(/isn't a feature line/);
    expect(refused({ surfaceId: "fl-edge" })).toMatch(/isn't a grading surface/);
    expect(refused({ fillRun: 0 })).toMatch(/above 0/);
    expect(refused({ everyMm: 1 })).toMatch(/100 mm apart/);
    expect(refused({ maxDistanceMm: Infinity })).toMatch(/finite/);
    const noHeight = featureLineRecord(id("fl-edge"), { id: "fl-edge", name: "Edge", role: "breakline", closed: false, vertices: [{ xMm: 0, yMm: 0 }, { xMm: 1000, yMm: 0 }] });
    expect(refused({}, model(ground(), noHeight))).toMatch(/no known height/);
    expect(CIVIL_SLOPE_TIE_IN_READ.run(m, { ...ask, side: "up" })).toEqual({ refused: "civil.slope_tie_in: side isn't valid." });
  });
});

describe("the steep slope check on a daylight line", () => {
  it("measures square from the parent, however many points each has", () => {
    const parent = edge([[20, 50, 1], [60, 50, 1]]);
    const daylight = (y: number) => edge([20, 30, 40, 50, 60].map((x) => [x, y, 0] as const), false, { id: "fl-dl", role: "daylight", parentFeatureLineId: "fl-edge" });
    const steep = (y: number) => steepSlopeFindings(model(parent, daylight(y)).elements).filter((f) => f.rule === SLOPE_TOO_STEEP_RULE);
    expect(steep(47)).toEqual([]);
    // 1 m down in 0.5 m, all along. Measured to the parent's second point, only x = 60 would show it.
    expect(steep(49.5)).toHaveLength(1);
    const middle = edge([[20, 47, 0], [30, 47, 0], [40, 49.5, 0], [50, 47, 0], [60, 47, 0]], false, { id: "fl-dl", role: "daylight", parentFeatureLineId: "fl-edge" });
    expect(steepSlopeFindings(model(parent, middle).elements)).toHaveLength(1);
  });
});

describe("the slope tie-in block", () => {
  const m = model(ground(), edge([[20, 50, 1], [60, 50, 1]]));
  const options = { surfaceId: "gs-eg", side: "right", cutRun: 3, fillRun: 2, maxDistanceMm: 20_000 };

  it("prints every landing, and the slopes as entered", () => {
    const spec = slopeTieInSheetSpec(m, { subjectId: id("fl-edge"), options });
    if ("refused" in spec) throw new Error(spec.refused);
    expect(spec.sections?.[1]?.rows).toHaveLength(2);
    expect(spec.citations[0]?.note).toContain("3:1 in cut and 2:1 in fill");
    expect(slopeTieInSheetSpec(m, { subjectId: id("fl-edge"), options: { side: "right" } })).toEqual({ refused: expect.stringContaining("never assumed") });
    expect(slopeTieInSheetSpec(m, { options })).toEqual({ refused: expect.stringContaining("feature line") });
  });

  it("goes out of date when the edge or the ground moves, and when its daylight line is drawn", () => {
    const spec = slopeTieInSheetSpec(m, { subjectId: id("fl-edge"), options });
    if ("refused" in spec) throw new Error(spec.refused);
    expect(spec.reads).toEqual(expect.arrayContaining(["fl-edge", "gs-eg"]));
    const watches = SLOPE_TIE_IN_SHEET.additionalReads?.(m, { subjectId: id("fl-edge"), options });
    expect(watches?.(edge([[0, 0, 0], [1, 0, 0]], false, { id: "x", role: "daylight", parentFeatureLineId: "fl-edge" }))).toBe(true);
    expect(watches?.(edge([[0, 0, 0], [1, 0, 0]], false, { id: "x", role: "swale" }))).toBe(false);
  });
});
