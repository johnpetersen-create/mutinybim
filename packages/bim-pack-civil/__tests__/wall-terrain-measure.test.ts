/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { qty } from "@permitzip/bim-units";
import { measureWallTerrain, type WallTerrainFace } from "../src/wall-terrain-measure";
import type { GradingSurface, TinFace, TinVertex } from "../src/surfaces";

const face: WallTerrainFace = {
  start: { x: 0, y: 0 }, end: { x: 6000, y: 0 }, side: "left", fromMm: 0, toMm: 6000,
  profile: [{ stationMm: 0, baseMm: 0, topMm: 3000 }, { stationMm: 6000, baseMm: 0, topMm: 3000 }],
};
type Strip = { x: [number, number]; edge: [number, number]; z?: [number, number]; back?: number };
function terrain(...strips: Strip[]): GradingSurface {
  const points: TinVertex[] = [], faces: TinFace[] = [];
  for (const { x, edge, z = [1000, 1000] as const, back = 2000 } of strips) {
    const n = points.length;
    for (const [i, outward] of [[0, edge[0]], [1, edge[1]], [1, back], [0, back]] as const) {
      points.push({ id: String(points.length), easting: qty("length", x[i] / 1000, "m"),
        northing: qty("length", outward / 1000, "m"), elevation: qty("length", z[i] / 1000, "m") });
    }
    faces.push({ a: n, b: n + 1, c: n + 2 }, { a: n, b: n + 3, c: n + 2 }); // Mixed winding.
  }
  return { id: "site", name: "Graded yard", role: "proposed", linearUnit: "m", sourceLinearUnit: "meter", points, faces };
}
const design = [{ stationMm: 0, elevationMm: 1000 }, { stationMm: 6000, elevationMm: 1000 }];

describe("straight exterior wall against a selected TIN", () => {
  it("finds the 2 m notch even though both wall ends touch; a designated contact stretch excludes a light well", () => {
    const ground = terrain(
      { x: [0, 2000], edge: [0, 0] }, { x: [2000, 4000], edge: [50, 50] }, { x: [4000, 6000], edge: [0, 0] },
    );
    const [gap, ...others] = measureWallTerrain(ground, { ...face, grade: design }, 5);
    expect(others).toEqual([]);
    expect(gap).toMatchObject({ kind: "gap", fromMm: 2000, toMm: 4000, distanceMm: 50, elevationMm: 1000 });
    expect(gap!.stationMm).toBeGreaterThan(2000);
    expect(gap!.stationMm).toBeLessThan(4000);
    expect(measureWallTerrain(ground, { ...face, toMm: 2000 }, 5)).toEqual([]);
    expect(measureWallTerrain(ground, { ...face, fromMm: 4000 }, 5)).toEqual([]);
    expect(measureWallTerrain(ground, face, 50)).toEqual([]);
  });

  it("flags an unmeasurable grade when the terrain stops within the contact tolerance", () => {
    const ground = terrain({ x: [0, 6000], edge: [5, 5] });
    expect(measureWallTerrain(ground, face, 10)).toEqual([]);
    expect(measureWallTerrain(ground, { ...face, grade: design }, 10)).toMatchObject([
      { kind: "grade-unavailable", fromMm: 0, toMm: 6000, distanceMm: null, elevationMm: null },
    ]);
  });

  it("measures height at the interior TIN edge independently of contact and respects the tolerance crossing", () => {
    const ground = terrain(
      { x: [0, 3000], edge: [-150, -150], z: [1000, 850] },
      { x: [3000, 6000], edge: [-150, -150], z: [850, 1000] },
    );
    expect(measureWallTerrain(ground, face, 0)).toEqual([]);
    const [dip, ...other] = measureWallTerrain(ground, { ...face, grade: design }, 50);
    expect(other).toEqual([]);
    expect(dip).toMatchObject({ kind: "grade-low", stationMm: 3000, distanceMm: 150, elevationMm: 850 });
    expect(dip!.fromMm).toBeCloseTo(1000);
    expect(dip!.toMm).toBeCloseTo(5000);
    const matching = [...design.slice(0, 1), { stationMm: 3000, elevationMm: 850 }, design[1]!];
    expect(measureWallTerrain(ground, { ...face, grade: matching }, 0)).toEqual([]);
  });

  it("clips to the exterior side and measures a widening gap across a TIN edge crossing the wall", () => {
    const ground = terrain({ x: [0, 6000], edge: [-100, 100] });
    const [gap, ...other] = measureWallTerrain(ground, face, 50);
    expect(other).toEqual([]);
    expect(gap).toMatchObject({ kind: "gap", fromMm: 4500, toMm: 6000, stationMm: 6000, distanceMm: 100 });
    const reversed = { ...face, start: face.end, end: face.start, side: "right" as const };
    const [same] = measureWallTerrain(ground, reversed, 50);
    expect(same).toMatchObject({ fromMm: 0, toMm: 1500, stationMm: 0, distanceMm: 100 });
  });

  it("marks uncovered spans without a width for terrain on the wrong side, beyond an end, or at an unrelated elevation", () => {
    const ground = terrain(
      { x: [0, 1000], edge: [-900, -900], back: 0 },
      { x: [5000, 6000], edge: [300, 300], z: [5000, 5000] },
      { x: [6500, 7000], edge: [10, 10] },
    );
    expect(measureWallTerrain(ground, { ...face, grade: design }, 1)).toEqual([
      expect.objectContaining({ kind: "uncovered", fromMm: 0, toMm: 6000, distanceMm: null, elevationMm: null }),
    ]);
  });

  it("uses the finite wall face in 3D and both sides of a stepped wall profile", () => {
    const ground = terrain({ x: [0, 6000], edge: [0, 0], z: [750, 750] });
    const profile = [
      { stationMm: 0, baseMm: 0, topMm: 2000 }, { stationMm: 2000, baseMm: 0, topMm: 2000 },
      { stationMm: 2000, baseMm: 1000, topMm: 3000 }, { stationMm: 4000, baseMm: 1000, topMm: 3000 },
      { stationMm: 4000, baseMm: 0, topMm: 700 }, { stationMm: 6000, baseMm: 0, topMm: 700 },
    ];
    expect(measureWallTerrain(ground, { ...face, profile }, 10)).toMatchObject([
      { kind: "below-wall", fromMm: 2000, toMm: 4000, distanceMm: 250 },
      { kind: "above-wall", fromMm: 4000, toMm: 6000, distanceMm: 50 },
    ]);
  });

  it("splits a sloping terrain edge at the sill and head and measures the maximum on each solid stretch", () => {
    const facade = { ...face, openings: [{ elementId: "window", fromMm: 0, toMm: 6000, sillMm: 1000, headMm: 1500 }] };
    const ground = terrain(
      { x: [0, 3000], edge: [30, 90], z: [500, 1250] },
      { x: [3000, 6000], edge: [90, 30], z: [1250, 2000] },
    );
    expect(measureWallTerrain(ground, facade, 10)).toMatchObject([
      { kind: "opening", fromMm: 2000, toMm: 4000, stationMm: 3000, distanceMm: null },
      { kind: "gap", fromMm: 0, toMm: 2000, stationMm: 2000, distanceMm: 70 },
      { kind: "gap", fromMm: 4000, toMm: 6000, stationMm: 4000, distanceMm: 70 },
    ]);
  });

  it("requires an observed terrain height for an opening and still checks design grade across it", () => {
    const facade = { ...face, openings: [{ elementId: "window", fromMm: 1000, toMm: 5000, sillMm: 800, headMm: 2000 }] };
    const observed = terrain({ x: [0, 3000], edge: [0, 0], z: [850, 850] });
    expect(measureWallTerrain(observed, { ...facade, grade: design }, 10)).toMatchObject([
      { kind: "opening", fromMm: 1000, toMm: 3000, distanceMm: null },
      { kind: "uncovered", fromMm: 3000, toMm: 6000, distanceMm: null },
      { kind: "grade-low", fromMm: 0, toMm: 3000, distanceMm: 150 },
    ]);
    // Tolerance governs discrepancies with the ground, not the physical extent of a wall opening.
    const belowSill = terrain({ x: [0, 6000], edge: [50, 50], z: [795, 795] });
    expect(measureWallTerrain(belowSill, facade, 10)).toMatchObject([{ kind: "gap", fromMm: 0, toMm: 6000, distanceMm: 50 }]);
  });

  it("uses grade knots inside a single planar face and reports the high side as well", () => {
    const ground = terrain({ x: [0, 6000], edge: [0, 0] });
    const grade = [{ stationMm: 0, elevationMm: 1000 }, { stationMm: 1800, elevationMm: 850 }, { stationMm: 6000, elevationMm: 1000 }];
    expect(measureWallTerrain(ground, { ...face, grade }, 0)).toMatchObject([
      { kind: "grade-high", fromMm: 0, toMm: 6000, stationMm: 1800, distanceMm: 150 },
    ]);
  });
});
