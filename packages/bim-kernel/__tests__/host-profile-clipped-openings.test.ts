/**
 * @jest-environment node
 *
 * A 6 m wall with a top rising from 1.8 to 3.0 m has a 14.4 m² face.
 * A level opening may be taller than the body or cross the roof midway.
 * Both solid blocks and takeoff must keep exactly the same material.
 */
import { hostSolidBlocks, hostVoidsOf, voidAreaM2, measuredValue, type BimElement, type Wall, type WallBodyPoint } from "../src";
import { tiltedZ } from "../src/geometry";
import { modelOf, openingRecord, wallRecord } from "./q7-fixtures";

const rising = [{ atMm: 0, baseMm: 0, topMm: 1800 }, { atMm: 6000, baseMm: 0, topMm: 3000 }];
const door = (x: number) => openingRecord("d", "w", "door", 900, 2100, x);

function check(bodyProfile: readonly WallBodyPoint[], openings: BimElement[], expectedM3: number) {
  const wall = wallRecord("w", { x: 0, y: 0 }, { x: 6000, y: 0 }, { bodyProfile, height: 3000, thickness: 200 }) as Wall;
  const { elements } = modelOf([wall, ...openings]);
  expect(measuredValue(elements, "w", "qto.volume")).toBeCloseTo(expectedM3, 9);
  expect(measuredValue(elements, "w", "qto.area_net")).toBeCloseTo(expectedM3 / 0.2, 9);
  let area = 0;
  for (const b of hostSolidBlocks(elements, wall, wall.height, bodyProfile) ?? []) {
    const xs = b.outline.map((p) => p.x);
    const left = Math.min(...xs);
    const right = Math.max(...xs);
    const heights = [left, right].map((x) => tiltedZ(b.z1, b.tilt1, { x, y: 0 }) - tiltedZ(b.z0, b.tilt0, { x, y: 0 }));
    expect(Math.min(...heights)).toBeGreaterThanOrEqual(-1e-7);
    area += (right - left) * (heights[0]! + heights[1]!) / 2;
  }
  expect(area / 1e6).toBeCloseTo(expectedM3 / 0.2, 9);
}

describe("host cuts on a profiled wall", () => {
  it.each([
    [1000, 2.52], // door is taller than the roof, so only 0.9 × 2.0 m is cut
    [1500, 2.50605], // head crosses the slope, leaving a 450 × 90 mm triangle
    [3000, 2.502], // entire 900 × 2100 mm opening fits
  ])("clips a door at %i mm in either direction", (x, expected) => {
    check(rising, [door(x)], expected);
    check(rising.map((p) => ({ ...p, topMm: 4800 - p.topMm })), [door(6000 - x)], expected);
  });

  it("counts overlapping cuts once and leaves nothing of an opening above the roof", () => {
    check(rising, [door(1500), openingRecord("d2", "w", "door", 900, 2100, 1500)], 2.50605);
    const win = openingRecord("win", "w", "window", 900, 400, 1000);
    if (win.kind !== "opening") throw new Error("Expected a window");
    check(rising, [{ ...win, values: { "opening.sill_mm": 2200 } }], 2.88);
  });

  it("clips a door taller than a flat wall even without a stored body profile", () => {
    const wall = wallRecord("w", { x: 0, y: 0 }, { x: 6000, y: 0 }, { height: 1800, thickness: 200 });
    const { elements } = modelOf([wall, door(3000)]);
    expect(measuredValue(elements, "w", "qto.volume")).toBeCloseTo(1.836, 9);
  });

  it("clips overlapping doors against the full semicircular face, including the portion past the chord length", () => {
    const start = { x: 0, y: 0 }, end = { x: 6000, y: 0 };
    const placement = { kind: "path", levelId: "lvl-1", start, segments: [{ kind: "arc", to: end, bulge: 1 }], offsetMm: 0, lateral: "center" };
    const wall = wallRecord("w", start, end, { height: 2400, thickness: 200, placement });
    const { elements } = modelOf([wall, door(3000), openingRecord("d2", "w", "door", 900, 2100, 3000)]);
    expect(measuredValue(elements, "w", "qto.length")).toBeCloseTo(3 * Math.PI, 9);
    expect(measuredValue(elements, "w", "qto.area_net")).toBeCloseTo(3 * Math.PI * 2.4 - 0.9 * 2.1, 9);
  });

  it("cuts half a round opening centred on the slope", () => {
    const wall = wallRecord("w", { x: 0, y: 0 }, { x: 6000, y: 0 }, { bodyProfile: rising });
    const seed = openingRecord("round", "w", "window", 600, 600, 1500);
    if (seed.kind !== "opening") throw new Error("Expected an opening");
    const bore = { ...seed, openingType: "opening" as const, values: { "opening.sill_mm": 1800, "opening.shape": "round" } };
    const { elements } = modelOf([wall, bore]);
    const [hole] = hostVoidsOf(elements, "w");
    expect(hole!.profile.length).toBeGreaterThan(4);
    check(rising, [bore], (14.4 - voidAreaM2(hole!) / 2) * 0.2);
  });

  it("withholds stale quantities for a profile from a different length", () => {
    for (const x of [3000, 9000]) {
      const wall = wallRecord("w", { x: 0, y: 0 }, { x, y: 0 }, { bodyProfile: rising });
      const { elements } = modelOf([wall]);
      expect(measuredValue(elements, "w", "qto.length")).toBe(x / 1000);
      expect(measuredValue(elements, "w", "qto.volume")).toBeNull();
    }
  });

  it("anchors a level sill at its midpoint and splits where the rising base meets it", () => {
    // Gross 16.2 m². The upslope half clips 450 × 45 / 2 mm² from the door.
    const base = [{ atMm: 0, baseMm: 0, topMm: 3000 }, { atMm: 6000, baseMm: 600, topMm: 3000 }];
    check(base, [door(3000)], (16.2 - 1.89 + 0.010125) * 0.2);
  });
});
