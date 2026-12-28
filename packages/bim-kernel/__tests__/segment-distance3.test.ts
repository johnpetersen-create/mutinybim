/** @jest-environment node */
import { sweptDiskChords } from "../src/math/swept-disk";
import { closestSegmentPair3, convexFaceDistance3, sweepContact3 } from "../src/segment-distance3";

const p = (x: number, y: number, z = 0) => ({ x, y, z });
const measure = convexFaceDistance3([p(0, 0), p(10, 0), p(10, 10), p(0, 10)], p(0, 0, 1));

it("finds the interior minimum with both endpoints outside the footprint", () => {
  expect(measure(p(-45, 5, 4), p(55, 5, 4))).toEqual({ point: p(5, 5, 4), distanceSquared: 16 });
  expect(measure(p(5, 5, 4), p(5, 5, -4))).toEqual({ point: p(5, 5), distanceSquared: 0 });
  expect(measure(p(5, 5, 4), p(5, 5, 5), 16)).toBeNull();
});

it("checks oblique edges, corners, degenerate segments and reversed endpoints", () => {
  const a = p(-5, 5, 1), b = p(5, 5, 11);
  // The projection enters the face at z = 6, but the edge is closer at (-3, 5, 3).
  for (const [x, y] of [[a, b], [b, a]] as const) {
    expect(measure(x, y)).toEqual({ point: p(-3, 5, 3), distanceSquared: 18 });
    expect(closestSegmentPair3(x, y, p(0, 0), p(0, 10)).second).toEqual(p(0, 5));
  }
  const corner = p(-3, -4);
  expect(measure(corner, corner)).toEqual({ point: corner, distanceSquared: 25 });
  expect(closestSegmentPair3(a, b, p(0, 5), p(0, 5)).first).toEqual(p(-3, 5, 3));
});

it("measures annotated arc pairs away from their tessellation vertices, including tangencies", () => {
  const arc = (x0: number, side: number, z: number) => {
    const start = -0.367, sweepRad = Math.PI / 2;
    const pointsMm = Array.from({ length: 5 }, (_, i) => {
      const a = start + sweepRad * i / 4;
      return p(x0 + side * 1000 * Math.cos(a), 1000 * Math.sin(a), z);
    });
    return Array.from(sweptDiskChords({ pointsMm, radiusMm: 8, arcs: [{ start: 0, end: 4, sweepRad }] }));
  };
  const a = arc(0, 1, 0);
  const hit = (b: typeof a) => a.some(first => b.some(second => sweepContact3(first, second, 16 - 1e-6)));
  expect(hit(arc(2015.999, -1, 0))).toBe(true);
  expect(hit(arc(2016, -1, 0))).toBe(false);
  expect(hit(arc(0, 1, 16))).toBe(false);
  expect(hit(arc(0, 1, 15.999))).toBe(true);
});
