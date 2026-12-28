// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * A road against the ground. The expected figures are worked by hand, and the volumes are checked against the
 * triangle-to-triangle cut and fill, which shares no code with the sections.
 */
import { asElementId, DEFAULT_SETTINGS, type ModelState } from "@permitzip/bim-kernel";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { bindModelPacks, runPackLint, WHOLE_MODEL_READ_SCOPE } from "@permitzip/bim-pack";
import { to } from "@permitzip/bim-units";
import { CIVIL_ROAD_GROUND_READ, cutFillBetween, decodeGradingRecord, ROAD_GROUND_SHEET, ROAD_GROUND_SHEET_ID, roadGroundReport, type RoadGroundReport } from "../src";
import { CIVIL_SET, commit } from "./fixtures/synthetic-site";

const M = 1000;
const LEVEL = { type: "create_level", levelId: "lvl", name: "Site", elevationMm: 0 };
/** A big square of ground. Heights in m at its corners: south west, south east, north east, north west. */
const ground = (sw: number, se: number, ne: number, nw: number, size = 400) => ({
  type: "civil.build_grading_surface", id: "eg", name: "Existing ground", role: "existing", linearUnit: "m", levelId: "lvl", featureLineIds: [],
  spotPoints: ([[-size, -size, sw], [size, -size, se], [size, size, ne], [-size, size, nw]] as const).map(([x, y, z]) => ({ xMm: x * M, yMm: y * M, elevationMm: z * M })),
});
const line = (points: readonly object[], elevations: readonly (readonly [number, number])[] = [[0, 0]]) => ({ type: "civil.create_alignment", id: "cl", name: "Mill Lane", levelId: "lvl", points, profile: elevations.map(([s, z]) => ({ stationMm: s * M, elevationMm: z * M })) });
const STRAIGHT = [{ x: 0, y: 0 }, { x: 100 * M, y: 0 }];
const LANE = { use: "lane", widthMm: 3500, depthMm: 200 };
const road = (left: readonly object[] = [LANE], right: readonly object[] = [LANE]) => ({ type: "civil.layout_road", roadId: "mill", name: "Mill Lane", alignmentId: "cl", left, right });
const SLOPES = { cutRun: 2, fillRun: 3, maxDistanceMm: 30 * M };
const GRADE = { type: "civil.grade_road", surfaceId: "fg", name: "Mill Lane subgrade", roadId: "mill", groundId: "eg", slopes: SLOPES };

function model(id: string, ...steps: readonly object[]): ModelState {
  bindModelPacks(id, CIVIL_SET);
  let m: ModelState = { modelId: id, revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: { ...DEFAULT_SETTINGS, unitSystem: "metric" } };
  for (const step of steps) m = commit(m, step);
  return m;
}
function refusal(m: ModelState, step: object): string {
  try { commit(m, step); } catch (err) { return err instanceof Error ? err.message : String(err); }
  return "";
}
function report(m: ModelState, ask: object = { slopes: SLOPES }): RoadGroundReport {
  const out = withModelStatePacks(m, () => roadGroundReport(m, { roadId: "mill", groundId: "eg", ...ask }));
  if ("refused" in out) throw new Error(out.refused);
  return out;
}
function between(m: ModelState): { cut: number; fill: number } {
  const [eg, fg] = ["eg", "fg"].map((id) => { const el = m.elements[asElementId(id)]; const d = el && decodeGradingRecord(el); if (!d?.ok) throw new Error(`${id} doesn't read`); return d.surface; });
  if (!eg || !fg) throw new Error("no surfaces");
  const v = cutFillBetween(eg, fg);
  expect(v.issues).toEqual([]);
  return { cut: to(v.cut, "m3"), fill: to(v.fill, "m3") };
}
const stale = (m: ModelState) => runPackLint(m, CIVIL_SET).filter((f) => f.rule === "civil.road_surface_out_of_date").map((f) => f.message);

describe("a road against the ground", () => {
  // Flat ground at 0, road at -1 m, 0.2 m thick: 1.2 m deep, 7 m wide, and 2.4 m of slope each side.
  const cutting = model("rg-cut", LEVEL, ground(0, 0, 0, 0), line(STRAIGHT, [[0, -1]]), road(), GRADE);

  function checkUnmeasured(m: ModelState, slopes: typeof SLOPES | undefined, why: string) {
    const read = withModelStatePacks(m, () => CIVIL_ROAD_GROUND_READ.run(m, { roadId: "mill", groundId: "eg", slopes }, WHOLE_MODEL_READ_SCOPE));
    expect(read).toMatchObject({ cutM3: null, fillM3: null, notCompared: [expect.objectContaining({ why })] });
    const options = { ground: "eg", ...(slopes ? { cutRun: slopes.cutRun, fillRun: slopes.fillRun, maxDistance: slopes.maxDistanceMm } : {}) };
    const block = withModelStatePacks(m, () => ROAD_GROUND_SHEET.build(m, { subjectId: asElementId("cl"), options: options as never }));
    if ("refused" in block) throw new Error(block.refused);
    const rows = block.sections?.flatMap(s => s.rows) ?? [];
    expect(rows).toContainEqual(["Cut", "not known"]);
    expect(rows).toContainEqual(["Fill", "not known"]);
    expect(rows.some(row => String(row[0]).startsWith("STA ") && String(row[3]).includes("m²"))).toBe(true);
  }

  it("cuts a level road into level ground", () => {
    const r = report(cutting);
    expect(r.stations.map((s) => s.station)).toHaveLength(11);
    expect(r.stations[3]).toMatchObject({ finishMm: -1000, groundMm: 0, left: { mode: "cut", reachMm: 2400, landingMm: 0 }, right: { mode: "cut", reachMm: 2400 } });
    expect(r.stations[3]?.cutM2).toBeCloseTo(7 * 1.2 + 2.4 * 1.2, 9);
    expect(r.cutM3).toBeCloseTo(1128, 6);
    expect(r.fillM3).toBe(0);
    expect(r.notCompared).toEqual([]);
    expect(report(cutting, {}).cutM3).toBeCloseTo(7 * 1.2 * 100, 6);
    expect(report(cutting, { at: "finish" }).cutM3).toBeCloseTo(700, 6);
  });

  it("agrees with the triangles of the surface it grades", () => {
    const v = between(cutting);
    expect(v.cut).toBeCloseTo(1128, 6);
    expect(v.fill).toBeCloseTo(0, 9);
    expect(report(cutting).surfaces).toEqual([{ surfaceId: "fg", name: "Mill Lane subgrade", fits: true, message: "Fits the road and ground as they are now." }]);
  });

  it("splits one section that is cut on one side and filled on the other", () => {
    // Ground rises 1 in 5 to the north. The finished road is flat at 0, so each side is a triangle 3.5 m by 0.7 m.
    const m = model("rg-side", LEVEL, ground(-80, -80, 80, 80), line(STRAIGHT), road());
    const flat = report(m, { at: "finish" });
    expect(flat.stations[0]?.cutM2).toBeCloseTo(1.225, 9);
    expect(flat.stations[0]?.fillM2).toBeCloseTo(1.225, 9);
    // Uphill, a 2:1 cut meets a 1 in 5 rise after 0.7 / (1/2 - 1/5). Downhill, a 3:1 fill after 0.7 / (1/3 - 1/5).
    const sloped = report(m, { at: "finish", slopes: SLOPES }).stations[0];
    expect(sloped?.left).toMatchObject({ mode: "cut" });
    expect(sloped?.left.reachMm).toBeCloseTo(700 / 0.3, 6);
    expect(sloped?.right).toMatchObject({ mode: "fill" });
    expect(sloped?.right.reachMm).toBeCloseTo(700 / (1 / 3 - 1 / 5), 6);
  });

  it("weighs a curve by how far the cut is from the centreline", () => {
    // A quarter circle of 50 m, with a lane on its inside only: 3.5 m wide about a radius of 48.25 m.
    const arc = [{ x: 0, y: 0 }, { x: 50 * M, y: 0, radiusMm: 50 * M - 1 }, { x: 50 * M, y: 50 * M }];
    const m = model("rg-arc", LEVEL, ground(0, 0, 0, 0), line(arc, [[0, -1]]), road([LANE], []), GRADE);
    const inside = report(m, {});
    expect(inside.cutM3).toBeCloseTo(1.2 * 3.5 * 48.25 * (Math.PI / 2), 1);
    // The triangles run along chords within 5 mm of the arc, so they agree to 0.1%.
    const { cut } = between(m);
    expect(Math.abs((report(m).cutM3 ?? 0) / cut - 1)).toBeLessThan(0.001);
  });

  it("agrees with the triangles on sloping ground, over a hill, with a curb and sidewalk", () => {
    const m = model("rg-hill", LEVEL, ground(-6, 4, 8, 0), line([{ x: -60 * M, y: -20 * M }, { x: 40 * M, y: -20 * M, radiusMm: 40 * M }, { x: 40 * M, y: 80 * M }], [[0, 0], [60, 2.5], [170, 0.5]]),
      road([LANE, { use: "curb", widthMm: 150, stepMm: 125, depthMm: 450 }, { use: "sidewalk", widthMm: 2000, fallPct: -2, depthMm: 100 }]), { ...GRADE, everyMm: 2 * M });
    const r = report(m, { slopes: SLOPES, everyMm: 2 * M }), v = between(m);
    expect(r.cutM3).toBeGreaterThan(20);
    expect(r.fillM3).toBeGreaterThan(20);
    // A 10 mm face stands in for each vertical step, and the ground is straight between sections: well under 1%.
    expect(Math.abs((r.cutM3 ?? 0) - v.cut)).toBeLessThan(0.01 * v.cut);
    expect(Math.abs((r.fillM3 ?? 0) - v.fill)).toBeLessThan(0.01 * v.fill);
  });

  it("gives no total when some of the road has no ground, and says where", () => {
    const m = model("rg-off", LEVEL, ground(0, 0, 0, 0, 60), line(STRAIGHT, [[0, -1]]), road());
    const r = report(m);
    expect(r).toMatchObject({ cutM3: null, fillM3: null, notCompared: [{ toStationMm: 100 * M, why: "no_ground" }] });
    expect(refusal(m, { ...GRADE, slopes: undefined })).toContain("doesn't reach across the section");
    checkUnmeasured(m, undefined, "no_ground");
    // The ground stops at 60 m, and volumes are worked on sections under 1 m apart.
    expect(Math.abs((r.notCompared[0]?.fromStationMm ?? 0) - 60.5 * M)).toBeLessThan(500);
    expect(r.notCompared[0]?.message).toBe("From STA 0+060.833 m to STA 0+100.000 m, the ground surface doesn't reach across the section.");
    expect(r.stations[2]?.cutM2).toBeCloseTo(11.28, 9);
    expect(refusal(m, GRADE)).toContain("At STA 0+060.833 m the ground surface doesn't reach the right slope.");
  });

  it("catches a missed slope landing between listed stations on read, write and refresh", () => {
    const base = ground(0, 0, 0, 0, 20);
    const ridge = { ...base, spotPoints: [0, 5, 10].flatMap(x => [-20, 20].map(y => ({
      xMm: x * M, yMm: y * M, elevationMm: x === 5 ? 5 * M : 0,
    }))) };
    const specification = { ...GRADE, everyMm: 10 * M, slopes: { ...SLOPES, maxDistanceMm: 5 * M } };
    const original = model("rg-ridge", LEVEL, base, line([{ x: 0, y: 0 }, { x: 10 * M, y: 0 }]), road(), specification);
    expect(stale(original)).toEqual([]);
    const raised = commit(original, ridge);
    const r = report(raised, { everyMm: specification.everyMm, slopes: specification.slopes });
    expect(r.stations).toHaveLength(2);
    expect(r.cutM3).toBeNull();
    expect(r.notCompared[0]?.why).toBe("no_landing");
    expect(refusal(raised, { ...specification, replace: true })).toContain("doesn't meet the ground");
    expect(stale(raised)[0]).toContain("doesn't meet the ground");
    expect(r.surfaces[0]?.fits).toBe(false);
  });

  it("rejects malformed stored and direct intervals before visiting stations", () => {
    const id = asElementId("fg");
    const fg = cutting.elements[id]!;
    for (const everyMm of [0, -10, 499, 1_000_001, Infinity, NaN]) {
      const broken = { ...cutting, elements: { ...cutting.elements, [id]: { ...fg, fromRoad: { ...GRADE, everyMm } } } } as ModelState;
      expect(report(broken).surfaces).toEqual([]);
      expect(refusal(broken, { ...GRADE, replace: true })).toContain("wasn't graded from a road");
      expect(withModelStatePacks(cutting, () => roadGroundReport(cutting, { roadId: "mill", groundId: "eg", everyMm }))).toHaveProperty("refused");
    }
  });

  it("refuses what it can't grade", () => {
    const deep = model("rg-deep", LEVEL, ground(0, 0, 0, 0), line(STRAIGHT, [[0, -10]]), road());
    expect(refusal(deep, { ...GRADE, slopes: { ...SLOPES, maxDistanceMm: 5 * M } })).toContain("doesn't meet the ground in the distance given");
    expect(refusal(cutting, GRADE)).toContain("exists already");
    expect(refusal(cutting, { ...GRADE, surfaceId: "eg", replace: true })).toContain("wasn't graded from a road");
    expect(refusal(cutting, { ...GRADE, surfaceId: "x", groundId: "lvl" })).toContain("There's no grading surface lvl");
    const tight = model("rg-tight", LEVEL, ground(0, 0, 0, 0), line([{ x: 0, y: 0 }, { x: 60 * M, y: 0, radiusMm: 15 * M }, { x: 60 * M, y: 60 * M }], [[0, -8]]), road());
    expect(refusal(tight, GRADE)).toContain("fold over each other near STA 0+045");
    checkUnmeasured(tight, SLOPES, "folded");
    const bare = model("rg-bare", LEVEL, ground(0, 0, 0, 0), line(STRAIGHT), road([{ use: "lane", widthMm: 3500 }]));
    expect(refusal(bare, GRADE)).toContain("a depth, or grade to the finished top");
    expect(refusal(bare, { ...GRADE, at: "finish" })).toBe("");
  });

  it("preserves model metadata on regrading and refuses a circular ground reference", () => {
    const id = asElementId("fg");
    const initial = cutting.elements[id];
    if (!initial?.partition) throw new Error("missing graded surface");
    const edited = { ...initial, partition: { ...initial.partition, zone: "Stage B" } };
    const saved = { ...cutting, elements: { ...cutting.elements, [id]: edited } };
    const updated = commit(saved, { ...GRADE, name: "Regraded", replace: true });
    expect(updated.elements[id]).toMatchObject({ name: "Regraded", partition: { zone: "Stage B" } });
    expect(refusal(updated, { ...GRADE, replace: true, groundId: "fg" })).toContain("depend on itself");
    const child = commit(updated, { ...GRADE, surfaceId: "child", groundId: "fg", slopes: undefined });
    expect(refusal(child, { ...GRADE, replace: true, groundId: "child" })).toContain("depend on itself");
  });

  it("knows when the road or the ground has moved on", () => {
    expect(stale(cutting)).toEqual([]);
    const lowered = commit(cutting, { type: "delete_elements", ids: ["eg"], policy: "disconnect" });
    expect(stale(lowered)[0]).toContain("can't be worked out again");
    const raised = commit(cutting, ground(0.5, 0.5, 0.5, 0.5));
    // The ground is 0.5 m higher, so the slope lands 1 m further out and 0.5 m higher.
    expect(stale(raised)).toEqual(["Mill Lane subgrade is out of date. Mill Lane or its ground has moved by up to 1 118 mm since. Run civil.grade_road again with replace."]);
    expect(report(raised).surfaces[0]?.fits).toBe(false);
    const again = commit(raised, { ...GRADE, replace: true });
    expect(stale(again)).toEqual([]);
    expect(report(again).cutM3).toBeCloseTo(between(again).cut, 6);
    const moved = commit(cutting, { type: "move_elements", ids: ["cl"], delta: { x: 0, y: 3 * M, z: 0 } });
    expect(stale(moved)).toHaveLength(1);
  });

  it("prints live on a sheet", () => {
    const block = (m: ModelState, options: object) => withModelStatePacks(m, () => ROAD_GROUND_SHEET.build(m, { subjectId: asElementId("cl"), options: options as never }));
    const spec = block(cutting, { ground: "eg", cutRun: 2, fillRun: 3, maxDistance: 30 * M });
    if ("refused" in spec) throw new Error(spec.refused);
    const rows = spec.sections?.flatMap((s) => s.rows) ?? [];
    expect(rows).toContainEqual(["Cut", "1128.0 m³"]);
    expect(rows).toContainEqual(["STA 0+030.000 m", "-1 000 mm", "1 000 mm above", "11.28 m²", "0.00 m²", "2 400 mm cut", "2 400 mm cut"]);
    expect(spec.reads).toEqual(expect.arrayContaining(["cl", "lvl", "eg", "fg"]));
    expect(block(cutting, { ground: "eg", cutRun: 2 })).toEqual({ refused: "Give cutRun, fillRun and maxDistance together, or none of them." });
    expect(block(cutting, { ground: "eg", depth: 2 })).toMatchObject({ refused: expect.stringContaining("depth is not an option") as string });
    expect(ROAD_GROUND_SHEET.id).toBe(ROAD_GROUND_SHEET_ID);
  });

  it("reads only with everything it needs", () => {
    expect(CIVIL_ROAD_GROUND_READ.run(cutting, { roadId: "mill", groundId: "eg" }, { ...WHOLE_MODEL_READ_SCOPE, complete: false, holdsAll: () => false })).toMatchObject({ refused: expect.stringContaining("needs every") as string });
    expect(CIVIL_ROAD_GROUND_READ.run(cutting, { roadId: "mill", groundId: "eg", slopes: { cutRun: 0, fillRun: 2, maxDistanceMm: 1000 } }, WHOLE_MODEL_READ_SCOPE)).toMatchObject({ refused: expect.stringContaining("slopes.cutRun") as string });
  });

  it("grades two kilometres in good time", () => {
    const m = model("rg-long", LEVEL, ground(-9, 7, 12, -4, 1200), line([{ x: -1000 * M, y: 0 }, { x: 1000 * M, y: 0 }], [[0, -4], [900, 3], [2000, 1]]), road());
    const start = performance.now();
    const next = commit(m, { ...GRADE, everyMm: 2 * M, slopes: { ...SLOPES, maxDistanceMm: 100 * M } });
    report(next, { slopes: { ...SLOPES, maxDistanceMm: 100 * M }, everyMm: 2 * M });
    expect(performance.now() - start).toBeLessThan(8000);
  });
});
