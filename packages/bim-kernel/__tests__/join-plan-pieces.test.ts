/**
 * @jest-environment node
 *
 * `joinPlanPieces` is the inverse of `areaConvexPieces`: a cut roof's body is drawn in convex pieces, and IFC writes
 * and reads it as whole plates with their holes.
 */
import { areaConvexPieces, joinPlanPieces, roundBore, signedPolygonArea, wholePlates, type Vec2 } from "../src";
import { joinConvexPieces } from "../src/placement/join-pieces";

const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
const area = (ring: readonly Vec2[]) => Math.abs(signedPolygonArea(ring));
const turned = (ring: readonly Vec2[], deg: number): Vec2[] => {
  const c = Math.cos((deg * Math.PI) / 180), s = Math.sin((deg * Math.PI) / 180);
  return ring.map(({ x, y }) => ({ x: x * c - y * s + 442_000, y: x * s + y * c + 331_500 }));
};

describe("plan pieces joined back into areas", () => {
  const L = [{ x: 0, y: 0 }, { x: 9000, y: 0 }, { x: 9000, y: 3000 }, { x: 4000, y: 3000 }, { x: 4000, y: 8000 }, { x: 0, y: 8000 }];
  it.each([
    ["one opening", rect(0, 0, 10_000, 8000), [rect(4000, 1000, 5000, 2000)]],
    ["a round bore and two openings on one line", rect(0, 0, 10_000, 8000), [roundBore({ x: 2000, y: 2000 }, 300), rect(4000, 1000, 5000, 2000), rect(7000, 1000, 8000, 2000)]],
    ["a concave outline", L, [rect(1000, 5000, 2000, 6000)]],
    ["no opening", L, []],
  ] as const)("gives back %s, at any angle", (_, outline, holes) => {
    for (const deg of [0, 17]) {
      const outer = turned(outline, deg), inner = holes.map((h) => turned(h, deg));
      const joined = joinPlanPieces(areaConvexPieces(outer, inner));
      expect(joined).toHaveLength(1);
      expect(joined?.[0]?.outline).toHaveLength(outline.length);
      expect(area(joined?.[0]?.outline ?? [])).toBeCloseTo(area(outer), 0);
      expect(joined?.[0]?.holes.map((h) => h.length).sort()).toEqual(holes.map((h) => h.length).sort());
      expect(joined?.[0]?.holes.reduce((sum, h) => sum + area(h), 0)).toBeCloseTo(inner.reduce((sum, h) => sum + area(h), 0), 0);
    }
  });

  it("closes a hole that two areas each only have a notch of", () => {
    const notched = (y0: number, y1: number, ridge: number) => areaConvexPieces(rect(0, y0, 10_000, y1), [rect(4000, ridge - 500, 5000, ridge + 500)]);
    const [low] = joinPlanPieces(notched(0, 4000, 4000)) ?? [];
    const [high] = joinPlanPieces(notched(4000, 8000, 4000)) ?? [];
    expect([low?.holes, high?.holes]).toEqual([[], []]);
    const joined = joinPlanPieces([low?.outline ?? [], high?.outline ?? []]);
    expect(joined?.map((r) => [area(r.outline), r.holes.map(area)])).toEqual([[80e6, [1e6]]]);
  });

  it("keeps separate areas apart, and gives up where a boundary meets itself", () => {
    expect(joinPlanPieces([rect(0, 0, 1, 1), rect(5, 0, 6, 1)])).toHaveLength(2);
    expect(joinPlanPieces([rect(0, 0, 100, 100), rect(100, 100, 200, 200)])).toBeNull();
    expect(joinPlanPieces([[{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 2, y: 0 }]])).toBeNull();
  });

  it("joins only blocks in one plate: another height, slope or a thickening block stays apart", () => {
    const slope = (rise: number) => ({ at: { x: 0, y: 0 }, rise: { x: 0, y: rise } });
    const block = (x: number, z0: number, tilt0 = slope(0.25), tilt1 = tilt0) => ({ outline: rect(x, 0, x + 100, 100), z0, z1: z0 + 200, tilt0, tilt1 });
    const joined = (...blocks: ReturnType<typeof block>[]) => wholePlates(blocks).length;
    expect(joined(block(0, 0), block(100, 0))).toBe(1);
    expect(joined(block(0, 0), block(100, 5))).toBe(2);
    expect(joined(block(0, 0), block(100, 0, slope(0.3)))).toBe(2);
    expect(joined(block(0, 0, slope(0), slope(0.1)), block(100, 0, slope(0), slope(0.1)))).toBe(2);
  });

  it("joins neighbours only where they make one convex area", () => {
    const row = [rect(0, 0, 10, 5), rect(20, 0, 30, 5), rect(10, 0, 20, 5)];
    expect(joinConvexPieces(row).map((ring) => [ring.length, area(ring)])).toEqual([[4, 150]]);
    // An L, two areas apart and two that meet at a corner stay as they are.
    for (const pair of [[rect(0, 0, 10, 5), rect(0, 5, 5, 10)], [rect(0, 0, 10, 5), rect(11, 0, 20, 5)], [rect(0, 0, 10, 5), rect(10, 5, 20, 10)]]) expect(joinConvexPieces(pair)).toEqual(pair);
  });
});
