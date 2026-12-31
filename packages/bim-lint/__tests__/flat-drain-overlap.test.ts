/**
 * @jest-environment node
 *
 * The import leaves out a flat drain by its own measure of how deep two pipes overlap (`import/flat-drains.ts` in the
 * kernel). It has to agree with the clash check's, or the import would let a clash in or leave out a drain for nothing.
 */
import { barrelOverlapMm } from "../../bim-kernel/src/import/flat-drains";
import { roundRunSolid } from "../src/shapes";
import { penetration } from "../src/geometry/convex";
import type { BimElement, RunSegment } from "@permitzip/bim-kernel";

type P = { x: number; y: number; z: number };
const elements = { L: { id: "L", kind: "level", name: "L", elevationMm: 0 } } as unknown as Record<string, BimElement>;
const barrelOf = (a: P, b: P, r: number) => {
  const l = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
  return { mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, z: (a.z + b.z) / 2 }, along: { x: (b.x - a.x) / l, y: (b.y - a.y) / l, z: (b.z - a.z) / l }, half: l / 2, r };
};
const solid = (a: P, b: P, r: number) => roundRunSolid(elements, { id: "r", kind: "run_segment", domain: "pipe", levelId: "L", start: a, end: b, size: { shape: "round", diameter: 2 * r }, links: {}, branches: [] } as unknown as RunSegment)!;

it("measures the same overlap as the clash check, on 600 pairs near a joint", () => {
  let at = 11;
  const next = () => (at = (at * 16807) % 2147483647) / 2147483647;
  let deep = 0;
  let apart = 0;
  for (let i = 0; i < 600; i++) {
    const [ra, rb] = [15 + next() * 50, 15 + next() * 50];
    const ray = (reach: number, length: number): [P, P] => {
      const [turn, tilt] = [next() * 2 * Math.PI, i % 3 === 0 ? (next() - 0.5) * Math.PI : 0];
      const u = { x: Math.cos(turn) * Math.cos(tilt), y: Math.sin(turn) * Math.cos(tilt), z: Math.sin(tilt) };
      return [{ x: u.x * reach, y: u.y * reach, z: u.z * reach }, { x: u.x * (reach + length), y: u.y * (reach + length), z: u.z * (reach + length) }];
    };
    const [a, b] = [ray(next() * 110, 100 + next() * 3_000), ray(next() * 110, 100 + next() * 3_000)];
    const mine = barrelOverlapMm(barrelOf(a[0], a[1], ra), barrelOf(b[0], b[1], rb));
    const theirs = penetration(solid(a[0], a[1], ra), solid(b[0], b[1], rb), "separation");
    // Apart, both only bound the gap. The check's solid has 64 sides that touch the circle from outside.
    if (theirs <= 0) {
      apart++;
      expect(mine).toBeLessThanOrEqual(0.05);
    } else {
      deep++;
      expect(Math.abs(mine - theirs)).toBeLessThan(0.5);
    }
  }
  expect([deep > 100, apart > 100]).toEqual([true, true]);
});
