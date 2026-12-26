/**
 * @jest-environment node
 *
 * A door in a storefront is a glazed leaf in the mullions' finish, single or double, in plan and in 3D, and a
 * storefront's own mullion settings frame its plan and its body alike. Before, the leaf was a solid slab in a finish of
 * its own, and every storefront had the same mullions.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { activeClassRegistry, classSolidsOf, framedLayoutOf, type ClassSolidPart, type PlanGraphic } from "@permitzip/bim-kernel";
import { mullionFraming } from "../../bim-pack-architecture/src/mullions";
import { DOOR_PLAN_GRAPHICS } from "../../bim-pack-architecture/src/graphics";
import { lineJoinPlanGraphics } from "../../bim-kernel/src/joins/plan";
import { element, twoLevels, type Log } from "../../bim-kernel/__tests__/a13a-fixtures";

installFirstPartyAddOns();

type Values = Record<string, string | number | boolean>;
const CURTAIN: Values = { "architecture.wall_function": "CURTAIN", "material.id": "architecture.curtain_wall_glass" };
const op = (operation: string, more: Values = {}): Values => ({ "architecture.door_operation": operation, ...more });

function model(wallValues: Values, door: Values | null, typeValues?: Values): Log {
  const m = twoLevels("storefront-doors");
  if (typeValues) m.ok({ type: "create_element_type", typeId: "t", name: "Storefront", forKinds: ["wall"], values: typeValues });
  m.ok({
    type: "create_element", elementId: "w", kind: "wall", levelId: "L1", ...(typeValues ? { typeId: "t" } : {}), size: { thicknessMm: 127, heightMm: 3300 },
    placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 7200, y: 0 } }, values: wallValues,
  });
  if (door) m.ok({ type: "create_hosted", elementId: "d", kind: "opening", openingType: "door", mark: "101", hostId: "w", s: 3300, side: 1, size: { widthMm: 1800, heightMm: 2134 }, values: door });
  return m;
}

const parts = (m: Log, id = "d"): readonly ClassSolidPart[] => classSolidsOf(element(m.head, id), { elements: m.head.elements, floorMm: 0 }, activeClassRegistry()) ?? [];
const panes = (m: Log) => parts(m).filter((p) => p.look === "glazing");
const plan = (m: Log, id: string, detail: "coarse" | "medium" | "fine" = "medium"): readonly PlanGraphic[] => {
  const ctx = { elements: m.head.elements, scale: 48, levelId: "L1", detail, drawing: "view", lookingUp: false, connectedTo: () => null } as const;
  return (id === "w" ? lineJoinPlanGraphics(element(m.head, id), ctx) : DOOR_PLAN_GRAPHICS.planGraphics(element(m.head, id), ctx)) ?? [];
};

describe("a door in a storefront", () => {
  it.each([
    ["SINGLE_SWING_LEFT", 1],
    ["DOUBLE_DOOR_SINGLE_SWING", 2],
    ["DOUBLE_SWING_RIGHT", 1],
    ["DOUBLE_DOOR_DOUBLE_SWING", 2],
  ])("%s has %i glazed leaf panes, framed in the mullions' finish", (operation, count) => {
    const m = model(CURTAIN, op(operation));
    expect(panes(m)).toHaveLength(count);
    // Three frame members, then two stiles and two rails for each leaf.
    const solid = parts(m).filter((p) => p.look !== "glazing");
    expect(solid).toHaveLength(3 + 4 * count);
    const mullions = parts(m, "w").find((p) => p.look !== "glazing")?.materialId;
    expect(mullions).toBe("architecture.bronze_mullion");
    expect(new Set(solid.map((p) => p.materialId))).toEqual(new Set([mullions]));
  });

  it.each(["SINGLE_SWING_LEFT", "DOUBLE_DOOR_SINGLE_SWING", "SWING_FIXED_RIGHT", "SLIDING_TO_LEFT"])("%s draws its bottom rail at the door's height, else its type's, else 120 mm", (operation) => {
    const RAIL = "architecture.door_bottom_rail_mm";
    const m = model(CURTAIN, op(operation));
    // The leaves' glass starts on top of the rail. A fixed side's glass, on its own 80 mm base, isn't a leaf's.
    const glassFrom = () => new Set(panes(m).map((p) => (p.shape.form === "prism" ? p.shape.z0 : NaN)).filter((z) => z !== 80));
    const usual = JSON.stringify(parts(m));
    expect(glassFrom()).toEqual(new Set([120]));
    m.ok({ type: "create_element_type", typeId: "dt", name: "Tall rail", forKinds: ["opening"], values: { [RAIL]: 200 } });
    m.ok({ type: "set_element_type", elementIds: ["d"], typeId: "dt" });
    expect(glassFrom()).toEqual(new Set([200]));
    m.ok({ type: "set_element_values", elementIds: ["d"], values: { [RAIL]: 255 } });
    expect(glassFrom()).toEqual(new Set([255]));
    // The head, stiles and glass top stay where they were, and a height the door can't hold leaves the usual rail.
    for (const bad of [2010, 5, -20]) {
      m.ok({ type: "set_element_values", elementIds: ["d"], values: { [RAIL]: bad } });
      expect(JSON.stringify(parts(m))).toBe(usual);
    }
  });

  it("measures glazing dividers in the glass a taller bottom rail leaves", () => {
    const m = model(CURTAIN, op("SINGLE_SWING_LEFT", { "architecture.glazed_leaf": true, "architecture.glazing_dividers": '{"horizontal":[0.5]}', "architecture.door_bottom_rail_mm": 255 }));
    const heights = panes(m).map((p) => (p.shape.form === "prism" ? Math.round((p.shape.z1 - p.shape.z0) * 10) / 10 : NaN));
    // 2134 less the 50 mm head, 60 mm top rail and 255 mm bottom rail is 1769 mm, halved either side of a 30 mm bar.
    expect(heights).toEqual([869.5, 869.5]);
  });

  it("follows the storefront's own mullion finish, and keeps a finish the door names", () => {
    const wall = { ...CURTAIN, "architecture.mullion_material": "architecture.charcoal_metal" };
    expect(parts(model(wall, op("SINGLE_SWING_LEFT")))[0]?.materialId).toBe("architecture.charcoal_metal");
    expect(parts(model(wall, op("SINGLE_SWING_LEFT", { "material.id": "architecture.cedar_siding" })))[0]?.materialId).toBeUndefined();
  });

  it("stays solid when it says so, when it does not swing, and in any other wall", () => {
    expect(panes(model(CURTAIN, op("DOUBLE_DOOR_SINGLE_SWING", { "architecture.glazed_leaf": false })))).toHaveLength(0);
    expect(panes(model(CURTAIN, op("DOUBLE_DOOR_FOLDING")))).toHaveLength(0);
    const plain = model({}, op("DOUBLE_DOOR_SINGLE_SWING"));
    expect(parts(plain)).toHaveLength(5);
    expect(parts(plain).every((p) => p.look === undefined && p.materialId === undefined)).toBe(true);
  });

  it("shows its stiles and pane in plan, and one leaf outline at coarse detail or when solid", () => {
    const outlines = (m: Log, detail?: "coarse") => plan(m, "d", detail).filter((g) => g.form === "polyline").length;
    const glazed = model(CURTAIN, op("DOUBLE_DOOR_SINGLE_SWING"));
    const solid = model({}, op("DOUBLE_DOOR_SINGLE_SWING"));
    // One outline a leaf becomes a stile at each edge and the pane between.
    expect(outlines(glazed) - outlines(solid)).toBe(4);
    expect(outlines(glazed, "coarse")).toBe(outlines(solid));
  });
});

const centres = (m: Log): number[] => {
  const w = element(m.head, "w");
  return (framedLayoutOf(m.head.elements, w, 3300, null, mullionFraming(w, m.head.elements))?.uprights ?? []).map((u) => Math.round((u.a + u.b) / 2));
};
/** The uprights' middles as its plan draws them: the closed boxes with a thin outline. */
const planned = (m: Log): number[] => plan(m, "w").flatMap((g) => (g.form === "polyline" && g.pen === "thin" && g.closed ? [Math.round(g.points.reduce((s, p) => s + p.x, 0) / g.points.length)] : []));
const railTops = (m: Log): number[] => {
  const w = element(m.head, "w");
  const frame = framedLayoutOf(m.head.elements, w, 3300, null, mullionFraming(w, m.head.elements))?.frame ?? [];
  return [...new Set(frame.filter((p) => p.lo > 100 && p.hi < 3200).map((p) => p.hi))].sort((a, b) => a - b);
};

describe("a storefront's mullion settings", () => {
  it("frame it as before when there are none, or none that can be read", () => {
    const usual = parts(model(CURTAIN, null), "w");
    const bad = { "architecture.mullion_positions": "900, wide", "architecture.transom_heights": "2100, 2100", "architecture.mullion_spacing": 5, "architecture.mullion_width": -40 };
    expect(parts(model({ ...CURTAIN, ...bad }, null), "w")).toEqual(usual);
    expect(centres(model(CURTAIN, null))).toEqual([14, 1200, 2400, 3600, 4800, 6000, 7186]);
  });

  it("keep every bay within the spacing", () => {
    const at = centres(model({ ...CURTAIN, "architecture.mullion_spacing": 1000 }, null));
    expect(at).toHaveLength(9);
    expect(Math.max(...at.slice(1).map((v, i) => v - (at[i] ?? 0)))).toBeLessThanOrEqual(1000);
  });

  it("put mullions at exact positions, in plan too, but none in a doorway or on a jamb", () => {
    const m = model({ ...CURTAIN, "architecture.mullion_positions": "1000, 2380, 3300, 5700" }, op("DOUBLE_DOOR_SINGLE_SWING"));
    // The door runs 2400 to 4200, its jamb mullions stand beside it.
    expect(centres(m)).toEqual([14, 1000, 2373, 4228, 5700, 7186]);
    expect(planned(m)).toEqual(centres(m));
  });

  it("give every bar one face width", () => {
    const m = model({ ...CURTAIN, "architecture.mullion_width": 50 }, null);
    const w = element(m.head, "w");
    const layout = framedLayoutOf(m.head.elements, w, 3300, null, mullionFraming(w, m.head.elements));
    expect(new Set(layout?.uprights.map((u) => Math.round(u.b - u.a)))).toEqual(new Set([50]));
    const bars = layout?.frame.filter((p) => p.hi - p.lo < 1000).map((p) => Math.round(p.hi - p.lo));
    expect(new Set(bars)).toEqual(new Set([50]));
  });

  it("put transoms at exact heights, or leave them out", () => {
    expect(railTops(model(CURTAIN, null))).toEqual([2430]);
    expect(railTops(model({ ...CURTAIN, "architecture.transom_heights": "1000, 2200" }, null))).toEqual([1030, 2230]);
    expect(railTops(model({ ...CURTAIN, "architecture.transom_heights": "none" }, null))).toEqual([]);
  });

  it("come from the type, and a wall's own spacing beats its type's positions", () => {
    const type = { ...CURTAIN, "architecture.mullion_positions": "2000, 5000" };
    expect(centres(model({}, null, type))).toEqual([14, 2000, 5000, 7186]);
    expect(centres(model({ "architecture.mullion_spacing": 3600 }, null, type))).toEqual([14, 3600, 7186]);
  });

  it.each([["wall", "w"], ["type", "t"]])("refuse a spacing beside exact positions on the same %s, and take it once they are cleared", (_, id) => {
    const exact = { ...CURTAIN, "architecture.mullion_positions": "2000, 5000" };
    const m = id === "w" ? model(exact, null) : model({}, null, exact);
    const set = (values: Record<string, string | number | null>) => ({ type: "set_element_values", elementIds: [id], values }) as const;
    expect(m.refused(set({ "architecture.mullion_spacing": 3600 }))).toMatch(/has "Mullion positions", which is used in place of "Mullion spacing"\. Clear "Mullion positions"/);
    expect(m.refused(set({ "architecture.mullion_spacing": 3600, "architecture.mullion_positions": "900" }))).toMatch(/Mullion positions/);
    // Other settings, and new positions, still go in.
    m.ok(set({ "architecture.mullion_width": 50, "architecture.mullion_positions": "3000" }));
    m.ok(set({ "architecture.mullion_width": null, "architecture.mullion_positions": null, "architecture.mullion_spacing": 3600 }));
    expect(centres(m)).toEqual([14, 3600, 7186]);
  });
});
