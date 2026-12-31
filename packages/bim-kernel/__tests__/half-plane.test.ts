// SPDX-License-Identifier: Apache-2.0
import { clipConvexHalfPlane, convexStripSpan, convexIntersectionArea, forEachRingEdge, signedPolygonArea } from "../src/placement/area-pieces";

const square = [{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 4 }, { x: 0, y: 4 }];

it("keeps a corner once and evaluates each point once", () => {
  const diagonal = jest.fn((p: { x: number; y: number }) => p.x - p.y);
  expect(clipConvexHalfPlane(square, diagonal)).toEqual(square.slice(0, 3));
  expect(diagonal).toHaveBeenCalledTimes(4);
  expect(clipConvexHalfPlane(square, p => -p.y)).toEqual(square.slice(0, 2));
  expect(clipConvexHalfPlane([], diagonal)).toEqual([]);
});

it("measures the same overlap in either winding even far from zero", () => {
  const shifted = square.map(({ x, y }) => ({ x: x + 1e8, y: y - 1e8 }));
  const other = shifted.map(({ x, y }) => ({ x: x + 2, y: y + 1 }));
  expect(convexIntersectionArea(shifted, other)).toBe(6);
  expect(convexIntersectionArea(other, shifted.slice().reverse())).toBe(6);
  expect(signedPolygonArea(clipConvexHalfPlane(shifted, p => p.x - (1e8 + 2)))).toBe(8);
  expect(convexIntersectionArea(square, square.map(({ x, y }) => ({ x: x + 4, y })))).toBe(0);
});

it("walks every outline edge once and refuses to bridge missing corners", () => {
  const edge = jest.fn();
  forEachRingEdge([], edge);
  expect(edge).not.toHaveBeenCalled();
  forEachRingEdge(square, edge);
  expect(edge.mock.calls).toEqual(square.map((a, i) => [a, square[(i + 1) % square.length]]));
  const incomplete = square.slice();
  delete incomplete[2];
  expect(() => forEachRingEdge(incomplete, edge)).toThrow("no corner 3");
});

it("clips the whole strip in either winding, including finite ends, skew and collapsed footprints", () => {
  const axis = { x: 1, y: 0 };
  const from = { x: -2, y: 0 };
  expect(convexStripSpan(square, from, axis, 8)).toEqual([2, 6]);
  expect(convexStripSpan(square, { x: 2, y: 2 }, { x: 0, y: 2 }, null, 4)).toEqual([-2, 2]);
  expect(convexStripSpan(square, from, { x: 0, y: 0 }, null)).toBeNull();
  expect(convexStripSpan(square, from, axis, 8, 1)).toBeNull();
  expect(convexStripSpan(square.slice(0, 2), from, axis, 8)).toBeNull();
  for (const p of [square, [...square].reverse()]) {
    expect(convexStripSpan(p, { x: -2, y: 2 }, axis, 5, 4)).toEqual([2, 5]);
    const skew = p.map(({ x, y }) => ({ x: x + y, y }));
    expect(convexStripSpan(skew, { x: 0, y: 2 }, axis, 9, 2)).toEqual([3, 5]);
  }
});
