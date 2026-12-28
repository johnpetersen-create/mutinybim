/** @jest-environment node */
import { boxConvex, loftConvex, measurePair, p3, penetration, pointsInBand, type Convex } from "../src/geometry/convex";

test("a thin plate projecting into a partition must move to the nearest separating face", () => {
  const wall = boxConvex({ min: p3(0, 0, 0), max: p3(3000, 100, 3000) });
  const plate = (shift: number) =>
    boxConvex({ min: p3(500, 60 + shift, 2200), max: p3(900, 460 + shift, 2206) });
  // The wall contains the plate's 6 mm vertical projection. Moving up by
  // 6 mm cannot clear it. A 40 mm move in +y does, and 39 mm still overlaps.
  expect(penetration(wall, plate(0), "separation")).toBe(40);
  expect(penetration(plate(0), wall, "separation")).toBe(40);
  expect(penetration(wall, plate(39), "separation")).toBe(1);
  expect(penetration(wall, plate(40), "separation")).toBe(0);
  expect(penetration(wall, plate(41), "separation")).toBeLessThan(0);
  expect(penetration(wall, plate(0))).toBe(6);
});

test("aligned boxes skip the length calculation for parallel edges", () => {
  const a = boxConvex({ min: p3(0, 0, 0), max: p3(10, 10, 10) });
  const b = boxConvex({ min: p3(8, 3, 4), max: p3(18, 13, 14) });
  const lengths = jest.spyOn(Math, "hypot");
  try {
    const depth = penetration(a, b);
    const calls = lengths.mock.calls.length;
    expect(depth).toBe(2);
    // Of the nine edge pairs, only six have a nonzero cross product.
    expect(calls).toBeLessThanOrEqual(6);
  } finally {
    lengths.mockRestore();
  }
});

test.each([1, -1])("parallel edge pairs with direction %i leave face overlap unchanged", (sign) => {
  const a = boxConvex({ min: p3(0, 0, 0), max: p3(10, 10, 10) });
  const b = boxConvex({ min: p3(8, 3, 4), max: p3(18, 13, 14) });
  const edges = b.edges.map(e => p3(sign * e.x, sign * e.y, sign * e.z));
  expect(penetration(a, { ...b, edges })).toBe(2);
});

test.each([1, -1])("a nearly parallel edge still supplies a separating axis (%i)", (sign) => {
  // Isolate the edge test. The two segments project onto z = 0 and z = 3.
  const a = { points: [p3(0, 0, 0), p3(1, 0, 0)], normals: [], edges: [p3(1, 0, 0)] };
  const tilt = 1e-8;
  const b = { points: [p3(0, 0, 3), p3(sign, tilt, 3)], normals: [], edges: [p3(sign, tilt, 0)] };
  expect(penetration(a, b)).toBeCloseTo(-3, 12);
  expect(penetration(b, a)).toBeCloseTo(-3, 12);
});

describe("two bodies in many pieces", () => {
  /** Barrels leaning a little differently, so no two share a face or an edge direction. */
  const barrels = (x: number, turn: number): Convex[] => Array.from({ length: 6 }, (_, k) => {
    const ring = (z: number, lean: number) => Array.from({ length: 24 }, (_, i) => {
      const a = turn + (i * Math.PI) / 12;
      return p3(x + lean + 40 * Math.cos(a), 45 * k + 40 * Math.sin(a), z);
    });
    return loftConvex(ring(0, 0), ring(300, 5 + k));
  });

  it.each(["intersection", "separation"] as const)("answers with the deepest overlap of any two, in %s", (mode) => {
    const [a, b] = [barrels(0, 0), barrels(31, 0.05)];
    const deepest = Math.max(...a.flatMap((p) => b.map((q) => penetration(p, q, mode))));
    expect(deepest).toBeGreaterThan(10);
    expect(measurePair(a, b, 100, mode)).toEqual({ kind: "overlap", depthMm: deepest });
    expect(measurePair([...a].reverse(), b, 100, mode)).toEqual({ kind: "overlap", depthMm: deepest });
  });

  it("leaves a pair as soon as it can't be the deepest", () => {
    const [a, b] = [barrels(0, 0), barrels(31, 0.05)];
    const lengths = jest.spyOn(Math, "hypot");
    const calls = (work: () => unknown) => { lengths.mockClear(); work(); return lengths.mock.calls.length; };
    try {
      const every = calls(() => a.forEach((p) => b.forEach((q) => penetration(p, q))));
      expect(calls(() => measurePair(a, b, 100))).toBeLessThan(every / 3);
    } finally {
      lengths.mockRestore();
    }
  });
});

test.each([
  ["corner", { points: [undefined] }, /missing vertex/],
  ["face direction", { normals: [undefined] }, /missing face or edge direction/],
  ["edge direction", { edges: [undefined] }, /missing face or edge direction/],
])("a damaged solid with a missing %s stops the check and says why, on either side", (_what, damage, why) => {
  const sound = boxConvex({ min: p3(0, 0, 0), max: p3(10, 10, 10) });
  const other = boxConvex({ min: p3(8, 3, 4), max: p3(18, 13, 14) });
  // Assign past the types: a build step gone wrong would leave the same gap.
  const damaged: Convex = Object.assign({ ...other }, damage);
  expect(penetration(sound, other)).toBe(2);
  expect(() => penetration(sound, damaged)).toThrow(why);
  expect(() => penetration(damaged, sound)).toThrow(why);
});

test("cutting a solid with a gap in its corners stops instead of leaving the cut points out", () => {
  const box = boxConvex({ min: p3(0, 0, 0), max: p3(10, 10, 10) });
  expect(pointsInBand(box, (p) => p.z - 5, 2, 0).length).toBeGreaterThanOrEqual(8);
  const points = [...box.points];
  delete points[1];
  expect(() => pointsInBand({ ...box, points }, (p) => p.z - 5, 2, 0)).toThrow(/missing vertex/);
});
