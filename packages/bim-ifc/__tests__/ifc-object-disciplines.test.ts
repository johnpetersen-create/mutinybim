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
import { disciplineDraws, ifcObjectDisciplines, importedClassDisciplines, linkedObjectDisciplines, listDisciplines, mayBeDisciplines, playCopy, shownDisciplinesOf, statedSystemDisciplines, type BimElement, type IfcObjectFacts, type LinkedSystem, type ModelState } from "@permitzip/bim-kernel";
import { ELECTRICAL_MANIFEST, FIRE_PROTECTION_MANIFEST, MECHANICAL_MANIFEST, PLUMBING_GAS_MANIFEST, PackSet, contribute, definePack, withPackSet, type PackManifest } from "@permitzip/bim-kernel/packs";
import { sliceModel, sliceReader } from "@permitzip/bim-script";
import { SERVICE_POINT, serviceById } from "../../bim-kernel/src/services/registry";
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
  ["BuildingElementPart", [A, S]],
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
  Slab: { "": [A, S], ...each("PAVING SIDEWALK", [A, S, C]) },
  DiscreteAccessory: {
    "": [A, S], CABLEARRANGER: [A, S, E],
    ...each("RAILBRACE RAILPAD RAIL_LUBRICATION SLIDINGCHAIR POINTMACHINEMOUNTINGDEVICE POINT_MACHINE_LOCKING_DEVICE", [A, S, C]),
  },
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
    ["a pipe in no system, which may be a sprinkler's", { entity: "IfcPipeSegment" }, [M, P, F]],
    ["a pipe in one", { entity: "IfcPipeSegment", systems: [M], systemsKnown: true }, [M]],
    ["a pipe in two", { entity: "IfcPipeSegment", systems: [M, P], systemsKnown: true }, [M, P]],
    ["a pipe in one that is known and one that isn't", { entity: "IfcPipeSegment", systems: [C] }, [M, P, F, C]],
    ["an older file's pipe in a system", { entity: "IfcFlowSegment", typeEntity: "IfcPipeSegmentType", systems: [P], systemsKnown: true }, [P]],
    ["a pipe in a system its class isn't listed under", { entity: "IfcPipeSegment", systems: [F], systemsKnown: true }, [F]],
    ["a gutter, never a sprinkler's", { entity: "IfcPipeSegment", subtype: "GUTTER" }, [P]],
    ["a duct, which only one draws, in another's system", { entity: "IfcDuctSegment", systems: [P], systemsKnown: true }, [M, P]],
    ["a faucet in another's system", { entity: "IfcValve", subtype: "FAUCET", systems: [M], systemsKnown: true }, [M, P]],
    ["a pump in a cold water system", { entity: "IfcPump", systems: [P], systemsKnown: true }, [M, P]],
    ["a pump in no system", { entity: "IfcPump" }, [M, P, F]],
    ["equipment that is also on a power system", { entity: "IfcBoiler", systems: [E, M], systemsKnown: true }, [M, P, E]],
    ["a fan on a power system", { entity: "IfcFan", systems: [E], systemsKnown: true }, [M, E]],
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
    ["by a name and a type, so by both", { name: "Sanitary 1", predefinedType: "DRAINAGE" }, [M, P]],
    ["by a name and a type that don't agree", { name: "Vent hood exhaust", predefinedType: "EXHAUST" }, [M, P]],
    // Hot water, pinned: a change to the services' names or kinds shows up here.
    ["domestic hot water supply", { objectType: "Domestic Hot Water" }, [P]],
    ["domestic hot water return", { name: "Domestic Hot Water Return 1" }, [P]],
    ["domestic hot water, by IFC type", { predefinedType: "DOMESTICHOTWATER" }, [P]],
    ["heating water supply", { objectType: "Heating Water Supply" }, [M]],
    ["hydronic return", { objectType: "Hydronic Return" }, [M]],
    ["hot water nobody says the use of", { name: "Hot Water Supply" }, []],
    // Words no service has settle nothing.
    ["of a kind not known here", { objectType: "Fire Protection Pre-Action" }, []],
    ["Revit calls Other", { name: "Other 1", objectType: "Other" }, []],
    ["Revit calls Undefined", { objectType: "Undefined" }, []],
    ["with only a number", { name: "S-1" }, []],
    ["the file says nothing of", {}, []],
  ])("in a system told %s", (_name, stated, expected) => {
    expect(statedSystemDisciplines(stated)).toMatchObject({ known: expected.length > 0 });
    expect(sorted(statedSystemDisciplines(stated).disciplines)).toEqual(sorted(expected));
  });

  it("never takes part of a word for a service, so a name nobody knows leaves every trade", () => {
    expect(statedSystemDisciplines({ name: "Ventilation 1" })).toMatchObject({ disciplines: [], known: false });
    expect(sorted(linkedObjectDisciplines({ ifcClass: "IFCPIPESEGMENT", systems: [{ name: "Ventilation 1" }] }))).toEqual(sorted([M, P, F]));
    expect(sorted(linkedObjectDisciplines({ ifcClass: "IFCFLOWSEGMENT", systems: [{ name: "Ventilation 1" }] }))).toEqual(sorted([E, F, M, P]));
  });

  it("in several systems is every one's, and any one not known leaves it with all its class allows", () => {
    const cold = { objectType: "Domestic Cold Water" }, heating = { objectType: "Hydronic Supply" }, unknown = { name: "S-1" };
    const pipe = { ifcClass: "IFCFLOWSEGMENT", typeClass: "IFCPIPESEGMENTTYPE" };
    const of = (...systems: LinkedSystem[]) => sorted(linkedObjectDisciplines({ ...pipe, systems }));
    expect(of(cold)).toEqual([P]);
    expect(of(cold, heating)).toEqual(sorted([M, P]));
    expect(of(cold, unknown)).toEqual(sorted([M, P, F]));
    expect(of(unknown)).toEqual(sorted([M, P, F]));
    // Wired by one trade, another's work: both keep it.
    expect(sorted(linkedObjectDisciplines({ ifcClass: "IFCALARM", systems: [{ objectType: "Fire Alarm" }] }))).toEqual(sorted([E, F, "fire_alarm"]));
    // An index made before these were read.
    expect(sorted(linkedObjectDisciplines({ ifcClass: pipe.ifcClass }))).toEqual(sorted([E, F, M, P]));
  });

  it("in a system only an add-on has is that add-on's service's, where the add-on is on", () => {
    const row = serviceById("hydronic_supply");
    if (!row) throw new Error("the built-in hydronic row");
    const melt = { ...row, id: "melttest.snow_melt", label: "Snow melt", discipline: C, adapter: undefined, asLoad: false, sourceRoles: [] };
    const pack = definePack({ id: "melttest", name: "Snow melt", version: "1.0.0", kernel: "^1.0.0" }, [contribute(SERVICE_POINT, [melt])]);
    const pipe = { ifcClass: "IFCPIPESEGMENT", systems: [{ name: "Snow Melt 1" }] };
    expect(sorted(linkedObjectDisciplines(pipe))).toEqual(sorted([M, P, F]));
    expect(withPackSet(PackSet.create([pack]), () => linkedObjectDisciplines(pipe))).toEqual([C]);
    // The script reads it in the model's own add-ons, not the process's.
    const model: ModelState = { ...hostModel(), elements: {} };
    const slice = { ...sliceModel(model, { linked: true }), linkedSources: [{ modelId: "l", label: "L", discipline: "mep" as const, elements: [{ globalId: "g", name: "Pipe", kind: "other", box: [0, 0, 0, 1, 1, 1] as const, ...pipe }] }] };
    const read = (packs?: PackSet) => sliceReader(slice, () => model, packs).linkedElements()[0];
    expect(read(PackSet.create([pack]))).toMatchObject({ disciplines: [C], systems: pipe.systems });
    expect(sorted(read()?.disciplines ?? [])).toEqual(sorted([M, P, F]));
    // Not known which: no system is given, so it isn't mistaken for a pipe of both.
    expect(read()).not.toHaveProperty("systems");
  });

  it.each<[string, PackManifest, string, readonly string[], readonly string[]]>([
    ["Electrical", ELECTRICAL_MANIFEST, "IfcLightFixture", [E], ["all"]],
    ["Plumbing", PLUMBING_GAS_MANIFEST, "IfcPipeSegment", [M, P, F], [M, F]],
    ["Mechanical", MECHANICAL_MANIFEST, "IfcFan", [M], ["all"]],
    ["Fire protection", FIRE_PROTECTION_MANIFEST, "IfcFireSuppressionTerminal", [F], ["all"]],
  ])("with no rows from %s, is whoever's is left, or everyone's", (_name, manifest, entity, on, off) => {
    expect(seen({ entity })).toEqual(sorted(on));
    expect(withPackSet(PackSet.create([definePack(manifest, [])]), () => seen({ entity }))).toEqual(sorted(off));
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

/**
 * The whole rule at once: what the file says, and whose the object is in the end. A system's own answer is not enough to
 * look at: one that fits nothing still has to leave the pipe with whoever it may be.
 */
describe("whose an object is, by its class and the systems its file names", () => {
  const pipe = "IFCPIPESEGMENT", boiler = "IFCBOILER";
  const FA = "fire_alarm";
  it.each<[string, string, readonly LinkedSystem[], readonly string[]]>([
    ...["Fire Protection Pre-Action", "Fire Protection Other", "FP-1", "Sprinkler Main", "Standpipe"].flatMap((name) => [
      [name, pipe, [{ name }], [M, P, F]], [name, "IFCPIPEFITTING", [{ objectType: name }], [M, P, F]], [name, "IFCVALVE", [{ name }], [M, P, F]],
      [name, "IFCPUMP", [{ name }], [M, P, F]], [name, "IFCTANK", [{ name }], [M, P, F]],
    ] as [string, string, readonly LinkedSystem[], readonly string[]][]),
    ["a name and an IFC type, both", pipe, [{ name: "Storm drainage", predefinedType: "STORMWATER" }], [P, C]],
    ["a name and an IFC type, both", pipe, [{ name: "Sanitary sewer", predefinedType: "SEWAGE" }], [P, C]],
    ["a name and an IFC type, both", "IFCCABLESEGMENT", [{ name: "Fire Alarm", predefinedType: "ELECTRICAL" }], [E, FA]],
    ["a boiler's vent", pipe, [{ name: "Boiler Vent" }], [M, P, F]],
    ["a chilled water vent", pipe, [{ name: "Chilled Water Vent" }], [M, P, F]],
    ["a vent with a number", pipe, [{ name: "Vent 1" }], [P]],
    ["a vent with a letter", pipe, [{ name: "Vent-B" }], [P]],
    ["two short words of one trade", pipe, [{ name: "Sanitary Vent 2" }], [P]],
    ["two systems in one name", pipe, [{ name: "Domestic Cold Water / Fire Protection Main" }], [M, P, F]],
    ["two known systems in one name", pipe, [{ name: "Domestic Cold Water + Hydronic Supply" }], [M, P]],
    ["two of one trade in one name", pipe, [{ name: "Sanitary, Vent" }], [P]],
    ["a label with a comma", pipe, [{ name: "Fire protection, wet 2" }], [F]],
    ["marks, not parts", pipe, [{ name: "S-1, S-2", predefinedType: "WASTEWATER" }], [P]],
    ["a system Revit calls Other", pipe, [{ name: "Other 1", objectType: "Other" }], [M, P, F]],
    ["one nobody knows beside one they do", pipe, [{ predefinedType: "SEWAGE" }, { name: "X-1" }], [M, P, F, C]],
    ["power for a boiler", boiler, [{ name: "Power 1" }], [M, P, E]],
    ["power and heating for a boiler", boiler, [{ name: "Power 1" }, { objectType: "Hydronic Supply" }], [M, P, E]],
    ["cold water for a pump", "IFCPUMP", [{ name: "Domestic Cold Water" }], [M, P]],
    ["power for a fan", "IFCFAN", [{ predefinedType: "ELECTRICAL" }], [M, E]],
    ["a duct in a vent", "IFCDUCTSEGMENT", [{ name: "Vent 1" }], [M, P]],
  ])("%s: %s in %j", (_what, ifcClass, systems, expected) => {
    expect(sorted(linkedObjectDisciplines({ ifcClass, systems }))).toEqual(sorted(expected));
    // The same words from Revit's properties.
    expect(sorted(linkedObjectDisciplines({ ifcClass, revitSystems: systems }))).toEqual(sorted(expected));
  });

  it("Revit's words settle a system the file only names, and what the file names is kept", () => {
    const revitSystems = [{ objectType: "Hydronic Supply" }];
    expect(linkedObjectDisciplines({ ifcClass: pipe, systems: [{ name: "X-7" }], revitSystems })).toEqual([M]);
    expect(sorted(linkedObjectDisciplines({ ifcClass: pipe, systems: [{ name: "Boiler Vent" }], revitSystems }))).toEqual(sorted([M, P]));
  });

  /** Written out by hand: every other answer here is worked out by the code under test. In a file's system, and in Revit's words. */
  const ANY = [M, P, F];
  it.each<[LinkedSystem, readonly string[]]>([
    // Settled: nothing is left over but a number, a letter or a place.
    [{ name: "Domestic Cold Water" }, [P]], [{ name: "Domestic Cold Water 1" }, [P]], [{ name: "Unit B Domestic Cold Water" }, [P]], [{ name: "Domestic Cold Water Main" }, [P]],
    [{ name: "Building 2 North Level 3 Hydronic Supply" }, [M]], [{ name: "Fire Protection Wet - Zone 4" }, [F]], [{ name: "DOMESTIC-COLD_WATER" }, [P]],
    // A second system in the same name.
    [{ name: "Domestic Cold Water - Fire Main" }, ANY], [{ name: "Domestic Cold Water; Fire Main" }, ANY], [{ name: "Domestic Cold Water and Fire Main" }, ANY], [{ name: "Domestic Cold Water / Fire Main" }, ANY],
    [{ name: "Domestic Cold Water | Standpipe" }, ANY], [{ name: "Domestic Cold Water (Fire)" }, ANY], [{ name: "Domestic Cold Water Riser" }, ANY],
    [{ name: "Domestic Cold Water / Fire Protection Wet" }, [P, F]], [{ name: "Domestic Cold Water Hydronic Supply" }, [M, P]],
    // A fire main on the site is civil's to lay and fire protection's to look for. A label found across a separator may be a chance, so it settles nothing.
    [{ name: "Site Fire Water" }, [C, F]], [{ name: "Fire Water (Site) 2" }, [C, F]], [{ objectType: "SITE_FIRE_WATER" }, [C, F]], [{ name: "Site Water" }, [C]],
    [{ name: "Site Water / Fire Main" }, [C, ...ANY]], [{ name: "Site Water + Fire" }, [C, ...ANY]], 
    // A part that only says which way it flows is no system of its own. It explains no other word.
    [{ name: "Chilled Water Supply/Return" }, [M]], [{ name: "Heating Water Supply & Return 2" }, [M]], [{ name: "Domestic Hot Water / Return" }, [P]], [{ name: "Hydronic / Supply" }, [M]],
    [{ name: "Fire Main / Supply" }, ANY], [{ name: "Chilled Water Supply/Return/Sprinkler" }, ANY], [{ name: "Domestic Cold Water / Supply" }, ANY], [{ name: "Site Water / Fire Main / Supply" }, [C, ...ANY]],
    // Words in any alphabet are words.
    [{ name: "消防 / Domestic Cold Water" }, ANY], [{ name: "Domestic Cold Water 水" }, ANY], [{ name: "Пожарный Domestic Cold Water" }, ANY], [{ name: "Domestic Cold Water é" }, ANY],
    // A kind or type nobody here recognises, beside a name they do.
    [{ name: "Domestic Cold Water 1", objectType: "Sprinkler" }, ANY], [{ name: "Domestic Cold Water 1", predefinedType: "FUEL" }, ANY], [{ objectType: "Domestic Cold Water / Fire Main", predefinedType: "DOMESTICCOLDWATER" }, ANY],
    // One that says nothing.
    ...["Undefined", "Other", "USERDEFINED", "NotDefined", ""].flatMap((nothing): [LinkedSystem, readonly string[]][] => [[{ name: "Domestic Cold Water 1", objectType: nothing }, [P]], [{ name: "Domestic Cold Water 1", predefinedType: nothing }, [P]]]),
    // A kind or type that is recognised, beside a name that isn't, or that names another's.
    [{ name: "Fire Main", objectType: "Domestic Cold Water" }, [P]], [{ name: "Fire Main", predefinedType: "DOMESTICCOLDWATER" }, [P]], [{ name: "Hydronic Supply 2", objectType: "Domestic Cold Water" }, [M, P]],
    // Heating, with a word more than the service's own name has.
    [{ name: "Heating Hot Water Supply" }, ANY], [{ name: "Main 1" }, ANY], [{ name: "Site Sewer" }, ANY],
    // Wiring says nothing of what a pipe carries.
    [{ name: "Power 1" }, [E, ...ANY]], [{ predefinedType: "ELECTRICAL" }, [E, ...ANY]], [{ predefinedType: "CONTROL" }, [E, ...ANY]], [{ objectType: "Fire Alarm" }, [E, "fire_alarm", ...ANY]], [{ name: "Electric (site)" }, [C, ...ANY]],
    [{ name: "Domestic Cold Water heat trace", predefinedType: "ELECTRICAL" }, [E, ...ANY]], [{ name: "Domestic Cold Water", predefinedType: "ELECTRICAL" }, [P, E]],
  ])("a pipe, a fitting and a valve in %j", (stated, expected) => {
    for (const facts of [{ ifcClass: pipe }, { ifcClass: "IFCPIPEFITTING", predefinedType: "BEND" }, { ifcClass: "IFCVALVE", predefinedType: "ISOLATING" }, { ifcClass: "IFCFLOWSEGMENT", typeClass: "IFCPIPESEGMENTTYPE", predefinedType: "RIGIDSEGMENT" }, { ifcClass: "IFCFLOWCONTROLLER", typeClass: "IFCVALVETYPE" }]) {
      expect([facts, sorted(linkedObjectDisciplines({ ...facts, systems: [stated] }))]).toEqual([facts, sorted(expected)]);
      expect([facts, sorted(linkedObjectDisciplines({ ...facts, revitSystems: [stated] }))]).toEqual([facts, sorted(expected)]);
    }
  });

  it("a pipe the file only wires is settled by Revit's words, or by a second system of the file's", () => {
    const wet = [{ objectType: "Fire Protection Wet" }], control = { predefinedType: "CONTROL" };
    expect(sorted(linkedObjectDisciplines({ ifcClass: pipe, systems: [control], revitSystems: wet }))).toEqual(sorted([M, E, F]));
    expect(sorted(linkedObjectDisciplines({ ifcClass: "IFCVALVE", systems: [{ name: "Power 1" }, { predefinedType: "DOMESTICCOLDWATER" }] }))).toEqual(sorted([P, E]));
  });

  it("wiring settles cable and conduit, whatever else they might be", () => {
    for (const ifcClass of ["IFCCABLESEGMENT", "IFCCABLEFITTING", "IFCCABLECARRIERSEGMENT"]) expect(linkedObjectDisciplines({ ifcClass, systems: [{ name: "Power 1" }] })).toEqual([E]);
  });

  it.each<[string, string | undefined, readonly string[]]>([
    ["IfcPipeSegment", undefined, ANY], ["IfcPipeFitting", undefined, ANY], ["IfcValve", undefined, ANY], ["IfcPump", undefined, ANY], ["IfcTank", undefined, ANY],
    ["IfcFlowMovingDevice", undefined, ANY], ["IfcFlowStorageDevice", undefined, [E, ...ANY]], ["IfcFilter", undefined, ANY], ["IfcFlowMeter", undefined, [E, ...ANY]], ["IfcFlowInstrument", undefined, [E, ...ANY]],
    ["IfcSensor", undefined, [E, M, F]], ["IfcActuator", undefined, [E, M, F]], ["IfcController", undefined, [E, M, F]],
    // These are never a sprinkler system's.
    ["IfcPump", "SUMPPUMP", [P]], ["IfcPipeSegment", "GUTTER", [P]], ["IfcPipeSegment", "CULVERT", [C]], ["IfcValve", "FAUCET", [P]], ["IfcValve", "GASTAP", [P]],
  ])("with no system, %s %s", (entity, predefinedType, expected) => {
    expect(sorted(linkedObjectDisciplines({ ifcClass: entity.toUpperCase(), ...(predefinedType ? { predefinedType } : {}) }))).toEqual(sorted(expected));
  });

  it("for every class, with any system or two, always holds each known system's trades, and its own unless it is a piece of a run", () => {
    const systems: LinkedSystem[] = [...predefinedTypes("IfcDistributionSystem")].map((predefinedType) => ({ predefinedType }));
    systems.push({ name: "X-7" }, { name: "Boiler Vent" }, { name: "Domestic Cold Water / Fire Main" }, { objectType: "Fire Alarm" }, {});
    const pairs = systems.flatMap((one, i) => [[one], ...systems.slice(i + 1).map((other) => [one, other])]);
    const named = new Map(systems.map((one) => [one, statedSystemDisciplines(one)]));
    const wrong: unknown[] = [];
    for (const entity of Object.keys(TABLE).filter((name) => name !== "IfcDistributionSystem")) {
      const own = importedClassDisciplines(entity, null), piece = /(?:Segment|Fitting|Valve)$/.test(entity);
      for (const pair of pairs) {
        const all = linkedObjectDisciplines({ ifcClass: entity, systems: pair }), each = pair.map((one) => named.get(one));
        const known = each.every((one) => one?.known) && !each.every((one) => one?.wired);
        const must = [...each.flatMap((one) => one?.disciplines ?? []), ...(piece && known && own.length > 1 ? [] : own)];
        if (must.some((id) => !all.includes(id))) wrong.push([entity, pair, all]);
      }
      // A subtype may leave a piece to one discipline, which keeps it in any system.
      for (const predefinedType of piece ? predefinedTypes(entity) : []) {
        const its = importedClassDisciplines(entity, predefinedType);
        if (its.length === 1) for (const one of systems) if (!linkedObjectDisciplines({ ifcClass: entity, predefinedType, systems: [one] }).includes(its[0] ?? "")) wrong.push([entity, predefinedType, one]);
      }
    }
    expect(wrong).toEqual([]);
  });

  it("asked for part of a discipline, is what the file only says the whole of, and the other way round", () => {
    const asked = (ifcClass: string, more: object = {}) => ["fire_alarm", F, P].filter((id) => mayBeDisciplines(id, linkedObjectDisciplines({ ifcClass, ...more })));
    expect(asked("IFCSENSOR", { predefinedType: "SMOKESENSOR" })).toEqual(["fire_alarm", F]);
    expect(asked("IFCCABLESEGMENT", { systems: [{ objectType: "Fire Alarm" }] })).toEqual(["fire_alarm", F]);
    expect(asked("IFCSANITARYTERMINAL")).toEqual([P]);
    expect(asked("IFCBUILDINGELEMENTPROXY")).toEqual(["fire_alarm", F, P]);
  });
});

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
    for (const [entity, stored, own] of [["IfcFireSuppressionTerminal", C, [F]], ["IfcBoiler", P, [M, P]], ["IfcTank", P, [M, P, F]], ["IfcGizmo", P, [P]]] as const) {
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

  it("given a class by hand since adds that class's disciplines", () => {
    const [elements, el] = imported("IfcFan", P);
    const given = (classId: string) => sorted(shownDisciplinesOf(elements, { ...el, classId } as unknown as BimElement));
    expect(given("struct.column")).toEqual(sorted([M, S]));
    expect(given("nobody.knows")).toEqual([M]);
    const [others, unknown] = imported("IfcGizmo", P);
    expect(sorted(shownDisciplinesOf(others, { ...unknown, classId: "struct.column" } as unknown as BimElement))).toEqual(sorted([P, S]));
  });

  it("in a system is that system's, whatever its class is stored under", () => {
    for (const kind of ["run_segment", "run_fitting"] as const) {
      for (const from of [{}, { provenance: FROM_IFC }]) {
        expect([kind, shown(run(kind, "pipe", P, from), system("hydronic_supply"))]).toEqual([kind, [M]]);
        expect([kind, shown(run(kind, "pipe", P, from), system("fire_protection_wet"))]).toEqual([kind, [F]]);
        // Of the model itself it is civil's alone: only a linked file's is fire protection's too.
        expect([kind, shown(run(kind, "pipe", P, from), system("civil.fire_water"))]).toEqual([kind, [C]]);
        // In a system of no known kind, or one that isn't here, a pipe may be either's; a file's may be a sprinkler's too.
        for (const rest of [[system("other")], []]) expect([kind, shown(run(kind, "pipe", P, from), ...rest)]).toEqual([kind, sorted("provenance" in from ? [M, P, F] : [M, P])]);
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
