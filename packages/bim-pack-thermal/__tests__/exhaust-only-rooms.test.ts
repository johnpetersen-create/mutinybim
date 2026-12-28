// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * A room on a unit's zone that the unit gives no air: a restroom with an
 * exhaust grille, while the unit's diffusers are in the other rooms. The unit
 * must not supply it, share its airflow with it or be run from it. A room that
 * may only be unfinished stays on the unit. Three made-up rooms, one unit.
 */
import { asElementId, type BimElement, type ElementId, type ModelState, type PartSection, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { compileModelToEpJson, parseEnergyPlusSummaryOutput, thermalDesignDayBasis } from "../src";

const core = { version: 1, authoredRev: {} };
const id = (s: string): ElementId => asElementId(s);
const M = 1000;
const CFM = 0.00047194745;
/** A is 30 m², B 20 m² and R, the restroom, 40 m²: by area alone it would run the unit. */
const ROOMS = { A: [0, 6], B: [6, 10], R: [10, 18] } as const;
type Room = keyof typeof ROOMS;
const zoneOf = (r: Room): string => `Zone_${r}_${r}`;
const room = (name: Room): BimElement => ({
  ...core, id: id(name), kind: "space", number: name, name: name === "R" ? "Restroom" : "Room", levelId: id("L1"), origin: { kind: "drawn" }, ceilingHeightMm: 2700, values: {},
  bounds: { kind: "outline", outline: [[ROOMS[name][0], 0], [ROOMS[name][1], 0], [ROOMS[name][1], 5], [ROOMS[name][0], 5]].map(([x = 0, y = 0]) => ({ x: x * M, y: y * M })) },
}) as BimElement;

type Connector = PartTypeDefinition["connectors"][number];
const duct = (name: string, systemKind: string, over: Partial<Connector> = {}): Connector => ({ id: name, label: name, domain: "duct", systemKind, shape: "round", diameter: 250, position: [0, 0, 0], direction: [0, 0, 1], ...over });
const section = (name: string, role: PartSection["role"], params?: PartSection["params"]): PartSection => ({ id: name, name, role, order: 0, ...(params ? { params } : {}) });
const type = (name: string, over: Partial<PartTypeDefinition>): BimElement => ({
  ...core, id: id(`t-${name}`), kind: "part_type",
  definition: { familyName: name, typeName: "Sample", category: "mechanical_equipment", typeParams: [], typeValues: {}, instanceParams: [], connectors: [], geometry: [], symbol: [], tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "1" }, ...over },
}) as BimElement;
const TYPES = [
  type("unit", {
    familyName: "Rooftop unit", connectors: [duct("sa", "supply_air")],
    typeValues: { heating_type: "electric_resistance", cooling_capacity_btuh: 30_000, heating_capacity_btuh: 30_000, supply_airflow_cfm: 1000, eer2: 11 },
    sections: [section("cooling", "cooling_coil", { medium: "dx" }), section("controller", "controls")],
  }),
  type("ahu", { familyName: "VAV air handling unit, chilled water", connectors: [duct("sa", "supply_air"), { ...duct("chws", "chilled_water"), domain: "pipe" } as Connector] }),
  type("diffuser", { familyName: "Supply diffuser", category: "air_terminal", connectors: [duct("neck", "supply_air", { flowDirection: "in" })] }),
  type("exhaust", { familyName: "Exhaust grille", category: "air_terminal", connectors: [duct("neck", "exhaust_air", { flowDirection: "out" })] }),
  type("return", { familyName: "Return grille", category: "air_terminal", connectors: [duct("neck", "return_air", { flowDirection: "out" })] }),
  type("cap", { familyName: "Wall cap", category: "air_terminal", connectors: [duct("neck", "exhaust_air"), duct("mouth", "exhaust_air", { endType: "mechanical.atmosphere" })] }),
];
const place = (mark: string, typeName: string, at: Room | number, values: Record<string, unknown> = {}): BimElement => ({
  ...core, id: id(mark.toLowerCase()), kind: "part", typeId: id(`t-${typeName}`), levelId: id("L1"),
  position: { x: (typeof at === "number" ? at : (ROOMS[at][0] + ROOMS[at][1]) / 2) * M, y: 2500 }, offsetMm: 0, rotationDeg: 0, mark, values,
}) as unknown as BimElement;
const supplies = (unit: string, ...members: string[]): BimElement => ({
  ...core, id: id(`link-${unit}-${members.join("-")}`), kind: "service_link", trade: "mechanical", adapter: "mechanical", role: "branch",
  source: { elementId: id(unit), positions: [] }, members: members.map((m) => ({ elementId: id(m) })), description: "Supply air",
}) as unknown as BimElement;
const zone = (unit: string, ...rooms: Room[]): BimElement => ({ ...core, id: id(`z-${unit}`), kind: "zone", name: unit, purpose: "thermal", spaceIds: rooms.map(id), servedBy: id(unit) }) as BimElement;

/** RTU-1 has all three rooms in its zone and a diffuser in A and in B. */
const UNIT = [place("RTU-1", "unit", 40), zone("rtu-1", "A", "B", "R")];
const DUCTED = [...UNIT, place("SD-A", "diffuser", "A", { airflow: 600 }), place("SD-B", "diffuser", "B", { airflow: 300 }), supplies("rtu-1", "sd-a", "sd-b")];
const EXHAUST = place("EG-1", "exhaust", "R", { airflow: 75 });

type Doc = Record<string, Record<string, Record<string, unknown>> | undefined>;
function compile(...extra: BimElement[]) {
  const all = [{ ...core, id: id("L1"), kind: "level", name: "L1", elevationMm: 0, buildingStory: true } as BimElement, room("A"), room("B"), room("R"), ...TYPES, ...extra];
  const model = { modelId: "exhaust-only", revision: 1, connections: [], elements: Object.fromEntries(all.map((e) => [e.id, e])) } as unknown as ModelState;
  const out = compileModelToEpJson(model, { hvacMode: "auto" });
  const doc = out.epJson as Doc;
  const objects = (kind: string) => Object.entries(doc[kind] ?? {});
  /** The zones an object of this kind names anywhere. */
  const naming = (kind: string): Room[] => (["A", "B", "R"] as const).filter((r) => objects(kind).some((o) => JSON.stringify(o).includes(zoneOf(r))));
  const unit = (mark = "RTU-1") => out.hvacTopology?.equipment.find((e) => e.equipmentMark === mark);
  return { out, doc, model, objects, naming, unit, said: out.warnings.filter((w) => /no supply diffuser from/.test(w)), kindOf: (r: Room) => out.hvacTopology?.zoneEquipments.find((z) => z.zoneName === zoneOf(r))?.equipmentKind };
}

describe("a room on a unit's zone with an exhaust grille and none of its diffusers", () => {
  const got = compile(...DUCTED, EXHAUST);

  it("gets no terminal, and no place on the unit's supply or return path", () => {
    expect(got.unit()?.zoneNames).toEqual([zoneOf("A"), zoneOf("B")]);
    expect(got.unit()?.exhaustOnlyZoneNames).toEqual([zoneOf("R")]);
    expect(got.unit()?.terminals?.map((t) => [t.zoneName, t.airflow.source, t.withoutDiffuser])).toEqual([[zoneOf("A"), "design_data", undefined], [zoneOf("B"), "design_data", undefined]]);
    expect(Object.keys(got.unit()?.zoneSupplyM3PerS ?? {})).toEqual([zoneOf("A"), zoneOf("B")]);
    for (const kind of ["AirTerminal:SingleDuct:ConstantVolume:NoReheat", "ZoneHVAC:AirDistributionUnit", "AirLoopHVAC:ZoneSplitter", "AirLoopHVAC:ZoneMixer", "Controller:MechanicalVentilation", "ZoneHVAC:EquipmentConnections"]) {
      expect([kind, got.naming(kind).includes("R")]).toEqual([kind, false]);
    }
    expect(got.naming("ZoneHVAC:EquipmentConnections")).toEqual(["A", "B"]);
    // The diffusers state 900 of the unit's 1,000 cfm. The rest is not made up for the restroom.
    expect(got.objects("AirTerminal:SingleDuct:ConstantVolume:NoReheat").map(([, t]) => Math.round(Number(t.maximum_air_flow_rate) / CFM)).sort()).toEqual([300, 600]);
  });

  it("stays a zone with its own loads, and nothing conditions it", () => {
    expect(got.doc.Zone?.[zoneOf("R")]).toBeDefined();
    for (const kind of ["Lights", "ElectricEquipment", "BuildingSurface:Detailed"]) expect([kind, got.naming(kind).includes("R")]).toEqual([kind, true]);
    expect(got.kindOf("R")).toBe("exhaust_only");
    expect(got.out.hvacTopology?.idealLoadsFallbackZones).toEqual([]);
    // EnergyPlus stops on a thermostat in a zone with no equipment, and can't size one without.
    for (const kind of ["ZoneControl:Thermostat", "Sizing:Zone", "ZoneHVAC:IdealLoadsAirSystem"]) expect([kind, got.naming(kind).includes("R")]).toEqual([kind, false]);
    expect(got.naming("ZoneControl:Thermostat")).toEqual(["A", "B"]);
    // Ideal loads still give every room a design load.
    const ideal = compileModelToEpJson(got.model).epJson as Doc;
    for (const kind of ["ZoneControl:Thermostat", "Sizing:Zone"]) expect(JSON.stringify(ideal[kind])).toContain(zoneOf("R"));
  });

  it("is named in one plain warning, ahead of the rest, that says what the simulation leaves out", () => {
    expect(got.said).toHaveLength(1);
    // A script's report keeps the first 50.
    expect(got.out.warnings[0]).toBe(got.said[0]);
    expect(got.out.warnings.length).toBeGreaterThan(1);
    expect(got.said[0]).toMatch(/^R Restroom has an exhaust grille and no supply diffuser from RTU-1, so it gets no supply air/);
    expect(got.said[0]).toMatch(/Left out: the exhaust, the transfer air that comes in from the next rooms/);
    expect(got.out.warnings.join(" ")).not.toMatch(/ideal/i);
  });

  it("can't be the room that runs the unit", () => {
    // Its 40 m² is the most. With every room supplied, it runs the unit.
    expect(got.unit()).toMatchObject({ controlZone: zoneOf("A"), controlZoneBasis: "largest_floor_area" });
    expect(got.objects("AirLoopHVAC:UnitarySystem").map(([, u]) => u.controlling_zone_or_thermostat_location)).toEqual([zoneOf("A")]);
    expect(compile(...DUCTED).unit()?.controlZone).toBe(zoneOf("R"));
  });

  it("is reported as having no design load, not as a result that went missing", () => {
    const basis = thermalDesignDayBasis(got.model, got.out);
    expect(basis.expectedZones.map((z) => z.zoneName).sort()).toEqual([zoneOf("A"), zoneOf("B")]);
    expect(basis.missingFacts).toContainEqual({ fact: "exhaust_only_room", spaceId: "R" });
    expect(thermalDesignDayBasis(got.model).expectedZones).toHaveLength(3);
    const read = parseEnergyPlusSummaryOutput(got.out, { zones: [{ zoneName: zoneOf("A"), coolingSensibleW: 1000, heatingTotalW: 500 }] });
    expect(read.warnings).toContain(`No design load for ${zoneOf("R")}: exhausted, with no supply air in the simulation. Totals cover only the reported spaces.`);
    expect(read.warnings).toContain(`No sizing results for ${zoneOf("B")}. Totals cover only the reported spaces.`);
  });

  it("gets no box on a VAV air handler either", () => {
    const ahu = (...extra: BimElement[]) => compile(place("AHU-1", "ahu", 40), zone("ahu-1", "A", "B", "R"), place("SD-A", "diffuser", "A", { airflow: 600 }), supplies("ahu-1", "sd-a"), ...extra);
    const boxes = (c: ReturnType<typeof compile>) => c.naming("ZoneHVAC:AirDistributionUnit");
    expect(ahu().unit("AHU-1")?.airLoopName).toBeDefined();
    expect(boxes(ahu())).toEqual(["A", "B", "R"]);
    expect(boxes(ahu(EXHAUST))).toEqual(["A", "B"]);
    expect(ahu(EXHAUST).kindOf("R")).toBe("exhaust_only");
  });

  it("keeps the equipment that does serve it", () => {
    const both = compile(...DUCTED, EXHAUST, place("RTU-2", "unit", 45), place("SD-R", "diffuser", "R", { airflow: 1000 }), supplies("rtu-2", "sd-r"));
    expect(both.unit()?.zoneNames).toEqual([zoneOf("A"), zoneOf("B")]);
    expect(both.unit("RTU-2")?.zoneNames).toEqual([zoneOf("R")]);
    expect(both.naming("ZoneControl:Thermostat")).toEqual(["A", "B", "R"]);
    expect(both.said).toEqual([expect.stringMatching(/Other equipment there is still simulated/)]);
  });
});

describe("a room that stays on the unit", () => {
  it.each([
    ["it has neither a diffuser nor an exhaust grille", DUCTED],
    ["it has a return grille", [...DUCTED, place("RG-1", "return", "R")]],
    ["its only exhaust part is a cap to the outdoors", [...DUCTED, place("WC-1", "cap", "R")]],
    ["it has a diffuser that isn't connected yet", [...DUCTED, EXHAUST, place("SD-R", "diffuser", "R", { airflow: 100 })]],
    ["the unit's link names it", [...DUCTED, EXHAUST, supplies("rtu-1", "R")]],
    ["the unit has no diffusers anywhere", [...UNIT, EXHAUST]],
    ["its only linked diffuser is outside every room", [...UNIT, EXHAUST, place("SD-X", "diffuser", 40), supplies("rtu-1", "sd-x")]],
  ])("does when %s", (_why, parts) => {
    const got = compile(...parts);
    expect(got.unit()?.zoneNames).toEqual([zoneOf("A"), zoneOf("B"), zoneOf("R")]);
    expect(got.unit()?.exhaustOnlyZoneNames).toBeUndefined();
    expect(got.unit()?.terminals?.find((t) => t.zoneName === zoneOf("R"))?.withoutDiffuser).toBe(true);
    expect(got.said).toEqual([]);
    expect(got.naming("ZoneControl:Thermostat")).toEqual(["A", "B", "R"]);
  });

  it("does with a diffuser of the unit's own", () => {
    const got = compile(...DUCTED, EXHAUST, place("SD-R", "diffuser", "R", { airflow: 100 }), supplies("rtu-1", "sd-r"));
    expect(got.unit()?.terminals?.find((t) => t.zoneName === zoneOf("R"))).toMatchObject({ airflow: { source: "design_data" } });
    expect(got.unit()?.terminals?.some((t) => t.withoutDiffuser)).toBe(false);
  });

  it("says the unit reaches no diffuser there when it shares out the airflow left", () => {
    const row = compile(...DUCTED).unit()?.terminals?.find((t) => t.zoneName === zoneOf("R"));
    expect(row?.airflow).toMatchObject({ source: "assumed", detail: expect.stringMatching(/^100 cfm.*the unit reaches no supply diffuser in it$/) });
  });
});

/** RTU-1's offices and diffusers on L2, and the restroom on L1 with its exhaust grille. */
function twoLevels(...more: BimElement[]): ModelState {
  const seed = compile(...DUCTED, EXHAUST, ...more).model;
  const upper = id("L2");
  const upstairs = new Set(["A", "B", "sd-a", "sd-b"]);
  return { ...seed, elements: {
    ...Object.fromEntries(Object.values(seed.elements).map((e) => [e.id, upstairs.has(e.id) ? { ...e, levelId: upper } : e])),
    [upper]: { ...core, id: upper, kind: "level", name: "L2", elevationMm: 3200, buildingStory: true } as BimElement,
  } };
}

it("keeps an exhaust-only room unconditioned when all supply diffusers are on another level", () => {
  const model = twoLevels();
  for (const scope of [{}, { levelId: id("L1") }]) {
    const out = compileModelToEpJson(model, { hvacMode: "auto", ...scope });
    const doc = out.epJson as Doc;
    const unit = out.hvacTopology?.equipment.find((e) => e.equipmentMark === "RTU-1");
    expect(doc.Zone?.[zoneOf("R")]).toBeDefined();
    expect(out.hvacTopology?.zoneEquipments.find((z) => z.zoneName === zoneOf("R"))?.equipmentKind).toBe("exhaust_only");
    expect(unit?.exhaustOnlyZoneNames).toEqual([zoneOf("R")]);
    expect(doc.SimulationControl?.["SimulationControl 1"]?.do_zone_sizing_calculation).toBe(scope.levelId ? "No" : "Yes");
    expect(unit?.zoneNames).toEqual(scope.levelId ? [] : [zoneOf("A"), zoneOf("B")]);
    expect(unit?.zoneSupplyM3PerS?.[zoneOf("R")]).toBeUndefined();
    for (const kind of ["ZoneHVAC:EquipmentConnections", "ZoneControl:Thermostat", "Sizing:Zone", "ZoneHVAC:IdealLoadsAirSystem"]) {
      expect(JSON.stringify(doc[kind] ?? {})).not.toContain(zoneOf("R"));
    }
  }
});

it("reads the same rooms on one level when the unit is on another", () => {
  const model = twoLevels();
  const moved = { ...model, elements: { ...model.elements, [id("rtu-1")]: { ...model.elements[id("rtu-1")]!, levelId: id("L2") } } } as ModelState;
  const out = compileModelToEpJson(moved, { hvacMode: "auto", levelId: id("L1") });
  expect(out.hvacTopology?.zoneEquipments.find((z) => z.zoneName === zoneOf("R"))?.equipmentKind).toBe("exhaust_only");
  expect(out.warnings[0]).toMatch(/^R Restroom has an exhaust grille and no supply diffuser from RTU-1/);
});

it("keeps the supply another unit gives the room, on either export", () => {
  const model = twoLevels(place("RTU-2", "unit", 45), place("SD-R", "diffuser", "R", { airflow: 1000 }), supplies("rtu-2", "sd-r"));
  for (const scope of [{}, { levelId: id("L1") }]) {
    const out = compileModelToEpJson(model, { hvacMode: "auto", ...scope });
    const row = (mark: string) => out.hvacTopology?.equipment.find((e) => e.equipmentMark === mark);
    expect(row("RTU-1")?.exhaustOnlyZoneNames).toEqual([zoneOf("R")]);
    expect(row("RTU-2")?.zoneNames).toEqual([zoneOf("R")]);
    expect(out.warnings[0]).toMatch(/Other equipment there is still simulated/);
  }
});

it("leaves the export of a level with no rooms as it was", () => {
  const model = twoLevels();
  const empty = { ...model, elements: { ...model.elements, [id("L3")]: { ...model.elements[id("L2")]!, id: id("L3"), name: "L3", elevationMm: 6400 } } } as ModelState;
  const doc = compileModelToEpJson(empty, { hvacMode: "auto", levelId: id("L3") }).epJson as Doc;
  expect(doc.SimulationControl?.["SimulationControl 1"]?.do_zone_sizing_calculation).toBe("Yes");
});
