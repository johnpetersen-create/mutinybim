/** @jest-environment node */
import { profileAreaMm2 } from "../src/placement/geometric-math";
import { simplifyArea } from "../src/placement/simplify-area";

const LIMITS = { maxPoints: 8, toleranceMm: 1, areaShare: 0.001 };
/** A 4 x 3 m rectangle with a corner every 500 mm along its sides, the way an import can give one. */
const dense = [
  ...Array.from({ length: 8 }, (_, i) => ({ x: i * 500, y: 0 })),
  ...Array.from({ length: 6 }, (_, i) => ({ x: 4000, y: i * 500 })),
  ...Array.from({ length: 8 }, (_, i) => ({ x: 4000 - i * 500, y: 3000 })),
  ...Array.from({ length: 6 }, (_, i) => ({ x: 0, y: 3000 - i * 500 })),
];
const RECT = [{ x: 0, y: 0 }, { x: 4000, y: 0 }, { x: 4000, y: 3000 }, { x: 0, y: 3000 }];

describe("simplifyArea", () => {
  it("drops the corners on straight sides, round the end of the ring too, and moves nothing", () => {
    expect(simplifyArea(dense, [], LIMITS)).toEqual({ outline: RECT, holes: [], deviationMm: 0, areaShare: 0 });
  });

  it("simplifies each hole beside its own original", () => {
    const hole = [{ x: 1000, y: 1000 }, { x: 1500, y: 1000 }, { x: 2000, y: 1000.5 }, { x: 2000, y: 2000 }, { x: 1000, y: 2000 }];
    const out = simplifyArea(RECT, [hole], { ...LIMITS, maxPoints: 4 });
    expect(out?.outline).toEqual(RECT);
    expect(out?.holes).toEqual([[hole[0], hole[2], hole[3], hole[4]]]);
    // The dropped corner lies half of 0.5 mm off the new side.
    expect(out?.deviationMm).toBeCloseTo(0.25, 6);
  });

  it("gives up when a corner would move past the tolerance, or the ring has no area", () => {
    const zigzag = dense.map((p, i) => (i % 2 ? { x: p.x + 40, y: p.y + 40 } : p));
    expect(simplifyArea(zigzag, [], LIMITS)).toBeNull();
    expect(simplifyArea([], [], LIMITS)).toBeNull();
  });
});

describe("profileAreaMm2", () => {
  const area = (...stations: [atMm: number, heightMm: number][]) => profileAreaMm2(stations.map(([atMm, heightMm]) => ({ atMm, heightMm })), (s) => s.heightMm);

  it("sums the trapezoids between stations, with equal stations as steps", () => {
    expect(area([0, 1000], [2000, 3000], [2000, 500], [3000, 500])).toBe(2000 * 2000 + 1000 * 500);
  });

  it("refuses stations out of order, a negative height, and nothing to measure", () => {
    expect(area([0, 1000], [2000, 1000], [1000, 1000])).toBeNull();
    expect(area([0, 1000], [2000, -1])).toBeNull();
    expect(area([0, 1000])).toBeNull();
    expect(area()).toBeNull();
  });
});
