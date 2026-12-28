/** @jest-environment node */
import { boxConvex, closestVector, distance, measurePair, p3, piecesTouch } from "../src/geometry/convex";

test("a support scan reads the first vertex only as often as its neighbours", () => {
  const a = boxConvex({ min: p3(0, 0, 0), max: p3(10, 10, 10) });
  const b = boxConvex({ min: p3(13, 14, 22), max: p3(23, 24, 32) });
  // Count work independently of runner speed and the number of GJK iterations.
  const reads = a.points.map(() => 0);
  const points = a.points.slice();
  a.points.forEach((point, i) => {
    Object.defineProperty(points, i, {
      get() {
        reads[i] = reads[i]! + 1;
        return point;
      },
    });
  });
  expect(distance({ ...a, points }, b)).toBe(13);
  expect(reads[0]).toBeGreaterThan(0);
  expect(new Set(reads).size).toBe(1);
});

describe.each([0, 10_000_000])("convex distance at offset %i mm", (origin) => {
  const cube = (x: number, y: number, z: number) =>
    boxConvex({
      min: p3(origin + x, origin + y, z),
      max: p3(origin + x + 10, origin + y + 10, z + 10),
    });
  const a = cube(0, 0, 0);

  test.each([
    [13, 0, 0, 3],
    [13, 14, 0, 5],
    [13, 14, 22, 13],
    [10, 10, 10, 0],
  ] as const)("offset (%i, %i, %i) has gap %i mm", (x, y, z, gap) => {
    const b = cube(x, y, z);
    expect(distance(a, b)).toBe(gap);
    expect(distance(b, a)).toBe(gap);
    expect(measurePair([a], [b], Infinity)).toEqual({ kind: "gap", gapMm: gap });
  });

  test("overlap has zero distance but retains its penetration depth", () => {
    const b = cube(8, 7, 6);
    expect(distance(a, b)).toBe(0);
    expect(measurePair([a], [b], Infinity)).toEqual({ kind: "overlap", depthMm: 2 });
  });
});

test("distance refuses an empty piece or a missing vertex instead of measuring partial geometry", () => {
  const box = boxConvex({ min: p3(0, 0, 0), max: p3(10, 10, 10) });
  const sparse = box.points.slice();
  delete sparse[1];
  for (const points of [[], sparse]) {
    expect(() => distance({ ...box, points }, box)).toThrow("missing vertex");
  }
});

test("the closest vector points from the second piece to the first and is as long as their distance", () => {
  const a = boxConvex({ min: p3(13, 14, 22), max: p3(23, 24, 32) }), b = boxConvex({ min: p3(0, 0, 0), max: p3(10, 10, 10) });
  expect(closestVector(a, b)).toEqual(p3(3, 4, 12));
  expect(closestVector(b, a)).toEqual(p3(-3, -4, -12));
  expect(closestVector(a, a)).toEqual(p3(0, 0, 0));
});

describe.each([0, 10_000_000])("piecesTouch at offset %i mm", (origin) => {
  const block = (x: number, size = 10) => boxConvex({ min: p3(origin + x, origin, 0), max: p3(origin + x + size, origin + size, size) });

  test("two bodies touch when they overlap, meet or stand closer than the tolerance, in either order", () => {
    for (const [x, touch] of [[5, true], [10, true], [10.9, true], [11.1, false], [40, false]] as const) {
      expect([x, piecesTouch([block(0)], [block(x)], 1), piecesTouch([block(x)], [block(0)], 1)]).toEqual([x, touch, touch]);
    }
  });

  test("one touching piece is enough, and no piece touches nothing", () => {
    expect(piecesTouch([block(-100), block(0)], [block(500), block(10)], 1)).toBe(true);
    expect(piecesTouch([], [block(0)], 1)).toBe(false);
  });
});
