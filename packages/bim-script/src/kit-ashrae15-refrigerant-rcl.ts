// SPDX-License-Identifier: Apache-2.0
import type { RunResult } from "@permitzip/bim-calc";
import { measureIn, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

/**
 * `mechanical.ashrae15RefrigerantRcl` and `mechanical.ashrae15RefrigerantRclBlock`:
 * ASHRAE Standard 15-2022 & ASHRAE Standard 34-2022 VRF / direct-expansion
 * occupied-space Refrigerant Concentration Limit (RCL / EDVC) and chiller
 * machinery room emergency exhaust ventilation calculator and live sheet block.
 *
 * Keeps `@permitzip/bim-script` free of Mechanical pack imports by invoking
 * the registered `mech.ashrae15_refrigerant_rcl` calc and emitting flat sheet
 * options compatible with `CALC_SHEET_POINT` (`mech.ashrae15_refrigerant_rcl`).
 */

export const ASHRAE15_REFRIGERANT_RCL_CALC_ID = "mech.ashrae15_refrigerant_rcl" as const;

export type Ashrae34SafetyGroup = "A1" | "A2L" | "A2" | "A3" | "B1" | "B2L" | "B2" | "B3";
export type Ashrae15Application = "occupied_space" | "machinery_room";
export type Ashrae15OccupancyClass =
  | "commercial"
  | "institutional"
  | "public_assembly"
  | "residential"
  | "industrial";

/** Inputs for `mechanical.ashrae15RefrigerantRcl` (ASHRAE 15-2022 & ASHRAE 34-2022). */
export interface Ashrae15RefrigerantRclSpec {
  /** Calculation mode: `"occupied_space"` (default, ASHRAE 15 §7.2/§7.6) or `"machinery_room"` (ASHRAE 15 §8.11.5). */
  readonly application?: Ashrae15Application;
  /** Optional occupied room or machinery room name/number for reporting. */
  readonly spaceName?: string;
  /** Optional VRF circuit or chiller mark/tag for reporting. */
  readonly systemName?: string;
  /** Optional project design basis note. */
  readonly basis?: string;
  /**
   * ASHRAE 34 refrigerant designation (built-in library: `R-410A`, `R-134a`,
   * `R-407C`, `R-513A`, `R-514A`, `R-123`, `R-32`, `R-454B`, `R-1234ze(E)`,
   * `R-1233zd(E)`; or any custom designation with `customRclLbPerKcf` and `safetyGroup`).
   */
  readonly refrigerant: string;
  /** Optional explicit RCL override in lb/1000 ft³ (required for custom refrigerants). */
  readonly customRclLbPerKcf?: number;
  /** Optional ASHRAE 34 safety group override (required for custom refrigerants). */
  readonly safetyGroup?: Ashrae34SafetyGroup;
  /** Optional explicit Lower Flammability Limit (LFL) in lb/1000 ft³ for custom flammable/A2L refrigerants. */
  readonly customLflLbPerKcf?: number;
  /** ASHRAE 15 §7.6 adopted Table 7-1 charge for this dispersal volume and installation. */
  readonly a2lMdefLb?: number;
  /** Optional adopted Table 7-3 factor. Defaults to Addendum h. */
  readonly a2lLflFactor?: number;
  /** ASHRAE 15 occupancy class (`"institutional"` applies 50% RCL derating per §7.2.1; default `"commercial"`). */
  readonly occupancyClass?: Ashrae15OccupancyClass;
  /** Largest independent circuit total charge in lb (factory + field piping; required in `occupied_space` mode). */
  readonly totalChargeLb?: number;
  /** Charge G in lb of the single largest independent system in the machinery room (required in `machinery_room` mode). */
  readonly largestSystemChargeLb?: number;
  /** Room floor area: an area `Measure` (e.g. `units.of("area", 200, "ft2")`) or finite number in ft². */
  readonly roomArea?: Measure | number;
  /** Clear ceiling height: a length `Measure` (e.g. `units.ft(10)`) or finite number in ft. */
  readonly ceilingHeight?: Measure | number;
  /** Explicit room base volume: a volume `Measure` (e.g. `units.of("volume", 1800, "ft3")`) or finite number in ft³. */
  readonly effectiveVolume?: Measure | number;
  /** Permanently connected dispersal volume via transfer grilles/undercuts: a volume `Measure` or finite number in ft³. */
  readonly connectedVolume?: Measure | number;
  /** Eligible ducted return/supply plenum volume: a volume `Measure` or finite number in ft³. */
  readonly ductedPlenumVolume?: Measure | number;
  /** Whether the direct-expansion/VRF indoor unit is ducted (ASHRAE 15 §7.6 A2L mitigation guidance). */
  readonly ductedSystem?: boolean;
  /** Optional machinery room occupant count for 20 cfm/person normal ventilation check. */
  readonly occupantCount?: number;
  /** Optional scheduled/provided machinery room emergency purge exhaust airflow in cfm. */
  readonly providedEmergencyExhaustCfm?: number;
  /** Optional scheduled/provided machinery room continuous normal exhaust airflow in cfm. */
  readonly providedNormalExhaustCfm?: number;
  /** Maximum makeup air intake louver velocity across free area in fpm (default `500` fpm). */
  readonly maxLouverVelocityFpm?: number;
}

/** Inputs for `mechanical.ashrae15RefrigerantRclBlock`: same as `Ashrae15RefrigerantRclSpec` plus optional sheet title `mark`. */
export interface Ashrae15RefrigerantRclBlockSpec extends Ashrae15RefrigerantRclSpec {
  /** Optional short mark appended to the calculation sheet block title (e.g. `"VRF-1"` or `"CH-1"`). */
  readonly mark?: string;
}

/** Live calculation sheet block payload ready for `documents.placeCalcBlock`. */
export interface Ashrae15RefrigerantRclBlock {
  readonly template: "mech.ashrae15_refrigerant_rcl";
  readonly options: Readonly<Record<string, string | number | boolean>>;
}

const SPEC_OPTIONS = knownOptionKeys<Ashrae15RefrigerantRclSpec>({
  application: true,
  spaceName: true,
  systemName: true,
  basis: true,
  refrigerant: true,
  customRclLbPerKcf: true,
  safetyGroup: true,
  customLflLbPerKcf: true,
  a2lMdefLb: true,
  a2lLflFactor: true,
  occupancyClass: true,
  totalChargeLb: true,
  largestSystemChargeLb: true,
  roomArea: true,
  ceilingHeight: true,
  effectiveVolume: true,
  connectedVolume: true,
  ductedPlenumVolume: true,
  ductedSystem: true,
  occupantCount: true,
  providedEmergencyExhaustCfm: true,
  providedNormalExhaustCfm: true,
  maxLouverVelocityFpm: true,
});

const BLOCK_OPTIONS = knownOptionKeys<Ashrae15RefrigerantRclBlockSpec>({
  application: true,
  spaceName: true,
  systemName: true,
  basis: true,
  refrigerant: true,
  customRclLbPerKcf: true,
  safetyGroup: true,
  customLflLbPerKcf: true,
  a2lMdefLb: true,
  a2lLflFactor: true,
  occupancyClass: true,
  totalChargeLb: true,
  largestSystemChargeLb: true,
  roomArea: true,
  ceilingHeight: true,
  effectiveVolume: true,
  connectedVolume: true,
  ductedPlenumVolume: true,
  ductedSystem: true,
  occupantCount: true,
  providedEmergencyExhaustCfm: true,
  providedNormalExhaustCfm: true,
  maxLouverVelocityFpm: true,
  mark: true,
});

const BUILTIN_REFRIGERANTS = new Set([
  "r-410a",
  "r-134a",
  "r-407c",
  "r-513a",
  "r-514a",
  "r-123",
  "r-32",
  "r-454b",
  "r-1234ze(e)",
  "r-1233zd(e)",
]);

const VALID_APPLICATIONS = new Set<string>(["occupied_space", "machinery_room"]);
const VALID_OCCUPANCY_CLASSES = new Set<string>([
  "commercial",
  "institutional",
  "public_assembly",
  "residential",
  "industrial",
]);
const VALID_SAFETY_GROUPS = new Set<string>(["A1", "A2L", "A2", "A3", "B1", "B2L", "B2", "B3"]);

function areaSf(value: Measure | number, what: string, helper: string): number {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new ScriptRunError(`${helper}: ${what} must be a finite number in ft².`);
    return value;
  }
  if (typeof value !== "object" || value === null || value.kind !== "area") {
    throw new ScriptRunError(`${helper}: ${what} must be an area measure (e.g. units.of("area", 200, "ft2")) or a number in ft².`);
  }
  return Math.round(measureIn(value, "ft2") * 1e6) / 1e6;
}

function lengthFt(value: Measure | number, what: string, helper: string): number {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new ScriptRunError(`${helper}: ${what} must be a finite number in ft.`);
    return value;
  }
  if (typeof value !== "object" || value === null || value.kind !== "length") {
    throw new ScriptRunError(`${helper}: ${what} must be a length measure (e.g. units.ft(10)) or a number in ft.`);
  }
  return Math.round(measureIn(value, "ft") * 1e6) / 1e6;
}

function volumeFt3(value: Measure | number, what: string, helper: string): number {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new ScriptRunError(`${helper}: ${what} must be a finite number in ft³.`);
    return value;
  }
  if (typeof value !== "object" || value === null || value.kind !== "volume") {
    throw new ScriptRunError(`${helper}: ${what} must be a volume measure (e.g. units.of("volume", 1800, "ft3")) or a number in ft³.`);
  }
  return Math.round(measureIn(value, "ft3") * 1e6) / 1e6;
}

interface WireInputs {
  readonly application?: Ashrae15Application;
  readonly space_name?: string;
  readonly system_name?: string;
  readonly basis?: string;
  readonly refrigerant: string;
  readonly custom_rcl_lb_per_1000ft3?: number;
  readonly safety_group?: Ashrae34SafetyGroup;
  readonly custom_lfl_lb_per_1000ft3?: number;
  readonly a2l_mdef_lb?: number;
  readonly a2l_lfl_factor?: number;
  readonly occupancy_class?: Ashrae15OccupancyClass;
  readonly total_charge_lb?: number;
  readonly largest_system_charge_lb?: number;
  readonly room_area_sf?: number;
  readonly ceiling_height_ft?: number;
  readonly effective_volume_ft3?: number;
  readonly connected_volume_ft3?: number;
  readonly ducted_plenum_volume_ft3?: number;
  readonly ducted_system?: boolean;
  readonly occupant_count?: number;
  readonly provided_emergency_exhaust_cfm?: number;
  readonly provided_normal_exhaust_cfm?: number;
  readonly max_louver_velocity_fpm?: number;
}

function normalizeWireInputs(spec: Ashrae15RefrigerantRclSpec, helper: string): WireInputs {
  if (typeof spec.refrigerant !== "string" || spec.refrigerant.trim().length === 0) {
    throw new ScriptRunError(`${helper}: refrigerant must be a non-empty ASHRAE 34 designation (e.g. "R-410A", "R-454B", "R-514A").`);
  }
  return {
    ...(spec.application !== undefined ? { application: spec.application } : {}),
    ...(spec.spaceName !== undefined ? { space_name: spec.spaceName } : {}),
    ...(spec.systemName !== undefined ? { system_name: spec.systemName } : {}),
    ...(spec.basis !== undefined ? { basis: spec.basis } : {}),
    refrigerant: spec.refrigerant.trim(),
    ...(spec.customRclLbPerKcf !== undefined
      ? { custom_rcl_lb_per_1000ft3: spec.customRclLbPerKcf }
      : {}),
    ...(spec.safetyGroup !== undefined ? { safety_group: spec.safetyGroup } : {}),
    ...(spec.a2lMdefLb !== undefined ? { a2l_mdef_lb: spec.a2lMdefLb } : {}),
    ...(spec.a2lLflFactor !== undefined ? { a2l_lfl_factor: spec.a2lLflFactor } : {}),
    ...(spec.customLflLbPerKcf !== undefined
      ? { custom_lfl_lb_per_1000ft3: spec.customLflLbPerKcf }
      : {}),
    ...(spec.occupancyClass !== undefined ? { occupancy_class: spec.occupancyClass } : {}),
    ...(spec.totalChargeLb !== undefined ? { total_charge_lb: spec.totalChargeLb } : {}),
    ...(spec.largestSystemChargeLb !== undefined
      ? { largest_system_charge_lb: spec.largestSystemChargeLb }
      : {}),
    ...(spec.roomArea !== undefined ? { room_area_sf: areaSf(spec.roomArea, "roomArea", helper) } : {}),
    ...(spec.ceilingHeight !== undefined
      ? { ceiling_height_ft: lengthFt(spec.ceilingHeight, "ceilingHeight", helper) }
      : {}),
    ...(spec.effectiveVolume !== undefined
      ? { effective_volume_ft3: volumeFt3(spec.effectiveVolume, "effectiveVolume", helper) }
      : {}),
    ...(spec.connectedVolume !== undefined
      ? { connected_volume_ft3: volumeFt3(spec.connectedVolume, "connectedVolume", helper) }
      : {}),
    ...(spec.ductedPlenumVolume !== undefined
      ? { ducted_plenum_volume_ft3: volumeFt3(spec.ductedPlenumVolume, "ductedPlenumVolume", helper) }
      : {}),
    ...(spec.ductedSystem !== undefined ? { ducted_system: spec.ductedSystem } : {}),
    ...(spec.occupantCount !== undefined ? { occupant_count: spec.occupantCount } : {}),
    ...(spec.providedEmergencyExhaustCfm !== undefined
      ? { provided_emergency_exhaust_cfm: spec.providedEmergencyExhaustCfm }
      : {}),
    ...(spec.providedNormalExhaustCfm !== undefined
      ? { provided_normal_exhaust_cfm: spec.providedNormalExhaustCfm }
      : {}),
    ...(spec.maxLouverVelocityFpm !== undefined
      ? { max_louver_velocity_fpm: spec.maxLouverVelocityFpm }
      : {}),
  };
}

function validateBlockWireInputs(wire: WireInputs, helper: string): void {
  const application = wire.application ?? "occupied_space";
  if (!VALID_APPLICATIONS.has(application)) {
    throw new ScriptRunError(`${helper}: application must be "occupied_space" or "machinery_room".`);
  }
  if (wire.occupancy_class !== undefined && !VALID_OCCUPANCY_CLASSES.has(wire.occupancy_class)) {
    throw new ScriptRunError(`${helper}: occupancyClass must be one of commercial, institutional, public_assembly, residential, industrial.`);
  }
  if (wire.safety_group !== undefined && !VALID_SAFETY_GROUPS.has(wire.safety_group)) {
    throw new ScriptRunError(`${helper}: safetyGroup must be a valid ASHRAE 34 group (A1, A2L, A2, A3, B1, B2L, B2, B3).`);
  }
  const isBuiltin = BUILTIN_REFRIGERANTS.has(wire.refrigerant.toLowerCase());
  if (!isBuiltin && (wire.custom_rcl_lb_per_1000ft3 === undefined || wire.safety_group === undefined)) {
    throw new ScriptRunError(`${helper}: custom refrigerant "${wire.refrigerant}" requires both customRclLbPerKcf and safetyGroup.`);
  }
  if (wire.custom_rcl_lb_per_1000ft3 !== undefined && (!Number.isFinite(wire.custom_rcl_lb_per_1000ft3) || wire.custom_rcl_lb_per_1000ft3 <= 0)) {
    throw new ScriptRunError(`${helper}: customRclLbPerKcf must be positive.`);
  }
  if (wire.custom_lfl_lb_per_1000ft3 !== undefined && (!Number.isFinite(wire.custom_lfl_lb_per_1000ft3) || wire.custom_lfl_lb_per_1000ft3 <= 0)) {
    throw new ScriptRunError(`${helper}: customLflLbPerKcf must be positive.`);
  }
  const charge =
    application === "machinery_room"
      ? (wire.largest_system_charge_lb ?? wire.total_charge_lb)
      : (wire.total_charge_lb ?? wire.largest_system_charge_lb);
  if (charge === undefined || !Number.isFinite(charge) || charge <= 0) {
    throw new ScriptRunError(
      application === "machinery_room"
        ? `${helper}: largestSystemChargeLb must be a positive number (lb).`
        : `${helper}: totalChargeLb must be a positive number (lb).`,
    );
  }
  if (application === "machinery_room" && (wire.room_area_sf === undefined || !Number.isFinite(wire.room_area_sf) || wire.room_area_sf <= 0)) {
    throw new ScriptRunError(`${helper}: machinery_room mode requires positive roomArea (ft²).`);
  }
  const hasAreaHeight = wire.room_area_sf !== undefined && wire.ceiling_height_ft !== undefined;
  const hasVol = wire.effective_volume_ft3 !== undefined;
  if (!hasAreaHeight && !hasVol) {
    throw new ScriptRunError(`${helper}: provide roomArea + ceilingHeight or effectiveVolume.`);
  }
  if (wire.room_area_sf !== undefined && (!Number.isFinite(wire.room_area_sf) || wire.room_area_sf <= 0)) {
    throw new ScriptRunError(`${helper}: roomArea must be positive.`);
  }
  if (wire.ceiling_height_ft !== undefined && (!Number.isFinite(wire.ceiling_height_ft) || wire.ceiling_height_ft <= 0)) {
    throw new ScriptRunError(`${helper}: ceilingHeight must be positive.`);
  }
  if (wire.effective_volume_ft3 !== undefined && (!Number.isFinite(wire.effective_volume_ft3) || wire.effective_volume_ft3 <= 0)) {
    throw new ScriptRunError(`${helper}: effectiveVolume must be positive.`);
  }
  if (wire.connected_volume_ft3 !== undefined && (!Number.isFinite(wire.connected_volume_ft3) || wire.connected_volume_ft3 < 0)) {
    throw new ScriptRunError(`${helper}: connectedVolume must be >= 0.`);
  }
  if (wire.ducted_plenum_volume_ft3 !== undefined && (!Number.isFinite(wire.ducted_plenum_volume_ft3) || wire.ducted_plenum_volume_ft3 < 0)) {
    throw new ScriptRunError(`${helper}: ductedPlenumVolume must be >= 0.`);
  }
  if (wire.provided_emergency_exhaust_cfm !== undefined && (!Number.isFinite(wire.provided_emergency_exhaust_cfm) || wire.provided_emergency_exhaust_cfm <= 0)) {
    throw new ScriptRunError(`${helper}: providedEmergencyExhaustCfm must be positive.`);
  }
  if (wire.provided_normal_exhaust_cfm !== undefined && (!Number.isFinite(wire.provided_normal_exhaust_cfm) || wire.provided_normal_exhaust_cfm <= 0)) {
    throw new ScriptRunError(`${helper}: providedNormalExhaustCfm must be positive.`);
  }
  if (wire.max_louver_velocity_fpm !== undefined && (!Number.isFinite(wire.max_louver_velocity_fpm) || wire.max_louver_velocity_fpm <= 0)) {
    throw new ScriptRunError(`${helper}: maxLouverVelocityFpm must be positive.`);
  }
}

/**
 * `mechanical.ashrae15RefrigerantRcl`: runs `mech.ashrae15_refrigerant_rcl`
 * (ASHRAE Standard 15-2022 & ASHRAE Standard 34-2022 VRF/DX occupied-space RCL
 * / A2L EDVC check and chiller machinery room emergency exhaust sizing).
 * Edits nothing.
 */
export function ashrae15RefrigerantRcl(
  ctx: ScriptContext,
  spec: Ashrae15RefrigerantRclSpec,
): RunResult {
  const helper = "mechanical.ashrae15RefrigerantRcl";
  assertKnownOptions(spec, SPEC_OPTIONS, helper);
  const inputs = normalizeWireInputs(spec, helper);
  return ctx.calc({
    calc: ASHRAE15_REFRIGERANT_RCL_CALC_ID,
    inputs,
  });
}

/**
 * `mechanical.ashrae15RefrigerantRclBlock`: builds a live ASHRAE 15 / 34
 * refrigerant RCL & machinery room ventilation calculation sheet block payload
 * (`{ template: "mech.ashrae15_refrigerant_rcl", options }`) for
 * `documents.placeCalcBlock`.
 */
export function ashrae15RefrigerantRclBlock(
  spec: Ashrae15RefrigerantRclBlockSpec,
): Ashrae15RefrigerantRclBlock {
  const helper = "mechanical.ashrae15RefrigerantRclBlock";
  assertKnownOptions(spec, BLOCK_OPTIONS, helper);
  const wire = normalizeWireInputs(spec, helper);
  validateBlockWireInputs(wire, helper);
  const options: Record<string, string | number | boolean> = {
    refrigerant: wire.refrigerant,
    ...(wire.application !== undefined ? { application: wire.application } : {}),
    ...(wire.space_name !== undefined ? { space_name: wire.space_name } : {}),
    ...(wire.system_name !== undefined ? { system_name: wire.system_name } : {}),
    ...(wire.basis !== undefined ? { basis: wire.basis } : {}),
    ...(wire.custom_rcl_lb_per_1000ft3 !== undefined
      ? { custom_rcl_lb_per_1000ft3: wire.custom_rcl_lb_per_1000ft3 }
      : {}),
    ...(wire.safety_group !== undefined ? { safety_group: wire.safety_group } : {}),
    ...(wire.a2l_mdef_lb !== undefined ? { a2l_mdef_lb: wire.a2l_mdef_lb } : {}),
    ...(wire.a2l_lfl_factor !== undefined ? { a2l_lfl_factor: wire.a2l_lfl_factor } : {}),
    ...(wire.custom_lfl_lb_per_1000ft3 !== undefined
      ? { custom_lfl_lb_per_1000ft3: wire.custom_lfl_lb_per_1000ft3 }
      : {}),
    ...(wire.occupancy_class !== undefined ? { occupancy_class: wire.occupancy_class } : {}),
    ...(wire.total_charge_lb !== undefined ? { total_charge_lb: wire.total_charge_lb } : {}),
    ...(wire.largest_system_charge_lb !== undefined
      ? { largest_system_charge_lb: wire.largest_system_charge_lb }
      : {}),
    ...(wire.room_area_sf !== undefined ? { room_area_sf: wire.room_area_sf } : {}),
    ...(wire.ceiling_height_ft !== undefined ? { ceiling_height_ft: wire.ceiling_height_ft } : {}),
    ...(wire.effective_volume_ft3 !== undefined
      ? { effective_volume_ft3: wire.effective_volume_ft3 }
      : {}),
    ...(wire.connected_volume_ft3 !== undefined
      ? { connected_volume_ft3: wire.connected_volume_ft3 }
      : {}),
    ...(wire.ducted_plenum_volume_ft3 !== undefined
      ? { ducted_plenum_volume_ft3: wire.ducted_plenum_volume_ft3 }
      : {}),
    ...(wire.ducted_system !== undefined ? { ducted_system: wire.ducted_system } : {}),
    ...(wire.occupant_count !== undefined ? { occupant_count: wire.occupant_count } : {}),
    ...(wire.provided_emergency_exhaust_cfm !== undefined
      ? { provided_emergency_exhaust_cfm: wire.provided_emergency_exhaust_cfm }
      : {}),
    ...(wire.provided_normal_exhaust_cfm !== undefined
      ? { provided_normal_exhaust_cfm: wire.provided_normal_exhaust_cfm }
      : {}),
    ...(wire.max_louver_velocity_fpm !== undefined
      ? { max_louver_velocity_fpm: wire.max_louver_velocity_fpm }
      : {}),
    ...(spec.mark !== undefined ? { mark: spec.mark } : {}),
  };
  return { template: ASHRAE15_REFRIGERANT_RCL_CALC_ID, options };
}
