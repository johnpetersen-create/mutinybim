// SPDX-License-Identifier: Apache-2.0
import type { RunResult } from "@permitzip/bim-calc";
import { measureIn, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

/**
 * `mechanical.cleanroomIso14644` and `mechanical.cleanroomIso14644Block`:
 * ISO 14644-1 / IEST-RP-CC012 / ASHRAE Handbook—HVAC Applications Ch. 19
 * cleanroom air changes (ACH), HEPA/ULPA fan filter unit (FFU) ceiling
 * coverage, door-crack pressurization exfiltration, makeup air balance, and
 * ISO 14644-3 100:1 particle recovery time calculator and live sheet block.
 *
 * Keeps `@permitzip/bim-script` free of Mechanical pack imports by invoking
 * the registered `mech.cleanroom_iso14644` calc and emitting flat sheet
 * options compatible with `CALC_SHEET_POINT` (`mech.cleanroom_iso14644`).
 */

export const CLEANROOM_ISO14644_CALC_ID = "mech.cleanroom_iso14644" as const;

/** Supported ISO 14644-1 cleanroom classes for `mechanical.cleanroomIso14644`. */
export type CleanroomIsoClass = 5 | 6 | 7 | 8;

/** Inputs for `mechanical.cleanroomIso14644` (ISO 14644-1 / IEST-RP-CC012 / ASHRAE Ch. 19). */
export interface CleanroomIso14644Spec {
  /** Optional cleanroom suite or bay name for reporting. */
  readonly roomName?: string;
  /** Optional project design basis note. */
  readonly basis?: string;
  /** ISO 14644-1 cleanroom classification (`5`, `6`, `7`, or `8`). */
  readonly isoClass: CleanroomIsoClass;
  /** Cleanroom floor area: an area `Measure` (e.g. `units.of("area", 1200, "ft2")`) or finite number in ft². */
  readonly floorArea: Measure | number;
  /** Cleanroom ceiling height: a length `Measure` (e.g. `units.ft(10)`) or finite number in ft. */
  readonly ceilingHeight: Measure | number;
  /** Optional design target air change rate override (ACH). Defaults to ISO class design midpoint (300 / 150 / 60 / 20). */
  readonly targetAch?: number;
  /** Continuous process, hood, or BSC exhaust airflow: a `flow_air` `Measure` or finite number in cfm (default `0`). */
  readonly processExhaust?: Measure | number;
  /** Design cleanroom occupant count (default `4`). */
  readonly occupants?: number;
  /** Minimum outdoor ventilation airflow per person: a `flow_air` `Measure` or finite number in cfm/person (default `20`). */
  readonly oaPerPerson?: Measure | number;
  /** Target positive cascade pressure differential: a `pressure` `Measure` (e.g. `units.of("pressure", 12.5, "Pa")`) or finite number in in. w.g. (default `0.05` in. w.g.). */
  readonly targetPressureDiff?: Measure | number;
  /** Number of single personnel doors on the pressurized boundary (default `1`; 20 ft perimeter each when `doorPerimeterCrack` is omitted). */
  readonly doorCount?: number;
  /** Total door perimeter crack length: a length `Measure` or finite number in ft (overrides `doorCount × 20 ft`). */
  readonly doorPerimeterCrack?: Measure | number;
  /** Effective door perimeter crack width: a length `Measure` (e.g. `units.in(0.125)`) or finite number in inches (default `0.125` in.). */
  readonly doorCrackWidth?: Measure | number;
  /** Design HEPA/ULPA FFU filter face velocity: a `velocity` `Measure` or finite number in fpm (default `90` fpm). */
  readonly filterFaceVelocity?: Measure | number;
  /** Nominal face area of one FFU module: an area `Measure` or finite number in ft² (default `8.0` ft² for 2×4 ft FFU). */
  readonly ffuModuleArea?: Measure | number;
  /** Optional provided supply airflow: a `flow_air` `Measure` or finite number in cfm to check actual ACH and face velocity. */
  readonly providedSupply?: Measure | number;
  /** Optional provided HEPA/ULPA FFU count to check actual ceiling coverage and filter face velocity. */
  readonly providedFfuCount?: number;
  /** Optional provided outdoor makeup air (MUA): a `flow_air` `Measure` or finite number in cfm to check pressurization adequacy. */
  readonly providedMakeupAir?: Measure | number;
}

/** Inputs for `mechanical.cleanroomIso14644Block`: same as `CleanroomIso14644Spec` plus optional sheet title `mark`. */
export interface CleanroomIso14644BlockSpec extends CleanroomIso14644Spec {
  /** Optional short cleanroom mark appended to the calculation sheet block title (e.g. `"CR-701"`). */
  readonly mark?: string;
}

/** Live calculation sheet block payload ready for `documents.placeCalcBlock`. */
export interface CleanroomIso14644Block {
  readonly template: "mech.cleanroom_iso14644";
  readonly options: Readonly<Record<string, string | number>>;
}

const SPEC_OPTIONS = knownOptionKeys<CleanroomIso14644Spec>({
  roomName: true,
  basis: true,
  isoClass: true,
  floorArea: true,
  ceilingHeight: true,
  targetAch: true,
  processExhaust: true,
  occupants: true,
  oaPerPerson: true,
  targetPressureDiff: true,
  doorCount: true,
  doorPerimeterCrack: true,
  doorCrackWidth: true,
  filterFaceVelocity: true,
  ffuModuleArea: true,
  providedSupply: true,
  providedFfuCount: true,
  providedMakeupAir: true,
});

const BLOCK_OPTIONS = knownOptionKeys<CleanroomIso14644BlockSpec>({
  roomName: true,
  basis: true,
  isoClass: true,
  floorArea: true,
  ceilingHeight: true,
  targetAch: true,
  processExhaust: true,
  occupants: true,
  oaPerPerson: true,
  targetPressureDiff: true,
  doorCount: true,
  doorPerimeterCrack: true,
  doorCrackWidth: true,
  filterFaceVelocity: true,
  ffuModuleArea: true,
  providedSupply: true,
  providedFfuCount: true,
  providedMakeupAir: true,
  mark: true,
});

function round6(v: number): number {
  return Math.round(v * 1e6) / 1e6;
}

function areaSf(value: Measure | number, what: string, helper: string): number {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new ScriptRunError(`${helper}: ${what} must be a finite number in ft².`);
    return value;
  }
  if (typeof value !== "object" || value === null || value.kind !== "area") {
    throw new ScriptRunError(`${helper}: ${what} must be an area measure (e.g. units.of("area", 1200, "ft2")) or a number in ft².`);
  }
  return round6(measureIn(value, "ft2"));
}

function lengthFt(value: Measure | number, what: string, helper: string): number {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new ScriptRunError(`${helper}: ${what} must be a finite number in ft.`);
    return value;
  }
  if (typeof value !== "object" || value === null || value.kind !== "length") {
    throw new ScriptRunError(`${helper}: ${what} must be a length measure (e.g. units.ft(10)) or a number in ft.`);
  }
  return round6(measureIn(value, "ft"));
}

function lengthIn(value: Measure | number, what: string, helper: string): number {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new ScriptRunError(`${helper}: ${what} must be a finite number in inches.`);
    return value;
  }
  if (typeof value !== "object" || value === null || value.kind !== "length") {
    throw new ScriptRunError(`${helper}: ${what} must be a length measure (e.g. units.in(0.125)) or a number in inches.`);
  }
  return round6(measureIn(value, "in"));
}

function airflowCfm(value: Measure | number, what: string, helper: string): number {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new ScriptRunError(`${helper}: ${what} must be a finite number in cfm.`);
    return value;
  }
  if (typeof value !== "object" || value === null || value.kind !== "flow_air") {
    throw new ScriptRunError(`${helper}: ${what} must be an airflow measure (e.g. units.of("flow_air", 500, "cfm")) or a number in cfm.`);
  }
  return round6(measureIn(value, "cfm"));
}

function pressureInwc(value: Measure | number, what: string, helper: string): number {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new ScriptRunError(`${helper}: ${what} must be a finite number in in. w.g.`);
    return value;
  }
  if (typeof value !== "object" || value === null || value.kind !== "pressure") {
    throw new ScriptRunError(`${helper}: ${what} must be a pressure measure (e.g. units.of("pressure", 12.5, "Pa")) or a number in in. w.g.`);
  }
  return round6(measureIn(value, "in_wc"));
}

function velocityFpm(value: Measure | number, what: string, helper: string): number {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new ScriptRunError(`${helper}: ${what} must be a finite number in fpm.`);
    return value;
  }
  if (typeof value !== "object" || value === null || value.kind !== "velocity") {
    throw new ScriptRunError(`${helper}: ${what} must be a velocity measure (e.g. units.of("velocity", 90, "ft/min")) or a number in fpm.`);
  }
  return round6(measureIn(value, "ft/min"));
}

interface WireInputs {
  readonly room_name?: string;
  readonly basis?: string;
  readonly iso_class: CleanroomIsoClass;
  readonly floor_area_sf: number;
  readonly ceiling_height_ft: number;
  readonly target_ach?: number;
  readonly process_exhaust_cfm?: number;
  readonly occupants?: number;
  readonly oa_per_person_cfm?: number;
  readonly target_pressure_diff_inwc?: number;
  readonly door_count?: number;
  readonly door_perimeter_crack_ft?: number;
  readonly door_crack_width_in?: number;
  readonly filter_face_velocity_fpm?: number;
  readonly ffu_module_area_sf?: number;
  readonly provided_supply_cfm?: number;
  readonly provided_ffu_count?: number;
  readonly provided_makeup_air_cfm?: number;
}

function normalizeWireInputs(spec: CleanroomIso14644Spec, helper: string): WireInputs {
  return {
    ...(spec.roomName !== undefined ? { room_name: spec.roomName } : {}),
    ...(spec.basis !== undefined ? { basis: spec.basis } : {}),
    iso_class: spec.isoClass,
    floor_area_sf: areaSf(spec.floorArea, "floorArea", helper),
    ceiling_height_ft: lengthFt(spec.ceilingHeight, "ceilingHeight", helper),
    ...(spec.targetAch !== undefined ? { target_ach: spec.targetAch } : {}),
    ...(spec.processExhaust !== undefined ? { process_exhaust_cfm: airflowCfm(spec.processExhaust, "processExhaust", helper) } : {}),
    ...(spec.occupants !== undefined ? { occupants: spec.occupants } : {}),
    ...(spec.oaPerPerson !== undefined ? { oa_per_person_cfm: airflowCfm(spec.oaPerPerson, "oaPerPerson", helper) } : {}),
    ...(spec.targetPressureDiff !== undefined
      ? { target_pressure_diff_inwc: pressureInwc(spec.targetPressureDiff, "targetPressureDiff", helper) }
      : {}),
    ...(spec.doorCount !== undefined ? { door_count: spec.doorCount } : {}),
    ...(spec.doorPerimeterCrack !== undefined
      ? { door_perimeter_crack_ft: lengthFt(spec.doorPerimeterCrack, "doorPerimeterCrack", helper) }
      : {}),
    ...(spec.doorCrackWidth !== undefined
      ? { door_crack_width_in: lengthIn(spec.doorCrackWidth, "doorCrackWidth", helper) }
      : {}),
    ...(spec.filterFaceVelocity !== undefined
      ? { filter_face_velocity_fpm: velocityFpm(spec.filterFaceVelocity, "filterFaceVelocity", helper) }
      : {}),
    ...(spec.ffuModuleArea !== undefined
      ? { ffu_module_area_sf: areaSf(spec.ffuModuleArea, "ffuModuleArea", helper) }
      : {}),
    ...(spec.providedSupply !== undefined
      ? { provided_supply_cfm: airflowCfm(spec.providedSupply, "providedSupply", helper) }
      : {}),
    ...(spec.providedFfuCount !== undefined ? { provided_ffu_count: spec.providedFfuCount } : {}),
    ...(spec.providedMakeupAir !== undefined
      ? { provided_makeup_air_cfm: airflowCfm(spec.providedMakeupAir, "providedMakeupAir", helper) }
      : {}),
  };
}

function validateBlockWireInputs(wire: WireInputs, helper: string): void {
  if (wire.iso_class !== 5 && wire.iso_class !== 6 && wire.iso_class !== 7 && wire.iso_class !== 8) {
    throw new ScriptRunError(`${helper}: isoClass must be 5, 6, 7, or 8.`);
  }
  if (!Number.isFinite(wire.floor_area_sf) || wire.floor_area_sf <= 0) {
    throw new ScriptRunError(`${helper}: floorArea must be positive.`);
  }
  if (!Number.isFinite(wire.ceiling_height_ft) || wire.ceiling_height_ft <= 0 || wire.ceiling_height_ft > 100) {
    throw new ScriptRunError(`${helper}: ceilingHeight must be > 0 and <= 100 ft.`);
  }
  if (wire.target_ach !== undefined && (!Number.isFinite(wire.target_ach) || wire.target_ach <= 0)) {
    throw new ScriptRunError(`${helper}: targetAch must be positive.`);
  }
  if (wire.process_exhaust_cfm !== undefined && (!Number.isFinite(wire.process_exhaust_cfm) || wire.process_exhaust_cfm < 0)) {
    throw new ScriptRunError(`${helper}: processExhaust must be >= 0 cfm.`);
  }
  if (wire.occupants !== undefined && (!Number.isInteger(wire.occupants) || wire.occupants < 0)) {
    throw new ScriptRunError(`${helper}: occupants must be a non-negative integer.`);
  }
  if (wire.oa_per_person_cfm !== undefined && (!Number.isFinite(wire.oa_per_person_cfm) || wire.oa_per_person_cfm < 0)) {
    throw new ScriptRunError(`${helper}: oaPerPerson must be >= 0 cfm/person.`);
  }
  if (
    wire.target_pressure_diff_inwc !== undefined &&
    (!Number.isFinite(wire.target_pressure_diff_inwc) ||
      wire.target_pressure_diff_inwc < 0.005 ||
      wire.target_pressure_diff_inwc > 0.25)
  ) {
    throw new ScriptRunError(`${helper}: targetPressureDiff must be between 0.005 and 0.25 in. w.g.`);
  }
  if (wire.door_count !== undefined && (!Number.isInteger(wire.door_count) || wire.door_count < 0)) {
    throw new ScriptRunError(`${helper}: doorCount must be a non-negative integer.`);
  }
  if (
    wire.door_perimeter_crack_ft !== undefined &&
    (!Number.isFinite(wire.door_perimeter_crack_ft) || wire.door_perimeter_crack_ft < 0)
  ) {
    throw new ScriptRunError(`${helper}: doorPerimeterCrack must be >= 0 ft.`);
  }
  if (
    wire.door_crack_width_in !== undefined &&
    (!Number.isFinite(wire.door_crack_width_in) || wire.door_crack_width_in < 0 || wire.door_crack_width_in > 2)
  ) {
    throw new ScriptRunError(`${helper}: doorCrackWidth must be between 0 and 2 in.`);
  }
  if (
    wire.filter_face_velocity_fpm !== undefined &&
    (!Number.isFinite(wire.filter_face_velocity_fpm) || wire.filter_face_velocity_fpm <= 0 || wire.filter_face_velocity_fpm > 300)
  ) {
    throw new ScriptRunError(`${helper}: filterFaceVelocity must be > 0 and <= 300 fpm.`);
  }
  if (
    wire.ffu_module_area_sf !== undefined &&
    (!Number.isFinite(wire.ffu_module_area_sf) || wire.ffu_module_area_sf <= 0 || wire.ffu_module_area_sf > 64)
  ) {
    throw new ScriptRunError(`${helper}: ffuModuleArea must be > 0 and <= 64 ft².`);
  }
  if (wire.provided_supply_cfm !== undefined && (!Number.isFinite(wire.provided_supply_cfm) || wire.provided_supply_cfm <= 0)) {
    throw new ScriptRunError(`${helper}: providedSupply must be positive.`);
  }
  if (wire.provided_ffu_count !== undefined && (!Number.isInteger(wire.provided_ffu_count) || wire.provided_ffu_count <= 0)) {
    throw new ScriptRunError(`${helper}: providedFfuCount must be a positive integer.`);
  }
  if (
    wire.provided_makeup_air_cfm !== undefined &&
    (!Number.isFinite(wire.provided_makeup_air_cfm) || wire.provided_makeup_air_cfm < 0)
  ) {
    throw new ScriptRunError(`${helper}: providedMakeupAir must be >= 0 cfm.`);
  }
}

/**
 * `mechanical.cleanroomIso14644`: runs `mech.cleanroom_iso14644` (ISO 14644-1 /
 * IEST-RP-CC012 / ASHRAE Ch. 19 cleanroom ACH, HEPA/ULPA FFU ceiling coverage,
 * door-crack exfiltration, makeup air balance, and ISO 14644-3 100:1 particle
 * recovery time). Edits nothing.
 */
export function cleanroomIso14644(ctx: ScriptContext, spec: CleanroomIso14644Spec): RunResult {
  const helper = "mechanical.cleanroomIso14644";
  assertKnownOptions(spec, SPEC_OPTIONS, helper);
  const inputs = normalizeWireInputs(spec, helper);
  return ctx.calc({
    calc: CLEANROOM_ISO14644_CALC_ID,
    inputs,
  });
}

/**
 * `mechanical.cleanroomIso14644Block`: builds a live calculation sheet block
 * payload (`{ template: "mech.cleanroom_iso14644", options }`) for
 * `documents.placeCalcBlock`.
 */
export function cleanroomIso14644Block(spec: CleanroomIso14644BlockSpec): CleanroomIso14644Block {
  const helper = "mechanical.cleanroomIso14644Block";
  assertKnownOptions(spec, BLOCK_OPTIONS, helper);
  const wire = normalizeWireInputs(spec, helper);
  validateBlockWireInputs(wire, helper);
  const options: Record<string, string | number> = {
    iso_class: wire.iso_class,
    floor_area_sf: wire.floor_area_sf,
    ceiling_height_ft: wire.ceiling_height_ft,
    ...(wire.room_name !== undefined ? { room_name: wire.room_name } : {}),
    ...(wire.basis !== undefined ? { basis: wire.basis } : {}),
    ...(wire.target_ach !== undefined ? { target_ach: wire.target_ach } : {}),
    ...(wire.process_exhaust_cfm !== undefined ? { process_exhaust_cfm: wire.process_exhaust_cfm } : {}),
    ...(wire.occupants !== undefined ? { occupants: wire.occupants } : {}),
    ...(wire.oa_per_person_cfm !== undefined ? { oa_per_person_cfm: wire.oa_per_person_cfm } : {}),
    ...(wire.target_pressure_diff_inwc !== undefined
      ? { target_pressure_diff_inwc: wire.target_pressure_diff_inwc }
      : {}),
    ...(wire.door_count !== undefined ? { door_count: wire.door_count } : {}),
    ...(wire.door_perimeter_crack_ft !== undefined ? { door_perimeter_crack_ft: wire.door_perimeter_crack_ft } : {}),
    ...(wire.door_crack_width_in !== undefined ? { door_crack_width_in: wire.door_crack_width_in } : {}),
    ...(wire.filter_face_velocity_fpm !== undefined ? { filter_face_velocity_fpm: wire.filter_face_velocity_fpm } : {}),
    ...(wire.ffu_module_area_sf !== undefined ? { ffu_module_area_sf: wire.ffu_module_area_sf } : {}),
    ...(wire.provided_supply_cfm !== undefined ? { provided_supply_cfm: wire.provided_supply_cfm } : {}),
    ...(wire.provided_ffu_count !== undefined ? { provided_ffu_count: wire.provided_ffu_count } : {}),
    ...(wire.provided_makeup_air_cfm !== undefined ? { provided_makeup_air_cfm: wire.provided_makeup_air_cfm } : {}),
    ...(spec.mark !== undefined ? { mark: spec.mark } : {}),
  };
  return { template: CLEANROOM_ISO14644_CALC_ID, options };
}
