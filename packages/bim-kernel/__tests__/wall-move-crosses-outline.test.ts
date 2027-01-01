/** @jest-environment node */
import { canonicalJson, measuredValue, type Vec2 } from "../src";
import { element, twoLevels, type Log } from "./a13a-fixtures";

/**
 * 6 m by 6 m with a notch 3 m deep in its right side. Moving the left wall (ring-8) to x = 3000 lays the outline along
 * the notch's own edge, which only touches; any farther and it crosses the notch.
 */
const C_SHAPE: Vec2[] = [{ x: 0, y: 0 }, { x: 6000, y: 0 }, { x: 6000, y: 2000 }, { x: 3000, y: 2000 }, { x: 3000, y: 4000 }, { x: 6000, y: 4000 }, { x: 6000, y: 6000 }, { x: 0, y: 6000 }];

const turned = (outline: readonly Vec2[], deg: number): Vec2[] => {
  const c = Math.cos((deg * Math.PI) / 180), s = Math.sin((deg * Math.PI) / 180);
  const mm = (v: number) => Math.round(v * 1000) / 1000;
  return outline.map((p) => ({ x: mm(p.x * c - p.y * s), y: mm(p.x * s + p.y * c) }));
};
function walled(points: readonly Vec2[], boundaries: "floor" | "ceiling" | "both" | "none"): Log {
  const m = twoLevels("wall-crossing");
  m.ok({ type: "create_elements", idPrefix: "ring", levelId: "L1", kind: "wall", points, closed: true, size: { thicknessMm: 200, heightMm: 3000 } });
  if (boundaries === "floor" || boundaries === "both") m.ok({ type: "create_element", elementId: "floor", kind: "slab", levelId: "L1", placement: { kind: "area", outline: points } });
  if (boundaries === "ceiling" || boundaries === "both") m.ok({ type: "create_ceiling", ceilings: [{ ceilingId: "lid", levelId: "L1", outline: points, heightMm: 2700 }] });
  return m;
}
const moves = (x: number, y = 0) => [
  { type: "move_elements", ids: ["ring-8"], delta: { x, y } },
  { type: "move_wall", wallId: "ring-8", delta: { x, y } },
];
function outline(m: Log, id: string): readonly Vec2[] {
  const el = element(m.head, id);
  if (el.kind !== "slab" && el.kind !== "ceiling") throw new Error(`${id} has no outline`);
  return (el as unknown as { readonly outline: readonly Vec2[] }).outline;
}

describe("moving a wall past a notch", () => {
  it.each([["floor", "Floor floor"], ["ceiling", "Ceiling lid"]] as const)("is refused when it would cross the %s's outline, which is named, and nothing moves", (kind, name) => {
    for (const move of moves(4000)) {
      const m = walled(C_SHAPE, kind);
      const before = canonicalJson(m.head);
      expect(m.refused(move)).toBe(`Moving Wall ring-8 that far would make the outline of ${name} cross itself. Move it a shorter distance, or redraw the ${kind} first`);
      expect(canonicalJson(m.head)).toBe(before);
    }
  });

  it("names a floor by its mark", () => {
    const m = walled(C_SHAPE, "floor");
    m.ok({ type: "set_element_values", elementIds: ["floor"], values: { mark: "F-1" } });
    expect(m.refused(moves(4000)[0]!)).toContain("the outline of Floor F-1 cross itself");
  });

  it("still goes ahead when it stops short, only touches, goes the other way or takes no boundary along", () => {
    for (const x of [2000, 3000, -1500]) {
      for (const move of moves(x)) {
        const m = walled(C_SHAPE, "both");
        const done = m.ok(move);
        for (const id of ["floor", "lid"]) expect(outline(m, id)[0]).toEqual({ x, y: 0 });
        expect(measuredValue(m.head.elements, "floor", "qto.area")).toBe(30 - (6 * x) / 1000);
        m.ok({ type: "undo", revision: done.revision });
        for (const id of ["floor", "lid"]) expect(outline(m, id)).toEqual(C_SHAPE);
      }
    }
    for (const move of moves(4000)) {
      walled(C_SHAPE, "none").ok(move);
      const alone = walled(C_SHAPE, "both");
      alone.ok({ ...move, disjoin: true });
      expect(outline(alone, "floor")).toEqual(C_SHAPE);
    }
  });

  it("reads touching as touching in a building turned off the axes", () => {
    for (let deg = 3; deg < 360; deg += 17) {
      const by = (x: number) => turned([{ x, y: 0 }], deg)[0]!;
      const flush = by(3000), past = by(4000);
      const plan = turned(C_SHAPE, deg);
      walled(plan, "both").ok(moves(flush.x, flush.y)[0]!);
      expect(walled(plan, "both").refused(moves(past.x, past.y)[0]!)).toMatch(/cross itself/);
    }
  });

  it("carries a floor that was saved crossed as it always did", () => {
    const m = walled(C_SHAPE, "floor");
    const crossed = [{ x: 0, y: 0 }, { x: 6000, y: 4000 }, { x: 6000, y: 0 }, { x: 0, y: 2000 }];
    const floor = element(m.head, "floor");
    if (floor.kind !== "slab" || floor.placement?.kind !== "area") throw new Error("Expected a placed slab");
    m.head = { ...m.head, elements: { ...m.head.elements, floor: { ...floor, outline: crossed, placement: { ...floor.placement, outline: crossed } } } };
    m.ok(moves(500)[0]!);
    expect(outline(m, "floor").map((p) => p.x)).toEqual([500, 6000, 6000, 500]);
  });
});
