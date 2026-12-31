import { activeClassRegistry, IMPORT_OBJECT_EVIDENCE_PER_OUTCOME, MATERIAL_ID_KEY, MESH_GEOMETRY, matchesStatedRunLength, paramUnitBinding, pipeMaterialWordKey, recordImportObjectEvidence, runSizeSchema, type ImportFeature, type ImportGroup, type ImportGroupLink, type ImportGroupStated, type ImportPort, type ImportPortSize, type ImportProduct, type ImportSource, type ImportUnreadableObject, type ImportValue, type ImportValueParameter, type ImportValueSets, type IfcKeptMeasure, type IfcKeptProperty, type IfcKeptQuantityKind, type IfcKeptScalar, type IfcKeptSet, type IfcKeptValue, type ParamValue, type ImportPoint, type ImportMesh, type ImportWholeRef } from "@permitzip/bim-kernel";
import { UNITS, parameterUnit, fromCanonical, fromSI, isUnitCode, kindsOfUnit, measure, toSI, unitAllowed, type Measure, type Quantity, type UnitCode } from "@permitzip/bim-units";
import { isIfcGuid } from "../guid";
import { boxClass, generalEntitiesOf, isPhysicalEntity, PIECED_ENTITIES, refinedComponentCategory } from "../mapping";
import { collectSpatialLevels, FACILITY_PART_STEP_TYPES, FACILITY_ROOT_STEP_TYPES } from "../facility-tree";
import { readStep, type ReadEntity, type StepFile, type StepToken } from "../read";
import { fittingMakeOf } from "../fitting-params";
import { SYSTEM_SLOPE_BANDS, readSystemSlopeBands } from "../system-slope-evidence";
import { SYSTEM_PIPE_PLAN_HEADINGS, readSystemPipePlanHeadings } from "../system-heading-evidence";
import { ENVELOPE_THERMAL_PSET, GLAZING_AUXILIARY, GLAZING_PSET, LEGACY_GLAZING_PSET, OPENING_GLAZING_AREA, OPENING_GLAZING_AREA_HOME, OPTICAL_PROPERTIES, SEASONAL_U_PROPERTIES, SHGC_PROPERTY, THERMAL_TRANSMITTANCE, THERMAL_UNIT_TYPE, glassLabel, glassLayerCount, openingThermalPset, opticalFraction, positiveGlassLength, shgcFraction } from "../glazing-pset";
import { decodeHandoverDurationYears, handoverPartParameter, isDerivedHandoverProperty, isDurationHandoverProperty } from "../warranty-pset";
import { isParameterKeysSet, parameterKeys, type KeyCandidate } from "../parameter-keys";
import { CONNECTOR_KIND, CONNECTOR_SET, RATED_VOLTAGES, UNMAPPED_PARAMETER_SET, baselinePartParameter } from "../properties";
import { fileUnitCode, isRatioMeasure, measureOf, unitTypeOfMeasure } from "../units";
import { ifcEntityName, isInstantiableEntity, ownAttributes, turnedOperation, type StatedEnumAttribute } from "../schema-ifc4x3";
import { specificEntityOf } from "./legacy-entities";
import { GeometryReader, IDENTITY, boundsIn, boundsOf, compose, hostFrame, type Frame } from "./geometry";
import { boxEvidence, pieceEvidence } from "./box-evidence";
import { hasGlazedLeaf, stylesByItem } from "./glazed-leaf";
import { cutsUnread } from "./side-cuts";
import { buildAlignmentNestsIndex, readSemanticAlignment, resolveLinearStation, type AlignmentCurveCache } from "./alignment-reader";
import { refs, str } from "./step-values";
import { classificationRefsByObject } from "./classification-refs";
import { readWorkSchedules } from "./work-schedule";
import { isLayerMaterial, readMaterialLayers } from "./material-layers";
import { readOneMaterial } from "./material-style";
import { namedFlexible, revitNominalMm, revitPipeMaterialOf, revitSystemGroup, revitSystemKey, revitSystemOf, statedRunLengthMm, writtenSizesMm } from "./revit-mep";

/** Read as "its shape is …": a faced box whose stated length names none of its edges, or more than one. */
const FACED_BOX_UNREAD = "a box of flat faces, and the file states no length that is one of its edges alone, so which way it runs is unknown";

/** The group entities that are systems, as the file writes them. */
const SYSTEM_GROUPS = new Set(["IFCSYSTEM", "IFCDISTRIBUTIONSYSTEM", "IFCDISTRIBUTIONCIRCUIT", "IFCBUILDINGSYSTEM"]);

/**
 * Read a linked IFC model into the importer's neutral products (round 9
 * I9): storeys, groups (distribution systems), and every placed product with
 * its storey, type, host opening, groups, property sets, material, ports and
 * the shape the geometry reader understood. Pure TypeScript over the STEP
 * reader, no wasm; deterministic. Never decides what anything becomes.
 */

export interface IfcReadOptions {
  /** The linked model version the products come from. */
  readonly sourceId: string;
  readonly label: string;
  readonly disciplines: readonly string[];
  /** How the linked model sits in the host (its placement and adjustment), mm and degrees, applied after units. */
  readonly placement?: { readonly dx: number; readonly dy: number; readonly dz: number; readonly rotationDeg: number };
  /** Checked between products; true stops the read with `IfcReadCancelled`. */
  readonly isCancelled?: () => boolean;
  /** Keep bounded per-object read failures for a proposal receipt. */
  readonly collectObjectEvidence?: boolean;
  /** Stream every unreadable occurrence before aggregation, without growing the bounded receipt. */
  readonly onUnreadable?: (stepId: number, entity: string, reason: string) => void;
}

export class IfcReadCancelled extends Error {
  constructor() {
    super("The conversion was stopped.");
    this.name = "IfcReadCancelled";
  }
}

/** Entities that are places or holes, not products (storeys are read as storeys). */
const NOT_PRODUCTS = new Set([
  "IFCSITE", "IFCBUILDING", "IFCBUILDINGSTOREY", ...FACILITY_ROOT_STEP_TYPES, ...FACILITY_PART_STEP_TYPES,
  "IFCOPENINGELEMENT", "IFCOPENINGSTANDARDCASE",
  "IFCVOIDINGFEATURE", "IFCDISTRIBUTIONPORT", "IFCVIRTUALELEMENT", "IFCANNOTATION", "IFCGRIDAXIS",
  "IFCALIGNMENTHORIZONTAL", "IFCALIGNMENTVERTICAL", "IFCALIGNMENTCANT", "IFCALIGNMENTSEGMENT",
]);

const PLACEMENTS = new Set(["IFCLOCALPLACEMENT", "IFCGRIDPLACEMENT", "IFCLINEARPLACEMENT"]);

/** STEP's upper-case name as the schema spells it; IFC2X3 / IFC4 "standard case" subtypes read as their base entity. */
export function schemaEntity(upper: string): string {
  if (upper === "IFCOPENINGSTANDARDCASE") return "IfcOpeningElement";
  const base = upper.replace(/(STANDARDCASE|ELEMENTEDCASE)$/, "");
  const known = ifcEntityName(base);
  if (known) return known;
  const special: Readonly<Record<string, string>> = { IFCSPACE: "IfcSpace", IFCGRID: "IfcGrid", IFCSYSTEM: "IfcSystem" };
  return special[base] ?? `Ifc${base.slice(3).charAt(0)}${base.slice(4).toLowerCase()}`;
}

/** Recognize a product occurrence by class even when its placement or body is absent. */
export function isProductClass(written: string): boolean {
  return written === "IfcSpace" || written === "IfcGrid" || written === "IfcAlignment" ||
    (!written.endsWith("Type") && isInstantiableEntity(written));
}

function enumOf(t: StepToken | undefined): string | null {
  return t?.kind === "enum" ? t.value.toUpperCase() : null;
}

function globalIdOf(e: ReadEntity): string | null {
  return str(e.args[0]);
}

function value(t: StepToken | undefined): ParamValue | null {
  if (!t) return null;
  if (t.kind === "typed") {
    if (t.value.kind === "enum") return t.value.value === "T" ? true : t.value.value === "F" ? false : null;
    return value(t.value);
  }
  if (t.kind === "string") return t.value;
  if (t.kind === "number") return t.value;
  if (t.kind === "enum") return t.value === "T" ? true : t.value === "F" ? false : t.value;
  return null;
}

/** Geometry import may assume metres when the file omits its units. A writer must never make that assumption. */
export function lengthScale(file: StepFile): number {
  const project = [...file.entities.values()].find((e) => e.type === "IFCPROJECT");
  const assignment = project ? file.entities.get(refs(project.args[8])[0] ?? -1) : undefined;
  for (const id of refs(assignment?.args[0])) {
    const scale = lengthUnitScale(file, file.entities.get(id));
    if (scale !== null) return scale;
  }
  return 1000;
}

/** One unambiguous, measured length unit for an edit in the file's own coordinates, or why there is none. */
export function resolvedLengthScale(file: StepFile): number | string {
  const projects = [...file.entities.values()].filter(e => e.type === "IFCPROJECT");
  if (projects.length !== 1) return `it has ${projects.length} projects`;
  const ref = projects[0]?.args[8];
  const assignment = ref?.kind === "ref" ? file.entities.get(ref.id) : undefined;
  const list = assignment?.type === "IFCUNITASSIGNMENT" ? assignment.args[0] : undefined;
  if (list?.kind !== "list" || list.items.some(t => t.kind !== "ref" || !file.entities.has(t.id))) return "its list of units can't be read";
  const units = refs(list).map(id => file.entities.get(id)).filter(u => enumOf(u?.args[1]) === "LENGTHUNIT");
  if (units.length !== 1) return `it has ${units.length === 0 ? "no length unit" : `${units.length} length units`}`;
  return lengthUnitScale(file, units[0], true) ?? "its length unit doesn't say how long it is";
}

/** Millimetres per file length, following conversion factors rather than trusting a display name. */
function lengthUnitScale(file: StepFile, u: ReadEntity | undefined, requireMeasure = false): number | null {
  if (!u || enumOf(u.args[1]) !== "LENGTHUNIT") return null;
  const factor = siFactor(file, u, 0, true);
  const mm = factor === null ? NaN : factor * 1000;
  if (Number.isFinite(mm) && mm > 0) return mm;
  // Older links may have only a conventional name. Preserve that import fallback for viewing, never for writing.
  if (!requireMeasure && u.type === "IFCCONVERSIONBASEDUNIT") {
    const name = str(u.args[2])?.toUpperCase();
    if (name === "FOOT" || name === "FEET") return 304.8;
    if (name === "INCH") return 25.4;
  }
  return null;
}

/**
 * What a port on a part connects to, from its PredefinedType (IfcDistributionPortTypeEnum): a part-connector domain
 * of the service registry. A cable carrier (conduit, tray) is a kind of run; what plugs into a part is electrical,
 * as the kernel's `connectorDomainOf` has it.
 */
const PORT_CONNECTS: Readonly<Record<string, string>> = { DUCT: "duct", PIPE: "pipe", CABLE: "electrical", CABLECARRIER: "electrical" };

/**
 * What a port connects to, from the standard property set it carries (`Pset_DistributionPortTypeDuct` is a duct
 * port's): for a port with no PredefinedType of its own, as in IFC2X3. Longest name first, so a cable carrier isn't a cable.
 */
const PORT_SET_CONNECTS: readonly (readonly [string, string])[] = [
  ["TypeCableCarrier", "electrical"],
  ["TypeCable", "electrical"],
  ["TypeDuct", "duct"],
  ["TypePipe", "pipe"],
];

/** The standard port property sets a port's size, flow and voltage are read from (`Pset_DistributionPortTypeDuct`, `…TypePipe`, `…TypeCable` and their kin). */
const PORT_SETS = "Pset_DistributionPort";

/** `ConductorFunction` values that are a line conductor: an electrical port takes one breaker pole for each. */
const LINE_CONDUCTOR = /^PHASE_L[123]$/;

/** The standard sets' lengths that say a port's opening. */
const PORT_LENGTHS: ReadonlySet<string> = new Set(["NominalWidth", "NominalHeight", "NominalDiameter", "OuterDiameter"]);

/** The unit a connector counts its design flow in, by what it connects to: what the exporter writes `VolumetricFlowRate` from. */
const PORT_FLOW_UNIT: Readonly<Record<string, UnitCode>> = { duct: "cfm", pipe: "gpm" };

/**
 * A pipe connector whose system counts something other than gallons per minute: the exporter writes its number as the
 * property a pipe carries it in (#1315). Fixture units are plain numbers; a gas load is a power, read back as MBH.
 */
const PORT_PIPE_LOADS: readonly { readonly name: string; readonly unit: UnitCode | null }[] = [
  { name: "SupplyFixtureUnits", unit: null },
  { name: "DrainageFixtureUnits", unit: null },
  { name: "GasLoad", unit: "MBH" },
];
const PORT_PIPE_LOAD_SETS: ReadonlySet<string> = new Set(["MutinyBIM_FixtureUnits", "MutinyBIM_Run"]);

const SI_PREFIX: Readonly<Record<string, number>> = {
  EXA: 1e18, PETA: 1e15, TERA: 1e12, GIGA: 1e9, MEGA: 1e6, KILO: 1e3, HECTO: 1e2, DECA: 10,
  DECI: 1e-1, CENTI: 1e-2, MILLI: 1e-3, MICRO: 1e-6, NANO: 1e-9, PICO: 1e-12, FEMTO: 1e-15, ATTO: 1e-18,
};

/** The power an SI unit name raises its metre to: a prefix on it counts that many times (a milli cubic metre is a millimetre cubed). */
const SI_NAME_POWER: Readonly<Record<string, number>> = { SQUARE_METRE: 2, CUBIC_METRE: 3 };

/**
 * How many SI units one of a file unit is: an SI unit with its prefix, a unit converted from another (a foot, a
 * US gallon, a minute), or one derived from others (cubic feet per minute). Null: not a unit this reads.
 */
function siFactor(file: StepFile, u: ReadEntity | undefined, depth = 0, lengthOnly = false): number | null {
  if (!u || depth > 4) return null;
  if (lengthOnly && (enumOf(u.args[1]) !== "LENGTHUNIT" || (u.type !== "IFCSIUNIT" && u.type !== "IFCCONVERSIONBASEDUNIT"))) return null;
  if (u.type === "IFCSIUNIT") {
    const prefix = enumOf(u.args[2]);
    const name = enumOf(u.args[3]) ?? "";
    if (lengthOnly && (name !== "METRE" || (!prefix && u.args[2]?.kind !== "null"))) return null;
    const scale = prefix ? (SI_PREFIX[prefix] ?? null) : 1;
    if (scale === null) return null;
    // The SI unit of mass is the kilogram, and IFC names the gram.
    return scale ** (SI_NAME_POWER[name] ?? 1) * (name === "GRAM" ? 1e-3 : 1);
  }
  if (u.type === "IFCCONVERSIONBASEDUNIT" || u.type === "IFCCONVERSIONBASEDUNITWITHOFFSET") {
    const measure = file.entities.get(refs(u.args[3])[0] ?? -1);
    const factor = measure ? value(measure.args[0]) : null;
    if (lengthOnly && (u.args[3]?.kind !== "ref" || measure?.type !== "IFCMEASUREWITHUNIT" ||
      measure.args[1]?.kind !== "ref" || measure.args[0]?.kind !== "typed" ||
      unitTypeOfMeasure(measure.args[0].type) !== "LENGTHUNIT")) return null;
    const base = measure ? siFactor(file, file.entities.get(refs(measure.args[1])[0] ?? -1), depth + 1, lengthOnly) : null;
    return typeof factor === "number" && factor > 0 && base !== null ? factor * base : null;
  }
  if (u.type === "IFCDERIVEDUNIT") {
    let out = 1;
    for (const id of refs(u.args[0])) {
      const element = file.entities.get(id);
      const base = siFactor(file, file.entities.get(refs(element?.args[0])[0] ?? -1), depth + 1);
      const exponent = value(element?.args[1]);
      if (base === null || typeof exponent !== "number") return null;
      out *= base ** exponent;
    }
    return out;
  }
  return null;
}

/** Powers of the SI base units, in IfcDimensionalExponents order: length, mass, time, current, temperature, amount, luminous intensity. */
type Dimensions = readonly [number, number, number, number, number, number, number];

/** The dimensions of the SI unit names a derived unit is commonly built from. A name not here is not read. */
const SI_NAME_DIMENSIONS: Readonly<Record<string, Dimensions>> = {
  METRE: [1, 0, 0, 0, 0, 0, 0], SQUARE_METRE: [2, 0, 0, 0, 0, 0, 0], CUBIC_METRE: [3, 0, 0, 0, 0, 0, 0],
  GRAM: [0, 1, 0, 0, 0, 0, 0], SECOND: [0, 0, 1, 0, 0, 0, 0], AMPERE: [0, 0, 0, 1, 0, 0, 0],
  KELVIN: [0, 0, 0, 0, 1, 0, 0], DEGREE_CELSIUS: [0, 0, 0, 0, 1, 0, 0], MOLE: [0, 0, 0, 0, 0, 1, 0], CANDELA: [0, 0, 0, 0, 0, 0, 1],
  WATT: [2, 1, -3, 0, 0, 0, 0], JOULE: [2, 1, -2, 0, 0, 0, 0], NEWTON: [1, 1, -2, 0, 0, 0, 0], PASCAL: [-1, 1, -2, 0, 0, 0, 0],
};

/** A thermal transmittance, W/(m²·K): kg·s⁻³·K⁻¹. */
const THERMAL_TRANSMITTANCE_DIMENSIONS: Dimensions = [0, 1, -3, 0, -1, 0, 0];

const TEMPERATURE_UNIT_TYPE = "THERMODYNAMICTEMPERATUREUNIT";

/** The bim-units base dimensions in IfcDimensionalExponents order. */
const IFC_DIMENSION_ORDER = ["L", "M", "T", "I", "Th", "N", "J"] as const;

/**
 * The dimensions of a file unit, from the SI units it is built of: a derived unit adds its elements' dimensions times
 * their exponents, and a converted unit has its base unit's. Null: a unit this can't take apart.
 */
function dimensionsOf(file: StepFile, u: ReadEntity | undefined, depth = 0): Dimensions | null {
  if (!u || depth > 4) return null;
  if (u.type === "IFCSIUNIT") return SI_NAME_DIMENSIONS[enumOf(u.args[3]) ?? ""] ?? null;
  if (u.type === "IFCCONVERSIONBASEDUNIT" || u.type === "IFCCONVERSIONBASEDUNITWITHOFFSET") {
    const measure = file.entities.get(refs(u.args[3])[0] ?? -1);
    return measure ? dimensionsOf(file, file.entities.get(refs(measure.args[1])[0] ?? -1), depth + 1) : null;
  }
  if (u.type === "IFCDERIVEDUNIT") {
    const out: { -readonly [K in keyof Dimensions]: Dimensions[K] } = [0, 0, 0, 0, 0, 0, 0];
    for (const id of refs(u.args[0])) {
      const element = file.entities.get(id);
      const base = dimensionsOf(file, file.entities.get(refs(element?.args[0])[0] ?? -1), depth + 1);
      const exponent = value(element?.args[1]);
      if (base === null || typeof exponent !== "number") return null;
      for (const i of [0, 1, 2, 3, 4, 5, 6] as const) out[i] += base[i] * exponent;
    }
    return out;
  }
  return null;
}

/** The unit type each kind of quantity in a quantity set is measured in (a plain number has none). */
const QUANTITY_UNIT_TYPE: Readonly<Record<string, string | null>> = {
  IFCQUANTITYLENGTH: "LENGTHUNIT",
  IFCQUANTITYAREA: "AREAUNIT",
  IFCQUANTITYVOLUME: "VOLUMEUNIT",
  IFCQUANTITYWEIGHT: "MASSUNIT",
  IFCQUANTITYTIME: "TIMEUNIT",
  IFCQUANTITYCOUNT: "COUNTUNIT",
  IFCQUANTITYNUMBER: null,
};

/** The kind of each quantity a quantity set can hold. */
const KEPT_QUANTITY_KIND: Readonly<Record<string, IfcKeptQuantityKind>> = {
  IFCQUANTITYLENGTH: "length",
  IFCQUANTITYAREA: "area",
  IFCQUANTITYVOLUME: "volume",
  IFCQUANTITYWEIGHT: "weight",
  IFCQUANTITYTIME: "time",
  IFCQUANTITYCOUNT: "count",
  IFCQUANTITYNUMBER: "number",
};

/** The exporter's own sets start so. What in one is a parameter's value has a key or a known home; the rest is read by whatever else understands that set. */
const OWN_SETS = "MutinyBIM_";

/**
 * The unit a parameter stores a number in, when it is one IFC has no measure for (a percentage, a rating in
 * volt-amperes, a bare number) or a count. The exporter writes such a number as it is stored, so a plain number
 * the file names that parameter for is in that unit. Null: the unit is one a file states, so a plain number isn't in it.
 */
function unstatedUnit(parameter: ImportValueParameter): string | null {
  if (parameter.kind !== "number") return null;
  const unit = paramUnitBinding(parameterUnit(parameter))?.unit;
  if (!unit) return null;
  const type = measureOf(1, unit).unitType;
  return type === null || type === "COUNTUNIT" ? unit : null;
}

/** The set the exporter writes on a distribution system: which of the model's system kinds and classes it is (`Kind`, `Class`). */
const SYSTEM_SET = "MutinyBIM_System";

/** What that set says of a group, or null when it says nothing (a file another tool wrote). */
function groupStated(set: Readonly<Record<string, ParamValue>> | undefined, own: ReadonlyMap<string, ParamValue> | null): ImportGroupStated | null {
  const text = (key: string): string | null => {
    const v = set?.[key];
    return typeof v === "string" && v.trim() !== "" ? v.trim() : null;
  };
  const systemKind = text("Kind");
  const classId = text("Class");
  const pipeSlopeBands = systemKind ? readSystemSlopeBands(set?.[SYSTEM_SLOPE_BANDS]) : undefined;
  // A merged/ambiguous property bag is not evidence for enabling arbitrary headings.
  const pipePlanHeadings = systemKind && own?.get("Kind") === systemKind ? readSystemPipePlanHeadings(own.get(SYSTEM_PIPE_PLAN_HEADINGS)) : undefined;
  return systemKind || classId ? { systemKind, classId, ...(pipeSlopeBands ? { pipeSlopeBands } : {}), ...(pipePlanHeadings !== undefined ? { pipePlanHeadings } : {}) } : null;
}

/** The set the exporter writes on a group that is a served-from link: which member feeds the rest, from which output and positions. */
const LINK_SET = "MutinyBIM_Circuit";

/** What that set says of a group, or null when the group has none (a file another tool wrote). */
function groupLink(set: Readonly<Record<string, ParamValue>> | undefined): ImportGroupLink | null {
  if (!set) return null;
  const text = (key: string): string | null => {
    const v = set[key];
    return typeof v === "string" && v.trim() !== "" ? v.trim() : null;
  };
  const positions = (text("Positions") ?? "").split(",").map((p) => Number(p.trim())).filter((n) => Number.isInteger(n) && n > 0);
  const memberConnectors = byMember(text("MemberConnectors"));
  const memberPorts = byMember(text("MemberPorts"));
  return {
    adapter: text("Adapter"),
    role: text("Role"),
    sourceId: text("Source"),
    sourcePort: text("SourcePort"),
    positions,
    ...(memberConnectors ? { memberConnectors } : {}),
    ...(memberPorts ? { memberPorts } : {}),
  };
}

/** A JSON object of text by member GlobalId (`MemberConnectors`, `MemberPorts`), or null when there is none or it can't be read. */
function byMember(json: string | null): Readonly<Record<string, string>> | null {
  if (!json) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
  const out: Record<string, string> = {};
  for (const [member, v] of Object.entries(parsed)) if (typeof v === "string" && v.trim() !== "") out[member] = v.trim();
  return Object.keys(out).length > 0 ? out : null;
}

/** The set the exporter writes on a member placed by a line: which face of its section that line is (`Vertical`). */
const PLACEMENT_SET = "MutinyBIM_Placement";
/** What our own file says of a beam whose stated depth is square to it. */
const DEPTH_SQUARE_TO_MEMBER = "SquareToMember";
/** A stated depth in mm, or null when it can't be one. Kept finer than the file's shapes are, so a size comes back as it was given. */
function squareDepthMm(depth: Quantity<"length">): number | null {
  const mm = Math.round(fromSI(depth, "mm") * 1e4) / 1e4;
  return mm > 0 && mm <= 100_000 ? mm : null;
}

/** What that set says of a member's line, or null when it says nothing (a file another tool wrote). */
function lineFaceOf(set: Readonly<Record<string, ParamValue>> | undefined): "top" | "center" | "bottom" | null {
  const v = set?.Vertical;
  return v === "top" || v === "center" || v === "bottom" ? v : null;
}

/** The set the exporter writes on an element that names its class: which of the model's classes it is (`Class`). */
const ELEMENT_SET = "MutinyBIM_Element";

/** Whether a class named in the file takes back the products it was written for (`ObjectClassIfc.importsStated`). */
const asksForItsOwn = (classId: string | null): boolean => classId !== null && activeClassRegistry().getClass(classId)?.ifc?.importsStated === true;

/** The class that set names, or null when it names none (a file another tool wrote). */
function statedClassOf(set: Readonly<Record<string, ParamValue>> | undefined): string | null {
  const v = set?.Class;
  return typeof v === "string" && v.trim() !== "" ? v.trim() : null;
}

/** What a stair is drawn from: its flights, and its slabs (landings, whatever type the file gives them). */
const isFlightOrLanding = (e: ReadEntity | undefined): boolean => e?.type === "IFCSTAIRFLIGHT" || e?.type === "IFCSLAB" || e?.type === "IFCSLABSTANDARDCASE";

/** A predefined type that says nothing: left out, or NOTDEFINED. */
const unset = (predefined: string | null): boolean => predefined === null || predefined === "NOTDEFINED";

/** Where a type object's own attributes start: after the shared prefix and its ElementType. */
const TYPE_OWN_START = 9;

/** The PredefinedType of a product's type object, or null when the type has none (an IFC2X3 style, a property-only type). */
function typePredefined(type: ReadEntity | undefined): string | null {
  if (!type || !type.type.endsWith("TYPE")) return null;
  const name = ifcEntityName(type.type);
  const i = name ? ownAttributes(name).indexOf("PredefinedType") : -1;
  return i >= 0 ? enumOf(type.args[TYPE_OWN_START + i]) : null;
}

/** The source must have the same occurrence and type slots the standard writers will use. */
function partClassOf(e: ReadEntity, entity: string, type: ReadEntity | undefined, schema: string): ImportProduct["partExportClass"] {
  if (e.type !== entity.toUpperCase() || !ifcEntityName(entity)) return;
  const index = ownIndex(entity, "PredefinedType");
  if (index === null) return;
  // A stair flight's riser and tread data cannot be carried by a generic part.
  if (e.args.slice(8, index).some((v) => v.kind !== "null")) return;
  const legacy = schema.startsWith("IFC2X3");
  if (type && (!isIfcGuid(globalIdOf(type)) || (legacy && entity === "IfcBuildingElementPart"))) return;
  // In IFC2X3 most of these classes had no PredefinedType of their own; a covering, a railing and a slab did.
  const omitted = legacy && entity !== "IfcCovering" && entity !== "IfcRailing" && entity !== "IfcSlab";
  if (e.args.length !== index + (omitted ? 0 : 1)) return;
  const slot = e.args[index];
  if (!omitted && slot?.kind !== "null" && slot?.kind !== "enum") return;
  const occurrence = enumOf(slot);
  const assigned = type ? typePredefined(type) : occurrence ?? "NOTDEFINED";
  if (!assigned) return;
  const values = { occurrence, type: assigned };
  const mapping = boxClass(entity, values, schema);
  if (!mapping || (type && (type.type !== mapping.typeEntity?.toUpperCase() || type.args.length !== TYPE_OWN_START + 1))) return;
  return values;
}

/** The attribute index of a named own attribute after the 8-attribute element prefix (null when the entity doesn't have it). */
function ownIndex(entity: string, name: string): number | null {
  // Only element entities share the 8-attribute prefix; a space or a grid doesn't.
  if (!ifcEntityName(entity)) return null;
  const i = ownAttributes(entity).indexOf(name);
  return i >= 0 ? 8 + i : null;
}

/** The occurrence's own counts and dimensions are independent of any common property set. */
function flightAttributes(e: ReadEntity, scale: number): Record<string, Measure> {
  const attrs: Record<string, Measure> = {};
  for (const key of ["NumberOfRisers", "NumberOfTreads", "RiserHeight", "TreadLength"]) {
    const index = ownIndex("IfcStairFlight", key);
    const v = index === null ? null : value(e.args[index]);
    if (typeof v !== "number" || !Number.isFinite(v)) continue;
    attrs[key] = key === "RiserHeight" || key === "TreadLength" ? measure("length", v * scale, "mm") : measure("count", v, "ea");
  }
  return attrs;
}

/** Revit's own length unit, which some of its exports write a flight's lengths in whatever unit the file states. */
const REVIT_FOOT_MM = 304.8;

const fromRevit = (app: ReadEntity): boolean => [app.args[2], app.args[3]].some((name) => /\brevit\b/i.test(str(name) ?? ""));

const OPENING_ENUMS = {
  IfcDoor: { attribute: "OperationType", userDefined: "UserDefinedOperationType", type: "IFCDOORTYPE", style: "IFCDOORSTYLE", styleIndex: 8 },
  // The retired window style called its partitioning "OperationType", after ConstructionType.
  IfcWindow: { attribute: "PartitioningType", userDefined: "UserDefinedPartitioningType", type: "IFCWINDOWTYPE", style: "IFCWINDOWSTYLE", styleIndex: 9 },
} as const;

/** An opening takes the enum on its assigned type first. IFC2X3 occurrences have no such attribute. */
function openingEnum(entity: "IfcDoor" | "IfcWindow", occurrence: ReadEntity, type: ReadEntity | undefined, legacy: boolean): Partial<Record<StatedEnumAttribute, { value: string; userDefined?: string }>> | undefined {
  const row = OPENING_ENUMS[entity];
  const defined = (e: ReadEntity, index: number | null, userIndex?: number | null) => {
    if (index === null) return undefined;
    const value = enumOf(e.args[index]);
    if (value === null || value === "NOTDEFINED") return undefined;
    const label = value === "USERDEFINED" && userIndex != null ? str(e.args[userIndex])?.trim().slice(0, 255) : undefined;
    return { value, ...(label ? { userDefined: label } : {}) };
  };
  let stated;
  if (type?.type === row.style) stated = defined(type, row.styleIndex);
  else if (type?.type === row.type && !legacy) {
    const own = ownAttributes(type.type);
    stated = defined(type, TYPE_OWN_START + own.indexOf(row.attribute), TYPE_OWN_START + own.indexOf(row.userDefined));
  }
  if (!stated && !legacy) stated = defined(occurrence, ownIndex(entity, row.attribute), ownIndex(entity, row.userDefined));
  return stated ? { [row.attribute]: stated } : undefined;
}

/** The height a storey states for its floor (`Elevation`), mm; null when it states none, or something that isn't a number. */
function statedElevation(storey: ReadEntity, scale: number): number | null {
  const v = value(storey.args[9]);
  const mm = typeof v === "number" ? v * scale : NaN;
  return Number.isFinite(mm) ? mm : null;
}

export function readIfcSource(text: string, opts: IfcReadOptions): ImportSource {
  return readIfcStepSource(readStep(text), opts);
}

export function readIfcStepSource(file: StepFile, opts: IfcReadOptions): ImportSource {
  const boxSchema = file.schemas.length === 1 ? file.schemas[0]?.toUpperCase() : undefined;
  const legacy = file.schemas.some((name) => name.toUpperCase().startsWith("IFC2X3"));
  const scale = lengthScale(file);
  const geo = new GeometryReader(file, scale, () => projectUnit("PLANEANGLEUNIT"));
  const host = hostFrame(opts.placement);
  const byType = new Map<string, ReadEntity[]>();
  for (const e of file.entities.values()) {
    const list = byType.get(e.type) ?? [];
    list.push(e);
    byType.set(e.type, list);
  }
  const all = (type: string): readonly ReadEntity[] => byType.get(type) ?? [];
  // A federated file can name several applications. Prefer the occurrence's authoring application.
  const applications = all("IFCAPPLICATION");
  const revitOnly = applications.length > 0 && applications.every(fromRevit);
  const revitFeet = (e: ReadEntity): boolean => {
    if (Math.abs(scale - REVIT_FOOT_MM) <= 1e-6) return false;
    const history = file.entities.get(refs(e.args[1])[0] ?? -1);
    if (history?.type !== "IFCOWNERHISTORY") return revitOnly;
    const app = file.entities.get(refs(history.args[6])[0] ?? refs(history.args[1])[0] ?? -1);
    return app?.type === "IFCAPPLICATION" && fromRevit(app);
  };
  let itemStyles: ReturnType<typeof stylesByItem> | undefined;
  const gid = (id: number): string | null => {
    const e = file.entities.get(id);
    return e ? globalIdOf(e) : null;
  };
  const world = (placement: StepToken | undefined): Frame => compose(host, geo.placement(placement));

  // Positioning is independent of containment and STEP order. A conflicting
  // or dangling reference cannot establish a unique track-relative frame.
  const positioning = new Map<number, string | null>();
  const positioningAxes = new Map<string, ReadEntity>();
  for (const rel of all("IFCRELPOSITIONS")) {
    const link = rel.args[4], products = rel.args[5];
    const axis = link?.kind === "ref" ? file.entities.get(link.id) : undefined;
    const id = axis?.type === "IFCALIGNMENT" && products?.kind === "list" ? globalIdOf(axis) : null;
    if (axis && id) positioningAxes.set(id, axis);
    for (const child of refs(products)) {
      const prior = positioning.get(child);
      positioning.set(child, prior === undefined || prior === id ? id : null);
    }
  }

  const linearCurves: AlignmentCurveCache = new Map();
  function stationOf(product: ReadEntity, placement: ReadEntity | undefined): ImportProduct["positioningStation"] {
    const basis = positioning.get(product.id);
    if (!basis || placement?.type !== "IFCLINEARPLACEMENT") return;
    const entity = (t: StepToken | undefined) => t?.kind === "ref" ? file.entities.get(t.id) : undefined;
    const axis = entity(placement.args[1]);
    if (axis?.type !== "IFCAXIS2PLACEMENTLINEAR") return;
    const curve = entity(entity(axis.args[0])?.args[4]);
    const shape = entity(positioningAxes.get(basis)?.args[6]);
    if (!curve || !shape) return;
    const matches = refs(shape.args[2]).some(id => {
      const rep = file.entities.get(id);
      return rep?.type === "IFCSHAPEREPRESENTATION" && str(rep.args[1])?.toLowerCase() === "axis" && refs(rep.args[3]).includes(curve.id);
    });
    if (!matches) return;
    const station = resolveLinearStation(file, axis, scale, linearCurves);
    if (!station || station.offset.x !== 0 || station.distMm < 0) return;
    return { distanceAlongMm: station.distMm, offsetLateralMm: station.offset.y, offsetVerticalMm: station.offset.z };
  }

  // What each spatial element sits in.
  const parent = new Map<number, number>();
  // A tolerant parent is useful for placing records. An explanation of membership
  // needs a unique chain, independent of the order of aggregation rows in STEP.
  const uncertainParent = new Set<number>();
  // The parts of a roof or a stair, by id: its rule reads one with no shape of its own from them.
  const madeParts = new Map<number, Set<string>>();
  const incompleteWholes = new Set<number>();
  for (const r of all("IFCRELAGGREGATES")) {
    const whole = refs(r.args[4])[0] ?? -1;
    const related = r.args[5];
    const ids = refs(related);
    for (const child of ids) {
      if (r.args[4]?.kind !== "ref" || related?.kind !== "list" || (parent.has(child) && parent.get(child) !== whole)) {
        uncertainParent.add(child);
      }
      parent.set(child, whole);
    }
    const made = file.entities.get(whole)?.type;
    if (made !== "IFCROOF" && made !== "IFCSTAIR") continue;
    // A partial list can turn the remaining half of a gable into a complete shed, or of a stair into a shorter one.
    const parts = madeParts.get(whole) ?? new Set<string>();
    madeParts.set(whole, parts);
    if (related?.kind !== "list" || !ids.length || related.items.length !== ids.length) incompleteWholes.add(whole);
    for (const id of ids) {
      const part = gid(id);
      if (!part?.trim() || parts.has(part)) incompleteWholes.add(whole);
      else if (made === "IFCROOF" || isFlightOrLanding(file.entities.get(id))) parts.add(part);
    }
  }
  // A shapeless whole can be absent from the products passed to the kernel.
  // Check GlobalIds against all rows once, including groups and spatial containers.
  const wholes = new Set(parent.values());
  const wholeGuids = new Map<string, number>();
  for (const id of wholes) {
    const row = file.entities.get(id);
    const guid = row ? globalIdOf(row) : null;
    if (isIfcGuid(guid)) wholeGuids.set(guid, id);
  }
  if (wholeGuids.size) {
    for (const row of file.entities.values()) {
      const guid = globalIdOf(row);
      if (guid && wholeGuids.has(guid) && wholeGuids.get(guid) !== row.id) wholeGuids.delete(guid);
    }
  }

  // Trace each shared path once per policy, regardless of STEP order or depth.
  // null means no owner. false marks an uncertain path, including cycles.
  function aggregateOwner<T extends string | number>(choose: (step: ReadEntity, above: T | null) => T | null | false) {
    const memo = new Map<number, T | null | false>();
    return (id: number): T | null | false => {
      if (uncertainParent.has(id)) return false;
      let at = parent.get(id);
      const path: number[] = [];
      while (at !== undefined && !memo.has(at)) {
        memo.set(at, false);
        path.push(at);
        at = parent.get(at);
      }
      const known = at === undefined ? null : memo.get(at);
      let owner: T | null | false = known === undefined ? false : known;
      for (let step = path.pop(); step !== undefined; step = path.pop()) {
        const row = file.entities.get(step);
        owner = owner === false || !row || uncertainParent.has(step) ? false : choose(row, owner);
        memo.set(step, owner);
      }
      return owner;
    };
  }
  const curtainWallOf = aggregateOwner<string>((row, above) => {
    if (row.type !== "IFCCURTAINWALL") return above;
    const guid = globalIdOf(row);
    return above === null && guid && wholeGuids.get(guid) === row.id ? guid : false;
  });
  const stairOf = aggregateOwner<number>((row, above) => {
    if (row.type !== "IFCSTAIR") return above;
    const guid = globalIdOf(row);
    return above === null && guid && wholeGuids.get(guid) === row.id ? row.id : false;
  });
  const stairsOfFlights = new Set<number>();
  for (const [child, whole] of parent) if (madeParts.has(whole) && file.entities.get(child)?.type === "IFCSTAIRFLIGHT") stairsOfFlights.add(whole);
  const drawnWholes = new Set<number>();
  const aggregatedProducts = new Map<number, number>();
  const container = new Map<number, number>();
  const containedContainerIds = new Set<number>();
  /** Object evidence only: each product's explicit containments, so one stated twice (or once in a malformed list) stays unread. */
  const containments = opts.collectObjectEvidence ? new Map<number, number | null>() : undefined;
  for (const r of all("IFCRELCONTAINEDINSPATIALSTRUCTURE")) {
    const target = refs(r.args[5])[0] ?? -1;
    if (target >= 0) containedContainerIds.add(target);
    const exact = containments && r.args[5]?.kind === "ref" && r.args[4]?.kind === "list" && r.args[4].items.every((item) => item.kind === "ref");
    for (const child of refs(r.args[4])) {
      container.set(child, target);
      containments?.set(child, exact && !containments.has(child) ? target : null);
    }
  }
  const { storeys, spatialLevelIds: storeyIds } = collectSpatialLevels(file, all, world, containedContainerIds, (storey) => {
    // Compare the file's own placement before the host transform. An unresolved frame cannot establish an offset.
    const elevationMm = statedElevation(storey, scale);
    if (elevationMm === null) return;
    const frame = geo.resolvedPlacement(storey.args[5]);
    if (!frame) return;
    const offsetMm = frame.o.z - elevationMm;
    return Number.isFinite(offsetMm) ? { elevationMm, offsetMm } : undefined;
  });
  // Resolve this per container. A mixed file can use the same tessellation
  // for a facility component and a structural member in a building storey.
  const facilityKinds = new Set<string>([...FACILITY_ROOT_STEP_TYPES, ...FACILITY_PART_STEP_TYPES]);
  const facilityLevels = new Set(storeys.filter((s) => s.facilityKind && facilityKinds.has(s.facilityKind)).map((s) => s.sourceId));
  /** Object evidence only: a storey GlobalId that names exactly one storey in the file. */
  const storeyGuids = new Map<string, number>();
  // The level planner deduplicates GlobalIds and also admits sites and facilities as levels.
  // Neither a duplicate nor a fallback level proves the source building storey.
  if (containments) for (const s of all("IFCBUILDINGSTOREY")) {
    const id = globalIdOf(s);
    if (id) storeyGuids.set(id, (storeyGuids.get(id) ?? 0) + 1);
  }
  /** The storey of one explicit containment of this very product, never one reached through a parent or a space. */
  const verifiedStoreyOf = (id: number): string | undefined => {
    const target = containments?.get(id);
    if (target == null || file.entities.get(target)?.type !== "IFCBUILDINGSTOREY") return undefined;
    const value = gid(target);
    return isIfcGuid(value) && storeyGuids.get(value) === 1 ? value : undefined;
  };
  const storeyOf = (id: number): string | null => {
    let at = container.get(id) ?? parent.get(id);
    for (let i = 0; i < 10 && at !== undefined; i++) {
      if (storeyIds.has(at)) return gid(at);
      at = container.get(at) ?? parent.get(at);
    }
    return null;
  };

  // Types, property sets, hosts, groups, materials, ports.
  const typeOf = new Map<number, ReadEntity>();
  const uncertainType = new Set<number>();
  for (const r of all("IFCRELDEFINESBYTYPE")) {
    const t = file.entities.get(refs(r.args[5])[0] ?? -1);
    for (const o of refs(r.args[4])) {
      if (!t || r.args[5]?.kind !== "ref" || typeOf.has(o)) uncertainType.add(o);
      if (t) typeOf.set(o, t);
    }
  }
  // Even if occurrence hints are incomplete, the linked file may draw a declared body
  // from the type. Check it once per whole, regardless of the number or order of layers.
  for (const id of wholes) {
    const whole = file.entities.get(id);
    if (!whole || storeyIds.has(id) || !isPhysicalEntity(whole.type)) continue;
    if (geo.hasBody(whole.args[6]) || refs(typeOf.get(id)?.args[6]).some((m) => geo.isBody(file.entities.get(m)?.args[1]))) drawnWholes.add(id);
  }
  const wholeIdentity = (stepId: number): ImportWholeRef | null => {
    const row = file.entities.get(stepId);
    if (!row || NOT_PRODUCTS.has(row.type) || storeyIds.has(stepId) || groupIds.has(stepId)) return null;
    if (row.type === "IFCPROJECT" || row.type === "IFCSPACE" || row.type === "IFCEXTERNALSPATIALELEMENT" || row.type.startsWith("IFCSPATIAL")) return null;
    const id = globalIdOf(row);
    if (!id || wholeGuids.get(id) !== stepId) return null;
    const written = schemaEntity(row.type);
    const entity = specificEntityOf(written, typeOf.get(stepId)?.type) ?? written;
    const name = str(row.args[2])?.trim() || null;
    return { sourceId: id, entity, name };
  };
  const psetsOf = new Map<number, number[]>();
  for (const r of all("IFCRELDEFINESBYPROPERTIES")) for (const o of refs(r.args[4])) psetsOf.set(o, [...(psetsOf.get(o) ?? []), ...refs(r.args[5])]);
  const voidHost = new Map<number, number>();
  const openingsIn = new Map<number, number>();
  const ambiguousOpenings = opts.collectObjectEvidence ? new Set<number>() : undefined;
  for (const r of all("IFCRELVOIDSELEMENT")) {
    const host = refs(r.args[4])[0] ?? -1;
    const opening = refs(r.args[5])[0] ?? -1;
    if (ambiguousOpenings && (voidHost.has(opening) || r.args[4]?.kind !== "ref" || r.args[5]?.kind !== "ref")) ambiguousOpenings.add(opening);
    voidHost.set(opening, host);
    openingsIn.set(host, (openingsIn.get(host) ?? 0) + 1);
  }
  const filledHost = new Map<number, number>();
  // A fill rejected for its placement will never cut a host. Account for the exposed void even without a receipt.
  const placeableFill = new Map<number, boolean>();
  // The conversion keeps its existing tolerant host choice. The receipt only attests an explicit, unambiguous chain.
  const fillingOpening = opts.collectObjectEvidence ? new Map<number, number | null>() : undefined;
  // The one opening each door or window fills, by its id; -1 when it fills more than one.
  const filledBy = new Map<number, number>();
  for (const r of all("IFCRELFILLSELEMENT")) {
    const opening = refs(r.args[4])[0] ?? -1;
    for (const el of refs(r.args[5])) filledBy.set(el, filledBy.has(el) && filledBy.get(el) !== opening ? -1 : opening);
    const hostId = voidHost.get(opening);
    if (placeableFill.has(opening)) ambiguousOpenings?.add(opening);
    else placeableFill.set(opening, false);
    for (const el of refs(r.args[5])) {
      const placement = file.entities.get(el)?.args[5];
      if (geo.resolvedPlacement(placement)) placeableFill.set(opening, true);
      if (fillingOpening) fillingOpening.set(el, !fillingOpening.has(el) && r.args[4]?.kind === "ref" && r.args[5]?.kind === "ref" ? opening : null);
      if (hostId !== undefined) filledHost.set(el, hostId);
    }
  }
  // Openings with no usable fill, recesses and projections, by host: a model element can't hold these, so a host with any is told apart.
  // Each with its body's corners and volume: a few small ones can still leave the host within 2% of the file's.
  const featuresIn = new Map<number, ImportFeature[]>();
  const addFeature = (host: number, kind: ImportFeature["kind"], feature: ReadEntity | undefined) => {
    // Never measure an unresolved feature at the world origin.
    const frame = feature && geo.resolvedPlacement(feature.args[5]) ? world(feature.args[5]) : null;
    const shape = feature && frame ? geo.readShape(feature.args[6], frame) : null;
    const points = shape ? geo.featurePoints(shape) : [];
    const volume = feature && frame ? geo.solidVolume(feature.args[6], frame) : null;
    const features = featuresIn.get(host) ?? [];
    const sourceId = feature ? globalIdOf(feature) : null;
    const tag = feature ? str(feature.args[7])?.trim() : undefined;
    const objectType = feature ? str(feature.args[4])?.trim() : undefined;
    // Its own body, for a rule that brings it in as a hole of the host's: only when every solid of it was read.
    const traced = shape && shape.unread === null && shape.sweptDisks.length === 0 && !shape.holed && !shape.topCut && !shape.footCut && shape.extrusions.length > 0 ? shape.extrusions : null;
    features.push({
      kind, points, ...(volume !== null ? { volume } : {}),
      ...(sourceId ? { sourceId } : {}), ...(tag ? { tag } : {}), ...(objectType ? { objectType } : {}),
      ...(traced ? { extrusions: traced } : {}),
    });
    featuresIn.set(host, features);
  };
  const samePoint = (a: ImportPoint, b: ImportPoint): boolean => Math.abs(a.x - b.x) < 1e-6 && Math.abs(a.y - b.y) < 1e-6 && Math.abs(a.z - b.z) < 1e-6;
  /** The body of an opening element a door or window fills, in world coordinates; undefined when it can't be placed or read. */
  const openingBody = (opening: number | undefined): { readonly points: readonly ImportPoint[] } | undefined => {
    const e = opening !== undefined && opening >= 0 ? file.entities.get(opening) : undefined;
    if (!e || !geo.resolvedPlacement(e.args[5])) return undefined;
    const shape = geo.readShape(e.args[6], world(e.args[5]));
    // A box: one prism of four corners. An arched or shaped hole isn't one the model can cut, so it isn't passed on.
    const [solid] = shape.extrusions;
    const base = solid?.base ?? [];
    const first = base[0], last = base[base.length - 1];
    const corners = base.length - (first && last && base.length > 1 && samePoint(first, last) ? 1 : 0);
    const box = shape.unread === null && shape.sweptDisks.length === 0 && shape.extrusions.length === 1 && solid && corners === 4 && !solid.outerBound;
    return box ? { points: shape.points } : undefined;
  };
  for (const [opening, host] of voidHost) {
    const e = file.entities.get(opening);
    const recess = e !== undefined && (enumOf(e.args[8]) === "RECESS" || /recess/i.test(str(e.args[4]) ?? ""));
    if (recess) addFeature(host, "recess", e);
    else if (!placeableFill.get(opening)) addFeature(host, placeableFill.has(opening) ? "unplaced" : "empty", e);
  }
  for (const r of all("IFCRELPROJECTSELEMENT")) {
    const host = refs(r.args[4])[0];
    if (host === undefined || refs(r.args[5]).length === 0) continue;
    addFeature(host, "projection", file.entities.get(refs(r.args[5])[0] ?? -1));
  }
  const groupsOf = new Map<number, string[]>();
  const groupIds = new Set<number>();
  /** The GlobalIds of the groups that are systems (a plain group, a Revit model group, holds no system). */
  const systemGroups = new Set<string>();
  /** What the file assigns to each group, by GlobalId, each once, in the file's order (a set, so a group of every product in the file is still read in one pass). */
  const membersOf = new Map<number, Set<string>>();
  /** Object evidence only: each product's direct distribution-system assignment; a second one, or an unresolved group, makes it unread. */
  const systemAssignments = opts.collectObjectEvidence ? new Map<number, string | null>() : undefined;
  const systemGuids = new Map<string, number>();
  if (systemAssignments) for (const type of SYSTEM_GROUPS) for (const g of all(type)) {
    const id = globalIdOf(g);
    if (id) systemGuids.set(id, (systemGuids.get(id) ?? 0) + 1);
  }
  for (const r of all("IFCRELASSIGNSTOGROUP")) {
    const g = refs(r.args[6])[0];
    if (systemAssignments) {
      const target = g === undefined ? undefined : file.entities.get(g);
      // A plain group (a Revit model group) is not a system. A dangling target might have been one.
      if (!target || SYSTEM_GROUPS.has(target.type)) {
        const guid = target ? globalIdOf(target) : null;
        const exact = r.args[6]?.kind === "ref" && r.args[4]?.kind === "list" && r.args[4].items.every((item) => item.kind === "ref")
          && isIfcGuid(guid) && systemGuids.get(guid) === 1 ? guid : null;
        for (const o of refs(r.args[4])) systemAssignments.set(o, systemAssignments.has(o) ? null : exact);
      }
    }
    if (g === undefined) continue;
    const id = gid(g);
    if (!id) continue;
    groupIds.add(g);
    if (SYSTEM_GROUPS.has(file.entities.get(g)?.type ?? "")) systemGroups.add(id);
    const members = membersOf.get(g) ?? new Set<string>();
    membersOf.set(g, members);
    for (const o of refs(r.args[4])) {
      groupsOf.set(o, [...(groupsOf.get(o) ?? []), id]);
      const member = gid(o);
      if (member) members.add(member);
    }
  }
  /** Classification codes the file ties to each occurrence and type object (#2145). */
  const codesOf = classificationRefsByObject(file, all("IFCRELASSOCIATESCLASSIFICATION"));
  const materialOf = new Map<number, string>();
  const conflictingMaterials = new Set<number>();
  /** Each object's associated material when it is a layer set or a usage of one (`material-layers.ts`). */
  const layersOf = new Map<number, number>();
  /** Each object's associated material of any kind, so an occurrence's own material wins over its type's layers. */
  const ownMaterial = new Set<number>();
  for (const r of all("IFCRELASSOCIATESMATERIAL")) {
    const id = refs(r.args[5])[0] ?? -1;
    const { name, multiple } = materialDescription(file, id);
    const layered = isLayerMaterial(file, id);
    for (const o of refs(r.args[4])) {
      const prior = materialOf.get(o);
      if (multiple || (prior && name && !sameMaterialName(prior, name))) conflictingMaterials.add(o);
      if (name) materialOf.set(o, name);
      ownMaterial.add(o);
      if (layered && !layersOf.has(o)) layersOf.set(o, id);
    }
  }
  // A port is on its product by nesting (IFC4 on) or by the older port-to-element relation; a file may say both.
  const portsOf = new Map<number, number[]>();
  const portOn = (owner: number, port: number) => {
    const have = portsOf.get(owner);
    if (!have) portsOf.set(owner, [port]);
    else if (!have.includes(port)) have.push(port);
  };
  for (const r of all("IFCRELNESTS")) {
    const owner = refs(r.args[4])[0];
    if (owner === undefined) continue;
    for (const id of refs(r.args[5])) if (file.entities.get(id)?.type === "IFCDISTRIBUTIONPORT") portOn(owner, id);
  }
  for (const r of all("IFCRELCONNECTSPORTTOELEMENT")) {
    const port = refs(r.args[4])[0];
    const owner = refs(r.args[5])[0];
    if (port !== undefined && owner !== undefined && file.entities.get(port)?.type === "IFCDISTRIBUTIONPORT") portOn(owner, port);
  }
  const joined = new Map<number, number[]>();
  for (const r of all("IFCRELCONNECTSPORTS")) {
    const a = refs(r.args[4])[0];
    const b = refs(r.args[5])[0];
    if (a === undefined || b === undefined) continue;
    joined.set(a, [...(joined.get(a) ?? []), b]);
    joined.set(b, [...(joined.get(b) ?? []), a]);
  }

  type PropertyRatios = Record<string, Record<string, Quantity<"dimensionless">>>;
  type MeasuredProperties = Record<string, Record<string, Measure | null>>;
  type OpeningProperties = { readonly common: string; readonly ratios: PropertyRatios; readonly measured: MeasuredProperties };
  const unitlessGlazingFraction = (nominal: StepToken | undefined, v: ParamValue | null, unitless: boolean) =>
    unitless && nominal?.kind === "typed" && isRatioMeasure(nominal.type)
      && (nominal.type !== "IFCPOSITIVERATIOMEASURE" || (typeof v === "number" && v > 0)) ? opticalFraction(v) : null;
  const properties = (id: number, type: ReadEntity | undefined, opening?: OpeningProperties, measures?: MeasuredProperties): Record<string, Record<string, ParamValue>> => {
    const out: Record<string, Record<string, ParamValue>> = {};
    const ratios = opening?.ratios;
    const read = (psetIds: readonly number[]) => {
      let standardShgc: number | null | undefined;
      let legacyShgc: number | null | undefined;
      let wholeOpeningU: number | null | undefined;
      for (const p of psetIds) {
        const set = file.entities.get(p);
        if (set?.type !== "IFCPROPERTYSET") continue;
        const name = str(set.args[2]);
        if (!name) continue;
        const into = (out[name] ??= {});
        for (const propId of refs(set.args[4])) {
          const prop = file.entities.get(propId);
          if (prop?.type !== "IFCPROPERTYSINGLEVALUE") continue;
          const key = str(prop.args[0]);
          const nominal = prop.args[2];
          const v = value(nominal);
          const unitless = !prop.args[3] || prop.args[3].kind === "null";
          // Add-ons can store a plain number in their field's own unit. A stated
          // measure must instead use its file unit, even for a field named in mm.
          if (measures && key && name.startsWith(OWN_SETS) && v !== null) {
            const tokenType = nominal?.kind === "typed" ? nominal.type : null;
            const plain = tokenType === "IFCREAL" || tokenType === "IFCINTEGER";
            const stated = tokenType ? unitTypeOfMeasure(tokenType) : null;
            // N/m by itself can also be stiffness. Let the IFC measure identify
            // a load, then let the registry match its kind to the mapped field.
            const load = stated === "LINEARFORCEUNIT" ? "line_load" : stated === "FORCEUNIT" ? "force" : null;
            if (typeof v === "number" && (load || (name === UNMAPPED_PARAMETER_SET && (!unitless || !plain)))) {
              const named = refs(prop.args[3])[0];
              const consistent = unitless || (named !== undefined && (plain || enumOf(file.entities.get(named)?.args[1]) === stated));
              const resolved = consistent && (plain || stated) ? unitOf(stated, named) : null;
              const kinds = resolved && isUnitCode(resolved.unit) ? kindsOfUnit(resolved.unit) : [];
              const kind = load ?? (kinds.length === 1 ? kinds[0] : null);
              const si = resolved && isUnitCode(resolved.unit) && (!load || keptUnitFits(stated, named, resolved.unit)) ? toSI(v * resolved.scale, resolved.unit) : NaN;
              (measures[name] ??= {})[key] = kind && Number.isFinite(si) ? { kind, value: si } : null;
            } else if (measures[name]) delete measures[name][key];
          }
          if (opening && key && name === opening.common && key === OPENING_GLAZING_AREA && v !== null) {
            const fraction = unitlessGlazingFraction(nominal, v, unitless);
            const own = out[OPENING_GLAZING_AREA_HOME] ??= {};
            const measured = opening.ratios[OPENING_GLAZING_AREA_HOME] ??= {};
            if (fraction !== null && fraction > 0) {
              own[key] = fraction;
              measured[key] = fromCanonical("dimensionless", fraction);
            } else {
              delete own[key];
              delete measured[key];
            }
            continue;
          }
          if (opening && key && name === GLAZING_PSET) {
            const kind = GLAZING_AUXILIARY.get(key);
            if (kind) {
              if (v !== null) {
                const measureType = nominal?.kind === "typed" ? nominal.type : null;
                if (kind === "length" && measureType === "IFCPOSITIVELENGTHMEASURE" && positiveGlassLength(v)) {
                  const named = refs(prop.args[3])[0];
                  const namedType = named !== undefined ? enumOf(file.entities.get(named)?.args[1]) : null;
                  if (unitless || namedType === "LENGTHUNIT") into[key] = v;
                  else delete into[key];
                } else if (kind === "count") {
                  const measured = opening.measured[name] ??= {};
                  if (unitless && measureType === "IFCCOUNTMEASURE" && glassLayerCount(v)) {
                    into[key] = v;
                    measured[key] = measure("count", v, "ea");
                  } else {
                    delete into[key];
                    delete measured[key];
                  }
                } else if (unitless && ((kind === "boolean" && measureType === "IFCBOOLEAN" && typeof v === "boolean") ||
                    (kind === "text" && measureType === "IFCLABEL" && glassLabel(v)))) into[key] = v;
                else delete into[key];
              }
              continue;
            }
          }
          if (ratios && key === SHGC_PROPERTY && (name === GLAZING_PSET || name === LEGACY_GLAZING_PSET)) {
            if (v === null) continue;
            if (name === GLAZING_PSET) {
              standardShgc = unitlessGlazingFraction(nominal, v, unitless);
            } else {
              legacyShgc = unitless ? shgcFraction(v) : null;
            }
            continue;
          }
          if (opening && key && name === GLAZING_PSET && OPTICAL_PROPERTIES.has(key)) {
            if (v !== null) {
              into[key] = v;
              const fraction = unitlessGlazingFraction(nominal, v, unitless);
              const measured = opening.ratios[name] ??= {};
              // Each property overrides its type independently. An invalid asserted occurrence is not inherited.
              if (fraction === null) delete measured[key];
              else measured[key] = fromCanonical("dimensionless", fraction);
            }
            continue;
          }
          if (opening && key && ((name === opening.common && key === THERMAL_TRANSMITTANCE) ||
            (name === GLAZING_PSET && SEASONAL_U_PROPERTIES.has(key)))) {
            if (v !== null) {
              into[key] = v;
              const si = nominal?.kind === "typed" && unitTypeOfMeasure(nominal.type) === THERMAL_UNIT_TYPE && typeof v === "number"
                ? settleThermalTransmittance(v, prop.args[3]) : null;
              if (name === opening.common) wholeOpeningU = si;
              else {
                const measured = opening.measured[name] ??= {};
                if (si === null) delete measured[key];
                else measured[key] = measure("thermal_transmittance", si, "W/m2.K");
              }
            }
            continue;
          }
          if (key && v !== null) into[key] = v;
        }
      }
      if (opening && wholeOpeningU !== undefined) {
        // Normalize the standard per-class home to the existing registry home, without accepting
        // a raw legacy IfcReal on an opening or conflating an overall U-value with glass-only data.
        const effective = out[ENVELOPE_THERMAL_PSET] ??= {};
        if (wholeOpeningU === null) {
          delete effective[THERMAL_TRANSMITTANCE];
          delete opening.measured[ENVELOPE_THERMAL_PSET];
        } else {
          effective[THERMAL_TRANSMITTANCE] = wholeOpeningU;
          opening.measured[ENVELOPE_THERMAL_PSET] = { [THERMAL_TRANSMITTANCE]: measure("thermal_transmittance", wholeOpeningU, "W/m2.K") };
        }
      }
      const shgc = standardShgc === undefined ? legacyShgc : standardShgc;
      if (shgc !== undefined) {
        // Both external homes map to the existing native registry field.
        const glazing = out[LEGACY_GLAZING_PSET] ??= {};
        if (shgc === null) {
          delete glazing[SHGC_PROPERTY];
          if (ratios) delete ratios[LEGACY_GLAZING_PSET];
        } else {
          glazing[SHGC_PROPERTY] = shgc;
          if (ratios) ratios[LEGACY_GLAZING_PSET] = { [SHGC_PROPERTY]: fromCanonical("dimensionless", shgc) };
        }
      }
    };
    if (type) read(refs(type.args[5]));
    read(psetsOf.get(id) ?? []);
    return out;
  };

  /**
   * SI units per one of the project's unit of a kind (the file's unit assignment). Absent from it: the SI unit itself,
   * as IFC reads a value with no unit. Null: the project names a unit of that kind and it can't be read (one only its
   * name describes), so a number in it is in no unit this knows.
   */
  const projectUnits = new Map<string, number | null>();
  const projectUnit = (type: string): number | null => {
    let factor = projectUnits.get(type);
    if (factor === undefined) {
      const project = all("IFCPROJECT")[0];
      const assignment = project ? file.entities.get(refs(project.args[8])[0] ?? -1) : undefined;
      const unit = refs(assignment?.args[0]).map((id) => file.entities.get(id)).find((u) => enumOf(u?.args[1]) === type);
      factor = unit ? siFactor(file, unit) : 1;
      projectUnits.set(type, factor);
    }
    return factor;
  };
  // Unlike millimetre geometry, an envelope rating must not guess a missing derived unit. The label alone is not
  // enough: a unit called a thermal transmittance whose elements make W·K/m² (not W/(m²·K)) puts the number in no
  // unit this knows, so the rating is left out, as for any unit that can't be read.
  const thermalFactor = (unit: ReadEntity | undefined): number | null => {
    if (unit?.type !== "IFCDERIVEDUNIT" || enumOf(unit.args[1]) !== THERMAL_UNIT_TYPE || refs(unit.args[0]).length === 0) return null;
    const dimensions = dimensionsOf(file, unit);
    return dimensions && dimensions.every((power, i) => power === THERMAL_TRANSMITTANCE_DIMENSIONS[i]) ? siFactor(file, unit) : null;
  };
  let projectThermalFactor: number | null | undefined;
  const settleThermalTransmittance = (value: number, explicit: StepToken | undefined): number | null => {
    let factor: number | null;
    if (explicit && explicit.kind !== "null") {
      factor = thermalFactor(file.entities.get(refs(explicit)[0] ?? -1));
    } else {
      if (projectThermalFactor === undefined) {
        const assignment = file.entities.get(refs(all("IFCPROJECT")[0]?.args[8])[0] ?? -1);
        const unitsOfKind = refs(assignment?.args[0]).map((id) => file.entities.get(id)).filter((unit) => enumOf(unit?.args[1]) === THERMAL_UNIT_TYPE);
        projectThermalFactor = unitsOfKind.length === 1 ? thermalFactor(unitsOfKind[0]) : null;
      }
      factor = projectThermalFactor;
    }
    const si = factor !== null ? value * factor : NaN;
    return Number.isFinite(si) && si > 0 && value > 0 ? si : null;
  };
  const projectLength = opts.collectObjectEvidence ? projectUnit("LENGTHUNIT") : null;
  const measuresOpeningPositions = projectLength !== null && Math.abs(projectLength - scale / 1000) < 1e-12;
  // A flex axis is read only when the project's length unit is the one the geometry was scaled by.
  const readsProjectLengths = (): boolean => { const length = projectUnit("LENGTHUNIT"); return length !== null && Math.abs(length - scale / 1000) < 1e-12; };

  /** Collect stated diameters by source. Null means contradictory values at the same precedence. */
  const nominalSizes = (setIds: readonly number[]) => {
    let standard: number | null | undefined;
    let privateSize: number | null | undefined;
    for (const setId of setIds) {
      const set = file.entities.get(setId);
      if (set?.type !== "IFCPROPERTYSET") continue;
      const name = str(set.args[2]);
      if (name !== "Pset_PipeSegmentTypeCommon" && name !== "MutinyBIM_Run") continue;
      const key = name === "Pset_PipeSegmentTypeCommon" ? "NominalDiameter" : "diameter";
      for (const propId of refs(set.args[4])) {
        const prop = file.entities.get(propId);
        if (prop?.type !== "IFCPROPERTYSINGLEVALUE" || str(prop.args[0]) !== key) continue;
        const token = prop.args[2];
        const v = value(token);
        const named = refs(prop.args[3])[0];
        const unit = named === undefined ? undefined : file.entities.get(named);
        const isLength = token?.kind === "typed" && unitTypeOfMeasure(token.type) === "LENGTHUNIT";
        const plain = token?.kind === "number" || (token?.kind === "typed" && token.type === "IFCREAL");
        const factor = named === undefined ? (isLength ? projectUnit("LENGTHUNIT") : null)
          : (isLength || plain) && enumOf(unit?.args[1]) === "LENGTHUNIT" ? siFactor(file, unit) : null;
        const mm = typeof v === "number" && factor !== null && v > 0 && factor > 0 ? Number((v * factor * 1000).toPrecision(15)) : undefined;
        if (mm === undefined || !Number.isFinite(mm)) continue;
        if (name === "Pset_PipeSegmentTypeCommon") standard = standard === undefined || standard === mm ? mm : null;
        else privateSize = privateSize === undefined || privateSize === mm ? mm : null;
      }
    }
    return { standard, privateSize };
  };
  const runNominalMm = (id: number, type: ReadEntity | undefined): number | null | undefined => {
    const own = nominalSizes(psetsOf.get(id) ?? []);
    const inherited = nominalSizes(refs(type?.args[5]));
    return [own.standard, inherited.standard, own.privateSize, inherited.privateSize].find((size) => size !== undefined);
  };

  /**
   * The numbers in a group's property sets whose unit the file settles, in SI base units: the unit the property
   * names, else the project's unit for the measure the value is written as. A plain number with neither is left
   * out, and so is a temperature (its units differ by more than a factor).
   */
  const quantities = (id: number): Record<string, Record<string, number>> => {
    const out: Record<string, Record<string, number>> = {};
    for (const p of psetsOf.get(id) ?? []) {
      const set = file.entities.get(p);
      const name = set?.type === "IFCPROPERTYSET" ? str(set.args[2]) : null;
      if (!set || !name) continue;
      for (const propId of refs(set.args[4])) {
        const prop = file.entities.get(propId);
        if (prop?.type !== "IFCPROPERTYSINGLEVALUE") continue;
        const key = str(prop.args[0]);
        const token = prop.args[2];
        const v = value(token);
        if (!key || typeof v !== "number" || token?.kind !== "typed") continue;
        const type = unitTypeOfMeasure(token.type);
        if (type === "THERMODYNAMICTEMPERATUREUNIT") continue;
        // The project's unit stands in only when the property names none: a unit it names that can't be read (one only its name describes) is not the project's.
        const named = refs(prop.args[3])[0];
        const factor = named !== undefined ? siFactor(file, file.entities.get(named)) : type ? projectUnit(type) : null;
        if (factor !== null) (out[name] ??= {})[key] = v * factor;
      }
    }
    return out;
  };
  /**
   * The bim-units unit a number is in: the unit its property names, else the project's for the kind of measure it is
   * written as. Null: the file settles none. The project's unit stands in only when the property names none: a unit
   * it names that can't be read (one only its name describes, or one missing from the file) is not the project's.
   */
  const unitOf = (type: string | null, named: number | undefined): { readonly unit: string; readonly scale: number } | null => {
    if (named !== undefined) {
      const own = file.entities.get(named);
      const ownType = enumOf(own?.args[1]);
      const factor = siFactor(file, own);
      return ownType && factor !== null ? fileUnitCode(ownType, factor) : null;
    }
    const perUnit = type ? projectUnit(type) : null;
    return type && perUnit !== null ? fileUnitCode(type, perUnit) : null;
  };
  /** A ratio is a number with no unit by definition, whatever the project's units are. */
  const RATIO = { unit: "1", scale: 1 } as const;

  interface ReadValue {
    readonly set: string;
    readonly name: string;
    readonly value: ParamValue;
    readonly unit: { readonly unit: string; readonly scale: number } | null;
    /** The property or quantity names a unit of its own, read or not. */
    readonly unitNamed: boolean;
    /** Quantity entity, or null for a property set value. */
    readonly quantity: string | null;
  }
  /** Compare each stored identifier before flattening same-named sets. The occurrence
   * overrides its type per field. A materialId can intentionally have a different
   * fallback material, so only compare repeated values of the same identifier. */
  function conflictingRunProduct(own: readonly ReadValue[], inherited: readonly ReadValue[]): boolean {
    for (const key of ["material", "materialId", "spec"]) {
      for (const values of [own, inherited]) {
        let first: string | undefined;
        for (const { set, name, value } of values) {
          if (set !== "MutinyBIM_Run" || name !== key || typeof value !== "string") continue;
          const id = value.trim();
          if (first !== undefined && id !== first) return true;
          first = id;
        }
        if (first !== undefined) break;
      }
    }
    return false;
  }

  /** Every value in some sets, with the unit the file settles for each number. */
  const readValues = (setIds: readonly number[]): ReadValue[] => {
    const out: ReadValue[] = [];
    for (const id of setIds) {
      const set = file.entities.get(id);
      const name = set ? str(set.args[2]) : null;
      if (!set || !name) continue;
      if (set.type === "IFCPROPERTYSET") {
        for (const propId of refs(set.args[4])) {
          const prop = file.entities.get(propId);
          if (prop?.type !== "IFCPROPERTYSINGLEVALUE") continue;
          const key = str(prop.args[0]);
          const token = prop.args[2];
          const v = value(token);
          if (!key || v === null) continue;
          const named = refs(prop.args[3])[0];
          const measure = token?.kind === "typed" ? token.type : null;
          const unit = typeof v !== "number" ? null : named === undefined && measure && isRatioMeasure(measure) ? RATIO : unitOf(measure ? unitTypeOfMeasure(measure) : null, named);
          out.push({ set: name, name: key, value: v, unit, unitNamed: named !== undefined, quantity: null });
        }
      } else if (set.type === "IFCELEMENTQUANTITY") {
        for (const qId of refs(set.args[5])) {
          const q = file.entities.get(qId);
          const type = q ? QUANTITY_UNIT_TYPE[q.type] : undefined;
          const key = q ? str(q.args[0]) : null;
          const v = q ? value(q.args[3]) : null;
          if (!q || type === undefined || !key || typeof v !== "number") continue;
          const named = refs(q.args[2])[0];
          out.push({ set: name, name: key, value: v, unit: unitOf(type, named), unitNamed: named !== undefined, quantity: q.type });
        }
      }
    }
    return out;
  };
  /**
   * Whether a file unit (the one a value names, else the project's of that type) is the size of thing `code` is. A
   * derived unit is checked from the units it is built of: one called a thermal transmittance whose elements make
   * W·K/m² is not W/(m²·K), whatever its label says. A unit that isn't derived is taken at its label.
   */
  const keptUnitFits = (type: string | null, named: number | undefined, code: string): boolean => {
    let unit = named !== undefined ? file.entities.get(named) : undefined;
    if (named === undefined && type) {
      const assignment = file.entities.get(refs(all("IFCPROJECT")[0]?.args[8])[0] ?? -1);
      unit = refs(assignment?.args[0]).map((id) => file.entities.get(id)).find((u) => enumOf(u?.args[1]) === type);
    }
    if (unit?.type !== "IFCDERIVEDUNIT") return true;
    const dims = dimensionsOf(file, unit);
    const want = isUnitCode(code) ? UNITS[code].dimension : null;
    return dims !== null && want !== null && IFC_DIMENSION_ORDER.every((d, i) => (want[d] ?? 0) === dims[i]) && Object.entries(want).every(([d, power]) => power === 0 || IFC_DIMENSION_ORDER.some((known) => known === d));
  };
  /**
   * The temperature unit a value is in: the one it names, else the project's, else kelvin (IFC's own). Its units differ
   * by more than a factor, so only those IFC spells out are read: kelvin and degrees Celsius (SI) and degrees Fahrenheit.
   */
  const temperatureUnit = (named: number | undefined): string | null => {
    let unit = named !== undefined ? file.entities.get(named) : undefined;
    if (named === undefined) {
      const assignment = file.entities.get(refs(all("IFCPROJECT")[0]?.args[8])[0] ?? -1);
      unit = refs(assignment?.args[0]).map((id) => file.entities.get(id)).find((u) => enumOf(u?.args[1]) === TEMPERATURE_UNIT_TYPE);
      if (!unit) return "K";
    }
    if (enumOf(unit?.args[1]) !== TEMPERATURE_UNIT_TYPE) return null;
    if (unit?.type === "IFCSIUNIT" && !enumOf(unit.args[2])) return enumOf(unit.args[3]) === "KELVIN" ? "K" : enumOf(unit.args[3]) === "DEGREE_CELSIUS" ? "degC" : null;
    const name = unit?.type === "IFCCONVERSIONBASEDUNITWITHOFFSET" ? (str(unit.args[2]) ?? "").toUpperCase() : "";
    return name === "DEGREE FAHRENHEIT" || name === "FAHRENHEIT" ? "degF" : null;
  };
  /** A number as kept: in the bim-units unit the file settles for it, else as the file writes it with no unit. */
  const keptNumber = (v: number, measure: string | null, named: number | undefined): { readonly value: number; readonly unit?: string } => {
    if (named === undefined && (!measure || isRatioMeasure(measure) || !unitTypeOfMeasure(measure))) return { value: v };
    const type = measure ? unitTypeOfMeasure(measure) : null;
    if (type === TEMPERATURE_UNIT_TYPE || (named !== undefined && enumOf(file.entities.get(named)?.args[1]) === TEMPERATURE_UNIT_TYPE)) {
      const unit = temperatureUnit(named);
      return unit ? { value: v, unit } : { value: v };
    }
    const unit = unitOf(type, named);
    return unit && keptUnitFits(type, named, unit.unit) ? { value: unit.scale === 1 ? v : Number((v * unit.scale).toPrecision(15)), unit: unit.unit } : { value: v };
  };
  /** One value of a property as kept, with the measure it is written as and the unit it is in. */
  const keptScalar = (token: StepToken | undefined, named: number | undefined): { readonly value: IfcKeptScalar | null; readonly measure?: string; readonly unit?: string } => {
    const v = value(token);
    const measure = token?.kind === "typed" ? token.type : null;
    if (typeof v === "number") {
      const n = keptNumber(v, measure, named);
      return { value: n.value, ...(measure ? { measure } : {}), ...(n.unit ? { unit: n.unit } : {}) };
    }
    return { value: v, ...(measure ? { measure } : {}) };
  };
  /** Several values written one way (a list, an enumeration, a table's column): their measure and unit from the first. */
  const keptScalars = (t: StepToken | undefined, named: number | undefined): { readonly values: IfcKeptScalar[]; readonly measure?: string; readonly unit?: string } => {
    const items = t?.kind === "list" ? t.items : [];
    const read = items.map((item) => keptScalar(item, named));
    const first = read.find((r) => r.value !== null);
    return {
      values: read.flatMap((r) => (r.value === null ? [] : [r.value])),
      ...(first?.measure ? { measure: first.measure } : {}),
      ...(first?.unit ? { unit: first.unit } : {}),
    };
  };
  const measureOnly = (m: { readonly measure?: string; readonly unit?: string }): IfcKeptMeasure | undefined =>
    m.measure || m.unit ? { ...(m.measure ? { measure: m.measure } : {}), ...(m.unit ? { unit: m.unit } : {}) } : undefined;
  /** A property or quantity as kept, or null when it is one this doesn't keep (a reference to another object). */
  const keptProperty = (id: number, depth: number): IfcKeptProperty | null => {
    const e = file.entities.get(id);
    const name = e ? str(e.args[0]) : null;
    if (!e || !name || depth > 4) return null;
    const description = str(e.args[1]) ?? undefined;
    const kept = (v: IfcKeptValue): IfcKeptProperty => ({ name, ...(description ? { description } : {}), value: v });
    const quantity = KEPT_QUANTITY_KIND[e.type];
    if (quantity) {
      const v = value(e.args[3]);
      if (typeof v !== "number") return null;
      const type = QUANTITY_UNIT_TYPE[e.type] ?? null;
      const named = refs(e.args[2])[0];
      const read = type || named !== undefined ? unitOf(type, named) : null;
      const unit = read && keptUnitFits(type, named, read.unit) ? read : null;
      const formula = str(e.args[4]);
      return kept({ kind: "quantity", quantity, value: unit && unit.scale !== 1 ? Number((v * unit.scale).toPrecision(15)) : v, ...(unit ? { unit: unit.unit } : {}), ...(formula ? { formula } : {}) });
    }
    switch (e.type) {
      case "IFCPROPERTYSINGLEVALUE": {
        const one = keptScalar(e.args[2], refs(e.args[3])[0]);
        return kept({ kind: "single", ...one });
      }
      case "IFCPROPERTYLISTVALUE":
        return kept({ kind: "list", ...keptScalars(e.args[2], refs(e.args[3])[0]) });
      case "IFCPROPERTYBOUNDEDVALUE": {
        const named = refs(e.args[4])[0];
        const upper = keptScalar(e.args[2], named);
        const lower = keptScalar(e.args[3], named);
        const setPoint = keptScalar(e.args[5], named);
        const first = [upper, lower, setPoint].find((r) => r.value !== null);
        return kept({
          kind: "bounded",
          ...(lower.value !== null ? { lower: lower.value } : {}),
          ...(upper.value !== null ? { upper: upper.value } : {}),
          ...(setPoint.value !== null ? { setPoint: setPoint.value } : {}),
          ...(first?.measure ? { measure: first.measure } : {}),
          ...(first?.unit ? { unit: first.unit } : {}),
        });
      }
      case "IFCPROPERTYENUMERATEDVALUE": {
        const ref = file.entities.get(refs(e.args[3])[0] ?? -1);
        const named = ref?.type === "IFCPROPERTYENUMERATION" ? refs(ref.args[2])[0] : undefined;
        const chosen = keptScalars(e.args[2], named);
        const choices = ref?.type === "IFCPROPERTYENUMERATION" ? keptScalars(ref.args[1], named) : null;
        const enumName = ref ? str(ref.args[0]) : null;
        return kept({
          kind: "enumerated",
          values: chosen.values,
          ...(chosen.measure ?? choices?.measure ? { measure: chosen.measure ?? choices?.measure } : {}),
          // The unit the enumeration names (else the project's) settles both its choices and the chosen values.
          ...(chosen.unit ?? choices?.unit ? { unit: chosen.unit ?? choices?.unit } : {}),
          ...(choices && enumName ? { enumeration: { name: enumName, choices: choices.values } } : {}),
        });
      }
      case "IFCPROPERTYTABLEVALUE": {
        const defining = keptScalars(e.args[2], refs(e.args[5])[0]);
        const defined = keptScalars(e.args[3], refs(e.args[6])[0]);
        const expression = str(e.args[4]);
        const interpolation = enumOf(e.args[7]);
        const definingMeasure = measureOnly(defining);
        const definedMeasure = measureOnly(defined);
        return kept({
          kind: "table",
          defining: defining.values,
          defined: defined.values,
          ...(definingMeasure ? { definingMeasure } : {}),
          ...(definedMeasure ? { definedMeasure } : {}),
          ...(expression ? { expression } : {}),
          ...(interpolation ? { interpolation } : {}),
        });
      }
      case "IFCCOMPLEXPROPERTY": {
        const usage = str(e.args[2]);
        const properties = refs(e.args[3]).flatMap((p) => keptProperty(p, depth + 1) ?? []);
        return kept({ kind: "complex", ...(usage ? { usage } : {}), properties });
      }
      case "IFCPHYSICALCOMPLEXQUANTITY": {
        const usage = str(e.args[5]);
        const properties = refs(e.args[2]).flatMap((p) => keptProperty(p, depth + 1) ?? []);
        return kept({ kind: "complex", ...(usage ? { usage } : {}), properties });
      }
      default:
        return null;
    }
  };
  const keptSet = (id: number): IfcKeptSet | null => {
    const set = file.entities.get(id);
    const name = set ? str(set.args[2]) : null;
    if (!set || !name || name.startsWith(OWN_SETS) || isParameterKeysSet(name)) return null;
    const description = str(set.args[3]) ?? undefined;
    const kind = set.type === "IFCPROPERTYSET" ? "properties" : set.type === "IFCELEMENTQUANTITY" ? "quantities" : null;
    if (!kind) return null;
    const items = refs(kind === "properties" ? set.args[4] : set.args[5]);
    const properties = items.flatMap((p) => keptProperty(p, 0) ?? []);
    return { name, kind, ...(description ? { description } : {}), properties };
  };
  // Each set is read once, however many products it is related to or have the type it is on: the same object then
  // stands for it in each product's list, and the import stores it once.
  const keptSetRead = new Map<number, IfcKeptSet | null>();
  const keptSetOnce = (id: number): IfcKeptSet | null => {
    if (!keptSetRead.has(id)) keptSetRead.set(id, keptSet(id));
    return keptSetRead.get(id) ?? null;
  };
  /** Every property and quantity set of an object, its type's first, as the file writes them (`mergeKeptSets` reads them). */
  const keptSetsOf = (type: ReadEntity | undefined, own: readonly number[]): IfcKeptSet[] =>
    [...(type ? refs(type.args[5]) : []), ...own].flatMap((id) => keptSetOnce(id) ?? []);
  const lengthMetres = (measured: ReadValue): Quantity<"length"> | undefined => {
    if (measured.quantity !== null && measured.quantity !== "IFCQUANTITYLENGTH") return undefined;
    const unit = measured.unit?.unit;
    if (typeof measured.value !== "number" || !measured.unit || !unit || !isUnitCode(unit) || !unitAllowed("length", unit)) return undefined;
    const si = toSI(measured.value * measured.unit.scale, unit);
    return Number.isFinite(si) ? fromCanonical("length", si) : undefined;
  };
  /** Every length property or quantity in some sets whose unit the file settles, in SI metres. Later sets override earlier ones. */
  const readLengths = (values: readonly ReadValue[]): Record<string, Record<string, Quantity<"length">>> | undefined => {
    let out: Record<string, Record<string, Quantity<"length">>> | undefined;
    for (const measured of values) {
      if (measured.quantity !== null && measured.quantity !== "IFCQUANTITYLENGTH") continue;
      const length = lengthMetres(measured);
      if (length !== undefined) {
        out ??= {};
        (out[measured.set] ??= {})[measured.name] = length;
        continue;
      }
      const existing = out?.[measured.set];
      if (existing && Object.hasOwn(existing, measured.name)) {
        delete existing[measured.name];
        if (Object.keys(existing).length === 0 && out) delete out[measured.set];
      }
    }
    return out && Object.keys(out).length > 0 ? out : undefined;
  };
  /**
   * What one object's sets say of parameters: each value the file names a parameter for (by the key beside it, else
   * by the standard home it sits in), a number with its unit, and how many property values it names none for.
   */
  const valueSets = (setIds: readonly number[]): ImportValueSets | null => {
    if (setIds.length === 0) return null;
    const read = readValues(setIds);
    // Most objects carry no keys: the lookup is built only for one that does.
    const keyed = read.some((r) => isParameterKeysSet(r.set));
    const keyAt = keyed ? parameterKeys(read.map((r): KeyCandidate => ({ set: r.set, name: r.name, text: typeof r.value === "string" ? r.value : null }))) : null;
    const values: ImportValue[] = [];
    let unnamed = 0;
    for (const r of read) {
      if (isParameterKeysSet(r.set)) continue;
      const parameter: ImportValueParameter | null = keyAt?.(r) ?? baselinePartParameter(r.set, r.name) ?? handoverPartParameter(r.set, r.name);
      if (!parameter) {
        if (r.quantity === null && (!r.set.startsWith(OWN_SETS) || r.set === UNMAPPED_PARAMETER_SET) && !isDerivedHandoverProperty(r.set, r.name)) unnamed += 1;
        continue;
      }
      if (isDurationHandoverProperty(r.set, r.name) && parameter.kind === "number") {
        const years = decodeHandoverDurationYears(r.value, r.unit !== null, r.unitNamed);
        if (years !== null) {
          const unit = unstatedUnit(parameter);
          values.push({ set: r.set, property: r.name, value: years, ...(unit ? { unit } : {}), parameter });
          continue;
        }
      }
      if (typeof r.value !== "number") {
        values.push({ set: r.set, property: r.name, value: r.value, parameter });
        continue;
      }
      // A plain number is in its parameter's own unit only when the file names no unit for it: one it names and that can't be read (kVA, by name alone) is not that unit.
      const plain = r.unit || r.unitNamed ? null : unstatedUnit(parameter);
      const unit = r.unit?.unit ?? plain;
      // A number scaled into another unit is kept to the fifteen figures a file's own numbers have.
      const scaled = r.unit && r.unit.scale !== 1 ? Number((r.value * r.unit.scale).toPrecision(15)) : r.value;
      values.push({ set: r.set, property: r.name, value: scaled, ...(unit ? { unit } : {}), parameter });
    }
    return values.length > 0 || unnamed > 0 ? { values, unnamed } : null;
  };
  // A type's values are read once, however many products have the type.
  const typeValueSets = new Map<number, ImportValueSets | null>();
  const typeValues = (type: ReadEntity): ImportValueSets | null => {
    let sets = typeValueSets.get(type.id);
    if (sets === undefined) typeValueSets.set(type.id, (sets = valueSets(refs(type.args[5]))));
    return sets;
  };

  /** One explicit occurrence set with unique property names. Never take native identity from a type or conflicting set. */
  const nativeSet = (id: number, name: string): ReadonlyMap<string, ParamValue> | null => {
    const sets = (psetsOf.get(id) ?? []).flatMap((setId) => {
      const set = file.entities.get(setId);
      return set?.type === "IFCPROPERTYSET" && str(set.args[2]) === name ? [set] : [];
    });
    const set = sets.length === 1 ? sets[0] : undefined;
    if (!set) return null;
    const out = new Map<string, ParamValue>();
    for (const ref of refs(set.args[4])) {
      const prop = file.entities.get(ref);
      const key = prop ? str(prop.args[0]) : null;
      const raw = prop?.type === "IFCPROPERTYSINGLEVALUE" && prop.args[3]?.kind === "null" ? value(prop.args[2]) : null;
      if (key === null || raw === null || out.has(key)) return null;
      out.set(key, raw);
    }
    return out;
  };
  const groups: ImportGroup[] = [...groupIds].flatMap((id) => {
    const g = file.entities.get(id);
    const sourceId = g ? globalIdOf(g) : null;
    if (!g || !sourceId) return [];
    const sets = properties(id, undefined);
    const measured = quantities(id);
    const link = groupLink(sets[LINK_SET]);
    const stated = groupStated(sets[SYSTEM_SET], g.type === "IFCDISTRIBUTIONSYSTEM" && !link ? nativeSet(id, SYSTEM_SET) : null);
    return [
      {
        sourceId,
        entity: schemaEntity(g.type),
        name: str(g.args[2]),
        predefinedType: enumOf(g.args[6]),
        objectType: str(g.args[4]),
        ...(Object.keys(sets).length > 0 ? { properties: sets } : {}),
        ...(Object.keys(measured).length > 0 ? { quantities: measured } : {}),
        memberIds: [...(membersOf.get(id) ?? [])],
        ...(link ? { link } : {}),
        ...(stated ? { stated } : {}),
      },
    ];
  });
  /**
   * What the standard port property sets say of a port: each number once, with the unit the property names (else
   * the project's). A plain value, or a bounded value's set point (else its two bounds when they agree). Many ports
   * may share one set.
   */
  /** A port's standard property sets, or the sets named in `named`. */
  const portSets = (pid: number, named?: ReadonlySet<string>): ReadEntity[] =>
    (psetsOf.get(pid) ?? []).flatMap((p) => {
      const set = file.entities.get(p);
      const name = set?.type === "IFCPROPERTYSET" ? (str(set.args[2]) ?? "") : null;
      return set && name !== null && (named ? named.has(name) : name.startsWith(PORT_SETS)) ? [set] : [];
    });
  /** What a port's standard property sets say it connects to, when they all say the same. Null: none says, or they disagree. */
  const portSetConnects = (pid: number): string | null => {
    const said = new Set(portSets(pid).flatMap((set) => PORT_SET_CONNECTS.find(([end]) => (str(set.args[2]) ?? "").endsWith(end))?.[1] ?? []));
    return said.size === 1 ? ([...said][0] ?? null) : null;
  };
  const portNumbers = (pid: number, named?: ReadonlySet<string>): ReadonlyMap<string, { readonly value: number; readonly unit: ReadEntity | undefined; readonly named: boolean }> => {
    const out = new Map<string, { value: number; unit: ReadEntity | undefined; named: boolean }>();
    for (const set of portSets(pid, named)) {
      for (const propId of refs(set.args[4])) {
        const prop = file.entities.get(propId);
        const key = prop ? str(prop.args[0]) : null;
        if (!prop || !key || out.has(key)) continue;
        let v: ParamValue | null = null;
        let unit: StepToken | undefined;
        if (prop.type === "IFCPROPERTYSINGLEVALUE") {
          v = value(prop.args[2]);
          unit = prop.args[3];
        } else if (prop.type === "IFCPROPERTYBOUNDEDVALUE") {
          const upper = value(prop.args[2]);
          v = value(prop.args[5]) ?? (upper !== null && upper === value(prop.args[3]) ? upper : null);
          unit = prop.args[4];
        }
        const named = refs(unit)[0];
        if (typeof v === "number" && v > 0) out.set(key, { value: v, unit: file.entities.get(named ?? -1), named: named !== undefined });
      }
    }
    return out;
  };
  /**
   * How many breaker poles an electrical port takes: the line conductors (`PHASE_L1`..`PHASE_L3`) its standard set's
   * `ConductorFunction` names. Null: no set names any, or two sets disagree.
   */
  const portPoles = (pid: number): number | null => {
    const said = new Set<number>();
    for (const set of portSets(pid)) {
      for (const propId of refs(set.args[4])) {
        const prop = file.entities.get(propId);
        if (prop?.type !== "IFCPROPERTYENUMERATEDVALUE" || str(prop.args[0]) !== "ConductorFunction") continue;
        const values = prop.args[2]?.kind === "list" ? prop.args[2].items : [];
        const lines = new Set(values.map((v) => (str(v) ?? "").trim().toUpperCase()).filter((v) => LINE_CONDUCTOR.test(v)));
        if (lines.size > 0) said.add(lines.size);
      }
    }
    return said.size === 1 ? ([...said][0] ?? null) : null;
  };
  /** Only explicitly named fields on this port. Distinguish a conflict from an absent field. */
  const portText = (pid: number, key: string): string | null | undefined => {
    let value: string | undefined;
    for (const id of psetsOf.get(pid) ?? []) {
      const set = file.entities.get(id);
      if (set?.type !== "IFCPROPERTYSET" || str(set.args[2]) !== CONNECTOR_SET) continue;
      for (const propId of refs(set.args[4])) {
        const prop = file.entities.get(propId);
        if (!prop || str(prop.args[0]) !== key) continue;
        const token = prop.args[2];
        if (prop.type !== "IFCPROPERTYSINGLEVALUE" || token?.kind !== "typed" || (token.type !== "IFCLABEL" && token.type !== "IFCTEXT")) return null;
        const text = str(token.value);
        if (!text?.trim() || (value !== undefined && value !== text)) return null;
        value = text;
      }
    }
    return value;
  };
  /** A port's opening, and the numbers it is rated at, from the standard port property sets. */
  const portFacts = (pid: number, domain: string | null): Pick<ImportPort, "size" | "rated" | "flowIsRate" | "values" | "systemKind"> => {
    const numbers = portNumbers(pid);
    const length = (key: string): number | undefined => {
      const n = PORT_LENGTHS.has(key) ? numbers.get(key) : undefined;
      if (!n) return undefined;
      // The project's unit stands in only when the property names none; a unit it names that can't be read leaves the number out.
      const perUnit = n.named ? lengthUnitScale(file, n.unit) : scale;
      return perUnit === null ? undefined : n.value * perUnit;
    };
    const inSI = (key: string, type: string, from = numbers): number | undefined => {
      const n = from.get(key);
      if (!n) return undefined;
      const factor = n.named ? siFactor(file, n.unit) : projectUnit(type);
      return factor === null ? undefined : n.value * factor;
    };
    const width = length("NominalWidth");
    const height = length("NominalHeight");
    const diameter = length("NominalDiameter") ?? length("OuterDiameter");
    let size: ImportPortSize | null = null;
    if (diameter !== undefined) size = { shape: "round", diameter };
    else if (width !== undefined && height !== undefined) size = { shape: "rect", width, height };
    // A width alone is a round opening's diameter, as the standard set words it.
    else if (width !== undefined) size = { shape: "round", diameter: width };
    // A connector counts its flow in its own unit (air or liquid); a millionth of it is noise from the conversion.
    const rated: Record<string, number> = {};
    const flowUnit = PORT_FLOW_UNIT[domain ?? ""];
    const flow = flowUnit ? inSI("VolumetricFlowRate", "VOLUMETRICFLOWRATEUNIT") : undefined;
    // A pipe port's volume rate is in gallons per minute, which only some systems count its flow in (#1315).
    const flowIsRate = domain === "pipe" && flowUnit !== undefined && flow !== undefined;
    if (flowUnit && flow !== undefined) rated.flow = Math.round(fromSI(flow, flowUnit) * 1e6) / 1e6;
    else if (domain === "pipe") {
      const loads = portNumbers(pid, PORT_PIPE_LOAD_SETS);
      for (const load of PORT_PIPE_LOADS) {
        const n = load.unit ? inSI(load.name, "POWERUNIT", loads) : loads.get(load.name)?.value;
        if (n === undefined) continue;
        rated.flow = Math.round((load.unit ? fromSI(n, load.unit) : n) * 1e6) / 1e6;
        break;
      }
    }
    const volts = inSI("Voltage", "ELECTRICVOLTAGEUNIT");
    if (volts !== undefined) rated.voltage = Math.round(volts * 1e6) / 1e6;
    const poles = domain === "electrical" ? portPoles(pid) : null;
    if (poles !== null) rated.poles = poles;
    const ratings = domain === "electrical" ? portText(pid, RATED_VOLTAGES) : undefined;
    const systemKind = portText(pid, CONNECTOR_KIND);
    return { size, ...(systemKind !== undefined ? { systemKind } : {}), ...(Object.keys(rated).length > 0 ? { rated } : {}), ...(flowIsRate ? { flowIsRate } : {}), ...(ratings ? { values: { [RATED_VOLTAGES]: ratings } } : {}) };
  };
  const readPort = (pid: number, requireMeasured = false): ImportPort[] => {
    const port = file.entities.get(pid);
    const id = port ? globalIdOf(port) : null;
    if (!port || !id) return [];
    // Only a local placement says where a port is: with none, or on a grid or an alignment, it has no position here.
    const placed = geo.entity(port.args[5]);
    const frame = placed?.type === "IFCLOCALPLACEMENT" && geo.resolvedPlacement(port.args[5]) && (!requireMeasured || geo.readsLocalPlacement(port.args[5])) ? world(port.args[5]) : null;
    // Its placement's own z axis is the way it faces and its own x axis runs along its width, read only where the file writes them out.
    const own = frame ? geo.entity(placed?.args[1]) : null;
    const stated = (i: number): boolean => own?.type === "IFCAXIS2PLACEMENT3D" && geo.entity(own.args[i])?.type === "IFCDIRECTION";
    const systemType = enumOf(port.args[9]);
    // What it connects to is its own PredefinedType; a port with none (IFC2X3) may still say it by the standard set it carries.
    const domain = PORT_CONNECTS[enumOf(port.args[8]) ?? ""] ?? portSetConnects(pid);
    const exact = nativeSet(pid, "MutinyBIM_Port");
    const connectorId = exact?.get("ConnectorId"), systemKind = exact?.get("SystemKind");
    return [
      {
        id,
        name: str(port.args[2]),
        position: frame ? frame.o : null,
        flow: enumOf(port.args[7]),
        connectedTo: (joined.get(pid) ?? []).flatMap((j) => gid(j) ?? []),
        direction: frame && stated(1) ? frame.z : null,
        across: frame && stated(2) ? frame.x : null,
        domain,
        systemType: unset(systemType) ? null : systemType,
        ...(typeof connectorId === "string" && typeof systemKind === "string" && geo.readsLocalPlacement(port.args[5]) ?
          { statedConnector: { id: connectorId, systemKind } } : {}),
        ...portFacts(pid, domain),
      },
    ];
  };

  const products: ImportProduct[] = [];
  /** Systems the file has no object for, made from what their pieces' own properties name, by `revitSystemKey`. */
  const madeSystems = new Map<string, { readonly system: { readonly name: string; readonly classification: string }; readonly members: string[] }>();
  const unreadable: ImportSource["unreadable"][number][] = [];
  const unreadableObjects: ImportUnreadableObject[] | undefined = opts.collectObjectEvidence ? [] : undefined;
  const checkedIds = opts.collectObjectEvidence ? new Set<string>() : undefined;
  // Only a tagged host may own unplaced parameter-only features. The converting
  // rule must still validate their semantics against the actual host geometry.
  type Hosted = NonNullable<ImportProduct["hostedFeatures"]>[number];
  const hosted = new Map<number, Hosted[] | null>();
  const owners = new Map<number, number>();
  const ownerKeys = new Map<number, ParamValue | undefined>();
  const attach = (host: number, id: number, entity: Hosted["entity"]) => {
    const prior = owners.get(id);
    owners.set(id, host);
    if (prior !== undefined && hosted.has(prior)) hosted.set(prior, null);
    if (!ownerKeys.has(host)) ownerKeys.set(host, properties(host, undefined).MutinyBIM_Parameters?.["mutiny.host_key"]);
    const key = ownerKeys.get(host);
    if (typeof key !== "string" || !key || hosted.get(host) === null) return;
    const row = file.entities.get(id);
    const parameters = properties(id, undefined).MutinyBIM_Parameters;
    if (prior !== undefined || !row || row.type !== entity.toUpperCase() ||
        row.args[5]?.kind !== "null" || row.args[6]?.kind !== "null" ||
        parameters?.host_id !== key || placeableFill.has(id)) {
      hosted.set(host, null);
      return;
    }
    const sourceId = globalIdOf(row);
    if (!isIfcGuid(sourceId)) {
      hosted.set(host, null);
      return;
    }
    const items = hosted.get(host) ?? [];
    items.push({ sourceId, entity, parameters, objectType: str(row.args[4]), predefinedType: enumOf(row.args[8]) });
    hosted.set(host, items);
  };
  for (const r of all("IFCRELVOIDSELEMENT")) {
    const id = refs(r.args[5])[0];
    if (id !== undefined && file.entities.get(id)?.type === "IFCVOIDINGFEATURE") attach(refs(r.args[4])[0] ?? -1, id, "IfcVoidingFeature");
  }
  for (const r of all("IFCRELADHERESTOELEMENT")) {
    for (const id of refs(r.args[5])) attach(refs(r.args[4])[0] ?? -1, id, "IfcSurfaceFeature");
  }

  const duplicateSourceIds = opts.collectObjectEvidence ? new Set<string>() : undefined;
  const shapeless = new Map<string, number>();
  const noShape = "it has no shape of its own (its parts may come in on their own)";
  let alignmentNests: ReadonlyMap<number, readonly number[]> | null = null;
  let alignmentAngleToRad: number | null = null;
  let alignmentCurveCache: AlignmentCurveCache | null = null;
  let seen = 0;
  for (const e of file.entities.values()) {
    // A modeled clearance is a product in its own right. Ordinary virtual
    // space boundaries must remain excluded from physical takeoffs.
    const clearance = e.type === "IFCVIRTUALELEMENT" && enumOf(e.args[8]) === "CLEARANCE";
    if ((NOT_PRODUCTS.has(e.type) && !clearance) || groupIds.has(e.id)) continue;
    if (e.type === "IFCSURFACEFEATURE" && hosted.get(owners.get(e.id) ?? -1)) continue;
    const sourceId = globalIdOf(e);
    if (!sourceId) continue;
    const placementRef = e.args[5];
    const placement = placementRef?.kind === "ref" ? file.entities.get(placementRef.id) : undefined;
    const placed = placement !== undefined && PLACEMENTS.has(placement.type);
    const written = schemaEntity(e.type);
    // Without a placement, distinguish product occurrences from types, relationships and properties.
    if (!placed && !isProductClass(written)) continue;
    if (checkedIds && isIfcGuid(sourceId)) {
      if (checkedIds.has(sourceId)) duplicateSourceIds?.add(sourceId);
      else checkedIds.add(sourceId);
    }
    if (++seen % 2000 === 0 && opts.isCancelled?.()) throw new IfcReadCancelled();
    const spatial = e.type === "IFCSPACE";
    const type = typeOf.get(e.id);
    // An IFC2X3 general entity whose type says what it is (an IfcFlowSegment typed IfcPipeSegmentType) reads as that entity.
    const specific = specificEntityOf(written, type?.type);
    const entity = specific ?? written;
    // A type and the base class select the conversion. The receipt must describe
    // the actual occurrence, including legacy cases outside the current schema.
    const receiptEntity = !opts.collectObjectEvidence ? entity
      : e.type.endsWith("STANDARDCASE") ? `${written}StandardCase`
      : e.type.endsWith("ELEMENTEDCASE") ? `${written}ElementedCase` : written;
    const predefinedIndex = spatial ? 9 : ownIndex(written, "PredefinedType");
    // What a product is may be said once, on its type: its own PredefinedType wins, and the type's fills in when it is unset.
    const own = predefinedIndex !== null ? enumOf(e.args[predefinedIndex]) : null;
    const assigned = typePredefined(type);
    const typed = unset(own) ? assigned : null;
    const ambiguousPredefinedType = uncertainType.has(e.id) || (!unset(own) && !unset(assigned) && own !== assigned);
    const predefinedType = unset(typed) ? own : typed;
    // A user-defined kind named on the type is named in the type's ElementType.
    const objectType = str(e.args[4]) ?? (typed === "USERDEFINED" ? str(type?.args[TYPE_OWN_START - 1]) : null);
    const name = str(e.args[2]);
    const typeSets = type ? typeValues(type) : null;
    const role = typeSets?.values.find((v) => v.parameter.name === "accessory_role")?.value;
    const homes = generalEntitiesOf(entity, predefinedType, typeof role === "string" ? role : null);
    const general = specific ? [...homes.filter((g) => g !== written), written] : homes;
    if (!placed && e.type !== "IFCALIGNMENT") {
      const label = name ? `${name} (${sourceId})` : sourceId;
      let reason = `${label} has no placement reference in the file`;
      if (placementRef?.kind === "ref") {
        reason = placement
          ? `${label} refers to #${placementRef.id}, which is not a placement`
          : `the placement of ${label} refers to #${placementRef.id}, which is missing from the file`;
      }
      opts.onUnreadable?.(e.id, entity, reason);
      unreadable.push({ entity, count: 1, reason, classHint: { predefinedType, objectType, ...(general.length > 0 ? { generalEntities: general } : {}) } });
      if (unreadableObjects && unreadableObjects.length < IMPORT_OBJECT_EVIDENCE_PER_OUTCOME) {
        const detail = placementRef?.kind !== "ref" ? "it has no placement reference in the file"
          : placement ? `#${placementRef.id} is not a placement`
          : `its placement refers to #${placementRef.id}, which is missing from the file`;
        recordImportObjectEvidence(unreadableObjects, { sourceId, entity: receiptEntity, name }, { outcome: "unreadable", reason: detail });
      }
      continue;
    }
    // An alignment can omit its placement, but a broken reference must not turn into the world origin.
    const unresolved = placementRef?.kind !== "null" && !geo.resolvedPlacement(placementRef);
    const frame = world(placementRef);
    const positioningStation = unresolved ? undefined : stationOf(e, placement);
    // A wall, column, slab or ceiling drawn as a brep that is a straight upright prism reads as that prism (a wall's, thin slots and all; hollow tubes/walls stay linked as "an outline with holes"); a beam, as a prism along its length.
    const column = entity === "IfcColumn" || entity === "IfcColumnStandardCase" || general.includes("IfcColumn");
    const slab = /^IfcSlab(StandardCase|ElementedCase)?$/.test(entity) || general.includes("IfcSlab");
    const fileMaterial = materialOf.get(e.id) ?? (type ? (materialOf.get(type.id) ?? null) : null);
    const storeyId = storeyOf(e.id);
    const readOpts = {
      boundsFrame: frame,
      preserveFaceSets: !spatial && storeyId !== null && facilityLevels.has(storeyId),
      // A room drawn as faces reads as its floor outline only when they close round one upright prism (`explainFaces`).
      meshPrisms: entity === "IfcSpace" || column || slab || entity === "IfcWall" || entity === "IfcWallStandardCase" || general.includes("IfcWall") || (entity === "IfcCovering" && predefinedType === "CEILING"),
      meshPrismsAlong: entity === "IfcBeam" || entity === "IfcBeamStandardCase" || general.includes("IfcBeam"),
      // A pipe or duct piece drawn as a closed tube of flat faces (Revit's IFC2X3 export), as the straight piece it is.
      meshRuns: entity === "IfcPipeSegment" || entity === "IfcDuctSegment",
      slottedPrisms: entity === "IfcWall" || entity === "IfcWallStandardCase" || general.includes("IfcWall"),
      notchedPrisms: slab,
      footprints: entity === "IfcSpace",
      explainFaces: entity === "IfcSpace",
      arcOutlines: true,
      memberSections: column || entity === "IfcBeam" || entity === "IfcBeamStandardCase" || general.includes("IfcBeam") || entity === "IfcMember" || entity === "IfcMemberStandardCase" || general.includes("IfcMember"),
      topCuts: entity === "IfcWall" || entity === "IfcWallStandardCase" || general.includes("IfcWall"),
    };
    const shape = geo.readShape(unresolved ? undefined : e.args[6], frame, readOpts);
    if (unresolved) shape.unread = geo.unresolvedPlacementReason(placementRef);
    let semanticAlignment: ImportProduct["alignment"];
    if (!unresolved && e.type === "IFCALIGNMENT") {
      alignmentNests ??= buildAlignmentNestsIndex(file);
      // Missing units already use SI. An explicitly unresolvable unit
      // must not turn a degree value into the same number of radians.
      alignmentAngleToRad ??= projectUnit("PLANEANGLEUNIT") ?? NaN;
      alignmentCurveCache ??= new Map();
      const parsed = readSemanticAlignment(file, e, scale, frame, alignmentAngleToRad, alignmentNests, alignmentCurveCache);
      if (parsed) {
        semanticAlignment = parsed.spec;
        for (const p of parsed.boundsPoints) shape.points.push(p);
        shape.unread = null;
      }
    }
    // A type can supply a missing body, but cannot recover a failed occurrence transform.
    if (!unresolved && shape.unread === null && shape.extrusions.length === 0 && shape.sweptDisks.length === 0 && shape.meshes.length === 0 && shape.points.length === 0 && type) {
      for (const m of refs(type.args[6])) geo.readTypeMap(file.entities.get(m), frame, shape, readOpts);
    }
    // Keep the indexed mesh for the link, but report why it could not define a room.
    if (shape.unread === MESH_GEOMETRY && shape.facesWhy) shape.unread = shape.facesWhy;
    const hasShape = shape.extrusions.length > 0 || shape.sweptDisks.length > 0 || shape.meshes.length > 0 || shape.points.length > 0 || semanticAlignment !== undefined;
    // A roof with no shape of its own is made of its parts (its slabs), and a stair of its flights and landings: the rule reads them.
    const made = !hasShape && (e.type === "IFCROOF" || (e.type === "IFCSTAIR" && stairsOfFlights.has(e.id))) ? madeParts.get(e.id) : undefined;
    const incomplete = made !== undefined && incompleteWholes.has(e.id);
    if (incomplete) shape.unread ??= `a ${e.type === "IFCROOF" ? "roof" : "stair"} with incomplete or repeated parts`;
    const parts = made && !incomplete ? [...made] : [];
    if (!hasShape && e.args[6]?.kind !== "ref" && !incomplete && parts.length === 0) {
      opts.onUnreadable?.(e.id, entity, noShape);
      shapeless.set(entity, (shapeless.get(entity) ?? 0) + 1);
      if (unreadableObjects && unreadableObjects.length < IMPORT_OBJECT_EVIDENCE_PER_OUTCOME) recordImportObjectEvidence(unreadableObjects, { sourceId, entity: receiptEntity, name }, { outcome: "unreadable", reason: noShape });
      continue;
    }
    const widthIndex = ownIndex(entity, "OverallWidth");
    const heightIndex = ownIndex(entity, "OverallHeight");
    const flexible = entity === "IfcDuctSegment" && predefinedType === "FLEXIBLESEGMENT";
    // The words settle only what the predefined type leaves open, on what the file already says is a duct.
    const calledFlexible = entity === "IfcDuctSegment" && unset(predefinedType) && !ambiguousPredefinedType && namedFlexible(type ? str(type.args[2]) : null);
    // A flex duct's centreline is its own Axis representation, read only from a measured local placement: never inferred from the tube.
    const flexCentreline = (flexible || calledFlexible) && readsProjectLengths() && geo.readsLocalPlacement(placementRef) ? geo.readPolylineAxis(e.args[6], frame) : undefined;
    const ports = (portsOf.get(e.id) ?? []).flatMap((pid) => readPort(pid, flexible));
    const host = filledHost.get(e.id);
    const hostId = host !== undefined ? gid(host) : null;
    const aggParentRef = parent.get(e.id);
    const aggParentEntity = aggParentRef !== undefined ? file.entities.get(aggParentRef) : undefined;
    const aggregateParentId = aggParentEntity && !NOT_PRODUCTS.has(aggParentEntity.type) ? (globalIdOf(aggParentEntity) ?? undefined) : undefined;
    const filledOpening = host !== undefined ? openingBody(filledBy.get(e.id)) : undefined;
    const curtainWallId = curtainWallOf(e.id);
    const filling = fillingOpening?.get(e.id);
    const openingType = filling != null && !ambiguousOpenings?.has(filling) ? file.entities.get(filling)?.type : undefined;
    const verifiedOpeningHostId = (openingType === "IFCOPENINGELEMENT" || openingType === "IFCOPENINGSTANDARDCASE") && isIfcGuid(hostId) ? hostId : undefined;
    const local = !unresolved && geo.readsLocalPlacement(placementRef);
    const measuredOpeningPlacement = measuresOpeningPositions && (entity === "IfcDoor" || entity === "IfcWindow" || general.includes("IfcDoor") || general.includes("IfcWindow"))
      && local;
    const measuredOpeningBody = measuredOpeningPlacement && geo.readsRectangularBody(e.args[6]);
    const measuredSlabBody = measuresOpeningPositions && (entity === "IfcSlab" || general.includes("IfcSlab")) && local && geo.readsPrismaticBody(e.args[6]);
    const verifiedStoreyId = verifiedStoreyOf(e.id);
    const verifiedSystemId = systemAssignments?.get(e.id) ?? undefined;
    const openings = openingsIn.get(e.id) ?? 0;
    const ownSets = valueSets(psetsOf.get(e.id) ?? []);
    const keptSets = keptSetsOf(type, psetsOf.get(e.id) ?? []);
    const ownCodes = codesOf.get(e.id) ?? [];
    const typeCodes = type ? (codesOf.get(type.id) ?? []) : [];
    const common = openingThermalPset(entity);
    const opening: OpeningProperties | undefined = common ? { common, ratios: {}, measured: {} } : undefined;
    const measuredProperties = opening?.measured ?? {};
    const sets = properties(e.id, type, opening, measuredProperties);
    if (entity === "IfcReinforcingBar" || entity === "IfcReinforcingMesh" || entity === "IfcTendon") {
      const ownAttr = (attrName: string): StepToken | undefined => {
        const i = ownIndex(entity, attrName);
        const raw = i !== null ? e.args[i] : undefined;
        if (raw && raw.kind !== "null") return raw;
        if (!type) return undefined;
        const typeName = ifcEntityName(type.type);
        const ti = typeName ? ownAttributes(typeName).indexOf(attrName) : -1;
        return ti >= 0 ? type.args[TYPE_OWN_START + ti] : undefined;
      };
      const reinforcingValue = (attr: string): ParamValue | null => {
        const token = ownAttr(attr);
        // Preserve an explicitly invalid size so the importer can distinguish it
        // from an omitted size that can be inferred from the shape.
        if (attr === "NominalDiameter") {
          const diameter = value(token);
          return typeof diameter === "number" ? diameter * scale : diameter;
        }
        if (attr === "BarLength" || attr === "MinCurvatureRadius") return numberOf(token, scale);
        if (attr === "TensionForce") {
          const force = projectUnit("FORCEUNIT");
          return force === null ? null : numberOf(token, force);
        }
        if (attr === "CrossSectionArea") {
          // Normalize occurrence and inherited type areas to mm² alongside the mm lengths.
          const factor = projectUnit("AREAUNIT");
          const areaSI = factor === null ? null : numberOf(token, factor);
          return areaSI === null ? null : fromSI(areaSI, "mm2");
        }
        return value(token);
      };
      const reinfProps: Record<string, ParamValue> = { ...(sets[entity] ?? {}) };
      const attrs = entity === "IfcTendon"
        ? ["SteelGrade", "NominalDiameter", "CrossSectionArea", "TensionForce", "MinCurvatureRadius"]
        : ["SteelGrade", "NominalDiameter", "CrossSectionArea", "BarLength", "BarSurface", "BendingShapeCode"];
      for (const attr of attrs) {
        const v = reinforcingValue(attr);
        if (v !== null) reinfProps[attr] = v;
      }
      if (Object.keys(reinfProps).length > 0) sets[entity] = reinfProps;
    }
    // A piece the file puts in no system, whose own properties name the one it is in (Revit's IFC2X3 export).
    const ownRunValues = readValues(psetsOf.get(e.id) ?? []);
    const typeRunValues = type ? readValues(refs(type.args[5])) : [];
    const system = (groupsOf.get(e.id) ?? []).some((g) => systemGroups.has(g)) ? null : revitSystemOf(ownRunValues, typeRunValues);
    const madeSystem = system === "conflict" || system?.classification === null ? null : system;
    if (madeSystem) {
      const key = revitSystemKey(madeSystem);
      const made = madeSystems.get(key) ?? { system: madeSystem, members: [] };
      made.members.push(sourceId);
      madeSystems.set(key, made);
    }
    const enumAttributes = entity === "IfcDoor" || entity === "IfcWindow" ? openingEnum(entity, e, type, legacy) : undefined;
    // Let the normal field mapping consume the visual evidence. An authored choice, including false, wins.
    const op = enumAttributes?.OperationType?.value;
    if (entity === "IfcDoor" && !legacy && (op === "SINGLE_SWING_LEFT" || op === "SINGLE_SWING_RIGHT")
      && sets.MutinyBIM_Architecture?.GlazedLeaf === undefined && shape.extrusions.length >= 5
      && byType.has("IFCSTYLEDITEM") && hasGlazedLeaf(geo, e.args[6], frame, shape, itemStyles ??= stylesByItem(all("IFCSTYLEDITEM")))) {
      (sets.MutinyBIM_Architecture ??= {}).GlazedLeaf = true;
    }
    const section = entity === "IfcBeam" || general.includes("IfcBeam")
      ? sets[ELEMENT_SET]?.SectionName ?? sets.MutinyBIM_Structural?.Section
      : undefined;
    const sectionName = typeof section === "string" && section.trim() ? section.trim() : undefined;
    const pipe = entity === "IfcPipeSegment" || general.includes("IfcPipeSegment");
    // A nominal size the file states: its own (the IFC set, ours), else the size label Revit writes (`revitNominalMm`).
    const runValues = [...typeRunValues, ...ownRunValues];
    const fileNominalMm = pipe ? runNominalMm(e.id, type) : undefined;
    const labelNominalMm = pipe && fileNominalMm === undefined ? revitNominalMm(runValues) : undefined;
    const nominalMm = fileNominalMm ?? labelNominalMm ?? undefined;
    const storedRun = pipe ? sets.MutinyBIM_Run : undefined;
    const fittingMake = fittingMakeOf(sets, ownSets?.values ?? []);
    const lineFace = lineFaceOf(sets[PLACEMENT_SET]);
    const roll = sets[PLACEMENT_SET]?.RollDeg;
    const lateral = sets[PLACEMENT_SET]?.Lateral;
    const topStorey = sets[PLACEMENT_SET]?.TopStorey;
    const materialId = sets[UNMAPPED_PARAMETER_SET]?.[MATERIAL_ID_KEY] ?? sets.MutinyBIM_Type?.[MATERIAL_ID_KEY];
    const lengths = readLengths(runValues);
    // A depth square to the beam is read in the file's own length unit, and only beside the words that say so.
    const depthMeasured = entity === "IfcBeam" ? sets[PLACEMENT_SET]?.DepthMeasured : undefined;
    const statedDepth = lengths?.[PLACEMENT_SET]?.StatedDepth;
    const statedClassId = statedClassOf(sets[ELEMENT_SET]);
    const statedHome = statedClassId ? activeClassRegistry().getClass(statedClassId)?.ifc?.entity : undefined;
    const roundTripGeneral = statedHome === "IfcFurnishingElement" && refinedComponentCategory(entity, predefinedType) !== null && stairOf(e.id) === null
      && !general.includes("IfcFurnishingElement")
      ? [...general, "IfcFurnishingElement"]
      : general;
    const exactPart = nativeSet(e.id, "MutinyBIM_Part");
    const partClass = exactPart?.get("Class"), category = exactPart?.get("Category"), connectorCount = exactPart?.get("ConnectorCount");
    // A straight piece's stated length: it says which way a piece drawn as a box runs.
    const run = pipe || entity === "IfcDuctSegment" || general.includes("IfcDuctSegment") || general.includes("IfcFlowSegment");
    const stated = run ? statedRunLengthMm(ownRunValues, typeRunValues, lengthMetres) : undefined;
    if (stated === null) shape.unread ??= "a run with conflicting lengths in the file";
    const runLength = stated ?? undefined;
    const statedDiameter = calledFlexible || flexible ? statedRunLengthMm(ownRunValues, typeRunValues, lengthMetres, "Diameter") : undefined;
    // A box read from flat faces runs along the one edge its stated length names; with no such edge, which way it runs is unknown.
    if (shape.facedBoxEdges && shape.facedBoxEdges.filter((edge) => matchesStatedRunLength(edge, runLength)).length !== 1) shape.unread ??= FACED_BOX_UNREAD;
    // A pipe the file names no material for, whose Revit properties do (`revitPipeMaterialOf`).
    const revitMaterial = pipe && fileMaterial === null && typeof storedRun?.material !== "string" && typeof storedRun?.materialId !== "string" ? revitPipeMaterialOf(runValues) : undefined;
    // A type supplies the material only in the absence of an occurrence assignment.
    const materialOwner = ownMaterial.has(e.id) ? e.id : type?.id;
    const conflictingMaterial = revitMaterial === null || (pipe && materialOwner !== undefined && conflictingMaterials.has(materialOwner))
      || (storedRun !== undefined && conflictingRunProduct(ownRunValues, typeRunValues));
    // A coordination envelope cannot become a measured solid on a round trip.
    if (column && sets[PLACEMENT_SET]?.SectionSource === "Placeholder") shape.unread ??= "a placeholder block for an unresolved column section";
    const axisOnly = entity === "IfcBeam" && sets[PLACEMENT_SET]?.SectionSource === "AxisOnly";
    const axisWidth = lengths?.[PLACEMENT_SET]?.SectionWidth;
    const axisDepth = lengths?.[PLACEMENT_SET]?.SectionDepth;
    const axis = axisOnly && !hasShape && !shape.unread && local && !refs(type?.args[6]).length &&
      (sets[PLACEMENT_SET]?.SectionWidth === undefined || axisWidth !== undefined) &&
      (sets[PLACEMENT_SET]?.SectionDepth === undefined || axisDepth !== undefined) ? geo.singleAxis(e.args[6], frame) : null;
    // A circular envelope on its own is insufficient. Use the declared trade size in the file's length unit.
    const diameter = entity === "IfcCableCarrierSegment" ? lengths?.MutinyBIM_Run?.diameter : undefined;
    const trade = diameter === undefined ? undefined : runSizeSchema.safeParse({
      shape: "conduit", tradeSizeMm: Number(fromSI(diameter, "mm").toPrecision(12)), conduitType: sets.MutinyBIM_Run?.conduitType,
    });
    const tradeSize = trade?.success && trade.data.shape === "conduit" ? trade.data : undefined;
    const runSizing = fileNominalMm === null || labelNominalMm === null || nominalMm !== undefined || storedRun || tradeSize || conflictingMaterial || revitMaterial?.material ? {
      ...(conflictingMaterial ? { conflictingMaterialLabels: true } : {}),
      ...(tradeSize ? { tradeSize } : {}),
      ...(nominalMm !== undefined ? { nominalMm } : {}),
      ...(fileNominalMm === null ? { conflictingNominalDiameters: true } : {}),
      ...(labelNominalMm === null ? { conflictingNominalLabels: true } : {}),
      ...(typeof labelNominalMm === "number" ? { nominalFromLabel: true } : {}),
      ...(typeof storedRun?.material === "string" ? { material: storedRun.material } : {}),
      ...(typeof storedRun?.materialId === "string" ? { materialId: storedRun.materialId } : {}),
      ...(typeof storedRun?.spec === "string" ? { spec: storedRun.spec } : {}),
      ...(storedRun?.pumped === true ? { pumped: true } : {}),
      ...(revitMaterial?.material ? { material: revitMaterial.material, materialWords: revitMaterial.words } : {}),
    } : undefined;
    // Its own layer set (or a usage of one), else its type's, unless it has a material of another kind of its own.
    const ownLayers = layersOf.get(e.id);
    const typeLayers = type && !ownMaterial.has(e.id) ? layersOf.get(type.id) : undefined;
    const materialLayers = ownLayers !== undefined || typeLayers !== undefined
      ? readMaterialLayers(file, ownLayers ?? (typeLayers as number), ownLayers !== undefined ? "occurrence" : "type", frame,
        [...shape.extrusions.flatMap((x) => x.base.flatMap((q) => [q, { x: q.x + x.along.x, y: q.y + x.along.y, z: q.z + x.along.z }])), ...shape.points], scale) ?? undefined
      : undefined;
    const oneMaterial = materialLayers ? undefined : readOneMaterial(file, e.id, type?.id);
    // Dedicated rules can place a whole from mesh or box points alone. Use the same
    // shape reading, including mapped fallback, even when no representation is named Body.
    if (hasShape && wholes.has(e.id) && isPhysicalEntity(entity)) drawnWholes.add(e.id);
    const physical = isPhysicalEntity(entity) && !wholes.has(e.id);
    if (parent.has(e.id)) aggregatedProducts.set(products.length, e.id);
    // A separate IfcRelVoidsElement removes material even when the body alone is rectangular.
    const evidence = physical && !openings && local
      ? boxEvidence(geo, frame, scale, e.args[6], type?.args[6]) : undefined;
    // A body of several separate solids, each traced on its own, for the classes that come in as their pieces.
    // A closed kinematic chain is not a set of independent rigid pieces. Retain its measured mesh.
    const closedChain = sets[ELEMENT_SET]?.MotionConstraint === "ClosedChain";
    const pieces = !closedChain && !evidence && physical && !openings && (PIECED_ENTITIES.has(entity) || asksForItsOwn(statedClassId)) && local
      ? pieceEvidence(geo, frame, scale, e.args[6]) : undefined;
    // A body that is one free-form mesh: its triangles in the product's own frame (`ImportGeometry.mesh`), for a rule
    // that keeps it as a mesh file when no exact simple solid fits (its faces, as box evidence, are tried first). A
    // product with no body reads its type's map.
    const typeMesh = (t: ReadEntity): ImportMesh | null => {
      const maps = refs(t.args[6]);
      const map = maps.length === 1 ? file.entities.get(maps[0] as number) : undefined;
      return map ? geo.readMappedMesh(map.args[1], geo.axis2(map.args[0])) : null;
    };
    const mesh = physical && !openings && local && shape.unread === MESH_GEOMETRY && !pieces
      ? geo.readMesh(e.args[6], IDENTITY) ?? (e.args[6]?.kind !== "ref" && type ? typeMesh(type) : null) ?? undefined
      : undefined;
    const partExportClass = (evidence || pieces || mesh) && boxSchema && !uncertainType.has(e.id) ? partClassOf(e, entity, type, boxSchema) : undefined;
    const typeFamily = type?.type.endsWith("TYPE") ? str(type.args[TYPE_OWN_START - 1])?.trim() : null;
    const positioningAlignmentId = positioning.get(e.id);
    // A bend whose surface isn't read: its section and arc, to compare with its openings.
    const roundArc = !unresolved && shape.unread !== null && shape.points.length === 0 && ports.length === 2 ? geo.readRoundArc(e.args[6], frame) : null;
    const ownSizes = run || roundArc ? writtenSizesMm(ownRunValues, lengthMetres) : [];
    const writtenSizes = (run || roundArc) && ownSizes.length === 0 ? writtenSizesMm(typeRunValues, lengthMetres) : ownSizes;
    products.push({
      sourceId,
      entity,
      ...(receiptEntity !== entity ? { writtenEntity: receiptEntity } : {}),
      ...(roundTripGeneral.length > 0 ? { generalEntities: roundTripGeneral } : {}),
      ...(partExportClass ? { partExportClass } : {}),
      // A whole made of other elements isn't boxed when no class takes it: its parts come in on their own. Nor is a part its whole already draws.
      ...(physical ? { physical: true } : {}),
      predefinedType,
      ...(ambiguousPredefinedType ? { ambiguousPredefinedType: true } : {}),
      objectType,
      name,
      longName: spatial ? str(e.args[7]) : null,
      tag: spatial ? null : str(e.args[7]),
      storeyId,
      typeId: type ? globalIdOf(type) : null,
      typeName: type ? str(type.args[2]) : null,
      ...(typeFamily ? { typeFamily } : {}),
      hostId,
      ...(aggregateParentId ? { aggregateParentId } : {}),
      ...(filledOpening ? { filledOpening } : {}),
      ...(curtainWallId ? { curtainWallId } : {}),
      ...(verifiedOpeningHostId ? { verifiedOpeningHostId } : {}),
      ...(measuredOpeningPlacement ? { measuredOpeningPlacement: true } : {}),
      ...(measuredOpeningBody ? { measuredOpeningBody: true } : {}),
      ...(measuredSlabBody ? { measuredSlabBody: true } : {}),
      ...(verifiedStoreyId ? { verifiedStoreyId } : {}),
      ...(verifiedSystemId ? { verifiedSystemId } : {}),
      ...(sectionName ? { sectionName } : {}),
      ...(openings > 0 ? { openings } : {}),
      ...(featuresIn.has(e.id) ? { features: featuresIn.get(e.id) } : {}),
      ...(hosted.has(e.id) ? { hostedFeatures: hosted.get(e.id) } : {}),
      ...(system === "conflict" ? { conflictingSystemLabels: true } : {}),
      ...(system && system !== "conflict" && system.classification === null ? { unresolvedSystemName: system.name } : {}),
      groupIds: [...(groupsOf.get(e.id) ?? []), ...(madeSystem ? [revitSystemKey(madeSystem)] : [])],
      geometry: {
        extrusions: shape.extrusions,
        ...(flexCentreline ? { axis: flexCentreline } : {}),
        ...((flexible || calledFlexible) && !flexCentreline && geo.hasAxis(e.args[6]) ? { axisUnread: true } : {}),
        ...(shape.sweptDisks.length > 0 ? { sweptDisks: shape.sweptDisks } : {}),
        ...(shape.meshes.length > 0 ? { meshes: shape.meshes } : {}),
        bounds: boundsOf(shape.meshWorldCorners.length ? shape.points.concat(shape.meshWorldCorners) : shape.points, shape.sweptDisks),
        ...(evidence ? { boxEvidence: evidence } : {}),
        ...(pieces ? { pieces } : {}),
        ...(mesh ? { mesh } : {}),
        ...(roundArc ? { roundArc } : {}),
        unread: shape.unread ?? cutsUnread(shape),
      },
      ...(semanticAlignment ? { alignment: semanticAlignment } : {}),
      ...(positioningStation ? { positioningStation } : {}),
      ...(positioningAlignmentId ? { positioningAlignmentId } : {}),
      placement: !unresolved ? { origin: frame.o, xAxis: frame.x, zAxis: frame.z, bounds: boundsIn(frame, shape.points, shape.sweptDisks, shape.meshes) } : null,
      ...(lineFace ? { lineFace } : {}),
      ...(roll === undefined ? {} : { lineRoll: typeof roll === "number" && (lateral === "center" || lateral === "left" || lateral === "right")
        ? { degrees: roll, lateral } : null }),
      ...(depthMeasured === undefined ? {} : { squareDepthMm: depthMeasured === DEPTH_SQUARE_TO_MEMBER && statedDepth !== undefined ? squareDepthMm(statedDepth) : null }),
      ...(axisOnly ? { memberAxis: axis ? {
        ends: axis,
        ...(axisWidth !== undefined ? { widthMm: fromSI(axisWidth, "mm") } : {}),
        ...(axisDepth !== undefined ? { depthMm: fromSI(axisDepth, "mm") } : {}),
      } : null } : {}),
      ...(["Catalogue", "Stated"].includes(String(sets[PLACEMENT_SET]?.SectionSource)) ? { catalogueProfile: true } : {}),
      ...(entity === "IfcColumn" && typeof topStorey === "string" && topStorey ? { topStoreyId: topStorey } : {}),
      ...(statedClassId ? { statedClassId } : {}),
      ...(typeof partClass === "string" && typeof category === "string" && typeof connectorCount === "number" &&
        geo.readsLocalPlacement(e.args[5]) && geo.readsCircularBody(e.args[6]) ?
        { statedPart: { classId: partClass, category, connectorCount } } : {}),
      properties: sets,
      ...(keptSets.length > 0 ? { keptSets } : {}),
      ...(ownCodes.length > 0 || typeCodes.length > 0 ? { classifications: { own: ownCodes, type: typeCodes } } : {}),
      ...(enumAttributes ? { enumAttributes } : {}),
      ...(sets[PLACEMENT_SET]?.OpensToward === "+Y" ? { opensTowardY: true } : {}),
      ...(entity === "IfcDoor" ? { turnedEnumAttributes: enumAttributes?.OperationType
        ? { ...enumAttributes, OperationType: { ...enumAttributes.OperationType, value: turnedOperation(enumAttributes.OperationType.value) } } : {} } : {}),
      ...(entity === "IfcStairFlight" ? { measuredAttributes: flightAttributes(e, scale), ...(revitFeet(e) ? { measuredAttributeAlternatives: [flightAttributes(e, REVIT_FOOT_MM)] } : {}) } : {}),
      ...(opening && Object.keys(opening.ratios).length > 0 ? { ratios: opening.ratios } : {}),
      ...(Object.keys(measuredProperties).length > 0 ? { measuredProperties } : {}),
      ...(lengths ? { lengths } : {}),
      ...(typeSets ? { typeValues: typeSets } : {}),
      ...(ownSets ? { ownValues: ownSets } : {}),
      ...(sets[PLACEMENT_SET]?.FillOffset !== undefined ? { standsAcross: true } : {}),
      ...(sets[PLACEMENT_SET]?.Origin === "Centre" ? { originAtCentre: true } : {}),
      ...(fittingMake ? { fittingMake } : {}),
      overall: {
        width: widthIndex !== null ? numberOf(e.args[widthIndex], scale) : null,
        height: heightIndex !== null ? numberOf(e.args[heightIndex], scale) : null,
      },
      material: fileMaterial ?? (revitMaterial && !revitMaterial.material ? revitMaterial.words : null),
      ...(typeof materialId === "string" && materialId.trim() ? { materialId: materialId.trim() } : {}),
      ...(materialLayers ? { materialLayers } : {}),
      ...(oneMaterial ? { oneMaterial } : {}),
      ...(runSizing ? { runSizing } : {}),
      ...(writtenSizes.length > 0 ? { writtenSizesMm: writtenSizes } : {}),
      ...(runLength !== undefined ? { runLength } : {}),
      ...(calledFlexible ? { calledFlexible } : {}),
      ...(statedDiameter !== undefined ? { statedDiameter } : {}),
      ports,
      ...(parts.length > 0 ? { parts } : {}),
    });
  }
  // A child can precede its whole in STEP. Only consider it a fallback if no ancestor draws it,
  // and record which drawn whole covers it so the planner can follow that whole without duplicating it.
  const drawnOwner = aggregateOwner<number>((row, above) => drawnWholes.has(row.id) ? row.id : above);
  for (const [index, id] of aggregatedProducts) {
    const item = products[index];
    const direct = parent.get(id);
    if (!item || direct === undefined) continue;
    const drawn = drawnOwner(id);
    const stair = item.entity === "IfcMember" ? stairOf(id) : null;
    // A conflicting owner could already draw this child. Keep it linked rather
    // than duplicating it or assigning it to the last parent in file order.
    const partOf = drawn === false ? null : (typeof stair === "number" ? wholeIdentity(stair) : null) ?? wholeIdentity(direct);
    const drawnByWhole = typeof drawn === "number" ? wholeIdentity(drawn) : null;
    if (drawn === null && stair === null && !partOf) continue;
    const clearPhysical = drawn !== null || typeof stair === "number";
    products[index] = {
      ...item,
      ...(item.physical && clearPhysical ? { physical: false } : {}),
      ...(partOf ? { partOf: drawnByWhole ? { ...partOf, drawnByWhole } : partOf } : {}),
    };
  }
  for (const [entity, count] of shapeless) unreadable.push({ entity, count, reason: noShape });
  for (const { system, members } of madeSystems.values()) groups.push(revitSystemGroup(system, members));
  const workSchedules = readWorkSchedules(file, all, gid);
  return { id: opts.sourceId, label: opts.label, disciplines: opts.disciplines, storeys, groups, products, unreadable,
    ...(workSchedules.length > 0 ? { workSchedules } : {}),
    ...(unreadableObjects ? { unreadableObjects } : {}), ...(duplicateSourceIds ? { duplicateSourceIds: [...duplicateSourceIds] } : {}) };
}

function numberOf(t: StepToken | undefined, scale: number): number | null {
  const v = value(t);
  return typeof v === "number" && v > 0 ? v * scale : null;
}

function sameMaterialName(a: string, b: string): boolean {
  return pipeMaterialWordKey(a) === pipeMaterialWordKey(b);
}

/** Retain the original representative label for display. An aggregate cannot identify
 * a single physical product when its members disagree or are unreadable. */
function materialDescription(file: StepFile, id: number, depth = 0, inSet = false): { name: string | null; multiple: boolean } {
  const m = file.entities.get(id);
  const unknown = { name: null, multiple: false };
  if (!m || depth > 4) return unknown;
  switch (m.type) {
    case "IFCMATERIAL":
      return { name: str(m.args[0]), multiple: false };
    case "IFCMATERIALPROFILESETUSAGE":
    case "IFCMATERIALLAYERSETUSAGE":
    case "IFCMATERIALLAYER":
      return materialDescription(file, refs(m.args[0])[0] ?? -1, depth + 1, inSet);
    case "IFCMATERIALPROFILE":
    case "IFCMATERIALCONSTITUENT":
      return materialDescription(file, refs(m.args[2])[0] ?? -1, depth + 1, inSet);
    case "IFCMATERIALPROFILESET":
    case "IFCMATERIALLAYERSET":
    case "IFCMATERIALLIST":
    case "IFCMATERIALCONSTITUENTSET": {
      // IFC sets contain members, never other sets. Avoid expanding malformed nested sets.
      if (inSet) return { name: null, multiple: true };
      const members = refs(m.args[m.type === "IFCMATERIALLAYERSET" || m.type === "IFCMATERIALLIST" ? 0 : 2]);
      if (m.type === "IFCMATERIALPROFILESET" && members.length > 1) return { name: null, multiple: true };
      const first = materialDescription(file, members[0] ?? -1, depth + 1, true);
      for (const member of members.slice(1)) {
        const next = materialDescription(file, member, depth + 1, true);
        if (!first.name || !next.name || next.multiple || !sameMaterialName(first.name, next.name)) return { name: first.name, multiple: true };
      }
      return first;
    }
    default:
      return unknown;
  }
}
