// SPDX-License-Identifier: Apache-2.0
import { defineCalc, round, type CalcIssue, type CalcOutput, type CalcStep, type CalcValue, type Citation } from "@permitzip/bim-calc";
import { z } from "zod";
import { SELECTIVE_COORDINATION_ID } from "./selective-coordination-id";
import { SELECTIVE_COORDINATION_REFERENCES } from "./selective-coordination-references";

/**
 * Overcurrent Protective Device (OCPD) Selective Coordination Ratio,
 * Instantaneous Pickup Overlap & Time-Current Clearing Margin Calculation
 * (`electrical.selective_coordination`, v1.0.0) per NEC 2023 §§700.32, 701.32,
 * 708.54, 517.31(G), and IEEE Std 242 (Buff Book).
 *
 * Uses published generic NEC / IEEE Std 242 fuse selectivity ratio criteria
 * (Class J/RK1/L 2:1, Class RK5 4:1) and generic inverse-time / short-time /
 * instantaneous clearing bands without inventing manufacturer cut-sheet data.
 */

export const SELECTIVE_SYSTEM_CLASSES = [
  "emergency_700",
  "standby_701",
  "cops_708",
  "healthcare_517",
  "general_industrial",
] as const;
export type SelectiveSystemClass = (typeof SELECTIVE_SYSTEM_CLASSES)[number];

export const SELECTIVE_DEVICE_TYPES = [
  "fuse_class_j",
  "fuse_class_rk1",
  "fuse_class_l",
  "fuse_class_rk5",
  "mccb_thermal_magnetic",
  "mccb_electronic_lsig",
  "iccb_power_breaker",
] as const;
export type SelectiveDeviceType = (typeof SELECTIVE_DEVICE_TYPES)[number];

export const DEFAULT_SYSTEM_VOLTAGE_V = 480;
export const NEC_FULL_RANGE_FLOOR_S = 0.01;
export const NEC_HEALTHCARE_FLOOR_S = 0.1;
export const DEFAULT_FUSE_CTI_S = 0.01;
export const DEFAULT_BREAKER_CTI_S = 0.15;
export const DEFAULT_BREAKER_MIN_RATIO = 1.25;
export const FUSE_CLASS_J_RK1_L_RATIO = 2.0;
export const FUSE_CLASS_RK5_RATIO = 4.0;

export const DEFAULT_THERMAL_MAG_UP_INST_MULT = 10;
export const DEFAULT_LSIG_UP_INST_MULT = 12;
export const DEFAULT_ICCB_UP_INST_MULT = 12;
export const DEFAULT_DN_MCCB_INST_MULT = 8;
export const DEFAULT_DN_ICCB_INST_MULT = 10;
export const DEFAULT_UP_SHORT_TIME_PICKUP_MULT = 4;
export const DEFAULT_LSIG_SHORT_TIME_DELAY_S = 0.2;
export const DEFAULT_ICCB_SHORT_TIME_DELAY_S = 0.3;

const THERMAL_MAG_UP_INST_TIME_S = 0.008;
const THERMAL_MAG_DN_CLEAR_TIME_S = 0.025;
const LSIG_UP_INST_TIME_S = 0.01;
const LSIG_DN_CLEAR_TIME_S = 0.03;
const ICCB_UP_INST_TIME_S = 0.012;
const ICCB_DN_CLEAR_TIME_S = 0.045;

export function isFuseDevice(deviceType: SelectiveDeviceType): boolean {
  return (
    deviceType === "fuse_class_j" ||
    deviceType === "fuse_class_rk1" ||
    deviceType === "fuse_class_l" ||
    deviceType === "fuse_class_rk5"
  );
}

export function hasShortTimeDelayDevice(deviceType: SelectiveDeviceType): boolean {
  return deviceType === "mccb_electronic_lsig" || deviceType === "iccb_power_breaker";
}

export function deviceTypeLabel(deviceType: SelectiveDeviceType): string {
  switch (deviceType) {
    case "fuse_class_j":
      return "Class J Fuse (UL 248-8)";
    case "fuse_class_rk1":
      return "Class RK1 Fuse (UL 248-12)";
    case "fuse_class_l":
      return "Class L Fuse (UL 248-10)";
    case "fuse_class_rk5":
      return "Class RK5 Fuse (UL 248-12)";
    case "mccb_thermal_magnetic":
      return "Thermal-Magnetic MCCB (UL 489)";
    case "mccb_electronic_lsig":
      return "Electronic LSIG MCCB (UL 489)";
    case "iccb_power_breaker":
      return "ICCB / LV Power Breaker (UL 1066)";
  }
}

export function systemClassLabel(systemClass: SelectiveSystemClass): string {
  switch (systemClass) {
    case "emergency_700":
      return "Emergency System (NEC 700.32)";
    case "standby_701":
      return "Legally Required Standby (NEC 701.32)";
    case "cops_708":
      return "Critical Operations Power System (NEC 708.54)";
    case "healthcare_517":
      return "Health Care Essential Electrical System (NEC 517.31(G))";
    case "general_industrial":
      return "General / Industrial Distribution (IEEE Std 242)";
  }
}

function systemClassCitation(systemClass: SelectiveSystemClass): Citation {
  switch (systemClass) {
    case "emergency_700":
      return {
        source: "code",
        code: "NEC",
        edition: "2023",
        clause: "700.32",
        detail: "Emergency system OCPDs shall be selectively coordinated with all supply-side OCPDs across the full range of available overcurrent (0.01 s floor)",
        text: "NEC 2023 700.32 (Emergency Systems Selective Coordination)",
      };
    case "standby_701":
      return {
        source: "code",
        code: "NEC",
        edition: "2023",
        clause: "701.32",
        detail: "Legally required standby system OCPDs shall be selectively coordinated with all supply-side OCPDs across the full range (0.01 s floor)",
        text: "NEC 2023 701.32 (Legally Required Standby Selective Coordination)",
      };
    case "cops_708":
      return {
        source: "code",
        code: "NEC",
        edition: "2023",
        clause: "708.54",
        detail: "Critical Operations Power System OCPDs shall be selectively coordinated with all supply-side OCPDs across the full range (0.01 s floor)",
        text: "NEC 2023 708.54 (COPS Selective Coordination)",
      };
    case "healthcare_517":
      return {
        source: "code",
        code: "NEC",
        edition: "2023",
        clause: "517.31(G)",
        detail: "Health care essential electrical system OCPDs shall be coordinated for the period of time that a fault's duration extends beyond 0.10 s",
        text: "NEC 2023 517.31(G) (Health Care Essential Systems Coordination >= 0.10 s)",
      };
    case "general_industrial":
      return {
        source: "method",
        code: "IEEE Std 242",
        edition: "2001 (Buff Book)",
        clause: "Ch. 1 & Ch. 15",
        detail: "Recommended practice for protection and coordination of industrial and commercial power systems",
        text: "IEEE Std 242 (Buff Book), Ch. 1 & Ch. 15",
      };
  }
}

export const IEEE_242_FUSE_RATIO_CITE: Citation = {
  source: "method",
  code: "IEEE Std 242",
  edition: "2001 (Buff Book)",
  clause: "Ch. 5 (Fuses)",
  detail: "Generic published fuse-to-fuse minimum selective coordination ampere ratios (2:1 Class J/RK1/L; 4:1 Class RK5)",
  text: "IEEE Std 242 (Buff Book), Ch. 5 generic fuse selectivity ratios",
};

export const IEEE_242_BREAKER_CTI_CITE: Citation = {
  source: "method",
  code: "IEEE Std 242",
  edition: "2001 (Buff Book)",
  clause: "Ch. 6 & Ch. 15",
  detail: "Low-voltage circuit breaker instantaneous pickup overlap, LSIG short-time delay separation, and coordinating time interval (CTI)",
  text: "IEEE Std 242 (Buff Book), Ch. 6 & Ch. 15 breaker coordination and CTI",
};

export class SelectiveCoordinationInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SelectiveCoordinationInputError";
  }
}

export const selectiveCoordinationInputSchema = z
  .object({
    /** NEC / IEEE system classification governing the coordination time floor. */
    system_class: z.enum(SELECTIVE_SYSTEM_CLASSES),
    /** Available bolted three-phase symmetrical fault current at the downstream OCPD bus (kA). */
    available_fault_ka: z.number().finite().positive().max(250),
    /** Nominal line-to-line system voltage (V, default 480). */
    system_voltage_v: z.number().finite().positive().max(15000).optional(),
    /** Upstream (line-side / supply-side) OCPD family. */
    upstream_device_type: z.enum(SELECTIVE_DEVICE_TYPES),
    /** Upstream OCPD continuous ampere rating I_n_up (A). */
    upstream_rating_a: z.number().finite().positive().max(6000),
    /** Downstream (load-side) OCPD family. */
    downstream_device_type: z.enum(SELECTIVE_DEVICE_TYPES),
    /** Downstream OCPD continuous ampere rating I_n_dn (A). */
    downstream_rating_a: z.number().finite().positive().max(6000),
    /** Whether the upstream breaker instantaneous trip element is enabled (breakers only; always true for thermal-magnetic MCCB). */
    upstream_instantaneous_enabled: z.boolean().optional(),
    /** Upstream breaker instantaneous pickup multiple of I_n_up (breakers with instantaneous enabled). */
    upstream_instantaneous_pickup_mult: z.number().finite().min(2).max(20).optional(),
    /** Upstream LSIG / ICCB short-time pickup multiple of I_n_up (default 4). */
    upstream_short_time_pickup_mult: z.number().finite().min(1.5).max(12).optional(),
    /** Upstream LSIG / ICCB intentional short-time delay (s, default 0.20 LSIG / 0.30 ICCB). */
    upstream_short_time_delay_s: z.number().finite().min(0.05).max(1.0).optional(),
    /** Downstream breaker instantaneous pickup multiple of I_n_dn (default 8 MCCB / 10 ICCB). */
    downstream_instantaneous_pickup_mult: z.number().finite().min(2).max(20).optional(),
    /** Optional explicit downstream total clearing time at bolted fault current (s, 0.004 to 1.0). */
    downstream_clearing_time_s: z.number().finite().min(0.004).max(1.0).optional(),
    /** Optional override for required coordinating time interval CTI (s, default 0.01 fuse pair / 0.15 breaker-involved). */
    required_cti_s: z.number().finite().min(0.01).max(0.5).optional(),
    /** Configurable coordination time floor (s, 0.01 to 1.0); permitted only for general_industrial. */
    target_coordination_time_s: z.number().finite().min(0.01).max(1.0).optional(),
    /** Optional upstream OCPD tag or panel/device designation. */
    upstream_mark: z.string().trim().min(1).max(60).optional(),
    /** Optional downstream OCPD tag or panel/device designation. */
    downstream_mark: z.string().trim().min(1).max(60).optional(),
    /** Optional study pair designation (e.g. "SC-EM-01"). */
    mark: z.string().trim().min(1).max(60).optional(),
    /** Optional project or short-circuit study basis note. */
    basis: z.string().trim().min(1).max(240).optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    const upIsFuse = isFuseDevice(v.upstream_device_type);
    const dnIsFuse = isFuseDevice(v.downstream_device_type);
    const upHasSt = hasShortTimeDelayDevice(v.upstream_device_type);

    if (upIsFuse) {
      if (v.upstream_instantaneous_enabled !== undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["upstream_instantaneous_enabled"],
          message: "upstream_instantaneous_enabled applies only to circuit breakers, not fuses",
        });
      }
      if (v.upstream_instantaneous_pickup_mult !== undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["upstream_instantaneous_pickup_mult"],
          message: "upstream_instantaneous_pickup_mult applies only to circuit breakers, not fuses",
        });
      }
    }

    if (!upHasSt) {
      if (v.upstream_short_time_pickup_mult !== undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["upstream_short_time_pickup_mult"],
          message: "upstream_short_time_pickup_mult applies only to mccb_electronic_lsig or iccb_power_breaker",
        });
      }
      if (v.upstream_short_time_delay_s !== undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["upstream_short_time_delay_s"],
          message: "upstream_short_time_delay_s applies only to mccb_electronic_lsig or iccb_power_breaker",
        });
      }
    }

    if (v.upstream_device_type === "mccb_thermal_magnetic" && v.upstream_instantaneous_enabled === false) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["upstream_instantaneous_enabled"],
        message: "Thermal-magnetic MCCBs have a non-defeatable magnetic instantaneous trip; upstream_instantaneous_enabled cannot be false",
      });
    }

    if (dnIsFuse && v.downstream_instantaneous_pickup_mult !== undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["downstream_instantaneous_pickup_mult"],
        message: "downstream_instantaneous_pickup_mult applies only to circuit breakers, not fuses",
      });
    }

    if (v.target_coordination_time_s !== undefined && v.system_class !== "general_industrial") {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["target_coordination_time_s"],
        message: "target_coordination_time_s is only configurable for general_industrial; NEC 700/701/708 (0.01 s) and NEC 517.31(G) (0.10 s) time floors are code-mandated",
      });
    }

    if (
      upHasSt &&
      v.upstream_instantaneous_enabled === true &&
      v.upstream_instantaneous_pickup_mult !== undefined &&
      v.upstream_short_time_pickup_mult !== undefined &&
      v.upstream_instantaneous_pickup_mult <= v.upstream_short_time_pickup_mult
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["upstream_instantaneous_pickup_mult"],
        message: "upstream_instantaneous_pickup_mult must be greater than upstream_short_time_pickup_mult",
      });
    }
  });

export type SelectiveCoordinationInput = z.output<typeof selectiveCoordinationInputSchema>;

export type FaultEvaluationMode = "time_margin" | "fuse_i2t_ratio" | "below_code_floor";

export interface FaultLevelCheck {
  readonly stage: "overload" | "intermediate" | "bolted_fault";
  readonly label: string;
  readonly currentA: number;
  readonly currentKa: number;
  readonly upstreamMultiple: number;
  readonly downstreamMultiple: number;
  readonly upstreamTimeS: number;
  readonly downstreamTimeS: number;
  readonly marginS: number;
  readonly requiredCtiS: number;
  readonly mode: FaultEvaluationMode;
  readonly pass: boolean;
}

export interface SelectiveCoordinationDetail {
  readonly systemClass: SelectiveSystemClass;
  readonly systemClassLabel: string;
  readonly mark: string | null;
  readonly basis: string | null;
  readonly systemVoltageV: number;
  readonly availableFaultKa: number;
  readonly availableFaultA: number;
  readonly codeFloorTimeS: number;
  readonly requiredCtiS: number;
  readonly pairCategory: "fuse_to_fuse" | "breaker_to_breaker" | "mixed_fuse_breaker";
  readonly upstream: {
    readonly mark: string | null;
    readonly deviceType: SelectiveDeviceType;
    readonly deviceLabel: string;
    readonly ratingA: number;
    readonly instantaneousEnabled: boolean;
    readonly instantaneousPickupMult: number | null;
    readonly instantaneousPickupA: number | null;
    readonly instantaneousPickupKa: number | null;
    readonly shortTimePickupMult: number | null;
    readonly shortTimePickupA: number | null;
    readonly shortTimeDelayS: number | null;
  };
  readonly downstream: {
    readonly mark: string | null;
    readonly deviceType: SelectiveDeviceType;
    readonly deviceLabel: string;
    readonly ratingA: number;
    readonly instantaneousPickupMult: number | null;
    readonly instantaneousPickupA: number | null;
    readonly clearingTimeOverrideS: number | null;
  };
  readonly ratio: {
    readonly actual: number;
    readonly required: number;
    readonly basis: string;
    readonly pass: boolean;
  };
  readonly instantaneous: {
    readonly applicable: boolean;
    readonly overlap: boolean;
    readonly overlapExemptBelowFloor: boolean;
    readonly downstreamClearAtUpstreamPickupS: number | null;
    readonly pass: boolean;
  };
  readonly faultLevels: readonly FaultLevelCheck[];
  readonly minClearingMarginS: number;
  readonly marginCompliant: boolean;
  readonly recommendations: readonly string[];
  readonly status: "pass" | "fail";
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function requiredAmpereRatioForPair(
  upType: SelectiveDeviceType,
  dnType: SelectiveDeviceType,
): { readonly required: number; readonly basis: string } {
  if (isFuseDevice(upType) && isFuseDevice(dnType)) {
    if (upType === "fuse_class_rk5" || dnType === "fuse_class_rk5") {
      return {
        required: FUSE_CLASS_RK5_RATIO,
        basis: "Generic IEEE Std 242 Class RK5 fuse selectivity ratio (4.0:1)",
      };
    }
    return {
      required: FUSE_CLASS_J_RK1_L_RATIO,
      basis: "Generic IEEE Std 242 Class J / RK1 / L fuse selectivity ratio (2.0:1)",
    };
  }
  return {
    required: DEFAULT_BREAKER_MIN_RATIO,
    basis: "Minimum upstream-to-downstream rating separation for long-time overload grading (1.25:1)",
  };
}

/**
 * Generic IEEE Std 242 upstream minimum melting / minimum trip pickup time (s)
 * at current `currentA`.
 */
function upstreamMinTimeS(
  deviceType: SelectiveDeviceType,
  ratingA: number,
  currentA: number,
  instEnabled: boolean,
  instMult: number | null,
  stPickupMult: number | null,
  stDelayS: number | null,
): number {
  const m = currentA / ratingA;
  if (deviceType === "fuse_class_j" || deviceType === "fuse_class_rk1" || deviceType === "fuse_class_l") {
    if (m <= 1.35) return 3600;
    return clamp(120 / Math.pow(m, 2.2), 0.001, 3600);
  }
  if (deviceType === "fuse_class_rk5") {
    if (m <= 1.35) return 3600;
    return clamp(240 / Math.pow(m, 2.0), 0.001, 3600);
  }
  if (deviceType === "mccb_thermal_magnetic") {
    const pickup = instMult ?? DEFAULT_THERMAL_MAG_UP_INST_MULT;
    if (m >= pickup) return THERMAL_MAG_UP_INST_TIME_S;
    if (m <= 1.25) return 3600;
    return clamp(180 / (m * m - 1), 0.05, 3600);
  }
  if (deviceType === "mccb_electronic_lsig") {
    const pickupInst = instMult ?? DEFAULT_LSIG_UP_INST_MULT;
    const pickupSt = stPickupMult ?? DEFAULT_UP_SHORT_TIME_PICKUP_MULT;
    const delaySt = stDelayS ?? DEFAULT_LSIG_SHORT_TIME_DELAY_S;
    if (instEnabled && m >= pickupInst) return LSIG_UP_INST_TIME_S;
    if (m >= pickupSt) return delaySt;
    if (m <= 1.15) return 3600;
    return clamp(140 / (m * m - 1), delaySt + 0.05, 3600);
  }
  // iccb_power_breaker
  const pickupInst = instMult ?? DEFAULT_ICCB_UP_INST_MULT;
  const pickupSt = stPickupMult ?? DEFAULT_UP_SHORT_TIME_PICKUP_MULT;
  const delaySt = stDelayS ?? DEFAULT_ICCB_SHORT_TIME_DELAY_S;
  if (instEnabled && m >= pickupInst) return ICCB_UP_INST_TIME_S;
  if (m >= pickupSt) return delaySt;
  if (m <= 1.15) return 3600;
  return clamp(160 / (m * m - 1), delaySt + 0.05, 3600);
}

/**
 * Generic IEEE Std 242 downstream maximum total clearing time (s) at `currentA`.
 */
function downstreamClearTimeS(
  deviceType: SelectiveDeviceType,
  ratingA: number,
  currentA: number,
  instMult: number | null,
  overrideClearS: number | null,
): number {
  const m = currentA / ratingA;
  if (deviceType === "fuse_class_j" || deviceType === "fuse_class_rk1" || deviceType === "fuse_class_l") {
    if (m <= 1.35) return 3600;
    const curve = clamp(192 / Math.pow(m, 2.2), 0.0015, 3600);
    return overrideClearS !== null && m >= 20 ? overrideClearS : curve;
  }
  if (deviceType === "fuse_class_rk5") {
    if (m <= 1.35) return 3600;
    const curve = clamp(480 / Math.pow(m, 2.0), 0.002, 3600);
    return overrideClearS !== null && m >= 20 ? overrideClearS : curve;
  }
  if (deviceType === "mccb_thermal_magnetic") {
    const pickup = instMult ?? DEFAULT_DN_MCCB_INST_MULT;
    if (m >= pickup) return overrideClearS ?? THERMAL_MAG_DN_CLEAR_TIME_S;
    if (m <= 1.25) return 3600;
    return clamp(320 / (m * m - 1), 0.08, 3600);
  }
  if (deviceType === "mccb_electronic_lsig") {
    const pickup = instMult ?? DEFAULT_DN_MCCB_INST_MULT;
    if (m >= pickup) return overrideClearS ?? LSIG_DN_CLEAR_TIME_S;
    if (m <= 1.15) return 3600;
    return clamp(220 / (m * m - 1), 0.08, 3600);
  }
  // iccb_power_breaker
  const pickup = instMult ?? DEFAULT_DN_ICCB_INST_MULT;
  if (m >= pickup) return overrideClearS ?? ICCB_DN_CLEAR_TIME_S;
  if (m <= 1.15) return 3600;
  return clamp(250 / (m * m - 1), 0.1, 3600);
}

/**
 * Pure deterministic solver for `electrical.selective_coordination`.
 * Shared identically by `CALC_POINT` and `CALC_SHEET_POINT`.
 */
export function solveSelectiveCoordination(
  input: SelectiveCoordinationInput,
): CalcOutput<SelectiveCoordinationDetail> {
  const sysCite = systemClassCitation(input.system_class);
  const upIsFuse = isFuseDevice(input.upstream_device_type);
  const dnIsFuse = isFuseDevice(input.downstream_device_type);
  const bothFuses = upIsFuse && dnIsFuse;
  const bothBreakers = !upIsFuse && !dnIsFuse;
  const pairCategory: SelectiveCoordinationDetail["pairCategory"] = bothFuses
    ? "fuse_to_fuse"
    : bothBreakers
      ? "breaker_to_breaker"
      : "mixed_fuse_breaker";

  const voltageV = input.system_voltage_v ?? DEFAULT_SYSTEM_VOLTAGE_V;
  const faultKa = input.available_fault_ka;
  const faultA = faultKa * 1000;

  const codeFloorTimeS =
    input.system_class === "healthcare_517"
      ? NEC_HEALTHCARE_FLOOR_S
      : input.system_class === "general_industrial"
        ? (input.target_coordination_time_s ?? (bothFuses ? NEC_FULL_RANGE_FLOOR_S : NEC_HEALTHCARE_FLOOR_S))
        : NEC_FULL_RANGE_FLOOR_S;

  const requiredCtiS =
    input.required_cti_s ?? (bothFuses ? DEFAULT_FUSE_CTI_S : DEFAULT_BREAKER_CTI_S);

  // Resolve upstream trip parameters
  const upInstEnabled = upIsFuse
    ? false
    : input.upstream_device_type === "mccb_thermal_magnetic"
      ? true
      : input.upstream_device_type === "iccb_power_breaker"
        ? (input.upstream_instantaneous_enabled ?? false)
        : (input.upstream_instantaneous_enabled ?? true);

  const upInstMult = upInstEnabled
    ? (input.upstream_instantaneous_pickup_mult ??
      (input.upstream_device_type === "mccb_thermal_magnetic"
        ? DEFAULT_THERMAL_MAG_UP_INST_MULT
        : input.upstream_device_type === "iccb_power_breaker"
          ? DEFAULT_ICCB_UP_INST_MULT
          : DEFAULT_LSIG_UP_INST_MULT))
    : null;

  const upInstPickupA = upInstMult !== null ? upInstMult * input.upstream_rating_a : null;
  const upInstPickupKa = upInstPickupA !== null ? upInstPickupA / 1000 : null;

  const upHasSt = hasShortTimeDelayDevice(input.upstream_device_type);
  const upStPickupMult = upHasSt
    ? (input.upstream_short_time_pickup_mult ?? DEFAULT_UP_SHORT_TIME_PICKUP_MULT)
    : null;
  const upStPickupA = upStPickupMult !== null ? upStPickupMult * input.upstream_rating_a : null;
  const upStDelayS = upHasSt
    ? (input.upstream_short_time_delay_s ??
      (input.upstream_device_type === "iccb_power_breaker"
        ? DEFAULT_ICCB_SHORT_TIME_DELAY_S
        : DEFAULT_LSIG_SHORT_TIME_DELAY_S))
    : null;

  if (upInstEnabled && upInstMult !== null && upStPickupMult !== null && upInstMult <= upStPickupMult) {
    throw new SelectiveCoordinationInputError(
      `Upstream instantaneous pickup (${upInstMult}x) must exceed short-time pickup (${upStPickupMult}x).`,
    );
  }

  // Resolve downstream trip parameters
  const dnInstMult = dnIsFuse
    ? null
    : (input.downstream_instantaneous_pickup_mult ??
      (input.downstream_device_type === "iccb_power_breaker"
        ? DEFAULT_DN_ICCB_INST_MULT
        : DEFAULT_DN_MCCB_INST_MULT));
  const dnInstPickupA = dnInstMult !== null ? dnInstMult * input.downstream_rating_a : null;
  const dnClearOverrideS = input.downstream_clearing_time_s ?? null;

  // 1. Ampere rating ratio check
  const actualRatio = input.upstream_rating_a / input.downstream_rating_a;
  const ratioReq = requiredAmpereRatioForPair(input.upstream_device_type, input.downstream_device_type);
  const ratioPass = actualRatio >= ratioReq.required - 1e-9;

  // 2. Instantaneous pickup overlap check
  const instApplicable = !upIsFuse && upInstEnabled && upInstPickupA !== null;
  const instOverlap = instApplicable && faultA >= upInstPickupA - 1e-9;
  const dnClearAtUpPickupS =
    instOverlap && upInstPickupA !== null
      ? downstreamClearTimeS(
          input.downstream_device_type,
          input.downstream_rating_a,
          upInstPickupA,
          dnInstMult,
          dnClearOverrideS,
        )
      : null;

  // Under NEC 517.31(G) (or general_industrial with floor > 0.01 s), instantaneous overlap
  // is permitted ONLY when the downstream device already clears faster than codeFloorTimeS
  // at and above the upstream instantaneous pickup current.
  const overlapExemptBelowFloor =
    instOverlap &&
    codeFloorTimeS > NEC_FULL_RANGE_FLOOR_S + 1e-9 &&
    dnClearAtUpPickupS !== null &&
    dnClearAtUpPickupS < codeFloorTimeS - 1e-9;

  const instPass = !instOverlap || overlapExemptBelowFloor;

  // 3. Evaluate 3 critical fault current points: overload (6 * I_n_dn), intermediate, max bolted fault
  const overloadA = Math.min(6 * input.downstream_rating_a, faultA);
  const intermediateA = Math.min(Math.max(10 * input.downstream_rating_a, 0.35 * faultA), faultA);
  const boltedA = faultA;

  const evalFaultLevel = (
    stage: FaultLevelCheck["stage"],
    label: string,
    currentA: number,
  ): FaultLevelCheck => {
    const tUp = upstreamMinTimeS(
      input.upstream_device_type,
      input.upstream_rating_a,
      currentA,
      upInstEnabled,
      upInstMult,
      upStPickupMult,
      upStDelayS,
    );
    const tDn = downstreamClearTimeS(
      input.downstream_device_type,
      input.downstream_rating_a,
      currentA,
      dnInstMult,
      dnClearOverrideS,
    );
    const marginS = tUp - tDn;

    let mode: FaultEvaluationMode = "time_margin";
    let pass = marginS >= requiredCtiS - 1e-9;

    if (bothFuses && tDn <= NEC_FULL_RANGE_FLOOR_S + 1e-9) {
      // Sub-cycle current-limiting fuse region: governed by published I^2t selectivity ratio
      mode = "fuse_i2t_ratio";
      pass = ratioPass && marginS > 0;
    } else if (codeFloorTimeS > NEC_FULL_RANGE_FLOOR_S + 1e-9 && tDn < codeFloorTimeS - 1e-9) {
      // Fault duration is below the code-mandated coordination time floor (e.g., NEC 517.31(G) 0.10 s)
      mode = "below_code_floor";
      pass = true;
    }

    return {
      stage,
      label,
      currentA: round(currentA, 1),
      currentKa: round(currentA / 1000, 3),
      upstreamMultiple: round(currentA / input.upstream_rating_a, 3),
      downstreamMultiple: round(currentA / input.downstream_rating_a, 3),
      upstreamTimeS: round(tUp, 4),
      downstreamTimeS: round(tDn, 4),
      marginS: round(marginS, 4),
      requiredCtiS,
      mode,
      pass,
    };
  };

  const overloadCheck = evalFaultLevel("overload", "Overload (6x I_n_dn)", overloadA);
  const intermediateCheck = evalFaultLevel("intermediate", "Intermediate fault", intermediateA);
  const boltedCheck = evalFaultLevel("bolted_fault", "Max bolted fault (I_sc)", boltedA);
  const faultLevels: readonly FaultLevelCheck[] = [overloadCheck, intermediateCheck, boltedCheck];

  const minClearingMarginS = Math.min(...faultLevels.map((f) => f.marginS));
  const marginCompliant = faultLevels.every((f) => f.pass) && instPass;
  const overallPass = ratioPass && instPass && marginCompliant;
  const status: "pass" | "fail" = overallPass ? "pass" : "fail";

  // 4. Build issues & recommended corrective actions
  const issues: CalcIssue[] = [];
  const recommendations: string[] = [];

  if (!ratioPass) {
    const minUpA = Math.ceil(input.downstream_rating_a * ratioReq.required);
    issues.push({
      severity: "error",
      message:
        actualRatio < 1
          ? `Reverse grading: upstream rating (${input.upstream_rating_a} A) is less than downstream rating (${input.downstream_rating_a} A).`
          : `Ampere ratio ${round(actualRatio, 2)}:1 is below the required ${round(ratioReq.required, 2)}:1 minimum (${ratioReq.basis}).`,
      cite: [bothFuses ? IEEE_242_FUSE_RATIO_CITE : IEEE_242_BREAKER_CTI_CITE, sysCite],
    });
    recommendations.push(
      bothFuses
        ? `Increase upstream fuse rating to at least ${minUpA} A (or reduce downstream fuse rating) to achieve >= ${round(ratioReq.required, 1)}:1 ratio, or upgrade RK5 to Class J/RK1 fuses (2:1 ratio).`
        : `Increase upstream OCPD rating to at least ${minUpA} A so long-time overload curves do not cross.`,
    );
  }

  if (instOverlap && !overlapExemptBelowFloor) {
    issues.push({
      severity: "error",
      message: `Instantaneous trip overlap: upstream ${deviceTypeLabel(input.upstream_device_type)} pickup (${round(upInstPickupKa ?? 0, 2)} kA) is at or below available fault current (${round(faultKa, 2)} kA)${dnClearAtUpPickupS !== null && codeFloorTimeS > NEC_FULL_RANGE_FLOOR_S ? ` while downstream clearing time at pickup is ${round(dnClearAtUpPickupS, 3)} s >= ${codeFloorTimeS} s floor` : ""}.`,
      cite: [IEEE_242_BREAKER_CTI_CITE, sysCite],
    });
    if (input.upstream_device_type === "mccb_thermal_magnetic") {
      recommendations.push(
        "Replace upstream thermal-magnetic MCCB with an electronic LSIG ICCB / power breaker (instantaneous disabled, short-time delay >= 0.20 s) or switch both devices to current-limiting Class J / RK1 fuses at >= 2:1 ratio.",
      );
    } else {
      recommendations.push(
        "Disable upstream instantaneous trip (verify breaker short-time withstand exceeds available fault current) or raise upstream instantaneous pickup above available fault current.",
      );
    }
    recommendations.push(
      `Alternatively, increase feeder impedance / transformer impedance to reduce downstream bolted fault current below ${round(upInstPickupKa ?? 0, 2)} kA.`,
    );
  } else if (instOverlap && overlapExemptBelowFloor) {
    issues.push({
      severity: "warning",
      message: `Sub-${codeFloorTimeS} s instantaneous overlap present above ${round(upInstPickupKa ?? 0, 2)} kA (downstream clears in ${round(dnClearAtUpPickupS ?? 0, 3)} s < ${codeFloorTimeS} s). Permitted under ${systemClassLabel(input.system_class)}, but would NOT satisfy NEC 700.32 / 701.32 / 708.54 full-range coordination.`,
      cite: [sysCite, IEEE_242_BREAKER_CTI_CITE],
    });
  }

  for (const level of faultLevels) {
    if (!level.pass && !(instOverlap && !overlapExemptBelowFloor && level.stage !== "overload")) {
      issues.push({
        severity: "error",
        message: `Insufficient clearing margin at ${level.label} (${level.currentKa} kA): upstream ${level.upstreamTimeS} s - downstream ${level.downstreamTimeS} s = ${level.marginS} s < required CTI ${level.requiredCtiS} s.`,
        cite: [bothFuses ? IEEE_242_FUSE_RATIO_CITE : IEEE_242_BREAKER_CTI_CITE, sysCite],
      });
    }
  }

  if (faultLevels.some((f) => !f.pass) && upHasSt && !instOverlap) {
    const neededDelay = round(
      Math.max(...faultLevels.filter((f) => !f.pass).map((f) => f.downstreamTimeS + requiredCtiS)),
      2,
    );
    recommendations.push(
      `Increase upstream short-time delay from ${upStDelayS} s to at least ${neededDelay} s to satisfy the ${requiredCtiS} s CTI above downstream clearing time.`,
    );
  }

  if (input.upstream_device_type === "mccb_electronic_lsig" && !upInstEnabled) {
    issues.push({
      severity: "warning",
      message: `Upstream electronic LSIG MCCB has instantaneous disabled; confirm the specific UL 489 breaker's short-time withstand / MCR override exceeds ${round(faultKa, 2)} kA, or use a UL 1066 ICCB / power breaker.`,
      cite: [IEEE_242_BREAKER_CTI_CITE],
    });
  }

  if (overallPass && recommendations.length === 0) {
    recommendations.push(
      bothFuses
        ? "Maintain >= 2:1 (Class J/RK1/L) or >= 4:1 (Class RK5) ampere ratio on final submittal cut sheets and verify interrupting rating (AIC) exceeds available fault current."
        : "Confirm final manufacturer time-current characteristic curves, short-time withstand ratings, and interrupting ratings (AIC) against the project short-circuit study.",
    );
  }

  const primaryCite = bothFuses ? [sysCite, IEEE_242_FUSE_RATIO_CITE] : [sysCite, IEEE_242_BREAKER_CTI_CITE];

  const values: CalcValue[] = [
    { key: "ampere_ratio", label: "Ampere rating ratio (I_n_up / I_n_dn)", value: round(actualRatio, 4), unit: "1", cite: primaryCite },
    { key: "required_ampere_ratio", label: "Required minimum ampere ratio", value: round(ratioReq.required, 4), unit: "1", cite: [bothFuses ? IEEE_242_FUSE_RATIO_CITE : IEEE_242_BREAKER_CTI_CITE] },
    { key: "ratio_compliant", label: "Ampere ratio check", value: ratioPass, unit: null, cite: primaryCite },
    { key: "available_fault_ka", label: "Available bolted fault current", value: round(faultKa, 3), unit: "kA", cite: [sysCite] },
    { key: "upstream_instantaneous_pickup_ka", label: "Upstream instantaneous pickup", value: upInstPickupKa === null ? null : round(upInstPickupKa, 3), unit: "kA", cite: [IEEE_242_BREAKER_CTI_CITE] },
    { key: "instantaneous_overlap", label: "Instantaneous trip overlap at I_sc", value: instOverlap, unit: null, cite: [IEEE_242_BREAKER_CTI_CITE, sysCite] },
    { key: "required_cti_s", label: "Required coordinating time interval (CTI)", value: round(requiredCtiS, 4), unit: "s", cite: [bothFuses ? IEEE_242_FUSE_RATIO_CITE : IEEE_242_BREAKER_CTI_CITE] },
    { key: "code_floor_time_s", label: "Code coordination time floor", value: round(codeFloorTimeS, 4), unit: "s", cite: [sysCite] },
    { key: "overload_margin_s", label: "Overload clearing margin (6x I_n_dn)", value: overloadCheck.marginS, unit: "s", cite: primaryCite },
    { key: "intermediate_margin_s", label: "Intermediate fault clearing margin", value: intermediateCheck.marginS, unit: "s", cite: primaryCite },
    { key: "bolted_fault_margin_s", label: "Bolted fault clearing margin (I_sc)", value: boltedCheck.marginS, unit: "s", cite: primaryCite },
    { key: "min_clearing_margin_s", label: "Minimum clearing margin", value: round(minClearingMarginS, 4), unit: "s", cite: primaryCite },
    { key: "margin_compliant", label: "Clearing margin & overlap check", value: marginCompliant, unit: null, cite: primaryCite },
    { key: "coordination_status", label: "Selective coordination status", value: status, unit: null, cite: primaryCite },
  ];

  const steps: CalcStep[] = [
    {
      label: "System classification & time floor",
      detail: `${systemClassLabel(input.system_class)} at ${voltageV} V, I_sc = ${round(faultKa, 2)} kA -> coordination time floor = ${codeFloorTimeS} s, required CTI = ${requiredCtiS} s.`,
      cite: [sysCite],
    },
    {
      label: "OCPD ampere rating ratio",
      detail: `${input.upstream_rating_a} A ${deviceTypeLabel(input.upstream_device_type)} over ${input.downstream_rating_a} A ${deviceTypeLabel(input.downstream_device_type)}: R = ${round(actualRatio, 3)}:1 vs minimum ${round(ratioReq.required, 2)}:1 -> ${ratioPass ? "PASS" : "FAIL"}.`,
      cite: [bothFuses ? IEEE_242_FUSE_RATIO_CITE : IEEE_242_BREAKER_CTI_CITE],
    },
    {
      label: "Instantaneous pickup overlap check",
      detail: !instApplicable
        ? upIsFuse
          ? "Upstream device is a fuse (no magnetic instantaneous trip pickup; selectivity governed by I^2t ratio and TCC separation)."
          : `Upstream ${deviceTypeLabel(input.upstream_device_type)} instantaneous trip is disabled; short-time delay ${upStDelayS} s applies above ${round((upStPickupA ?? 0) / 1000, 2)} kA -> NO OVERLAP.`
        : instOverlap
          ? `Upstream instantaneous pickup ${round(upInstPickupKa ?? 0, 2)} kA <= I_sc ${round(faultKa, 2)} kA -> OVERLAP${overlapExemptBelowFloor ? ` (exempt below ${codeFloorTimeS} s floor; downstream clears in ${round(dnClearAtUpPickupS ?? 0, 3)} s)` : " (FAIL)"}.`
          : `Upstream instantaneous pickup ${round(upInstPickupKa ?? 0, 2)} kA > I_sc ${round(faultKa, 2)} kA -> NO OVERLAP.`,
      cite: [IEEE_242_BREAKER_CTI_CITE, sysCite],
    },
    ...faultLevels.map((f) => ({
      label: `TCC margin at ${f.label} (${f.currentKa} kA)`,
      detail: `t_up_min = ${f.upstreamTimeS} s, t_dn_clear = ${f.downstreamTimeS} s -> delta_t = ${f.marginS} s (${f.mode}) -> ${f.pass ? "PASS" : "FAIL"}.`,
      cite: primaryCite,
    })),
    {
      label: "Overall verdict",
      detail: `Status = ${status.toUpperCase()} (ratio ${ratioPass ? "PASS" : "FAIL"}, instantaneous ${instPass ? "PASS" : "FAIL"}, clearing margin ${marginCompliant ? "PASS" : "FAIL"}).`,
      cite: primaryCite,
    },
  ];

  const detail: SelectiveCoordinationDetail = {
    systemClass: input.system_class,
    systemClassLabel: systemClassLabel(input.system_class),
    mark: input.mark ?? null,
    basis: input.basis ?? null,
    systemVoltageV: voltageV,
    availableFaultKa: round(faultKa, 3),
    availableFaultA: round(faultA, 1),
    codeFloorTimeS,
    requiredCtiS,
    pairCategory,
    upstream: {
      mark: input.upstream_mark ?? null,
      deviceType: input.upstream_device_type,
      deviceLabel: deviceTypeLabel(input.upstream_device_type),
      ratingA: input.upstream_rating_a,
      instantaneousEnabled: upInstEnabled,
      instantaneousPickupMult: upInstMult,
      instantaneousPickupA: upInstPickupA,
      instantaneousPickupKa: upInstPickupKa === null ? null : round(upInstPickupKa, 3),
      shortTimePickupMult: upStPickupMult,
      shortTimePickupA: upStPickupA,
      shortTimeDelayS: upStDelayS,
    },
    downstream: {
      mark: input.downstream_mark ?? null,
      deviceType: input.downstream_device_type,
      deviceLabel: deviceTypeLabel(input.downstream_device_type),
      ratingA: input.downstream_rating_a,
      instantaneousPickupMult: dnInstMult,
      instantaneousPickupA: dnInstPickupA,
      clearingTimeOverrideS: dnClearOverrideS,
    },
    ratio: {
      actual: round(actualRatio, 4),
      required: round(ratioReq.required, 4),
      basis: ratioReq.basis,
      pass: ratioPass,
    },
    instantaneous: {
      applicable: instApplicable,
      overlap: instOverlap,
      overlapExemptBelowFloor,
      downstreamClearAtUpstreamPickupS: dnClearAtUpPickupS === null ? null : round(dnClearAtUpPickupS, 4),
      pass: instPass,
    },
    faultLevels,
    minClearingMarginS: round(minClearingMarginS, 4),
    marginCompliant,
    recommendations,
    status,
  };

  return { values, steps, issues, detail };
}

export const SELECTIVE_COORDINATION_EXAMPLE: z.input<typeof selectiveCoordinationInputSchema> = {
  system_class: "emergency_700",
  available_fault_ka: 35,
  system_voltage_v: 480,
  upstream_device_type: "fuse_class_j",
  upstream_rating_a: 400,
  downstream_device_type: "fuse_class_j",
  downstream_rating_a: 200,
  upstream_mark: "ATS-EM1 / F-400",
  downstream_mark: "EM-DP1 / F-200",
  mark: "SC-EM-01",
};

export const selectiveCoordinationCalc = defineCalc({
  id: SELECTIVE_COORDINATION_ID,
  version: "1.0.0",
  domain: "electrical",
  title: "Overcurrent protective device selective coordination (NEC 700/701/708/517, IEEE 242)",
  summary:
    "Evaluates an upstream/downstream overcurrent protective device (OCPD) series pair at a given bolted fault current per NEC 2023 §§700.32 (Emergency), 701.32 (Legally Required Standby), 708.54 (COPS), 517.31(G) (Health Care 0.10 s threshold), and IEEE Std 242 (Buff Book): checks ampere rating ratio (2:1 Class J/RK1/L, 4:1 Class RK5), breaker magnetic instantaneous pickup overlap versus available fault current, and time-current clearing margins across overload (6x), intermediate, and maximum bolted fault levels against the required coordinating time interval (CTI), with corrective actions.",
  codeFamily: null,
  needsModel: false,
  input: selectiveCoordinationInputSchema,
  example: SELECTIVE_COORDINATION_EXAMPLE,
  references: SELECTIVE_COORDINATION_REFERENCES,
  run: (input) => solveSelectiveCoordination(input),
});
