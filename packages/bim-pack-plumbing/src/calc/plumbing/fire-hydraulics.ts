// SPDX-License-Identifier: Apache-2.0
import { convert } from "@permitzip/bim-units";
import { z } from "zod";
import { defineCalc, round, type CalcIssue, type CalcOutput, type CalcStep, type CalcValue, type Citation } from "@permitzip/bim-calc";
import { FIRE_HYDRAULICS_CALC_ID, FIRE_HYDRAULICS_CALC_VERSION } from "./fire-hydraulics-id";
import { FIRE_HYDRAULICS_REFERENCES } from "./fire-hydraulics-references";

/**
 * `plumbing.fire_hydraulics`: NFPA 13 (2022) Hazen-Williams fire sprinkler
 * remote branch-line and feed-main hydraulic demand calculator.
 *
 * Implements:
 * - Hazen-Williams friction loss (NFPA 13 §28.2.2.1):
 *     p = 4.52 * Q^1.85 / (C^1.85 * d^4.87)  [psi/ft]
 * - Fitting equivalent pipe lengths (NFPA 13 Table 28.2.3.1.1, C=120 base)
 *   with C-value multiplier (C / 120)^1.85 (NFPA 13 Table 28.2.3.2.1)
 * - Remote branch-line pressure balancing from remote end head #1 back to the
 *   cross main (NFPA 13 §28.2.4) with the 7.0 psi minimum operating pressure
 *   floor (§28.2.4.11)
 * - Cross main, feed main, riser, and underground pipe segments with static
 *   elevation head (0.433 psi/ft) and explicit device/backflow fixed losses
 * - Water supply curve comparison at combined sprinkler + hose flow
 *   (NFPA 13 §28.2.2.1): P_avail = P_s - (P_s - P_r) * (Q_total / Q_test)^1.85
 *
 * Scope: tree and remote-branch hydraulic demand. Looped or gridded networks
 * requiring Hardy-Cross iterative flow redistribution are out of scope.
 */

export { FIRE_HYDRAULICS_CALC_ID, FIRE_HYDRAULICS_CALC_VERSION, FIRE_HYDRAULICS_SHEET_ID } from "./fire-hydraulics-id";

export const NFPA13_STATIC_PSI_PER_FT = 0.433;
export const NFPA13_MIN_OPERATING_PSI = 7.0;
export const NFPA13_VELOCITY_ELEVATED_FPS = 20;
export const NFPA13_VELOCITY_HIGH_FPS = 32;
const GPM_PER_CFS = 448.8311688;

const nfpa = (clause: string, detail: string): Citation => ({
  source: "code",
  code: "NFPA 13",
  edition: "2022",
  clause,
  detail,
  text: `NFPA 13 (2022) ${clause}: ${detail}`,
});

const CITE_HAZEN = nfpa("§28.2.2.1", "Hazen-Williams friction loss p = 4.52 Q^1.85 / (C^1.85 d^4.87) psi/ft");
const CITE_C_TABLE = nfpa("Table 28.2.2.1", "Hazen-Williams C values by pipe material and system type");
const CITE_FITTINGS = nfpa("Table 28.2.3.1.1", "Equivalent Schedule 40 steel pipe length for fittings and valves (C=120 base)");
const CITE_FITTING_C = nfpa("Table 28.2.3.2.1", "C-value equivalent-length multiplier (C / 120)^1.85");
const CITE_FITTING_MFG = nfpa("§28.2.3.1.3", "Valve and device friction loss / equivalent length per manufacturer data");
const CITE_BRANCH = nfpa("§28.2.4", "Remote branch-line hydraulic K-factor discharge balancing Q = K * sqrt(P)");
const CITE_MIN_P = nfpa("§28.2.4.11", "Minimum operating pressure of 7.0 psi for any sprinkler");
const CITE_ELEV = nfpa("§28.2.2.2", "Static elevation pressure change Pe = 0.433 * elevation_rise_ft psi");
const CITE_SUPPLY = nfpa("§28.2.2.1", "Water supply curve P_avail = P_s - (P_s - P_r) * (Q_total / Q_test)^1.85");
const CITE_VELOCITY: Citation = {
  source: "method",
  code: "Continuity",
  edition: null,
  clause: "V = Q / A",
  detail: "Pipe fluid velocity in ft/s from Q (gpm) and actual internal diameter d (in)",
  text: "Continuity (V = Q / A): Pipe velocity ft/s from flow (gpm) and actual bore (in)",
};

export const FIRE_PIPE_SCHEDULES = [
  "sch40_steel",
  "sch10_steel",
  "cpvc",
  "copper_l",
  "copper_k",
  "ductile_iron_cl52",
] as const;
export type FirePipeSchedule = (typeof FIRE_PIPE_SCHEDULES)[number];

export const FIRE_HAZARD_CLASSES = [
  "light",
  "ordinary_1",
  "ordinary_2",
  "extra_1",
  "extra_2",
  "custom",
] as const;
export type FireHazardClass = (typeof FIRE_HAZARD_CLASSES)[number];

export const FIRE_SYSTEM_TYPES = ["wet", "dry"] as const;
export type FireSystemType = (typeof FIRE_SYSTEM_TYPES)[number];

export const FIRE_FITTING_KINDS = [
  "elbow_45",
  "elbow_90",
  "elbow_90_long",
  "tee_90",
  "butterfly_valve",
  "gate_valve",
  "swing_check",
  "alarm_valve",
  "custom",
] as const;
export type FireFittingKind = (typeof FIRE_FITTING_KINDS)[number];

export const FIRE_PIPE_SCHEDULE_LABELS: Readonly<Record<FirePipeSchedule, string>> = {
  sch40_steel: "Sch 40 Steel",
  sch10_steel: "Sch 10 Steel",
  cpvc: "CPVC (SDR 13.5)",
  copper_l: "Copper Type L",
  copper_k: "Copper Type K",
  ductile_iron_cl52: "Ductile Iron Cl 52 (Cement-Lined)",
};

export const FIRE_HAZARD_LABELS: Readonly<Record<FireHazardClass, string>> = {
  light: "Light Hazard",
  ordinary_1: "Ordinary Hazard Group 1",
  ordinary_2: "Ordinary Hazard Group 2",
  extra_1: "Extra Hazard Group 1",
  extra_2: "Extra Hazard Group 2",
  custom: "Custom Hazard",
};

/**
 * Exact actual internal diameters in inches by pipe schedule and nominal pipe size (in).
 * Sources: ASME B36.10M / NFPA 13 (Sch 40 & Sch 10 steel), ASTM F442 (SDR 13.5 CPVC),
 * ASTM B88 (Type L & Type K copper), AWWA C151 (Class 52 cement-lined ductile iron).
 */
export const FIRE_PIPE_ACTUAL_ID_IN: Readonly<Record<FirePipeSchedule, Readonly<Record<number, number>>>> = {
  sch40_steel: {
    0.75: 0.824,
    1: 1.049,
    1.25: 1.380,
    1.5: 1.610,
    2: 2.067,
    2.5: 2.469,
    3: 3.068,
    3.5: 3.548,
    4: 4.026,
    5: 5.047,
    6: 6.065,
    8: 7.981,
  },
  sch10_steel: {
    1: 1.097,
    1.25: 1.442,
    1.5: 1.682,
    2: 2.157,
    2.5: 2.635,
    3: 3.260,
    3.5: 3.760,
    4: 4.260,
    5: 5.295,
    6: 6.357,
    8: 8.249,
  },
  cpvc: {
    0.75: 0.874,
    1: 1.101,
    1.25: 1.394,
    1.5: 1.598,
    2: 2.003,
    2.5: 2.423,
    3: 2.950,
  },
  copper_l: {
    0.75: 0.785,
    1: 1.025,
    1.25: 1.265,
    1.5: 1.505,
    2: 1.985,
    2.5: 2.465,
    3: 2.945,
    4: 3.905,
    6: 5.845,
  },
  copper_k: {
    0.75: 0.745,
    1: 0.995,
    1.25: 1.245,
    1.5: 1.481,
    2: 1.959,
    2.5: 2.435,
    3: 2.907,
    4: 3.857,
    6: 5.741,
  },
  ductile_iron_cl52: {
    4: 4.100,
    6: 6.160,
    8: 8.210,
    10: 10.160,
    12: 12.200,
  },
};

/**
 * NFPA 13 (2022) Table 28.2.3.1.1 equivalent pipe lengths in feet (Schedule 40 steel, C=120 base).
 * `alarm_valve` uses nominal equivalent lengths (verify against manufacturer data per §28.2.3.1.3).
 */
export const NFPA13_FITTING_EQ_LENGTH_FT_C120: Readonly<
  Record<Exclude<FireFittingKind, "custom">, Readonly<Record<number, number>>>
> = {
  elbow_45: { 0.75: 1, 1: 1, 1.25: 1, 1.5: 2, 2: 2, 2.5: 3, 3: 3, 3.5: 3, 4: 4, 5: 5, 6: 7, 8: 9 },
  elbow_90: { 0.75: 2, 1: 2, 1.25: 3, 1.5: 4, 2: 5, 2.5: 6, 3: 7, 3.5: 8, 4: 10, 5: 12, 6: 14, 8: 18 },
  elbow_90_long: { 0.75: 1, 1: 2, 1.25: 2, 1.5: 2, 2: 3, 2.5: 4, 3: 5, 3.5: 5, 4: 6, 5: 8, 6: 9, 8: 13 },
  tee_90: { 0.75: 3, 1: 5, 1.25: 6, 1.5: 8, 2: 10, 2.5: 12, 3: 15, 3.5: 17, 4: 20, 5: 25, 6: 30, 8: 35 },
  butterfly_valve: { 2: 6, 2.5: 7, 3: 10, 3.5: 10, 4: 12, 5: 9, 6: 10, 8: 12 },
  gate_valve: { 2: 1, 2.5: 1, 3: 1, 3.5: 1, 4: 2, 5: 2, 6: 3, 8: 4 },
  swing_check: { 1: 5, 1.25: 7, 1.5: 9, 2: 11, 2.5: 14, 3: 16, 3.5: 19, 4: 22, 5: 27, 6: 32, 8: 45 },
  alarm_valve: { 2: 10, 2.5: 12, 3: 15, 4: 20, 6: 27, 8: 35 },
};

/** Default Hazen-Williams C factor per NFPA 13 (2022) Table 28.2.2.1. */
export function defaultHazenCForSchedule(schedule: FirePipeSchedule, systemType: FireSystemType): number {
  switch (schedule) {
    case "sch40_steel":
    case "sch10_steel":
      return systemType === "dry" ? 100 : 120;
    case "cpvc":
    case "copper_l":
    case "copper_k":
      return 150;
    case "ductile_iron_cl52":
      return 140;
  }
}

/**
 * NFPA 13 (2022) §28.2.2.1 Hazen-Williams friction loss in psi/ft:
 *   p = 4.52 * Q^1.85 / (C^1.85 * d^4.87)
 */
export function nfpa13HazenWilliamsPsiPerFt(flowGpm: number, cFactor: number, internalDiameterIn: number): number {
  if (flowGpm === 0) return 0;
  if (!Number.isFinite(flowGpm) || flowGpm < 0) throw new RangeError(`Flow must be non-negative, got ${flowGpm}`);
  if (!Number.isFinite(cFactor) || cFactor <= 0) throw new RangeError(`Hazen-Williams C must be positive, got ${cFactor}`);
  if (!Number.isFinite(internalDiameterIn) || internalDiameterIn <= 0) {
    throw new RangeError(`Internal diameter must be positive, got ${internalDiameterIn}`);
  }
  return (4.52 * flowGpm ** 1.85) / (cFactor ** 1.85 * internalDiameterIn ** 4.87);
}

/** Pipe velocity in ft/s from flow (gpm) and actual internal diameter (in). */
export function pipeVelocityFps(flowGpm: number, internalDiameterIn: number): number {
  if (flowGpm === 0) return 0;
  if (!Number.isFinite(flowGpm) || flowGpm < 0 || !Number.isFinite(internalDiameterIn) || internalDiameterIn <= 0) {
    throw new RangeError(`Velocity requires non-negative flow and positive diameter.`);
  }
  const areaFt2 = (Math.PI * (internalDiameterIn / 12) ** 2) / 4;
  return flowGpm / GPM_PER_CFS / areaFt2;
}

/** NFPA 13 (2022) Table 28.2.3.2.1 equivalent-length C-factor multiplier: (C / 120)^1.85. */
export function nfpa13FittingCMultiplier(cFactor: number): number {
  return (cFactor / 120) ** 1.85;
}

/**
 * NFPA 13 (2022) §28.2.2.1 water supply available pressure at flow Q (gpm):
 *   P_avail = P_s - (P_s - P_r) * (Q / Q_test)^1.85
 */
export function nfpa13AvailableSupplyPsi(
  staticPsi: number,
  residualPsi: number,
  testFlowGpm: number,
  demandFlowGpm: number,
): number {
  return staticPsi - (staticPsi - residualPsi) * (demandFlowGpm / testFlowGpm) ** 1.85;
}

// ------------------------------------------------------------------ Zod Input Schema

export const fireFittingInputSchema = z
  .object({
    kind: z.enum(FIRE_FITTING_KINDS),
    count: z.number().int().positive().max(100),
    equivalent_length_ft: z.number().finite().positive().max(1000).optional(),
  })
  .strict()
  .superRefine((f, ctx) => {
    if (f.kind === "custom" && f.equivalent_length_ft === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["equivalent_length_ft"],
        message: 'Custom fittings require an explicit positive "equivalent_length_ft" (manufacturer data).',
      });
    }
    if (f.kind !== "custom" && f.equivalent_length_ft !== undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["equivalent_length_ft"],
        message: `Do not pass equivalent_length_ft on standard fitting "${f.kind}"; use kind: "custom" for explicit equivalent lengths.`,
      });
    }
  });

export const fireBranchHeadInputSchema = z
  .object({
    id: z.string().trim().min(1).max(40).optional(),
    k_factor: z.number().finite().positive().max(100),
    coverage_area_sqft: z.number().finite().positive().max(1000),
    length_to_next_ft: z.number().finite().min(0).max(500),
    nominal_size_in: z.number().finite().positive().max(24).optional(),
    pipe_schedule: z.enum(FIRE_PIPE_SCHEDULES).optional(),
    internal_diameter_in: z.number().finite().positive().max(24).optional(),
    c_factor: z.number().finite().min(60).max(160).optional(),
    elevation_rise_ft: z.number().finite().min(-500).max(1000).optional(),
    fittings: z.array(fireFittingInputSchema).max(20).optional(),
  })
  .strict();

export const fireMainSegmentInputSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    nominal_size_in: z.number().finite().positive().max(24).optional(),
    pipe_schedule: z.enum(FIRE_PIPE_SCHEDULES).optional(),
    internal_diameter_in: z.number().finite().positive().max(24).optional(),
    c_factor: z.number().finite().min(60).max(160).optional(),
    length_ft: z.number().finite().min(0).max(10_000),
    elevation_rise_ft: z.number().finite().min(-500).max(2000).optional(),
    fittings: z.array(fireFittingInputSchema).max(20).optional(),
    added_flow_gpm: z.number().finite().min(0).max(20_000).optional(),
    add_equivalent_branch_lines: z.number().int().min(0).max(20).optional(),
    add_inside_hose: z.boolean().optional(),
    device_loss_psi: z.number().finite().min(0).max(200).optional(),
    device_label: z.string().trim().min(1).max(100).optional(),
  })
  .strict();

export const fireWaterSupplyInputSchema = z
  .object({
    static_psi: z.number().finite().positive().max(500),
    residual_psi: z.number().finite().min(0).max(500),
    test_flow_gpm: z.number().finite().positive().max(50_000),
    safety_margin_psi: z.number().finite().min(0).max(100).optional(),
    source: z.string().trim().min(1).max(160).optional(),
  })
  .strict()
  .superRefine((s, ctx) => {
    if (s.residual_psi >= s.static_psi) {
      ctx.addIssue({
        code: "custom",
        path: ["residual_psi"],
        message: `Hydrant test residual_psi (${s.residual_psi}) must be strictly less than static_psi (${s.static_psi}).`,
      });
    }
  });

export const fireHydraulicsInputSchema = z
  .object({
    hazard_class: z.enum(FIRE_HAZARD_CLASSES).optional(),
    design_density_gpm_sqft: z.number().finite().positive().max(2.0),
    min_operating_psi: z
      .number()
      .finite()
      .min(NFPA13_MIN_OPERATING_PSI, `NFPA 13 §28.2.4.11 requires min_operating_psi >= ${NFPA13_MIN_OPERATING_PSI} psi.`)
      .max(200)
      .optional(),
    system_type: z.enum(FIRE_SYSTEM_TYPES).optional(),
    pipe_schedule: z.enum(FIRE_PIPE_SCHEDULES).optional(),
    c_factor: z.number().finite().min(60).max(160).optional(),
    active_branch_lines: z.number().int().min(1).max(20).optional(),
    branch_heads: z.array(fireBranchHeadInputSchema).min(1, "Give at least one remote sprinkler head in branch_heads.").max(20),
    main_segments: z.array(fireMainSegmentInputSchema).max(30).optional(),
    inside_hose_gpm: z.number().finite().min(0).max(2000).optional(),
    outside_hose_gpm: z.number().finite().min(0).max(5000).optional(),
    device_loss_psi: z.number().finite().min(0).max(200).optional(),
    device_label: z.string().trim().min(1).max(100).optional(),
    water_supply: fireWaterSupplyInputSchema,
  })
  .strict()
  .superRefine((input, ctx) => {
    const systemType: FireSystemType = input.system_type ?? "wet";
    const pipeDefaults = { pipeSchedule: input.pipe_schedule, cFactor: input.c_factor, systemType };

    for (const [i, h] of input.branch_heads.entries()) {
      const label = `branch_heads[${i}] (${h.id ?? `H${i + 1}`})`;
      try {
        const pipe = resolvePipe(label, h, pipeDefaults);
        resolveFittings(label, h.fittings, pipe.nominalSizeIn, pipe.cFactor);
      } catch (err) {
        if (err instanceof FireHydraulicsInputError) {
          ctx.addIssue({ code: "custom", path: ["branch_heads", i], message: err.message });
        } else {
          throw err;
        }
      }
    }

    const mains = input.main_segments ?? [];
    let insideHoseCount = 0;
    for (const [i, m] of mains.entries()) {
      if (m.add_inside_hose) insideHoseCount += 1;
      const label = `main_segments[${i}] (${m.name})`;
      try {
        const pipe = resolvePipe(label, m, pipeDefaults);
        resolveFittings(label, m.fittings, pipe.nominalSizeIn, pipe.cFactor);
      } catch (err) {
        if (err instanceof FireHydraulicsInputError) {
          ctx.addIssue({ code: "custom", path: ["main_segments", i], message: err.message });
        } else {
          throw err;
        }
      }
    }
    if (insideHoseCount > 1) {
      ctx.addIssue({
        code: "custom",
        path: ["main_segments"],
        message: `Only one main_segments entry may set add_inside_hose: true (found ${insideHoseCount}).`,
      });
    }
  });

export type FireFittingInput = z.input<typeof fireFittingInputSchema>;
export type FireBranchHeadInput = z.input<typeof fireBranchHeadInputSchema>;
export type FireMainSegmentInput = z.input<typeof fireMainSegmentInputSchema>;
export type FireWaterSupplyInput = z.input<typeof fireWaterSupplyInputSchema>;
export type FireHydraulicsInput = z.input<typeof fireHydraulicsInputSchema>;

// ------------------------------------------------------------------ Structured Result Types

export interface FireHydraulicsHeadResult {
  readonly id: string;
  readonly kFactor: number;
  readonly coverageAreaSqft: number;
  readonly requiredDensityFlowGpm: number;
  readonly pressurePsi: number;
  readonly dischargeGpm: number;
  readonly cumulativeFlowGpm: number;
  readonly minPressureFloorGoverned: boolean;
  readonly densityMet: boolean;
  readonly basis: string;
}

export interface FireHydraulicsSegmentResult {
  readonly scope: "branch" | "main";
  readonly name: string;
  readonly nominalSizeIn: number | null;
  readonly pipeSchedule: FirePipeSchedule | null;
  readonly internalDiameterIn: number;
  readonly cFactor: number;
  readonly cBasis: string;
  readonly flowGpm: number;
  readonly addedFlowGpm: number;
  readonly addedBranchFlowGpm: number;
  readonly addedInsideHoseGpm: number;
  readonly lengthFt: number;
  readonly fittingEquivalentLengthFt: number;
  readonly fittingSummary: string;
  readonly totalLengthFt: number;
  readonly frictionPsiPerFt: number;
  readonly frictionLossPsi: number;
  readonly elevationRiseFt: number;
  readonly elevationLossPsi: number;
  readonly deviceLossPsi: number;
  readonly deviceLabel: string | null;
  readonly velocityFps: number;
  readonly startPressurePsi: number;
  readonly endPressurePsi: number;
  readonly basis: string;
}

export interface FireHydraulicsSupplyResult {
  readonly staticPsi: number;
  readonly residualPsi: number;
  readonly testFlowGpm: number;
  readonly sprinklerAndInsideFlowGpm: number;
  readonly outsideHoseGpm: number;
  readonly totalFlowGpm: number;
  readonly demandPsi: number;
  readonly availablePsi: number;
  readonly availablePsiRaw: number;
  readonly marginPsi: number;
  readonly safetyMarginPsi: number;
  readonly utilization: number | null;
  readonly status: "PASS" | "FAIL";
  readonly extrapolated: boolean;
  readonly source: string;
}

/** One head as it runs on a branch that `add_equivalent_branch_lines` joins to the main. */
export interface FireHydraulicsAddedBranchHead {
  readonly id: string;
  readonly requiredDensityFlowGpm: number;
  /** 0 when the junction pressure can't lift water to the head. */
  readonly pressurePsi: number;
  readonly dischargeGpm: number;
}

/** An added equivalent branch line with at least one head short of water at the pressure where it joins the main. */
export interface FireHydraulicsShortAddedBranch {
  /** Name of the main segment that adds it. */
  readonly segment: string;
  readonly branchLines: number;
  readonly junctionPressurePsi: number;
  /** What the remote branch needs at its own junction. */
  readonly neededJunctionPressurePsi: number;
  /** Only the short heads. */
  readonly heads: readonly FireHydraulicsAddedBranchHead[];
}

export interface FireHydraulicsDetail {
  /**
   * PASS only when the supply margin passes and no head, on the remote branch or on an added equivalent
   * branch line, is short of its design density or minimum pressure.
   */
  readonly status: "PASS" | "FAIL";
  readonly designBasis: {
    readonly hazardClass: FireHazardClass;
    readonly hazardLabel: string;
    readonly designDensityGpmSqft: number;
    readonly minOperatingPsi: number;
    readonly systemType: FireSystemType;
    readonly activeBranchLines: number;
    readonly insideHoseGpm: number;
    readonly outsideHoseGpm: number;
    readonly safetyMarginPsi: number;
  };
  readonly remoteHead: {
    readonly id: string;
    readonly pressurePsi: number;
    readonly flowGpm: number;
    readonly floorGoverned: boolean;
  };
  readonly branchSummary: {
    readonly headCount: number;
    readonly branchFlowGpm: number;
    readonly crossMainPressurePsi: number;
    readonly branchKFactor: number;
    readonly activeBranchLines: number;
    readonly remoteJunctionFlowGpm: number;
  };
  readonly heads: readonly FireHydraulicsHeadResult[];
  readonly branchSegments: readonly FireHydraulicsSegmentResult[];
  readonly mainSegments: readonly FireHydraulicsSegmentResult[];
  readonly shortAddedBranches: readonly FireHydraulicsShortAddedBranch[];
  readonly totals: {
    readonly totalFrictionLossPsi: number;
    readonly totalElevationPsi: number;
    readonly totalDeviceLossPsi: number;
    readonly topLevelDeviceLossPsi: number;
    readonly topLevelDeviceLabel: string | null;
    readonly demandPressurePsi: number;
    readonly maxVelocityFps: number;
    readonly maxVelocitySegment: string;
  };
  readonly supply: FireHydraulicsSupplyResult;
  readonly warnings: readonly string[];
  readonly assumptions: readonly string[];
}

export class FireHydraulicsInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FireHydraulicsInputError";
  }
}

// ------------------------------------------------------------------ Internal Resolution Helpers

interface ResolvedPipe {
  readonly nominalSizeIn: number | null;
  readonly pipeSchedule: FirePipeSchedule | null;
  readonly internalDiameterIn: number;
  readonly cFactor: number;
  readonly cBasis: string;
  readonly sizeBasis: string;
}

function resolvePipe(
  label: string,
  seg: {
    readonly nominal_size_in?: number | undefined;
    readonly pipe_schedule?: FirePipeSchedule | undefined;
    readonly internal_diameter_in?: number | undefined;
    readonly c_factor?: number | undefined;
  },
  defaults: {
    readonly pipeSchedule?: FirePipeSchedule | undefined;
    readonly cFactor?: number | undefined;
    readonly systemType: FireSystemType;
  },
): ResolvedPipe {
  const schedule = seg.pipe_schedule ?? defaults.pipeSchedule ?? null;
  const nominal = seg.nominal_size_in ?? null;

  let internalDiameterIn: number;
  let sizeBasis: string;
  if (seg.internal_diameter_in !== undefined) {
    internalDiameterIn = seg.internal_diameter_in;
    sizeBasis = `Explicit ID ${internalDiameterIn} in${nominal !== null ? ` (nom. ${nominal}")` : ""}`;
  } else {
    if (schedule === null) {
      throw new FireHydraulicsInputError(
        `${label}: specify pipe_schedule (with nominal_size_in) or an explicit internal_diameter_in.`,
      );
    }
    if (nominal === null) {
      throw new FireHydraulicsInputError(
        `${label}: specify nominal_size_in for ${FIRE_PIPE_SCHEDULE_LABELS[schedule]} or an explicit internal_diameter_in.`,
      );
    }
    const table = FIRE_PIPE_ACTUAL_ID_IN[schedule];
    const id = table[nominal];
    if (id === undefined) {
      const sizes = Object.keys(table)
        .map(Number)
        .sort((a, b) => a - b)
        .join(", ");
      throw new FireHydraulicsInputError(
        `${label}: nominal size ${nominal}" is not tabulated for ${FIRE_PIPE_SCHEDULE_LABELS[schedule]} (available: ${sizes} in). Give a listed nominal_size_in or an explicit internal_diameter_in.`,
      );
    }
    internalDiameterIn = id;
    sizeBasis = `${nominal}" ${FIRE_PIPE_SCHEDULE_LABELS[schedule]} (ID ${id} in)`;
  }

  let cFactor: number;
  let cBasis: string;
  if (seg.c_factor !== undefined) {
    cFactor = seg.c_factor;
    cBasis = `Explicit C=${cFactor}`;
  } else if (defaults.cFactor !== undefined) {
    cFactor = defaults.cFactor;
    cBasis = `System C=${cFactor}`;
  } else if (schedule !== null) {
    cFactor = defaultHazenCForSchedule(schedule, defaults.systemType);
    cBasis = `NFPA 13 Table 28.2.2.1 (${defaults.systemType} ${FIRE_PIPE_SCHEDULE_LABELS[schedule]}: C=${cFactor})`;
  } else {
    throw new FireHydraulicsInputError(
      `${label}: explicit internal_diameter_in without pipe_schedule requires an explicit c_factor (NFPA 13 Table 28.2.2.1).`,
    );
  }

  return { nominalSizeIn: nominal, pipeSchedule: schedule, internalDiameterIn, cFactor, cBasis, sizeBasis };
}

function resolveFittings(
  label: string,
  fittings: readonly z.output<typeof fireFittingInputSchema>[] | undefined,
  nominalSizeIn: number | null,
  cFactor: number,
): { readonly equivalentLengthFt: number; readonly summary: string; readonly usedTable: boolean; readonly usedCAdj: boolean; readonly usedAlarmValve: boolean } {
  if (!fittings || fittings.length === 0) {
    return { equivalentLengthFt: 0, summary: "none", usedTable: false, usedCAdj: false, usedAlarmValve: false };
  }
  const cMult = nfpa13FittingCMultiplier(cFactor);
  const cAdjusted = Math.abs(cFactor - 120) > 1e-9;
  let total = 0;
  let usedTable = false;
  let usedCAdj = false;
  let usedAlarmValve = false;
  const parts: string[] = [];

  for (const f of fittings) {
    if (f.kind === "custom") {
      const len = f.count * (f.equivalent_length_ft as number);
      total += len;
      parts.push(`${f.count}x custom (${round(len, 2)} ft)`);
      continue;
    }
    if (nominalSizeIn === null) {
      throw new FireHydraulicsInputError(
        `${label}: fitting "${f.kind}" requires nominal_size_in to look up NFPA 13 Table 28.2.3.1.1 (or use kind: "custom" with equivalent_length_ft).`,
      );
    }
    const row = NFPA13_FITTING_EQ_LENGTH_FT_C120[f.kind];
    const baseLen = row[nominalSizeIn];
    if (baseLen === undefined) {
      const sizes = Object.keys(row)
        .map(Number)
        .sort((a, b) => a - b)
        .join(", ");
      throw new FireHydraulicsInputError(
        `${label}: fitting "${f.kind}" is not tabulated in NFPA 13 Table 28.2.3.1.1 for ${nominalSizeIn}" pipe (tabulated sizes: ${sizes} in). Use a tabulated size or kind: "custom" with manufacturer equivalent_length_ft.`,
      );
    }
    usedTable = true;
    if (cAdjusted) usedCAdj = true;
    if (f.kind === "alarm_valve") usedAlarmValve = true;
    const eqLen = f.count * baseLen * cMult;
    total += eqLen;
    parts.push(`${f.count}x ${f.kind} (${round(eqLen, 2)} ft)`);
  }

  return {
    equivalentLengthFt: total,
    summary: parts.join(", "),
    usedTable,
    usedCAdj,
    usedAlarmValve,
  };
}

/** Two figures with enough decimals (at least 2) that a shortfall shows: "16.608 of 16.610". */
function shortfall(got: number, needed: number): readonly [string, string] {
  const at = (n: number, digits: number): string => round(n, digits).toFixed(digits);
  let digits = 2;
  while (digits < 8 && at(got, digits) === at(needed, digits)) digits += 1;
  return [at(got, digits), at(needed, digits)];
}

type HeadSupply = Pick<FireHydraulicsAddedBranchHead, "requiredDensityFlowGpm" | "pressurePsi" | "dischargeGpm">;

const densityShort = (h: HeadSupply): boolean => h.dischargeGpm + 1e-6 < h.requiredDensityFlowGpm;
const headMet = (h: HeadSupply, minOperatingPsi: number): boolean => !densityShort(h) && h.pressurePsi + 1e-6 >= minOperatingPsi;

/** Added branch lines named one by one on the sheet and in the warnings; the rest are counted. */
export const FIRE_SHORT_BRANCHES_LISTED = 3;

/** Calculation inputs and results stay in the published US units. Convert only at
 * the reporting boundary, before rounding shortfalls, warning text and sheet cells. */
export function fireReportUnits(metric = false) {
  return {
    flow: metric ? "L/min" : "gpm",
    pressure: metric ? "kPa" : "psi",
    velocity: metric ? "m/s" : "ft/s",
    length: metric ? "m" : "ft",
    q: (n: number) => metric ? convert(n, "gpm", "L/min") : n,
    p: (n: number) => metric ? convert(n, "psi", "kPa") : n,
    v: (n: number) => metric ? convert(n, "ft/s", "m/s") : n,
    l: (n: number) => metric ? convert(n, "ft", "m") : n,
    k: (n: number) => metric ? convert(n, "gpm/psi^0.5", "L/min/bar^0.5") : n,
  };
}

/** What a short head gets of what it needs: flow when it misses its density, pressure otherwise. */
export function fireHeadShortfallText(h: HeadSupply, minOperatingPsi: number, u = fireReportUnits()): string {
  return densityShort(h)
    ? `${shortfall(u.q(h.dischargeGpm), u.q(h.requiredDensityFlowGpm)).join(" of ")} ${u.flow}`
    : `${shortfall(u.p(h.pressurePsi), u.p(minOperatingPsi)).join(" of ")} ${u.pressure}`;
}

/**
 * Solves the remote branch again at another pressure where it meets the main: the same heads, pipe and
 * Hazen-Williams march, with the end head's pressure found so the branch arrives at `junctionPsi`.
 * That arrival pressure only rises with the end head's pressure, so bisection finds the one answer.
 */
function solveBranchAtJunction(
  heads: readonly FireHydraulicsHeadResult[],
  segments: readonly FireHydraulicsSegmentResult[],
  junctionPsi: number,
  remoteJunctionPsi: number,
): readonly FireHydraulicsAddedBranchHead[] {
  const march = (endHeadPsi: number, out?: FireHydraulicsAddedBranchHead[]) => {
    let psi = endHeadPsi;
    let flow = 0;
    for (const [i, h] of heads.entries()) {
      const seg = segments[i];
      if (!seg) break;
      const pressurePsi = Math.max(0, psi);
      const dischargeGpm = h.kFactor * Math.sqrt(pressurePsi);
      out?.push({ id: h.id, requiredDensityFlowGpm: h.requiredDensityFlowGpm, pressurePsi, dischargeGpm });
      flow += dischargeGpm;
      psi += nfpa13HazenWilliamsPsiPerFt(flow, seg.cFactor, seg.internalDiameterIn) * seg.totalLengthFt + seg.elevationLossPsi;
    }
    return psi;
  };
  // Low end: no head flows and only elevation is left, so the branch arrives at or below junctionPsi.
  let rise = 0;
  let maxRise = 0;
  for (const seg of segments) {
    rise += seg.elevationLossPsi;
    maxRise = Math.max(maxRise, rise);
  }
  let low = Math.min(junctionPsi - rise, -maxRise);
  // High end: friction only grows with pressure, so lifting the end head by the difference arrives at or above junctionPsi.
  let high = (heads[0]?.pressurePsi ?? 0) + Math.max(0, junctionPsi - remoteJunctionPsi);
  for (let n = 0; n < 100; n += 1) {
    const mid = (low + high) / 2;
    if (mid === low || mid === high) break;
    if (march(mid) < junctionPsi) low = mid;
    else high = mid;
  }
  const solved: FireHydraulicsAddedBranchHead[] = [];
  march(high, solved);
  return solved;
}

// ------------------------------------------------------------------ Core Engine

/** Pure, deterministic NFPA 13 (2022) fire sprinkler hydraulic solver. */
export function runFireHydraulics(rawInput: FireHydraulicsInput, u = fireReportUnits()): CalcOutput<FireHydraulicsDetail> {
  const input = fireHydraulicsInputSchema.parse(rawInput);

  const hazardClass: FireHazardClass = input.hazard_class ?? "custom";
  const hazardLabel = FIRE_HAZARD_LABELS[hazardClass];
  const minOperatingPsi = input.min_operating_psi ?? NFPA13_MIN_OPERATING_PSI;
  const systemType: FireSystemType = input.system_type ?? "wet";
  const activeBranchLines = input.active_branch_lines ?? 1;
  const insideHoseGpm = input.inside_hose_gpm ?? 0;
  const outsideHoseGpm = input.outside_hose_gpm ?? 0;
  const topLevelDeviceLossPsi = input.device_loss_psi ?? 0;
  const topLevelDeviceLabel = input.device_label ?? (topLevelDeviceLossPsi > 0 ? "Riser/POC fixed device loss" : null);
  const safetyMarginPsi = input.water_supply.safety_margin_psi ?? 0;
  const mainInputs = input.main_segments ?? [];

  const insideHoseMarkedIndices = mainInputs
    .map((s, idx) => (s.add_inside_hose ? idx : -1))
    .filter((idx) => idx >= 0);
  if (insideHoseMarkedIndices.length > 1) {
    throw new FireHydraulicsInputError(
      `Only one main_segments entry may set add_inside_hose: true (found ${insideHoseMarkedIndices.length}).`,
    );
  }
  const insideHoseSegIndex = insideHoseMarkedIndices[0] ?? -1;

  const warnings: string[] = [];
  const issues: CalcIssue[] = [];
  const steps: CalcStep[] = [];
  const pipeDefaults = { pipeSchedule: input.pipe_schedule, cFactor: input.c_factor, systemType };

  const heads: FireHydraulicsHeadResult[] = [];
  const branchSegments: FireHydraulicsSegmentResult[] = [];
  const mainSegments: FireHydraulicsSegmentResult[] = [];
  const shortAddedBranches: FireHydraulicsShortAddedBranch[] = [];

  let currentPressurePsi = 0;
  let cumulativeBranchFlowGpm = 0;
  let totalFrictionLossPsi = 0;
  let totalElevationPsi = 0;
  let totalDeviceLossPsi = 0;
  let maxVelocityFps = 0;
  let maxVelocitySegment = "";
  let anyAlarmValve = false;
  let anyNonSch40WithTableFittings = false;

  const recordVelocity = (segName: string, velocityFps: number): void => {
    if (velocityFps > maxVelocityFps) {
      maxVelocityFps = velocityFps;
      maxVelocitySegment = segName;
    }
    if (velocityFps > NFPA13_VELOCITY_HIGH_FPS) {
      const msg = `High velocity (${round(u.v(velocityFps), 2)} ${u.velocity} > ${round(u.v(NFPA13_VELOCITY_HIGH_FPS), 4)} ${u.velocity}) in ${segName}: increase pipe size to limit excessive friction and erosion.`;
      warnings.push(msg);
      issues.push({ severity: "warning", message: msg, cite: [CITE_VELOCITY] });
    } else if (velocityFps > NFPA13_VELOCITY_ELEVATED_FPS) {
      const msg = `Elevated velocity (${round(u.v(velocityFps), 2)} ${u.velocity} > ${round(u.v(NFPA13_VELOCITY_ELEVATED_FPS), 4)} ${u.velocity}) in ${segName}: verify pipe sizing per NFPA 13 best practice.`;
      warnings.push(msg);
      issues.push({ severity: "warning", message: msg, cite: [CITE_VELOCITY] });
    }
  };

  // 1. Remote branch-line pressure balancing (Head #1 -> Cross Main)
  for (const [i, h] of input.branch_heads.entries()) {
    const headId = h.id ?? `H${i + 1}`;
    const nextLabel = i + 1 < input.branch_heads.length ? (input.branch_heads[i + 1]?.id ?? `H${i + 2}`) : "Cross Main";
    const segName = `${headId} -> ${nextLabel}`;
    const reqDensityQ = input.design_density_gpm_sqft * h.coverage_area_sqft;

    let headPressurePsi: number;
    let floorGoverned = false;
    if (i === 0) {
      const densityPsi = (reqDensityQ / h.k_factor) ** 2;
      floorGoverned = densityPsi < minOperatingPsi;
      headPressurePsi = Math.max(minOperatingPsi, densityPsi);
    } else {
      headPressurePsi = currentPressurePsi;
    }

    if (headPressurePsi <= 0) {
      throw new FireHydraulicsInputError(
        `Calculated pressure at ${headId} is non-positive (${round(u.p(headPressurePsi), 3)} ${u.pressure}) due to negative elevation change; re-select the hydraulically most remote sprinkler.`,
      );
    }

    const dischargeGpm = h.k_factor * Math.sqrt(headPressurePsi);
    const densityMet = headMet({ requiredDensityFlowGpm: reqDensityQ, pressurePsi: headPressurePsi, dischargeGpm }, minOperatingPsi);
    if (!densityMet) {
      const [gotGpm, needGpm] = shortfall(u.q(dischargeGpm), u.q(reqDensityQ));
      const [gotPsi, needPsi] = shortfall(u.p(headPressurePsi), u.p(minOperatingPsi));
      const msg = `Head ${headId} discharges ${gotGpm} ${u.flow} at ${gotPsi} ${u.pressure}, below required ${needGpm} ${u.flow} or ${needPsi} ${u.pressure} floor; re-select remote head.`;
      warnings.push(msg);
      issues.push({ severity: "warning", message: msg, cite: [CITE_BRANCH, CITE_MIN_P] });
    }

    cumulativeBranchFlowGpm += dischargeGpm;
    heads.push({
      id: headId,
      kFactor: h.k_factor,
      coverageAreaSqft: h.coverage_area_sqft,
      requiredDensityFlowGpm: reqDensityQ,
      pressurePsi: headPressurePsi,
      dischargeGpm,
      cumulativeFlowGpm: cumulativeBranchFlowGpm,
      minPressureFloorGoverned: floorGoverned,
      densityMet,
      basis:
        i === 0
          ? floorGoverned
            ? `Remote head #1 governed by ${minOperatingPsi} psi minimum floor (density needed ${round((reqDensityQ / h.k_factor) ** 2, 3)} psi); Q = K*sqrt(P)`
            : `Remote head #1 governed by density (${input.design_density_gpm_sqft} gpm/ft² × ${h.coverage_area_sqft} ft² = ${round(reqDensityQ, 2)} gpm); P = (Q/K)²`
          : `Arriving branch pressure from upstream head; Q = ${h.k_factor} * sqrt(${round(headPressurePsi, 3)})`,
    });

    const pipe = resolvePipe(`Branch segment ${segName}`, h, pipeDefaults);
    const fit = resolveFittings(`Branch segment ${segName}`, h.fittings, pipe.nominalSizeIn, pipe.cFactor);
    if (fit.usedAlarmValve) anyAlarmValve = true;
    if (fit.usedTable && pipe.pipeSchedule && pipe.pipeSchedule !== "sch40_steel") anyNonSch40WithTableFittings = true;

    const totalLengthFt = h.length_to_next_ft + fit.equivalentLengthFt;
    const pPerFt = nfpa13HazenWilliamsPsiPerFt(cumulativeBranchFlowGpm, pipe.cFactor, pipe.internalDiameterIn);
    const frictionLossPsi = pPerFt * totalLengthFt;
    const elevationRiseFt = h.elevation_rise_ft ?? 0;
    const elevationLossPsi = NFPA13_STATIC_PSI_PER_FT * elevationRiseFt;
    const velocityFps = pipeVelocityFps(cumulativeBranchFlowGpm, pipe.internalDiameterIn);
    const endPressurePsi = headPressurePsi + frictionLossPsi + elevationLossPsi;

    if (endPressurePsi <= 0) {
      throw new FireHydraulicsInputError(
        `Pressure after branch segment ${segName} became non-positive (${round(u.p(endPressurePsi), 3)} ${u.pressure}); verify elevation_rise_ft sign convention (positive = head higher than supply).`,
      );
    }

    totalFrictionLossPsi += frictionLossPsi;
    totalElevationPsi += elevationLossPsi;
    recordVelocity(segName, velocityFps);

    branchSegments.push({
      scope: "branch",
      name: segName,
      nominalSizeIn: pipe.nominalSizeIn,
      pipeSchedule: pipe.pipeSchedule,
      internalDiameterIn: pipe.internalDiameterIn,
      cFactor: pipe.cFactor,
      cBasis: pipe.cBasis,
      flowGpm: cumulativeBranchFlowGpm,
      addedFlowGpm: dischargeGpm,
      addedBranchFlowGpm: 0,
      addedInsideHoseGpm: 0,
      lengthFt: h.length_to_next_ft,
      fittingEquivalentLengthFt: fit.equivalentLengthFt,
      fittingSummary: fit.summary,
      totalLengthFt,
      frictionPsiPerFt: pPerFt,
      frictionLossPsi,
      elevationRiseFt,
      elevationLossPsi,
      deviceLossPsi: 0,
      deviceLabel: null,
      velocityFps,
      startPressurePsi: headPressurePsi,
      endPressurePsi,
      basis: `${pipe.sizeBasis}, ${pipe.cBasis}, L=${h.length_to_next_ft} ft + Le=${round(fit.equivalentLengthFt, 2)} ft (${fit.summary})`,
    });

    steps.push({
      label: `Branch ${segName}`,
      detail: `${headId}: P=${round(headPressurePsi, 3)} psi, Q=${round(dischargeGpm, 2)} gpm -> cum Q=${round(cumulativeBranchFlowGpm, 2)} gpm; ${pipe.sizeBasis}, C=${pipe.cFactor}, Ltot=${round(totalLengthFt, 2)} ft, p=${round(pPerFt, 4)} psi/ft, dPf=${round(frictionLossPsi, 3)} psi, dPe=${round(elevationLossPsi, 3)} psi -> P_end=${round(endPressurePsi, 3)} psi (${round(velocityFps, 2)} ft/s)`,
      cite: [CITE_BRANCH, CITE_HAZEN, ...(fit.usedTable ? [CITE_FITTINGS] : []), ...(fit.usedCAdj ? [CITE_FITTING_C] : []), ...(elevationRiseFt !== 0 ? [CITE_ELEV] : [])],
    });

    currentPressurePsi = endPressurePsi;
  }

  const branchFlowGpm = cumulativeBranchFlowGpm;
  const crossMainPressurePsi = currentPressurePsi;
  const branchKFactor = branchFlowGpm / Math.sqrt(crossMainPressurePsi);
  let currentFlowGpm = branchFlowGpm * activeBranchLines;
  // The equivalent K is exact only at its reference pressure. Pipe friction scales
  // with Q^1.85 while nozzle pressure scales with Q², even in a level branch.
  const byPressure = new Map<number, readonly FireHydraulicsAddedBranchHead[]>([[crossMainPressurePsi, heads]]);
  function branchAt(psi: number): readonly FireHydraulicsAddedBranchHead[] {
    const prior = byPressure.get(psi);
    if (prior) return prior;
    const solved = solveBranchAtJunction(heads, branchSegments, psi, crossMainPressurePsi);
    byPressure.set(psi, solved);
    return solved;
  }

  steps.push({
    label: "Remote cross-main junction",
    detail: `Single branch Q=${round(branchFlowGpm, 2)} gpm at P=${round(crossMainPressurePsi, 3)} psi -> K_branch=${round(branchKFactor, 4)} gpm/psi^0.5${activeBranchLines > 1 ? `; ${activeBranchLines} active parallel branch lines -> Q_junction=${round(currentFlowGpm, 2)} gpm` : ""}`,
    cite: [CITE_BRANCH],
  });

  // 2. Cross Main, Feed Main, Riser & Underground Segments
  let insideHoseApplied = false;
  for (const [i, m] of mainInputs.entries()) {
    const pipe = resolvePipe(`Main segment "${m.name}"`, m, pipeDefaults);
    const fit = resolveFittings(`Main segment "${m.name}"`, m.fittings, pipe.nominalSizeIn, pipe.cFactor);
    if (fit.usedAlarmValve) anyAlarmValve = true;
    if (fit.usedTable && pipe.pipeSchedule && pipe.pipeSchedule !== "sch40_steel") anyNonSch40WithTableFittings = true;

    const addedBranchLines = m.add_equivalent_branch_lines ?? 0;
    const solvedHeads = addedBranchLines > 0 ? branchAt(currentPressurePsi) : [];
    const addedBranchFlowGpm = addedBranchLines * solvedHeads.reduce((sum, h) => sum + h.dischargeGpm, 0);
    // An added branch is the remote branch again. At or above the remote junction pressure its heads get at least
    // what the remote heads get; below it, test each head at the pressure it really has.
    if (addedBranchLines > 0 && currentPressurePsi < crossMainPressurePsi) {
      const short = solvedHeads.filter((h) => !headMet(h, minOperatingPsi));
      if (short.length > 0) {
        shortAddedBranches.push({ segment: m.name, branchLines: addedBranchLines, junctionPressurePsi: currentPressurePsi, neededJunctionPressurePsi: crossMainPressurePsi, heads: short });
      }
      if (short.length > 0 && shortAddedBranches.length <= FIRE_SHORT_BRANCHES_LISTED) {
        const [gotPsi, needPsi] = shortfall(u.p(currentPressurePsi), u.p(crossMainPressurePsi));
        const msg = `Branch line added at "${m.name}" joins the main at ${gotPsi} ${u.pressure}, below the ${needPsi} ${u.pressure} the remote branch needs at its junction. Solved at that pressure, these heads run short: ${short.map((h) => `${h.id} (${fireHeadShortfallText(h, minOperatingPsi, u)})`).join(", ")}. Make it the remote branch, or raise the pressure where it joins.`;
        warnings.push(msg);
        issues.push({ severity: "warning", message: msg, cite: [CITE_BRANCH, CITE_MIN_P] });
      }
    }
    const addedFlowGpm = m.added_flow_gpm ?? 0;
    const addedInsideHoseGpm = i === insideHoseSegIndex && insideHoseGpm > 0 ? insideHoseGpm : 0;
    if (addedInsideHoseGpm > 0) insideHoseApplied = true;

    currentFlowGpm += addedBranchFlowGpm + addedFlowGpm + addedInsideHoseGpm;

    const totalLengthFt = m.length_ft + fit.equivalentLengthFt;
    const pPerFt = nfpa13HazenWilliamsPsiPerFt(currentFlowGpm, pipe.cFactor, pipe.internalDiameterIn);
    const frictionLossPsi = pPerFt * totalLengthFt;
    const elevationRiseFt = m.elevation_rise_ft ?? 0;
    const elevationLossPsi = NFPA13_STATIC_PSI_PER_FT * elevationRiseFt;
    const deviceLossPsi = m.device_loss_psi ?? 0;
    const deviceLabel = m.device_label ?? (deviceLossPsi > 0 ? "Inline device loss" : null);
    const velocityFps = pipeVelocityFps(currentFlowGpm, pipe.internalDiameterIn);
    const startPressurePsi = currentPressurePsi;
    const endPressurePsi = startPressurePsi + frictionLossPsi + elevationLossPsi + deviceLossPsi;

    if (endPressurePsi <= 0) {
      throw new FireHydraulicsInputError(
        `Pressure after main segment "${m.name}" became non-positive (${round(u.p(endPressurePsi), 3)} ${u.pressure}); check elevation_rise_ft.`,
      );
    }

    totalFrictionLossPsi += frictionLossPsi;
    totalElevationPsi += elevationLossPsi;
    totalDeviceLossPsi += deviceLossPsi;
    recordVelocity(m.name, velocityFps);

    mainSegments.push({
      scope: "main",
      name: m.name,
      nominalSizeIn: pipe.nominalSizeIn,
      pipeSchedule: pipe.pipeSchedule,
      internalDiameterIn: pipe.internalDiameterIn,
      cFactor: pipe.cFactor,
      cBasis: pipe.cBasis,
      flowGpm: currentFlowGpm,
      addedFlowGpm,
      addedBranchFlowGpm,
      addedInsideHoseGpm,
      lengthFt: m.length_ft,
      fittingEquivalentLengthFt: fit.equivalentLengthFt,
      fittingSummary: fit.summary,
      totalLengthFt,
      frictionPsiPerFt: pPerFt,
      frictionLossPsi,
      elevationRiseFt,
      elevationLossPsi,
      deviceLossPsi,
      deviceLabel,
      velocityFps,
      startPressurePsi,
      endPressurePsi,
      basis: `${pipe.sizeBasis}, ${pipe.cBasis}, L=${m.length_ft} ft + Le=${round(fit.equivalentLengthFt, 2)} ft (${fit.summary})${deviceLossPsi > 0 ? `, device=${round(u.p(deviceLossPsi), 4)} ${u.pressure} (${deviceLabel})` : ""}`,
    });

    steps.push({
      label: `Main: ${m.name}`,
      detail: `Q=${round(currentFlowGpm, 2)} gpm${addedBranchFlowGpm > 0 ? ` (+${round(addedBranchFlowGpm, 2)} gpm from ${addedBranchLines} eq. branch, solved at the junction pressure)` : ""}${addedFlowGpm > 0 ? ` (+${round(addedFlowGpm, 2)} gpm added)` : ""}${addedInsideHoseGpm > 0 ? ` (+${round(addedInsideHoseGpm, 2)} gpm inside hose)` : ""}; ${pipe.sizeBasis}, C=${pipe.cFactor}, Ltot=${round(totalLengthFt, 2)} ft, p=${round(pPerFt, 4)} psi/ft, dPf=${round(frictionLossPsi, 3)} psi, dPe=${round(elevationLossPsi, 3)} psi${deviceLossPsi > 0 ? `, dPdev=${round(deviceLossPsi, 3)} psi` : ""} -> P_end=${round(endPressurePsi, 3)} psi (${round(velocityFps, 2)} ft/s)`,
      cite: [CITE_HAZEN, ...(fit.usedTable ? [CITE_FITTINGS] : []), ...(fit.usedCAdj ? [CITE_FITTING_C] : []), ...(elevationRiseFt !== 0 ? [CITE_ELEV] : []), ...(deviceLossPsi > 0 ? [CITE_FITTING_MFG] : [])],
    });

    currentPressurePsi = endPressurePsi;
  }

  const unlistedShortBranches = shortAddedBranches.length - FIRE_SHORT_BRANCHES_LISTED;
  if (unlistedShortBranches > 0) {
    const msg = `${unlistedShortBranches} more main ${unlistedShortBranches === 1 ? "segment adds" : "segments add"} branch lines that run short.`;
    warnings.push(msg);
    issues.push({ severity: "warning", message: msg, cite: [CITE_BRANCH, CITE_MIN_P] });
  }

  // Apply inside hose at POC if not injected on a specific riser segment
  if (insideHoseGpm > 0 && !insideHoseApplied) {
    currentFlowGpm += insideHoseGpm;
    const msg = `Inside hose allowance (${round(u.q(insideHoseGpm), 4)} ${u.flow}) was added at POC because no main_segments entry set add_inside_hose: true; mark the riser segment with add_inside_hose: true to include inside hose friction through riser and underground.`;
    warnings.push(msg);
    issues.push({ severity: "info", message: msg, cite: [CITE_SUPPLY] });
  }

  // Top-level explicit device/backflow preventer fixed loss at POC
  if (topLevelDeviceLossPsi > 0) {
    currentPressurePsi += topLevelDeviceLossPsi;
    totalDeviceLossPsi += topLevelDeviceLossPsi;
    steps.push({
      label: "System device loss",
      detail: `${topLevelDeviceLabel}: +${round(topLevelDeviceLossPsi, 3)} psi -> P_demand=${round(currentPressurePsi, 3)} psi`,
      cite: [CITE_FITTING_MFG],
    });
  }

  const sprinklerAndInsideFlowGpm = currentFlowGpm;
  const demandPressurePsi = currentPressurePsi;
  const totalFlowGpm = sprinklerAndInsideFlowGpm + outsideHoseGpm;

  // 3. Water Supply Curve Comparison (NFPA 13 §28.2.2.1)
  const { static_psi: staticPsi, residual_psi: residualPsi, test_flow_gpm: testFlowGpm } = input.water_supply;
  const supplySource = input.water_supply.source ?? `Hydrant flow test (${round(u.p(staticPsi), 3)} static / ${round(u.p(residualPsi), 3)} ${u.pressure} residual @ ${round(u.q(testFlowGpm), 4)} ${u.flow})`;
  const extrapolated = totalFlowGpm > testFlowGpm;
  if (extrapolated) {
    const msg = `Total flow (${round(u.q(totalFlowGpm), 2)} ${u.flow}) exceeds hydrant test flow (${round(u.q(testFlowGpm), 4)} ${u.flow}); supply pressure is extrapolated beyond the measured residual point.`;
    warnings.push(msg);
    issues.push({ severity: "warning", message: msg, cite: [CITE_SUPPLY] });
  }

  const availablePsiRaw = nfpa13AvailableSupplyPsi(staticPsi, residualPsi, testFlowGpm, totalFlowGpm);
  const availablePsi = Math.max(0, availablePsiRaw);
  if (availablePsiRaw <= 0) {
    const maxSupplyGpm = testFlowGpm * (staticPsi / (staticPsi - residualPsi)) ** (1 / 1.85);
    const msg = `Total combined flow (${round(u.q(totalFlowGpm), 2)} ${u.flow}) exceeds the water supply theoretical maximum flow (${round(u.q(maxSupplyGpm), 1)} ${u.flow} at 0 ${u.pressure}).`;
    warnings.push(msg);
    issues.push({ severity: "warning", message: msg, cite: [CITE_SUPPLY] });
  }

  const marginPsi = availablePsi - demandPressurePsi;
  const utilization = availablePsi > 0 ? demandPressurePsi / availablePsi : null;
  const status: "PASS" | "FAIL" = availablePsi > 0 && marginPsi + 1e-9 >= safetyMarginPsi ? "PASS" : "FAIL";

  if (status === "FAIL") {
    const msg =
      safetyMarginPsi > 0 && marginPsi >= 0
        ? `Water supply margin (${round(u.p(marginPsi), 2)} ${u.pressure}) is below requested safety margin (${round(u.p(safetyMarginPsi), 2)} ${u.pressure}).`
        : `System demand (${round(u.p(demandPressurePsi), 2)} ${u.pressure} at ${round(u.q(totalFlowGpm), 1)} ${u.flow}) exceeds available supply (${round(u.p(availablePsi), 2)} ${u.pressure}) by ${round(u.p(demandPressurePsi - availablePsi), 2)} ${u.pressure}.`;
    warnings.push(msg);
    issues.push({ severity: "warning", message: msg, cite: [CITE_SUPPLY] });
  }

  if (anyAlarmValve) {
    const msg = "Alarm valve equivalent length uses nominal Schedule 40 steel values; verify against the listed valve manufacturer's friction-loss chart per NFPA 13 §28.2.3.1.3.";
    warnings.push(msg);
    issues.push({ severity: "info", message: msg, cite: [CITE_FITTING_MFG] });
  }

  const assumptions: string[] = [
    "Scope: tree / remote-branch hydraulic demand per NFPA 13 (2022) §28.2. Looped or gridded networks requiring Hardy-Cross iterative flow redistribution are out of scope.",
    "Elevation sign convention: elevation_rise_ft = upstream (head) elevation minus downstream (supply) elevation; positive rise adds +0.433 psi/ft to required supply pressure.",
    "Fitting equivalent lengths use NFPA 13 Table 28.2.3.1.1 (C=120 base) multiplied by (C / 120)^1.85 per Table 28.2.3.2.1.",
    ...(anyNonSch40WithTableFittings
      ? ["Non-Schedule-40 pipe segments with Table 28.2.3.1.1 fittings use the C-factor multiplier; verify NFPA 13 §28.2.3.1.2 internal-diameter fitting factor or manufacturer fitting equivalent lengths where required by AHJ."]
      : []),
    "No hydraulic friction loss is assumed for backflow preventers, meters, or control valves unless explicitly entered in device_loss_psi or fittings.",
  ];

  steps.push({
    label: "Water supply comparison",
    detail: `Q_total=${round(totalFlowGpm, 2)} gpm (sprinkler+inside ${round(sprinklerAndInsideFlowGpm, 2)} + outside hose ${round(outsideHoseGpm, 2)}); P_avail=${round(availablePsi, 3)} psi vs P_demand=${round(demandPressurePsi, 3)} psi -> margin=${round(marginPsi, 3)} psi (safety margin ${round(safetyMarginPsi, 2)} psi) -> ${status}`,
    cite: [CITE_SUPPLY],
  });

  const shortHeads = heads.filter((h) => !h.densityMet).map((h) => h.id);
  const shortBranchNames = [
    ...shortAddedBranches.slice(0, FIRE_SHORT_BRANCHES_LISTED).map((b) => b.segment),
    ...(unlistedShortBranches > 0 ? [`and ${unlistedShortBranches} more`] : []),
  ];
  const overallStatus: "PASS" | "FAIL" = status === "PASS" && shortHeads.length === 0 && shortAddedBranches.length === 0 ? "PASS" : "FAIL";
  steps.push({
    label: "Overall result",
    detail: `Supply margin ${status}; heads short of water: ${shortHeads.join(", ") || "none"}${shortBranchNames.length > 0 ? `; added branch lines short of water: ${shortBranchNames.join(", ")}` : ""} -> ${overallStatus}`,
    cite: [CITE_BRANCH, CITE_MIN_P, CITE_SUPPLY],
  });

  const remoteHead = heads[0];
  if (!remoteHead) throw new FireHydraulicsInputError("Give at least one remote sprinkler head in branch_heads.");
  const detail: FireHydraulicsDetail = {
    status: overallStatus,
    designBasis: {
      hazardClass,
      hazardLabel,
      designDensityGpmSqft: input.design_density_gpm_sqft,
      minOperatingPsi,
      systemType,
      activeBranchLines,
      insideHoseGpm,
      outsideHoseGpm,
      safetyMarginPsi,
    },
    remoteHead: {
      id: remoteHead.id,
      pressurePsi: remoteHead.pressurePsi,
      flowGpm: remoteHead.dischargeGpm,
      floorGoverned: remoteHead.minPressureFloorGoverned,
    },
    branchSummary: {
      headCount: heads.length,
      branchFlowGpm,
      crossMainPressurePsi,
      branchKFactor,
      activeBranchLines,
      remoteJunctionFlowGpm: branchFlowGpm * activeBranchLines,
    },
    heads,
    branchSegments,
    mainSegments,
    shortAddedBranches,
    totals: {
      totalFrictionLossPsi,
      totalElevationPsi,
      totalDeviceLossPsi,
      topLevelDeviceLossPsi,
      topLevelDeviceLabel,
      demandPressurePsi,
      maxVelocityFps,
      maxVelocitySegment,
    },
    supply: {
      staticPsi,
      residualPsi,
      testFlowGpm,
      sprinklerAndInsideFlowGpm,
      outsideHoseGpm,
      totalFlowGpm,
      demandPsi: demandPressurePsi,
      availablePsi,
      availablePsiRaw,
      marginPsi,
      safetyMarginPsi,
      utilization,
      status,
      extrapolated,
      source: supplySource,
    },
    warnings,
    assumptions,
  };

  const values: CalcValue[] = [
    { key: "remote_head_pressure_psi", label: "Remote head operating pressure", value: round(remoteHead.pressurePsi, 3), unit: "psi", cite: [CITE_BRANCH, CITE_MIN_P] },
    { key: "remote_head_flow_gpm", label: "Remote head discharge", value: round(remoteHead.dischargeGpm, 3), unit: "gpm", cite: [CITE_BRANCH] },
    { key: "branch_flow_gpm", label: "Remote branch-line flow", value: round(branchFlowGpm, 3), unit: "gpm", cite: [CITE_BRANCH, CITE_HAZEN] },
    { key: "cross_main_pressure_psi", label: "Cross-main junction pressure", value: round(crossMainPressurePsi, 3), unit: "psi", cite: [CITE_BRANCH, CITE_HAZEN] },
    { key: "branch_k_factor", label: "Equivalent branch K-factor", value: round(branchKFactor, 4), unit: null, cite: [CITE_BRANCH] },
    { key: "sprinkler_and_inside_flow_gpm", label: "Sprinkler + inside hose flow", value: round(sprinklerAndInsideFlowGpm, 3), unit: "gpm", cite: [CITE_BRANCH, CITE_SUPPLY] },
    { key: "total_flow_gpm", label: "Total combined demand flow", value: round(totalFlowGpm, 3), unit: "gpm", cite: [CITE_SUPPLY] },
    { key: "total_friction_loss_psi", label: "Total pipe & fitting friction loss", value: round(totalFrictionLossPsi, 3), unit: "psi", cite: [CITE_HAZEN, CITE_FITTINGS, CITE_FITTING_C] },
    { key: "total_elevation_psi", label: "Total static elevation head", value: round(totalElevationPsi, 3), unit: "psi", cite: [CITE_ELEV] },
    { key: "total_device_loss_psi", label: "Total device / backflow fixed loss", value: round(totalDeviceLossPsi, 3), unit: "psi", cite: [CITE_FITTING_MFG] },
    { key: "demand_pressure_psi", label: "System pressure demand at POC", value: round(demandPressurePsi, 3), unit: "psi", cite: [CITE_HAZEN, CITE_ELEV, CITE_SUPPLY] },
    { key: "available_supply_psi", label: "Available supply pressure at total flow", value: round(availablePsi, 3), unit: "psi", cite: [CITE_SUPPLY] },
    { key: "pressure_margin_psi", label: "Pressure margin (available - demand)", value: round(marginPsi, 3), unit: "psi", cite: [CITE_SUPPLY] },
    { key: "utilization", label: "Supply pressure utilization", value: utilization === null ? null : round(utilization, 4), unit: "ratio", cite: [CITE_SUPPLY] },
    { key: "max_velocity_fps", label: "Peak pipe velocity", value: round(maxVelocityFps, 3), unit: "fps", cite: [CITE_VELOCITY] },
    { key: "supply_status", label: "Supply margin status", value: status, unit: null, cite: [CITE_SUPPLY, CITE_C_TABLE] },
    { key: "status", label: "Hydraulic status (supply and every head)", value: overallStatus, unit: null, cite: [CITE_BRANCH, CITE_MIN_P, CITE_SUPPLY] },
  ];

  return { values, steps, issues, detail };
}

export const FIRE_HYDRAULICS_EXAMPLE: FireHydraulicsInput = {
  hazard_class: "light",
  design_density_gpm_sqft: 0.1,
  min_operating_psi: 7,
  system_type: "wet",
  pipe_schedule: "sch40_steel",
  active_branch_lines: 2,
  branch_heads: [
    { id: "H1", k_factor: 5.6, coverage_area_sqft: 130, length_to_next_ft: 12, nominal_size_in: 1 },
    { id: "H2", k_factor: 5.6, coverage_area_sqft: 130, length_to_next_ft: 12, nominal_size_in: 1.25 },
    { id: "H3", k_factor: 5.6, coverage_area_sqft: 130, length_to_next_ft: 10, nominal_size_in: 1.5, fittings: [{ kind: "tee_90", count: 1 }] },
  ],
  main_segments: [
    { name: "Feed Main FM-1", nominal_size_in: 3, length_ft: 80, fittings: [{ kind: "elbow_90", count: 2 }] },
    { name: "Riser R-1", nominal_size_in: 4, length_ft: 20, elevation_rise_ft: 15, fittings: [{ kind: "swing_check", count: 1 }, { kind: "gate_valve", count: 1 }] },
  ],
  outside_hose_gpm: 100,
  water_supply: {
    static_psi: 65,
    residual_psi: 50,
    test_flow_gpm: 500,
    safety_margin_psi: 5,
    source: "Hydrant flow test (example)",
  },
};

export const fireHydraulicsCalc = defineCalc({
  id: FIRE_HYDRAULICS_CALC_ID,
  version: FIRE_HYDRAULICS_CALC_VERSION,
  domain: "plumbing",
  title: "Fire sprinkler hydraulics (NFPA 13 Hazen-Williams)",
  summary:
    "NFPA 13 (2022) Hazen-Williams branch flows solved at each junction pressure, fitting equivalent lengths with C-value adjustment, feed-main and riser friction/elevation losses, and water supply curve margin check for tree sprinkler systems. Passes only when the supply margin holds and every head, on the remote branch and on added equivalent branch lines, gets its design density and minimum pressure.",
  codeFamily: null,
  needsModel: false,
  input: fireHydraulicsInputSchema,
  example: FIRE_HYDRAULICS_EXAMPLE,
  references: FIRE_HYDRAULICS_REFERENCES,
  run: (input): CalcOutput<FireHydraulicsDetail | null> => {
    try {
      return runFireHydraulics(input);
    } catch (error) {
      if (error instanceof FireHydraulicsInputError) {
        return {
          values: [],
          steps: [],
          issues: [{ severity: "error", message: error.message, cite: [CITE_HAZEN] }],
          detail: null,
        };
      }
      throw error;
    }
  },
});
