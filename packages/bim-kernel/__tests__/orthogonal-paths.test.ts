// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { orthogonalPaths, segmentOutlineDistance, type OrthogonalPathInput, type Vec2 } from "../src";

const box = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
const base: OrthogonalPathInput = {
  start: { x: 0, y: 0 }, end: { x: 6000, y: 0 }, leave: { x: 1, y: 0 }, endFaces: { x: -1, y: 0 },
  region: { min: { x: -500, y: -2000 }, max: { x: 6500, y: 3000 } },
  obstacles: [], keepMm: 100, bendRadiusMm: 150, minLegMm: 100, maxBends: 4, maxPaths: 8,
};
/** What a chord of a 15° piece cuts inside a 150 mm bend. */
const CUT = 150 * (1 - Math.cos(Math.PI / 24));
const column = { outline: box(2800, -300, 3200, 190) };

describe("orthogonalPaths", () => {
  it("runs straight when nothing is in the way", () => {
    expect(orthogonalPaths(base)).toEqual({ paths: [{ points: [base.start, base.end], lengthMm: 6000, bends: 0 }], exhausted: true });
  });

  it("bounds large imported outlines before discarding distant obstacles", () => {
    const far = Array<Vec2>(160_000).fill({ x: 100_000, y: 200_000 });
    expect(orthogonalPaths({ ...base, obstacles: [{ outline: far }, column] })).toEqual(orthogonalPaths({ ...base, obstacles: [column] }));
  });

  it("goes both ways round an outline, shortest first, keeping its distance", () => {
    const { paths } = orthogonalPaths({ ...base, obstacles: [column] });
    expect(paths.map((p) => p.bends)).toEqual([4, 4]);
    // Up 300: just room for two bends, and past the outline's 190 and the distance kept. Down 400 and what a bend's chord cuts, 1.28. Less 2R - πR/2 at each of four bends.
    const bends = 4 * 150 * (2 - Math.PI / 2);
    expect(paths.map((p) => p.lengthMm)).toEqual([expect.closeTo(6600 - bends, 6), expect.closeTo(6800 + 2 * CUT - bends, 6)]);
    expect(paths.map((p) => p.points[2]?.y)).toEqual([300, expect.closeTo(-400 - CUT, 6)]);
    // Every place to turn off gives the same length. It turns as near the outline as its bends allow, not at the start.
    for (const { points } of paths) expect([points[1]?.x, points[4]?.x]).toEqual([2650, 3350]);
    for (const { points } of paths) points.slice(1).forEach((p, i) => expect(segmentOutlineDistance(points[i]!, p, column.outline)).toBeGreaterThanOrEqual(99.9));
  });

  it("reserves a real straight after both bends have taken their share", () => {
    const { paths } = orthogonalPaths({ ...base, obstacles: [column], minStraightMm: 125 });
    expect(paths).toHaveLength(2);
    for (const path of paths) {
      const points = path.points;
      for (let i = 1; i < points.length; i++) {
        const a = points[i - 1]!, b = points[i]!;
        const turns = Number(i > 1) + Number(i < points.length - 1);
        expect(Math.hypot(a.x - b.x, a.y - b.y) - turns * base.bendRadiusMm).toBeGreaterThanOrEqual(125 - 1e-6);
      }
    }
  });

  it("finds none past a wall across the region, or with too few bends", () => {
    expect(orthogonalPaths({ ...base, obstacles: [{ outline: box(2800, -3000, 3200, 4000) }] })).toEqual({ paths: [], exhausted: true });
    expect(orthogonalPaths({ ...base, obstacles: [column], maxBends: 3 }).paths).toEqual([]);
  });

  it("honours the way each end faces", () => {
    const [back] = orthogonalPaths({ ...base, leave: { x: 0, y: 1 } }).paths;
    expect(back?.points[1]?.x).toBe(0);
    expect(orthogonalPaths({ ...base, leave: { x: -1, y: 0 }, region: { min: { x: -100, y: -2000 }, max: { x: 6500, y: 3000 } } }).paths).toEqual([]);
  });

  it("lets only the joining leg touch what an end is on", () => {
    const { paths } = orthogonalPaths({ ...base, leave: { x: -1, y: 0 }, region: { min: { x: -1500, y: -2000 }, max: { x: 6500, y: 3000 } }, obstacles: [{ outline: box(0, -300, 400, 300), joins: "start" }] });
    expect(paths.length).toBeGreaterThan(0);
    for (const { points } of paths) points.slice(2).forEach((p, i) => expect(segmentOutlineDistance(points[i + 1]!, p, box(0, -300, 400, 300))).toBeGreaterThanOrEqual(99.9));
  });

  it("finds the way through a crowded room without using up its steps", () => {
    // 40 outlines in five staggered rows, one row across the straight line.
    const obstacles = Array.from({ length: 40 }, (_, n) => {
      const row = n % 5, x = 2000 + Math.floor(n / 5) * 3000 + (row % 2) * 700, y = -6000 + row * 3000;
      return { outline: box(x, y, x + 600, y + 600) };
    });
    const room = { ...base, start: { x: 0, y: 300 }, end: { x: 28000, y: 300 }, region: { min: { x: -500, y: -9000 }, max: { x: 28500, y: 9000 } }, obstacles };
    const [first] = orthogonalPaths({ ...room, maxPaths: 1 }).paths;
    expect(first?.bends).toBe(4);
    for (const o of obstacles) first?.points.slice(1).forEach((p, i) => expect(segmentOutlineDistance(first.points[i]!, p, o.outline)).toBeGreaterThanOrEqual(99.9));
  });

  it("says when it stopped early, and answers the same each time", () => {
    const many = { ...base, obstacles: [column, { outline: box(4500, 600, 4700, 900) }, { outline: box(1200, -900, 1400, -500) }] };
    expect(orthogonalPaths({ ...many, maxPaths: 1 })).toMatchObject({ exhausted: false, paths: [{ bends: 4 }] });
    expect(orthogonalPaths({ ...many, maxTries: 5 }).exhausted).toBe(false);
    expect(orthogonalPaths(many)).toEqual(orthogonalPaths({ ...many, obstacles: [...many.obstacles].reverse() }));
  });
});
