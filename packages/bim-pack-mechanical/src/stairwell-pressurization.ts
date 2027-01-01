// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { defineCalc, methodCite, type CalcIssue, type CalcOutput, type CalcStep, type CalcValue } from "@permitzip/bim-calc";
import { STAIRWELL_PRESSURIZATION_CALC_ID, STAIRWELL_PRESSURIZATION_VERSION } from "./stairwell-pressurization-id";
import { STAIRWELL_PRESSURIZATION_REFERENCES } from "./stairwell-pressurization-references";

/**
 * NFPA 92-2024 / IBC 2021 §909.20 / ASHRAE Handbook of Smoke Control
 * Engineering stairwell pressurization airflow, stack-effect pressure gradient,
 * door opening force, and barometric relief damper calculator
 * (`mech.stairwell_pressurization_nfpa92`).
 *
 * Shared pure solver invoked by both `CALC_POINT` and `CALC_SHEET_POINT` so
 * script runs and live calculation sheet blocks cannot diverge.
 */

/** NFPA 92-2024 Table 4.4.2.1.1 minimum design pressure difference (sprinklered building), in. w.g. */
export const NFPA92_MIN_DP_SPRINKLERED_INWC = 0.05;
/** NFPA 92-2024 Table 4.4.2.1.1 minimum design pressure difference (unsprinklered building), in. w.g. */
export const NFPA92_MIN_DP_UNSPRINKLERED_INWC = 0.10;
/** NFPA 92-2024 §4.4.2.2 / Table 4.4.2.1.1 general upper pressure difference cap, in. w.g. */
export const NFPA92_MAX_DP_CAP_INWC = 0.35;
/** IBC 2021 §1010.1.3 / NFPA 92 §4.4.2.2 standard maximum door opening force, lbf. */
export const NFPA92_DEFAULT_MAX_DOOR_FORCE_LBF = 30;
/** Exact IP force-pressure conversion constant K = 62.4 lb/ft³ / 12 in/ft = 5.20 lbf/(ft²·in. w.g.). */
export const NFPA92_DOOR_FORCE_K = 5.20;
/** ASHRAE Handbook of Smoke Control Engineering Ch. 4 stack effect constant (IP), in. w.g.·°R/ft. */
export const ASHRAE_STACK_EFFECT_COEFF = 7.64;
/** Rankine temperature offset from Fahrenheit (°R = °F + 459.67). */
export const RANKINE_OFFSET_F = 459.67;
/**
 * Standard NFPA 92 / ASHRAE orifice flow coefficient for air at standard density
 * (0.075 lb/ft³) and discharge coefficient C_d = 0.65:
 * exact 4005 × 0.65 = 2603.25, conventionally rounded to 2610 CFM/(ft²·√(in. w.g.)).
 */
export const NFPA92_ORIFICE_COEFF_IP = 2610;
/** Exact unrounded 4005 × 0.65 orifice product documented for audit transparency. */
export const NFPA92_ORIFICE_EXACT_PRODUCT = 4005 * 0.65;
/** Default open-door minimum average air velocity criterion (NFPA 92 §4.4.4), fpm. */
export const NFPA92_DEFAULT_OPEN_DOOR_VELOCITY_FPM = 200;
/** Default ASHRAE Handbook of Smoke Control Engineering duct-leakage & tolerance safety factor, %. */
export const ASHRAE_DEFAULT_SAFETY_FACTOR_PCT = 15;
/** Multi-injection advisory shaft height threshold (ft). */
export const MULTI_INJECTION_HEIGHT_THRESHOLD_FT = 100;
/** Multi-injection advisory story count threshold. */
export const MULTI_INJECTION_STORY_THRESHOLD = 8;
/** Typical ASHRAE multiple-injection vertical spacing (floors per injection zone). */
export const MULTI_INJECTION_FLOORS_PER_ZONE = 3;

/** ASHRAE Handbook of Smoke Control Engineering Table 4.1 stairwell wall leakage area ratios (A_leak / A_wall). */
export const WALL_LEAKAGE_RATIOS = {
  tight: 0.00011,
  average: 0.00035,
  loose: 0.0012,
} as const;

export type StairwellWallLeakageClass = keyof typeof WALL_LEAKAGE_RATIOS;

const trimmedText = (max: number) => z.string().trim().min(1).max(max);

export const stairwellPressurizationInputSchema = z
  .object({
    stair_name: trimmedText(160).optional().describe("Optional stairwell identifier or label for reporting (e.g. 'Stair A')."),
    basis: trimmedText(500).optional().describe("Optional design basis, climate, or adopted code note."),
    stories: z
      .number()
      .int("Story count must be an integer.")
      .min(2, "Stairwell pressurization requires at least 2 stories.")
      .max(80, "Story count must be <= 80.")
      .describe("Number of stories served by the pressurized stairwell shaft (integer 2..80)."),
    floor_to_floor_ft: z
      .number()
      .finite()
      .min(7, "Floor-to-floor height must be at least 7 ft.")
      .max(40, "Floor-to-floor height must be <= 40 ft.")
      .default(12)
      .describe("Typical floor-to-floor height in feet (default 12 ft)."),
    pressure_basis: z.enum(["nfpa92_barrier", "ibc_stair"]).default("nfpa92_barrier")
      .describe("NFPA 92 barrier comparison or IBC 2021 §909.20.5 stair pressurization alternative (full sprinklers, 0.10 to 0.35 in. w.g.)."),
    sprinklered: z
      .boolean()
      .default(true)
      .describe("Whether the building is fully sprinklered (governs NFPA 92 Table 4.4.2.1.1 min ΔP: 0.05 vs 0.10 in. w.g.)."),
    stair_doors_per_floor: z
      .number()
      .int("Stair doors per floor must be an integer.")
      .min(1, "At least 1 stair door per floor is required.")
      .max(4, "At most 4 stair doors per floor are supported.")
      .default(1)
      .describe("Number of stairwell doors per floor (default 1)."),
    door_width_in: z
      .number()
      .finite()
      .min(24, "Door width must be at least 24 in.")
      .max(60, "Door width must be <= 60 in.")
      .default(36)
      .describe("Stairwell door leaf width in inches (default 36 in)."),
    door_height_in: z
      .number()
      .finite()
      .min(72, "Door height must be at least 72 in.")
      .max(120, "Door height must be <= 120 in.")
      .default(84)
      .describe("Stairwell door leaf height in inches (default 84 in)."),
    door_closer_force_lbf: z
      .number()
      .finite()
      .min(5, "Door closer force must be at least 5 lbf.")
      .max(20, "Door closer force must be <= 20 lbf.")
      .default(12)
      .describe("Force required to overcome the door closer alone F_dc in lbf (default 12 lbf, range 5..20)."),
    door_handle_setback_in: z
      .number()
      .finite()
      .min(1, "Door handle setback must be at least 1 in.")
      .max(8, "Door handle setback must be <= 8 in.")
      .default(3)
      .describe("Distance from doorknob/pull bar to latch edge of door in inches (default 3 in)."),
    crack_gap_in: z
      .number()
      .finite()
      .min(0, "Door crack gap must be >= 0 in.")
      .max(1, "Door crack gap must be <= 1 in.")
      .default(0.125)
      .describe("Average perimeter and bottom undercut crack gap around a closed stairwell door in inches (default 0.125 in)."),
    wall_leakage_class: z
      .enum(["tight", "average", "loose"])
      .optional()
      .describe("ASHRAE Smoke Control Table 4.1 stairwell wall tightness class: 'tight' (0.00011), 'average' (0.00035), or 'loose' (0.0012)."),
    wall_leakage_ratio: z
      .number()
      .finite()
      .min(0, "Wall leakage ratio must be >= 0.")
      .max(0.01, "Wall leakage ratio must be <= 0.01.")
      .optional()
      .describe("Explicit stairwell wall leakage area ratio A_leak/A_wall (default 0.00035 average per ASHRAE Table 4.1)."),
    stair_wall_perimeter_ft: z
      .number()
      .finite()
      .min(16, "Stairwell wall perimeter must be at least 16 ft.")
      .max(200, "Stairwell wall perimeter must be <= 200 ft.")
      .default(44)
      .describe("Stairwell shaft enclosure wall perimeter per floor in feet (default 44 ft)."),
    open_doors_count: z
      .number()
      .int("Open doors count must be an integer.")
      .min(0, "Open doors count must be >= 0.")
      .max(6, "Open doors count must be <= 6.")
      .default(1)
      .describe("Simultaneously open stairwell doors (default 1 exterior exit door; e.g. 2 for exterior + fire-floor interior door)."),
    outdoor_temp_f: z
      .number()
      .finite()
      .min(-60, "Outdoor temperature must be >= -60 °F.")
      .max(140, "Outdoor temperature must be <= 140 °F.")
      .default(15)
      .describe("Outdoor design dry-bulb temperature in °F (default 15 °F winter design)."),
    indoor_temp_f: z
      .number()
      .finite()
      .min(32, "Indoor temperature must be >= 32 °F.")
      .max(110, "Indoor temperature must be <= 110 °F.")
      .default(70)
      .describe("Indoor / stairwell air temperature in °F (default 70 °F)."),
    target_min_dp_inwc: z
      .number()
      .finite()
      .min(0.01, "Target minimum pressure difference must be >= 0.01 in. w.g.")
      .max(0.35, "Target minimum pressure difference must be <= 0.35 in. w.g.")
      .optional()
      .describe("Optional minimum design pressure difference in in. w.g. (defaults to 0.05 sprinklered / 0.10 unsprinklered per NFPA 92 Table 4.4.2.1.1)."),
    max_door_force_lbf: z
      .number()
      .finite()
      .min(15, "Maximum door opening force must be >= 15 lbf.")
      .max(50, "Maximum door opening force must be <= 50 lbf.")
      .default(NFPA92_DEFAULT_MAX_DOOR_FORCE_LBF)
      .describe("Maximum allowable door opening force F_max in lbf (default 30 lbf per IBC §1010.1.3 / NFPA 92 §4.4.2.2)."),
    provided_supply_cfm: z
      .number()
      .finite()
      .positive("Provided fan supply airflow must be positive (CFM).")
      .max(500_000, "Provided fan supply airflow must be <= 500,000 CFM.")
      .optional()
      .describe("Optional provided pressurization fan supply airflow in CFM to verify against required supply airflow."),
    multiple_injection: z
      .boolean()
      .default(false)
      .describe("Whether balanced multiple supply injection points (every 3 floors) are provided to control vertical stack-effect variation."),
    open_door_velocity_min_fpm: z
      .number()
      .finite()
      .min(50, "Minimum open-door velocity must be >= 50 fpm.")
      .max(600, "Minimum open-door velocity must be <= 600 fpm.")
      .default(NFPA92_DEFAULT_OPEN_DOOR_VELOCITY_FPM)
      .describe("Minimum average air velocity through simultaneously open door(s) in fpm (default 200 fpm per NFPA 92 §4.4.4)."),
    safety_factor_pct: z
      .number()
      .finite()
      .min(0, "Safety factor must be >= 0%.")
      .max(50, "Safety factor must be <= 50%.")
      .default(ASHRAE_DEFAULT_SAFETY_FACTOR_PCT)
      .describe("Duct-leakage and construction-tolerance airflow safety factor in % (default 15% per ASHRAE Smoke Control Engineering)."),
  })
  .strict()
  .superRefine((input, ctx) => {
    if (input.open_doors_count > input.stories * input.stair_doors_per_floor) {
      ctx.addIssue({ code: "custom", path: ["open_doors_count"], message: "Open doors cannot exceed the total number of stair doors." });
    }
    if (input.pressure_basis === "ibc_stair" && !input.sprinklered) {
      ctx.addIssue({ code: "custom", path: ["sprinklered"], message: "IBC 2021 §909.20.5 stair pressurization alternative requires automatic sprinklers throughout." });
    }
    if (input.door_handle_setback_in >= input.door_width_in) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["door_handle_setback_in"],
        message: `Door handle setback (${input.door_handle_setback_in} in) must be strictly less than door width (${input.door_width_in} in).`,
      });
    }
    if (input.max_door_force_lbf <= input.door_closer_force_lbf) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["max_door_force_lbf"],
        message: `Maximum door opening force (${input.max_door_force_lbf} lbf) must exceed door closer force (${input.door_closer_force_lbf} lbf).`,
      });
    }
    if (input.wall_leakage_class !== undefined && input.wall_leakage_ratio !== undefined) {
      const classRatio = WALL_LEAKAGE_RATIOS[input.wall_leakage_class];
      if (Math.abs(input.wall_leakage_ratio - classRatio) / classRatio > 0.01) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["wall_leakage_ratio"],
          message: `Conflicting wall_leakage_class "${input.wall_leakage_class}" (${classRatio}) and explicit wall_leakage_ratio (${input.wall_leakage_ratio}). Provide one or matching values.`,
        });
      }
    }
  });

export type StairwellPressurizationInput = z.input<typeof stairwellPressurizationInputSchema>;
export type ParsedStairwellPressurizationInput = z.output<typeof stairwellPressurizationInputSchema>;
export type StairwellPressurizationStatus = "pass" | "fail";

export interface StairwellFloorProfileRow {
  readonly floor: number;
  readonly elevationFt: number;
  readonly injectionZone: number;
  readonly dpInWc: number;
  readonly doorOpeningForceLbf: number;
  readonly closedLeakageCfm: number;
  readonly exceedsMaxDp: boolean;
}

export interface StairwellPressurizationResult {
  readonly stairName: string | null;
  readonly basis: string | null;
  readonly status: StairwellPressurizationStatus;
  readonly geometry: {
    readonly stories: number;
    readonly floorToFloorFt: number;
    readonly shaftHeightFt: number;
    readonly sprinklered: boolean;
    readonly pressureBasis: "nfpa92_barrier" | "ibc_stair";
    readonly stairDoorsPerFloor: number;
    readonly doorWidthIn: number;
    readonly doorHeightIn: number;
    readonly doorWidthFt: number;
    readonly doorHeightFt: number;
    readonly doorAreaSf: number;
    readonly doorHandleSetbackIn: number;
    readonly doorCloserForceLbf: number;
    readonly crackGapIn: number;
    readonly doorCrackAreaSf: number;
    readonly stairWallPerimeterFt: number;
    readonly wallLeakageClass: StairwellWallLeakageClass | "custom";
    readonly wallLeakageRatio: number;
    readonly wallLeakageAreaPerFloorSf: number;
    readonly totalClosedLeakageAreaPerFloorSf: number;
    readonly openDoorsCount: number;
  };
  readonly climate: {
    readonly outdoorTempF: number;
    readonly indoorTempF: number;
    readonly outdoorTempR: number;
    readonly indoorTempR: number;
    readonly stackDirection: "normal_winter" | "reverse_summer" | "neutral";
  };
  readonly pressures: {
    readonly codeMinDpInWc: number;
    readonly minDesignDpInWc: number;
    readonly maxAllowableDpDoorInWc: number;
    readonly maxAllowableDpCapInWc: number;
    readonly maxAllowableDpInWc: number;
    readonly maxDpGovernedBy: "door_opening_force" | "nfpa92_cap";
    readonly stackDpInWc: number;
    readonly absStackDpInWc: number;
    readonly uncontrolledPeakDpInWc: number;
    readonly multipleInjection: boolean;
    readonly injectionZones: number;
    readonly controlledSpreadInWc: number;
    readonly peakDpInWc: number;
    readonly avgEffectiveDpInWc: number;
    readonly pressureWindowValid: boolean;
  };
  readonly doorForce: {
    readonly maxDoorForceLbf: number;
    readonly actualDoorForceLbf: number;
    readonly marginLbf: number;
    readonly doorForceOk: boolean;
  };
  readonly airflow: {
    readonly orificeCoeffIp: number;
    readonly orificeExactProduct: number;
    readonly closedDoorLeakageCfm: number;
    readonly openDoorVelocityMinFpm: number;
    readonly openDoorAirflowCfm: number;
    readonly baseDesignAirflowCfm: number;
    readonly safetyFactorPct: number;
    readonly requiredSupplyCfm: number;
    readonly providedSupplyCfm: number;
    readonly supplyAutoSized: boolean;
    readonly supplyAdequate: boolean;
    readonly supplyMarginCfm: number;
    readonly openDoorVelocityFpm: number | null;
    readonly openDoorVelocityOk: boolean;
  };
  readonly relief: {
    readonly reliefDamperOrMultiInjectionRequired: boolean;
    readonly uncontrolledExceedsMaxDp: boolean;
    readonly multiInjectionAdvisory: boolean;
    readonly reliefDamperAirflowCfm: number;
    readonly reliefDamperAreaSf: number;
  };
  readonly floors: readonly StairwellFloorProfileRow[];
  readonly assumptions: readonly string[];
}

const CITE_NFPA92_MIN = [
  methodCite("NFPA 92-2024 Table 4.4.2.1.1 / IBC 2021 §909.20.5", "NFPA 92 closed smoke barrier comparison vs IBC stair pressurization alternative (sprinklers throughout, 0.10–0.35 in. w.g.)"),
];
const CITE_NFPA92_DOOR_FORCE = [
  methodCite("NFPA 92-2024 §4.4.2.2 (Eq. 4.4.2.2) / IBC 2021 §1010.1.3", "Maximum allowable pressure difference from 30 lbf door opening force limit with K = 5.20 lbf/(ft²·in. w.g.) and 0.35 in. w.g. advisory upper cap"),
];
const CITE_STACK = [
  methodCite("NFPA 92-2024 §4.4.3 / ASHRAE Handbook of Smoke Control Engineering Ch. 4", "Hydrostatic stack-effect pressure difference ΔP_stack = 7.64·(1/T_out,R − 1/T_in,R)·H across full stairwell shaft height"),
];
const CITE_ORIFICE = [
  methodCite("NFPA 92-2024 §4.4.4 / ASHRAE Handbook of Smoke Control Engineering Ch. 4 & Ch. 10", "Orifice leakage flow Q = 2610·A·√ΔP (C_d = 0.65, 4005×0.65 = 2603.25 rounded to 2610), open-door airflow at >= 200 fpm, and 15% safety/duct-leakage allowance"),
];
const CITE_RELIEF = [
  methodCite("NFPA 92-2024 §4.6.4 / ASHRAE Handbook of Smoke Control Engineering Ch. 10", "Overpressurization relief via multiple-injection staging (shaft > 100 ft or > 8 stories) and barometric relief damper free area A_relief = Q_relief / (2610·√ΔP_max)"),
];

function roundTo(v: number, digits: number): number {
  const k = 10 ** digits;
  return Math.round(v * k) / k;
}

/**
 * Pure NFPA 92-2024 / IBC 2021 §909.20 stairwell pressurization solver.
 * Shared by both `mech.stairwell_pressurization_nfpa92` (`CALC_POINT`) and its
 * live calculation sheet block (`CALC_SHEET_POINT`).
 */
export function solveStairwellPressurization(
  input: ParsedStairwellPressurizationInput,
): CalcOutput<StairwellPressurizationResult> {
  input = stairwellPressurizationInputSchema.parse(input);
  const stories = input.stories;
  const floorToFloorFt = input.floor_to_floor_ft;
  const shaftHeightFt = stories * floorToFloorFt;
  const doorWidthFt = input.door_width_in / 12;
  const doorHeightFt = input.door_height_in / 12;
  const doorHandleSetbackFt = input.door_handle_setback_in / 12;
  const crackGapFt = input.crack_gap_in / 12;

  const doorAreaSf = doorWidthFt * doorHeightFt;
  const doorCrackAreaSf = 2 * (doorWidthFt + doorHeightFt) * crackGapFt;

  const explicitWallRatio = input.wall_leakage_ratio;
  const wallLeakageClass: StairwellWallLeakageClass | "custom" =
    input.wall_leakage_class !== undefined
      ? input.wall_leakage_class
      : explicitWallRatio !== undefined
        ? (Object.entries(WALL_LEAKAGE_RATIOS).find(([, r]) => Math.abs(r - explicitWallRatio) <= 1e-9)?.[0] as
            | StairwellWallLeakageClass
            | undefined) ?? "custom"
        : "average";
  const wallLeakageRatio = input.wall_leakage_ratio ?? WALL_LEAKAGE_RATIOS[wallLeakageClass === "custom" ? "average" : wallLeakageClass];
  const wallLeakageAreaPerFloorSf = input.stair_wall_perimeter_ft * floorToFloorFt * wallLeakageRatio;
  const totalClosedLeakageAreaPerFloorSf = input.stair_doors_per_floor * doorCrackAreaSf + wallLeakageAreaPerFloorSf;

  // NFPA 92 Table 4.4.2.1.1 min ΔP & Eq. 4.4.2.2 max ΔP
  const ibcStair = input.pressure_basis === "ibc_stair";
  const codeMinDpInWc = ibcStair ? 0.10 : input.sprinklered ? NFPA92_MIN_DP_SPRINKLERED_INWC : NFPA92_MIN_DP_UNSPRINKLERED_INWC;
  const minDesignDpInWc = input.target_min_dp_inwc ?? codeMinDpInWc;
  const maxAllowableDpDoorInWc =
    (2 * (input.max_door_force_lbf - input.door_closer_force_lbf) * (doorWidthFt - doorHandleSetbackFt)) /
    (NFPA92_DOOR_FORCE_K * doorWidthFt * doorAreaSf);
  const maxAllowableDpInWc = Math.min(maxAllowableDpDoorInWc, NFPA92_MAX_DP_CAP_INWC);
  const maxDpGovernedBy: "door_opening_force" | "nfpa92_cap" =
    maxAllowableDpDoorInWc <= NFPA92_MAX_DP_CAP_INWC ? "door_opening_force" : "nfpa92_cap";
  const meetsCodeMin = minDesignDpInWc >= codeMinDpInWc - 1e-9;
  const pressureWindowValid = meetsCodeMin && minDesignDpInWc < maxAllowableDpInWc - 1e-9;

  // Stack effect gradient across full shaft height
  const outdoorTempR = input.outdoor_temp_f + RANKINE_OFFSET_F;
  const indoorTempR = input.indoor_temp_f + RANKINE_OFFSET_F;
  const stackDpInWc = ASHRAE_STACK_EFFECT_COEFF * (1 / outdoorTempR - 1 / indoorTempR) * shaftHeightFt;
  const absStackDpInWc = Math.abs(stackDpInWc);
  const stackDirection: "normal_winter" | "reverse_summer" | "neutral" =
    Math.abs(stackDpInWc) < 1e-6 ? "neutral" : stackDpInWc > 0 ? "normal_winter" : "reverse_summer";

  const uncontrolledPeakDpInWc = minDesignDpInWc + absStackDpInWc;
  const injectionZones = input.multiple_injection ? Math.max(2, Math.ceil(stories / MULTI_INJECTION_FLOORS_PER_ZONE)) : 1;
  const controlledSpreadInWc = absStackDpInWc / injectionZones;
  const peakDpInWc = minDesignDpInWc + controlledSpreadInWc;

  // Per-floor pressure, opening force, and closed-door orifice leakage profile
  const floors: StairwellFloorProfileRow[] = [];
  let closedDoorLeakageCfm = 0;
  let closedLeakageCappedCfm = 0;
  let dpSum = 0;

  for (let floor = 1; floor <= stories; floor++) {
    let frac: number;
    let injectionZone = 1;
    if (!input.multiple_injection) {
      frac = stackDpInWc >= 0 ? (floor - 1) / (stories - 1) : (stories - floor) / (stories - 1);
    } else {
      const zIdx = Math.min(injectionZones - 1, Math.floor(((floor - 1) * injectionZones) / stories));
      injectionZone = zIdx + 1;
      // Invert floor((floor - 1) * zones / stories) exactly. Using floor for
      // both endpoints assigns the final floor of uneven zones a fraction > 1.
      const zStart = Math.ceil((zIdx * stories) / injectionZones) + 1;
      const zEnd = Math.ceil(((zIdx + 1) * stories) / injectionZones);
      const localSpan = Math.max(1, zEnd - zStart);
      const rawFrac = zEnd === zStart ? 0.5 : (floor - zStart) / localSpan;
      frac = stackDpInWc >= 0 ? rawFrac : 1 - rawFrac;
    }

    const dpInWc = minDesignDpInWc + frac * controlledSpreadInWc;
    const doorOpeningForceLbf =
      input.door_closer_force_lbf +
      (NFPA92_DOOR_FORCE_K * doorWidthFt * doorAreaSf * dpInWc) / (2 * (doorWidthFt - doorHandleSetbackFt));
    const floorLeakageCfm = NFPA92_ORIFICE_COEFF_IP * totalClosedLeakageAreaPerFloorSf * Math.sqrt(dpInWc);
    const floorCappedLeakageCfm =
      NFPA92_ORIFICE_COEFF_IP * totalClosedLeakageAreaPerFloorSf * Math.sqrt(Math.min(dpInWc, maxAllowableDpInWc));

    dpSum += dpInWc;
    closedDoorLeakageCfm += floorLeakageCfm;
    closedLeakageCappedCfm += floorCappedLeakageCfm;
    floors.push({
      floor,
      elevationFt: (floor - 1) * floorToFloorFt,
      injectionZone,
      dpInWc,
      doorOpeningForceLbf,
      closedLeakageCfm: floorLeakageCfm,
      exceedsMaxDp: dpInWc > maxAllowableDpInWc + 1e-9,
    });
  }

  const avgEffectiveDpInWc = dpSum / stories;

  // Open-door airflow & required fan supply
  const openDoorAirflowCfm = input.open_doors_count * doorAreaSf * input.open_door_velocity_min_fpm;
  const baseDesignAirflowCfm = closedDoorLeakageCfm + openDoorAirflowCfm;
  const safetyMultiplier = 1 + input.safety_factor_pct / 100;
  const requiredSupplyCfm = baseDesignAirflowCfm * safetyMultiplier;

  const supplyAutoSized = input.provided_supply_cfm === undefined;
  const providedSupplyCfm = input.provided_supply_cfm ?? requiredSupplyCfm;
  const supplyMarginCfm = providedSupplyCfm - requiredSupplyCfm;
  const supplyAdequate = supplyMarginCfm >= -1e-6;

  // Delivered net shaft airflow & open-door velocity
  const deliveredNetAirflowCfm = providedSupplyCfm / safetyMultiplier;
  const availableOpenDoorAirflowCfm = Math.max(0, deliveredNetAirflowCfm - closedDoorLeakageCfm);
  const openDoorVelocityFpm =
    input.open_doors_count > 0 ? availableOpenDoorAirflowCfm / (input.open_doors_count * doorAreaSf) : null;
  const openDoorVelocityOk =
    input.open_doors_count === 0 || (openDoorVelocityFpm !== null && openDoorVelocityFpm >= input.open_door_velocity_min_fpm - 1e-6);

  // Peak door opening force & overpressurization relief
  const actualDoorForceLbf =
    input.door_closer_force_lbf +
    (NFPA92_DOOR_FORCE_K * doorWidthFt * doorAreaSf * peakDpInWc) / (2 * (doorWidthFt - doorHandleSetbackFt));
  const doorForceMarginLbf = input.max_door_force_lbf - actualDoorForceLbf;
  const doorForceOk = actualDoorForceLbf <= input.max_door_force_lbf + 1e-9 && peakDpInWc <= maxAllowableDpInWc + 1e-9;

  const uncontrolledExceedsMaxDp = uncontrolledPeakDpInWc > maxAllowableDpInWc + 1e-9;
  const reliefDamperOrMultiInjectionRequired = peakDpInWc > maxAllowableDpInWc + 1e-9;
  const multiInjectionAdvisory =
    (shaftHeightFt > MULTI_INJECTION_HEIGHT_THRESHOLD_FT || stories > MULTI_INJECTION_STORY_THRESHOLD) &&
    !input.multiple_injection;

  const reliefDamperAirflowCfm = reliefDamperOrMultiInjectionRequired
    ? Math.max(0, deliveredNetAirflowCfm - closedLeakageCappedCfm)
    : 0;
  const reliefDamperAreaSf =
    reliefDamperOrMultiInjectionRequired && maxAllowableDpInWc > 0
      ? reliefDamperAirflowCfm / (NFPA92_ORIFICE_COEFF_IP * Math.sqrt(maxAllowableDpInWc))
      : 0;

  const status: StairwellPressurizationStatus =
    pressureWindowValid && doorForceOk && supplyAdequate && openDoorVelocityOk ? "pass" : "fail";

  // Diagnostic issues
  const issues: CalcIssue[] = [];
  if (!ibcStair) {
    issues.push({
      severity: "info",
      message: "NFPA 92 barrier comparison only. Confirm the minimum for the actual ceiling height. For the IBC 2021 §909.20.5 stair alternative, select ibc_stair (fully sprinklered, 0.10 to 0.35 in. w.g.).",
      cite: CITE_NFPA92_MIN,
    });
  }
  if (!meetsCodeMin) {
    issues.push({
      severity: "error",
      message: `Target minimum pressure difference (${minDesignDpInWc.toFixed(3)} in. w.g.) is below the ${ibcStair ? "IBC 2021 §909.20.5" : "NFPA 92 Table 4.4.2.1.1"} code minimum of ${codeMinDpInWc.toFixed(2)} in. w.g. for ${input.sprinklered ? "a sprinklered" : "an unsprinklered"} building.`,
      cite: CITE_NFPA92_MIN,
    });
  }
  if (minDesignDpInWc >= maxAllowableDpInWc - 1e-9) {
    issues.push({
      severity: "error",
      message: `Infeasible design pressure window: minimum ΔP (${minDesignDpInWc.toFixed(3)} in. w.g.) meets or exceeds maximum allowable ΔP (${maxAllowableDpInWc.toFixed(4)} in. w.g.). Reduce door closer force or review door hardware.`,
      cite: CITE_NFPA92_DOOR_FORCE,
    });
  }
  if (!doorForceOk) {
    issues.push({
      severity: "error",
      message: `Peak shaft pressure difference (${peakDpInWc.toFixed(4)} in. w.g.) exceeds maximum allowable ${maxAllowableDpInWc.toFixed(4)} in. w.g. (peak door opening force ${actualDoorForceLbf.toFixed(2)} lbf vs ${input.max_door_force_lbf.toFixed(1)} lbf limit). Provide multiple-point injection and/or barometric relief damper (${reliefDamperAreaSf.toFixed(2)} ft² free area for ${Math.round(reliefDamperAirflowCfm).toLocaleString("en-US")} CFM relief).`,
      cite: [...CITE_NFPA92_DOOR_FORCE, ...CITE_RELIEF],
    });
  }
  if (!supplyAdequate) {
    issues.push({
      severity: "error",
      message: `Provided fan supply (${Math.round(providedSupplyCfm).toLocaleString("en-US")} CFM) is below required supply (${Math.round(requiredSupplyCfm).toLocaleString("en-US")} CFM; shortfall ${Math.round(Math.abs(supplyMarginCfm)).toLocaleString("en-US")} CFM).${openDoorVelocityFpm !== null ? ` Resulting open-door velocity ${openDoorVelocityFpm.toFixed(1)} fpm falls below ${input.open_door_velocity_min_fpm} fpm criterion.` : ""}`,
      cite: CITE_ORIFICE,
    });
  }
  if (multiInjectionAdvisory) {
    issues.push({
      severity: "warning",
      message: `Shaft height (${shaftHeightFt.toFixed(0)} ft, ${stories} stories) exceeds the ${MULTI_INJECTION_HEIGHT_THRESHOLD_FT} ft / ${MULTI_INJECTION_STORY_THRESHOLD}-story single-injection advisory threshold. Multiple supply injection points (every ${MULTI_INJECTION_FLOORS_PER_ZONE} floors) and shaft friction/CONTAM network analysis are recommended.`,
      cite: CITE_RELIEF,
    });
  }
  if (maxDpGovernedBy === "nfpa92_cap") {
    issues.push({
      severity: "info",
      message: `Door opening force formula permits ${maxAllowableDpDoorInWc.toFixed(4)} in. w.g., capped at the NFPA 92 ${NFPA92_MAX_DP_CAP_INWC.toFixed(2)} in. w.g. advisory upper limit unless hardware/closer behavior is specifically justified.`,
      cite: CITE_NFPA92_DOOR_FORCE,
    });
  }

  const assumptions: string[] = [
    `Orifice leakage uses Q = ${NFPA92_ORIFICE_COEFF_IP}·A·√ΔP (standard NFPA 92 rounded value of 4005 × C_d = 4005 × 0.65 = ${NFPA92_ORIFICE_EXACT_PRODUCT.toFixed(2)} at standard air density 0.075 lb/ft³).`,
    `Door opening force uses NFPA 92 Eq. 4.4.2.2 with K = ${NFPA92_DOOR_FORCE_K.toFixed(2)} lbf/(ft²·in. w.g.) and ${NFPA92_MAX_DP_CAP_INWC.toFixed(2)} in. w.g. advisory upper cap.`,
    `Stack-effect gradient uses ΔP_stack = ${ASHRAE_STACK_EFFECT_COEFF}·(1/T_out,R − 1/T_in,R)·H with T_R = T_F + ${RANKINE_OFFSET_F}; shaft friction loss and wind effects are neglected in this analytical screening.`,
    `Required fan supply includes a ${input.safety_factor_pct}% ASHRAE duct-leakage and construction-tolerance safety factor; closed-door overpressurization control (VFD static-pressure modulation, bypass damper, or barometric relief) is still required when open door(s) close.`,
    "For tall or complex stairwells (> 100 ft, > 8 stories, vestibule combinations, or exterior wind exposure), verify final fan/damper controls with a multi-zone airflow network model (e.g., CONTAM).",
  ];

  const steps: CalcStep[] = [
    {
      label: "Stairwell shaft & leakage geometry",
      detail: `${stories} stories × ${floorToFloorFt} ft = ${shaftHeightFt.toFixed(1)} ft shaft; door ${input.door_width_in}×${input.door_height_in} in (A_d = ${doorAreaSf.toFixed(2)} ft², crack ${input.crack_gap_in} in -> A_crack = ${doorCrackAreaSf.toFixed(4)} ft²); wall ${input.stair_wall_perimeter_ft} ft × ${floorToFloorFt} ft × ${wallLeakageRatio} (${wallLeakageClass}) = ${wallLeakageAreaPerFloorSf.toFixed(4)} ft²; total closed leakage area = ${totalClosedLeakageAreaPerFloorSf.toFixed(4)} ft²/floor.`,
      cite: CITE_ORIFICE,
    },
    {
      label: "Allowable pressure window & door opening force (NFPA 92 Eq. 4.4.2.2)",
      detail: `Minimum ΔP = ${minDesignDpInWc.toFixed(3)} in. w.g. (${input.sprinklered ? "sprinklered" : "unsprinklered"} code min ${codeMinDpInWc.toFixed(2)} in. w.g.); ΔP_max,door = 2(${input.max_door_force_lbf} − ${input.door_closer_force_lbf})(${doorWidthFt.toFixed(2)} − ${doorHandleSetbackFt.toFixed(3)}) / (${NFPA92_DOOR_FORCE_K.toFixed(2)} × ${doorWidthFt.toFixed(2)} × ${doorAreaSf.toFixed(2)}) = ${maxAllowableDpDoorInWc.toFixed(4)} in. w.g.; governing ΔP_max = ${maxAllowableDpInWc.toFixed(4)} in. w.g.`,
      cite: [...CITE_NFPA92_MIN, ...CITE_NFPA92_DOOR_FORCE],
    },
    {
      label: "Stack-effect pressure gradient & peak shaft pressure",
      detail: `T_out = ${input.outdoor_temp_f} °F (${outdoorTempR.toFixed(2)} °R), T_in = ${input.indoor_temp_f} °F (${indoorTempR.toFixed(2)} °R) -> ΔP_stack = ${stackDpInWc >= 0 ? "+" : ""}${stackDpInWc.toFixed(4)} in. w.g. (${stackDirection}). Uncontrolled spread = ${uncontrolledPeakDpInWc.toFixed(4)} in. w.g.; ${input.multiple_injection ? `multiple injection (${injectionZones} zones)` : "single-point injection"} yields peak ΔP = ${peakDpInWc.toFixed(4)} in. w.g. and peak door force F = ${actualDoorForceLbf.toFixed(2)} lbf (limit ${input.max_door_force_lbf} lbf).`,
      cite: [...CITE_STACK, ...CITE_NFPA92_DOOR_FORCE],
    },
    {
      label: "Closed-door leakage, open-door airflow & fan supply sizing",
      detail: `Integrated closed-door + wall leakage across ${stories} floors (avg ΔP = ${avgEffectiveDpInWc.toFixed(4)} in. w.g.) = ${closedDoorLeakageCfm.toFixed(1)} CFM; ${input.open_doors_count} open door(s) at ${input.open_door_velocity_min_fpm} fpm = ${openDoorAirflowCfm.toFixed(1)} CFM; subtotal = ${baseDesignAirflowCfm.toFixed(1)} CFM; with ${input.safety_factor_pct}% safety factor -> required supply = ${requiredSupplyCfm.toFixed(1)} CFM (${supplyAutoSized ? "auto-sized" : `provided ${providedSupplyCfm.toFixed(1)} CFM, ${supplyAdequate ? "adequate" : "shortfall"}`}).`,
      cite: CITE_ORIFICE,
    },
    {
      label: "Overpressurization relief & multi-injection assessment",
      detail: reliefDamperOrMultiInjectionRequired
        ? `Peak ΔP exceeds ΔP_max: relief airflow = ${reliefDamperAirflowCfm.toFixed(1)} CFM -> barometric relief damper free area = ${reliefDamperAreaSf.toFixed(3)} ft² (or implement multiple injection).`
        : `Peak ΔP (${peakDpInWc.toFixed(4)} in. w.g.) remains within ΔP_max (${maxAllowableDpInWc.toFixed(4)} in. w.g.); no stack-induced overpressurization relief area required.`,
      cite: CITE_RELIEF,
    },
  ];

  const values: CalcValue[] = [
    { key: "pressure_basis", label: "Pressure criterion", value: input.pressure_basis, unit: null, cite: CITE_NFPA92_MIN },
    { key: "status", label: "Selected pressure, force and airflow criteria", value: status, unit: null, cite: [...CITE_NFPA92_MIN, ...CITE_NFPA92_DOOR_FORCE, ...CITE_ORIFICE] },
    { key: "shaft_height_ft", label: "Total stairwell shaft height H", value: roundTo(shaftHeightFt, 2), unit: "ft", cite: CITE_STACK },
    { key: "door_area_sf", label: "Single stairwell door area A_d", value: roundTo(doorAreaSf, 3), unit: "ft2", cite: CITE_NFPA92_DOOR_FORCE },
    { key: "door_crack_area_sf", label: "Closed door perimeter crack area A_crack", value: roundTo(doorCrackAreaSf, 5), unit: "ft2", cite: CITE_ORIFICE },
    { key: "wall_leakage_area_per_floor_sf", label: "Shaft wall leakage area per floor A_wall", value: roundTo(wallLeakageAreaPerFloorSf, 5), unit: "ft2", cite: CITE_ORIFICE },
    { key: "total_closed_leakage_area_per_floor_sf", label: "Total closed leakage area per floor", value: roundTo(totalClosedLeakageAreaPerFloorSf, 5), unit: "ft2", cite: CITE_ORIFICE },
    { key: "min_design_dp_inwc", label: "Minimum design pressure difference ΔP_min", value: roundTo(minDesignDpInWc, 4), unit: "in_wc", cite: CITE_NFPA92_MIN },
    { key: "max_allowable_dp_door_inwc", label: "Door-force maximum ΔP (NFPA 92 Eq. 4.4.2.2)", value: roundTo(maxAllowableDpDoorInWc, 5), unit: "in_wc", cite: CITE_NFPA92_DOOR_FORCE },
    { key: "max_allowable_dp_inwc", label: "Governing maximum allowable ΔP_max", value: roundTo(maxAllowableDpInWc, 5), unit: "in_wc", cite: CITE_NFPA92_DOOR_FORCE },
    { key: "stack_dp_inwc", label: "Full-shaft stack-effect pressure difference ΔP_stack", value: roundTo(stackDpInWc, 5), unit: "in_wc", cite: CITE_STACK },
    { key: "uncontrolled_peak_dp_inwc", label: "Uncontrolled single-injection peak ΔP", value: roundTo(uncontrolledPeakDpInWc, 5), unit: "in_wc", cite: CITE_STACK },
    { key: "injection_zones", label: "Supply injection zones", value: injectionZones, unit: "ea", cite: CITE_RELIEF },
    { key: "peak_dp_inwc", label: "Effective peak shaft pressure difference ΔP_peak", value: roundTo(peakDpInWc, 5), unit: "in_wc", cite: [...CITE_STACK, ...CITE_RELIEF] },
    { key: "avg_effective_dp_inwc", label: "Average effective shaft pressure difference", value: roundTo(avgEffectiveDpInWc, 5), unit: "in_wc", cite: CITE_ORIFICE },
    { key: "actual_door_force_lbf", label: "Peak door opening force F_peak", value: roundTo(actualDoorForceLbf, 3), unit: "lbf", cite: CITE_NFPA92_DOOR_FORCE },
    { key: "closed_door_leakage_cfm", label: "Integrated closed-door & wall leakage airflow", value: roundTo(closedDoorLeakageCfm, 1), unit: "cfm", cite: CITE_ORIFICE },
    { key: "open_door_airflow_cfm", label: "Open-door smoke-control airflow", value: roundTo(openDoorAirflowCfm, 1), unit: "cfm", cite: CITE_ORIFICE },
    { key: "required_supply_cfm", label: "Required pressurization fan supply airflow", value: roundTo(requiredSupplyCfm, 1), unit: "cfm", cite: CITE_ORIFICE },
    { key: "provided_supply_cfm", label: "Provided pressurization fan supply airflow", value: roundTo(providedSupplyCfm, 1), unit: "cfm", cite: CITE_ORIFICE },
    { key: "open_door_velocity_fpm", label: "Achieved average open-door air velocity", value: openDoorVelocityFpm === null ? null : roundTo(openDoorVelocityFpm, 2), unit: "fpm", cite: CITE_ORIFICE },
    { key: "relief_damper_airflow_cfm", label: "Required barometric relief damper airflow", value: roundTo(reliefDamperAirflowCfm, 1), unit: "cfm", cite: CITE_RELIEF },
    { key: "relief_damper_area_sf", label: "Required barometric relief damper free area", value: roundTo(reliefDamperAreaSf, 3), unit: "ft2", cite: CITE_RELIEF },
    { key: "relief_damper_or_multi_injection_required", label: "Relief damper or multi-injection required", value: reliefDamperOrMultiInjectionRequired, unit: null, cite: CITE_RELIEF },
    { key: "multi_injection_advisory", label: "Multi-injection advisory (> 100 ft or > 8 stories)", value: multiInjectionAdvisory, unit: null, cite: CITE_RELIEF },
    { key: "door_force_ok", label: "Peak door opening force within limit", value: doorForceOk, unit: null, cite: CITE_NFPA92_DOOR_FORCE },
    { key: "supply_adequate", label: "Provided fan supply meets requirement", value: supplyAdequate, unit: null, cite: CITE_ORIFICE },
  ];

  const detail: StairwellPressurizationResult = {
    stairName: input.stair_name ?? null,
    basis: input.basis ?? null,
    status,
    geometry: {
      stories,
      floorToFloorFt,
      shaftHeightFt,
      sprinklered: input.sprinklered,
      pressureBasis: input.pressure_basis,
      stairDoorsPerFloor: input.stair_doors_per_floor,
      doorWidthIn: input.door_width_in,
      doorHeightIn: input.door_height_in,
      doorWidthFt,
      doorHeightFt,
      doorAreaSf,
      doorHandleSetbackIn: input.door_handle_setback_in,
      doorCloserForceLbf: input.door_closer_force_lbf,
      crackGapIn: input.crack_gap_in,
      doorCrackAreaSf,
      stairWallPerimeterFt: input.stair_wall_perimeter_ft,
      wallLeakageClass,
      wallLeakageRatio,
      wallLeakageAreaPerFloorSf,
      totalClosedLeakageAreaPerFloorSf,
      openDoorsCount: input.open_doors_count,
    },
    climate: {
      outdoorTempF: input.outdoor_temp_f,
      indoorTempF: input.indoor_temp_f,
      outdoorTempR,
      indoorTempR,
      stackDirection,
    },
    pressures: {
      codeMinDpInWc,
      minDesignDpInWc,
      maxAllowableDpDoorInWc,
      maxAllowableDpCapInWc: NFPA92_MAX_DP_CAP_INWC,
      maxAllowableDpInWc,
      maxDpGovernedBy,
      stackDpInWc,
      absStackDpInWc,
      uncontrolledPeakDpInWc,
      multipleInjection: input.multiple_injection,
      injectionZones,
      controlledSpreadInWc,
      peakDpInWc,
      avgEffectiveDpInWc,
      pressureWindowValid,
    },
    doorForce: {
      maxDoorForceLbf: input.max_door_force_lbf,
      actualDoorForceLbf,
      marginLbf: doorForceMarginLbf,
      doorForceOk,
    },
    airflow: {
      orificeCoeffIp: NFPA92_ORIFICE_COEFF_IP,
      orificeExactProduct: NFPA92_ORIFICE_EXACT_PRODUCT,
      closedDoorLeakageCfm,
      openDoorVelocityMinFpm: input.open_door_velocity_min_fpm,
      openDoorAirflowCfm,
      baseDesignAirflowCfm,
      safetyFactorPct: input.safety_factor_pct,
      requiredSupplyCfm,
      providedSupplyCfm,
      supplyAutoSized,
      supplyAdequate,
      supplyMarginCfm,
      openDoorVelocityFpm,
      openDoorVelocityOk,
    },
    relief: {
      reliefDamperOrMultiInjectionRequired,
      uncontrolledExceedsMaxDp,
      multiInjectionAdvisory,
      reliefDamperAirflowCfm,
      reliefDamperAreaSf,
    },
    floors,
    assumptions,
  };

  return { values, steps, issues, detail };
}

export const stairwellPressurizationCalc = defineCalc({
  id: STAIRWELL_PRESSURIZATION_CALC_ID,
  version: STAIRWELL_PRESSURIZATION_VERSION,
  domain: "mechanical",
  title: "Stairwell pressurization, stack effect & door opening force (NFPA 92-2024 / IBC §909.20)",
  summary:
    "Computes stairwell smoke-control pressurization per NFPA 92-2024, IBC 2021 §909.20, and ASHRAE Handbook of Smoke Control Engineering: maximum allowable pressure difference from door opening force (Eq. 4.4.2.2), winter/summer hydrostatic stack effect across shaft height, per-floor orifice leakage (Q = 2610·A·√ΔP) plus open-door airflow and 15% safety factor, achieved open-door air velocity, multiple-injection staging, and barometric relief damper free area.",
  codeFamily: null,
  needsModel: false,
  input: stairwellPressurizationInputSchema,
  example: {
    stair_name: "Stair A (8-Story Office)",
    pressure_basis: "ibc_stair",
    basis: "NFPA 92-2024 / IBC 2021 §909.20 winter design: 15 °F outdoor, 70 °F indoor, sprinklered, 1 open exit door",
    stories: 8,
    floor_to_floor_ft: 12,
    sprinklered: true,
    stair_doors_per_floor: 1,
    door_width_in: 36,
    door_height_in: 84,
    door_closer_force_lbf: 12,
    door_handle_setback_in: 3,
    crack_gap_in: 0.125,
    wall_leakage_ratio: 0.00035,
    stair_wall_perimeter_ft: 44,
    open_doors_count: 1,
    outdoor_temp_f: 15,
    indoor_temp_f: 70,
    max_door_force_lbf: 30,
    multiple_injection: false,
  },
  references: STAIRWELL_PRESSURIZATION_REFERENCES,
  run(input) {
    return solveStairwellPressurization(input);
  },
});

export const STAIRWELL_PRESSURIZATION_CALCS = [stairwellPressurizationCalc] as const;
