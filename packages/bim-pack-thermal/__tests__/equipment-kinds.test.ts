// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * What the energy export reads each placed part as. A curb, a flexible
 * connector or a drain pan is named after the unit it belongs to. What a part
 * is comes from its data: a name only tells apart parts that condition or move
 * air or water, and a part whose own type name is the equipment. Made-up parts
 * in one room.
 */
import { asElementId, type BimElement, type ModelState, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { compileModelToEpJson } from "../src";

const core = { version: 1, authoredRev: {} };
const id = asElementId;
const BASE = [
  { ...core, id: id("L1"), kind: "level", name: "L1", elevationMm: 0, buildingStory: true },
  { ...core, id: id("R1"), kind: "space", number: "1", name: "Room", levelId: id("L1"), origin: { kind: "drawn" }, ceilingHeightMm: 2700, values: {}, bounds: { kind: "outline", outline: [{ x: 0, y: 0 }, { x: 8000, y: 0 }, { x: 8000, y: 5000 }, { x: 0, y: 5000 }] } },
] as unknown as BimElement[];

type Connector = PartTypeDefinition["connectors"][number];
type Direction = Connector["flowDirection"];
const port = (name: string, systemKind: string, flowDirection?: Direction, domain = "duct"): Connector => ({
  id: name, label: name, domain, systemKind, shape: "round", diameter: 250, position: [0, 0, 0], direction: [0, 0, 1], ...(flowDirection ? { flowDirection } : {}),
}) as Connector;
const section = (role: string, params?: Record<string, number>) => ({ id: role, name: role, role, ...(params ? { params } : {}) });
/** A part of its own type, standing outside the room. */
const part = (mark: string, familyName: string, over: Partial<PartTypeDefinition> = {}, x = 20): BimElement[] => [
  { ...core, id: id(`type:${mark}`), kind: "part_type", definition: { familyName, typeName: "Made up", category: "mechanical_equipment", typeParams: [], typeValues: {}, instanceParams: [], connectors: [], geometry: [], symbol: [], tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "1" }, ...over } },
  { ...core, id: id(mark), kind: "part", typeId: id(`type:${mark}`), levelId: id("L1"), position: { x: x * 1000, y: 2500 }, offsetMm: 0, rotationDeg: 0, mark, values: {} },
] as unknown as BimElement[];
const zone = (servedBy: string): BimElement => ({ ...core, id: id(`z-${servedBy}`), kind: "zone", name: servedBy, purpose: "thermal", spaceIds: [id("R1")], servedBy: id(servedBy) }) as BimElement;

function compile(...elements: BimElement[]) {
  const model = { modelId: "equipment-kinds", revision: 1, connections: [], elements: Object.fromEntries([...BASE, ...elements].map((e) => [e.id, e])) } as unknown as ModelState;
  const { hvacTopology, warnings, epJson } = compileModelToEpJson(model, { hvacMode: "auto" });
  const equipment = hvacTopology?.equipment ?? [];
  return { warnings, epJson, equipment, plant: warnings.filter((w) => /PlantLoop/.test(w)), units: equipment.filter((e) => e.kind !== "other").map((e) => `${e.equipmentMark} ${e.kind}`) };
}

const UNIT = { connectors: [port("sa", "supply_air", "out"), port("ra", "return_air", "in")], typeValues: { heating_type: "gas", cooling_capacity_btuh: 60_000 } };
/** A curve by the name of what it gives. */
const curve = (name: string, dependentVar = name): PartTypeDefinition["curves"] => ({ [name]: { kind: "cubic", independentVar: "flow_fraction", dependentVar, coefficients: [0.04, 0.16, 0.1, 0.7] } });
const EXHAUST = { connectors: [port("in", "exhaust_air", "in"), port("out", "exhaust_air", "out")], sections: [section("fan")], typeValues: { motor_hp: 0.25 } };
const THROUGH = [port("top", "supply_air", "in"), port("bottom", "supply_air", "out")];

const NO_DATA = "nothing in its data says it heats, cools or moves air or water. If it is a unit, give its type ratings with PartBuilder.hvacRatings, or set the zone's servedBy";

describe("what the energy export reads a part as", () => {
  it("counts two units and none of their curbs, whatever the curb is filed as", () => {
    const { equipment, units, warnings } = compile(
      ...part("RTU-1", "Packaged unit", UNIT), ...part("RTU-2", "Packaged unit", UNIT),
      ...part("CURB RTU-1", "Roof curb"), ...part("CURB RTU-2", "Roof curb", { category: "generic" }), ...part("BASE", "Rooftop unit curb base"),
    );
    expect(units).toEqual(["RTU-1 rtu", "RTU-2 rtu"]);
    // Each is listed with why, in one warning.
    expect(equipment.filter((e) => e.kind === "other").map((e) => [e.equipmentMark, e.unmapped])).toEqual(["BASE", "CURB RTU-1", "CURB RTU-2"].map((mark) => [mark, NO_DATA]));
    expect(warnings.filter((w) => /CURB|BASE/.test(w))).toEqual([`3 parts are not read as an HVAC unit (BASE, CURB RTU-1, CURB RTU-2): ${NO_DATA}.`]);
  });

  it("lists a part marked RTU-1 whose data says nothing, with how to make it a unit", () => {
    const { equipment, warnings } = compile(...part("RTU-1", "Model 60"));
    expect(equipment).toEqual([{ equipmentId: "RTU-1", equipmentMark: "RTU-1", kind: "other", zoneNames: [], unmapped: NO_DATA }]);
    expect(warnings).toContain(`1 part is not read as an HVAC unit (RTU-1): ${NO_DATA}.`);
  });

  it("does not list a duct or pipe accessory that only shares a unit's name, or a part that doesn't", () => {
    expect(compile(...part("RTU-1 HANGER", "Duct hanger", { category: "duct_accessory" }), ...part("BOILER VALVE", "Ball valve", { category: "pipe_accessory" }), ...part("X-1", "Shelf")).equipment).toEqual([]);
  });

  it("does not let a curb stand in for the unit on it", () => {
    // In the room, or the only thing that could be an air handler: a part with no data used to condition the room.
    expect(compile(...part("CURB RTU-1", "Roof curb", {}, 4)).epJson.AirLoopHVAC).toBeUndefined();
    expect(compile(...part("PTAC-1", "Packaged terminal unit wall sleeve", {}, 4)).units).toEqual([]);
  });

  it.each([
    ["a flexible connector", "Flexible connector", { category: "duct_accessory", connectors: THROUGH }],
    ["one with no flow directions", "Flexible connector", { connectors: [port("a", "supply_air"), port("b", "supply_air")] }],
    ["a curb the ducts drop through", "Roof curb", { connectors: [...THROUGH, port("ra-in", "return_air", "in"), port("ra-out", "return_air", "out")] }],
    ["a duct piece that states an airflow", "Duct silencer", { connectors: THROUGH, typeValues: { supply_airflow_cfm: 2000 } }],
  ] as [string, string, Partial<PartTypeDefinition>][])("lists %s named after its unit as a part that only carries air, with why", (_what, family, over) => {
    const { equipment, units, warnings } = compile(...part("RTU-1", "Packaged unit", UNIT), ...part("RTU-1 FC", family, over));
    expect(units).toEqual(["RTU-1 rtu"]);
    expect(equipment.find((e) => e.equipmentMark === "RTU-1 FC")).toMatchObject({ kind: "other", zoneNames: [], unmapped: expect.stringMatching(/only carries air another unit moves.*PartBuilder\.hvacRatings/) });
    expect(warnings.filter((w) => w.includes("RTU-1 FC"))).toEqual([expect.stringMatching(/^1 part is not read as an HVAC unit \(RTU-1 FC\): /)]);
  });

  it("reads an unnamed plenum box as no air handler, and says so", () => {
    expect(compile(...part("PB-1", "Plenum box", { connectors: THROUGH })).equipment).toEqual([expect.objectContaining({ kind: "other", unmapped: expect.stringContaining("only carries air another unit moves") })]);
  });

  it.each([
    ["no curve", undefined], ["a fan power curve", curve("power_fraction")], ["a curve of another name", curve("pressure")],
  ])("does not read a rooftop exhaust fan with %s as a rooftop unit", (_what, curves) => {
    // In the room, and the only equipment there is.
    const { equipment, epJson } = compile(...part("EF-1", "Rooftop exhaust fan", { ...EXHAUST, ...(curves ? { curves } : {}) }, 4));
    expect(equipment).toEqual([expect.objectContaining({ kind: "other", zoneNames: [], unmapped: expect.stringContaining("only exhaust or relief air") })]);
    expect(epJson.AirLoopHVAC).toBeUndefined();
  });

  it.each([
    ["a cooling rating", { typeValues: { cooling_tons: 5 } }],
    ["a cooling curve", { curves: curve("cap_ft", "cap_ratio") }],
  ] as [string, Partial<PartTypeDefinition>][])("still reads a unit from an exhaust-only part with %s", (_what, over) => {
    expect(compile(...part("RTU-1", "Model 60", { ...EXHAUST, ...over })).units).toEqual(["RTU-1 rtu"]);
  });

  it.each([
    ["a capacity curve", curve("cap_ft", "cap_ratio")],
    ["a published capacity table", curve("cooling_total_capacity_stage_1", "gross_total_cooling_capacity")],
    ["a curve whose output is the efficiency", curve("part_load", "eir_f_plr")],
    ["a curve kept in the library", { heating_eir_ft: "firm:heat_pump" }],
  ] as [string, PartTypeDefinition["curves"]][])("still reads a unit from %s alone", (_what, curves) => {
    expect(compile(...part("RTU-1", "Model 60", { curves })).units).toEqual(["RTU-1 rtu"]);
  });

  it("does not read a unit from a fan curve alone, and says so", () => {
    const curves = curve("power_fraction");
    for (const connectors of [[], THROUGH]) {
      const { equipment, warnings } = compile(...part("RTU-1", "Model 60", { curves, connectors }));
      expect(equipment).toEqual([expect.objectContaining({ kind: "other", zoneNames: [], unmapped: expect.stringMatching(/curve that isn't read as heating or cooling, such as a fan power curve.*PartBuilder\.hvacRatings.*servedBy/) })]);
      expect(warnings.filter((w) => w.includes("RTU-1"))).toHaveLength(1);
    }
    // With a supply connection, a fan section or an airflow it is a unit, as without the curve.
    for (const over of [{ connectors: [port("sa", "supply_air", "out")] }, { sections: [section("fan")] }, { typeValues: { supply_cfm: 2000 } }]) {
      expect(compile(...part("RTU-1", "Model 60", { curves, ...over })).units).toEqual(["RTU-1 rtu"]);
    }
  });

  it("reads a diffuser named after its unit as a diffuser", () => {
    expect(compile(...part("RTU-1 SD-1", "Supply diffuser", { category: "air_terminal", connectors: [port("neck", "supply_air", "in")], typeValues: { airflow: 200 } })).equipment).toEqual([]);
  });

  it.each([
    ["CH-1", "Chiller pad"], ["B-1", "Boiler flue"], ["CT-1", "Cooling tower support steel"], ["TK-1", "Buffer tank saddle"], ["P-1", "Pump base"],
    ["FCU-1", "FCU drain pan"], ["VAV-1", "VAV box hanger"], ["ERV-1", "ERV wall sleeve"], ["DH-1", "Dehumidifier stand"], ["HP-1", "Heat pump pad"], ["AHU-1", "Air handler housekeeping pad"],
    ["RTU-9", "Curb, rooftop unit"], ["AHU-9", "Vibration isolator for air handler"],
    ["RTU-8", "RTU - Curb"], ["RTU-7", "RTU, roof curb"], ["RTU-6", "Rooftop unit – 14 in. curb adapter"], ["B-2", "Boiler, flue"], ["FCU-2", "Fan coil, 2 ton, drain pan"],
  ])("reads %s, a %s, as no equipment", (mark, family) => {
    // The hydronic fan coil asks for plant. Without a chiller, boiler or pump in the model it is made up, and said to be.
    const plain = compile(...part("FC", "Fan coil unit", {}, 4)), withPart = compile(...part("FC", "Fan coil unit", {}, 4), ...part(mark, family));
    expect(withPart.units).toEqual(["FC fcu"]);
    expect(withPart.plant).toEqual(plain.plant);
    expect(withPart.epJson).toEqual(plain.epJson);
  });

  it.each([
    ["data under a plain name", "RTU-1", "Model 60", UNIT, "rtu"],
    ["a supply connection alone", "RTU-1", "Model 60", { connectors: [port("sa", "supply_air")] }, "rtu"],
    ["ratings alone", "AHU-1", "Model 60", { typeValues: { cooling_tons: 5 } }, "ahu"],
    ["a coil section", "RTU-1", "Model 60", { sections: [section("cooling_coil")] }, "rtu"],
    ["a type name that is the unit", "X", "Rooftop unit", {}, "rtu"],
    ["its size after its name", "X", "Fan coil, 2 ton", {}, "fcu"],
    ["a curb it comes with", "X", "Rooftop unit, with curb", {}, "rtu"],
    ["how it is mounted", "X", "Rooftop unit - curb mounted", {}, "rtu"],
    ["a type name with a status and a slash", "X", "(N) Gas/electric rooftop unit w/ curb", {}, "rtu"],
    ["a heat recovery core", "ERV-1", "Model 60", { sections: [section("heat_recovery", { sensible_effectiveness: 0.7 })] }, "doas"],
    ["a unit in a boiler room", "RTU-1 BOILER ROOM", "Rooftop unit", UNIT, "rtu"],
  ] as [string, string, string, Partial<PartTypeDefinition>, string][])("still reads a unit from %s", (_what, mark, family, over, kind) => {
    expect(compile(...part(mark, family, over)).units).toEqual([`${mark} ${kind}`]);
  });

  it("reads a part with no data as the unit it is marked as when a zone is served by it", () => {
    expect(compile(...part("RTU-1", "Model 60")).units).toEqual([]);
    expect(compile(...part("RTU-1", "Model 60"), zone("RTU-1")).units).toEqual(["RTU-1 rtu"]);
  });

  it.each(
    ["VAV terminal unit, single duct", "VAV_terminal_unit", "VAV_reheat_box", "Variable_Air_Volume_Reheat_Box"].flatMap((family) =>
      [
        ...["VAV-1", "AHU-1 VAV-1", "RTU-1 VAV-1", "AHU-1_VAV-1", "RTU-1_VAV-1"].map((mark) => ({ family, mark, parent: "AHU-1" })),
        { family, mark: "RTU-1 VAV-1", parent: "RTU-1" },
      ],
    ),
  )("keeps $family marked $mark on its parent loop $parent", ({ family, mark, parent }) => {
    const rooftop = parent === "RTU-1";
    const link = {
      ...core, id: id("link"), kind: "service_link", trade: "mechanical", adapter: "mechanical", role: "branch",
      source: { elementId: id(parent), positions: [] }, members: [{ elementId: id("box") }], description: "Supply air",
    } as unknown as BimElement;
    const box = part("box", family, { connectors: THROUGH, typeValues: { heater_kw: 3 } }, 4);
    const result = compile(
      ...part(parent, rooftop ? "Packaged rooftop unit" : "Air handler", UNIT),
      ...box.map((e) => e.kind === "part" ? { ...e, mark } : e),
      link,
    );
    expect(result.units).toEqual([rooftop ? "RTU-1 rtu" : "AHU-1 ahu"]);
    expect(Object.keys(result.epJson["AirTerminal:SingleDuct:VAV:Reheat"] ?? {})).toHaveLength(1);
  });

  it("keeps a VAV air handler with a return inlet and a supply outlet", () => {
    expect(compile(...part("AHU-1", "VAV air handling unit", UNIT)).units).toEqual(["AHU-1 ahu"]);
  });

  it("keeps an inline pump and a VAV box, which pass the same stream in and out", () => {
    const pump = part("P-1", "Inline pump", { connectors: [port("in", "chilled_water", "in", "pipe"), port("out", "chilled_water", "out", "pipe")], typeValues: { motor_efficiency: 0.5 } });
    const plant = compile(...part("CH-1", "Air-cooled chiller"), ...part("FC", "Fan coil unit", {}, 4), ...pump);
    expect(plant.epJson["Pump:VariableSpeed"]).toMatchObject({ CHW_PlantLoop_Pump: { motor_efficiency: 0.5 } });
    const link = { ...core, id: id("link"), kind: "service_link", trade: "mechanical", adapter: "mechanical", role: "branch", source: { elementId: id("AHU-1"), positions: [] }, members: [{ elementId: id("VAV-1") }], description: "Supply air" } as unknown as BimElement;
    const boxes = (family: string) => compile(...part("AHU-1", "Air handler", { ...UNIT, typeValues: { ...UNIT.typeValues, cooling_tons: 5 } }), ...part("VAV-1", family, { connectors: THROUGH }, 4), link);
    expect(Object.keys(boxes("Single duct terminal").epJson["AirTerminal:SingleDuct:VAV:Reheat"] ?? {})).toHaveLength(1);
    expect(boxes("Flexible connector").epJson["AirTerminal:SingleDuct:VAV:Reheat"]).toBeUndefined();
  });
});
