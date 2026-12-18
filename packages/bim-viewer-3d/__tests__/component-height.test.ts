/**
 * @jest-environment node
 *
 * The 3D view draws furniture and casework at their own height, from their base, and a piece with none as it always
 * was: 760 mm (furniture) or 900 mm (casework) from its floor. Fails on main: every piece is 760 or 900 mm, on the floor.
 */
import type { Component, ModelState } from "@permitzip/bim-kernel";
import { DEFAULT_ELEVATIONS, elementSolids } from "../src/native-geometry";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";

const MM = 0.001;

function model(): ModelState {
  const m = twoLevels("viewer-component-height");
  const put = (id: string, category: string, levelId: string, size: { widthMm: number; depthMm: number; heightMm?: number }, baseOffsetMm?: number) =>
    m.ok({ type: "create_element", elementId: id, levelId, kind: "component", category, label: id, placement: { kind: "point", position: { x: 1000, y: 2000 } }, size, ...(baseOffsetMm !== undefined ? { baseOffsetMm } : {}) });
  put("table", "furniture", "L1", { widthMm: 1800, depthMm: 900, heightMm: 740 });
  put("upper", "casework", "L2", { widthMm: 1200, depthMm: 350, heightMm: 700 }, 1400);
  put("desk", "furniture", "L1", { widthMm: 1500, depthMm: 750 }, 300);
  put("base", "casework", "L1", { widthMm: 600, depthMm: 600 });
  return m.head;
}

/** The box's bottom and top above project zero, mm. */
function span(m: ModelState, el: Component): readonly [number, number] {
  const [solid] = elementSolids(el, DEFAULT_ELEVATIONS, m);
  if (!solid) throw new Error(`${el.id} drew nothing`);
  const mid = solid.center[1] / MM;
  const half = solid.size[1] / MM / 2;
  return [Math.round(mid - half), Math.round(mid + half)];
}

const of = (m: ModelState, id: string) => m.elements[id] as Component;

describe("furniture and casework heights in 3D", () => {
  const m = model();

  it("draws a piece at its own height, from its base on its own level", () => {
    expect(span(m, of(m, "table"))).toEqual([0, 740]);
    expect(span(m, of(m, "upper"))).toEqual([4000 + 1400, 4000 + 1400 + 700]);
  });

  it("draws a piece with no height as before: the category's height, from the floor", () => {
    expect(span(m, of(m, "desk"))).toEqual([0, 760]);
    expect(span(m, of(m, "base"))).toEqual([0, 900]);
  });

  it.each([0, -5, Number.NaN, 1e9, "tall"])("draws a stored height of %p as none", (height) => {
    const odd = { ...of(m, "upper"), height } as unknown as Component;
    expect(span(m, odd)).toEqual([4000, 4000 + 900]);
  });

  it("keeps the plan box and turn", () => {
    const [solid] = elementSolids(of(m, "table"), DEFAULT_ELEVATIONS, m);
    expect(solid?.size[0]).toBeCloseTo(1.8, 6);
    expect(solid?.size[2]).toBeCloseTo(0.9, 6);
  });
});
