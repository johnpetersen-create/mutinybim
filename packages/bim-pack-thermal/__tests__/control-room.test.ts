// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Which room runs a rooftop unit that serves several: the thermostat or room
 * temperature sensor whose control links lead to the unit, then an unlinked
 * thermostat, then the rooms' loads and areas. Three made-up rooms, one unit.
 */
import { asElementId, type BimElement, type ElementId, type ModelState, type PartSection, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { compileModelToEpJson, readVentilationControl } from "../src";

const core = { version: 1, authoredRev: {} };
const id = (s: string): ElementId => asElementId(s);
const M = 1000;
const room = (name: string, x0: number, x1: number): BimElement => ({
  ...core, id: id(name), kind: "space", number: name, name: "Room", levelId: id("L1"), origin: { kind: "drawn" }, ceilingHeightMm: 2700, values: {},
  bounds: { kind: "outline", outline: [{ x: x0 * M, y: 0 }, { x: x1 * M, y: 0 }, { x: x1 * M, y: 5 * M }, { x: x0 * M, y: 5 * M }] },
}) as BimElement;

const section = (name: string, role: PartSection["role"], params?: PartSection["params"]): PartSection => ({ id: name, name, role, order: 0, ...(params ? { params } : {}) });
const type = (name: string, over: Partial<PartTypeDefinition>): BimElement => ({
  ...core, id: id(`t-${name}`), kind: "part_type",
  definition: { familyName: name, typeName: "Sample", category: "mechanical_equipment", typeParams: [], typeValues: {}, instanceParams: [], connectors: [], geometry: [], symbol: [], tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "1" }, ...over },
}) as BimElement;
const duct = (name: string, systemKind: string): PartTypeDefinition["connectors"][number] => ({ id: name, label: name, domain: "duct", systemKind, shape: "round", diameter: 250, position: [0, 0, 0], direction: [0, 0, 1] });
const TYPES = [
  type("unit", {
    familyName: "Rooftop unit", connectors: [duct("sa", "supply_air")],
    typeValues: { heating_type: "electric_resistance", cooling_capacity_btuh: 60_000, heating_capacity_btuh: 50_000, supply_airflow_cfm: 2000, eer2: 11 },
    sections: [section("cooling", "cooling_coil", { medium: "dx" }), section("return_temp", "sensor", { sensor_kind: "temperature" }), section("controller", "controls")],
  }),
  type("sensor", { familyName: "Wall module", sections: [section("room", "sensor", { sensor_kind: "temperature" })] }),
  type("combined", { familyName: "Wall module", sections: [section("room", "sensor", { zone_temperature: true, zone_co2: true })] }),
  type("co2", { familyName: "Wall module", sections: [section("room", "sensor", { sensor_kind: "co2" })] }),
  type("duct-sensor", { familyName: "Probe", connectors: [duct("in", "supply_air")], sections: [section("air", "sensor", { sensor_kind: "temperature" })] }),
  type("duct-thermostat", { familyName: "Duct thermostat", connectors: [duct("in", "supply_air")], sections: [section("air", "sensor", { sensor_kind: "temperature" })] }),
  type("thermostat", { familyName: "Wall thermostat" }),
  type("panel", { familyName: "Control panel", sections: [section("ddc", "controls")] }),
  type("plain-panel", { familyName: "Control panel", category: "electrical_equipment" }),
  type("heater", { familyName: "Radiant panel", category: "electrical_equipment" }),
  type("unit-heater", { familyName: "Electric heater with thermostat", sections: [section("coil", "heating_coil", { medium: "electric" }), section("controller", "controls")] }),
];

const IN_ROOM = { A: 3, B: 8, C: 11 } as const;
/** A is 30 m², B 20 m² and C 10 m². */
const place = (mark: string, typeName: string, at: keyof typeof IN_ROOM | number): BimElement => ({
  ...core, id: id(mark.toLowerCase()), kind: "part", typeId: id(`t-${typeName}`), levelId: id("L1"), position: { x: (typeof at === "number" ? at : IN_ROOM[at]) * M, y: 2500 }, offsetMm: 0, rotationDeg: 0, mark, values: {},
}) as BimElement;
/** As `controls.link({ controller, devices })` writes it. */
const link = (controller: string, ...devices: string[]): BimElement => ({
  ...core, id: id(`wire-${controller}-${devices.join("-")}`), kind: "service_link", trade: "mechanical", adapter: "controls", role: "branch",
  source: { elementId: id(controller), port: "controls", positions: [] }, members: devices.map((d) => ({ elementId: id(d), connector: "controls" })), description: "", design: { mechanical: { kind: "control" } },
}) as BimElement;
/** A sensor's own signal to a controller, as `mechanical.linkSystems` writes it. */
const signal = (from: string, to: string): BimElement => ({ ...link(from, to), adapter: "mechanical", design: { mechanical: { kind: "signal" } } }) as BimElement;
const load = (space: string, watts: number): BimElement => ({ ...core, id: id(`load-${space}`), kind: "load_point", anchor: { kind: "space", id: id(space) }, basis: "manual", source: { kind: "manual" }, serves: [], values: { custom: [{ name: "hvac.cooling_total", value: watts, unit: "W", add: "sum" }] } }) as unknown as BimElement;

const model = (...extra: BimElement[]): ModelState => {
  const all = [
    { ...core, id: id("L1"), kind: "level", name: "L1", elevationMm: 0, buildingStory: true } as BimElement,
    room("A", 0, 6), room("B", 6, 10), room("C", 10, 12), ...TYPES, place("RTU-1", "unit", 40),
    { ...core, id: id("z"), kind: "zone", name: "RTU-1", purpose: "thermal", spaceIds: ["A", "B", "C"].map(id), bounds: { kind: "spaces", spaceIds: ["A", "B", "C"].map(id) }, servedBy: id("rtu-1") } as BimElement,
    ...extra,
  ];
  return { modelId: "control-room", revision: 1, connections: [], elements: Object.fromEntries(all.map((e) => [e.id, e])) } as unknown as ModelState;
};

function control(...extra: BimElement[]) {
  const compiled = compileModelToEpJson(model(...extra), { hvacMode: "auto" });
  const unit = compiled.hvacTopology?.equipment.find((e) => e.equipmentMark === "RTU-1");
  if (!unit?.controlZone) throw new Error(`RTU-1 has no control zone: ${unit?.unmapped}`);
  const objects = compiled.epJson as Record<string, Record<string, Record<string, unknown>> | undefined>;
  // The document and everything that reports the room take it from one choice.
  expect(Object.values(objects["AirLoopHVAC:UnitarySystem"] ?? {}).map((u) => u.controlling_zone_or_thermostat_location)).toEqual([unit.controlZone]);
  expect(compiled.hvacReport.find((s) => s.equipmentMark === "RTU-1")?.controlZoneName).toBe(unit.controlZone);
  return { room: unit.controlZone.replace(/^Zone_(\w).*/, "$1"), basis: unit.controlZoneBasis, detail: unit.controlZoneDetail, watched: compiled.watchedElementIds as readonly string[] };
}

describe("the room that runs a unit serving several", () => {
  it("is the one with a room temperature sensor on the unit's own controller, whatever its type is called", () => {
    const got = control(place("TS-1", "sensor", "C"), link("rtu-1", "ts-1"));
    expect(got).toMatchObject({ room: "C", basis: "thermostat", detail: "room temperature sensor TS-1 is linked to it" });
    expect(got.watched).toEqual(expect.arrayContaining(["ts-1", "wire-rtu-1-ts-1"]));
  });

  it.each([
    ["the sensor's own signal runs to the unit", [place("TS-1", "sensor", "C"), signal("ts-1", "rtu-1")], "room temperature sensor TS-1 is linked to it"],
    ["a combined room sensor is linked", [place("TS-1", "combined", "C"), link("rtu-1", "ts-1")], "room temperature sensor TS-1 is linked to it"],
    ["the thermostat is the controller", [place("T-1", "thermostat", "C"), link("t-1", "rtu-1")], "thermostat T-1 is linked to it"],
    ["a remote sensor reports to the unit's thermostat outside its rooms", [place("T-1", "thermostat", 30), place("TS-1", "sensor", "C"), link("t-1", "ts-1", "rtu-1")], "room temperature sensor TS-1 is linked to it through T-1"],
    ["a panel runs the unit and reads the sensor", [place("CP-1", "panel", 30), place("TS-1", "sensor", "C"), signal("ts-1", "cp-1"), link("cp-1", "rtu-1")], "room temperature sensor TS-1 is linked to it through CP-1"],
    ["a panel without sections does", [place("CP-1", "plain-panel", 30), place("TS-1", "sensor", "C"), link("cp-1", "rtu-1", "ts-1")], "room temperature sensor TS-1 is linked to it through CP-1"],
    ["one panel runs the unit and a heater", [place("CP-1", "panel", 30), place("EH-1", "heater", "C"), place("TS-1", "sensor", "C"), link("cp-1", "eh-1", "rtu-1", "ts-1")], "room temperature sensor TS-1 is linked to it through CP-1"],
  ])("follows the link when %s", (_what, parts, detail) => {
    expect(control(...(parts as BimElement[]))).toMatchObject({ room: "C", basis: "thermostat", detail });
  });

  it.each([
    ["the thermostat's link", [link("t-1", "eh-1")]],
    ["the heater's link", [link("eh-1", "t-1")]],
    ["a panel of its own", [place("CP-1", "panel", 30), link("cp-1", "t-1", "eh-1")]],
    ["the heater, which the unit's controller also starts", [link("eh-1", "t-1"), link("rtu-1", "eh-1")]],
  ])("is not the room of a thermostat that runs a heater by %s", (_what, wires) => {
    for (const heater of ["heater", "unit-heater"]) {
      const got = control(place("T-1", "thermostat", "C"), place("EH-1", heater, "C"), ...(wires as BimElement[]));
      expect(got).toMatchObject({ room: "A", basis: "largest_floor_area", detail: "largest floor area (30 m²); thermostat T-1 is in its rooms but not linked to it; not every room has a design cooling load" });
      // Moving that link to the unit would change the answer.
      expect(got.watched).toEqual(expect.arrayContaining(["t-1", ...(wires as BimElement[]).map((w) => w.id as string)]));
    }
  });

  it("uses a planned thermostat's room hint until it is placed, never its placeholder coordinates", () => {
    const placed = place("T-1", "thermostat", "B");
    const wire = link("rtu-1", "t-1");
    const planned = { ...placed, planned: { spaceHint: id("C") } };
    expect(control(planned, wire)).toMatchObject({ room: "C", basis: "thermostat", detail: expect.stringContaining("planned, room assigned") });
    expect(control(planned)).toMatchObject({ room: "C", basis: "thermostat", detail: expect.stringContaining("assigned to it") });
    expect(control(placed, wire).detail).not.toContain("planned");
    expect(control(placed, wire)).toMatchObject({ room: "B", basis: "thermostat" });
  });

  it("falls back to room area when a planned sensor has no usable room hint", () => {
    const sensor = place("TS-1", "sensor", "B");
    const wire = link("rtu-1", "ts-1");
    for (const planned of [{ levelHint: id("L1") }, { spaceHint: id("missing") }]) {
      const unplaced = { ...sensor, planned };
      expect(control(unplaced, wire)).toMatchObject({ room: "A", basis: "largest_floor_area" });
    }
  });

  it("puts the unit's own sensor before one that shares a panel with it, and before an unlinked thermostat", () => {
    const got = control(place("CP-1", "panel", 30), place("TS-1", "sensor", "A"), place("TS-2", "sensor", "C"), place("T-1", "thermostat", "B"), link("cp-1", "rtu-1", "ts-1"), link("rtu-1", "ts-2"));
    expect(got).toMatchObject({ room: "C", detail: "room temperature sensor TS-2 is linked to it" });
  });

  it("does not follow another sensor on the same panel to what that one runs", () => {
    const got = control(place("CP-1", "panel", 30), place("T-1", "thermostat", "C"), place("TS-2", "sensor", "B"), place("EH-1", "heater", "B"), link("cp-1", "t-1", "ts-2"), link("ts-2", "eh-1"));
    // The panel runs nothing yet, so T-1 is still a lone thermostat.
    expect(got).toMatchObject({ room: "C", basis: "thermostat", detail: "thermostat T-1 is in it" });
  });

  it("chooses among the rooms with linked sensors only: the largest load there, then the largest area", () => {
    const sensors = [place("TS-1", "sensor", "B"), place("TS-2", "sensor", "C"), link("rtu-1", "ts-1", "ts-2")];
    expect(control(...sensors, load("A", 9000), load("B", 1000), load("C", 2500))).toMatchObject({
      room: "C", basis: "largest_design_cooling_load", detail: "largest design cooling load of the 2 rooms with linked sensors (TS-1, TS-2) (2,500 W from its load points)",
    });
    // Room A's missing load doesn't matter: it has no linked sensor.
    expect(control(...sensors, load("B", 1000), load("C", 2500))).toMatchObject({ room: "C", basis: "largest_design_cooling_load" });
    expect(control(...sensors)).toMatchObject({
      room: "B", basis: "largest_floor_area", detail: "largest floor area of the 2 rooms with linked sensors (TS-1, TS-2) (20 m²); not every room has a design cooling load",
    });
    expect(control(place("TS-1", "sensor", "C"), place("TS-2", "sensor", 11.5), link("rtu-1", "ts-1", "ts-2"), load("A", 9000), load("B", 1000), load("C", 2500))).toMatchObject({
      room: "C", basis: "thermostat", detail: "room temperature sensors TS-1, TS-2 are linked to it",
    });
  });

  it("breaks a tie on load by floor area, not by name", () => {
    const equal = [load("A", 2000), load("B", 2000), load("C", 2000)];
    const swapped = [room("A", 10, 12), room("C", 0, 6)];
    const sensors = [place("TS-1", "sensor", 11), place("TS-2", "sensor", 3)];
    // Room A is now 10 m² and room C 30 m².
    expect(control(...swapped, ...sensors, link("rtu-1", "ts-1", "ts-2"), ...equal)).toMatchObject({ room: "C", basis: "largest_design_cooling_load" });
    expect(control(...swapped, ...equal)).toMatchObject({ room: "C", basis: "largest_design_cooling_load" });
  });

  it("does not take an airflow link for control wiring", () => {
    const flow = (from: string, to: string, kind?: string): BimElement => ({ ...signal(from, to), design: { mechanical: kind ? { kind } : {} } }) as BimElement;
    for (const kind of ["flow", "return", "bypass"]) {
      // It neither ties the sensor to other equipment nor to this unit.
      expect(control(place("TS-1", "sensor", "C"), place("EH-1", "unit-heater", "C"), flow("ts-1", "eh-1", kind))).toMatchObject({ room: "C", detail: "room temperature sensor TS-1 is in it" });
      expect(control(place("TS-1", "sensor", "C"), flow("ts-1", "rtu-1", kind))).toMatchObject({ room: "C", detail: "room temperature sensor TS-1 is in it" });
    }
    // An older link that doesn't say what it is still counts.
    expect(control(place("TS-1", "sensor", "C"), flow("ts-1", "rtu-1"))).toMatchObject({ room: "C", detail: "room temperature sensor TS-1 is linked to it" });
  });

  it("still takes a lone unlinked thermostat, then a lone unlinked sensor, and guesses between none", () => {
    expect(control(place("T-1", "thermostat", "C"), place("TS-1", "sensor", "B"))).toMatchObject({ room: "C", basis: "thermostat", detail: "thermostat T-1 is in it" });
    expect(control(place("TS-1", "sensor", "B"))).toMatchObject({ room: "B", basis: "thermostat", detail: "room temperature sensor TS-1 is in it" });
    expect(control(place("T-1", "thermostat", "B"), place("T-2", "thermostat", "C"), load("A", 1000), load("B", 4000), load("C", 2500))).toMatchObject({
      room: "B", basis: "largest_design_cooling_load", detail: "largest design cooling load (4,000 W from its load points); thermostats T-1, T-2 are in its rooms but not linked to it",
    });
    // With the heater's own thermostat set aside, one is left.
    expect(control(place("T-1", "thermostat", "B"), place("T-2", "thermostat", "C"), place("EH-1", "heater", "B"), link("t-1", "eh-1"))).toMatchObject({ room: "C", detail: "thermostat T-2 is in it" });
  });

  it("takes no other device for a room temperature sensor", () => {
    for (const device of ["co2", "duct-sensor", "duct-thermostat", "unit-heater"]) {
      expect(control(place("X-1", device, "C"), link("rtu-1", "x-1"))).toMatchObject({ room: "A", basis: "largest_floor_area", detail: "largest floor area (30 m²); no thermostat or room temperature sensor modelled in its rooms; not every room has a design cooling load" });
    }
  });

  it("reads a room CO2 sensor by the same rule", () => {
    const rooms = ["A", "B", "C"].map(id);
    const stated = (...extra: BimElement[]) => {
      const reading = readVentilationControl(model(...extra).elements, id("rtu-1"), rooms);
      return "stated" in reading ? reading.stated.from : reading.problems.join(" ");
    };
    for (const device of ["co2", "combined"]) expect(stated(place("ZS-1", device, "B"))).toBe("it has a CO2 sensor, but no CO2 settings");
    expect(stated(place("ZS-1", "sensor", "B"))).toBe("no CO2 control is stated");
  });
});
