/**
 * @jest-environment node
 *
 * A wall run to the underside of a pitched roof is drawn in 3D with a sloped
 * top that meets the roof's underside, and the roof itself is drawn pitched.
 * Fails on the previous code: a wall was always a flat box `height` tall and
 * a roof's slope was stored but drawn flat.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { MM } from "../src/coords";
import { elementSolids, type Solid } from "../src/native-geometry";

installFirstPartyAddOns();

const FOOTPRINT = [
  { x: 0, y: 0 },
  { x: 10_000, y: 0 },
  { x: 10_000, y: 8000 },
  { x: 0, y: 8000 },
];

/** World mm heights of a mesh solid's vertices. */
function heights(s: Solid): number[] {
  const p = s.mesh?.positions;
  if (!p) return [s.center[1] / MM - s.size[1] / MM / 2, s.center[1] / MM + s.size[1] / MM / 2];
  const out: number[] = [];
  for (let i = 1; i < p.length; i += 3) out.push(Math.round(((p[i] ?? 0) + s.center[1]) / MM));
  return out;
}

describe("walls bound to a pitched roof in 3D", () => {
  it("the wall's top slopes with the roof's underside; the roof is drawn pitched", () => {
    const m = twoLevels("viewer-surface-bind");
    m.ok({ type: "create_element", elementId: "r", kind: "architecture.roof", levelId: "L2", placement: { kind: "area", outline: FOOTPRINT }, values: { "architecture.slope_rise": 0.25, "architecture.slope_direction_deg": 90 } });
    m.ok({ type: "create_element", elementId: "g", kind: "wall", levelId: "L1", placement: { kind: "line", start: { x: 1000, y: 1000 }, end: { x: 1000, y: 7000 } }, topSurface: { to: "roof" } });
    const wall = m.head.elements.g;
    const roof = m.head.elements.r;
    if (!wall || !roof) throw new Error("not drawn");
    const [body] = elementSolids(wall, undefined, m.head);
    if (!body) throw new Error("the wall has no body");
    const zs = heights(body);
    // The base stays on Level 1; the top runs from 4250 at its south end to 5750 at its north end (a 3 in 12 roof).
    expect(Math.min(...zs)).toBe(0);
    expect(Math.max(...zs)).toBe(5750);
    expect(zs).toContain(4250);
    const roofZs = elementSolids(roof, undefined, m.head).flatMap(heights);
    // Its underside runs from 4000 on the low edge to 6000 eight metres up the slope.
    expect(Math.min(...roofZs)).toBe(4000);
    expect(Math.max(...roofZs)).toBe(6000 + 250);
  });

  it("keeps 3D mesh vertices at or below a bound roof or level head when the base slopes, while an unbound wall slopes parallel", () => {
    const m = twoLevels("viewer-sloped-base-bound-head");
    m.ok({ type: "create_element", elementId: "r", kind: "architecture.roof", levelId: "L2", placement: { kind: "area", outline: FOOTPRINT } });
    m.ok({ type: "create_element", elementId: "w-roof", kind: "wall", levelId: "L1", placement: { kind: "line", start: { x: 1000, y: 1000 }, end: { x: 7000, y: 1000 } }, topSurface: { to: "roof", elementId: "r" } });
    m.ok({ type: "create_element", elementId: "w-level", kind: "wall", levelId: "L1", placement: { kind: "line", start: { x: 1000, y: 3000 }, end: { x: 7000, y: 3000 } }, topLevelId: "L2" });
    m.ok({ type: "create_element", elementId: "w-free", kind: "wall", levelId: "L1", placement: { kind: "line", start: { x: 1000, y: 5000 }, end: { x: 7000, y: 5000 } }, size: { heightMm: 3800 } });
    for (const id of ["w-roof", "w-level", "w-free"]) {
      const el = m.head.elements[id];
      if (el?.kind !== "wall" || el.placement?.kind !== "line") throw new Error(`missing line wall ${id}`);
      m.ok({ type: "set_element_placement", elementId: id, placement: { ...el.placement, startOffsetMm: 200, endOffsetMm: 800 } });
    }
    for (const id of ["w-roof", "w-level"]) {
      const zs = elementSolids(m.head.elements[id]!, undefined, m.head).flatMap(heights);
      expect(Math.min(...zs)).toBe(200);
      expect(Math.max(...zs)).toBe(4000);
      expect(zs).toContain(800);
    }
    const freeZs = elementSolids(m.head.elements["w-free"]!, undefined, m.head).flatMap(heights);
    expect(Math.min(...freeZs)).toBe(200);
    expect(Math.max(...freeZs)).toBe(4600);
  });
});
