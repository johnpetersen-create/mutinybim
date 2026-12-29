/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/**
 * Whose work an object of an IFC file is: the whole table, written out by hand here so a row added, dropped or moved in
 * an add-on fails, then the order in which an object's type, subtype and system settle a class several share, then the
 * same question asked of the model's own objects.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { disciplineDraws, ifcObjectDisciplines, importedClassDisciplines, linkedObjectDisciplines, listDisciplines, playCopy, shownDisciplinesOf, statedSystemDisciplines, type BimElement, type IfcObjectFacts, type LinkedSystem, type ModelState } from "@permitzip/bim-kernel";
import { ELECTRICAL_MANIFEST, FIRE_PROTECTION_MANIFEST, MECHANICAL_MANIFEST, PLUMBING_GAS_MANIFEST, PackSet, contribute, definePack, withPackSet, type PackManifest } from "@permitzip/bim-kernel/packs";
import { sliceModel, sliceReader } from "@permitzip/bim-script";
import { systemRowOf } from "../../bim-kernel/src/import/rules";
import { SERVICE_POINT, activeServiceRegistry, serviceById } from "../../bim-kernel/src/services/registry";
import { predefinedTypes } from "../src/schema-ifc4x3";
import { hostModel } from "./i9-fixtures";

installFirstPartyAddOns();

const A = "architecture", S = "structure", P = "plumbing", M = "mechanical", E = "electrical", C = "civil", F = "fire_protection";
type Row = Readonly<Record<string, readonly string[]>>;
/** The same answer for each named subtype. */
const each = (names: string, of: readonly string[]): Row => Object.fromEntries(names.split(" ").map((name) => [name, of]));
const WRAPS = each("INSULATION SLEEVING WRAPPING", [A, M, P]);
const FRAMES = each("BRACE CHORD COLLAR PURLIN RAFTER STRUT STUD POST TIEBAR", [S]);
const STEEL = each("BASE_PLATE COVER_PLATE FLANGE_PLATE GUSSET_PLATE SPLICE_PLATE STIFFENER_PLATE WEB_PLATE", [S]);
const POWER_METERS = each("AMMETER FREQUENCYMETER PHASEANGLEMETER POWERFACTORMETER VOLTMETER VOLTMETER_PEAK VOLTMETER_RMS", [E]);

/** Classes the disciplines share whatever the subtype, or that are one's alone. */
const PLAIN: readonly (readonly [string, readonly string[]])[] = [
  ["Wall CurtainWall Door Window Roof Stair StairFlight Ramp RampFlight Railing Space", [A]],
  ["Furniture FurnishingElement SystemFurnitureElement ShadingDevice Chimney TransportElement", [A]],
  ["Slab BuildingElementPart DiscreteAccessory", [A, S]],
  ["Beam Column Footing Pile CaissonFoundation DeepFoundation Bearing VibrationDamper", [S]],
  ["ReinforcingBar ReinforcingMesh ReinforcingElement Tendon TendonAnchor Fastener", [S]],
  ["VibrationIsolator", [S, M]],
  ["PipeFitting Tank Boiler HeatExchanger FlowMovingDevice FlowTreatmentDevice", [M, P]],
  ["DuctSegment DuctFitting DuctSilencer AirTerminal AirTerminalBox Damper Fan ConveyorSegment", [M]],
  ["AirToAirHeatRecovery Burner Chiller Coil Compressor Condenser CooledBeam CoolingTower EvaporativeCooler Evaporator Humidifier SpaceHeater TubeBundle UnitaryEquipment", [M]],
  ["SanitaryTerminal WasteTerminal Interceptor", [P]],
  ["CableSegment CableFitting CableCarrierSegment CableCarrierFitting JunctionBox LightFixture Lamp Outlet SwitchingDevice", [E]],
  ["ElectricDistributionBoard DistributionBoard ElectricDistributionPoint ProtectiveDevice ProtectiveDeviceTrippingUnit Transformer", [E]],
  ["ElectricGenerator ElectricMotor MotorConnection ElectricFlowStorageDevice ElectricFlowTreatmentDevice ElectricTimeControl ElectricalElement", [E]],
  ["CommunicationsAppliance AudioVisualAppliance MobileTelecommunicationsAppliance", [E]],
  ["Engine Controller Actuator DistributionControlElement", [M, E]],
  ["Alarm", [E, F]],
  ["MedicalDevice", [P, E]],
  ["FlowSegment FlowFitting FlowTerminal FlowController DistributionElement DistributionFlowElement", [M, P, E, F]],
  ["FlowStorageDevice EnergyConversionDevice EquipmentElement", [M, P, E]],
  ["Site CivilElement GeographicElement Kerb Pavement EarthworksCut EarthworksElement EarthworksFill ReinforcedSoil Borehole Geomodel Geoslice", [C]],
  ["GeotechnicalAssembly GeotechnicalElement GeotechnicalStratum Course TrackElement Rail NavigationElement MooringDevice Alignment LinearElement", [C]],
  ["ImpactProtectionDevice Sign TransportationDevice Vehicle", [A, C]],
  ["Signal", [C, E]],
];

/** Classes a subtype can settle. `""`: no subtype, or one not listed. */
const BY_SUBTYPE: Readonly<Record<string, Row>> = {
  Covering: { "": [A], ...WRAPS },
  Member: { "": [A, S], MULLION: [A], ...FRAMES },
  Plate: { "": [A, S], CURTAIN_PANEL: [A], ...STEEL },
  ElementAssembly: { "": [A, S], ...each("BRACED_FRAME GIRDER REINFORCEMENT_UNIT RIGID_FRAME TRUSS", [S]) },
  PipeSegment: { "": [M, P], CULVERT: [C], GUTTER: [P] },
  Valve: { "": [M, P], ...each("DRAWOFFCOCK FAUCET FLUSHING GASCOCK GASTAP", [P]) },
  Pump: { "": [M, P], SUMPPUMP: [P] },
  StackTerminal: { "": [M, P], RAINWATERHOPPER: [P] },
  Filter: { "": [M, P], AIRPARTICLEFILTER: [M], ODORFILTER: [M], WATERFILTER: [P] },
  FlowMeter: { "": [M, P, E], ENERGYMETER: [E], GASMETER: [P], WATERMETER: [P] },
  FlowInstrument: { "": [M, P, E], PRESSUREGAUGE: [M, P], THERMOMETER: [M, P], ...POWER_METERS },
  LiquidTerminal: { "": [P, F], HOSEREEL: [F], LOADINGARM: [P] },
  FireSuppressionTerminal: { "": [F], BREECHINGINLET: [C, F], FIREHYDRANT: [C, F] },
  ElectricAppliance: { "": [E], ...each("DISHWASHER FREESTANDINGWATERCOOLER FREESTANDINGWATERHEATER WASHINGMACHINE", [E, P]) },
  SolarDevice: { "": [M, P, E], SOLARCOLLECTOR: [M, P], SOLARPANEL: [E] },
  Sensor: { "": [M, E], ...each("FIRESENSOR HEATSENSOR SMOKESENSOR", [E, F]) },
  UnitaryControlElement: { "": [M, E], THERMOSTAT: [M], HUMIDISTAT: [M], ALARMPANEL: [E, F], GASDETECTIONPANEL: [M, F] },
  // A system isn't an object, but says whose the objects in it are.
  DistributionSystem: {
    "": [], ...each("AIRCONDITIONING CHILLEDWATER CONDENSERWATER EXHAUST HEATING REFRIGERATION VENTILATION", [M]),
    ...each("DOMESTICCOLDWATER DOMESTICHOTWATER GAS RAINWATER VACUUM VENT WASTEWATER WATERSUPPLY", [P]),
    ...each("COMPRESSEDAIR DRAINAGE", [M, P]), ...each("SEWAGE STORMWATER", [C, P]), CONTROL: [M, E], SIGNAL: [E, F], FIREPROTECTION: [F],
    ...each("AUDIOVISUAL COMMUNICATION DATA EARTHING ELECTRICAL ELECTROACOUSTIC LIGHTING LIGHTNINGPROTECTION POWERGENERATION SECURITY TELEPHONE TV", [E]),
  },
  DistributionChamberElement: { "": [C, P], MANHOLE: [C], SUMP: [P] },
};

const TABLE: Readonly<Record<string, Row>> = {
  ...Object.fromEntries(PLAIN.flatMap(([names, of]) => names.split(" ").map((name) => [`Ifc${name}`, { "": of }]))),
  ...Object.fromEntries(Object.entries(BY_SUBTYPE).map(([name, row]) => [`Ifc${name}`, row])),
};

/** Object classes no discipline names, so a view of any one of them shows the object. */
const EVERYONES = new Set([
  // Only "an object": parents that files should not write out.
  "IfcElement", "IfcElementComponent", "IfcBuildingElement", "IfcBuiltElement", "IfcBuildingElementComponent", "IfcBuildingElementProxy",
  // A cut or feature is its object's.
  "IfcFeatureElement", "IfcFeatureElementAddition", "IfcFeatureElementSubtraction", "IfcOpeningElement", "IfcOpeningStandardCase", "IfcProjectionElement", "IfcSurfaceFeature", "IfcVoidingFeature", "IfcEdgeFeature", "IfcChamferEdgeFeature", "IfcRoundedEdgeFeature",
  "IfcVirtualElement",
  // Structure's, but their names hold words the kernel doesn't use.
  "IfcMechanicalFastener", "IfcTendonConduit",
]);

const sorted = (list: readonly string[]) => [...list].sort();
const seen = (facts: IfcObjectFacts) => sorted(ifcObjectDisciplines(facts));

/** Every class under `IfcElement` in each IFC version, from the declarations of the reader that opens the files. */
function elementClasses(): ReadonlyMap<string, readonly string[]> {
  const text = readFileSync(path.join(__dirname, "../../../node_modules/web-ifc/ifc-schema.d.ts"), "utf8");
  return new Map(["IFC2X3", "IFC4", "IFC4X3"].map((version) => {
    const body = text.split(`export declare namespace ${version} {`)[1]?.split("export declare namespace")[0] ?? "";
    const parent = new Map([...body.matchAll(/class (Ifc\w+) extends (Ifc\w+)/g)].map((m) => [m[1] ?? "", m[2] ?? ""]));
    const isElement = (name: string | undefined): boolean => name !== undefined && (name === "IfcElement" || isElement(parent.get(name)));
    return [version, [...parent.keys()].filter(isElement)];
  }));
}

describe("the table of IFC classes and disciplines", () => {
  it.each(Object.entries(TABLE))("%s", (entity, rows) => {
    expect(sorted(importedClassDisciplines(entity, null))).toEqual(sorted(rows[""] ?? []));
    for (const subtype of new Set([...Object.keys(rows), ...predefinedTypes(entity)])) {
      if (["", "NOTDEFINED", "USERDEFINED"].includes(subtype)) continue;
      expect([subtype, sorted(importedClassDisciplines(entity, subtype))]).toEqual([subtype, sorted(rows[subtype] ?? rows[""] ?? [])]);
    }
  });

  it("names no class the table doesn't", () => {
    const named = new Set(listDisciplines().flatMap((row) => (row.importedClasses ?? []).map((rule) => rule.entity)));
    expect(sorted([...named])).toEqual(sorted(Object.keys(TABLE)));
  });

  it.each([...elementClasses()])("%s: every element class is in the table, or known to be everyone's", (_version, classes) => {
    expect(classes.length).toBeGreaterThan(40);
    expect(classes.filter((entity) => !EVERYONES.has(entity) && importedClassDisciplines(entity, null).length === 0)).toEqual([]);
    expect(classes.filter((entity) => EVERYONES.has(entity)).map((entity) => [entity, ifcObjectDisciplines({ entity })])).toEqual(classes.filter((entity) => EVERYONES.has(entity)).map((entity) => [entity, ["all"]]));
  });
});

describe("an object of a linked file", () => {
  it.each<[string, IfcObjectFacts, readonly string[]]>([
    ["a class one discipline draws", { entity: "IFCWALLSTANDARDCASE" }, [A]],
    ["a class nobody names is everyone's", { entity: "IfcGizmo" }, ["all"]],
    ["so is one the file can't name", { entity: "IfcBuildingElementProxy", systems: [P] }, ["all"]],
    ["an older file's light, told by its type", { entity: "IfcFlowTerminal", typeEntity: "IfcLightFixtureType" }, [E]],
    ["a type that says no more", { entity: "IfcFlowTerminal", typeEntity: "IfcFlowTerminalType" }, [M, P, E, F]],
    ["a type nobody names", { entity: "IfcFlowTerminal", typeEntity: "IfcGasTerminalType" }, [M, P, E, F]],
    ["a type that says less", { entity: "IfcFan", typeEntity: "IfcBuildingElementProxyType" }, [M]],
    ["a door's style", { entity: "IfcBuildingElementProxy", typeEntity: "IfcDoorStyle" }, [A]],
    ["a type's subtype", { entity: "IfcFlowMovingDevice", typeEntity: "IfcPumpType", subtype: "SUMPPUMP" }, [P]],
    ["a pipe in no known system", { entity: "IfcPipeSegment" }, [M, P]],
    ["a pipe in one", { entity: "IfcPipeSegment", systems: [M] }, [M]],
    ["a pipe in two", { entity: "IfcPipeSegment", systems: [M, P] }, [M, P]],
    ["an older file's pipe in a system", { entity: "IfcFlowSegment", typeEntity: "IfcPipeSegmentType", systems: [P] }, [P]],
    ["a pipe in a system its class isn't listed under", { entity: "IfcPipeSegment", systems: [F] }, [F]],
    ["equipment that is also on a power system", { entity: "IfcBoiler", systems: [E, M] }, [M]],
    ["equipment whose only stated system is its power", { entity: "IfcBoiler", systems: [E] }, [M, P, E]],
    ["a system under a discipline's child", { entity: "IfcFlowTerminal", systems: ["fire_sprinkler"] }, [F]],
    ["a subtype outranks a system", { entity: "IfcValve", subtype: "FAUCET", systems: [M] }, [P]],
    ["a subtype that adds a discipline keeps it", { entity: "IfcElectricAppliance", subtype: "DISHWASHER", systems: [P] }, [E, P]],
    ["a system settles what a subtype leaves", { entity: "IfcFlowInstrument", subtype: "PRESSUREGAUGE", systems: [M] }, [M]],
    ["a system never moves a class only one draws", { entity: "IfcFan", systems: [E] }, [M]],
  ])("%s", (_name, facts, expected) => {
    expect(seen(facts)).toEqual(sorted(expected));
  });

  it.each<[string, LinkedSystem, readonly string[]]>([
    ["by its IFC type", { predefinedType: "DOMESTICCOLDWATER" }, [P]],
    ["by a type two disciplines use", { predefinedType: "DRAINAGE" }, [M, P]],
    ["by its name", { name: "Unit B Domestic Cold Water" }, [P]],
    ["by its exporter's word", { name: "S-1", objectType: "Hydronic Supply" }, [M]],
    ["by a service's own IFC object type", { objectType: "HydronicReturn" }, [M]],
    ["by a word written without its comma", { objectType: "Fire Protection Wet" }, [F]],
    ["that one wires and another looks after", { objectType: "Fire Alarm" }, [E, "fire_alarm"]],
    ["by a name that settles what its type leaves", { name: "Sanitary 1", predefinedType: "DRAINAGE" }, [P]],
    ["by a name and a type that don't agree, so by both", { name: "Vent hood exhaust", predefinedType: "EXHAUST" }, [M, P]],
    // Hot water, pinned: a change to the services' names or kinds shows up here.
    ["domestic hot water supply", { objectType: "Domestic Hot Water" }, [P]],
    ["domestic hot water return", { name: "Domestic Hot Water Return 1" }, [P]],
    ["domestic hot water, by IFC type", { predefinedType: "DOMESTICHOTWATER" }, [P]],
    ["heating hot water supply", { objectType: "Heating Hot Water Supply" }, [M]],
    ["heating hot water return", { objectType: "Heating Hot Water Return" }, [M]],
    ["hydronic return", { objectType: "Hydronic Return" }, [M]],
    ["hot water nobody says the use of", { name: "Hot Water Supply" }, []],
    // Words no service has settle nothing.
    ["of a kind not known here", { objectType: "Fire Protection Pre-Action" }, []],
    ["Revit calls Other", { name: "Other 1", objectType: "Other" }, []],
    ["Revit calls Undefined", { objectType: "Undefined" }, []],
    ["with only a number", { name: "S-1" }, []],
    ["the file says nothing of", {}, []],
  ])("in a system told %s", (_name, stated, expected) => {
    expect(sorted(statedSystemDisciplines(stated))).toEqual(sorted(expected));
  });

  it("in any system shows wherever the importer would put the same run", () => {
    const services = activeServiceRegistry().rows.filter((row) => row.asSystem);
    const facts: LinkedSystem[] = [
      ...services.flatMap((row) => [
        { name: `Unit A ${row.label} 1` }, { objectType: row.label },
        ...(row.ifc.objectType ? [{ objectType: row.ifc.objectType }] : []),
        ...(row.ifc.predefinedType && !["NOTDEFINED", "USERDEFINED"].includes(row.ifc.predefinedType) ? [{ predefinedType: row.ifc.predefinedType }, { name: row.label, predefinedType: row.ifc.predefinedType }, { name: "S-1", predefinedType: row.ifc.predefinedType }] : []),
      ]),
      ...["Ventilation", "Ventilation 1", "Vent hood exhaust", "Vents", "Heating hot water", "Heating hot water supply", "Hot water return", "Sanitary vent", "Sanitary drainage", "Storm drainage", "Roof storm", "Site storm", "Kitchen grease waste", "Natural gas - rooftop", "Fire Protection Wet", "Fire Protection Pre-Action", "Chilled water supply", "CHWS", "Domestic Hot Water Recirculation", "Condensate drain", "Compressed air", "Supply Air - AHU 2", "Return air plenum", "Powerhouse", "Other 3", "S-1"].map((name) => ({ name })),
    ];
    // Runs a class or type names, and an older file's that neither does.
    const runs = [["IFCPIPESEGMENT", undefined, "pipe"], ["IFCDUCTFITTING", undefined, "duct"], ["IFCFLOWSEGMENT", "IFCPIPESEGMENTTYPE", "pipe"], ["IFCFLOWSEGMENT", undefined, "pipe"], ["IFCFLOWSEGMENT", undefined, "duct"]] as const;
    const missing: string[] = [];
    let picked = 0;
    for (const [ifcClass, typeClass, connector] of runs) for (const system of facts) {
      const row = systemRowOf({ sourceId: "g", entity: "IfcDistributionSystem", name: system.name ?? null, objectType: system.objectType ?? null, predefinedType: system.predefinedType ?? null, memberIds: [] }, connector);
      if (!row || row.id === "other") continue;
      picked += 1;
      const linked = linkedObjectDisciplines({ ifcClass, ...(typeClass ? { typeClass } : {}), systems: [system] });
      if (!linked.includes(row.discipline)) missing.push(`${typeClass ?? ifcClass} (${connector}) in ${JSON.stringify(system)}: imported ${row.discipline}, linked ${linked.join("+")}`);
    }
    expect(picked).toBeGreaterThan(services.length);
    expect(missing).toEqual([]);
  });

  it("never takes part of a word for a service where the class doesn't say what kind of run it is", () => {
    expect(systemRowOf({ sourceId: "g", entity: "IfcSystem", name: "Ventilation 1", objectType: null, predefinedType: null, memberIds: [] }, null)?.discipline).toBe(P);
    expect(statedSystemDisciplines({ name: "Ventilation 1" })).toEqual([]);
    expect(sorted(linkedObjectDisciplines({ ifcClass: "IFCFLOWSEGMENT", systems: [{ name: "Ventilation 1" }] }))).toEqual(sorted([E, F, M, P]));
  });

  it("in several systems is every one's, and any one not known leaves it with all its class allows", () => {
    const cold = { objectType: "Domestic Cold Water" }, heating = { objectType: "Hydronic Supply" }, unknown = { name: "S-1" };
    const pipe = { ifcClass: "IFCFLOWSEGMENT", typeClass: "IFCPIPESEGMENTTYPE" };
    const of = (...systems: LinkedSystem[]) => sorted(linkedObjectDisciplines({ ...pipe, systems }));
    expect(of(cold)).toEqual([P]);
    expect(of(cold, heating)).toEqual(sorted([M, P]));
    expect(of(cold, unknown)).toEqual(sorted([M, P]));
    expect(of(unknown)).toEqual(sorted([M, P]));
    // Wired by one trade, another's work: both keep it.
    expect(sorted(linkedObjectDisciplines({ ifcClass: "IFCALARM", systems: [{ objectType: "Fire Alarm" }] }))).toEqual(sorted([E, F]));
    // An index made before these were read.
    expect(sorted(linkedObjectDisciplines({ ifcClass: pipe.ifcClass }))).toEqual(sorted([E, F, M, P]));
  });

  it("in a system only an add-on has is that add-on's service's, where the add-on is on", () => {
    const row = serviceById("hydronic_supply");
    if (!row) throw new Error("the built-in hydronic row");
    const melt = { ...row, id: "melttest.snow_melt", label: "Snow melt", discipline: C, adapter: undefined, asLoad: false, sourceRoles: [] };
    const pack = definePack({ id: "melttest", name: "Snow melt", version: "1.0.0", kernel: "^1.0.0" }, [contribute(SERVICE_POINT, [melt])]);
    const pipe = { ifcClass: "IFCPIPESEGMENT", systems: [{ name: "Snow Melt 1" }] };
    expect(sorted(linkedObjectDisciplines(pipe))).toEqual(sorted([M, P]));
    expect(withPackSet(PackSet.create([pack]), () => linkedObjectDisciplines(pipe))).toEqual([C]);
    // The script reads it in the model's own add-ons, not the process's.
    const model: ModelState = { ...hostModel(), elements: {} };
    const slice = { ...sliceModel(model, { linked: true }), linkedSources: [{ modelId: "l", label: "L", discipline: "mep" as const, elements: [{ globalId: "g", name: "Pipe", kind: "other", box: [0, 0, 0, 1, 1, 1] as const, ...pipe }] }] };
    const read = (packs?: PackSet) => sliceReader(slice, () => model, packs).linkedElements()[0];
    expect(read(PackSet.create([pack]))).toMatchObject({ disciplines: [C], systems: pipe.systems });
    expect(sorted(read()?.disciplines ?? [])).toEqual(sorted([M, P]));
    // Not known which: no system is given, so it isn't mistaken for a pipe of both.
    expect(read()).not.toHaveProperty("systems");
  });

  it.each<[string, PackManifest, string, readonly string[], readonly string[]]>([
    ["Electrical", ELECTRICAL_MANIFEST, "IfcLightFixture", [E], ["all"]],
    ["Plumbing", PLUMBING_GAS_MANIFEST, "IfcPipeSegment", [M, P], [M]],
    ["Mechanical", MECHANICAL_MANIFEST, "IfcFan", [M], ["all"]],
    ["Fire protection", FIRE_PROTECTION_MANIFEST, "IfcFireSuppressionTerminal", [F], ["all"]],
  ])("with no rows from %s, is whoever's is left, or everyone's", (_name, manifest, entity, on, off) => {
    expect(seen({ entity })).toEqual(sorted(on));
    expect(withPackSet(PackSet.create([definePack(manifest, [])]), () => seen({ entity }))).toEqual(off);
    expect(seen({ entity })).toEqual(sorted(on));
  });
});

const partition = (discipline: string) => ({ level: "L1", zone: "z", discipline });
const FROM_IFC = { ifcGlobalId: "0kd$vKB9H0uxz3mVLK5E0R", source: "made-up.ifc" };
const elementsOf = (...records: readonly object[]) => Object.fromEntries(records.map((r) => [Reflect.get(r, "id"), r])) as unknown as ModelState["elements"];
/** A part as an import leaves it: its type keeps the class the file gave it. */
function imported(entity: string, stored: string, predefinedType?: string): readonly [ModelState["elements"], BimElement] {
  const el = { id: "p", kind: "part", typeId: "t", params: {}, values: {}, partition: partition(stored) } as unknown as BimElement;
  return [elementsOf(el, { id: "t", kind: "part_type", definition: { familyName: "x", typeName: "x", category: "generic", connectors: [], typeParams: [], instanceParams: [], geometry: [], typeValues: {}, source: { kind: "ifc", entity, typeName: "x", ...(predefinedType ? { predefinedType } : {}) } } }), el];
}
/** One of ours, or an import's when it carries a record. */
const shown = (el: object, ...rest: readonly object[]) => sorted(shownDisciplinesOf(elementsOf(el, ...rest), el as BimElement));
const system = (systemKind: string) => ({ id: "s", kind: "mep_system", name: "S", systemKind, domain: "pipe" });
const run = (kind: "run_segment" | "run_fitting", domain: string, stored: string, more: object = {}) => ({ id: "r", kind, domain, systemId: "s", levelId: "L1", partition: partition(stored), ...more });

describe("an object in the model", () => {
  it("with a class nobody names is everyone's to show, and its stored discipline's to draw", () => {
    const [elements, el] = imported("IfcGizmo", "general");
    expect(shownDisciplinesOf(elements, el)).toEqual(["all"]);
    expect([A, S, P, M, E, C, F, "general"].filter((d) => disciplineDraws(d, elements, el))).toEqual(["general"]);
  });

  it("brought in by an older import is drawn and shown by its own discipline", () => {
    for (const [entity, own] of [["IfcFan", M], ["IfcSpaceHeater", M], ["IfcProtectiveDevice", E]] as const) {
      const [elements, el] = imported(entity, "general");
      expect([entity, shownDisciplinesOf(elements, el)]).toEqual([entity, [own]]);
      expect([entity, [A, S, P, M, E, C, F].filter((d) => disciplineDraws(d, elements, el))]).toEqual([entity, [own]]);
    }
  });

  it("filed under one discipline by an import shows under those its class is listed for, and fades as it did", () => {
    for (const [entity, stored, own] of [["IfcFireSuppressionTerminal", C, [F]], ["IfcBoiler", P, [M, P]], ["IfcGizmo", P, [P]]] as const) {
      const [elements, el] = imported(entity, stored);
      expect([entity, sorted(shownDisciplinesOf(elements, el))]).toEqual([entity, sorted(own)]);
      expect([entity, [A, S, P, M, E, C, F].filter((d) => disciplineDraws(d, elements, el))]).toEqual([entity, [stored]]);
    }
  });

  it("reads the subtype an import kept", () => {
    expect(shownDisciplinesOf(...imported("IfcPump", P, "SUMPPUMP"))).toEqual([P]);
    const pipe = run("run_segment", "pipe", P, { provenance: { ...FROM_IFC, ifcSubtype: { entity: "IfcPipeSegment", predefinedType: "GUTTER", classId: "mep.pipe" } } });
    expect(shown(pipe, system("other"))).toEqual([P]);
  });

  it("in a system is that system's, whatever its class is stored under", () => {
    for (const kind of ["run_segment", "run_fitting"] as const) {
      for (const from of [{}, { provenance: FROM_IFC }]) {
        expect([kind, shown(run(kind, "pipe", P, from), system("hydronic_supply"))]).toEqual([kind, [M]]);
        expect([kind, shown(run(kind, "pipe", P, from), system("fire_protection_wet"))]).toEqual([kind, [F]]);
        // In a system of no known kind, or one that isn't here, a pipe may be either's.
        for (const rest of [[system("other")], []]) expect([kind, shown(run(kind, "pipe", P, from), ...rest)]).toEqual([kind, sorted([M, P])]);
        expect([kind, shown(run(kind, "duct", M, from), system("other"))]).toEqual([kind, [M]]);
      }
    }
  });

  it("drawn here keeps its stored discipline and gains what its class adds", () => {
    const one = (kind: string, stored: string) => shown({ id: "x", kind, levelId: "L1", partition: partition(stored) });
    expect(one("slab", A)).toEqual([A, S]);
    expect(one("wall", A)).toEqual([A]);
    // Whoever it was filed under is never dropped.
    expect(one("wall", S)).toEqual([A, S]);
    expect(one("column", S)).toEqual([S]);
    // A placed generic model is the architect's: only a file's "an object" is everyone's.
    const generic = { id: "t", kind: "part_type", definition: { category: "generic", connectors: [], source: { kind: "script" } } };
    expect(shown({ id: "p", kind: "part", typeId: "t", values: {}, partition: partition(A) }, generic)).toEqual([A]);
    expect(shown({ id: "p", kind: "part", typeId: "t", values: {}, partition: partition("general") }, generic)).toEqual(["all"]);
  });

  it("reaches a guest's copy with the disciplines its class is newly listed for", () => {
    const base = hostModel();
    for (const [entity, own] of [["IfcFan", [M]], ["IfcProtectiveDevice", [E]], ["IfcBoiler", [M, P]]] as const) {
      const [records, el] = imported(entity, "general");
      const guest = playCopy({ ...base, elements: { ...base.elements, ...records } }).model.elements;
      const part = guest[el.id];
      if (!part) throw new Error(`no ${entity} was sent`);
      expect(JSON.stringify(guest)).not.toContain(entity);
      expect([entity, sorted(shownDisciplinesOf(guest, part)), [A, S, P, M, E, C, F].filter((d) => disciplineDraws(d, guest, part)).sort()]).toEqual([entity, sorted(own), sorted(own)]);
    }
  });
});
