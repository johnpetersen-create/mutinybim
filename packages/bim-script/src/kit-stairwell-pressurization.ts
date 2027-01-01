// SPDX-License-Identifier: Apache-2.0
import type { RunResult } from "@permitzip/bim-calc";
import { measureIn, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

/**
 * `mechanical.stairwellPressurization` and `mechanical.stairwellPressurizationBlock`:
 * NFPA 92-2024 / IBC 2021 §909.20 / ASHRAE Handbook of Smoke Control Engineering
 * stairwell pressurization, stack-effect gradient, door opening force, and
 * barometric relief damper calculator and live calculation sheet block helper.
 *
 * Keeps `@permitzip/bim-script` free of Mechanical pack imports by invoking
 * the registered `mech.stairwell_pressurization_nfpa92` calc and emitting flat
 * sheet options compatible with `CALC_SHEET_POINT`.
 */

export const STAIRWELL_PRESSURIZATION_CALC_ID = "mech.stairwell_pressurization_nfpa92" as const;

/** ASHRAE Smoke Control Table 4.1 stairwell enclosure wall tightness class. */
export type StairwellWallLeakageClass = "tight" | "average" | "loose";

const WALL_LEAKAGE_RATIOS: Readonly<Record<StairwellWallLeakageClass, number>> = {
  tight: 0.00011,
  average: 0.00035,
  loose: 0.0012,
};

/** Inputs for `mechanical.stairwellPressurization` (NFPA 92-2024 / IBC 2021 §909.20). */
export interface StairwellPressurizationSpec {
  /** Optional stairwell identifier for reporting (e.g. `"Stair A"`). */
  readonly stairName?: string;
  /** Optional design climate, building, or adopted code basis note. */
  readonly basis?: string;
  /** Number of stories served by the pressurized stairwell shaft (integer `2..80`). */
  readonly stories: number;
  /** Typical floor-to-floor height: length `Measure` (e.g. `units.ft(12)`) or finite number in ft (default `12`). */
  readonly floorToFloor?: Measure | number;
  /** Whether the building is fully sprinklered (default `true`; sets NFPA 92 Table 4.4.2.1.1 min `0.05` vs `0.10 in. w.g.`). */
  readonly sprinklered?: boolean;
  /** Number of stairwell doors per floor (integer `1..4`, default `1`). */
  readonly stairDoorsPerFloor?: number;
  /** Door leaf width: length `Measure` (e.g. `units.in(36)`) or finite number in inches (default `36`). */
  readonly doorWidth?: Measure | number;
  /** Door leaf height: length `Measure` (e.g. `units.in(84)`) or finite number in inches (default `84`). */
  readonly doorHeight?: Measure | number;
  /** Door closer opening force F_dc in lbf (`5..20`, default `12`). */
  readonly doorCloserForceLbf?: number;
  /** Distance from handle/pull bar to latch edge: length `Measure` (e.g. `units.in(3)`) or finite number in inches (default `3`). */
  readonly doorHandleSetback?: Measure | number;
  /** Average closed-door perimeter and bottom crack gap: length `Measure` (e.g. `units.in(0.125)`) or finite number in inches (default `0.125`). */
  readonly crackGap?: Measure | number;
  /** ASHRAE Table 4.1 wall tightness class (`"tight"` 0.00011, `"average"` 0.00035, `"loose"` 0.0012). */
  readonly wallLeakageClass?: StairwellWallLeakageClass;
  /** Explicit shaft wall leakage area ratio A_leak/A_wall (`0..0.01`, default `0.00035`). */
  readonly wallLeakageRatio?: number;
  /** Stairwell enclosure wall perimeter per floor: length `Measure` (e.g. `units.ft(44)`) or finite number in ft (default `44`). */
  readonly stairWallPerimeter?: Measure | number;
  /** Simultaneously open stairwell doors (`0..6`, default `1` exterior exit door). */
  readonly openDoorsCount?: number;
  /** Outdoor design dry-bulb temperature: temperature `Measure` or finite number in °F (default `15`). */
  readonly outdoorTemp?: Measure | number;
  /** Indoor / stairwell air temperature: temperature `Measure` or finite number in °F (default `70`). */
  readonly indoorTemp?: Measure | number;
  /** Minimum design pressure difference in `in. w.g.` (defaults to `0.05` sprinklered / `0.10` unsprinklered). */
  readonly targetMinDpInWc?: number;
  /** Choose "ibc_stair" for the sprinklered IBC §909.20.5 stair alternative. Default "nfpa92_barrier". */
  readonly pressureBasis?: "nfpa92_barrier" | "ibc_stair";
  /** Maximum allowable door opening force F_max in lbf (`15..50`, default `30` per IBC §1010.1.3). */
  readonly maxDoorForceLbf?: number;
  /** Optional provided pressurization fan supply airflow in CFM to verify against required supply. */
  readonly providedSupplyCfm?: number;
  /** Whether balanced multiple supply injection points (every 3 floors) are provided (default `false`). */
  readonly multipleInjection?: boolean;
  /** Minimum average air velocity through open door(s) in fpm (`50..600`, default `200`). */
  readonly openDoorVelocityMinFpm?: number;
  /** ASHRAE duct-leakage & tolerance airflow safety factor in `%` (`0..50`, default `15`). */
  readonly safetyFactorPct?: number;
}

/** Inputs for `mechanical.stairwellPressurizationBlock`: same as `StairwellPressurizationSpec` plus optional sheet title `mark`. */
export interface StairwellPressurizationBlockSpec extends StairwellPressurizationSpec {
  /** Optional short stairwell mark appended to the calculation sheet block title (e.g. `"STAIR A"`). */
  readonly mark?: string;
}

/** Live calculation sheet block payload ready for `documents.placeCalcBlock`. */
export interface StairwellPressurizationBlock {
  readonly template: "mech.stairwell_pressurization_nfpa92";
  readonly options: Readonly<Record<string, string | number | boolean>>;
}

const SPEC_OPTIONS = knownOptionKeys<StairwellPressurizationSpec>({
  stairName: true,
  basis: true,
  stories: true,
  floorToFloor: true,
  sprinklered: true,
  stairDoorsPerFloor: true,
  doorWidth: true,
  doorHeight: true,
  doorCloserForceLbf: true,
  doorHandleSetback: true,
  crackGap: true,
  wallLeakageClass: true,
  wallLeakageRatio: true,
  stairWallPerimeter: true,
  openDoorsCount: true,
  outdoorTemp: true,
  indoorTemp: true,
  targetMinDpInWc: true,
  pressureBasis: true,
  maxDoorForceLbf: true,
  providedSupplyCfm: true,
  multipleInjection: true,
  openDoorVelocityMinFpm: true,
  safetyFactorPct: true,
});

const BLOCK_OPTIONS = knownOptionKeys<StairwellPressurizationBlockSpec>({
  stairName: true,
  basis: true,
  stories: true,
  floorToFloor: true,
  sprinklered: true,
  stairDoorsPerFloor: true,
  doorWidth: true,
  doorHeight: true,
  doorCloserForceLbf: true,
  doorHandleSetback: true,
  crackGap: true,
  wallLeakageClass: true,
  wallLeakageRatio: true,
  stairWallPerimeter: true,
  openDoorsCount: true,
  outdoorTemp: true,
  indoorTemp: true,
  targetMinDpInWc: true,
  pressureBasis: true,
  maxDoorForceLbf: true,
  providedSupplyCfm: true,
  multipleInjection: true,
  openDoorVelocityMinFpm: true,
  safetyFactorPct: true,
  mark: true,
});

function lengthInUnit(value: Measure | number, unit: "ft" | "in", what: string, helper: string): number {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new ScriptRunError(`${helper}: ${what} must be a finite number in ${unit}.`);
    return value;
  }
  if (typeof value !== "object" || value === null || value.kind !== "length") {
    throw new ScriptRunError(`${helper}: ${what} must be a length measure (e.g. units.${unit}(...)) or a finite number in ${unit}.`);
  }
  return Math.round(measureIn(value, unit) * 1e6) / 1e6;
}

function tempF(value: Measure | number, what: string, helper: string): number {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new ScriptRunError(`${helper}: ${what} must be a finite number in °F.`);
    return value;
  }
  if (typeof value !== "object" || value === null || value.kind !== "temperature") {
    throw new ScriptRunError(`${helper}: ${what} must be a temperature measure (e.g. units.of("temperature", 15, "degF")) or a finite number in °F.`);
  }
  return Math.round(measureIn(value, "degF") * 1e6) / 1e6;
}

interface WireInputs {
  readonly stair_name?: string;
  readonly basis?: string;
  readonly stories: number;
  readonly floor_to_floor_ft?: number;
  readonly sprinklered?: boolean;
  readonly stair_doors_per_floor?: number;
  readonly door_width_in?: number;
  readonly door_height_in?: number;
  readonly door_closer_force_lbf?: number;
  readonly door_handle_setback_in?: number;
  readonly crack_gap_in?: number;
  readonly wall_leakage_class?: StairwellWallLeakageClass;
  readonly wall_leakage_ratio?: number;
  readonly stair_wall_perimeter_ft?: number;
  readonly open_doors_count?: number;
  readonly outdoor_temp_f?: number;
  readonly indoor_temp_f?: number;
  readonly pressure_basis?: "nfpa92_barrier" | "ibc_stair";
  readonly target_min_dp_inwc?: number;
  readonly max_door_force_lbf?: number;
  readonly provided_supply_cfm?: number;
  readonly multiple_injection?: boolean;
  readonly open_door_velocity_min_fpm?: number;
  readonly safety_factor_pct?: number;
}

function normalizeWireInputs(spec: StairwellPressurizationSpec, helper: string): WireInputs {
  return {
    ...(spec.stairName !== undefined ? { stair_name: spec.stairName } : {}),
    ...(spec.basis !== undefined ? { basis: spec.basis } : {}),
    stories: spec.stories,
    ...(spec.floorToFloor !== undefined ? { floor_to_floor_ft: lengthInUnit(spec.floorToFloor, "ft", "floorToFloor", helper) } : {}),
    ...(spec.pressureBasis !== undefined ? { pressure_basis: spec.pressureBasis } : {}),
    ...(spec.sprinklered !== undefined ? { sprinklered: spec.sprinklered } : {}),
    ...(spec.stairDoorsPerFloor !== undefined ? { stair_doors_per_floor: spec.stairDoorsPerFloor } : {}),
    ...(spec.doorWidth !== undefined ? { door_width_in: lengthInUnit(spec.doorWidth, "in", "doorWidth", helper) } : {}),
    ...(spec.doorHeight !== undefined ? { door_height_in: lengthInUnit(spec.doorHeight, "in", "doorHeight", helper) } : {}),
    ...(spec.doorCloserForceLbf !== undefined ? { door_closer_force_lbf: spec.doorCloserForceLbf } : {}),
    ...(spec.doorHandleSetback !== undefined ? { door_handle_setback_in: lengthInUnit(spec.doorHandleSetback, "in", "doorHandleSetback", helper) } : {}),
    ...(spec.crackGap !== undefined ? { crack_gap_in: lengthInUnit(spec.crackGap, "in", "crackGap", helper) } : {}),
    ...(spec.wallLeakageClass !== undefined ? { wall_leakage_class: spec.wallLeakageClass } : {}),
    ...(spec.wallLeakageRatio !== undefined ? { wall_leakage_ratio: spec.wallLeakageRatio } : {}),
    ...(spec.stairWallPerimeter !== undefined ? { stair_wall_perimeter_ft: lengthInUnit(spec.stairWallPerimeter, "ft", "stairWallPerimeter", helper) } : {}),
    ...(spec.openDoorsCount !== undefined ? { open_doors_count: spec.openDoorsCount } : {}),
    ...(spec.outdoorTemp !== undefined ? { outdoor_temp_f: tempF(spec.outdoorTemp, "outdoorTemp", helper) } : {}),
    ...(spec.indoorTemp !== undefined ? { indoor_temp_f: tempF(spec.indoorTemp, "indoorTemp", helper) } : {}),
    ...(spec.targetMinDpInWc !== undefined ? { target_min_dp_inwc: spec.targetMinDpInWc } : {}),
    ...(spec.maxDoorForceLbf !== undefined ? { max_door_force_lbf: spec.maxDoorForceLbf } : {}),
    ...(spec.providedSupplyCfm !== undefined ? { provided_supply_cfm: spec.providedSupplyCfm } : {}),
    ...(spec.multipleInjection !== undefined ? { multiple_injection: spec.multipleInjection } : {}),
    ...(spec.openDoorVelocityMinFpm !== undefined ? { open_door_velocity_min_fpm: spec.openDoorVelocityMinFpm } : {}),
    ...(spec.safetyFactorPct !== undefined ? { safety_factor_pct: spec.safetyFactorPct } : {}),
  };
}

function validateBlockWireInputs(wire: WireInputs, helper: string): void {
  if (!Number.isInteger(wire.stories) || wire.stories < 2 || wire.stories > 80) {
    throw new ScriptRunError(`${helper}: stories must be an integer between 2 and 80.`);
  }
  const f2f = wire.floor_to_floor_ft ?? 12;
  if (!Number.isFinite(f2f) || f2f < 7 || f2f > 40) {
    throw new ScriptRunError(`${helper}: floorToFloor must be between 7 ft and 40 ft.`);
  }
  const dw = wire.door_width_in ?? 36;
  if (!Number.isFinite(dw) || dw < 24 || dw > 60) {
    throw new ScriptRunError(`${helper}: doorWidth must be between 24 in and 60 in.`);
  }
  const dh = wire.door_height_in ?? 84;
  if (!Number.isFinite(dh) || dh < 72 || dh > 120) {
    throw new ScriptRunError(`${helper}: doorHeight must be between 72 in and 120 in.`);
  }
  const fdc = wire.door_closer_force_lbf ?? 12;
  if (!Number.isFinite(fdc) || fdc < 5 || fdc > 20) {
    throw new ScriptRunError(`${helper}: doorCloserForceLbf must be between 5 and 20 lbf.`);
  }
  const fMax = wire.max_door_force_lbf ?? 30;
  if (!Number.isFinite(fMax) || fMax < 15 || fMax > 50 || fMax <= fdc) {
    throw new ScriptRunError(`${helper}: maxDoorForceLbf must be between 15 and 50 lbf and greater than doorCloserForceLbf.`);
  }
  const setback = wire.door_handle_setback_in ?? 3;
  if (!Number.isFinite(setback) || setback < 1 || setback > 8 || setback >= dw) {
    throw new ScriptRunError(`${helper}: doorHandleSetback must be between 1 in and 8 in and less than doorWidth.`);
  }
  if (wire.wall_leakage_class !== undefined && !(wire.wall_leakage_class in WALL_LEAKAGE_RATIOS)) {
    throw new ScriptRunError(`${helper}: wallLeakageClass must be "tight", "average", or "loose".`);
  }
  if (wire.wall_leakage_class !== undefined && wire.wall_leakage_ratio !== undefined) {
    const expected = WALL_LEAKAGE_RATIOS[wire.wall_leakage_class];
    if (Math.abs(wire.wall_leakage_ratio - expected) / expected > 0.01) {
      throw new ScriptRunError(`${helper}: wallLeakageClass ("${wire.wall_leakage_class}") conflicts with wallLeakageRatio (${wire.wall_leakage_ratio}).`);
    }
  }
  if (wire.provided_supply_cfm !== undefined && (!Number.isFinite(wire.provided_supply_cfm) || wire.provided_supply_cfm <= 0)) {
    throw new ScriptRunError(`${helper}: providedSupplyCfm must be positive.`);
  }
}

/**
 * `mechanical.stairwellPressurization`: runs `mech.stairwell_pressurization_nfpa92`
 * (NFPA 92-2024 / IBC 2021 §909.20 stairwell pressurization airflow, stack effect,
 * door opening force, and barometric relief damper sizing). Edits nothing.
 */
export function stairwellPressurization(ctx: ScriptContext, spec: StairwellPressurizationSpec): RunResult {
  const helper = "mechanical.stairwellPressurization";
  assertKnownOptions(spec, SPEC_OPTIONS, helper);
  const inputs = normalizeWireInputs(spec, helper);
  return ctx.calc({
    calc: STAIRWELL_PRESSURIZATION_CALC_ID,
    inputs,
  });
}

/**
 * `mechanical.stairwellPressurizationBlock`: builds a live calculation sheet
 * block payload (`{ template: "mech.stairwell_pressurization_nfpa92", options }`)
 * for `documents.placeCalcBlock`.
 */
export function stairwellPressurizationBlock(spec: StairwellPressurizationBlockSpec): StairwellPressurizationBlock {
  const helper = "mechanical.stairwellPressurizationBlock";
  assertKnownOptions(spec, BLOCK_OPTIONS, helper);
  const wire = normalizeWireInputs(spec, helper);
  validateBlockWireInputs(wire, helper);
  const options: Record<string, string | number | boolean> = {
    stories: wire.stories,
    ...(wire.stair_name !== undefined ? { stair_name: wire.stair_name } : {}),
    ...(wire.basis !== undefined ? { basis: wire.basis } : {}),
    ...(wire.floor_to_floor_ft !== undefined ? { floor_to_floor_ft: wire.floor_to_floor_ft } : {}),
    ...(wire.pressure_basis !== undefined ? { pressure_basis: wire.pressure_basis } : {}),
    ...(wire.sprinklered !== undefined ? { sprinklered: wire.sprinklered } : {}),
    ...(wire.stair_doors_per_floor !== undefined ? { stair_doors_per_floor: wire.stair_doors_per_floor } : {}),
    ...(wire.door_width_in !== undefined ? { door_width_in: wire.door_width_in } : {}),
    ...(wire.door_height_in !== undefined ? { door_height_in: wire.door_height_in } : {}),
    ...(wire.door_closer_force_lbf !== undefined ? { door_closer_force_lbf: wire.door_closer_force_lbf } : {}),
    ...(wire.door_handle_setback_in !== undefined ? { door_handle_setback_in: wire.door_handle_setback_in } : {}),
    ...(wire.crack_gap_in !== undefined ? { crack_gap_in: wire.crack_gap_in } : {}),
    ...(wire.wall_leakage_class !== undefined ? { wall_leakage_class: wire.wall_leakage_class } : {}),
    ...(wire.wall_leakage_ratio !== undefined ? { wall_leakage_ratio: wire.wall_leakage_ratio } : {}),
    ...(wire.stair_wall_perimeter_ft !== undefined ? { stair_wall_perimeter_ft: wire.stair_wall_perimeter_ft } : {}),
    ...(wire.open_doors_count !== undefined ? { open_doors_count: wire.open_doors_count } : {}),
    ...(wire.outdoor_temp_f !== undefined ? { outdoor_temp_f: wire.outdoor_temp_f } : {}),
    ...(wire.indoor_temp_f !== undefined ? { indoor_temp_f: wire.indoor_temp_f } : {}),
    ...(wire.target_min_dp_inwc !== undefined ? { target_min_dp_inwc: wire.target_min_dp_inwc } : {}),
    ...(wire.max_door_force_lbf !== undefined ? { max_door_force_lbf: wire.max_door_force_lbf } : {}),
    ...(wire.provided_supply_cfm !== undefined ? { provided_supply_cfm: wire.provided_supply_cfm } : {}),
    ...(wire.multiple_injection !== undefined ? { multiple_injection: wire.multiple_injection } : {}),
    ...(wire.open_door_velocity_min_fpm !== undefined ? { open_door_velocity_min_fpm: wire.open_door_velocity_min_fpm } : {}),
    ...(wire.safety_factor_pct !== undefined ? { safety_factor_pct: wire.safety_factor_pct } : {}),
    ...(spec.mark !== undefined ? { mark: spec.mark } : {}),
  };
  return { template: STAIRWELL_PRESSURIZATION_CALC_ID, options };
}
