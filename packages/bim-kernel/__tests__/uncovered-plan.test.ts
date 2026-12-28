// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * The parts of a roof outline that no room lies under.
 */
import type { Vec2 } from "../src";
import { planPiecesOutside } from "../src/spaces/uncovered-plan";

const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
const turned = (ring: readonly Vec2[], degrees: number): Vec2[] => {
  const a = (degrees * Math.PI) / 180;
  return ring.map((p) => ({ x: p.x * Math.cos(a) - p.y * Math.sin(a), y: p.x * Math.sin(a) + p.y * Math.cos(a) }));
};
const area = (ring: readonly Vec2[]): number => ring.reduce((sum, a, i) => {
  const b = ring[(i + 1) % ring.length] ?? a;
  return sum + (a.x * b.y - b.x * a.y) / 2;
}, 0);
const areas = (pieces: readonly (readonly Vec2[])[]): number[] => pieces.map((p) => Math.round(area(p)));

describe("planPiecesOutside", () => {
  const roof = rect(-600, -600, 6600, 4600);
  const rooms = [rect(0, 0, 3000, 4000), rect(3000, 0, 6000, 4000)];

  it("gives one piece for each side of a square building, however many rooms it has", () => {
    expect(areas(planPiecesOutside(roof, rooms))).toEqual([4_320_000, 2_400_000, 2_400_000, 4_320_000]);
  });

  it("gives the same pieces for a turned building", () => {
    expect(areas(planPiecesOutside(turned(roof, 28), rooms.map((r) => turned(r, 28))))).toEqual([4_320_000, 2_400_000, 2_400_000, 4_320_000]);
  });

  it("counts overlapping covers once and ignores what lies past the outline", () => {
    expect(planPiecesOutside(rect(0, 0, 10, 10), [rect(-5, -5, 8, 20), rect(4, -5, 20, 20)])).toEqual([]);
    expect(areas(planPiecesOutside(rect(0, 0, 10, 10), [rect(0, 0, 6, 10), rect(2, 0, 8, 10), rect(100, 0, 110, 10)]))).toEqual([20]);
  });

  it("cuts slanted covers that cross each other exactly", () => {
    const outline = rect(0, 0, 10_000, 10_000);
    const slantA = [{ x: 0, y: 0 }, { x: 2000, y: 0 }, { x: 10_000, y: 8000 }, { x: 10_000, y: 10_000 }];
    const slantB = [{ x: 0, y: 8000 }, { x: 8000, y: 0 }, { x: 10_000, y: 0 }, { x: 0, y: 10_000 }];
    const left = planPiecesOutside(outline, [slantA, slantB]).reduce((sum, p) => sum + area(p), 0);
    // Each band is 18 m²; they share a 2 m² diamond.
    expect(left).toBeCloseTo(100e6 - 18e6 - 18e6 + 2e6, 0);
  });
});
