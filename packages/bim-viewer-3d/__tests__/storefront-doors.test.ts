/**
 * @jest-environment node
 *
 * A door in a storefront is a glazed leaf in the mullions' finish, single or double, in plan and in 3D, and a
 * storefront's own mullion settings frame its plan and its body alike. Before, the leaf was a solid slab in a finish of
 * its own, and every storefront had the same mullions.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { activeClassRegistry, classSolidsOf, framedLayoutOf, wallCutsOf, type BimElement, type ClassSolidPart, type PlanGraphic } from "@permitzip/bim-kernel";
import { mullionFraming } from "../../bim-pack-architecture/src/mullions";
import { DOOR_PLAN_GRAPHICS } from "../../bim-pack-architecture/src/graphics";
import { elementSolid } from "../../bim-kernel/src/drawing/solids";
import { doorLeafSizeProblem, doorLeafSizes } from "../../bim-pack-architecture/src/leaf-sizes";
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

  it.each([["SINGLE_SWING_LEFT", 845], ["DOUBLE_DOOR_SINGLE_SWING", 420], ["SWING_FIXED_RIGHT", 495], ["SLIDING_TO_LEFT", 430]] as const)("%s draws its stiles and top rail at the door's width, else its type's, else 60 mm", (operation, tooWide) => {
    const STILE = "architecture.door_stile_mm";
    const m = model(CURTAIN, op(operation));
    const span = (p: ClassSolidPart) => (p.shape.form === "prism" ? { a: Math.min(...p.shape.outline.map((q) => q.x)), b: Math.max(...p.shape.outline.map((q) => q.x)), z0: p.shape.z0, z1: p.shape.z1 } : null)!;
    // A fixed side's glass, on its own 80 mm base, isn't a leaf's. Each leaf's glass, and the uprights and the rail that touch it.
    const leaves = () => panes(m).map(span).filter((g) => g.z0 !== 80).map((g) => {
      const solid = parts(m).filter((p) => p.look !== "glazing").map(span);
      const near = (x: number, y: number) => Math.abs(x - y) < 0.01;
      const left = solid.find((s) => near(s.b, g.a) && s.z0 < g.z0)!, right = solid.find((s) => near(s.a, g.b) && s.z0 < g.z0)!, over = solid.find((s) => near(s.z0, g.z1) && near(s.a, g.a))!;
      return [left.b - left.a, right.b - right.a, over.z1 - over.z0].map((n) => Math.round(n * 10) / 10);
    });
    const each = (mm: number) => leaves().map(() => [mm, mm, mm]);
    const usual = JSON.stringify(parts(m));
    expect(leaves().length).toBeGreaterThan(0);
    expect(leaves()).toEqual(each(60));
    m.ok({ type: "create_element_type", typeId: "dt", name: "Medium stile", forKinds: ["opening"], values: { [STILE]: 90 } });
    m.ok({ type: "set_element_type", elementIds: ["d"], typeId: "dt" });
    expect(leaves()).toEqual(each(90));
    m.ok({ type: "set_element_values", elementIds: ["d"], values: { [STILE]: 125 } });
    expect(leaves()).toEqual(each(125));
    // A width the leaf can't hold leaves the usual stiles.
    for (const bad of [tooWide, 5, -20]) {
      m.ok({ type: "set_element_values", elementIds: ["d"], values: { [STILE]: bad } });
      expect(JSON.stringify(parts(m))).toBe(usual);
    }
  });

  it("reads a rail and stiles as a pair, so a low rail makes room for wide stiles", () => {
    const STILE = "architecture.door_stile_mm", RAIL = "architecture.door_bottom_rail_mm";
    const m = twoLevels("low-leaf");
    m.ok({ type: "create_element", elementId: "w", kind: "wall", levelId: "L1", size: { thicknessMm: 127, heightMm: 3300 }, placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } }, values: CURTAIN });
    m.ok({ type: "create_hosted", elementId: "d", kind: "opening", openingType: "door", hostId: "w", s: 3000, side: 1, size: { widthMm: 900, heightMm: 300 }, values: op("SINGLE_SWING_LEFT") });
    const sizes = (stile: number, rail: number) => {
      m.ok({ type: "set_element_values", elementIds: ["d"], values: { [STILE]: stile, [RAIL]: rail } });
      return doorLeafSizes(element(m.head, "d"), m.head.elements);
    };
    // 300 less the 50 mm frame, the 125 mm top rail and the 60 mm bottom rail: 65 mm of glass. A 120 mm rail would leave 5.
    expect(sizes(125, 60)).toEqual({ stileMm: 125, bottomRailMm: 60 });
    expect(panes(m).map((p) => p.shape.form === "prism" && p.shape.z1 - p.shape.z0)).toEqual([65]);
    // A pair that doesn't fit keeps whichever fits beside the other's usual size, the stiles first.
    expect(sizes(100, 150)).toEqual({ stileMm: 100, bottomRailMm: 120 });
    expect(sizes(125, 150)).toEqual({ stileMm: 60, bottomRailMm: 150 });
    expect(sizes(125, 200)).toEqual({ stileMm: 60, bottomRailMm: 120 });
  });

  it("checks the dividers against the stiles a new rail brings back", () => {
    const m = twoLevels("low-leaf-dividers");
    m.ok({ type: "create_element", elementId: "w", kind: "wall", levelId: "L1", size: { thicknessMm: 127, heightMm: 3300 }, placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } }, values: CURTAIN });
    // Stiles of 330 leave no glass over the usual rail, so they aren't drawn, and the divider fits between 60 mm ones.
    m.ok({ type: "create_hosted", elementId: "d", kind: "opening", openingType: "door", hostId: "w", s: 3000, side: 1, size: { widthMm: 900, heightMm: 500 },
      values: op("SINGLE_SWING_LEFT", { "architecture.glazed_leaf": true, "architecture.door_stile_mm": 330, "architecture.glazing_dividers": JSON.stringify({ vertical: [0.2] }) }) });
    const problem = (rail: number) => doorLeafSizeProblem(element(m.head, "d"), m.head.elements, "bottomRailMm", rail);
    expect(problem(200)).toBeNull();
    // A 40 mm rail makes room for the 330 mm stiles, 140 mm apart, and then the divider doesn't fit.
    expect(problem(40)).toMatch(/dividers don't fit/);
  });

  it("draws the leaf's stiles at their set width in plan", () => {
    const bars = (m: Log) => plan(m, "d").flatMap((g) => (g.form === "polyline" && g.pen === "medium" ? [Math.round(Math.max(...g.points.map((p) => p.y)) - Math.min(...g.points.map((p) => p.y)))] : []));
    expect(bars(model(CURTAIN, op("SINGLE_SWING_LEFT")))).toEqual(expect.arrayContaining([60, 60]));
    const wide = bars(model(CURTAIN, op("SINGLE_SWING_LEFT", { "architecture.door_stile_mm": 125 })));
    expect(wide.filter((n) => n === 125)).toHaveLength(2);
    expect(wide).not.toContain(60);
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
    expect(parts(plain).every((p) => p.look !== "glazing" && p.materialId === undefined)).toBe(true);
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

describe("a recess stored on a storefront", () => {
  const settings = { "architecture.mullion_positions": "1000, 5700", "architecture.mullion_width": 50, "architecture.transom_heights": "1000" };
  it.each<[string, Values, Values | undefined]>([
    ["with the usual frame", CURTAIN, undefined],
    ["with its own mullions and transoms", { ...CURTAIN, ...settings }, undefined],
    ["framed by its type", {}, { ...CURTAIN, ...settings }],
    ["by its function alone", { "architecture.wall_function": "CURTAIN" }, undefined],
    ["by its glass alone", { "material.id": "architecture.curtain_wall_glass" }, undefined],
  ])("changes neither its plan nor its body, %s", (_, values, type) => {
    const whole = model(values, op("DOUBLE_DOOR_SINGLE_SWING"), type);
    const cut = model(values, op("DOUBLE_DOOR_SINGLE_SWING"), type);
    const cuts = [{ id: "r", kind: "recess", face: "left", fromMm: 500, toMm: 2000, bottomMm: 0, topMm: 3000, depthMm: 60 }];
    cut.head = { ...cut.head, elements: { ...cut.head.elements, w: { ...element(cut.head, "w"), cuts } as BimElement } };
    const wall = element(cut.head, "w");
    if (wall.kind !== "wall") throw new Error("no wall");
    expect(wallCutsOf(cut.head.elements, wall)).toEqual({ recesses: [], unfit: [{ id: "r", reason: "framed" }] });
    expect(plan(cut, "w")).toEqual(plan(whole, "w"));
    expect(parts(cut, "w")).toEqual(parts(whole, "w"));
    expect(elementSolid(cut.head, wall, 0)).toEqual(elementSolid(whole.head, element(whole.head, "w"), 0));
  });
});
