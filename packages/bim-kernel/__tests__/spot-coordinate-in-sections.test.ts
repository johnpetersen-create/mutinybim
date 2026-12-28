/**
 * @jest-environment node
 *
 * A spot coordinate prints a point's northing and easting. A section's points
 * are (along the cut, height), and those two numbers used to print as the
 * coordinates. Away from a plan it now prints where the element it is tied to
 * stands, or says it has none. A spot elevation says the same of a room its
 * section no longer cuts.
 */
import { asElementId, dimensionLabels, dimensionPoints, dimensionValues, type DrawingItem, type ModelState, type ViewElement } from "../src";
import { commit, FT, officeModel, rect } from "./c7c-fixtures";

const cut = { start: { x: 0, y: 5 * FT }, end: { x: 40 * FT, y: 5 * FT }, depthMm: 20 * FT, direction: 1 };
/** An office with a 10 x 6 ft ceiling centred at 15 ft, 5 ft, and one view of each kind. */
const model = (["floor_plan", "ceiling_plan", "section", "elevation", "detail"] as const).reduce<ModelState>(
  (m, viewType) => commit(m, {
    type: "create_view", viewId: viewType, name: viewType, viewType, crop: { min: { x: 0, y: -1000 }, max: { x: 40 * FT, y: 15 * FT } },
    props: { scale: 48, ...(viewType === "section" || viewType === "elevation" ? { section: cut } : viewType === "detail" ? {} : { level: "Level 1" }) },
  }),
  commit(officeModel(), { type: "create_ceiling", ceilings: [{ ceilingId: "c1", levelId: "lvl-1", outline: rect(10 * FT, 2 * FT, 20 * FT, 8 * FT), heightMm: 9 * FT }] }),
);
/** The same office with a room as well as its space. */
const withRoom = (m: ModelState): ModelState => {
  const room = { ...m.elements[asElementId("c1")], id: "r102", kind: "room", name: "Store", number: "102", levelId: "lvl-1", outline: rect(22 * FT, 0, 30 * FT, 10 * FT) };
  return { ...m, elements: { ...m.elements, r102: room } } as unknown as ModelState;
};
const spot = (elementId?: string): DrawingItem =>
  ({ id: "s", dim: { kind: "spot_coordinate", offsetMm: 0, ...(elementId ? { refs: [{ elementId, anchor: "center" }] } : {}) }, points: [{ x: 2000, y: 3000 }, { x: 2500, y: 3600 }] }) as unknown as DrawingItem;
function read(viewId: string, item: DrawingItem) {
  const view = model.elements[asElementId(viewId)];
  if (view?.kind !== "view") throw new Error(`Missing ${viewId}`);
  return { values: dimensionValues(model, view as ViewElement, item), prints: dimensionLabels(model, view as ViewElement, item) };
}

describe("a spot coordinate", () => {
  const onPlan = read("floor_plan", spot("c1"));

  it.each(["ceiling_plan", "section", "elevation", "detail"])("tied to an element, prints the same in a %s as on the floor plan", (viewId) => {
    expect(onPlan.values.map(Math.round)).toEqual([15 * FT, 5 * FT]);
    expect(read(viewId, spot("c1")).prints).toEqual(onPlan.prints);
  });

  it.each(["section", "elevation", "detail"])("tied to nothing in a %s, says it has none", (viewId) => {
    expect(read(viewId, spot())).toEqual({ values: [], prints: ["N ?", "E ?"] });
    expect(read(viewId, spot("deleted-element"))).toEqual({ values: [], prints: ["N ?", "E ?"] });
  });

  it.each(["s101", "r102"])("tied to %s, says it has none while the section is moved off it", (id) => {
    const base = withRoom(model);
    const floor = base.elements[asElementId("floor_plan")] as ViewElement;
    const spotAt = (y: number) => {
      const m = commit(base, { type: "set_view_properties", viewId: "section", props: { section: { ...cut, start: { x: 0, y }, end: { x: 40 * FT, y } } } });
      const view = m.elements[asElementId("section")] as ViewElement;
      return { prints: dimensionLabels(m, view, spot(id)), orphaned: dimensionPoints(m, view, spot(id)).orphaned };
    };
    // Through it, past it (the arrow keeps its last place), and through it again.
    const through = { prints: dimensionLabels(base, floor, spot(id)), orphaned: [] };
    expect(spotAt(5 * FT)).toEqual(through);
    expect(spotAt(60 * FT)).toEqual({ prints: ["N ?", "E ?"], orphaned: [0] });
    expect(spotAt(5 * FT)).toEqual(through);
  });

  it.each([["s101", "EL. +4'-6\""], ["r102", "EL. +6'-6\""]])("tied to %s, a spot elevation says it has no height while the section is moved off it", (id, height) => {
    const base = withRoom(model);
    const item = { ...spot(id), dim: { ...spot(id).dim, kind: "spot_elevation" } } as DrawingItem;
    const spotAt = (viewId: "section" | "elevation", y: number, depthMm = cut.depthMm) => {
      const m = commit(base, { type: "set_view_properties", viewId, props: { section: { ...cut, depthMm, start: { x: 0, y }, end: { x: 40 * FT, y } } } });
      return dimensionLabels(m, m.elements[asElementId(viewId)] as ViewElement, item);
    };
    // A plan reads the room's floor. A cut reads the middle of its height.
    expect(dimensionLabels(base, base.elements[asElementId("floor_plan")] as ViewElement, item)).toEqual(["EL. +0'-0\""]);
    expect(spotAt("section", 5 * FT)).toEqual([height]);
    expect(spotAt("section", 60 * FT)).toEqual(["EL. ?"]);
    expect(spotAt("section", 5 * FT)).toEqual([height]);
    // An elevation sees a room it stands in front of, until the room is out of its depth.
    expect(spotAt("elevation", -5 * FT)).toEqual([height]);
    expect(spotAt("elevation", -5 * FT, 2 * FT)).toEqual(["EL. ?"]);
  });

  it("tied to what stands beyond the cut, keeps its numbers", () => {
    // The ceiling is 13 ft behind this cut and still in the view's depth.
    const m = commit(model, { type: "set_view_properties", viewId: "section", props: { section: { ...cut, start: { x: 0, y: -8 * FT }, end: { x: 40 * FT, y: -8 * FT } } } });
    expect(dimensionLabels(m, m.elements[asElementId("section")] as ViewElement, spot("c1"))).toEqual(onPlan.prints);
  });

  it.each(["floor_plan", "ceiling_plan"])("tied to nothing on a %s, reads its own point", (viewId) => {
    expect(read(viewId, spot()).values).toEqual([2000, 3000]);
  });
});
