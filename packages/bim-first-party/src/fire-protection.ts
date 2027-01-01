/**
 * The Fire protection add-on (namespace `fire_protection`, first-party,
 * round 8): the fire protection discipline and its two children, each with
 * its own engineer of record. Stored ids are frozen: `fire_protection` has
 * been stored since round 1; a record keeps it until a person or an add-on
 * assigns one of the children on a later edit.
 *
 * The library offers generic sprinkler heads with a wet pipe inlet
 * (`sprinkler-heads.ts`), with no ratings.
 *
 * Wet systems can list minimum demand at each declared outlet from saved
 * type data and reciprocal links. Two separate forms read pinned synthetic
 * wet-tree outlet and fitting studies from a complete model. A third
 * compares cases with other minimum pressures, solved on unsaved copies.
 */
import { BUILTIN_LIBRARY_VERSION, FORM_SCHEDULE_POINT, PART_TYPE_POINT, DISCIPLINE_POINT, LINKED_PLAN_DISPLAY_POINT, SERVICES_REGISTRY_FEATURE, SERVICE_LINE_CODE_POINT, SERVICE_POINT, IFC_SYSTEM, importedClassesNamed, type DisciplineDef, type DisciplineGroup, type ImportedClass, type LinkedPlanDisplayRow, type ServiceLineCodeDef, type ServiceRow } from "@permitzip/bim-kernel";
import { sprinklerHeads } from "./sprinkler-heads";
import { FP_BALANCED, FP_LOSSES } from "./fp-balanced";
import { FP_COMPARE_CASES, FP_MINIMUM_CASES } from "./fp-case-forms";
import { FP_MINIMUM } from "./fp-minimum";
import { FP_PIN, FP_PREPARE_SUPPLY, FP_PREPARE_TEE, FP_SCHEDULE } from "./fp-schedule";
import { FIRE_PROTECTION_MANIFEST, PACK_READ_POINT, contribute, definePack, type Pack } from "@permitzip/bim-kernel/packs";

const MEP: DisciplineGroup = { id: "mep", label: "MEP" };

/** The IFC classes fire protection draws, its children's with it. */
const FIRE_PROTECTION_CLASSES: readonly ImportedClass[] = [
  ...importedClassesNamed("IfcFireSuppressionTerminal", "IfcAlarm"),
  { entity: "IfcLiquidTerminal", except: ["LOADINGARM"] },
  { entity: "IfcSensor", only: ["FIRESENSOR", "HEATSENSOR", "SMOKESENSOR"] },
  { entity: "IfcUnitaryControlElement", only: ["ALARMPANEL", "GASDETECTIONPANEL"] },
  // A sprinkler pipe or a fire pump, when the file doesn't name its system or names one nobody here knows.
  ...["IfcPipeFitting", "IfcTank", "IfcFlowMovingDevice", "IfcFlowStorageDevice", "IfcActuator", "IfcController"].map((entity): ImportedClass => ({ entity, unknownSystem: true })),
  { entity: "IfcPipeSegment", except: ["CULVERT", "GUTTER"], unknownSystem: true },
  { entity: "IfcValve", except: ["DRAWOFFCOCK", "FAUCET", "FLUSHING", "GASCOCK", "GASTAP"], unknownSystem: true },
  { entity: "IfcPump", except: ["SUMPPUMP"], unknownSystem: true },
  { entity: "IfcFilter", except: ["AIRPARTICLEFILTER", "ODORFILTER"], unknownSystem: true },
  { entity: "IfcFlowMeter", except: ["ENERGYMETER", "GASMETER"], unknownSystem: true },
  { entity: "IfcFlowInstrument", except: ["AMMETER", "FREQUENCYMETER", "PHASEANGLEMETER", "POWERFACTORMETER", "VOLTMETER", "VOLTMETER_PEAK", "VOLTMETER_RMS"], unknownSystem: true },
  { entity: "IfcSensor", except: ["FIRESENSOR", "HEATSENSOR", "SMOKESENSOR"], unknownSystem: true },
  // The systems of a file that are its work.
  { entity: IFC_SYSTEM, only: ["FIREPROTECTION", "SIGNAL"] },
  // The classes older files use for any service: the object's type or system says whose (`ifcObjectDisciplines`).
  ...importedClassesNamed("IfcFlowSegment", "IfcFlowFitting", "IfcFlowTerminal", "IfcFlowController", "IfcDistributionElement", "IfcDistributionFlowElement"),
];

export const FIRE_PROTECTION_DISCIPLINES: readonly DisciplineDef[] = [
  { id: "fire_protection", label: "Fire protection", group: MEP, display: { colour: "#dc2626" }, defaultResponsibleRole: "Fire protection engineer of record", ifc: { systemType: "FIREPROTECTION" }, sheetPrefixes: ["FP"], importedClasses: FIRE_PROTECTION_CLASSES, linkedServices: ["civil.fire_water"] },
  { id: "fire_alarm", label: "Fire alarm", parent: "fire_protection", group: MEP, display: { colour: "#ea580c" }, defaultResponsibleRole: "Fire alarm engineer of record", ifc: { systemType: "FIREPROTECTION", name: "Fire alarm" } },
  { id: "fire_sprinkler", label: "Fire sprinkler", parent: "fire_protection", group: MEP, display: { colour: "#b91c1c" }, defaultResponsibleRole: "Fire sprinkler engineer of record", ifc: { systemType: "FIREPROTECTION", name: "Fire sprinkler" } },
];

const dist = (predefinedType: string) => ({ system: "IfcDistributionSystem" as const, predefinedType });

/** Stored system kinds since the service registry (written only to a peer that reads `SERVICES_REGISTRY_FEATURE`). */
export const FIRE_PROTECTION_SERVICE_ROWS: readonly ServiceRow[] = [
  { id: "fire_protection_wet", label: "Fire protection, wet", discipline: "fire_protection", medium: "liquid", regime: "pressure", connector: "pipe", quantities: ["load.gpm_fixed"], asSystem: true, asLoad: false, ifc: dist("FIREPROTECTION"), graphics: { colour: "#e53935", pattern: "solid" }, feature: SERVICES_REGISTRY_FEATURE, flowUnit: "GPM" },
  { id: "fire_protection_dry", label: "Fire protection, dry", discipline: "fire_protection", medium: "liquid", regime: "pressure", connector: "pipe", quantities: ["load.gpm_fixed"], asSystem: true, asLoad: false, ifc: dist("FIREPROTECTION"), graphics: { colour: "#ef6c00", pattern: "dashed" }, feature: SERVICES_REGISTRY_FEATURE, flowUnit: "GPM" },
];

/** Default repeating inline schematic codes for fire protection services. */
export const FIRE_PROTECTION_SERVICE_LINE_CODES: readonly ServiceLineCodeDef[] = [
  { id: "fire_protection.fire_protection_wet", serviceId: "fire_protection_wet", lineCode: "FP" },
  { id: "fire_protection.fire_protection_dry", serviceId: "fire_protection_dry", lineCode: "FPD" },
];

/** A linked model's sprinklers and their piping show in plans as MEP does: up to the view's top, and in ceiling plans. */
export const FIRE_PROTECTION_LINKED_PLAN_DISPLAY: readonly LinkedPlanDisplayRow[] = [
  { id: "fire_protection.heads", label: "Sprinklers and fire suppression terminals", ifcEntities: ["IFCFIRESUPPRESSIONTERMINAL"], drawAs: "symbol", cut: true, below: true, above: true, ceilingPlan: true },
];

export const FIRE_PROTECTION_PACK: Pack = definePack(FIRE_PROTECTION_MANIFEST, [
  contribute(PACK_READ_POINT, [FP_PIN, FP_SCHEDULE, FP_PREPARE_TEE, FP_PREPARE_SUPPLY, FP_COMPARE_CASES]),
  contribute(FORM_SCHEDULE_POINT, [FP_MINIMUM, FP_BALANCED, FP_LOSSES, FP_MINIMUM_CASES]),
  contribute(PART_TYPE_POINT, sprinklerHeads(BUILTIN_LIBRARY_VERSION).map((entry) => ({ entry }))),
  contribute(DISCIPLINE_POINT, FIRE_PROTECTION_DISCIPLINES),
  contribute(SERVICE_POINT, FIRE_PROTECTION_SERVICE_ROWS),
  contribute(SERVICE_LINE_CODE_POINT, FIRE_PROTECTION_SERVICE_LINE_CODES),
  contribute(LINKED_PLAN_DISPLAY_POINT, FIRE_PROTECTION_LINKED_PLAN_DISPLAY),
]);
