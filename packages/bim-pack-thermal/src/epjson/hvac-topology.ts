// SPDX-License-Identifier: Apache-2.0

import {
  asElementId,
  elementsOfKind,
  evaluatePerformanceCurve,
  orderedPartSections,
  organizationOf,
  paramValue,
  partNode,
  performanceCurveIssues,
  pointInPolygon,
  runNeighbours,
  spaceOutlines,
  zoneSpaceIds,
  type ElementId,
  type ModelState,
  type OperatingSchedule,
  type PartInstance,
  type PartSection,
  type PartSectionCurveRef,
  type PartTypeDefinition,
  type PartTypeElement,
  type PerformanceCurve,
  type ServiceLink,
  type Space,
  type Zone,
} from "@permitzip/bim-kernel";
import { canonicalizeEpJson } from "./canonicalize";
import {
  compileOperatingScheduleToEpJson,
  compilePerformanceCurveToEpJson,
  mergeEpJsonFragments,
} from "./curves-and-schedules";

/**
 * Real EnergyPlus 26.1.0 `AirLoopHVAC`, `PlantLoop` (CHW, HW, CW, storage/buffer
 * tank), and `ZoneHVAC` (`FourPipeFanCoil`, `PackagedTerminalHeatPump`,
 * `IdealLoadsAirSystem` fallback) topology compiler plus equipment cut-sheet
 * performance-curve verification.
 *
 * Pure TypeScript, zero Node-only imports. Drives EnergyPlus equipment, coils,
 * fans, heat recovery, chillers, boilers, cooling towers, pumps, curves, and
 * operating schedules directly from live model routing networks, composable
 * `PartTypeDefinition.sections` + `sectionLinks`, logical mechanical
 * `ServiceLink`s, and `organizationOf(model)` performance libraries.
 */

export interface HvacTopologyZoneInput {
  readonly spaceId: ElementId;
  readonly zoneName: string;
  readonly floorAreaM2?: number;
  readonly dsoaName?: string;
  readonly coolingSetpointC?: number;
  readonly heatingSetpointC?: number;
}

export interface HvacTopologyOptions {
  /** `"auto"` (default) compiles real HVAC loops when equipment serves zones and falls back to IdealLoads for unserved zones. */
  readonly mode?: "auto" | "detailed" | "ideal_loads";
  /** Optional fallback curve library consulted after `organizationOf(model)` and inline part curves. */
  readonly curveLibrary?: ReadonlyMap<string, PerformanceCurve> | Readonly<Record<string, PerformanceCurve>>;
  /** Optional fallback schedule library consulted after `organizationOf(model)`. */
  readonly scheduleLibrary?: ReadonlyMap<string, OperatingSchedule> | Readonly<Record<string, OperatingSchedule>>;
  /** Default AHU cooling supply-air temperature, °C (default `12.8`). */
  readonly defaultSupplyAirTempC?: number;
  /** Default DOAS neutral/dehumidified supply-air temperature, °C (default `18.3`). */
  readonly defaultDoasSupplyAirTempC?: number;
  /** Default chilled-water supply setpoint, °C (default `6.7`). */
  readonly defaultChwSupplyTempC?: number;
  /** Default heating hot-water supply setpoint, °C (default `82.0`). */
  readonly defaultHwSupplyTempC?: number;
  /** Default condenser-water supply setpoint, °C (default `29.4`). */
  readonly defaultCwSupplyTempC?: number;
  /** Emit `ZoneHVAC:IdealLoadsAirSystem` + warning for zones with no modeled HVAC equipment (default `true`). */
  readonly includeIdealLoadsFallback?: boolean;
}

/** What the surrounding compile covers. `levelId`: one level only, so a unit on another level that serves none of its zones is out of scope, not unmapped. */
export interface HvacTopologyScope {
  readonly levelId?: ElementId;
}

export type AirLoopKind = "ahu" | "rtu" | "doas" | "vav_ahu";
export type PlantLoopKind = "chw" | "hw" | "cw";
export type ZoneHvacKind =
  | "air_terminal_vav_reheat"
  | "air_terminal_single_duct_uncontrolled"
  | "four_pipe_fan_coil"
  | "packaged_terminal_heat_pump"
  | "ideal_loads";

export interface HvacTopologyAirLoopSummary {
  readonly name: string;
  readonly equipmentId: ElementId;
  readonly equipmentMark: string;
  readonly kind: AirLoopKind;
  readonly servedZoneNames: readonly string[];
  readonly cascadeFromAirLoop?: string;
  readonly coolingCoilType?: "Coil:Cooling:Water" | "Coil:Cooling:DX:TwoSpeed";
  readonly heatingCoilType?: "Coil:Heating:Water" | "Coil:Heating:Electric" | "Coil:Heating:Fuel";
  readonly fanType: "Fan:VariableVolume" | "Fan:ConstantVolume";
  readonly hasEnergyRecovery: boolean;
  readonly chwPlantLoopName?: string;
  readonly hwPlantLoopName?: string;
  readonly scheduleName: string;
  readonly curveNames: readonly string[];
}

export interface HvacTopologyPlantLoopSummary {
  readonly name: string;
  readonly loopKind: PlantLoopKind;
  readonly supplyEquipmentIds: readonly ElementId[];
  readonly primaryEquipmentType: "Chiller:Electric:EIR" | "Boiler:HotWater" | "CoolingTower:SingleSpeed";
  readonly pumpName: string;
  readonly hasStorageTank: boolean;
  readonly storageTankName?: string;
  readonly demandBranches: readonly string[];
  readonly synthesized: boolean;
}

export interface HvacTopologyZoneSummary {
  readonly zoneName: string;
  readonly spaceId: ElementId;
  readonly equipmentKind: ZoneHvacKind;
  readonly airLoopName?: string;
  readonly doasAirLoopName?: string;
  readonly equipmentId?: ElementId;
  readonly equipmentMark?: string;
}

/** How a unit's zones were found: what it serves (links, `Zone.servedBy`, ducted terminals), the room it sits in, or the only air handler serving every zone. */
export type HvacEquipmentMappedBy = "served" | "location" | "only_air_handler";

/** One air handler or zone unit and the thermal zones it was compiled into. */
export interface HvacTopologyEquipmentSummary {
  readonly equipmentId: ElementId;
  readonly equipmentMark: string;
  readonly kind: "ahu" | "rtu" | "doas" | "fcu" | "pthp";
  /** Zones it conditions in the document. Empty: it is not in the simulation, and `unmapped` says why. */
  readonly zoneNames: readonly string[];
  readonly mappedBy?: HvacEquipmentMappedBy;
  readonly unmapped?: string;
}

export interface HvacTopologySummary {
  readonly mode: "detailed" | "hybrid" | "ideal_loads";
  readonly airLoops: readonly HvacTopologyAirLoopSummary[];
  readonly plantLoops: readonly HvacTopologyPlantLoopSummary[];
  readonly zoneEquipments: readonly HvacTopologyZoneSummary[];
  /** Every air handler and zone unit the compiler recognised, with its zones; a unit it could not map is listed with the reason, never left out. */
  readonly equipment: readonly HvacTopologyEquipmentSummary[];
  readonly idealLoadsFallbackZones: readonly string[];
  readonly compiledScheduleNames: readonly string[];
  readonly compiledCurveNames: readonly string[];
  readonly simulationControlOverrides: {
    readonly do_zone_sizing_calculation: "Yes";
    readonly do_system_sizing_calculation: "Yes" | "No";
    readonly do_plant_sizing_calculation: "Yes" | "No";
  };
}

export interface HvacTopologyCompileResult {
  readonly objects: Record<string, Record<string, Record<string, unknown>>>;
  readonly summary: HvacTopologySummary;
  readonly warnings: readonly string[];
  /** Element ids read while compiling HVAC topology (parts, part types, links, zones, runs, org curves/schedules). */
  readonly watchedElementIds: readonly ElementId[];
}

// ---------------------------------------------------------------- helpers

function byLex(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function roundN(v: number, digits = 4): number {
  const f = 10 ** digits;
  const r = Math.round(v * f) / f;
  return Object.is(r, -0) ? 0 : r;
}

function sanitizeEpName(raw: string, fallback = "HVAC"): string {
  const cleaned = raw
    .replace(/[^A-Za-z0-9_.: -]+/g, "_")
    .replace(/\s+/g, "_")
    .replace(/^_+|_+$/g, "");
  return cleaned.length > 0 ? cleaned.slice(0, 88) : fallback;
}

function makeUnique(preferred: string, used: Set<string>): string {
  const base = sanitizeEpName(preferred);
  if (!used.has(base)) {
    used.add(base);
    return base;
  }
  for (let i = 2; i < 10_000; i += 1) {
    const cand = `${base}_${i}`;
    if (!used.has(cand)) {
      used.add(cand);
      return cand;
    }
  }
  const fb = `${base}_${used.size}`;
  used.add(fb);
  return fb;
}

function readNum(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function lookupRecord<T>(
  source: ReadonlyMap<string, T> | Readonly<Record<string, T>> | undefined,
  key: string,
): T | undefined {
  if (!source) return undefined;
  if (source instanceof Map) return source.get(key);
  return (source as Readonly<Record<string, T>>)[key];
}

function putObj(
  objects: Record<string, Record<string, Record<string, unknown>>>,
  epClass: string,
  name: string,
  body: Record<string, unknown>,
): void {
  const bucket = (objects[epClass] ??= {});
  bucket[name] = body;
}

function mergeFragmentInto(
  objects: Record<string, Record<string, Record<string, unknown>>>,
  fragment: Readonly<Record<string, unknown>>,
): void {
  for (const [epClass, map] of Object.entries(fragment)) {
    if (!map || typeof map !== "object" || Array.isArray(map)) continue;
    const target = (objects[epClass] ??= {});
    for (const [objName, objBody] of Object.entries(map as Record<string, unknown>)) {
      if (objBody && typeof objBody === "object" && !Array.isArray(objBody)) {
        target[objName] = objBody as Record<string, unknown>;
      }
    }
  }
}

// ---------------------------------------------------------------- default curves

const DEFAULT_CHILLER_CAPFT: PerformanceCurve = {
  kind: "biquadratic",
  independentVars: ["chw_leaving_c", "cw_entering_c"],
  independentUnits: ["degC", "degC"],
  dependentVar: "cap_ratio",
  coefficients: [0.257896, 0.0389016, -0.00021708, 0.0468684, -0.00094284, -0.00034344],
  minX: 5.0,
  maxX: 10.0,
  minY: 24.0,
  maxY: 35.0,
  minOut: 0.4,
  maxOut: 1.5,
};

const DEFAULT_CHILLER_EIRFT: PerformanceCurve = {
  kind: "biquadratic",
  independentVars: ["chw_leaving_c", "cw_entering_c"],
  independentUnits: ["degC", "degC"],
  dependentVar: "eir_ratio",
  coefficients: [0.933884, -0.058212, 0.00450036, 0.00243, 0.000486, -0.001215],
  minX: 5.0,
  maxX: 10.0,
  minY: 24.0,
  maxY: 35.0,
  minOut: 0.3,
  maxOut: 1.8,
};

const DEFAULT_CHILLER_EIRFPLR: PerformanceCurve = {
  kind: "quadratic",
  independentVar: "plr",
  dependentVar: "eir_plr_ratio",
  coefficients: [0.222903, 0.313387, 0.46371],
  minX: 0.1,
  maxX: 1.0,
  minY: 0.1,
  maxY: 1.2,
};

const DEFAULT_DX_CAPFT: PerformanceCurve = {
  kind: "biquadratic",
  independentVars: ["entering_wb_c", "outdoor_db_c"],
  independentUnits: ["degC", "degC"],
  dependentVar: "cap_ratio",
  coefficients: [0.942587793, 0.009543347, 0.00068377, -0.011042676, 0.000005249, -0.00000972],
  minX: 12.78,
  maxX: 23.89,
  minY: 18.0,
  maxY: 46.11,
  minOut: 0.5,
  maxOut: 1.5,
};

const DEFAULT_DX_EIRFT: PerformanceCurve = {
  kind: "biquadratic",
  independentVars: ["entering_wb_c", "outdoor_db_c"],
  independentUnits: ["degC", "degC"],
  dependentVar: "eir_ratio",
  coefficients: [0.342414409, 0.034885008, -0.0006237, 0.004977216, 0.000437951, -0.000728028],
  minX: 12.78,
  maxX: 23.89,
  minY: 18.0,
  maxY: 46.11,
  minOut: 0.4,
  maxOut: 1.8,
};

const DEFAULT_DX_CAPFF: PerformanceCurve = {
  kind: "quadratic",
  independentVar: "flow_fraction",
  dependentVar: "cap_ff",
  coefficients: [0.8, 0.2, 0.0],
  minX: 0.5,
  maxX: 1.5,
};

const DEFAULT_DX_EIRFF: PerformanceCurve = {
  kind: "quadratic",
  independentVar: "flow_fraction",
  dependentVar: "eir_ff",
  coefficients: [1.1552, -0.1808, 0.0256],
  minX: 0.5,
  maxX: 1.5,
};

const DEFAULT_DX_PLFFPLR: PerformanceCurve = {
  kind: "quadratic",
  independentVar: "plr",
  dependentVar: "plf",
  coefficients: [0.85, 0.15, 0.0],
  minX: 0.0,
  maxX: 1.0,
};

const DEFAULT_HP_HEAT_CAPFT: PerformanceCurve = {
  kind: "cubic",
  independentVar: "outdoor_db_c",
  independentUnit: "degC",
  dependentVar: "cap_ratio",
  coefficients: [0.758746, 0.027626, 0.000148716, 0.0000034992],
  minX: -20.0,
  maxX: 20.0,
  minY: 0.2,
  maxY: 1.5,
};

const DEFAULT_HP_HEAT_EIRFT: PerformanceCurve = {
  kind: "cubic",
  independentVar: "outdoor_db_c",
  independentUnit: "degC",
  dependentVar: "eir_ratio",
  coefficients: [1.19248, -0.0300438, 0.00103745, -0.000023328],
  minX: -20.0,
  maxX: 20.0,
  minY: 0.4,
  maxY: 2.5,
};

const DEFAULT_BOILER_EFF: PerformanceCurve = {
  kind: "quadratic",
  independentVar: "plr",
  dependentVar: "eff_ratio",
  coefficients: [0.97, 0.0633, -0.0333],
  minX: 0.0,
  maxX: 1.0,
  minY: 0.5,
  maxY: 1.1,
};

// ---------------------------------------------------------------- equipment classification

type ClassifiedEquipKind =
  | "doas"
  | "ahu"
  | "rtu"
  | "vav_box"
  | "fcu"
  | "pthp"
  | "air_terminal"
  | "chiller"
  | "boiler"
  | "cooling_tower"
  | "buffer_tank"
  | "pump"
  | "other";

interface ResolvedPart {
  readonly part: PartInstance;
  readonly typeEl: PartTypeElement;
  readonly def: PartTypeDefinition;
  readonly sections: readonly PartSection[];
  readonly kind: ClassifiedEquipKind;
  readonly textKey: string;
}

function partTextSignature(part: PartInstance, def: PartTypeDefinition): string {
  const sectionRoles = (def.sections ?? []).map((s) => `${s.role} ${s.name}`).join(" ");
  return `${def.familyName} ${def.typeName} ${def.typeMark ?? ""} ${part.mark} ${sectionRoles}`.toLowerCase();
}

const NON_HVAC_CATEGORIES: ReadonlySet<string> = new Set([
  "plumbing_fixture",
  "plumbing_fixtures",
  "plumbing_equipment",
  "electrical_equipment",
  "electrical_device",
  "lighting_fixture",
  "fire_protection",
  "fire_alarm",
]);

const DOMESTIC_OR_NON_HVAC_SYSTEMS: ReadonlySet<string> = new Set([
  "domestic_hot_water",
  "domestic_cold_water",
  "domestic_hot_water_recirc",
  "sanitary",
  "vent",
  "storm",
  "grease_waste",
  "indirect_waste",
  "gas",
  "natural_gas",
  "propane",
  "fuel_gas",
]);

const PACKAGED_TERMINAL = /\bptac\b|\bvpak\b|\bvtac\b|\bvertical[ _-]?packaged\b|\bpackaged[ _-]?vertical\b|\bpackaged[ _-]?terminal\b/;

function classifyEquipmentPart(part: PartInstance, def: PartTypeDefinition): ClassifiedEquipKind {
  // Category/trade guard before regex matching so plumbing/domestic/electrical parts are never hijacked.
  const cat = String(def.category ?? "").toLowerCase();
  if (
    NON_HVAC_CATEGORIES.has(cat) ||
    cat.startsWith("plumbing") ||
    cat.startsWith("electrical") ||
    cat.startsWith("lighting")
  ) {
    return "other";
  }

  const nonElectricalSysKinds = def.connectors
    .filter((c) => c.domain !== "electrical" && String(c.systemKind ?? "").trim() !== "")
    .map((c) => String(c.systemKind ?? "").toLowerCase());
  if (
    nonElectricalSysKinds.length > 0 &&
    nonElectricalSysKinds.some((k) => DOMESTIC_OR_NON_HVAC_SYSTEMS.has(k)) &&
    nonElectricalSysKinds.every((k) => DOMESTIC_OR_NON_HVAC_SYSTEMS.has(k) || k === "condensate")
  ) {
    return "other";
  }

  const sig = partTextSignature(part, def);
  const roles = new Set((def.sections ?? []).map((s) => s.role.toLowerCase()));
  const sysKinds = new Set(def.connectors.map((c) => String(c.systemKind ?? "").toLowerCase()));
  const hasAirSideSupply =
    sysKinds.has("supply_air") ||
    def.connectors.some((c) => c.domain === "duct" && String(c.systemKind ?? "").toLowerCase() === "supply_air");

  if (/\bchiller\b/.test(sig) || roles.has("chiller") || (roles.has("evaporator") && !hasAirSideSupply)) {
    return "chiller";
  }
  if (/\bboiler\b/.test(sig) || roles.has("boiler")) {
    return "boiler";
  }
  if (/\bcooling[ _-]?tower\b|\bfluid[ _-]?cooler\b|\bcondenser[ _-]?tower\b/.test(sig) || roles.has("cooling_tower")) {
    return "cooling_tower";
  }
  if (
    /\bbuffer[ _-]?tank\b|\bstorage[ _-]?tank\b|\bthermal[ _-]?storage\b|\bchilled[ _-]?water[ _-]?tank\b/.test(sig) ||
    roles.has("buffer_tank") ||
    roles.has("storage_tank") ||
    roles.has("thermal_storage")
  ) {
    return "buffer_tank";
  }
  if (
    (/\bpump\b/.test(sig) || roles.has("pump")) &&
    !/\bheat[ _-]?pump\b|\bpthp\b|\bptac\b/.test(sig) &&
    !roles.has("cooling_coil") &&
    !roles.has("heating_coil") &&
    !roles.has("supply_fan")
  ) {
    return "pump";
  }
  if (/\bdoas\b|\bdedicated[ _-]?outdoor\b|\berv\b|\bhrv\b|\bmakeup[ _-]?air\b|\bmau\b/.test(sig)) {
    return "doas";
  }
  // "Packaged terminal unit" is more specific than "terminal unit".
  if (PACKAGED_TERMINAL.test(sig)) return "pthp";
  if (/\bvav\b|\bvariable[ _-]?air[ _-]?volume\b|\bterminal[ _-]?unit\b/.test(sig) && !/\bahu\b|\brtu\b/.test(sig)) {
    return "vav_box";
  }
  if (/\bfcu\b|\bfan[ _-]?coil\b|\bfour[ _-]?pipe\b/.test(sig)) {
    return "fcu";
  }
  if (/\bpthp\b|\bheat[ _-]?pump\b|\bmini[ _-]?split\b|\bvrf[ _-]?indoor\b/.test(sig)) {
    return "pthp";
  }
  if (/\brtu\b|\brooftop\b/.test(sig)) {
    return "rtu";
  }
  if (
    /\bahu\b|\bair[ _-]?handl|\bair[ _-]?unit\b/.test(sig) ||
    roles.has("supply_fan") ||
    roles.has("cooling_coil") ||
    roles.has("dx_cooling_coil")
  ) {
    return "ahu";
  }
  if (def.category === "air_terminal") {
    return "air_terminal";
  }
  if (
    def.category === "mechanical_equipment" &&
    (sysKinds.has("supply_air") || sysKinds.has("outside_air"))
  ) {
    return "ahu";
  }
  return "other";
}

function readPartOrSectionNum(
  rp: ResolvedPart,
  paramNames: readonly string[],
  sectionRoleMatch?: RegExp,
): number | undefined {
  for (const name of paramNames) {
    const direct = readNum(rp.part.values[name]);
    if (direct !== undefined) return direct;
    const resolved = readNum(paramValue(rp.def, rp.part.values, name));
    if (resolved !== undefined) return resolved;
  }
  for (const sec of rp.sections) {
    if (sectionRoleMatch && !sectionRoleMatch.test(`${sec.role} ${sec.name}`.toLowerCase())) continue;
    for (const name of paramNames) {
      const v = readNum(sec.params?.[name]);
      if (v !== undefined) return v;
    }
  }
  return undefined;
}

function findSectionByRole(sections: readonly PartSection[], pattern: RegExp): PartSection | undefined {
  return sections.find((s) => pattern.test(`${s.role} ${s.name}`.toLowerCase()));
}

function hasAnyConnectorSystem(def: PartTypeDefinition, pattern: RegExp): boolean {
  return def.connectors.some((c) => pattern.test(String(c.systemKind ?? "").toLowerCase()) || pattern.test(c.id.toLowerCase()));
}

// ---------------------------------------------------------------- curve & schedule resolution

interface LibraryResolverContext {
  readonly model: ModelState;
  readonly org: ReturnType<typeof organizationOf>;
  readonly options: HvacTopologyOptions;
  readonly objects: Record<string, Record<string, Record<string, unknown>>>;
  readonly warnings: string[];
  readonly compiledCurves: Map<string, { readonly name: string; readonly type: string }>;
  readonly compiledSchedules: Map<string, string>;
  readonly usedNames: Set<string>;
  readonly watchedIds: Set<string>;
}

function resolveScheduleFromModel(
  ctx: LibraryResolverContext,
  scheduleKey: string | undefined,
  fallbackName = "AlwaysOn",
): string {
  if (!scheduleKey) return fallbackName;
  const cached = ctx.compiledSchedules.get(scheduleKey);
  if (cached) return cached;

  const embeddedRec = ctx.org.operatingScheduleByKey.get(scheduleKey);
  if (embeddedRec && !embeddedRec.builtIn && ctx.model.elements[embeddedRec.id]) {
    ctx.watchedIds.add(embeddedRec.id);
  }
  const embedded = embeddedRec?.entry.schedule;
  const fromOpt = lookupRecord(ctx.options.scheduleLibrary, scheduleKey);
  const sched = embedded ?? fromOpt;

  if (!sched) {
    ctx.warnings.push(`OperatingSchedule "${scheduleKey}" was not found in model organization or scheduleLibrary; falling back to "${fallbackName}".`);
    return fallbackName;
  }

  const compiled = compileOperatingScheduleToEpJson(sched);
  mergeFragmentInto(ctx.objects, compiled.epJson as unknown as Readonly<Record<string, unknown>>);
  for (const w of compiled.warnings) {
    ctx.warnings.push(`Schedule ${compiled.scheduleName}: ${w}`);
  }
  ctx.compiledSchedules.set(scheduleKey, compiled.scheduleName);
  return compiled.scheduleName;
}

function lookupCurveByKey(ctx: LibraryResolverContext, key: string): PerformanceCurve | undefined {
  const embeddedRec = ctx.org.performanceCurveByKey.get(key);
  if (embeddedRec) {
    if (!embeddedRec.builtIn && ctx.model.elements[embeddedRec.id]) {
      ctx.watchedIds.add(embeddedRec.id);
    }
    return embeddedRec.entry.curve;
  }
  return lookupRecord(ctx.options.curveLibrary, key);
}

/**
 * Resolves a performance curve following strict precedence:
 * 1. Part-type-scoped `organizationOf(model).performanceCurveByKey` override (`${typeId}:${candKey}`)
 * 2. Part/section inline `PerformanceCurve` (or explicit string key resolved against model/options library)
 * 3. Built-in ASHRAE/EnergyPlus default curve
 */
function resolveAndCompileCurve(
  ctx: LibraryResolverContext,
  preferredName: string,
  candidateKeys: readonly string[],
  rp: ResolvedPart | undefined,
  section: PartSection | undefined,
  defaultCurve: PerformanceCurve,
): string {
  let chosen: PerformanceCurve | undefined;
  let cacheKey: string | undefined;

  // 1. Check part-type-scoped overrides and explicit section/part curve refs
  const sources: Array<Readonly<Record<string, PartSectionCurveRef>> | undefined> = [
    section?.curves,
    rp?.def.curves,
  ];

  for (const candKey of candidateKeys) {
    if (rp) {
      const partScopedKey = `${rp.part.typeId}:${candKey}`;
      const partScopedRec = ctx.org.performanceCurveByKey.get(partScopedKey);
      if (partScopedRec) {
        if (!partScopedRec.builtIn && ctx.model.elements[partScopedRec.id]) {
          ctx.watchedIds.add(partScopedRec.id);
        }
        chosen = partScopedRec.entry.curve;
        cacheKey = `org:${partScopedKey}`;
        break;
      }
    }

    for (const src of sources) {
      if (!src) continue;
      const ref = src[candKey];
      if (!ref) continue;
      if (typeof ref === "string") {
        const resolved = lookupCurveByKey(ctx, ref);
        if (resolved) {
          chosen = resolved;
          cacheKey = `lib:${ref}`;
          break;
        }
        ctx.warnings.push(`PerformanceCurve key "${ref}" (for ${preferredName}) not found in model organization or curveLibrary; using default curve.`);
      } else {
        chosen = ref;
        cacheKey = `inline:${preferredName}:${candKey}`;
        break;
      }
    }
    if (chosen) break;
  }

  if (!chosen) {
    chosen = defaultCurve;
    cacheKey = `default:${preferredName}`;
  }

  const existing = ctx.compiledCurves.get(cacheKey!);
  if (existing) return existing.name;

  const epName = makeUnique(preferredName, ctx.usedNames);
  const compiled = compilePerformanceCurveToEpJson(epName, chosen);
  mergeFragmentInto(ctx.objects, compiled.epJson as Readonly<Record<string, unknown>>);
  for (const w of compiled.warnings) {
    ctx.warnings.push(`Curve ${compiled.objectName}: ${w}`);
  }
  ctx.compiledCurves.set(cacheKey!, { name: compiled.objectName, type: compiled.objectType });
  return compiled.objectName;
}

// ---------------------------------------------------------------- topology discovery

function walkConnectedParts(
  model: ModelState,
  startPart: PartInstance,
  connectorFilter?: (systemKind: string, connId: string) => boolean,
  watchedIds?: Set<string>,
): Set<ElementId> {
  const def = model.elements[startPart.typeId];
  if (!def || def.kind !== "part_type") return new Set();

  const visited = new Set<string>();
  const queue: string[] = [];
  const foundParts = new Set<ElementId>();

  for (const c of def.definition.connectors) {
    const sysKind = String(c.systemKind ?? "").toLowerCase();
    if (connectorFilter && !connectorFilter(sysKind, c.id.toLowerCase())) continue;
    const node = partNode(startPart.id, c.id);
    visited.add(node);
    queue.push(node);
  }

  for (let head = 0; head < queue.length; head += 1) {
    const cur = queue[head]!;
    for (const next of runNeighbours(model.elements, cur)) {
      if (visited.has(next)) continue;
      visited.add(next);
      const hash = next.indexOf("#");
      if (hash >= 0) {
        const pid = next.slice(0, hash) as ElementId;
        const el = model.elements[pid];
        if (pid !== startPart.id && el?.kind === "part") {
          foundParts.add(pid);
          if (watchedIds) {
            watchedIds.add(pid);
            watchedIds.add(el.typeId);
          }
        }
      } else if (watchedIds) {
        const el = model.elements[next];
        if (el?.kind === "run_segment" || el?.kind === "run_fitting") {
          watchedIds.add(el.id);
        }
      }
      queue.push(next);
    }
  }

  return foundParts;
}

function findSpaceContainingPart(
  model: ModelState,
  part: PartInstance,
  spaces: readonly Space[],
  spaceOutlinesBySpaceId: ReadonlyMap<ElementId, ReturnType<typeof spaceOutlines>>,
): ElementId | undefined {
  // Explicit space_id parameter wins
  const explicitSpace = part.values["space_id"] ?? part.values["thermal.space_id"] ?? part.values["mechanical.space_id"];
  if (typeof explicitSpace === "string" && model.elements[explicitSpace]?.kind === "space") {
    return explicitSpace as ElementId;
  }

  for (const sp of spaces) {
    if (sp.levelId && part.levelId && sp.levelId !== part.levelId) continue;
    const outlines = spaceOutlinesBySpaceId.get(sp.id) ?? [];
    for (const poly of outlines) {
      if (poly.length >= 3 && pointInPolygon(part.position, poly)) {
        return sp.id;
      }
    }
  }
  return undefined;
}

// ---------------------------------------------------------------- main compiler

function normalizeZoneInputs(
  zones: readonly HvacTopologyZoneInput[] | ReadonlyMap<ElementId, string>,
): readonly HvacTopologyZoneInput[] {
  if (!Array.isArray(zones)) {
    return [...(zones as ReadonlyMap<ElementId, string>).entries()]
      .map(([spaceId, zoneName]) => ({ spaceId, zoneName }))
      .sort((a, b) => byLex(a.zoneName, b.zoneName));
  }
  return [...zones].sort((a, b) => byLex(a.zoneName, b.zoneName));
}

interface PlantBuilderState {
  readonly loopKind: PlantLoopKind;
  readonly name: string;
  readonly pumpName: string;
  readonly primaryEquipType: "Chiller:Electric:EIR" | "Boiler:HotWater" | "CoolingTower:SingleSpeed";
  readonly supplyEquipIds: ElementId[];
  readonly supplyBranchNames: string[];
  readonly demandBranchNames: string[];
  readonly storageTankName?: string;
  readonly synthesized: boolean;
}

/**
 * Compiles live model HVAC equipment, composable part sections, routing runs,
 * logical mechanical `ServiceLink`s, and model-embedded schedules/curves into
 * EnergyPlus 26.1.0 `AirLoopHVAC`, `PlantLoop`, and `ZoneHVAC` epJSON objects.
 */
export function compileHvacTopologyToEpJson(
  model: ModelState,
  zonesInput: readonly HvacTopologyZoneInput[] | ReadonlyMap<ElementId, string>,
  options: HvacTopologyOptions = {},
  scope: HvacTopologyScope = {},
): HvacTopologyCompileResult {
  const zones = normalizeZoneInputs(zonesInput);
  const warnings: string[] = [];
  const objects: Record<string, Record<string, Record<string, unknown>>> = {};
  const usedNames = new Set<string>();
  const compiledCurves = new Map<string, { readonly name: string; readonly type: string }>();
  const compiledSchedules = new Map<string, string>();

  const org = organizationOf(model);
  const watchedIds = new Set<string>();

  const ctx: LibraryResolverContext = {
    model,
    org,
    options,
    objects,
    warnings,
    compiledCurves,
    compiledSchedules,
    usedNames,
    watchedIds,
  };

  const zoneBySpaceId = new Map<ElementId, HvacTopologyZoneInput>();
  for (const z of zones) zoneBySpaceId.set(z.spaceId, z);

  // Ideal-loads-only fast path
  if (options.mode === "ideal_loads") {
    const zoneEquipments: HvacTopologyZoneSummary[] = [];
    const fallbackZones: string[] = [];
    for (const z of zones) {
      emitIdealLoadsForZone(objects, z);
      fallbackZones.push(z.zoneName);
      zoneEquipments.push({
        zoneName: z.zoneName,
        spaceId: z.spaceId,
        equipmentKind: "ideal_loads",
      });
    }
    return {
      objects: canonicalizeEpJson(objects),
      summary: {
        mode: "ideal_loads",
        airLoops: [],
        plantLoops: [],
        zoneEquipments,
        equipment: [],
        idealLoadsFallbackZones: fallbackZones,
        compiledScheduleNames: [],
        compiledCurveNames: [],
        simulationControlOverrides: {
          do_zone_sizing_calculation: "Yes",
          do_system_sizing_calculation: "No",
          do_plant_sizing_calculation: "No",
        },
      },
      warnings,
      watchedElementIds: [],
    };
  }

  // 1. Inventory all placed mechanical parts and mechanical ServiceLinks
  const resolvedParts = new Map<ElementId, ResolvedPart>();
  const allParts = [...elementsOfKind(model.elements, "part")].sort((a, b) => byLex(a.id, b.id));
  for (const part of allParts) {
    const typeEl = model.elements[part.typeId];
    if (!typeEl || typeEl.kind !== "part_type") continue;
    watchedIds.add(part.id);
    watchedIds.add(typeEl.id);
    const kind = classifyEquipmentPart(part, typeEl.definition);
    if (kind === "other") continue;
    resolvedParts.set(part.id, {
      part,
      typeEl,
      def: typeEl.definition,
      sections: orderedPartSections(typeEl.definition.sections),
      kind,
      textKey: partTextSignature(part, typeEl.definition),
    });
  }

  const mechLinks: ServiceLink[] = [...elementsOfKind(model.elements, "service_link")]
    .filter((l) => l.adapter === "mechanical" || (l.adapter === undefined && l.trade === "mechanical"))
    .sort((a, b) => byLex(a.id, b.id));

  const HYDRONIC_SERVICE_RE = /^(chilled_water|heating_water|condenser_water|hydronic)/i;
  const HYDRONIC_PORT_OR_DESC_RE =
    /(?:^|[_\s-])(chilled_water|heating_water|condenser_water|hydronic|chw|cws|cwr|hws|hwr|cw)(?:[_\s-]|$)/i;
  const PLANT_EQUIP_KINDS = new Set<ClassifiedEquipKind>([
    "chiller",
    "boiler",
    "cooling_tower",
    "buffer_tank",
    "pump",
  ]);
  const connectorKindOf = (elementId: ElementId, portId: string): string => {
    const rp = resolvedParts.get(elementId);
    if (!rp) return "";
    return String(rp.def.connectors.find((c) => c.id === portId)?.systemKind ?? "").toLowerCase();
  };
  const isHydronicLinkMember = (link: ServiceLink, member: ServiceLink["members"][number]): boolean => {
    const srcKind = resolvedParts.get(link.source.elementId)?.kind;
    const tgtKind = resolvedParts.get(member.elementId)?.kind;
    if ((srcKind && PLANT_EQUIP_KINDS.has(srcKind)) || (tgtKind && PLANT_EQUIP_KINDS.has(tgtKind))) {
      return true;
    }
    const rawDesign = link.design?.mechanical;
    const designService =
      rawDesign && typeof rawDesign === "object" && !Array.isArray(rawDesign) && typeof (rawDesign as Record<string, unknown>).service === "string"
        ? String((rawDesign as Record<string, unknown>).service)
        : "";
    if (designService && HYDRONIC_SERVICE_RE.test(designService)) return true;
    const srcSys = connectorKindOf(link.source.elementId, link.source.port);
    const tgtSys = connectorKindOf(member.elementId, member.connector);
    if (HYDRONIC_SERVICE_RE.test(srcSys) || HYDRONIC_SERVICE_RE.test(tgtSys)) return true;
    if (srcSys.includes("air") || tgtSys.includes("air")) return false;
    return HYDRONIC_PORT_OR_DESC_RE.test(`${link.source.port} ${member.connector} ${link.description ?? ""}`);
  };

  // Build logical mechanical adjacency: full (all mechanical links) and air/zone-only (excluding hydronic loops)
  const logicalChildren = new Map<ElementId, Set<ElementId>>();
  const logicalParents = new Map<ElementId, Set<ElementId>>();
  const airLogicalChildren = new Map<ElementId, Set<ElementId>>();
  const airLogicalParents = new Map<ElementId, Set<ElementId>>();
  for (const link of mechLinks) {
    watchedIds.add(link.id);
    const src = link.source.elementId;
    let kids = logicalChildren.get(src);
    if (!kids) {
      kids = new Set();
      logicalChildren.set(src, kids);
    }
    for (const m of link.members) {
      kids.add(m.elementId);
      let parents = logicalParents.get(m.elementId);
      if (!parents) {
        parents = new Set();
        logicalParents.set(m.elementId, parents);
      }
      parents.add(src);

      if (!isHydronicLinkMember(link, m)) {
        let airKids = airLogicalChildren.get(src);
        if (!airKids) {
          airKids = new Set();
          airLogicalChildren.set(src, airKids);
        }
        airKids.add(m.elementId);
        let airParents = airLogicalParents.get(m.elementId);
        if (!airParents) {
          airParents = new Set();
          airLogicalParents.set(m.elementId, airParents);
        }
        airParents.add(src);
      }
    }
  }

  // Group equipment by category
  const doasUnits: ResolvedPart[] = [];
  const ahuUnits: ResolvedPart[] = [];
  const vavBoxes = new Map<ElementId, ResolvedPart>();
  const fcuUnits: ResolvedPart[] = [];
  const pthpUnits: ResolvedPart[] = [];
  const chillers: ResolvedPart[] = [];
  const boilers: ResolvedPart[] = [];
  const coolingTowers: ResolvedPart[] = [];
  const bufferTanks: ResolvedPart[] = [];
  const pumps: ResolvedPart[] = [];

  for (const rp of resolvedParts.values()) {
    switch (rp.kind) {
      case "doas":
        doasUnits.push(rp);
        break;
      case "ahu":
      case "rtu":
        ahuUnits.push(rp);
        break;
      case "vav_box":
        vavBoxes.set(rp.part.id, rp);
        break;
      case "fcu":
        fcuUnits.push(rp);
        break;
      case "pthp":
        pthpUnits.push(rp);
        break;
      case "chiller":
        chillers.push(rp);
        break;
      case "boiler":
        boilers.push(rp);
        break;
      case "cooling_tower":
        coolingTowers.push(rp);
        break;
      case "buffer_tank":
        bufferTanks.push(rp);
        break;
      case "pump":
        pumps.push(rp);
        break;
      default:
        break;
    }
  }

  const allSpaces = [...elementsOfKind(model.elements, "space")];
  const spaceOutlinesBySpaceId = new Map<ElementId, ReturnType<typeof spaceOutlines>>();
  for (const sp of allSpaces) {
    spaceOutlinesBySpaceId.set(sp.id, spaceOutlines(model.elements, sp));
  }
  const zonesByPartId = new Map<ElementId, Zone[]>();
  for (const z of elementsOfKind(model.elements, "zone")) {
    watchedIds.add(z.id);
    if (!z.servedBy) continue;
    let list = zonesByPartId.get(z.servedBy);
    if (!list) {
      list = [];
      zonesByPartId.set(z.servedBy, list);
    }
    list.push(z);
  }

  // Map every part to the space/zone it sits in or serves
  const directSpaceOfPart = (rp: ResolvedPart): ElementId | undefined => {
    const served = zonesByPartId.get(rp.part.id) ?? [];
    for (const z of served) {
      for (const sid of zoneSpaceIds(z)) {
        if (zoneBySpaceId.has(sid)) return sid;
      }
    }
    if (served.length > 0) return undefined;
    const located = findSpaceContainingPart(model, rp.part, allSpaces, spaceOutlinesBySpaceId);
    if (located && zoneBySpaceId.has(located)) return located;
    return undefined;
  };

  // Keep evidence of authored service even when its targets are missing or
  // filtered out. A level export must never reassign those units by location.
  const spacesServedByEquipment = (rp: ResolvedPart): { spaces: Set<ElementId>; linked: boolean } => {
    const result = new Set<ElementId>();
    let linked = zonesByPartId.has(rp.part.id);
    // 1. Explicit Zone.servedBy
    for (const z of zonesByPartId.get(rp.part.id) ?? []) {
      for (const sid of zoneSpaceIds(z)) {
        if (zoneBySpaceId.has(sid)) result.add(sid);
      }
    }
    // 2. Logical air/zone-serving ServiceLink members (direct spaces, zones, VAV boxes, terminals, or cascaded AHUs)
    const visited = new Set<ElementId>([rp.part.id]);
    const walkLogical = (id: ElementId, depth: number): void => {
      if (depth > 4) return;
      for (const childId of airLogicalChildren.get(id) ?? []) {
        linked = true;
        if (visited.has(childId)) continue;
        visited.add(childId);
        const el = model.elements[childId];
        if (!el) continue;
        if (el.kind === "space" && zoneBySpaceId.has(el.id)) {
          result.add(el.id);
        } else if (el.kind === "zone") {
          for (const sid of zoneSpaceIds(el)) {
            if (zoneBySpaceId.has(sid)) result.add(sid);
          }
        } else if (el.kind === "part") {
          const childRp = resolvedParts.get(el.id);
          if (childRp && !PLANT_EQUIP_KINDS.has(childRp.kind)) {
            const sp = directSpaceOfPart(childRp);
            if (sp) result.add(sp);
            walkLogical(el.id, depth + 1);
          }
        }
      }
    };
    walkLogical(rp.part.id, 0);

    // 3. Duct routing network connected parts (VAV boxes & air terminals)
    const ductParts = walkConnectedParts(
      model,
      rp.part,
      (sysKind, cid) =>
        sysKind.includes("air") || cid.includes("supply") || cid.includes("sa") || cid.includes("oa") || cid.includes("duct"),
      watchedIds,
    );
    for (const pid of ductParts) {
      const childRp = resolvedParts.get(pid);
      if (!childRp) continue;
      if (childRp.kind === "air_terminal" || childRp.kind === "vav_box") {
        linked = true;
        const sp = directSpaceOfPart(childRp);
        if (sp) result.add(sp);
        visited.add(pid);
        walkLogical(pid, 1);
      }
    }
    return { spaces: result, linked };
  };

  // Detect VAV box associations per AHU/DOAS
  const vavBySpaceId = new Map<ElementId, { readonly vav: ResolvedPart; readonly parentEquipId?: ElementId }>();
  for (const vav of vavBoxes.values()) {
    const sp = directSpaceOfPart(vav);
    if (!sp) continue;
    let parentId: ElementId | undefined;
    for (const p of airLogicalParents.get(vav.part.id) ?? []) {
      const prp = resolvedParts.get(p);
      if (prp && (prp.kind === "ahu" || prp.kind === "rtu" || prp.kind === "doas")) {
        parentId = p;
        break;
      }
    }
    if (!parentId) {
      const ductPeers = walkConnectedParts(model, vav.part, (s) => s.includes("air") || s === "", watchedIds);
      for (const peerId of ductPeers) {
        const prp = resolvedParts.get(peerId);
        if (prp && (prp.kind === "ahu" || prp.kind === "rtu" || prp.kind === "doas")) {
          parentId = peerId;
          break;
        }
      }
    }
    vavBySpaceId.set(sp, { vav, ...(parentId ? { parentEquipId: parentId } : {}) });
  }

  // Detect DOAS -> AHU / VAV cascades
  const doasCascadeTarget = new Map<ElementId, ElementId>(); // targetAhuId -> sourceDoasId
  for (const doas of doasUnits) {
    for (const childId of airLogicalChildren.get(doas.part.id) ?? []) {
      const child = resolvedParts.get(childId);
      if (child && (child.kind === "ahu" || child.kind === "rtu")) {
        doasCascadeTarget.set(child.part.id, doas.part.id);
      }
    }
    const ductPeers = walkConnectedParts(model, doas.part, (s) => s.includes("air"), watchedIds);
    for (const peerId of ductPeers) {
      const peer = resolvedParts.get(peerId);
      if (peer && (peer.kind === "ahu" || peer.kind === "rtu")) {
        doasCascadeTarget.set(peer.part.id, doas.part.id);
      }
    }
  }

  // 2. Prepare PlantLoops (CHW, HW, CW) when plant equipment or water coils exist
  const chwPlantDemandBranches: Array<{
    readonly branchName: string;
    readonly equipType: string;
    readonly equipName: string;
    readonly inletNode: string;
    readonly outletNode: string;
  }> = [];
  const hwPlantDemandBranches: Array<{
    readonly branchName: string;
    readonly equipType: string;
    readonly equipName: string;
    readonly inletNode: string;
    readonly outletNode: string;
  }> = [];
  const cwPlantDemandBranches: Array<{
    readonly branchName: string;
    readonly equipType: string;
    readonly equipName: string;
    readonly inletNode: string;
    readonly outletNode: string;
  }> = [];

  const hasModeledChw = chillers.length > 0;
  const hasModeledHw = boilers.length > 0;

  const chwLoopName = "CHW_PlantLoop";
  const hwLoopName = "HW_PlantLoop";
  const cwLoopName = "CW_PlantLoop";

  const isPartLinkedTo = (part: ResolvedPart, targets: readonly ResolvedPart[], sysPattern: RegExp): boolean => {
    if (targets.length === 0) return false;
    const targetIds = new Set(targets.map((t) => t.part.id));
    for (const p of logicalParents.get(part.part.id) ?? []) {
      if (targetIds.has(p)) return true;
    }
    for (const c of logicalChildren.get(part.part.id) ?? []) {
      if (targetIds.has(c)) return true;
    }
    const pipePeers = walkConnectedParts(model, part.part, (s) => sysPattern.test(s), watchedIds);
    for (const pid of pipePeers) {
      if (targetIds.has(pid)) return true;
    }
    return false;
  };

  // Track per-zone equipment entries so multi-system (e.g. DOAS + VAV/FCU/PTHP) composes cleanly
  const zoneEquipmentRecords = new Map<
    string,
    Array<{
      readonly epObjectType: string;
      readonly epObjectName: string;
      readonly inletNode: string;
      readonly returnNode?: string;
      readonly kind: ZoneHvacKind;
      readonly airLoopName?: string;
      readonly isDoas?: boolean;
      readonly equipmentId?: ElementId;
      readonly equipmentMark?: string;
    }>
  >();
  const addZoneEquip = (
    zoneName: string,
    rec: {
      readonly epObjectType: string;
      readonly epObjectName: string;
      readonly inletNode: string;
      readonly returnNode?: string;
      readonly kind: ZoneHvacKind;
      readonly airLoopName?: string;
      readonly isDoas?: boolean;
      readonly equipmentId?: ElementId;
      readonly equipmentMark?: string;
    },
  ): void => {
    const list = zoneEquipmentRecords.get(zoneName) ?? [];
    list.push(rec);
    zoneEquipmentRecords.set(zoneName, list);
  };

  // Every air handler and zone unit, with the zones it went to, or why it went to none (never silently left out).
  const equipmentSummaries: HvacTopologyEquipmentSummary[] = [];
  const equipmentKindOf = (rp: ResolvedPart, isDoas = false): HvacTopologyEquipmentSummary["kind"] =>
    isDoas ? "doas" : rp.kind === "rtu" || rp.kind === "fcu" || rp.kind === "pthp" ? rp.kind : "ahu";
  const unitWords: Record<HvacTopologyEquipmentSummary["kind"], string> = {
    ahu: "Air handler",
    rtu: "Rooftop unit",
    doas: "Outdoor air unit",
    fcu: "Fan coil",
    pthp: "Packaged terminal unit",
  };
  // Grouped into one warning per reason after every unit is mapped, so a large model gets a few lines, not one per unit.
  const assumedByLocation: string[] = [];
  const packagedProxies: string[] = [];
  const splitZoneUnits: string[] = [];
  const unmappedByReason = new Map<string, string[]>();
  const recordMapped = (
    rp: ResolvedPart,
    kind: HvacTopologyEquipmentSummary["kind"],
    zoneNames: readonly string[],
    mappedBy: HvacEquipmentMappedBy,
  ): void => {
    equipmentSummaries.push({ equipmentId: rp.part.id, equipmentMark: rp.part.mark, kind, zoneNames: [...zoneNames].sort(byLex), mappedBy });
    const mark = rp.part.mark || rp.part.id;
    if (kind === "pthp" && PACKAGED_TERMINAL.test(partTextSignature(rp.part, rp.def))) packagedProxies.push(mark);
    if ((kind === "pthp" || kind === "fcu") && zoneNames.length > 1) splitZoneUnits.push(`${mark} (${zoneNames.length} zones)`);
    if (mappedBy === "location" && rp.def.connectors.some((c) => String(c.systemKind ?? "").toLowerCase() === "supply_air")) {
      assumedByLocation.push(`${rp.part.mark || rp.part.id} (${zoneNames.join(", ")})`);
    }
  };
  const inScope = (rp: ResolvedPart): boolean =>
    scope.levelId === undefined || rp.part.levelId === undefined || rp.part.levelId === scope.levelId;
  const NO_EXPORTED_TARGET = "its service connections or assigned zones reach no thermal zone in this export. Check missing targets and the selected level";
  const recordUnmapped = (rp: ResolvedPart, kind: HvacTopologyEquipmentSummary["kind"], reason: string): void => {
    // A one-level compile leaves units on other levels out of scope.
    if (!inScope(rp)) return;
    equipmentSummaries.push({ equipmentId: rp.part.id, equipmentMark: rp.part.mark, kind, zoneNames: [], unmapped: reason });
    const list = unmappedByReason.get(reason) ?? [];
    list.push(`${unitWords[kind].toLowerCase()} ${rp.part.mark || rp.part.id}`);
    unmappedByReason.set(reason, list);
  };
  const NOT_LINKED =
    "no service link, zone servedBy or connected diffuser reaches a thermal zone. Connect the diffusers (mechanical.connectDiffusers), link what the unit serves (mechanical.linkSystems) or set the zone's servedBy";

  // 3. Emit AirLoopHVAC systems (DOAS first, then primary AHUs/RTUs)
  const airLoopSummaries: HvacTopologyAirLoopSummary[] = [];
  const airLoopNameByPartId = new Map<ElementId, string>();
  const primaryAirLoopServedSpaces = new Set<ElementId>();

  const emitAirLoop = (rp: ResolvedPart, isDoas: boolean): void => {
    const { spaces: servedSpaceIds, linked } = spacesServedByEquipment(rp);
    let mappedBy: HvacEquipmentMappedBy = "served";
    // If DOAS cascades to an AHU and has no direct space list, inherit the cascaded AHU's spaces
    if (isDoas && servedSpaceIds.size === 0) {
      for (const [targetId, srcDoasId] of doasCascadeTarget.entries()) {
        if (srcDoasId === rp.part.id) {
          const targetRp = resolvedParts.get(targetId);
          if (targetRp) {
            for (const sid of spacesServedByEquipment(targetRp).spaces) servedSpaceIds.add(sid);
          }
        }
      }
    }
    // Single-handler fallback: if only one air handler exists in the model and no explicit links were authored, serve all zones
    if (servedSpaceIds.size === 0 && !linked && inScope(rp) && !isDoas && ahuUnits.length === 1 && fcuUnits.length === 0 && pthpUnits.length === 0) {
      mappedBy = "only_air_handler";
      for (const z of zones) servedSpaceIds.add(z.spaceId);
      warnings.push(
        `Air handler "${rp.part.mark || rp.part.id}" had no explicit Zone.servedBy, duct runs, or mechanical ServiceLink; assigned all ${zones.length} zone(s).`,
      );
    }
    const servedZones = [...servedSpaceIds]
      .map((sid) => zoneBySpaceId.get(sid))
      .filter((z): z is HvacTopologyZoneInput => z !== undefined)
      .sort((a, b) => byLex(a.zoneName, b.zoneName));
    if (servedZones.length === 0) {
      recordUnmapped(rp, equipmentKindOf(rp, isDoas), linked ? NO_EXPORTED_TARGET : NOT_LINKED);
      return;
    }

    const hasVavTerminals =
      !isDoas &&
      (servedZones.some((z) => {
        const vb = vavBySpaceId.get(z.spaceId);
        return vb !== undefined && (!vb.parentEquipId || vb.parentEquipId === rp.part.id);
      }) ||
        /\bvav\b/.test(rp.textKey) ||
        findSectionByRole(rp.sections, /vav|variable.*fan|supply_fan/)?.params?.variable_speed === true);

    const loopKind: AirLoopKind = isDoas
      ? "doas"
      : hasVavTerminals
        ? "vav_ahu"
        : rp.kind === "rtu"
          ? "rtu"
          : "ahu";

    const loopName = makeUnique(
      `${isDoas ? "DOAS" : hasVavTerminals ? "VAV_AHU" : rp.kind === "rtu" ? "RTU" : "AHU"}_${rp.part.mark || rp.part.id}`,
      usedNames,
    );
    airLoopNameByPartId.set(rp.part.id, loopName);

    const schedName = resolveScheduleFromModel(ctx, rp.def.scheduleKey, "AlwaysOn");
    const availMgrName = `${loopName}_AvailMgr`;
    const availListName = `${loopName}_AvailMgrList`;
    putObj(objects, "AvailabilityManager:Scheduled", availMgrName, {
      schedule_name: schedName,
    });
    putObj(objects, "AvailabilityManagerAssignmentList", availListName, {
      availability_managers: [
        {
          availability_manager_object_type: "AvailabilityManager:Scheduled",
          availability_manager_name: availMgrName,
        },
      ],
    });

    // Nodes along the supply branch
    const supplyInletNode = `${loopName}_SupplyInletNode`;
    const oaMixedNode = `${loopName}_MixedAirNode`;
    const oaInletNode = `${loopName}_OAInletNode`;
    const oaReliefNode = `${loopName}_ReliefAirNode`;
    const supplyOutletNode = `${loopName}_SupplyOutletNode`;
    const demandInletNode = `${loopName}_DemandInletNode`;
    const demandOutletNode = `${loopName}_DemandOutletNode`;

    const branchComponents: Array<Record<string, unknown>> = [];
    const loopCurves: string[] = [];

    // 3a. Outdoor Air System (+ optional Energy Recovery Wheel/Core)
    const ervSec = findSectionByRole(rp.sections, /heat_recovery|energy_recovery|\berv\b|\bhrv\b|enthalpy_wheel/);
    const hasEnergyRecovery = Boolean(ervSec) || (isDoas && /\berv\b|\bhrv\b|\bwheel\b/.test(rp.textKey));
    const oaEquipListName = `${loopName}_OAEquipList`;
    const oaControllerName = `${loopName}_OAController`;
    const oaSystemName = `${loopName}_OASystem`;
    const oaMixerName = `${loopName}_OAMixer`;

    const oaEquipment: Array<Record<string, unknown>> = [];
    let oaStreamToMixerNode = oaInletNode;
    let reliefFromMixerNode = oaReliefNode;

    if (hasEnergyRecovery) {
      const hxName = `${loopName}_ERV`;
      const hxSupplyOut = `${loopName}_ERV_SupplyOutNode`;
      const hxExhaustOut = `${loopName}_ERV_ExhaustOutNode`;
      const sensEff = readNum(ervSec?.params?.sensible_effectiveness) ?? 0.72;
      const latEff = readNum(ervSec?.params?.latent_effectiveness) ?? 0.65;
      const hxSchedName = resolveScheduleFromModel(ctx, ervSec?.scheduleKey ?? rp.def.scheduleKey, schedName);
      putObj(objects, "HeatExchanger:AirToAir:SensibleAndLatent", hxName, {
        availability_schedule_name: hxSchedName,
        nominal_supply_air_flow_rate: "Autosize",
        sensible_effectiveness_at_100_heating_air_flow: roundN(sensEff, 3),
        latent_effectiveness_at_100_heating_air_flow: roundN(latEff, 3),
        sensible_effectiveness_at_75_heating_air_flow: roundN(Math.min(0.95, sensEff + 0.04), 3),
        latent_effectiveness_at_75_heating_air_flow: roundN(Math.min(0.95, latEff + 0.04), 3),
        sensible_effectiveness_at_100_cooling_air_flow: roundN(sensEff, 3),
        latent_effectiveness_at_100_cooling_air_flow: roundN(latEff, 3),
        sensible_effectiveness_at_75_cooling_air_flow: roundN(Math.min(0.95, sensEff + 0.04), 3),
        latent_effectiveness_at_75_cooling_air_flow: roundN(Math.min(0.95, latEff + 0.04), 3),
        supply_air_inlet_node_name: oaInletNode,
        supply_air_outlet_node_name: hxSupplyOut,
        secondary_air_inlet_node_name: `${loopName}_OAMixerReliefNode`,
        secondary_air_outlet_node_name: hxExhaustOut,
        nominal_electric_power: readNum(ervSec?.params?.power_w) ?? 150,
        supply_air_outlet_temperature_control: "Yes",
        heat_exchanger_type: "Rotary",
        frost_control_type: "ExhaustOnly",
      });
      oaEquipment.push({
        component_object_type: "HeatExchanger:AirToAir:SensibleAndLatent",
        component_name: hxName,
      });
      oaStreamToMixerNode = hxSupplyOut;
      reliefFromMixerNode = `${loopName}_OAMixerReliefNode`;
    }

    putObj(objects, "OutdoorAir:Mixer", oaMixerName, {
      mixed_air_node_name: oaMixedNode,
      outdoor_air_stream_node_name: oaStreamToMixerNode,
      relief_air_stream_node_name: reliefFromMixerNode,
      return_air_stream_node_name: supplyInletNode,
    });
    oaEquipment.push({
      component_object_type: "OutdoorAir:Mixer",
      component_name: oaMixerName,
    });

    putObj(objects, "AirLoopHVAC:OutdoorAirSystem:EquipmentList", oaEquipListName, {
      components: oaEquipment,
    });
    putObj(objects, "Controller:OutdoorAir", oaControllerName, {
      relief_air_outlet_node_name: reliefFromMixerNode,
      return_air_node_name: supplyInletNode,
      mixed_air_node_name: oaMixedNode,
      actuator_node_name: oaInletNode,
      minimum_outdoor_air_flow_rate: "Autosize",
      maximum_outdoor_air_flow_rate: "Autosize",
      economizer_control_type: isDoas ? "NoEconomizer" : "DifferentialDryBulb",
      minimum_outdoor_air_schedule_name: schedName,
    });
    putObj(objects, "AirLoopHVAC:OutdoorAirSystem", oaSystemName, {
      controller_list_name: `${loopName}_OAControllerList`,
      outdoor_air_equipment_list_name: oaEquipListName,
    });
    putObj(objects, "AirLoopHVAC:ControllerList", `${loopName}_OAControllerList`, {
      controller_1_object_type: "Controller:OutdoorAir",
      controller_1_name: oaControllerName,
    });
    putObj(objects, "OutdoorAir:NodeList", `${loopName}_OANodeList`, {
      nodes: [{ node_or_nodelist_name: oaInletNode }],
    });

    branchComponents.push({
      component_object_type: "AirLoopHVAC:OutdoorAirSystem",
      component_name: oaSystemName,
      component_inlet_node_name: supplyInletNode,
      component_outlet_node_name: oaMixedNode,
    });

    let prevAirNode = oaMixedNode;

    // 3b. Cooling Coil (Chilled Water vs DX Two-Speed)
    const coolSec = findSectionByRole(rp.sections, /cooling_coil|dx_coil|chw_coil|evaporator/);
    const linkedChw =
      isPartLinkedTo(rp, chillers, /chilled_water|chw|hydronic/) ||
      hasAnyConnectorSystem(rp.def, /chilled_water|chw/) ||
      (coolSec !== undefined && /chw|water/.test(`${coolSec.role} ${coolSec.name}`.toLowerCase()));
    const useChwCoil = linkedChw || (hasModeledChw && rp.kind === "ahu" && !/\bdx\b|\brtu\b/.test(rp.textKey));
    let coolingCoilType: "Coil:Cooling:Water" | "Coil:Cooling:DX:TwoSpeed";
    let usedChwLoopName: string | undefined;

    const coolSchedName = resolveScheduleFromModel(ctx, coolSec?.scheduleKey ?? rp.def.scheduleKey, schedName);
    const afterCoolNode = `${loopName}_CoolCoilOutNode`;
    if (useChwCoil) {
      coolingCoilType = "Coil:Cooling:Water";
      usedChwLoopName = chwLoopName;
      const coilName = `${loopName}_CoolingCoil_CHW`;
      const waterIn = `${coilName}_WaterInNode`;
      const waterOut = `${coilName}_WaterOutNode`;
      putObj(objects, "Coil:Cooling:Water", coilName, {
        availability_schedule_name: coolSchedName,
        design_water_flow_rate: "Autosize",
        design_air_flow_rate: "Autosize",
        design_inlet_water_temperature: options.defaultChwSupplyTempC ?? 6.7,
        design_inlet_air_temperature: 26.7,
        design_outlet_air_temperature: options.defaultSupplyAirTempC ?? 12.8,
        design_inlet_air_humidity_ratio: 0.0112,
        design_outlet_air_humidity_ratio: 0.0085,
        water_inlet_node_name: waterIn,
        water_outlet_node_name: waterOut,
        air_inlet_node_name: prevAirNode,
        air_outlet_node_name: afterCoolNode,
        type_of_analysis: "SimpleAnalysis",
        heat_exchanger_configuration: "CrossFlow",
      });
      chwPlantDemandBranches.push({
        branchName: `${coilName}_CHWBranch`,
        equipType: "Coil:Cooling:Water",
        equipName: coilName,
        inletNode: waterIn,
        outletNode: waterOut,
      });
      branchComponents.push({
        component_object_type: "Coil:Cooling:Water",
        component_name: coilName,
        component_inlet_node_name: prevAirNode,
        component_outlet_node_name: afterCoolNode,
      });
    } else {
      coolingCoilType = "Coil:Cooling:DX:TwoSpeed";
      const coilName = `${loopName}_CoolingCoil_DX`;
      const cop = readPartOrSectionNum(rp, ["cooling_cop", "cop", "rated_cop"], /cool|dx/) ?? 3.4;
      const capFt = resolveAndCompileCurve(ctx, `${coilName}_CapFT`, ["cap_ft", "cooling_cap_ft", "dx_cap_ft"], rp, coolSec, DEFAULT_DX_CAPFT);
      const capFf = resolveAndCompileCurve(ctx, `${coilName}_CapFF`, ["cap_ff", "cooling_cap_ff"], rp, coolSec, DEFAULT_DX_CAPFF);
      const eirFt = resolveAndCompileCurve(ctx, `${coilName}_EIRFT`, ["eir_ft", "cooling_eir_ft", "dx_eir_ft"], rp, coolSec, DEFAULT_DX_EIRFT);
      const eirFf = resolveAndCompileCurve(ctx, `${coilName}_EIRFF`, ["eir_ff", "cooling_eir_ff"], rp, coolSec, DEFAULT_DX_EIRFF);
      const plf = resolveAndCompileCurve(ctx, `${coilName}_PLFFPLR`, ["plf_fplr", "eir_fplr", "part_load_fraction"], rp, coolSec, DEFAULT_DX_PLFFPLR);
      loopCurves.push(capFt, capFf, eirFt, eirFf, plf);

      putObj(objects, "Coil:Cooling:DX:TwoSpeed", coilName, {
        availability_schedule_name: coolSchedName,
        gross_rated_high_speed_total_cooling_capacity: "Autosize",
        gross_rated_high_speed_sensible_heat_ratio: "Autosize",
        gross_rated_high_speed_cooling_cop: roundN(cop, 3),
        rated_high_speed_air_flow_rate: "Autosize",
        air_inlet_node_name: prevAirNode,
        air_outlet_node_name: afterCoolNode,
        high_speed_total_cooling_capacity_function_of_temperature_curve_name: capFt,
        total_cooling_capacity_function_of_flow_fraction_curve_name: capFf,
        high_speed_energy_input_ratio_function_of_temperature_curve_name: eirFt,
        energy_input_ratio_function_of_flow_fraction_curve_name: eirFf,
        part_load_fraction_correlation_curve_name: plf,
        gross_rated_low_speed_total_cooling_capacity: "Autosize",
        gross_rated_low_speed_sensible_heat_ratio: "Autosize",
        gross_rated_low_speed_cooling_cop: roundN(cop * 1.08, 3),
        rated_low_speed_air_flow_rate: "Autosize",
        low_speed_total_cooling_capacity_function_of_temperature_curve_name: capFt,
        low_speed_energy_input_ratio_function_of_temperature_curve_name: eirFt,
      });
      branchComponents.push({
        component_object_type: "Coil:Cooling:DX:TwoSpeed",
        component_name: coilName,
        component_inlet_node_name: prevAirNode,
        component_outlet_node_name: afterCoolNode,
      });
    }
    prevAirNode = afterCoolNode;

    // 3c. Heating Coil (Hot Water vs Fuel vs Electric)
    const heatSec = findSectionByRole(rp.sections, /heating_coil|furnace|burner|hw_coil|electric_heat/);
    const linkedHw =
      isPartLinkedTo(rp, boilers, /heating_water|hot_water|hw|hydronic/) ||
      hasAnyConnectorSystem(rp.def, /heating_water|hot_water|hw/) ||
      (heatSec !== undefined && /hw|water|hydronic/.test(`${heatSec.role} ${heatSec.name}`.toLowerCase()));
    const useFuelHeat =
      !linkedHw &&
      (hasAnyConnectorSystem(rp.def, /gas|fuel/) ||
        (heatSec !== undefined && /fuel|gas|furnace|burner/.test(`${heatSec.role} ${heatSec.name}`.toLowerCase())) ||
        /\bgas\b|\bfurnace\b/.test(rp.textKey));
    const useHwCoil = linkedHw || (hasModeledHw && !useFuelHeat && rp.kind === "ahu");
    let heatingCoilType: "Coil:Heating:Water" | "Coil:Heating:Electric" | "Coil:Heating:Fuel";
    let usedHwLoopName: string | undefined;

    const heatSchedName = resolveScheduleFromModel(ctx, heatSec?.scheduleKey ?? rp.def.scheduleKey, schedName);
    const afterHeatNode = `${loopName}_HeatCoilOutNode`;
    if (useHwCoil) {
      heatingCoilType = "Coil:Heating:Water";
      usedHwLoopName = hwLoopName;
      const coilName = `${loopName}_HeatingCoil_HW`;
      const waterIn = `${coilName}_WaterInNode`;
      const waterOut = `${coilName}_WaterOutNode`;
      putObj(objects, "Coil:Heating:Water", coilName, {
        availability_schedule_name: heatSchedName,
        u_factor_times_area_value: "Autosize",
        maximum_water_flow_rate: "Autosize",
        water_inlet_node_name: waterIn,
        water_outlet_node_name: waterOut,
        air_inlet_node_name: prevAirNode,
        air_outlet_node_name: afterHeatNode,
        performance_input_method: "UFactorTimesAreaAndDesignWaterFlowRate",
        rated_capacity: "Autosize",
        rated_inlet_water_temperature: options.defaultHwSupplyTempC ?? 82.0,
        rated_inlet_air_temperature: 16.6,
        rated_outlet_water_temperature: (options.defaultHwSupplyTempC ?? 82.0) - 11.1,
        rated_outlet_air_temperature: 32.2,
      });
      hwPlantDemandBranches.push({
        branchName: `${coilName}_HWBranch`,
        equipType: "Coil:Heating:Water",
        equipName: coilName,
        inletNode: waterIn,
        outletNode: waterOut,
      });
      branchComponents.push({
        component_object_type: "Coil:Heating:Water",
        component_name: coilName,
        component_inlet_node_name: prevAirNode,
        component_outlet_node_name: afterHeatNode,
      });
    } else if (useFuelHeat) {
      heatingCoilType = "Coil:Heating:Fuel";
      const coilName = `${loopName}_HeatingCoil_Fuel`;
      const eff = readPartOrSectionNum(rp, ["heating_efficiency", "burner_efficiency", "afue"], /heat|furnace|burner/) ?? 0.82;
      putObj(objects, "Coil:Heating:Fuel", coilName, {
        availability_schedule_name: heatSchedName,
        fuel_type: "NaturalGas",
        burner_efficiency: roundN(Math.max(0.5, Math.min(0.99, eff)), 3),
        nominal_capacity: "Autosize",
        air_inlet_node_name: prevAirNode,
        air_outlet_node_name: afterHeatNode,
        temperature_setpoint_node_name: afterHeatNode,
      });
      branchComponents.push({
        component_object_type: "Coil:Heating:Fuel",
        component_name: coilName,
        component_inlet_node_name: prevAirNode,
        component_outlet_node_name: afterHeatNode,
      });
    } else {
      heatingCoilType = "Coil:Heating:Electric";
      const coilName = `${loopName}_HeatingCoil_Electric`;
      putObj(objects, "Coil:Heating:Electric", coilName, {
        availability_schedule_name: heatSchedName,
        efficiency: 1.0,
        nominal_capacity: "Autosize",
        air_inlet_node_name: prevAirNode,
        air_outlet_node_name: afterHeatNode,
        temperature_setpoint_node_name: afterHeatNode,
      });
      branchComponents.push({
        component_object_type: "Coil:Heating:Electric",
        component_name: coilName,
        component_inlet_node_name: prevAirNode,
        component_outlet_node_name: afterHeatNode,
      });
    }
    prevAirNode = afterHeatNode;

    // 3d. Supply Fan (VariableVolume for VAV / variable fan section, else ConstantVolume)
    const fanSec = findSectionByRole(rp.sections, /supply_fan|fan|blower/);
    const fanEff = readPartOrSectionNum(rp, ["fan_total_efficiency", "fan_efficiency"], /fan/) ?? 0.62;
    const fanDeltaP = readPartOrSectionNum(rp, ["fan_pressure_rise_pa", "static_pressure_pa"], /fan/) ?? (hasVavTerminals ? 1000 : 600);
    const fanType: "Fan:VariableVolume" | "Fan:ConstantVolume" =
      hasVavTerminals || (fanSec !== undefined && /variable|vfd|vav/.test(`${fanSec.role} ${fanSec.name}`.toLowerCase()))
        ? "Fan:VariableVolume"
        : "Fan:ConstantVolume";
    const fanSchedName = resolveScheduleFromModel(ctx, fanSec?.scheduleKey ?? rp.def.scheduleKey, schedName);
    const fanName = `${loopName}_SupplyFan`;

    if (fanType === "Fan:VariableVolume") {
      // Read fan power curve coefficients if authored as a cubic curve, else ASHRAE 90.1 VAV VFD defaults
      let coeffs: [number, number, number, number] = [0.040759894, 0.08804497, -0.07292612, 0.943739823];
      const fanCurveRef = fanSec?.curves?.power_fraction ?? fanSec?.curves?.fan_power ?? rp.def.curves?.fan_power;
      const fanCurve =
        typeof fanCurveRef === "string" ? lookupCurveByKey(ctx, fanCurveRef) : fanCurveRef;
      if (fanCurve?.kind === "cubic") {
        const [c0, c1, c2, c3] = fanCurve.coefficients;
        coeffs = [c0, c1, c2, c3];
      } else if (fanCurve?.kind === "quadratic") {
        const [c0, c1, c2] = fanCurve.coefficients;
        coeffs = [c0, c1, c2, 0];
      }
      putObj(objects, "Fan:VariableVolume", fanName, {
        availability_schedule_name: fanSchedName,
        fan_total_efficiency: roundN(fanEff, 3),
        pressure_rise: roundN(fanDeltaP, 1),
        maximum_flow_rate: "Autosize",
        fan_power_minimum_flow_rate_input_method: "Fraction",
        fan_power_minimum_flow_fraction: 0.3,
        motor_efficiency: 0.9,
        motor_in_airstream_fraction: 1.0,
        fan_power_coefficient_1: roundN(coeffs[0], 6),
        fan_power_coefficient_2: roundN(coeffs[1], 6),
        fan_power_coefficient_3: roundN(coeffs[2], 6),
        fan_power_coefficient_4: roundN(coeffs[3], 6),
        fan_power_coefficient_5: 0.0,
        air_inlet_node_name: prevAirNode,
        air_outlet_node_name: supplyOutletNode,
      });
    } else {
      putObj(objects, "Fan:ConstantVolume", fanName, {
        availability_schedule_name: fanSchedName,
        fan_total_efficiency: roundN(fanEff, 3),
        pressure_rise: roundN(fanDeltaP, 1),
        maximum_flow_rate: "Autosize",
        motor_efficiency: 0.9,
        motor_in_airstream_fraction: 1.0,
        air_inlet_node_name: prevAirNode,
        air_outlet_node_name: supplyOutletNode,
      });
    }

    branchComponents.push({
      component_object_type: fanType,
      component_name: fanName,
      component_inlet_node_name: prevAirNode,
      component_outlet_node_name: supplyOutletNode,
    });

    // 3e. Supply Branch, BranchList, SetpointManager, Sizing:System, Supply/Return Paths
    const supplyBranchName = `${loopName}_SupplyBranch`;
    const branchListName = `${loopName}_BranchList`;
    putObj(objects, "Branch", supplyBranchName, {
      components: branchComponents,
    });
    putObj(objects, "BranchList", branchListName, {
      branches: [{ branch_name: supplyBranchName }],
    });

    const satC = isDoas
      ? (options.defaultDoasSupplyAirTempC ?? 18.3)
      : (options.defaultSupplyAirTempC ?? 12.8);
    const satSchedName = `${loopName}_SAT_Schedule`;
    putObj(objects, "Schedule:Constant", satSchedName, {
      schedule_type_limits_name: "Temperature",
      hourly_value: roundN(satC, 2),
    });
    putObj(objects, "SetpointManager:Scheduled", `${loopName}_SAT_Manager`, {
      control_variable: "Temperature",
      schedule_name: satSchedName,
      setpoint_node_or_nodelist_name: supplyOutletNode,
    });

    const splitterName = `${loopName}_ZoneSplitter`;
    const mixerName = `${loopName}_ZoneMixer`;
    const splitterOutlets: Array<{ readonly outlet_node_name: string }> = [];
    const mixerInlets: Array<{ readonly inlet_node_name: string }> = [];

    for (const z of servedZones) {
      const termInNode = `${loopName}_${z.zoneName}_TermInNode`;
      const termOutNode = `${loopName}_${z.zoneName}_TermOutNode`;
      const zoneRetNode = `${loopName}_${z.zoneName}_ReturnNode`;
      splitterOutlets.push({ outlet_node_name: termInNode });
      mixerInlets.push({ inlet_node_name: zoneRetNode });

      const vavEntry = !isDoas ? vavBySpaceId.get(z.spaceId) : undefined;
      const useVavReheat = !isDoas && (vavEntry !== undefined || hasVavTerminals);
      const aduName = `${loopName}_${z.zoneName}_ADU`;

      if (useVavReheat) {
        const termName = `${loopName}_${z.zoneName}_VAVReheat`;
        const vavRp = vavEntry?.vav;
        const vavHasElectric =
          vavRp !== undefined &&
          (/electric/.test(vavRp.textKey) ||
            findSectionByRole(vavRp.sections, /electric_reheat|electric_heat/) !== undefined);
        const vavHasHw =
          vavRp !== undefined &&
          (hasAnyConnectorSystem(vavRp.def, /heating_water|hot_water|hw/) ||
            findSectionByRole(vavRp.sections, /hw_coil|hot_water|heating_water/) !== undefined);
        const useHwReheat = !vavHasElectric && (hasModeledHw || usedHwLoopName !== undefined || vavHasHw);

        let reheatCoilType: "Coil:Heating:Water" | "Coil:Heating:Electric";
        let reheatCoilName: string;
        if (useHwReheat) {
          reheatCoilType = "Coil:Heating:Water";
          reheatCoilName = `${termName}_ReheatCoil_HW`;
          const wIn = `${reheatCoilName}_WaterInNode`;
          const wOut = `${reheatCoilName}_WaterOutNode`;
          putObj(objects, "Coil:Heating:Water", reheatCoilName, {
            availability_schedule_name: schedName,
            u_factor_times_area_value: "Autosize",
            maximum_water_flow_rate: "Autosize",
            water_inlet_node_name: wIn,
            water_outlet_node_name: wOut,
            air_inlet_node_name: `${termName}_DamperOutNode`,
            air_outlet_node_name: termOutNode,
            performance_input_method: "UFactorTimesAreaAndDesignWaterFlowRate",
            rated_capacity: "Autosize",
            rated_inlet_water_temperature: options.defaultHwSupplyTempC ?? 82.0,
            rated_inlet_air_temperature: 16.6,
            rated_outlet_water_temperature: (options.defaultHwSupplyTempC ?? 82.0) - 11.1,
            rated_outlet_air_temperature: 35.0,
          });
          hwPlantDemandBranches.push({
            branchName: `${reheatCoilName}_HWBranch`,
            equipType: "Coil:Heating:Water",
            equipName: reheatCoilName,
            inletNode: wIn,
            outletNode: wOut,
          });
        } else {
          reheatCoilType = "Coil:Heating:Electric";
          reheatCoilName = `${termName}_ReheatCoil_Electric`;
          putObj(objects, "Coil:Heating:Electric", reheatCoilName, {
            availability_schedule_name: schedName,
            efficiency: 1.0,
            nominal_capacity: "Autosize",
            air_inlet_node_name: `${termName}_DamperOutNode`,
            air_outlet_node_name: termOutNode,
          });
        }

        const minFlowFrac = vavRp ? (readPartOrSectionNum(vavRp, ["min_flow_fraction", "min_cfm_fraction"]) ?? 0.3) : 0.3;
        putObj(objects, "AirTerminal:SingleDuct:VAV:Reheat", termName, {
          availability_schedule_name: schedName,
          damper_air_outlet_node_name: `${termName}_DamperOutNode`,
          air_inlet_node_name: termInNode,
          maximum_air_flow_rate: "Autosize",
          zone_minimum_air_flow_input_method: "Constant",
          constant_minimum_air_flow_fraction: roundN(minFlowFrac, 3),
          reheat_coil_object_type: reheatCoilType,
          reheat_coil_name: reheatCoilName,
          maximum_hot_water_or_steam_flow_rate: "Autosize",
          air_outlet_node_name: termOutNode,
          damper_heating_action: "Normal",
        });
        putObj(objects, "ZoneHVAC:AirDistributionUnit", aduName, {
          air_distribution_unit_outlet_node_name: termOutNode,
          air_terminal_object_type: "AirTerminal:SingleDuct:VAV:Reheat",
          air_terminal_name: termName,
        });
        addZoneEquip(z.zoneName, {
          epObjectType: "ZoneHVAC:AirDistributionUnit",
          epObjectName: aduName,
          inletNode: termOutNode,
          returnNode: zoneRetNode,
          kind: "air_terminal_vav_reheat",
          airLoopName: loopName,
          equipmentId: vavRp?.part.id ?? rp.part.id,
          equipmentMark: vavRp?.part.mark || rp.part.mark,
        });
      } else {
        const termName = `${loopName}_${z.zoneName}_DirectAir`;
        putObj(objects, "AirTerminal:SingleDuct:ConstantVolume:NoReheat", termName, {
          availability_schedule_name: schedName,
          air_inlet_node_name: termInNode,
          air_outlet_node_name: termOutNode,
          maximum_air_flow_rate: "Autosize",
        });
        putObj(objects, "ZoneHVAC:AirDistributionUnit", aduName, {
          air_distribution_unit_outlet_node_name: termOutNode,
          air_terminal_object_type: "AirTerminal:SingleDuct:ConstantVolume:NoReheat",
          air_terminal_name: termName,
        });
        addZoneEquip(z.zoneName, {
          epObjectType: "ZoneHVAC:AirDistributionUnit",
          epObjectName: aduName,
          inletNode: termOutNode,
          returnNode: zoneRetNode,
          kind: "air_terminal_single_duct_uncontrolled",
          airLoopName: loopName,
          isDoas,
          equipmentId: rp.part.id,
          equipmentMark: rp.part.mark,
        });
      }

      if (!isDoas) primaryAirLoopServedSpaces.add(z.spaceId);
    }

    putObj(objects, "AirLoopHVAC:ZoneSplitter", splitterName, {
      inlet_node_name: demandInletNode,
      nodes: splitterOutlets,
    });
    putObj(objects, "AirLoopHVAC:SupplyPath", `${loopName}_SupplyPath`, {
      supply_air_path_inlet_node_name: demandInletNode,
      components: [
        {
          component_object_type: "AirLoopHVAC:ZoneSplitter",
          component_name: splitterName,
        },
      ],
    });
    putObj(objects, "AirLoopHVAC:ZoneMixer", mixerName, {
      outlet_node_name: demandOutletNode,
      nodes: mixerInlets,
    });
    putObj(objects, "AirLoopHVAC:ReturnPath", `${loopName}_ReturnPath`, {
      return_air_path_outlet_node_name: demandOutletNode,
      components: [
        {
          component_object_type: "AirLoopHVAC:ZoneMixer",
          component_name: mixerName,
        },
      ],
    });

    putObj(objects, "AirLoopHVAC", loopName, {
      availability_manager_list_name: availListName,
      design_supply_air_flow_rate: "Autosize",
      branch_list_name: branchListName,
      supply_side_inlet_node_name: supplyInletNode,
      demand_side_outlet_node_name: demandOutletNode,
      demand_side_inlet_node_names: demandInletNode,
      supply_side_outlet_node_names: supplyOutletNode,
    });

    putObj(objects, "Sizing:System", `SizingSystem_${loopName}`, {
      airloop_name: loopName,
      type_of_load_to_size_on: isDoas ? "VentilationRequirement" : "Sensible",
      design_outdoor_air_flow_rate: "Autosize",
      central_heating_maximum_system_air_flow_ratio: hasVavTerminals ? 0.3 : 1.0,
      preheat_design_temperature: 7.0,
      preheat_design_humidity_ratio: 0.008,
      precool_design_temperature: roundN(satC, 2),
      precool_design_humidity_ratio: 0.008,
      central_cooling_design_supply_air_temperature: roundN(satC, 2),
      central_heating_design_supply_air_temperature: isDoas ? 21.1 : 35.0,
      type_of_zone_sum_to_use: "NonCoincident",
      "100_outdoor_air_in_cooling": isDoas ? "Yes" : "No",
      "100_outdoor_air_in_heating": isDoas ? "Yes" : "No",
      central_cooling_design_supply_air_humidity_ratio: 0.0085,
      central_heating_design_supply_air_humidity_ratio: 0.008,
      cooling_supply_air_flow_rate_method: "DesignDay",
      heating_supply_air_flow_rate_method: "DesignDay",
    });

    const sourceDoasId = doasCascadeTarget.get(rp.part.id);
    const cascadeFromAirLoop = sourceDoasId ? airLoopNameByPartId.get(sourceDoasId) : undefined;

    recordMapped(rp, equipmentKindOf(rp, isDoas), servedZones.map((z) => z.zoneName), mappedBy);
    airLoopSummaries.push({
      name: loopName,
      equipmentId: rp.part.id,
      equipmentMark: rp.part.mark,
      kind: loopKind,
      servedZoneNames: servedZones.map((z) => z.zoneName),
      ...(cascadeFromAirLoop ? { cascadeFromAirLoop } : {}),
      coolingCoilType,
      heatingCoilType,
      fanType,
      hasEnergyRecovery,
      ...(usedChwLoopName ? { chwPlantLoopName: usedChwLoopName } : {}),
      ...(usedHwLoopName ? { hwPlantLoopName: usedHwLoopName } : {}),
      scheduleName: schedName,
      curveNames: loopCurves,
    });
  };

  for (const doas of doasUnits) emitAirLoop(doas, true);
  for (const ahu of ahuUnits) emitAirLoop(ahu, false);

  // A zone unit goes to the zones it serves (links, Zone.servedBy, its ducted diffusers); only a unit that
  // serves none is placed in the room it sits in. Whatever is left unmapped is reported, not dropped.
  const zoneUnitTargets = (rp: ResolvedPart): { readonly zones: HvacTopologyZoneInput[]; readonly mappedBy: HvacEquipmentMappedBy } | string => {
    const { spaces: served, linked } = spacesServedByEquipment(rp);
    if (served.size === 0 && linked) return NO_EXPORTED_TARGET;
    if (served.size === 0 && !inScope(rp)) return NOT_LINKED;
    const mappedBy: HvacEquipmentMappedBy = served.size > 0 ? "served" : "location";
    const located = served.size > 0 ? undefined : directSpaceOfPart(rp);
    const spaceIds = served.size > 0 ? [...served].sort(byLex) : located ? [located] : [];
    if (spaceIds.length === 0) return NOT_LINKED;
    const out: HvacTopologyZoneInput[] = [];
    const skipped: string[] = [];
    for (const sid of spaceIds) {
      const z = zoneBySpaceId.get(sid);
      if (!z) continue;
      // A unit only placed (not linked) in a room an air handler already serves is not stacked on that air handler.
      if (mappedBy === "location" && primaryAirLoopServedSpaces.has(sid)) skipped.push(z.zoneName);
      else out.push(z);
    }
    if (out.length === 0 && skipped.length > 0) {
      return `it sits in ${skipped.join(", ")}, which an air handler already serves; link it to the zone (mechanical.linkSystems) to model both`;
    }
    return out.length > 0 ? { zones: out, mappedBy } : NOT_LINKED;
  };

  // 4. Emit ZoneHVAC:FourPipeFanCoil units
  for (const fcu of fcuUnits) {
    const targets = zoneUnitTargets(fcu);
    if (typeof targets === "string") {
      recordUnmapped(fcu, "fcu", targets);
      continue;
    }
    recordMapped(fcu, "fcu", targets.zones.map((z) => z.zoneName), targets.mappedBy);
    for (const z of targets.zones) {
      const schedName = resolveScheduleFromModel(ctx, fcu.def.scheduleKey, "AlwaysOn");
      const unitName = makeUnique(`FCU_${fcu.part.mark || fcu.part.id}_${z.zoneName}`, usedNames);
      const airIn = `${unitName}_AirInNode`;
      const airOut = `${unitName}_AirOutNode`;
      const oaNode = `${unitName}_OANode`;
      const reliefNode = `${unitName}_ReliefNode`;
      const mixedNode = `${unitName}_MixedAirNode`;
      const fanOut = `${unitName}_FanOutNode`;
      const coolOut = `${unitName}_CoolCoilOutNode`;
      const oaMixer = `${unitName}_OAMixer`;
      const fanName = `${unitName}_Fan`;
      const coolCoilName = `${unitName}_CoolingCoil`;
      const heatCoilName = `${unitName}_HeatingCoil`;

      putObj(objects, "OutdoorAir:NodeList", `${unitName}_OANodeList`, {
        nodes: [{ node_or_nodelist_name: oaNode }],
      });
      putObj(objects, "OutdoorAir:Mixer", oaMixer, {
        mixed_air_node_name: mixedNode,
        outdoor_air_stream_node_name: oaNode,
        relief_air_stream_node_name: reliefNode,
        return_air_stream_node_name: airIn,
      });
      putObj(objects, "Fan:ConstantVolume", fanName, {
        availability_schedule_name: schedName,
        fan_total_efficiency: 0.55,
        pressure_rise: 125.0,
        maximum_flow_rate: "Autosize",
        motor_efficiency: 0.85,
        motor_in_airstream_fraction: 1.0,
        air_inlet_node_name: mixedNode,
        air_outlet_node_name: fanOut,
      });

      const chwIn = `${coolCoilName}_WaterInNode`;
      const chwOut = `${coolCoilName}_WaterOutNode`;
      putObj(objects, "Coil:Cooling:Water", coolCoilName, {
        availability_schedule_name: schedName,
        design_water_flow_rate: "Autosize",
        design_air_flow_rate: "Autosize",
        design_inlet_water_temperature: options.defaultChwSupplyTempC ?? 6.7,
        design_inlet_air_temperature: 26.7,
        design_outlet_air_temperature: 13.0,
        design_inlet_air_humidity_ratio: 0.0112,
        design_outlet_air_humidity_ratio: 0.0085,
        water_inlet_node_name: chwIn,
        water_outlet_node_name: chwOut,
        air_inlet_node_name: fanOut,
        air_outlet_node_name: coolOut,
        type_of_analysis: "SimpleAnalysis",
        heat_exchanger_configuration: "CrossFlow",
      });
      chwPlantDemandBranches.push({
        branchName: `${coolCoilName}_CHWBranch`,
        equipType: "Coil:Cooling:Water",
        equipName: coolCoilName,
        inletNode: chwIn,
        outletNode: chwOut,
      });

      const hwIn = `${heatCoilName}_WaterInNode`;
      const hwOut = `${heatCoilName}_WaterOutNode`;
      putObj(objects, "Coil:Heating:Water", heatCoilName, {
        availability_schedule_name: schedName,
        u_factor_times_area_value: "Autosize",
        maximum_water_flow_rate: "Autosize",
        water_inlet_node_name: hwIn,
        water_outlet_node_name: hwOut,
        air_inlet_node_name: coolOut,
        air_outlet_node_name: airOut,
        performance_input_method: "UFactorTimesAreaAndDesignWaterFlowRate",
        rated_capacity: "Autosize",
        rated_inlet_water_temperature: options.defaultHwSupplyTempC ?? 82.0,
        rated_inlet_air_temperature: 16.6,
        rated_outlet_water_temperature: (options.defaultHwSupplyTempC ?? 82.0) - 11.1,
        rated_outlet_air_temperature: 35.0,
      });
      hwPlantDemandBranches.push({
        branchName: `${heatCoilName}_HWBranch`,
        equipType: "Coil:Heating:Water",
        equipName: heatCoilName,
        inletNode: hwIn,
        outletNode: hwOut,
      });

      putObj(objects, "ZoneHVAC:FourPipeFanCoil", unitName, {
        availability_schedule_name: schedName,
        capacity_control_method: "ConstantFanVariableFlow",
        maximum_supply_air_flow_rate: "Autosize",
        maximum_outdoor_air_flow_rate: "Autosize",
        air_inlet_node_name: airIn,
        air_outlet_node_name: airOut,
        outdoor_air_mixer_object_type: "OutdoorAir:Mixer",
        outdoor_air_mixer_name: oaMixer,
        supply_air_fan_object_type: "Fan:ConstantVolume",
        supply_air_fan_name: fanName,
        cooling_coil_object_type: "Coil:Cooling:Water",
        cooling_coil_name: coolCoilName,
        maximum_cold_water_flow_rate: "Autosize",
        heating_coil_object_type: "Coil:Heating:Water",
        heating_coil_name: heatCoilName,
        maximum_hot_water_flow_rate: "Autosize",
      });

      addZoneEquip(z.zoneName, {
        epObjectType: "ZoneHVAC:FourPipeFanCoil",
        epObjectName: unitName,
        inletNode: airOut,
        returnNode: airIn,
        kind: "four_pipe_fan_coil",
        equipmentId: fcu.part.id,
        equipmentMark: fcu.part.mark,
      });
    }
  }

  // 5. Emit ZoneHVAC:PackagedTerminalHeatPump units
  for (const pthp of pthpUnits) {
    const targets = zoneUnitTargets(pthp);
    if (typeof targets === "string") {
      recordUnmapped(pthp, "pthp", targets);
      continue;
    }
    recordMapped(pthp, "pthp", targets.zones.map((z) => z.zoneName), targets.mappedBy);
    for (const z of targets.zones) {
      const schedName = resolveScheduleFromModel(ctx, pthp.def.scheduleKey, "AlwaysOn");
      const unitName = makeUnique(`PTHP_${pthp.part.mark || pthp.part.id}_${z.zoneName}`, usedNames);
      const airIn = `${unitName}_AirInNode`;
      const airOut = `${unitName}_AirOutNode`;
      const oaNode = `${unitName}_OANode`;
      const reliefNode = `${unitName}_ReliefNode`;
      const mixedNode = `${unitName}_MixedAirNode`;
      const fanOut = `${unitName}_FanOutNode`;
      const coolOut = `${unitName}_CoolCoilOutNode`;
      const heatOut = `${unitName}_HeatCoilOutNode`;
      const oaMixer = `${unitName}_OAMixer`;
      const fanName = `${unitName}_Fan`;
      const coolCoilName = `${unitName}_DXCoolingCoil`;
      const heatCoilName = `${unitName}_DXHeatingCoil`;
      const suppCoilName = `${unitName}_SuppElectricCoil`;

      const coolCop = readPartOrSectionNum(pthp, ["cooling_cop", "cop"]) ?? 3.2;
      const heatCop = readPartOrSectionNum(pthp, ["heating_cop", "cop"]) ?? 3.0;
      const dxCapFt = resolveAndCompileCurve(ctx, `${unitName}_CoolCapFT`, ["cap_ft", "cooling_cap_ft"], pthp, undefined, DEFAULT_DX_CAPFT);
      const dxCapFf = resolveAndCompileCurve(ctx, `${unitName}_CoolCapFF`, ["cap_ff"], pthp, undefined, DEFAULT_DX_CAPFF);
      const dxEirFt = resolveAndCompileCurve(ctx, `${unitName}_CoolEIRFT`, ["eir_ft", "cooling_eir_ft"], pthp, undefined, DEFAULT_DX_EIRFT);
      const dxEirFf = resolveAndCompileCurve(ctx, `${unitName}_CoolEIRFF`, ["eir_ff"], pthp, undefined, DEFAULT_DX_EIRFF);
      const dxPlf = resolveAndCompileCurve(ctx, `${unitName}_PLF`, ["plf_fplr"], pthp, undefined, DEFAULT_DX_PLFFPLR);
      const hpHeatCapFt = resolveAndCompileCurve(ctx, `${unitName}_HeatCapFT`, ["heating_cap_ft", "heat_cap_ft"], pthp, undefined, DEFAULT_HP_HEAT_CAPFT);
      const hpHeatEirFt = resolveAndCompileCurve(ctx, `${unitName}_HeatEIRFT`, ["heating_eir_ft", "heat_eir_ft"], pthp, undefined, DEFAULT_HP_HEAT_EIRFT);

      putObj(objects, "OutdoorAir:NodeList", `${unitName}_OANodeList`, {
        nodes: [{ node_or_nodelist_name: oaNode }],
      });
      putObj(objects, "OutdoorAir:Mixer", oaMixer, {
        mixed_air_node_name: mixedNode,
        outdoor_air_stream_node_name: oaNode,
        relief_air_stream_node_name: reliefNode,
        return_air_stream_node_name: airIn,
      });
      putObj(objects, "Fan:ConstantVolume", fanName, {
        availability_schedule_name: schedName,
        fan_total_efficiency: 0.55,
        pressure_rise: 125.0,
        maximum_flow_rate: "Autosize",
        motor_efficiency: 0.85,
        motor_in_airstream_fraction: 1.0,
        air_inlet_node_name: mixedNode,
        air_outlet_node_name: fanOut,
      });
      putObj(objects, "Coil:Cooling:DX:SingleSpeed", coolCoilName, {
        availability_schedule_name: schedName,
        gross_rated_total_cooling_capacity: "Autosize",
        gross_rated_sensible_heat_ratio: "Autosize",
        gross_rated_cooling_cop: roundN(coolCop, 3),
        rated_air_flow_rate: "Autosize",
        air_inlet_node_name: fanOut,
        air_outlet_node_name: coolOut,
        total_cooling_capacity_function_of_temperature_curve_name: dxCapFt,
        total_cooling_capacity_function_of_flow_fraction_curve_name: dxCapFf,
        energy_input_ratio_function_of_temperature_curve_name: dxEirFt,
        energy_input_ratio_function_of_flow_fraction_curve_name: dxEirFf,
        part_load_fraction_correlation_curve_name: dxPlf,
      });
      putObj(objects, "Coil:Heating:DX:SingleSpeed", heatCoilName, {
        availability_schedule_name: schedName,
        gross_rated_heating_capacity: "Autosize",
        gross_rated_heating_cop: roundN(heatCop, 3),
        rated_air_flow_rate: "Autosize",
        air_inlet_node_name: coolOut,
        air_outlet_node_name: heatOut,
        heating_capacity_function_of_temperature_curve_name: hpHeatCapFt,
        heating_capacity_function_of_flow_fraction_curve_name: dxCapFf,
        energy_input_ratio_function_of_temperature_curve_name: hpHeatEirFt,
        energy_input_ratio_function_of_flow_fraction_curve_name: dxEirFf,
        part_load_fraction_correlation_curve_name: dxPlf,
        minimum_outdoor_dry_bulb_temperature_for_compressor_operation: -8.0,
      });
      putObj(objects, "Coil:Heating:Electric", suppCoilName, {
        availability_schedule_name: schedName,
        efficiency: 1.0,
        nominal_capacity: "Autosize",
        air_inlet_node_name: heatOut,
        air_outlet_node_name: airOut,
      });
      putObj(objects, "ZoneHVAC:PackagedTerminalHeatPump", unitName, {
        availability_schedule_name: schedName,
        air_inlet_node_name: airIn,
        air_outlet_node_name: airOut,
        outdoor_air_mixer_object_type: "OutdoorAir:Mixer",
        outdoor_air_mixer_name: oaMixer,
        cooling_supply_air_flow_rate: "Autosize",
        heating_supply_air_flow_rate: "Autosize",
        no_load_supply_air_flow_rate: "Autosize",
        cooling_outdoor_air_flow_rate: "Autosize",
        heating_outdoor_air_flow_rate: "Autosize",
        no_load_outdoor_air_flow_rate: "Autosize",
        supply_air_fan_object_type: "Fan:ConstantVolume",
        supply_air_fan_name: fanName,
        heating_coil_object_type: "Coil:Heating:DX:SingleSpeed",
        heating_coil_name: heatCoilName,
        cooling_coil_object_type: "Coil:Cooling:DX:SingleSpeed",
        cooling_coil_name: coolCoilName,
        supplemental_heating_coil_object_type: "Coil:Heating:Electric",
        supplemental_heating_coil_name: suppCoilName,
        maximum_supply_air_temperature_from_supplemental_heater: 45.0,
        maximum_outdoor_dry_bulb_temperature_for_supplemental_heater_operation: 10.0,
        fan_placement: "DrawThrough",
      });

      addZoneEquip(z.zoneName, {
        epObjectType: "ZoneHVAC:PackagedTerminalHeatPump",
        epObjectName: unitName,
        inletNode: airOut,
        returnNode: airIn,
        kind: "packaged_terminal_heat_pump",
        equipmentId: pthp.part.id,
        equipmentMark: pthp.part.mark,
      });
    }
  }

  // 6. Emit PlantLoops (CHW, HW, CW)
  const plantLoopSummaries: HvacTopologyPlantLoopSummary[] = [];

  const emitPlantLoop = (
    loopKind: PlantLoopKind,
    loopName: string,
    setpointC: number,
    deltaTC: number,
    demandBranches: readonly {
      readonly branchName: string;
      readonly equipType: string;
      readonly equipName: string;
      readonly inletNode: string;
      readonly outletNode: string;
    }[],
    supplyParts: readonly ResolvedPart[],
    synthesized: boolean,
  ): void => {
    const supplyInletNode = `${loopName}_SupplyInletNode`;
    const supplyOutletNode = `${loopName}_SupplyOutletNode`;
    const demandInletNode = `${loopName}_DemandInletNode`;
    const demandOutletNode = `${loopName}_DemandOutletNode`;
    const pumpOutNode = `${loopName}_PumpOutNode`;
    const pumpName = `${loopName}_Pump`;

    // Find matching modeled pump if any
    const loopPump = pumps.find((p) => {
      if (loopKind === "chw") return /chw|chilled/.test(p.textKey) || hasAnyConnectorSystem(p.def, /chilled/);
      if (loopKind === "hw") return /hw|hot|heating/.test(p.textKey) || hasAnyConnectorSystem(p.def, /heating|hot/);
      return /cw|condenser/.test(p.textKey) || hasAnyConnectorSystem(p.def, /condenser|process/);
    });
    const pumpHeadPa = loopPump ? (readPartOrSectionNum(loopPump, ["head_pa", "pump_head_pa"]) ?? 179_352) : 179_352;
    const pumpEff = loopPump ? (readPartOrSectionNum(loopPump, ["motor_efficiency", "efficiency"]) ?? 0.9) : 0.9;

    putObj(objects, "Pump:VariableSpeed", pumpName, {
      inlet_node_name: supplyInletNode,
      outlet_node_name: pumpOutNode,
      design_maximum_flow_rate: "Autosize",
      design_pump_head: roundN(pumpHeadPa, 1),
      design_power_consumption: "Autosize",
      motor_efficiency: roundN(pumpEff, 3),
      fraction_of_motor_inefficiencies_to_fluid_stream: 0.0,
      coefficient_1_of_the_part_load_performance_curve: 0.0,
      coefficient_2_of_the_part_load_performance_curve: 1.0,
      coefficient_3_of_the_part_load_performance_curve: 0.0,
      coefficient_4_of_the_part_load_performance_curve: 0.0,
      design_minimum_flow_rate: 0.0,
      pump_control_type: "Intermittent",
    });

    const supplyInletBranchName = `${loopName}_SupplyInletBranch`;
    const supplyOutletBranchName = `${loopName}_SupplyOutletBranch`;
    const supplyBypassBranchName = `${loopName}_SupplyBypassBranch`;
    const supplyOutletPipeName = `${loopName}_SupplyOutletPipe`;
    const supplyBypassPipeName = `${loopName}_SupplyBypassPipe`;

    putObj(objects, "Branch", supplyInletBranchName, {
      components: [
        {
          component_object_type: "Pump:VariableSpeed",
          component_name: pumpName,
          component_inlet_node_name: supplyInletNode,
          component_outlet_node_name: pumpOutNode,
        },
      ],
    });
    putObj(objects, "Pipe:Adiabatic", supplyBypassPipeName, {
      inlet_node_name: `${loopName}_SupplyBypassInNode`,
      outlet_node_name: `${loopName}_SupplyBypassOutNode`,
    });
    putObj(objects, "Branch", supplyBypassBranchName, {
      components: [
        {
          component_object_type: "Pipe:Adiabatic",
          component_name: supplyBypassPipeName,
          component_inlet_node_name: `${loopName}_SupplyBypassInNode`,
          component_outlet_node_name: `${loopName}_SupplyBypassOutNode`,
        },
      ],
    });
    putObj(objects, "Pipe:Adiabatic", supplyOutletPipeName, {
      inlet_node_name: `${loopName}_SupplyOutletPipeInNode`,
      outlet_node_name: supplyOutletNode,
    });
    putObj(objects, "Branch", supplyOutletBranchName, {
      components: [
        {
          component_object_type: "Pipe:Adiabatic",
          component_name: supplyOutletPipeName,
          component_inlet_node_name: `${loopName}_SupplyOutletPipeInNode`,
          component_outlet_node_name: supplyOutletNode,
        },
      ],
    });

    const supplyEquipBranches: string[] = [];
    const plantEquipListEntries: Array<Record<string, unknown>> = [];
    const primaryEquipType: PlantBuilderState["primaryEquipType"] =
      loopKind === "chw" ? "Chiller:Electric:EIR" : loopKind === "hw" ? "Boiler:HotWater" : "CoolingTower:SingleSpeed";

    const sources = supplyParts.length > 0 ? supplyParts : [undefined];
    for (const [idx, sp] of sources.entries()) {
      const equipTag = sp ? sanitizeEpName(sp.part.mark || sp.part.id) : `Default_${idx + 1}`;
      if (loopKind === "chw") {
        const chillerName = makeUnique(`Chiller_${equipTag}`, usedNames);
        const chwIn = `${chillerName}_CHWInNode`;
        const chwOut = `${chillerName}_CHWOutNode`;
        const cwIn = `${chillerName}_CWInNode`;
        const cwOut = `${chillerName}_CWOutNode`;
        const cop = sp ? (readPartOrSectionNum(sp, ["reference_cop", "cop", "cooling_cop"]) ?? 5.5) : 5.5;
        const condenserTypeRaw =
          sp !== undefined
            ? (sp.part.values["condenser_type"] ?? paramValue(sp.def, sp.part.values, "condenser_type"))
            : undefined;
        const explicitCondenserType =
          typeof condenserTypeRaw === "string" ? condenserTypeRaw.trim().toLowerCase() : "";
        const waterCooled =
          sp !== undefined &&
          explicitCondenserType !== "air_cooled" &&
          (explicitCondenserType === "water_cooled" ||
            hasAnyConnectorSystem(sp.def, /condenser|(^|_)cw($|_)/) ||
            isPartLinkedTo(sp, coolingTowers, /condenser|(^|_)cw($|_)|process/) ||
            /water[ _-]?cooled/.test(sp.textKey));

        const capFt = resolveAndCompileCurve(ctx, `${chillerName}_CapFT`, ["cap_ft", "chiller_cap_ft"], sp, undefined, DEFAULT_CHILLER_CAPFT);
        const eirFt = resolveAndCompileCurve(ctx, `${chillerName}_EIRFT`, ["eir_ft", "chiller_eir_ft"], sp, undefined, DEFAULT_CHILLER_EIRFT);
        const eirFplr = resolveAndCompileCurve(ctx, `${chillerName}_EIRFPLR`, ["eir_fplr", "chiller_eir_fplr"], sp, undefined, DEFAULT_CHILLER_EIRFPLR);

        putObj(objects, "Chiller:Electric:EIR", chillerName, {
          reference_capacity: "Autosize",
          reference_cop: roundN(cop, 3),
          reference_leaving_chilled_water_temperature: roundN(setpointC, 2),
          reference_entering_condenser_fluid_temperature: options.defaultCwSupplyTempC ?? 29.4,
          reference_chilled_water_flow_rate: "Autosize",
          reference_condenser_fluid_flow_rate: waterCooled ? "Autosize" : 0.0,
          cooling_capacity_function_of_temperature_curve_name: capFt,
          electric_input_to_cooling_output_ratio_function_of_temperature_curve_name: eirFt,
          electric_input_to_cooling_output_ratio_function_of_part_load_ratio_curve_name: eirFplr,
          minimum_part_load_ratio: 0.1,
          maximum_part_load_ratio: 1.0,
          optimum_part_load_ratio: 0.85,
          minimum_unloading_ratio: 0.2,
          chilled_water_inlet_node_name: chwIn,
          chilled_water_outlet_node_name: chwOut,
          ...(waterCooled
            ? {
                condenser_inlet_node_name: cwIn,
                condenser_outlet_node_name: cwOut,
              }
            : {}),
          condenser_type: waterCooled ? "WaterCooled" : "AirCooled",
          chiller_flow_mode: "LeavingSetpointModulated",
        });

        if (waterCooled) {
          cwPlantDemandBranches.push({
            branchName: `${chillerName}_CWBranch`,
            equipType: "Chiller:Electric:EIR",
            equipName: chillerName,
            inletNode: cwIn,
            outletNode: cwOut,
          });
        }

        const brName = `${chillerName}_CHWBranch`;
        putObj(objects, "Branch", brName, {
          components: [
            {
              component_object_type: "Chiller:Electric:EIR",
              component_name: chillerName,
              component_inlet_node_name: chwIn,
              component_outlet_node_name: chwOut,
            },
          ],
        });
        supplyEquipBranches.push(brName);
        plantEquipListEntries.push({
          equipment_object_type: "Chiller:Electric:EIR",
          equipment_name: chillerName,
        });
      } else if (loopKind === "hw") {
        const boilerName = makeUnique(`Boiler_${equipTag}`, usedNames);
        const hwIn = `${boilerName}_HWInNode`;
        const hwOut = `${boilerName}_HWOutNode`;
        const eff = sp ? (readPartOrSectionNum(sp, ["thermal_efficiency", "efficiency", "afue"]) ?? 0.85) : 0.85;
        const effCurve = resolveAndCompileCurve(ctx, `${boilerName}_EffCurve`, ["efficiency_fplr", "boiler_eff_fplr", "eir_fplr"], sp, undefined, DEFAULT_BOILER_EFF);

        putObj(objects, "Boiler:HotWater", boilerName, {
          fuel_type: "NaturalGas",
          nominal_capacity: "Autosize",
          nominal_thermal_efficiency: roundN(eff, 3),
          efficiency_curve_temperature_evaluation_variable: "LeavingBoiler",
          normalized_boiler_efficiency_curve_name: effCurve,
          design_water_flow_rate: "Autosize",
          minimum_part_load_ratio: 0.1,
          maximum_part_load_ratio: 1.0,
          optimum_part_load_ratio: 0.8,
          boiler_water_inlet_node_name: hwIn,
          boiler_water_outlet_node_name: hwOut,
          water_outlet_upper_temperature_limit: 99.0,
          boiler_flow_mode: "LeavingSetpointModulated",
        });

        const brName = `${boilerName}_HWBranch`;
        putObj(objects, "Branch", brName, {
          components: [
            {
              component_object_type: "Boiler:HotWater",
              component_name: boilerName,
              component_inlet_node_name: hwIn,
              component_outlet_node_name: hwOut,
            },
          ],
        });
        supplyEquipBranches.push(brName);
        plantEquipListEntries.push({
          equipment_object_type: "Boiler:HotWater",
          equipment_name: boilerName,
        });
      } else {
        const towerName = makeUnique(`CoolingTower_${equipTag}`, usedNames);
        const cwIn = `${towerName}_CWInNode`;
        const cwOut = `${towerName}_CWOutNode`;
        putObj(objects, "CoolingTower:SingleSpeed", towerName, {
          water_inlet_node_name: cwIn,
          water_outlet_node_name: cwOut,
          design_water_flow_rate: "Autosize",
          design_air_flow_rate: "Autosize",
          design_fan_power: "Autosize",
          design_u_factor_times_area_value: "Autosize",
          free_convection_air_flow_rate: "Autosize",
          free_convection_u_factor_times_area_value: "Autosize",
          performance_input_method: "UFactorTimesAreaAndDesignWaterFlowRate",
          capacity_control: "FanCycling",
          number_of_cells: 1,
        });

        const brName = `${towerName}_CWBranch`;
        putObj(objects, "Branch", brName, {
          components: [
            {
              component_object_type: "CoolingTower:SingleSpeed",
              component_name: towerName,
              component_inlet_node_name: cwIn,
              component_outlet_node_name: cwOut,
            },
          ],
        });
        supplyEquipBranches.push(brName);
        plantEquipListEntries.push({
          equipment_object_type: "CoolingTower:SingleSpeed",
          equipment_name: towerName,
        });
      }
    }

    // Optional thermal storage / buffer tank on CHW or HW loop
    let storageTankName: string | undefined;
    const effectiveDemandBranches = [...demandBranches];
    const matchingTank = bufferTanks.find((t) => {
      if (loopKind === "chw") {
        return /chw|chilled/.test(t.textKey) || isPartLinkedTo(t, chillers, /chilled|chw|hydronic/);
      }
      if (loopKind === "hw") {
        return /hw|hot|heating|boiler/.test(t.textKey) || isPartLinkedTo(t, boilers, /heating|hot|hw|hydronic/);
      }
      return false;
    });
    if (matchingTank) {
      const volM3 = readPartOrSectionNum(matchingTank, ["tank_volume_m3", "volume_m3"]) ?? 3.8;
      if (loopKind === "chw") {
        storageTankName = makeUnique(`CHW_StorageTank_${matchingTank.part.mark || matchingTank.part.id}`, usedNames);
        const tIn = `${storageTankName}_InNode`;
        const tOut = `${storageTankName}_OutNode`;
        const tSrcIn = `${storageTankName}_SrcInNode`;
        const tSrcOut = `${storageTankName}_SrcOutNode`;
        putObj(objects, "ThermalStorage:ChilledWater:Stratified", storageTankName, {
          tank_volume: roundN(volM3, 3),
          tank_height: 2.5,
          tank_shape: "VerticalCylinder",
          setpoint_temperature_schedule_name: `${loopName}_TempSchedule`,
          deadband_temperature_difference: 1.5,
          temperature_sensor_height: 1.25,
          use_side_inlet_node_name: tIn,
          use_side_outlet_node_name: tOut,
          use_side_effectiveness: 0.9,
          use_side_design_flow_rate: "Autosize",
          source_side_inlet_node_name: tSrcIn,
          source_side_outlet_node_name: tSrcOut,
          source_side_effectiveness: 0.9,
          source_side_design_flow_rate: "Autosize",
          ambient_temperature_indicator: "Outdoors",
          uniform_skin_loss_coefficient_per_unit_area_to_ambient_temperature: 0.5,
        });
        const brName = `${storageTankName}_Branch`;
        putObj(objects, "Branch", brName, {
          components: [
            {
              component_object_type: "ThermalStorage:ChilledWater:Stratified",
              component_name: storageTankName,
              component_inlet_node_name: tIn,
              component_outlet_node_name: tOut,
            },
          ],
        });
        supplyEquipBranches.push(brName);
        plantEquipListEntries.push({
          equipment_object_type: "ThermalStorage:ChilledWater:Stratified",
          equipment_name: storageTankName,
        });
        // Wire source-side charging nodes onto a CHW demand-side branch so EnergyPlus has zero dangling nodes.
        effectiveDemandBranches.push({
          branchName: `${storageTankName}_SourceBranch`,
          equipType: "ThermalStorage:ChilledWater:Stratified",
          equipName: storageTankName,
          inletNode: tSrcIn,
          outletNode: tSrcOut,
        });
      } else if (loopKind === "hw") {
        storageTankName = makeUnique(`HW_BufferTank_${matchingTank.part.mark || matchingTank.part.id}`, usedNames);
        const tIn = `${storageTankName}_InNode`;
        const tOut = `${storageTankName}_OutNode`;
        putObj(objects, "WaterHeater:Mixed", storageTankName, {
          tank_volume: roundN(volM3, 3),
          setpoint_temperature_schedule_name: `${loopName}_TempSchedule`,
          deadband_temperature_difference: 2.0,
          maximum_temperature_limit: 95.0,
          heater_control_type: "Cycle",
          heater_maximum_capacity: 0.0,
          heater_fuel_type: "Electricity",
          heater_thermal_efficiency: 1.0,
          ambient_temperature_indicator: "Schedule",
          ambient_temperature_schedule_name: "HeatingSetpoint",
          use_side_inlet_node_name: tIn,
          use_side_outlet_node_name: tOut,
          use_side_effectiveness: 1.0,
          use_side_design_flow_rate: "Autosize",
        });
        const brName = `${storageTankName}_Branch`;
        putObj(objects, "Branch", brName, {
          components: [
            {
              component_object_type: "WaterHeater:Mixed",
              component_name: storageTankName,
              component_inlet_node_name: tIn,
              component_outlet_node_name: tOut,
            },
          ],
        });
        supplyEquipBranches.push(brName);
        plantEquipListEntries.push({
          equipment_object_type: "WaterHeater:Mixed",
          equipment_name: storageTankName,
        });
      }
    }

    // Supply BranchList + Splitter/Mixer
    const supplyAllBranches = [supplyInletBranchName, ...supplyEquipBranches, supplyBypassBranchName, supplyOutletBranchName];
    putObj(objects, "BranchList", `${loopName}_SupplyBranches`, {
      branches: supplyAllBranches.map((b) => ({ branch_name: b })),
    });
    putObj(objects, "Connector:Splitter", `${loopName}_SupplySplitter`, {
      inlet_branch_name: supplyInletBranchName,
      branches: [...supplyEquipBranches, supplyBypassBranchName].map((b) => ({ outlet_branch_name: b })),
    });
    putObj(objects, "Connector:Mixer", `${loopName}_SupplyMixer`, {
      outlet_branch_name: supplyOutletBranchName,
      branches: [...supplyEquipBranches, supplyBypassBranchName].map((b) => ({ inlet_branch_name: b })),
    });
    putObj(objects, "ConnectorList", `${loopName}_SupplyConnectors`, {
      connector_1_object_type: "Connector:Splitter",
      connector_1_name: `${loopName}_SupplySplitter`,
      connector_2_object_type: "Connector:Mixer",
      connector_2_name: `${loopName}_SupplyMixer`,
    });

    // Demand BranchList + Splitter/Mixer
    const demandInletBranchName = `${loopName}_DemandInletBranch`;
    const demandOutletBranchName = `${loopName}_DemandOutletBranch`;
    const demandBypassBranchName = `${loopName}_DemandBypassBranch`;
    putObj(objects, "Pipe:Adiabatic", `${loopName}_DemandInletPipe`, {
      inlet_node_name: demandInletNode,
      outlet_node_name: `${loopName}_DemandInletPipeOutNode`,
    });
    putObj(objects, "Branch", demandInletBranchName, {
      components: [
        {
          component_object_type: "Pipe:Adiabatic",
          component_name: `${loopName}_DemandInletPipe`,
          component_inlet_node_name: demandInletNode,
          component_outlet_node_name: `${loopName}_DemandInletPipeOutNode`,
        },
      ],
    });
    putObj(objects, "Pipe:Adiabatic", `${loopName}_DemandBypassPipe`, {
      inlet_node_name: `${loopName}_DemandBypassInNode`,
      outlet_node_name: `${loopName}_DemandBypassOutNode`,
    });
    putObj(objects, "Branch", demandBypassBranchName, {
      components: [
        {
          component_object_type: "Pipe:Adiabatic",
          component_name: `${loopName}_DemandBypassPipe`,
          component_inlet_node_name: `${loopName}_DemandBypassInNode`,
          component_outlet_node_name: `${loopName}_DemandBypassOutNode`,
        },
      ],
    });
    putObj(objects, "Pipe:Adiabatic", `${loopName}_DemandOutletPipe`, {
      inlet_node_name: `${loopName}_DemandOutletPipeInNode`,
      outlet_node_name: demandOutletNode,
    });
    putObj(objects, "Branch", demandOutletBranchName, {
      components: [
        {
          component_object_type: "Pipe:Adiabatic",
          component_name: `${loopName}_DemandOutletPipe`,
          component_inlet_node_name: `${loopName}_DemandOutletPipeInNode`,
          component_outlet_node_name: demandOutletNode,
        },
      ],
    });

    const demandEquipBranchNames: string[] = [];
    for (const db of effectiveDemandBranches) {
      putObj(objects, "Branch", db.branchName, {
        components: [
          {
            component_object_type: db.equipType,
            component_name: db.equipName,
            component_inlet_node_name: db.inletNode,
            component_outlet_node_name: db.outletNode,
          },
        ],
      });
      demandEquipBranchNames.push(db.branchName);
    }

    const demandAllBranches = [demandInletBranchName, ...demandEquipBranchNames, demandBypassBranchName, demandOutletBranchName];
    putObj(objects, "BranchList", `${loopName}_DemandBranches`, {
      branches: demandAllBranches.map((b) => ({ branch_name: b })),
    });
    putObj(objects, "Connector:Splitter", `${loopName}_DemandSplitter`, {
      inlet_branch_name: demandInletBranchName,
      branches: [...demandEquipBranchNames, demandBypassBranchName].map((b) => ({ outlet_branch_name: b })),
    });
    putObj(objects, "Connector:Mixer", `${loopName}_DemandMixer`, {
      outlet_branch_name: demandOutletBranchName,
      branches: [...demandEquipBranchNames, demandBypassBranchName].map((b) => ({ inlet_branch_name: b })),
    });
    putObj(objects, "ConnectorList", `${loopName}_DemandConnectors`, {
      connector_1_object_type: "Connector:Splitter",
      connector_1_name: `${loopName}_DemandSplitter`,
      connector_2_object_type: "Connector:Mixer",
      connector_2_name: `${loopName}_DemandMixer`,
    });

    // Plant operation scheme + Setpoint + Sizing:Plant + PlantLoop
    const equipListName = `${loopName}_EquipList`;
    const opSchemeName = `${loopName}_OpScheme`;
    const opSchemesName = `${loopName}_OpSchemes`;
    const opClass = loopKind === "hw" ? "PlantEquipmentOperation:HeatingLoad" : "PlantEquipmentOperation:CoolingLoad";
    putObj(objects, "PlantEquipmentList", equipListName, {
      equipment: plantEquipListEntries,
    });
    putObj(objects, opClass, opSchemeName, {
      load_range_1_lower_limit: 0.0,
      load_range_1_upper_limit: 1e9,
      range_1_equipment_list_name: equipListName,
    });
    putObj(objects, "PlantEquipmentOperationSchemes", opSchemesName, {
      control_scheme_1_object_type: opClass,
      control_scheme_1_name: opSchemeName,
      control_scheme_1_schedule_name: "AlwaysOn",
    });

    putObj(objects, "Schedule:Constant", `${loopName}_TempSchedule`, {
      schedule_type_limits_name: "Temperature",
      hourly_value: roundN(setpointC, 2),
    });
    putObj(objects, "SetpointManager:Scheduled", `${loopName}_SetpointMgr`, {
      control_variable: "Temperature",
      schedule_name: `${loopName}_TempSchedule`,
      setpoint_node_or_nodelist_name: supplyOutletNode,
    });

    putObj(objects, "Sizing:Plant", `SizingPlant_${loopName}`, {
      plant_or_condenser_loop_name: loopName,
      loop_type: loopKind === "chw" ? "Cooling" : loopKind === "hw" ? "Heating" : "Condenser",
      design_loop_exit_temperature: roundN(setpointC, 2),
      loop_design_temperature_difference: roundN(deltaTC, 2),
    });

    putObj(objects, "PlantLoop", loopName, {
      fluid_type: "Water",
      plant_equipment_operation_scheme_name: opSchemesName,
      loop_temperature_setpoint_node_name: supplyOutletNode,
      maximum_loop_temperature: loopKind === "hw" ? 100.0 : 98.0,
      minimum_loop_temperature: loopKind === "chw" ? 1.0 : 5.0,
      maximum_loop_flow_rate: "Autosize",
      minimum_loop_flow_rate: 0.0,
      plant_loop_volume: "Autocalculate",
      plant_side_inlet_node_name: supplyInletNode,
      plant_side_outlet_node_name: supplyOutletNode,
      plant_side_branch_list_name: `${loopName}_SupplyBranches`,
      plant_side_connector_list_name: `${loopName}_SupplyConnectors`,
      demand_side_inlet_node_name: demandInletNode,
      demand_side_outlet_node_name: demandOutletNode,
      demand_side_branch_list_name: `${loopName}_DemandBranches`,
      demand_side_connector_list_name: `${loopName}_DemandConnectors`,
      load_distribution_scheme: "Optimal",
    });

    plantLoopSummaries.push({
      name: loopName,
      loopKind,
      supplyEquipmentIds: supplyParts.map((s) => s.part.id),
      primaryEquipmentType: primaryEquipType,
      pumpName,
      hasStorageTank: storageTankName !== undefined,
      ...(storageTankName ? { storageTankName } : {}),
      demandBranches: demandEquipBranchNames,
      synthesized,
    });
  };

  if (chwPlantDemandBranches.length > 0) {
    const synth = chillers.length === 0;
    if (synth) {
      warnings.push(
        `Synthesized default Chiller:Electric:EIR PlantLoop "${chwLoopName}" for ${chwPlantDemandBranches.length} chilled-water coil(s) (no chiller part placed in model).`,
      );
    }
    emitPlantLoop(
      "chw",
      chwLoopName,
      options.defaultChwSupplyTempC ?? 6.7,
      6.7,
      chwPlantDemandBranches,
      chillers,
      synth,
    );
  } else if (chillers.length > 0) {
    warnings.push(
      `Skipped empty PlantLoop "${chwLoopName}" (${chillers.length} chiller(s) placed with 0 chilled-water demand branches).`,
    );
  }
  if (hwPlantDemandBranches.length > 0) {
    const synth = boilers.length === 0;
    if (synth) {
      warnings.push(
        `Synthesized default Boiler:HotWater PlantLoop "${hwLoopName}" for ${hwPlantDemandBranches.length} hot-water coil(s) (no boiler part placed in model).`,
      );
    }
    emitPlantLoop(
      "hw",
      hwLoopName,
      options.defaultHwSupplyTempC ?? 82.0,
      11.1,
      hwPlantDemandBranches,
      boilers,
      synth,
    );
  } else if (boilers.length > 0) {
    warnings.push(
      `Skipped empty PlantLoop "${hwLoopName}" (${boilers.length} boiler(s) placed with 0 hot-water demand branches).`,
    );
  }
  if (cwPlantDemandBranches.length > 0) {
    const synth = coolingTowers.length === 0;
    if (synth) {
      warnings.push(
        `Synthesized default CoolingTower:SingleSpeed PlantLoop "${cwLoopName}" for ${cwPlantDemandBranches.length} water-cooled chiller(s).`,
      );
    }
    emitPlantLoop(
      "cw",
      cwLoopName,
      options.defaultCwSupplyTempC ?? 29.4,
      5.6,
      cwPlantDemandBranches,
      coolingTowers,
      synth,
    );
  } else if (coolingTowers.length > 0) {
    warnings.push(
      `Skipped empty PlantLoop "${cwLoopName}" (${coolingTowers.length} cooling tower(s) placed with 0 condenser-water demand branches).`,
    );
  }

  const listed = (items: readonly string[]): string =>
    items.length <= 8 ? items.join(", ") : `${items.slice(0, 8).join(", ")} and ${items.length - 8} more`;
  for (const [reason, units] of unmappedByReason) {
    warnings.push(`${units.length} HVAC unit${units.length === 1 ? " is" : "s are"} not in the simulation (${listed(units)}): ${reason}.`);
  }
  if (packagedProxies.length > 0) {
    warnings.push(`${listed(packagedProxies)}: represented as a packaged terminal heat pump. Verify the actual heating source and controls before using the energy results.`);
  }
  if (splitZoneUnits.length > 0) {
    warnings.push(`${listed(splitZoneUnits)}: one physical unit is represented by independently autosized equipment in each zone. Shared capacity and controls are not modeled. Verify the system before using the energy results.`);
  }
  if (assumedByLocation.length > 0) {
    warnings.push(
      `${listed(assumedByLocation)}: a supply-air duct connection with nothing connected or linked, so assumed to condition the room it sits in. Connect its diffusers (mechanical.connectDiffusers) or link what it serves (mechanical.linkSystems) to map it by what it serves.`,
    );
  }

  // 7. Emit ZoneHVAC:EquipmentList & ZoneHVAC:EquipmentConnections (plus IdealLoads fallback)
  const zoneEquipments: HvacTopologyZoneSummary[] = [];
  const idealLoadsFallbackZones: string[] = [];
  const includeFallback = options.includeIdealLoadsFallback !== false;

  for (const z of zones) {
    const assigned = zoneEquipmentRecords.get(z.zoneName);
    if (!assigned || assigned.length === 0) {
      if (includeFallback) {
        emitIdealLoadsForZone(objects, z);
        idealLoadsFallbackZones.push(z.zoneName);
        zoneEquipments.push({
          zoneName: z.zoneName,
          spaceId: z.spaceId,
          equipmentKind: "ideal_loads",
        });
        if (airLoopSummaries.length > 0 || fcuUnits.length > 0 || pthpUnits.length > 0) {
          warnings.push(
            `Zone "${z.zoneName}" is not connected to any modeled HVAC air handler or zone unit; fell back to ZoneHVAC:IdealLoadsAirSystem.`,
          );
        }
      }
      continue;
    }

    // Order DOAS ventilation unit first (sequence 1), primary heating/cooling equipment second
    const ordered = [
      ...assigned.filter((e) => e.isDoas),
      ...assigned.filter((e) => !e.isDoas),
    ];

    const equipListName = `EquipList_${z.zoneName}`;
    putObj(objects, "ZoneHVAC:EquipmentList", equipListName, {
      load_distribution_scheme: "SequentialLoad",
      equipment: ordered.map((e, i) => ({
        zone_equipment_object_type: e.epObjectType,
        zone_equipment_name: e.epObjectName,
        zone_equipment_cooling_sequence: i + 1,
        zone_equipment_heating_or_no_load_sequence: i + 1,
      })),
    });

    let inletNodeOrList = ordered[0]!.inletNode;
    if (ordered.length > 1) {
      inletNodeOrList = `${z.zoneName}_InletNodeList`;
      putObj(objects, "NodeList", inletNodeOrList, {
        nodes: ordered.map((e) => ({ node_name: e.inletNode })),
      });
    }

    const exhaustNodes = ordered
      .filter((e) => e.epObjectType !== "ZoneHVAC:AirDistributionUnit" && e.returnNode)
      .map((e) => e.returnNode!);
    const airLoopReturns = ordered
      .filter((e) => e.epObjectType === "ZoneHVAC:AirDistributionUnit" && e.returnNode)
      .map((e) => e.returnNode!);

    let exhaustNodeOrList: string | undefined;
    if (exhaustNodes.length === 1) {
      exhaustNodeOrList = exhaustNodes[0];
    } else if (exhaustNodes.length > 1) {
      exhaustNodeOrList = `${z.zoneName}_ExhaustNodeList`;
      putObj(objects, "NodeList", exhaustNodeOrList, {
        nodes: exhaustNodes.map((n) => ({ node_name: n })),
      });
    }

    let returnNodeOrList: string | undefined;
    if (airLoopReturns.length === 1) {
      returnNodeOrList = airLoopReturns[0];
    } else if (airLoopReturns.length > 1) {
      returnNodeOrList = `${z.zoneName}_ReturnNodeList`;
      putObj(objects, "NodeList", returnNodeOrList, {
        nodes: airLoopReturns.map((n) => ({ node_name: n })),
      });
    } else {
      returnNodeOrList = `${z.zoneName}_ReturnNode`;
    }

    putObj(objects, "ZoneHVAC:EquipmentConnections", `EquipConn_${z.zoneName}`, {
      zone_name: z.zoneName,
      zone_conditioning_equipment_list_name: equipListName,
      zone_air_inlet_node_or_nodelist_name: inletNodeOrList,
      ...(exhaustNodeOrList ? { zone_air_exhaust_node_or_nodelist_name: exhaustNodeOrList } : {}),
      zone_air_node_name: `${z.zoneName}_AirNode`,
      zone_return_air_node_or_nodelist_name: returnNodeOrList,
    });

    const primary = ordered.find((e) => !e.isDoas) ?? ordered[0]!;
    const doasRec = ordered.find((e) => e.isDoas);
    zoneEquipments.push({
      zoneName: z.zoneName,
      spaceId: z.spaceId,
      equipmentKind: primary.kind,
      ...(primary.airLoopName ? { airLoopName: primary.airLoopName } : {}),
      ...(doasRec?.airLoopName ? { doasAirLoopName: doasRec.airLoopName } : {}),
      ...(primary.equipmentId ? { equipmentId: primary.equipmentId } : {}),
      ...(primary.equipmentMark ? { equipmentMark: primary.equipmentMark } : {}),
    });
  }

  const realZoneCount = zoneEquipments.filter((z) => z.equipmentKind !== "ideal_loads").length;
  const resolvedMode: HvacTopologySummary["mode"] =
    realZoneCount === 0
      ? "ideal_loads"
      : idealLoadsFallbackZones.length > 0
        ? "hybrid"
        : "detailed";

  if (realZoneCount === 0 && zones.length > 0) {
    warnings.push(
      `No modeled HVAC air handlers or zone units were linked to the ${zones.length} thermal zone(s); emitted ZoneHVAC:IdealLoadsAirSystem fallback.`,
    );
  }

  const compiledScheduleNames = [...new Set(compiledSchedules.values())].sort(byLex);
  const compiledCurveNames = [...new Set([...compiledCurves.values()].map((c) => c.name))].sort(byLex);

  return {
    objects: canonicalizeEpJson(objects),
    summary: {
      mode: resolvedMode,
      airLoops: airLoopSummaries,
      plantLoops: plantLoopSummaries,
      zoneEquipments,
      equipment: [...equipmentSummaries].sort((a, b) => byLex(a.equipmentMark || a.equipmentId, b.equipmentMark || b.equipmentId) || byLex(a.equipmentId, b.equipmentId)),
      idealLoadsFallbackZones,
      compiledScheduleNames,
      compiledCurveNames,
      simulationControlOverrides: {
        do_zone_sizing_calculation: "Yes",
        do_system_sizing_calculation: airLoopSummaries.length > 0 ? "Yes" : "No",
        do_plant_sizing_calculation: plantLoopSummaries.length > 0 ? "Yes" : "No",
      },
    },
    warnings,
    watchedElementIds: [...watchedIds].sort(byLex).map(asElementId),
  };
}

function emitIdealLoadsForZone(
  objects: Record<string, Record<string, Record<string, unknown>>>,
  z: HvacTopologyZoneInput,
): void {
  const idealName = `IdealLoads_${z.zoneName}`;
  const supplyNode = `${z.zoneName}_SupplyNode`;
  const airNode = `${z.zoneName}_AirNode`;
  const returnNode = `${z.zoneName}_ReturnNode`;
  const equipListName = `EquipList_${z.zoneName}`;
  const dsoaName = z.dsoaName ?? `DSOA_${z.zoneName}`;

  putObj(objects, "ZoneHVAC:IdealLoadsAirSystem", idealName, {
    zone_supply_air_node_name: supplyNode,
    maximum_heating_supply_air_temperature: 40.0,
    minimum_cooling_supply_air_temperature: 12.8,
    maximum_heating_supply_air_humidity_ratio: 0.0156,
    minimum_cooling_supply_air_humidity_ratio: 0.0077,
    heating_limit: "NoLimit",
    cooling_limit: "NoLimit",
    dehumidification_control_type: "ConstantSensibleHeatRatio",
    cooling_sensible_heat_ratio: 0.7,
    humidification_control_type: "None",
    design_specification_outdoor_air_object_name: dsoaName,
    outdoor_air_inlet_node_name: `${z.zoneName}_OANode`,
    demand_controlled_ventilation_type: "None",
    outdoor_air_economizer_type: "NoEconomizer",
    heat_recovery_type: "None",
  });
  putObj(objects, "ZoneHVAC:EquipmentList", equipListName, {
    load_distribution_scheme: "SequentialLoad",
    equipment: [
      {
        zone_equipment_object_type: "ZoneHVAC:IdealLoadsAirSystem",
        zone_equipment_name: idealName,
        zone_equipment_cooling_sequence: 1,
        zone_equipment_heating_or_no_load_sequence: 1,
      },
    ],
  });
  putObj(objects, "ZoneHVAC:EquipmentConnections", `EquipConn_${z.zoneName}`, {
    zone_name: z.zoneName,
    zone_conditioning_equipment_list_name: equipListName,
    zone_air_inlet_node_or_nodelist_name: supplyNode,
    zone_air_node_name: airNode,
    zone_return_air_node_or_nodelist_name: returnNode,
  });
}

// ---------------------------------------------------------------- cut-sheet verification

export interface CutSheetCheckPoint {
  readonly label?: string;
  readonly input: number | readonly number[];
  readonly expectedMin?: number;
  readonly expectedMax?: number;
  readonly expectedValue?: number;
  readonly tolerance?: number;
}

export type CutSheetCheckPointsInput =
  | readonly CutSheetCheckPoint[]
  | Readonly<Record<string, readonly CutSheetCheckPoint[]>>;

export interface CutSheetPointEvaluation {
  readonly label: string;
  readonly input: number | readonly number[];
  readonly output: number | null;
  readonly passed: boolean;
  readonly note?: string;
}

export interface CutSheetVerificationIssue {
  readonly severity: "error" | "warning";
  readonly scope: string;
  readonly code: string;
  readonly message: string;
}

export interface CutSheetCurveReport {
  readonly scope: string;
  readonly curveKey: string;
  readonly source: "inline" | "model_organization" | "missing";
  readonly curveKind?: PerformanceCurve["kind"];
  readonly structuralIssues: readonly string[];
  readonly evaluations: readonly CutSheetPointEvaluation[];
  readonly monotonic: "non_decreasing" | "non_increasing" | "non_monotonic" | "not_applicable";
  readonly ok: boolean;
}

export interface CutSheetVerificationResult {
  readonly partTypeId: string;
  readonly partTypeName: string;
  readonly ok: boolean;
  readonly curvesEvaluated: number;
  readonly curves: readonly CutSheetCurveReport[];
  readonly issues: readonly CutSheetVerificationIssue[];
  readonly summary: string;
}

function defaultCheckPointsForCurve(curveKey: string, curve: PerformanceCurve): readonly CutSheetCheckPoint[] {
  const keyLower = curveKey.toLowerCase();

  if (curve.kind === "biquadratic") {
    const xLo = curve.minX ?? (keyLower.includes("chiller") ? 5.0 : 14.0);
    const xHi = curve.maxX ?? (keyLower.includes("chiller") ? 10.0 : 24.0);
    const yLo = curve.minY ?? 24.0;
    const yHi = curve.maxY ?? 38.0;
    const xMid = roundN((xLo + xHi) / 2, 3);
    const yMid = roundN((yLo + yHi) / 2, 3);
    return [
      { label: "low_load", input: [xLo, yLo] },
      { label: "rated_mid", input: [xMid, yMid] },
      { label: "high_ambient", input: [xMid, yHi] },
      { label: "peak_envelope", input: [xHi, yHi] },
    ];
  }

  if (curve.kind === "table_lookup_nd") {
    const mins = curve.axes.map((a) => a.values[0] ?? 0);
    const mids = curve.axes.map((a) => a.values[Math.floor(a.values.length / 2)] ?? 0);
    const maxs = curve.axes.map((a) => a.values[a.values.length - 1] ?? 0);
    return [
      { label: "grid_min", input: mins },
      { label: "grid_mid", input: mids },
      { label: "grid_max", input: maxs },
    ];
  }

  if (curve.kind === "table_lookup") {
    const sorted = [...curve.points].sort((a, b) => a.x - b.x);
    const lo = curve.minX ?? sorted[0]?.x ?? 0;
    const hi = curve.maxX ?? sorted[sorted.length - 1]?.x ?? 1;
    const span = hi - lo;
    return [0, 0.25, 0.5, 0.75, 1].map((f) => ({
      label: f === 1 ? "rated_100pct" : `pt_${Math.round(f * 100)}pct`,
      input: roundN(lo + span * f, 4),
    }));
  }

  // 1D polynomial (quadratic / cubic)
  const lo = curve.minX ?? 0.25;
  const hi = curve.maxX ?? 1.0;
  if (lo >= 0 && hi <= 1.25 && /plr|fplr|flow|power|fan|pump|eff/.test(`${keyLower} ${curve.independentVar.toLowerCase()}`)) {
    const pts = [0.25, 0.5, 0.75, 1.0].map((v) => Math.max(lo, Math.min(hi, v)));
    return pts.map((v) => ({
      label: v >= 0.99 ? "rated_100pct" : `plr_${Math.round(v * 100)}pct`,
      input: roundN(v, 4),
    }));
  }

  const span = hi - lo;
  return [0, 0.25, 0.5, 0.75, 1].map((f) => ({
    label: f === 1 ? "max" : `pt_${Math.round(f * 100)}pct`,
    input: roundN(lo + span * f, 4),
  }));
}

function classifyMonotonicity(values: readonly number[]): "non_decreasing" | "non_increasing" | "non_monotonic" | "not_applicable" {
  if (values.length < 2) return "not_applicable";
  let nonDec = true;
  let nonInc = true;
  const eps = 1e-6;
  for (let i = 1; i < values.length; i += 1) {
    const prev = values[i - 1]!;
    const cur = values[i]!;
    if (cur < prev - eps) nonDec = false;
    if (cur > prev + eps) nonInc = false;
  }
  if (nonDec) return "non_decreasing";
  if (nonInc) return "non_increasing";
  return "non_monotonic";
}

function resolveCheckPointsForKey(
  checkPoints: CutSheetCheckPointsInput | undefined,
  scope: string,
  curveKey: string,
  curve: PerformanceCurve,
): readonly CutSheetCheckPoint[] {
  if (!checkPoints) return defaultCheckPointsForCurve(curveKey, curve);
  if (Array.isArray(checkPoints)) {
    return checkPoints.length > 0 ? checkPoints : defaultCheckPointsForCurve(curveKey, curve);
  }
  const map = checkPoints as Readonly<Record<string, readonly CutSheetCheckPoint[]>>;
  return map[scope] ?? map[curveKey] ?? defaultCheckPointsForCurve(curveKey, curve);
}

/**
 * Verifies every authored `PerformanceCurve` on a `part_type` and its sections
 * at rated and part-load operating points, checking structural validity,
 * physical bounds, expected monotonicity, and caller-supplied cut-sheet points.
 */
export function verifyEquipmentCutSheet(
  model: ModelState,
  partTypeId: string,
  checkPoints?: CutSheetCheckPointsInput,
): CutSheetVerificationResult {
  const el = model.elements[partTypeId];
  if (!el || el.kind !== "part_type") {
    return {
      partTypeId,
      partTypeName: partTypeId,
      ok: false,
      curvesEvaluated: 0,
      curves: [],
      issues: [
        {
          severity: "error",
          scope: partTypeId,
          code: "part_type_not_found",
          message: `Part type "${partTypeId}" was not found in model.`,
        },
      ],
      summary: `Part type "${partTypeId}" not found.`,
    };
  }

  const def = el.definition;
  const org = organizationOf(model);
  const partTypeName = `${def.familyName} — ${def.typeName}`;
  const issues: CutSheetVerificationIssue[] = [];
  const curves: CutSheetCurveReport[] = [];

  const entries: Array<{ readonly scope: string; readonly curveKey: string; readonly ref: PartSectionCurveRef }> = [];
  if (def.curves) {
    for (const key of Object.keys(def.curves).sort(byLex)) {
      entries.push({ scope: `curves.${key}`, curveKey: key, ref: def.curves[key]! });
    }
  }
  for (const sec of orderedPartSections(def.sections)) {
    if (!sec.curves) continue;
    for (const key of Object.keys(sec.curves).sort(byLex)) {
      entries.push({ scope: `sections.${sec.id}.curves.${key}`, curveKey: key, ref: sec.curves[key]! });
    }
  }

  if (entries.length === 0) {
    issues.push({
      severity: "warning",
      scope: partTypeId,
      code: "no_curves_authored",
      message: `Part type "${partTypeName}" has no authored performance curves on the part or its sections.`,
    });
  }

  for (const item of entries) {
    let curve: PerformanceCurve | undefined;
    let source: CutSheetCurveReport["source"];
    if (typeof item.ref === "string") {
      const found = org.performanceCurveByKey.get(item.ref)?.entry.curve;
      if (found) {
        curve = found;
        source = "model_organization";
      } else {
        source = "missing";
        issues.push({
          severity: "error",
          scope: item.scope,
          code: "missing_curve_reference",
          message: `Curve reference "${item.ref}" at ${item.scope} is not defined in model organization performance curves.`,
        });
        curves.push({
          scope: item.scope,
          curveKey: item.curveKey,
          source,
          structuralIssues: [`Missing model curve key "${item.ref}".`],
          evaluations: [],
          monotonic: "not_applicable",
          ok: false,
        });
        continue;
      }
    } else {
      curve = item.ref;
      source = "inline";
    }

    const structuralIssues = performanceCurveIssues(curve);
    for (const msg of structuralIssues) {
      issues.push({
        severity: "error",
        scope: item.scope,
        code: "structural_curve_issue",
        message: `${item.scope}: ${msg}`,
      });
    }

    const pts = resolveCheckPointsForKey(checkPoints, item.scope, item.curveKey, curve);
    const evaluations: CutSheetPointEvaluation[] = [];
    const numericOutputs: number[] = [];
    let curveHasError = structuralIssues.length > 0;

    for (const [idx, pt] of pts.entries()) {
      const label = pt.label ?? `point_${idx + 1}`;
      const output = evaluatePerformanceCurve(curve, pt.input);
      let passed = output !== null && Number.isFinite(output);
      let note: string | undefined;

      if (output === null || !Number.isFinite(output)) {
        passed = false;
        curveHasError = true;
        note = "Curve evaluation returned null or non-finite output.";
        issues.push({
          severity: "error",
          scope: item.scope,
          code: "evaluation_failed",
          message: `${item.scope} failed evaluation at ${label} (${JSON.stringify(pt.input)}).`,
        });
      } else {
        numericOutputs.push(output);

        if (output < 0) {
          passed = false;
          curveHasError = true;
          note = `Physical bound violated: negative output (${roundN(output, 4)}).`;
          issues.push({
            severity: "error",
            scope: item.scope,
            code: "negative_physical_output",
            message: `${item.scope} returned negative value ${roundN(output, 4)} at ${label}.`,
          });
        }
        if (pt.expectedMin !== undefined && output < pt.expectedMin) {
          passed = false;
          curveHasError = true;
          note = `Output ${roundN(output, 4)} < expectedMin ${pt.expectedMin}.`;
          issues.push({
            severity: "error",
            scope: item.scope,
            code: "below_expected_min",
            message: `${item.scope} at ${label}: ${roundN(output, 4)} is below expected minimum ${pt.expectedMin}.`,
          });
        }
        if (pt.expectedMax !== undefined && output > pt.expectedMax) {
          passed = false;
          curveHasError = true;
          note = `Output ${roundN(output, 4)} > expectedMax ${pt.expectedMax}.`;
          issues.push({
            severity: "error",
            scope: item.scope,
            code: "above_expected_max",
            message: `${item.scope} at ${label}: ${roundN(output, 4)} exceeds expected maximum ${pt.expectedMax}.`,
          });
        }
        if (pt.expectedValue !== undefined) {
          const tol = pt.tolerance ?? Math.max(0.02, Math.abs(pt.expectedValue) * 0.05);
          if (Math.abs(output - pt.expectedValue) > tol) {
            passed = false;
            curveHasError = true;
            note = `Output ${roundN(output, 4)} differs from cut-sheet value ${pt.expectedValue} (±${tol}).`;
            issues.push({
              severity: "error",
              scope: item.scope,
              code: "cut_sheet_mismatch",
              message: `${item.scope} at ${label}: got ${roundN(output, 4)}, expected ${pt.expectedValue} ± ${tol}.`,
            });
          }
        }
      }

      evaluations.push({
        label,
        input: pt.input,
        output: output !== null ? roundN(output, 6) : null,
        passed,
        ...(note ? { note } : {}),
      });
    }

    // Check monotonicity expectations on 1D curves
    const is1D =
      curve.kind === "quadratic" ||
      curve.kind === "cubic" ||
      curve.kind === "table_lookup" ||
      (curve.kind === "table_lookup_nd" && curve.axes.length === 1);
    const monotonic = is1D ? classifyMonotonicity(numericOutputs) : "not_applicable";

    const keyMeta = `${item.curveKey} ${curve.dependentVar}`.toLowerCase();
    if (is1D && numericOutputs.length >= 3) {
      if (/power_fraction|fan_power|pump_power|eir_fplr/.test(keyMeta) && monotonic !== "non_decreasing") {
        curveHasError = true;
        issues.push({
          severity: "error",
          scope: item.scope,
          code: "non_monotonic_power_curve",
          message: `${item.scope} power/PLR curve is ${monotonic}; expected monotonically non-decreasing output across part-load points.`,
        });
      } else if (/head/.test(keyMeta) && /flow/.test(curve.kind === "table_lookup" || curve.kind === "quadratic" || curve.kind === "cubic" ? curve.independentVar.toLowerCase() : "") && monotonic !== "non_increasing") {
        issues.push({
          severity: "warning",
          scope: item.scope,
          code: "non_monotonic_head_curve",
          message: `${item.scope} head-vs-flow curve is ${monotonic}; pump head curves are typically monotonically non-increasing.`,
        });
      }
    }

    // Modifier ratio sanity check near rated point
    if (/(_ft|_fplr|_ff|cap_ratio|eir_ratio|power_fraction)/.test(keyMeta) && numericOutputs.length > 0) {
      const maxOut = Math.max(...numericOutputs);
      if (maxOut > 3.0) {
        issues.push({
          severity: "warning",
          scope: item.scope,
          code: "modifier_ratio_high",
          message: `${item.scope} modifier output reached ${roundN(maxOut, 3)} (> 3.0); verify curve coefficients and units.`,
        });
      }
    }

    curves.push({
      scope: item.scope,
      curveKey: item.curveKey,
      source,
      curveKind: curve.kind,
      structuralIssues,
      evaluations,
      monotonic,
      ok: !curveHasError,
    });
  }

  const errorCount = issues.filter((i) => i.severity === "error").length;
  const warningCount = issues.filter((i) => i.severity === "warning").length;
  const ok = errorCount === 0;
  const summary = ok
    ? `Verified ${curves.length} curve(s) on "${partTypeName}" with 0 errors and ${warningCount} warning(s).`
    : `Cut-sheet verification failed for "${partTypeName}": ${errorCount} error(s), ${warningCount} warning(s) across ${curves.length} curve(s).`;

  return {
    partTypeId,
    partTypeName,
    ok,
    curvesEvaluated: curves.length,
    curves,
    issues,
    summary,
  };
}

export { mergeEpJsonFragments };
