/**
 * @jest-environment node
 *
 * `building.sectionalDoor` keeps the section count, track radius, lift and operator on the door's type, so an edit to
 * the type reaches every door of that type without its own value. Before this change each door also got a copy, which
 * hid the type's edit. Doors made then keep their copies until those are cleared.
 */
import {
  activeClassRegistry, classSolidsOf, DEFAULT_SETTINGS, ELEMENT_TYPES_FEATURE, ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, elementTypeValue, executeCommand, openingKeepOutZones, usablesOf,
  withUpgradePolicy, type Command, type ModelState, type Opening, type Revision,
} from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DOOR_PLAN_GRAPHICS } from "@permitzip/bim-pack-architecture";
import { building, defineScript, runScript, sliceModel, units, workcells, type SectionalDoorSpec } from "../src";

beforeAll(() => { installFirstPartyAddOns(); });

const EMPTY: ModelState = { modelId: "sectional-type", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };

function apply(start: ModelState, commands: readonly Command[]): ModelState {
  return withUpgradePolicy(() => true, () => {
    let model = start;
    for (const command of commands) {
      const r = executeCommand(model, command);
      if (!r.ok) throw new Error(`${command.type}: ${r.error.message}`);
      model = { ...r.model, revision: (model.revision + 1) as Revision };
    }
    return model;
  });
}

const spec = { width: units.mm(3000), height: units.mm(2400), trackRadiusIn: 15, liftType: "high_lift", highLift: units.mm(457), sections: 6, operator: "jackshaft" } as const;
async function twoDoors(values?: Record<string, number | string>, given: Partial<SectionalDoorSpec> = {}, existingBackroom?: number): Promise<ModelState> {
  const script = defineScript({
    kind: "layout",
    reads: { levels: true, kinds: ["wall", "opening", "element_type"] },
    parameters: {},
    run(ctx) {
      const level = building.level(ctx, { id: "L1", name: "Level 1", elevation: units.mm(0) });
      const wall = building.wall(ctx, { id: "wall", level, thickness: units.mm(200), height: units.mm(5000), from: { x: units.mm(0), y: units.mm(0) }, to: { x: units.mm(12000), y: units.mm(0) } });
      building.sectionalDoor(ctx, { ...spec, ...given, wall, id: "a", newTypeId: "high-lift", along: units.mm(3000) });
      if (existingBackroom !== undefined) ctx.edit({ type: "set_element_values", elementIds: ["high-lift"], values: { "architecture.keep_out_backroom_mm": existingBackroom } });
      building.sectionalDoor(ctx, { ...spec, ...given, wall, id: "b", typeId: "high-lift", along: units.mm(9000), ...(values ? { values } : {}) });
    },
  });
  const out = await runScript(script, {
    slice: sliceModel(EMPTY, script.manifest.reads, [], [ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, ELEMENT_TYPES_FEATURE]),
    values: {}, scriptHash: "sha256:sectional-type",
  });
  if (out.kind !== "edits") throw new Error(JSON.stringify(out));
  return apply(EMPTY, out.batches.flatMap((batch) => batch.commands));
}

const straight = { liftType: "vertical_lift", operator: "manual", trackRadiusIn: undefined, highLift: undefined, trackSize: units.in(3) } as const;

it.each([1, -1] as const)("keeps the manual sections and two straight tracks on the inside (side %s)", async side => {
  const model = await twoDoors(undefined, { ...straight, side });
  const door = model.elements.b;
  if (door?.kind !== "opening") throw new Error("Expected a door");
  expect(elementTypeValue(model.elements, door, "architecture.sectional_operator")).toBe("manual");
  expect(elementTypeValue(model.elements, door, "architecture.sectional_track_radius_mm")).toBeUndefined();
  expect(elementTypeValue(model.elements, door, "architecture.keep_out_operator_service_mm")).toBeUndefined();
  expect(usablesOf(model.elements, door.id)[0]?.how).toMatchObject({ straightLiftMm: 2400 });
  const zones = openingKeepOutZones(model, door);
  expect(zones.map(z => z.id)).toEqual(["headroom", "sideroom-left", "sideroom-right"]);
  expect(zones[0]).toMatchObject({ bottomMm: 2400, topMm: 5257 });
  expect(Math.max(...zones[0]!.corners.map(p => p.y * side))).toBe(700);
  const body = classSolidsOf(door, { elements: model.elements, floorMm: 0 }, activeClassRegistry()) ?? [];
  expect(body).toHaveLength(8);
  for (const [i, { shape, openMotion }] of body.entries()) {
    if (shape.form !== "prism") throw new Error("Expected a prism");
    const y = shape.outline.map(p => side * p.y);
    expect(Math.min(...y)).toBeGreaterThanOrEqual(100);
    expect(Math.max(...y)).toBeLessThan(196);
    if (i < 6) {
      expect(openMotion).toEqual({ shiftMm: { x: 0, y: 0, z: 2400 } });
    } else {
      const xs = shape.outline.map(p => p.x);
      expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(76.2);
      expect([shape.z0, shape.z1]).toEqual([0, 5105]);
      expect(openMotion).toBeUndefined();
    }
  }
  const plan = DOOR_PLAN_GRAPHICS.planGraphics(door, { elements: model.elements, scale: 24, levelId: "L1", detail: "medium", drawing: "view", lookingUp: false, connectedTo: () => null });
  expect(plan?.some(g => g.form === "line" && g.dash === "dashed")).toBe(false);
  expect(plan?.filter(g => g.form === "polyline" && g.pen === "medium" && g.points.every(p => p.y * side >= 100))).toHaveLength(3);
});

it("keeps the whole straight track inside the reservation after a type edit", async () => {
  const model = apply(await twoDoors(undefined, { ...straight, side: -1 }), [{
    type: "set_element_values", elementIds: ["high-lift"], values: {
      "architecture.sectional_track_size_mm": 180,
      "architecture.keep_out_backroom_mm": 150,
      "architecture.keep_out_sideroom_right_mm": 250,
    },
  }]);
  const door = model.elements.b as Opening;
  const [head, left, right] = openingKeepOutZones(model, door);
  // 180 mm channels extend 225 mm from the wall. A larger right reservation stays in force.
  expect(Math.min(...head!.corners.map(p => p.y))).toBe(-325);
  expect(Math.min(...head!.corners.map(p => p.x))).toBe(7320);
  expect(Math.min(...left!.corners.map(p => p.x))).toBe(7320);
  expect(Math.max(...right!.corners.map(p => p.x))).toBe(10750);
});

it("rejects curved tracks and powered options on a manual straight lift", async () => {
  await expect(twoDoors(undefined, { ...straight, trackRadiusIn: 12 })).rejects.toThrow(/trackRadiusIn/);
  await expect(twoDoors(undefined, { ...straight, highLift: units.mm(200) })).rejects.toThrow(/highLift/);
  await expect(twoDoors(undefined, { ...straight, operator: "trolley" })).rejects.toThrow(/trolley/);
  await expect(twoDoors(undefined, { ...straight, operatorSide: "right" })).rejects.toThrow(/operatorSide/);
  await expect(twoDoors(undefined, { ...straight, trackSize: units.mm(0) })).rejects.toThrow(/Track width/);
  await expect(twoDoors(undefined, { trackRadiusIn: undefined })).rejects.toThrow(/Track radius/);
});

it.each([
  { radius: 12 as const, rise: units.in(6), clearance: 14.6 },
  { radius: 15 as const, rise: units.in(9), clearance: 14.6 },
  { radius: 12 as const, rise: units.mm(300), clearance: 162.2 },
])("checks a $radius-inch track without losing fractional millimetres", async ({ radius, rise, clearance }) => {
  const model = apply(await twoDoors(undefined, { trackRadiusIn: radius }), [{
    type: "route_run", idPrefix: "supply", levelId: "L1", domain: "duct", size: { shape: "rect", width: 600, height: 400 },
    elevationMm: 3300, system: { id: "air", kind: "supply_air", name: "Supply" },
    points: [{ x: 1600, y: 1000 }, { x: 4400, y: 1000 }],
  }]);
  const script = defineScript({
    kind: "report", reads: { all: true }, parameters: {},
    async run(ctx) {
      const result = await workcells.checkSectionalDuct(ctx, "a", "supply-s1", rise);
      ctx.report("Clearance", { ...result });
    },
  });
  const out = await runScript(script, { slice: sliceModel(model, { all: true }), values: {}, scriptHash: "sha256:duct-rise" });
  expect(out.report?.[0]?.value).toMatchObject({
    state: "separated", evidence: "height_bound", unresolvedPhases: [],
    envelope: { verticalGapLowerBoundMm: expect.closeTo(clearance, 5) },
  });
});

/** Panels are the parts that aren't the four track lengths. */
const panels = (model: ModelState, id: string) =>
  (classSolidsOf(model.elements[id] as Opening, { elements: model.elements, floorMm: 0 }, activeClassRegistry())?.length ?? 0) - 4;

it("a section count edited on the type redraws its doors; a door's own value still wins, until it is cleared", async () => {
  const model = await twoDoors();
  expect([panels(model, "a"), panels(model, "b")]).toEqual([6, 6]);
  const typed = apply(model, [{ type: "set_element_values", elementIds: ["high-lift"], values: { "architecture.sectional_section_count": 7 } }]);
  expect([panels(typed, "a"), panels(typed, "b")]).toEqual([7, 7]);
  const own = apply(typed, [{ type: "set_element_values", elementIds: ["b"], values: { "architecture.sectional_section_count": 5 } }]);
  expect([panels(own, "a"), panels(own, "b")]).toEqual([7, 5]);
  const cleared = apply(own, [{ type: "set_element_values", elementIds: ["b"], values: { "architecture.sectional_section_count": null } }]);
  expect(panels(cleared, "b")).toBe(7);
});

it("reads the track radius, lift and operator from the type", async () => {
  const model = await twoDoors();
  const door = model.elements.a as Opening;
  expect(elementTypeValue(model.elements, door, "architecture.keep_out_backroom_mm")).toBe(2819);
  expect(Object.keys(door.values ?? {}).filter((key) => key.startsWith("architecture.sectional_"))).toEqual([]);
  expect(["track_radius_mm", "lift_type", "high_lift_mm", "section_count", "operator"].map((key) => elementTypeValue(model.elements, door, `architecture.sectional_${key}`)))
    .toEqual([381, "high_lift", 457, 6, "jackshaft"]);
});

it("keeps an earlier operator-only allowance when reusing its type and rejects other mismatches", async () => {
  const earlier = await twoDoors(undefined, {}, 2400);
  expect(elementTypeValue(earlier.elements, earlier.elements.b as Opening, "architecture.keep_out_backroom_mm")).toBe(2400);
  await expect(twoDoors(undefined, {}, 2399)).rejects.toThrow(/fixed clearances/);
});

it("works out the same section count as the drawn door when none is given", async () => {
  const model = await twoDoors(undefined, { sections: undefined, height: units.mm(2710) }); // 2710 / 450 rounded up
  expect(elementTypeValue(model.elements, model.elements.a as Opening, "architecture.sectional_section_count")).toBe(7);
  const none = apply(model, [{ type: "set_element_values", elementIds: ["high-lift"], values: { "architecture.sectional_section_count": null } }]);
  expect([panels(model, "a"), panels(none, "a")]).toEqual([7, 7]);
});

it.each([["section_count", 9], ["track_radius_mm", 304.8], ["lift_type", "standard"], ["high_lift_mm", 300], ["operator", "trolley"]] as const)(
  "refuses architecture.sectional_%s passed in values, and names the options to use", async (key, value) => {
    await expect(twoDoors({ [`architecture.sectional_${key}`]: value })).rejects.toThrow(/with sections, trackRadiusIn, liftType/);
  });
