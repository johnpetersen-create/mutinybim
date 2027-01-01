// SPDX-License-Identifier: Apache-2.0
import type { RunResult } from "@permitzip/bim-calc";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

/**
 * `electrical.selectiveCoordination` and `electrical.selectiveCoordinationBlock`:
 * NEC 2023 §§700.32, 701.32, 708.54, 517.31(G) and IEEE Std 242 (Buff Book)
 * Overcurrent Protective Device (OCPD) selective coordination ampere ratio,
 * magnetic instantaneous pickup overlap, and time-current clearing margin
 * calculator and live calculation sheet block helper.
 *
 * Strictly pack-decoupled: invokes registered calc `electrical.selective_coordination`
 * via `ctx.calc` and emits flat `CalcBlockSpec` options compatible with
 * `CALC_SHEET_POINT` (`electrical.selective_coordination`).
 */

export const SELECTIVE_COORDINATION_CALC_ID = "electrical.selective_coordination" as const;

export type ElectricalSelectiveSystemClass =
  | "emergency_700"
  | "standby_701"
  | "cops_708"
  | "healthcare_517"
  | "general_industrial";

export type ElectricalSelectiveDeviceType =
  | "fuse_class_j"
  | "fuse_class_rk1"
  | "fuse_class_l"
  | "fuse_class_rk5"
  | "mccb_thermal_magnetic"
  | "mccb_electronic_lsig"
  | "iccb_power_breaker";

/** Inputs for `electrical.selectiveCoordination` (NEC 700/701/708/517 & IEEE Std 242). */
export interface ElectricalSelectiveCoordinationSpec {
  /** NEC / IEEE system class governing the coordination time floor. */
  readonly systemClass: ElectricalSelectiveSystemClass;
  /** Available bolted three-phase symmetrical fault current at the downstream bus (kA). */
  readonly availableFaultKa: number;
  /** Nominal line-to-line voltage (V, default `480`). */
  readonly systemVoltageV?: number;
  /** Upstream (supply-side) OCPD family. */
  readonly upstreamDeviceType: ElectricalSelectiveDeviceType;
  /** Upstream OCPD continuous ampere rating (A). */
  readonly upstreamRatingA: number;
  /** Downstream (load-side) OCPD family. */
  readonly downstreamDeviceType: ElectricalSelectiveDeviceType;
  /** Downstream OCPD continuous ampere rating (A). */
  readonly downstreamRatingA: number;
  /** Whether the upstream breaker instantaneous trip element is enabled (breakers only). */
  readonly upstreamInstantaneousEnabled?: boolean;
  /** Upstream breaker instantaneous pickup multiple of upstreamRatingA (breakers with instantaneous enabled). */
  readonly upstreamInstantaneousPickupMult?: number;
  /** Upstream electronic LSIG / ICCB short-time pickup multiple of upstreamRatingA (default `4`). */
  readonly upstreamShortTimePickupMult?: number;
  /** Upstream electronic LSIG / ICCB intentional short-time delay (s, default `0.20` LSIG / `0.30` ICCB). */
  readonly upstreamShortTimeDelayS?: number;
  /** Downstream breaker instantaneous pickup multiple of downstreamRatingA (default `8` MCCB / `10` ICCB). */
  readonly downstreamInstantaneousPickupMult?: number;
  /** Optional explicit downstream total clearing time at bolted fault current (s). */
  readonly downstreamClearingTimeS?: number;
  /** Optional override for required coordinating time interval CTI (s, default `0.01` fuse pair / `0.15` breaker-involved). */
  readonly requiredCtiS?: number;
  /** Configurable coordination time floor (s, `0.01` to `1.0`); only valid when `systemClass` is `"general_industrial"`. */
  readonly targetCoordinationTimeS?: number;
  /** Optional upstream OCPD tag or panel/device designation. */
  readonly upstreamMark?: string;
  /** Optional downstream OCPD tag or panel/device designation. */
  readonly downstreamMark?: string;
  /** Optional study pair mark/designation (e.g. `"SC-EM-01"`). */
  readonly mark?: string;
  /** Optional project or short-circuit study basis note. */
  readonly basis?: string;
}

/** Inputs for `electrical.selectiveCoordinationBlock`: same as `ElectricalSelectiveCoordinationSpec`. */
export type ElectricalSelectiveCoordinationBlockSpec = ElectricalSelectiveCoordinationSpec;

/** Live calculation sheet block payload ready for `documents.placeCalcBlock`. */
export interface ElectricalSelectiveCoordinationBlock {
  readonly template: "electrical.selective_coordination";
  readonly options: Readonly<Record<string, string | number | boolean>>;
}

const VALID_SYSTEM_CLASSES = new Set<string>([
  "emergency_700",
  "standby_701",
  "cops_708",
  "healthcare_517",
  "general_industrial",
]);

const VALID_DEVICE_TYPES = new Set<string>([
  "fuse_class_j",
  "fuse_class_rk1",
  "fuse_class_l",
  "fuse_class_rk5",
  "mccb_thermal_magnetic",
  "mccb_electronic_lsig",
  "iccb_power_breaker",
]);

const FUSE_DEVICE_TYPES = new Set<string>([
  "fuse_class_j",
  "fuse_class_rk1",
  "fuse_class_l",
  "fuse_class_rk5",
]);

const SHORT_TIME_DEVICE_TYPES = new Set<string>([
  "mccb_electronic_lsig",
  "iccb_power_breaker",
]);

const SPEC_OPTIONS = knownOptionKeys<ElectricalSelectiveCoordinationSpec>({
  systemClass: true,
  availableFaultKa: true,
  systemVoltageV: true,
  upstreamDeviceType: true,
  upstreamRatingA: true,
  downstreamDeviceType: true,
  downstreamRatingA: true,
  upstreamInstantaneousEnabled: true,
  upstreamInstantaneousPickupMult: true,
  upstreamShortTimePickupMult: true,
  upstreamShortTimeDelayS: true,
  downstreamInstantaneousPickupMult: true,
  downstreamClearingTimeS: true,
  requiredCtiS: true,
  targetCoordinationTimeS: true,
  upstreamMark: true,
  downstreamMark: true,
  mark: true,
  basis: true,
});

function normalizeWireInputs(
  spec: ElectricalSelectiveCoordinationSpec,
): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {
    system_class: spec.systemClass,
    available_fault_ka: spec.availableFaultKa,
    upstream_device_type: spec.upstreamDeviceType,
    upstream_rating_a: spec.upstreamRatingA,
    downstream_device_type: spec.downstreamDeviceType,
    downstream_rating_a: spec.downstreamRatingA,
  };
  if (spec.systemVoltageV !== undefined) out.system_voltage_v = spec.systemVoltageV;
  if (spec.upstreamInstantaneousEnabled !== undefined) out.upstream_instantaneous_enabled = spec.upstreamInstantaneousEnabled;
  if (spec.upstreamInstantaneousPickupMult !== undefined) out.upstream_instantaneous_pickup_mult = spec.upstreamInstantaneousPickupMult;
  if (spec.upstreamShortTimePickupMult !== undefined) out.upstream_short_time_pickup_mult = spec.upstreamShortTimePickupMult;
  if (spec.upstreamShortTimeDelayS !== undefined) out.upstream_short_time_delay_s = spec.upstreamShortTimeDelayS;
  if (spec.downstreamInstantaneousPickupMult !== undefined) out.downstream_instantaneous_pickup_mult = spec.downstreamInstantaneousPickupMult;
  if (spec.downstreamClearingTimeS !== undefined) out.downstream_clearing_time_s = spec.downstreamClearingTimeS;
  if (spec.requiredCtiS !== undefined) out.required_cti_s = spec.requiredCtiS;
  if (spec.targetCoordinationTimeS !== undefined) out.target_coordination_time_s = spec.targetCoordinationTimeS;
  if (spec.upstreamMark !== undefined) out.upstream_mark = spec.upstreamMark;
  if (spec.downstreamMark !== undefined) out.downstream_mark = spec.downstreamMark;
  if (spec.mark !== undefined) out.mark = spec.mark;
  if (spec.basis !== undefined) out.basis = spec.basis;
  return out;
}

function validateBlockWireInputs(
  wire: Record<string, string | number | boolean>,
  helper: string,
): void {
  const sysClass = String(wire.system_class ?? "");
  if (!VALID_SYSTEM_CLASSES.has(sysClass)) {
    throw new ScriptRunError(
      `${helper}: systemClass must be one of emergency_700, standby_701, cops_708, healthcare_517, general_industrial.`,
    );
  }
  const faultKa = Number(wire.available_fault_ka);
  if (!Number.isFinite(faultKa) || faultKa <= 0 || faultKa > 250) {
    throw new ScriptRunError(`${helper}: availableFaultKa must be between 0 and 250 kA.`);
  }
  const upType = String(wire.upstream_device_type ?? "");
  const dnType = String(wire.downstream_device_type ?? "");
  if (!VALID_DEVICE_TYPES.has(upType)) {
    throw new ScriptRunError(`${helper}: invalid upstreamDeviceType "${upType}".`);
  }
  if (!VALID_DEVICE_TYPES.has(dnType)) {
    throw new ScriptRunError(`${helper}: invalid downstreamDeviceType "${dnType}".`);
  }
  const upA = Number(wire.upstream_rating_a);
  const dnA = Number(wire.downstream_rating_a);
  if (!Number.isFinite(upA) || upA <= 0 || upA > 6000) {
    throw new ScriptRunError(`${helper}: upstreamRatingA must be between 0 and 6000 A.`);
  }
  if (!Number.isFinite(dnA) || dnA <= 0 || dnA > 6000) {
    throw new ScriptRunError(`${helper}: downstreamRatingA must be between 0 and 6000 A.`);
  }
  if (FUSE_DEVICE_TYPES.has(upType)) {
    if (wire.upstream_instantaneous_enabled !== undefined || wire.upstream_instantaneous_pickup_mult !== undefined) {
      throw new ScriptRunError(`${helper}: upstream instantaneous options apply only to circuit breakers, not fuses.`);
    }
  }
  if (!SHORT_TIME_DEVICE_TYPES.has(upType)) {
    if (wire.upstream_short_time_pickup_mult !== undefined || wire.upstream_short_time_delay_s !== undefined) {
      throw new ScriptRunError(`${helper}: short-time options apply only to mccb_electronic_lsig or iccb_power_breaker.`);
    }
  }
  if (upType === "mccb_thermal_magnetic" && wire.upstream_instantaneous_enabled === false) {
    throw new ScriptRunError(`${helper}: thermal-magnetic MCCB instantaneous trip cannot be disabled.`);
  }
  if (FUSE_DEVICE_TYPES.has(dnType) && wire.downstream_instantaneous_pickup_mult !== undefined) {
    throw new ScriptRunError(`${helper}: downstreamInstantaneousPickupMult applies only to circuit breakers, not fuses.`);
  }
  if (wire.target_coordination_time_s !== undefined && sysClass !== "general_industrial") {
    throw new ScriptRunError(`${helper}: targetCoordinationTimeS is only configurable when systemClass is "general_industrial".`);
  }
}

/**
 * `electrical.selectiveCoordination`: runs `electrical.selective_coordination`
 * (NEC 2023 §§700.32, 701.32, 708.54, 517.31(G) and IEEE Std 242 Buff Book
 * OCPD selective coordination ratio, instantaneous pickup overlap, and
 * time-current clearing margin study). Read-only.
 */
export function selectiveCoordination(
  ctx: ScriptContext,
  spec: ElectricalSelectiveCoordinationSpec,
): RunResult {
  assertKnownOptions(spec, SPEC_OPTIONS, "electrical.selectiveCoordination");
  const inputs = normalizeWireInputs(spec);
  return ctx.calc({
    calc: SELECTIVE_COORDINATION_CALC_ID,
    inputs,
  });
}

/**
 * `electrical.selectiveCoordinationBlock`: builds a live calculation sheet block
 * payload (`{ template: "electrical.selective_coordination", options }`) for
 * `documents.placeCalcBlock`.
 */
export function selectiveCoordinationBlock(
  spec: ElectricalSelectiveCoordinationBlockSpec,
): ElectricalSelectiveCoordinationBlock {
  assertKnownOptions(spec, SPEC_OPTIONS, "electrical.selectiveCoordinationBlock");
  const options = normalizeWireInputs(spec);
  validateBlockWireInputs(options, "electrical.selectiveCoordinationBlock");
  return { template: SELECTIVE_COORDINATION_CALC_ID, options };
}
