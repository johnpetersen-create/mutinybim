/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/** #256: a flat area against terrain. The figures are worked by hand on a plane that rises 3 in 4: 1 m² in plan is 1.25 m² on it. */
import { DEFAULT_SETTINGS, asElementId, executeCommand, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { qty } from "@permitzip/bim-units";
import { PackSet, withPackSet } from "@permitzip/bim-pack";
import { CIVIL_AREA_GROUND_READ, CIVIL_PACK, IMPORT_LANDXML_SURFACES, gradingSurfaceRecord, readGradingSurfaces, reviewAreaGround, type AreaGroundReview } from "../src";

const SET = PackSet.create([CIVIL_PACK]);
const M = 1000, M2 = 1_000_000;
type P = readonly [number, number];
const ring = (pts: readonly P[]) => pts.map(([x, y]) => ({ x: x * M, y: y * M }));
const rect = (x0: number, y0: number, x1: number, y1: number): readonly P[] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
/** Points are [E, N, Z] in metres; LandXML is N, E, Z. */
const landXml = (points: readonly (readonly [number, number, number])[], faces: readonly (readonly [number, number, number])[]) =>
  `<LandXML version="1.2"><Units><Metric linearUnit="meter"/></Units><Surfaces><Surface name="Bank"><Definition surfType="TIN"><Pnts>${points.map(([e, n, z], i) => `<P id="${i + 1}">${n} ${e} ${z}</P>`).join("")}</Pnts><Faces>${faces.map((f) => `<F>${f.join(" ")}</F>`).join("")}</Faces></Definition></Surface></Surfaces></LandXML>`;
/** 8 m by 6 m, rising 3 in 4 toward the east. */
const BANK = landXml([[0, 0, 0], [8, 0, 6], [8, 6, 6], [0, 6, 0]], [[1, 2, 3], [1, 3, 4]]);

const bed = (outline: readonly P[], topM: number, extra: { holes?: readonly (readonly P[])[]; levelId?: string; slope?: { directionDeg: number; rise: number } } = {}): Command => ({
  type: "create_element", elementId: "bed", classId: "civil.site_surface", kind: "slab", levelId: extra.levelId ?? "L1",
  placement: { kind: "area", outline: ring(outline), ...(extra.holes ? { holes: extra.holes.map(ring) } : {}), ...(extra.slope ? { slope: extra.slope } : {}) },
  baseOffsetMm: topM * M, size: { thicknessMm: 150 }, values: { "material.id": "civil.groundcover" },
} as Command);

function site(area: Command, xml = BANK): ModelState {
  const cmds: Command[] = [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    { type: "create_level", levelId: "L2", name: "Level 2", elevationMm: 2 * M },
    { type: IMPORT_LANDXML_SURFACES, landXml: xml, roles: { Bank: "existing" } } as Command,
    area,
  ];
  return withPackSet(SET, () => withUpgradePolicy(() => true, () => cmds.reduce<ModelState>((m, cmd) => {
    const r = executeCommand(m, cmd);
    if (!r.ok) throw new Error(`${cmd.type}: ${r.error.message}`);
    return r.model;
  }, { modelId: "bank", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS })));
}
const review = (m: ModelState): AreaGroundReview => {
  const r = reviewAreaGround(m, { areaId: "bed", surfaceId: "gs-bank" });
  if ("refused" in r) throw new Error(r.refused);
  return r;
};

describe("a flat area against terrain", () => {
  it("gives the plan and slope area of one sloping plane, and how far the bed floats and is buried", () => {
    const m = site(bed(rect(1, 1, 5, 5), 3)), before = JSON.stringify(m.elements);
    // 4 m by 4 m; the ground under it runs from 0.75 m to 3.75 m.
    expect(review(m)).toEqual({
      areaId: "bed", surfaceId: "gs-bank", status: "covered", planMm2: 16 * M2, ground: { planMm2: 16 * M2, slopeMm2: 20 * M2 },
      missing: { planMm2: 0, pieceCount: 0, pieces: [] },
      top: { lowestMm: -750, highestMm: 2250 }, underside: { lowestMm: -900, highestMm: 2100 },
    });
    expect(JSON.stringify(m.elements)).toBe(before);
  });

  it("measures the ground that is missing and says where, and counts only what it found", () => {
    // Half of it is past the surface's east edge at 8 m.
    const r = review(site(bed(rect(6, 1, 10, 5), 6)));
    expect(r).toMatchObject({ status: "partly_covered", planMm2: 16 * M2, ground: { planMm2: 8 * M2, slopeMm2: 10 * M2 }, missing: { planMm2: 8 * M2 }, top: { lowestMm: 0, highestMm: 1500 } });
    for (const p of r.missing.pieces.flat()) expect(p.x).toBeGreaterThanOrEqual(8 * M);
    // Wholly off it.
    expect(review(site(bed(rect(20, 1, 24, 5), 6)))).toMatchObject({ status: "no_ground", ground: { planMm2: 0, slopeMm2: 0 }, missing: { planMm2: 16 * M2 }, top: null, underside: null });
  });

  it("finds a hole inside the surface that no edge of the bed crosses", () => {
    // A flat 6 m square with its middle 2 m square left out.
    const pts = [[0, 0, 0], [6, 0, 0], [6, 6, 0], [0, 6, 0], [2, 2, 0], [4, 2, 0], [4, 4, 0], [2, 4, 0]] as const;
    const r = review(site(bed(rect(1, 1, 5, 5), 0), landXml(pts, [[1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 4, 8], [3, 8, 7], [4, 1, 5], [4, 5, 8]])));
    expect(r).toMatchObject({ status: "partly_covered", ground: { planMm2: 12 * M2, slopeMm2: 12 * M2 }, missing: { planMm2: 4 * M2 }, top: { lowestMm: 0, highestMm: 0 } });
  });

  it("leaves out the bed's own openings, follows an L shape, a higher level and a sloped slab", () => {
    expect(review(site(bed(rect(1, 1, 5, 5), 3, { holes: [rect(2, 2, 3, 3)] })))).toMatchObject({ status: "covered", planMm2: 15 * M2, ground: { slopeMm2: 18.75 * M2 } });
    expect(review(site(bed([[1, 1], [5, 1], [5, 2], [2, 2], [2, 5], [1, 5]], 3)))).toMatchObject({ planMm2: 7 * M2, ground: { slopeMm2: 8.75 * M2 } });
    expect(review(site(bed(rect(1, 1, 5, 5), 1, { levelId: "L2" }))).top).toEqual({ lowestMm: -750, highestMm: 2250 });
    // Tilted as the bank is, its top stays 0.25 m above it from end to end.
    expect(review(site(bed(rect(1, 1, 5, 5), 1, { slope: { directionDeg: 0, rise: 0.75 } }))).top).toEqual({ lowestMm: 250, highestMm: 250 });
  });

  it("refuses a surface whose triangles overlap, which has no one height there", () => {
    // An import refuses overlapping triangles, so only a surface stored before that check can hold them.
    const m = site(bed(rect(1, 1, 5, 5), 0), landXml([[0, 0, 0], [6, 0, 0], [6, 6, 0], [0, 6, 0]], [[1, 2, 3], [1, 3, 4]]));
    const [surface] = readGradingSurfaces(m.elements).surfaces;
    if (!surface) throw new Error("no surface");
    const raised = ([[0, 0], [6, 0], [6, 5]] as const).map(([e, n], i) => ({ id: `x${i}`, easting: qty("length", e, "m"), northing: qty("length", n, "m"), elevation: qty("length", 1, "m") }));
    const record = gradingSurfaceRecord(asElementId("gs-bank"), { ...surface, points: [...surface.points, ...raised], faces: [...surface.faces, { a: 4, b: 5, c: 6 }] });
    const stored = { ...m, elements: { ...m.elements, "gs-bank": record } };
    expect(reviewAreaGround(stored, { areaId: "bed", surfaceId: "gs-bank" })).toEqual({ refused: expect.stringMatching(/cover some of the same ground/) });
  });

  it("adds up on a survey of many triangles", () => {
    const n = 60, pts: [number, number, number][] = [], faces: [number, number, number][] = [];
    for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) pts.push([i / 10, j / 10, (i / 10) * 0.75]);
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) { const a = j * (n + 1) + i + 1; faces.push([a, a + 1, a + n + 2], [a, a + n + 2, a + n + 1]); }
    const r = review(site(bed([[0.33, 0.27], [5.71, 0.4], [4.9, 5.63], [0.5, 5.1]], 3), landXml(pts, faces)));
    expect(r).toMatchObject({ status: "covered", missing: { pieceCount: 0 } });
    expect(Math.abs(r.ground.planMm2 - r.planMm2)).toBeLessThan(2000);
    expect(r.ground.slopeMm2 / r.ground.planMm2).toBeCloseTo(1.25, 6);
  });

  it("does not place a slab at project zero when its level has disappeared", () => {
    const model = site(bed(rect(1, 1, 5, 5), 1, { levelId: "L2" }));
    const elements = { ...model.elements };
    delete elements.L2;
    expect(reviewAreaGround({ ...model, elements }, { areaId: "bed", surfaceId: "gs-bank" })).toEqual({ refused: expect.stringMatching(/level elevation/) });
  });

  it("refuses what it can't compare, and a read of half the model", () => {
    const m = site(bed(rect(1, 1, 5, 5), 3));
    expect(reviewAreaGround(m, { areaId: "L1", surfaceId: "gs-bank" })).toEqual({ refused: expect.stringMatching(/"L1" isn't a floor or a site surface/) });
    expect(reviewAreaGround(m, { areaId: "bed", surfaceId: "bed" })).toEqual({ refused: expect.stringMatching(/isn't a grading surface/) });
    expect(CIVIL_AREA_GROUND_READ.run(m, { areaId: "bed" })).toEqual({ refused: expect.stringMatching(/Give areaId/) });
    expect(CIVIL_AREA_GROUND_READ.run(m, { areaId: "bed", surfaceId: "gs-bank" }, { complete: false, holdsAll: (k: string) => k === "slab" } as never)).toEqual({ refused: "To compare an area with the ground, include civil.grading_surface, level in the script's reads." });
  });
});
