// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * One storefront in a hole of the south wall, the same glass as an ordinary window, and the same glass as the whole
 * wall: the envelope schedule, the quick design-day loads and the EnergyPlus model read all three the same way. An
 * empty hole to outdoors is no glass in any of them, and each names it.
 */
import { asElementId, DEFAULT_SETTINGS, type BimElement, type ModelState, type Opening, type Space, type Vec2, type Wall } from "@permitzip/bim-kernel";
import { compileModelToEpJson, evaluateAnalyticalDesignDaySpaces, extractThermalEnvelopeAndAssumptions, unfilledOpeningWarnings } from "../src";

const core = { version: 1, authoredRev: {} };
const levelId = asElementId("L1");
const at = (x: number, y = 0): Vec2 => ({ x, y });
/** 1.5 W/(m²·K), 0.25 SHGC: neither is a default. */
const GLASS = { "architecture.thermal_transmittance": 1.5, "architecture.shgc": 0.25 };
const CURTAIN = { "architecture.wall_function": "CURTAIN", ...GLASS };

function wall(id: string, start: Vec2, end: Vec2, values?: Record<string, string | number>, height = 3000, raise = 0): Wall {
  return {
    ...core, id: asElementId(id), kind: "wall", wallType: "Exterior", start, end, thickness: 200, height, ...(values ? { values } : {}),
    partition: { level: "Level 1", zone: "Z1", discipline: "architecture" },
    placement: { kind: "line", levelId, start, end, startOffsetMm: 0, endOffsetMm: 0, lateral: "center", vertical: "bottom" },
    ...(raise ? { bodyProfile: [0, Math.abs(end.x - start.x)].map((atMm) => ({ atMm, baseMm: raise, topMm: raise + height })) } : {}),
  };
}
const opening = (id: string, hostId: string, openingType: string, offset: number, width: number, height: number, sill: number, values = {}): Opening => ({
  ...core, id: asElementId(id), kind: "opening", openingType, mark: "", hostId: asElementId(hostId), offset, width, height, position: at(offset), values: { "opening.sill_mm": sill, ...values },
});

const outline = [at(0), at(6000), at(6000, 4000), at(0, 4000)];
const room: Space = {
  ...core, id: asElementId("room"), kind: "space", number: "1", name: "Room", levelId, origin: { kind: "drawn" }, ceilingHeightMm: 3000,
  bounds: { kind: "bounded", levelId, seed: at(3000, 2000), outline, boundary: ["south", "east", "north", "west"].map((w, i) => ({ elementId: asElementId(w), start: outline[i]!, end: outline[(i + 1) % 4]! })) },
};
function model(southValues: Record<string, string | number> | undefined, ...list: readonly BimElement[]): ModelState {
  const elements: Record<string, BimElement> = {};
  for (const el of [
    { ...core, id: levelId, kind: "level", name: "Level 1", elevationMm: 0, buildingStory: true } as BimElement, room,
    wall("south", at(0), at(6000), southValues), wall("east", at(6000), at(6000, 4000)), wall("north", at(6000, 4000), at(0, 4000)), wall("west", at(0, 4000), at(0)), ...list,
  ]) elements[el.id] = el;
  return { modelId: "storefront", revision: 0 as ModelState["revision"], settings: DEFAULT_SETTINGS, connections: [], elements };
}

/** 3 m by 2 m, 6 m². */
const HOLE = opening("hole", "south", "opening", 3000, 3000, 2000, 500);
const inHole = model(undefined, HOLE, wall("front", at(1500), at(4500), CURTAIN, 2000, 500));
const window = model(undefined, opening("window", "south", "window", 3000, 3000, 2000, 500, GLASS));
const empty = model(undefined, HOLE);
const solid = model(undefined);

const loadsOf = (m: ModelState) => evaluateAnalyticalDesignDaySpaces({ model: m }).spaces[0]!;
const fenestrationOf = (m: ModelState) => Object.entries((compileModelToEpJson(m).epJson["FenestrationSurface:Detailed"] ?? {}) as Record<string, Record<string, unknown>>);

describe("a storefront in a hole of the outside wall", () => {
  it("keeps both panes when one storefront crosses two holes on the same face", () => {
    const left = opening("west-hole", "south", "opening", 1500, 1000, 2000, 500);
    const right = opening("east-hole", "south", "opening", 4000, 2000, 2000, 500);
    const front = wall("front", at(1000), at(5000), CURTAIN, 2000, 500);
    const both = model(undefined, left, right, front);
    const report = extractThermalEnvelopeAndAssumptions(both);
    expect(report.totals.glazingM2).toBeCloseTo(6);
    expect(report.totals.netOpaqueWallM2).toBeCloseTo(54);
    expect(loadsOf(both).components.glazingSolarW).toBeCloseTo(loadsOf(window).components.glazingSolarW, 6);
    const panes = fenestrationOf(both);
    expect(panes).toHaveLength(2);
    expect(panes).toEqual(fenestrationOf(model(undefined, right, left, front)));
    const spans = panes.map(([, pane]) => {
      expect(pane.surface_type).toBe("Window");
      const xs = [1, 2, 3, 4].map((i) => Number(pane[`vertex_${i}_x_coordinate`]));
      return [Math.min(...xs), Math.max(...xs)];
    });
    expect(spans).toEqual(expect.arrayContaining([[1, 2], [3, 5]]));
    expect(compileModelToEpJson(both).watchedElementIds).toEqual(expect.arrayContaining(["front", "east-hole", "west-hole"]));
  });

  it("is one row of the envelope schedule at its own size and values", () => {
    const report = extractThermalEnvelopeAndAssumptions(inHole);
    const glass = report.assemblies.filter((a) => a.category === "Window / Glazing");
    expect(glass).toEqual([expect.objectContaining({ count: 1, uValueSi: 1.5, shgc: 0.25, thermalSource: "Authored" })]);
    expect([report.totals.glazingM2, report.totals.netOpaqueWallM2, report.totals.overallWwrPct]).toEqual([6, 54, 10]);
    expect(report.totals.totalUaWPerK).toBe(extractThermalEnvelopeAndAssumptions(window).totals.totalUaWPerK);
    expect(report.unfilledOpenings).toEqual([]);
  });

  it("gives the same design-day loads as the same window", () => {
    const got = loadsOf(inHole);
    const same = loadsOf(window);
    expect(got.components.glazingSolarW).toBeGreaterThan(0);
    for (const key of ["glazingSolarW", "glazingConductionW", "envelopeW"] as const) expect(got.components[key]).toBeCloseTo(same.components[key], 9);
    expect(got.coolingTotalW).toBeCloseTo(same.coolingTotalW, 9);
    expect(got.heatingTotalW).toBeCloseTo(same.heatingTotalW, 9);
  });

  it("reports the defaults used by unrated storefronts in the room that receives the glazing", () => {
    const bare = { "architecture.wall_function": "CURTAIN" };
    const unrated = model(undefined, HOLE, wall("front", at(1500), at(4500), bare, 2000, 500));
    for (const [fixture, id] of [[unrated, "front"], [model(bare), "south"]] as const) {
      const compiled = compileModelToEpJson(fixture);
      const [pane] = fenestrationOf(fixture);
      expect(pane?.[1].surface_type).toBe("Window");
      const construction = (compiled.epJson["Construction"] as Record<string, { outside_layer: string }>)[String(pane?.[1].construction_name)];
      const glass = compiled.epJson["WindowMaterial:SimpleGlazingSystem"] as Record<string, unknown>;
      expect(glass[String(construction?.outside_layer)]).toMatchObject({ u_factor: 2.27, solar_heat_gain_coefficient: 0.38 });
      const scope = (space: string) => extractThermalEnvelopeAndAssumptions(fixture, { spaceIds: new Set([space]) }).compilerNotes;
      expect(scope("room")).toEqual(expect.arrayContaining([
        expect.stringContaining(`default window U-factor (no usable value). Element examples: ${id}.`),
        expect.stringContaining(`default window SHGC (no usable value). Element examples: ${id}.`),
      ]));
      expect(scope("other")).toEqual([]);
    }
    expect(compileModelToEpJson(inHole).openingDefaults).toEqual([]);
    const partial = model(undefined, HOLE, wall("front", at(1500), at(4500), { ...bare, "architecture.shgc": 0.25 }, 2000, 500));
    expect(compileModelToEpJson(partial).openingDefaults).toEqual([expect.objectContaining({ elementId: "front", reason: "window-u" })]);
  });

  it("is one EnergyPlus window on the south wall with its own glazing, the same shape as the window", () => {
    const [[, front], ...more] = fenestrationOf(inHole) as [[string, Record<string, unknown>], ...unknown[]];
    const [[, same]] = fenestrationOf(window) as [[string, Record<string, unknown>]];
    expect(more).toEqual([]);
    expect(front).toMatchObject({ surface_type: "Window", building_surface_name: same.building_surface_name });
    for (const i of [1, 2, 3, 4]) for (const axis of ["x", "y", "z"]) expect(front[`vertex_${i}_${axis}_coordinate`]).toBe(same[`vertex_${i}_${axis}_coordinate`]);
    const { epJson } = compileModelToEpJson(inHole);
    const construction = (epJson["Construction"] as Record<string, { readonly outside_layer: string }>)[String(front.construction_name)]!;
    const glazing = epJson["WindowMaterial:SimpleGlazingSystem"] as Record<string, unknown>;
    expect(glazing[construction.outside_layer]).toMatchObject({ u_factor: 1.5, solar_heat_gain_coefficient: 0.25 });
    expect(compileModelToEpJson(inHole).watchedElementIds).toEqual(expect.arrayContaining(["front", "hole"]));
  });
});

describe("a hole to outdoors with nothing in it", () => {
  it("is no glass in the schedule, the loads or EnergyPlus: it counts as the wall around it", () => {
    const report = extractThermalEnvelopeAndAssumptions(empty);
    expect([report.totals.glazingM2, report.totals.netOpaqueWallM2]).toEqual([0, 60]);
    expect(fenestrationOf(empty)).toEqual([]);
    const got = loadsOf(empty);
    const wallOnly = loadsOf(solid);
    expect(got.components.glazingSolarW).toBe(0);
    expect(got.coolingTotalW).toBeCloseTo(wallOnly.coolingTotalW, 9);
    expect(got.heatingTotalW).toBeCloseTo(wallOnly.heatingTotalW, 9);
  });

  it("is named by each", () => {
    const words = /^Opening hole is a hole to outdoors with no door, window or storefront in 6 m² of it/;
    expect(extractThermalEnvelopeAndAssumptions(empty).unfilledOpenings).toEqual([expect.stringMatching(words)]);
    expect(compileModelToEpJson(empty).warnings.filter((w) => words.test(w))).toHaveLength(1);
    expect(unfilledOpeningWarnings(empty, evaluateAnalyticalDesignDaySpaces({ model: empty }).boundaries.spaces)).toEqual([expect.stringMatching(words)]);
  });
});

it("keeps conducting through an empty hole in a glass wall, and lets no sun through it", () => {
  const whole = loadsOf(model(CURTAIN));
  const holed = loadsOf(model(CURTAIN, HOLE));
  // 6 of the face's 18 m² are the hole.
  expect(holed.heatingComponents.glazingW).toBeCloseTo((whole.heatingComponents.glazingW * 12) / 18, 9);
  expect(holed.components.glazingSolarW).toBeLessThan(whole.components.glazingSolarW * 0.7);
  expect(holed.heatingTotalW).toBeCloseTo(whole.heatingTotalW, 9);
});

it("counts the sun and heat through an outside wall that is all glass, as for a window of the same size", () => {
  // The whole 18 m² south face: three times the 6 m² window.
  const got = loadsOf(model(CURTAIN));
  const hour = loadsOf(model(undefined, opening("whole", "south", "window", 3000, 6000, 3000, 0, GLASS)));
  expect(got.components.glazingSolarW).toBeGreaterThan(0);
  expect(got.components.glazingSolarW).toBeCloseTo(hour.components.glazingSolarW, 9);
  expect(got.components.glazingConductionW).toBeCloseTo(hour.components.glazingConductionW, 9);
  expect(got.heatingComponents.glazingW).toBeCloseTo(hour.heatingComponents.glazingW, 9);
  expect(got.coolingTotalW).toBeCloseTo(hour.coolingTotalW, 9);
});

it("keeps a deleted window type out of the schedule as well as the exported and analytical loads", () => {
  const typeId = asElementId("removed-window");
  const deleted = { ...core, id: typeId, kind: "element_type", name: "Deleted glazing", forKinds: ["opening"], values: GLASS, deleted: true } as const;
  const pane = opening("pane", "south", "window", 3000, 1000, 2000, 0);
  const entry = model(undefined, deleted, { ...pane, typeId });
  const control = model(undefined, pane);
  expect(fenestrationOf(entry)).toEqual(fenestrationOf(control));
  expect(loadsOf(entry).components.glazingSolarW).toBe(loadsOf(control).components.glazingSolarW);
  const row = extractThermalEnvelopeAndAssumptions(entry).assemblies.find(a => a.category === "Window / Glazing");
  expect(row).toMatchObject({ thermalSource: "ASHRAE Default", uValueSi: 2.27, shgc: 0.38 });
  expect(row?.assemblyName).not.toBe("Deleted glazing");
});

describe("solar heat through an exterior door", () => {
  const door = (values: Record<string, number>) => model(undefined, opening("entry", "south", "door", 3000, 1000, 2000, 0, values));

  it("uses the scheduled door rating in the EnergyPlus glass construction", () => {
    const entry = door(GLASS);
    const row = extractThermalEnvelopeAndAssumptions(entry).assemblies.find(a => a.category === "Exterior Door");
    expect(row).toMatchObject({ shgc: 0.25, uValueSi: 1.5 });
    const { epJson } = compileModelToEpJson(entry);
    const surfaces = epJson["FenestrationSurface:Detailed"] as Record<string, unknown>;
    expect(Object.values(surfaces)).toEqual([expect.objectContaining({ surface_type: "GlassDoor", construction_name: row!.epConstructionName })]);
    const layers = epJson.Construction as Record<string, { outside_layer: string }>;
    const material = layers[row!.epConstructionName]!.outside_layer;
    expect((epJson["WindowMaterial:SimpleGlazingSystem"] as Record<string, unknown>)[material])
      .toMatchObject({ solar_heat_gain_coefficient: 0.25, u_factor: 1.5 });
  });

  it("reads a door type rating and honors a legacy override on its instance", () => {
    const typeId = asElementId("rated");
    const rated = (values: Record<string, number>) => model(undefined,
      { ...core, id: typeId, kind: "element_type", name: "Rated", forKinds: ["opening"], values: GLASS },
      { ...opening("entry", "south", "door", 3000, 1000, 2000, 0, values), typeId });
    for (const [entry, expected] of [[rated({}), 0.25], [rated({ "thermal.shgc": 0.38 }), 0.38]] as const) {
      const row = extractThermalEnvelopeAndAssumptions(entry).assemblies.find(a => a.category === "Exterior Door");
      expect(row).toMatchObject({ uValueSi: 1.5, shgc: expected });
      const control = door({ ...GLASS, "architecture.shgc": expected });
      expect(fenestrationOf(entry)).toEqual(fenestrationOf(control));
      expect(loadsOf(entry).components.glazingSolarW).toBe(loadsOf(control).components.glazingSolarW);
    }
  });

  it("keeps a zero instance SHGC opaque over a legacy type rating", () => {
    const typeId = asElementId("rated-type");
    const entry = model(undefined,
      { ...core, id: typeId, kind: "element_type", name: "Legacy", forKinds: ["opening"], values: { "glazing.shgc": 0.38, "thermal.u_value": 1.5 } },
      { ...opening("entry", "south", "door", 3000, 1000, 2000, 0, { "architecture.shgc": 0 }), typeId });
    expect(fenestrationOf(entry)[0]![1].surface_type).toBe("Door");
    expect(loadsOf(entry).components.glazingSolarW).toBe(0);
    const row = extractThermalEnvelopeAndAssumptions(entry).assemblies.find(a => a.category === "Exterior Door");
    expect(row?.shgc).toBeUndefined();
    expect(row?.uValueSi).toBe(1.5);
  });

  it("reports the solver default when legacy door U rounds to zero", () => {
    const entry = model(undefined, opening("entry", "south", "door", 3000, 1000, 2000, 0, {
      "thermal.u_value": "0.00001 W/m2K", "thermal.shgc": "25%",
    }));
    const row = extractThermalEnvelopeAndAssumptions(entry).assemblies.find(a => a.category === "Exterior Door");
    expect(row).toMatchObject({ uValueSi: 2.2, thermalSource: "ASHRAE Default", shgc: 0.25 });
    expect(compileModelToEpJson(entry).openingDefaults.map(d => d.reason)).toEqual(["door-u"]);
    const control = door({ "architecture.shgc": 0.25 });
    expect(fenestrationOf(entry)).toEqual(fenestrationOf(control));
    expect(loadsOf(entry).components.glazingConductionW).toBe(loadsOf(control).components.glazingConductionW);
  });

  it("admits as much sun as a window of the same area, exposure and SHGC", () => {
    const same = model(undefined, opening("pane", "south", "window", 3000, 1000, 2000, 0, GLASS));
    const expected = loadsOf(same).components.glazingSolarW;
    expect(expected).toBeGreaterThan(0);
    expect(loadsOf(door(GLASS)).components.glazingSolarW).toBeCloseTo(expected, 9);
  });

  it("keeps the door U-factor fallback when only solar gain is specified", () => {
    const { epJson, openingDefaults } = compileModelToEpJson(door({ "architecture.shgc": 0.35 }));
    expect(openingDefaults.map(d => d.reason)).toEqual(["door-u"]);
    expect(Object.values(epJson["WindowMaterial:SimpleGlazingSystem"] as Record<string, unknown>))
      .toContainEqual(expect.objectContaining({ u_factor: 2.2, solar_heat_gain_coefficient: 0.35 }));
  });

  it.each([undefined, 0, 1, 1.2])("leaves a door with SHGC %s opaque", shgc => {
    const entry = door(shgc === undefined ? {} : { "architecture.shgc": shgc });
    expect(fenestrationOf(entry)[0]![1]).toMatchObject({ surface_type: "Door", construction_name: "Const_Door_Default" });
    expect(loadsOf(entry).components.glazingSolarW).toBe(0);
  });

  it("uses the instance rating before differently named thermal defaults on the door type", () => {
    const typeId = asElementId("rated");
    const entry = model(undefined,
      { ...core, id: typeId, kind: "element_type", name: "Rated", forKinds: ["opening"], values: { "thermal.shgc": 0.38, "thermal.u_value": 2.1 } },
      { ...opening("entry", "south", "door", 3000, 1000, 2000, 0, GLASS), typeId });
    const control = door(GLASS);
    expect(fenestrationOf(entry)).toEqual(fenestrationOf(control));
    expect(loadsOf(entry).components.glazingSolarW).toBe(loadsOf(control).components.glazingSolarW);
    expect(extractThermalEnvelopeAndAssumptions(entry).assemblies.find(a => a.category === "Exterior Door"))
      .toMatchObject({ uValueSi: 1.5, shgc: 0.25 });
  });

  it("does not apply a deleted door type's solar gain", () => {
    const typeId = asElementId("deleted");
    const deleted = { ...core, id: typeId, kind: "element_type", name: "Deleted", forKinds: ["opening"], values: GLASS, deleted: true } as const;
    const entry = model(undefined, deleted,
      { ...opening("entry", "south", "door", 3000, 1000, 2000, 0), typeId });
    expect(fenestrationOf(entry)).toEqual(fenestrationOf(door({})));
    expect(loadsOf(entry).components.glazingSolarW).toBe(0);
  });

  it("counts a glass door once in vertical fenestration and an opaque door separately", () => {
    const entry = model(undefined,
      opening("glass", "south", "door", 1500, 1000, 2000, 0, GLASS),
      opening("opaque", "south", "door", 4500, 1000, 2000, 0));
    const { totals, byOrientation } = extractThermalEnvelopeAndAssumptions(entry);
    expect(totals).toMatchObject({
      grossExteriorWallM2: 60, netOpaqueWallM2: 56, glazingM2: 2, exteriorDoorM2: 2,
      overallWwrPct: 3.3, avgGlazingShgc: 0.25,
    });
    expect(byOrientation.find(row => row.orientation === "South")).toMatchObject({
      grossAreaM2: 18, netOpaqueAreaM2: 14, glazingAreaM2: 2, doorAreaM2: 2, wwrPct: 11.1,
    });
  });
});
