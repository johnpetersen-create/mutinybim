// SPDX-License-Identifier: Apache-2.0
import { defineCalc, harmonPeakingFactor, type CalcOutput } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import { MANNING_EQUATION, type CivilCitation } from "./citations";
import { GRAVITY_SEWER_ID } from "./gravity-sewer-id";
import { GRAVITY_SEWER_REFERENCES } from "./gravity-sewer-references";
import { circularPartialFlow } from "./hec22";
import { MANNING_KU_US } from "./hydrology";
import { GPM_PER_CFS } from "./utility-calcs";

/**
 * Sanitary gravity sewer pipe sizing and hydraulic verification
 * (`civil.gravity_sewer`, v1.0.0) per Ten States Standards (GLUMRB Recommended
 * Standards for Wastewater Facilities, Ch. 30 & §11.243) and ASCE MOP 60 / WEF FD-5.
 *
 * Reuses the shared Harmon peaking factor (`harmonPeakingFactor` from
 * `@permitzip/bim-pack/runtime`) and exact circular partial-flow Manning solver
 * (`circularPartialFlow` from `./hec22`) so sewer sizing, utility demand, and
 * network hydraulics never diverge.
 */

export const SEWER_WATER_UNIT_WEIGHT_PCF = 62.4;
export const DEFAULT_SEWER_MANNING_N = 0.013;
export const DEFAULT_SEWER_PER_CAPITA_GPCD = 100;
export const DEFAULT_SEWER_MIN_VELOCITY_FPS = 2.0;
export const DEFAULT_SEWER_MAX_VELOCITY_FPS = 15.0;
export const SEWER_HIGH_VELOCITY_WARNING_FPS = 10.0;
export const DEFAULT_SEWER_MIN_TRACTIVE_FORCE_PSF = 0.04;
export const DEFAULT_SEWER_MIN_COVER_FT = 3.0;
export const TEN_STATES_MIN_PUBLIC_DIAMETER_IN = 8;
export const TEN_STATES_DROP_MANHOLE_THRESHOLD_FT = 2.0;
export const TEN_STATES_STEEP_ANCHOR_SLOPE_FT_PER_FT = 0.2;
const MIN_PER_DAY = 1440;
const GPD_PER_CFS = GPM_PER_CFS * MIN_PER_DAY;
const GPD_PER_MGD = 1_000_000;

/** Standard nominal circular gravity sanitary sewer pipe diameters (in). */
export const STANDARD_SEWER_DIAMETERS_IN = [
  8, 10, 12, 15, 18, 21, 24, 27, 30, 33, 36, 42, 48, 54, 60, 72,
] as const;

/**
 * Ten States Standards (GLUMRB, 2014) §33.41 Table — minimum gravity sanitary
 * sewer slopes (ft/ft) for n = 0.013 to maintain >= 2.0 ft/s full-pipe velocity.
 */
export const TEN_STATES_MIN_SLOPE_FT_PER_FT: Readonly<Record<number, number>> = Object.freeze({
  8: 0.004,
  10: 0.0028,
  12: 0.0022,
  14: 0.0017,
  15: 0.0015,
  16: 0.0014,
  18: 0.0012,
  21: 0.001,
  24: 0.0008,
  27: 0.00067,
  30: 0.00058,
  33: 0.00052,
  36: 0.00046,
  39: 0.00041,
  42: 0.00037,
});

export const TEN_STATES_CH30_CITE: CivilCitation = {
  source: "code",
  code: "Ten States Standards (GLUMRB Recommended Standards for Wastewater Facilities)",
  edition: "2014",
  clause: "Ch. 30 (§33.1, §33.41, §33.42, §33.5, §34.2)",
  detail:
    "Minimum 8 in public gravity sewer diameter, minimum slopes for n = 0.013 (>= 2.0 ft/s self-cleansing velocity), maximum velocity <= 15.0 ft/s (steep-slope anchorage advisory > 10 ft/s or >= 20% slope), minimum cover, and >= 2.0 ft drop manhole threshold",
  text: "Ten States Standards (2014) Ch. 30, Sanitary Gravity Sewer Design (§33.1–§34.2)",
};

export const TEN_STATES_HARMON_CITE: CivilCitation = {
  source: "method",
  code: "Ten States Standards (GLUMRB Recommended Standards for Wastewater Facilities)",
  edition: "2014",
  clause: "§11.243, Harmon Peaking Factor",
  detail:
    "Peak-to-average domestic wastewater flow ratio PF = 1 + 14 / (4 + sqrt(P)) where P is equivalent population in thousands (100 gpcd basis), bounded [1.5, 4.0]",
  text: "Ten States Standards (2014) §11.243, Harmon Peaking Factor",
};

export const ASCE_MOP60_CITE: CivilCitation = {
  source: "method",
  code: "ASCE MOP 60 / WEF FD-5, Gravity Sanitary Sewer Design and Construction",
  edition: "2nd ed.",
  clause: "Ch. 5 (Hydraulic Design of Gravity Sewers)",
  detail:
    "Exact circular partial-flow Manning hydraulics from central angle theta, maximum design depth ratio d/D (0.75 for <= 15 in, 0.80 for > 15 in), Froude flow regime, and self-cleansing boundary tractive force tau = gamma_w * R * S >= 0.04 psf",
  text: "ASCE MOP 60 / WEF FD-5 (2nd ed.) Ch. 5, Partial-Flow Hydraulics & Tractive Force",
};

/** Input-validation error raised by `solveGravitySewer` for physically inconsistent inputs. */
export class GravitySewerInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GravitySewerInputError";
  }
}

export const gravitySewerInputSchema = z
  .object({
    /** Equivalent contributing population (persons) for Harmon peaking & optional 100 gpcd ADF. */
    design_population: z.number().finite().positive().max(1e7).optional(),
    /** Average daily per-capita wastewater flow (gpcd, default 100 per Ten States §11.243). */
    per_capita_flow_gpcd: z.number().finite().positive().max(1000).optional(),
    /** Average daily sanitary flow (gpd). */
    average_daily_flow_gpd: z.number().finite().positive().max(1e9).optional(),
    /** Peak infiltration & inflow allowance added to peak dry-weather flow (gpd, default 0). */
    infiltration_inflow_gpd: z.number().finite().nonnegative().max(1e9).optional(),
    /** Optional explicit peaking factor overriding Harmon PF = 1 + 14 / (4 + sqrt(P)). */
    peaking_factor: z.number().finite().min(1.0).max(10.0).optional(),
    /** Direct peak design flow (cfs); mutually exclusive with gpm/mgd and ADF/population inputs. */
    peak_design_flow_cfs: z.number().finite().positive().max(5000).optional(),
    /** Direct peak design flow (gpm); mutually exclusive with cfs/mgd and ADF/population inputs. */
    peak_design_flow_gpm: z.number().finite().positive().max(2.25e6).optional(),
    /** Direct peak design flow (MGD); mutually exclusive with cfs/gpm and ADF/population inputs. */
    peak_design_flow_mgd: z.number().finite().positive().max(3200).optional(),
    /** Nominal circular gravity sewer diameter (in; Ten States §33.1 minimum 8 in for public mains). */
    pipe_diameter_in: z.number().finite().positive().max(144),
    /** Pipe longitudinal slope (ft/ft, e.g. 0.0040 for 0.40%). Optional when upstream_invert_ft, downstream_invert_ft, and run_length_ft are all given. */
    slope_ft_per_ft: z.number().finite().positive().max(1.0).optional(),
    /** Manning roughness coefficient n (default 0.013 per Ten States §33.41). */
    manning_n: z.number().finite().min(0.008).max(0.03).optional(),
    /** Maximum allowable peak flow depth ratio d/D (default 0.75 for D <= 15 in, 0.80 for D > 15 in). */
    max_depth_ratio: z.number().finite().min(0.1).max(0.95).optional(),
    /** Minimum self-cleansing velocity (ft/s, default 2.0 per Ten States §33.41). */
    min_velocity_fps: z.number().finite().positive().max(10).optional(),
    /** Maximum allowable velocity (ft/s, default 15.0 per Ten States §33.42 / ASCE MOP 60). */
    max_velocity_fps: z.number().finite().positive().max(40).optional(),
    /** Minimum self-cleansing boundary shear / tractive force (psf, default 0.04 per ASCE MOP 60). */
    min_tractive_force_psf: z.number().finite().nonnegative().max(1.0).optional(),
    /** Optional upstream pipe invert elevation (ft). */
    upstream_invert_ft: z.number().finite().optional(),
    /** Optional downstream pipe invert elevation (ft). */
    downstream_invert_ft: z.number().finite().optional(),
    /** Optional sewer reach length between manholes (ft). */
    run_length_ft: z.number().finite().positive().max(20000).optional(),
    /** Optional minimum soil cover depth above pipe crown (ft) to verify against min_cover_ft. */
    cover_depth_ft: z.number().finite().nonnegative().max(200).optional(),
    /** Minimum required soil cover above pipe crown (ft, default 3.0 per Ten States §33.5). */
    min_cover_ft: z.number().finite().positive().max(30).optional(),
    /** Optional invert drop at receiving manhole (ft); >= 2.0 ft triggers Ten States §34.2 drop pipe requirement. */
    drop_height_ft: z.number().finite().nonnegative().max(100).optional(),
    /** Optional reach mark/designation (e.g. "SS-1"). */
    mark: z.string().trim().min(1).max(60).optional(),
    /** Optional project or design basis note. */
    basis: z.string().trim().min(1).max(160).optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    const directCount =
      (v.peak_design_flow_cfs !== undefined ? 1 : 0) +
      (v.peak_design_flow_gpm !== undefined ? 1 : 0) +
      (v.peak_design_flow_mgd !== undefined ? 1 : 0);
    const hasAdfMode =
      v.design_population !== undefined ||
      v.average_daily_flow_gpd !== undefined ||
      v.infiltration_inflow_gpd !== undefined ||
      v.peaking_factor !== undefined ||
      v.per_capita_flow_gpcd !== undefined;

    if (directCount > 1) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["peak_design_flow_cfs"],
        message: "Provide at most one direct peak flow field (peak_design_flow_cfs, peak_design_flow_gpm, or peak_design_flow_mgd).",
      });
    }
    if (directCount > 0 && hasAdfMode) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["peak_design_flow_cfs"],
        message: "Direct peak_design_flow_* inputs cannot be combined with average_daily_flow_gpd, design_population, peaking_factor, per_capita_flow_gpcd, or infiltration_inflow_gpd.",
      });
    }
    if (directCount === 0 && v.design_population === undefined && v.average_daily_flow_gpd === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["average_daily_flow_gpd"],
        message: "Provide either direct peak flow (peak_design_flow_cfs / _gpm / _mgd) or average_daily_flow_gpd / design_population.",
      });
    }

    const hasAllInverts =
      v.upstream_invert_ft !== undefined &&
      v.downstream_invert_ft !== undefined &&
      v.run_length_ft !== undefined;
    if (v.slope_ft_per_ft === undefined && !hasAllInverts) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["slope_ft_per_ft"],
        message: "Provide slope_ft_per_ft, or provide upstream_invert_ft, downstream_invert_ft, and run_length_ft together.",
      });
    }
    if (
      v.upstream_invert_ft !== undefined &&
      v.downstream_invert_ft !== undefined &&
      v.upstream_invert_ft <= v.downstream_invert_ft
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["downstream_invert_ft"],
        message: "upstream_invert_ft must be strictly greater than downstream_invert_ft for positive gravity sewer slope.",
      });
    }

    const minV = v.min_velocity_fps ?? DEFAULT_SEWER_MIN_VELOCITY_FPS;
    const maxV = v.max_velocity_fps ?? DEFAULT_SEWER_MAX_VELOCITY_FPS;
    if (minV >= maxV) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["max_velocity_fps"],
        message: "max_velocity_fps must be strictly greater than min_velocity_fps.",
      });
    }
  });

export type GravitySewerInput = z.output<typeof gravitySewerInputSchema>;

export type GravitySewerFlowMode = "direct_peak" | "adf_peaking" | "population_peaking";
export type GravitySewerFlowRegime = "subcritical" | "near_critical" | "supercritical";

export interface GravitySewerDetail {
  readonly mark: string | null;
  readonly basis: string | null;
  readonly flow: {
    readonly mode: GravitySewerFlowMode;
    readonly designPopulation: number | null;
    readonly perCapitaGpcd: number | null;
    readonly averageDailyFlowGpd: number | null;
    readonly harmonRawFactor: number | null;
    readonly peakingFactor: number | null;
    readonly peakingSource: "harmon" | "explicit" | null;
    readonly infiltrationInflowGpd: number;
    readonly peakDryWeatherGpd: number | null;
    readonly peakDesignFlowGpd: number;
    readonly peakDesignFlowMgd: number;
    readonly peakDesignFlowGpm: number;
    readonly peakDesignFlowCfs: number;
  };
  readonly pipe: {
    readonly diameterIn: number;
    readonly diameterFt: number;
    readonly slopeFtPerFt: number;
    readonly slopePct: number;
    readonly slopeSource: "explicit" | "inverts";
    readonly manningN: number;
    readonly minSlopeFtPerFt: number;
    readonly minSlopePct: number;
    readonly minSlopeSource: "ten_states_table" | "manning_two_fps";
    readonly recommendedDiameterIn: number | null;
  };
  readonly hydraulics: {
    readonly fullAreaFt2: number;
    readonly fullHydraulicRadiusFt: number;
    readonly fullCapacityCfs: number;
    readonly fullCapacityGpm: number;
    readonly fullCapacityMgd: number;
    readonly fullVelocityFps: number;
    readonly fullTractiveForcePsf: number;
    readonly centralAngleRad: number;
    readonly normalDepthFt: number;
    readonly normalDepthIn: number;
    readonly criticalDepthFt: number;
    readonly depthRatio: number;
    readonly maxDepthRatio: number;
    readonly wettedAreaFt2: number;
    readonly wettedPerimeterFt: number;
    readonly hydraulicRadiusFt: number;
    readonly topWidthFt: number;
    readonly peakVelocityFps: number;
    readonly velocityHeadFt: number;
    readonly froudeNumber: number;
    readonly flowRegime: GravitySewerFlowRegime;
    readonly tractiveForcePsf: number;
    readonly minTractiveForcePsf: number;
    readonly capacityUtilization: number;
    readonly surcharged: boolean;
  };
  readonly profile: {
    readonly runLengthFt: number | null;
    readonly upstreamInvertFt: number | null;
    readonly downstreamInvertFt: number | null;
    readonly fallFt: number | null;
    readonly coverDepthFt: number | null;
    readonly minCoverFt: number;
    readonly dropHeightFt: number | null;
    readonly dropManholeRequired: boolean;
  };
  readonly checks: {
    readonly minDiameterOk: boolean;
    readonly minSlopeOk: boolean;
    readonly capacityOk: boolean;
    readonly fullVelocityOk: boolean;
    readonly peakVelocityOk: boolean;
    readonly minVelocityOk: boolean;
    readonly maxVelocityOk: boolean;
    readonly tractiveForceOk: boolean;
    readonly coverOk: boolean;
    readonly minVelocityFps: number;
    readonly maxVelocityFps: number;
  };
  readonly status: "pass" | "fail";
}

function roundTo(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/** Default Ten States / ASCE MOP 60 maximum depth ratio d/D by nominal diameter. */
export function defaultMaxDepthRatioFor(diameterIn: number): number {
  return diameterIn <= 15 ? 0.75 : 0.8;
}

/**
 * Ten States Standards (§33.41) minimum gravity sanitary sewer slope (ft/ft) for
 * nominal diameter `diameterIn` (in). Uses the published n = 0.013 table when
 * available, otherwise computes the exact Manning slope giving 2.0 ft/s full flow.
 */
export function tenStatesMinSewerSlopeFtPerFt(diameterIn: number): {
  readonly slopeFtPerFt: number;
  readonly source: "ten_states_table" | "manning_two_fps";
} {
  const rounded = Math.round(diameterIn);
  if (Math.abs(diameterIn - rounded) < 1e-6) {
    const hit = TEN_STATES_MIN_SLOPE_FT_PER_FT[rounded];
    if (hit !== undefined) {
      return { slopeFtPerFt: hit, source: "ten_states_table" };
    }
  }
  const rFt = diameterIn / 12 / 4;
  const s = Math.pow((DEFAULT_SEWER_MIN_VELOCITY_FPS * DEFAULT_SEWER_MANNING_N) / (MANNING_KU_US * Math.pow(rFt, 2 / 3)), 2);
  return { slopeFtPerFt: s, source: "manning_two_fps" };
}

/** Exact circular central angle theta (rad) from depth ratio d/D in [0, 1]. */
function centralAngleFromDepthRatio(depthRatio: number, surcharged: boolean): number {
  if (surcharged || depthRatio >= 1) return 2 * Math.PI;
  if (depthRatio <= 0) return 0;
  const cosHalf = Math.max(-1, Math.min(1, 1 - 2 * depthRatio));
  return 2 * Math.acos(cosHalf);
}

/**
 * Finds the smallest standard sanitary sewer diameter (>= 8 in) that satisfies
 * capacity (`!surcharged && depthRatio <= maxDepthRatio`) at the given slope and n.
 */
function recommendStandardDiameterIn(
  peakFlowCfs: number,
  slopeFtPerFt: number,
  manningN: number,
  explicitMaxDepthRatio: number | undefined,
): number | null {
  for (const dIn of STANDARD_SEWER_DIAMETERS_IN) {
    const maxDr = explicitMaxDepthRatio ?? defaultMaxDepthRatioFor(dIn);
    const p = circularPartialFlow(dIn / 12, slopeFtPerFt, manningN, peakFlowCfs);
    if (!p.surcharged && p.depthRatio <= maxDr + 1e-6) {
      return dIn;
    }
  }
  return null;
}

/**
 * Evaluates sanitary gravity sewer hydraulics, Harmon peaking, exact circular
 * partial-flow depth/velocity, tractive force, Ten States minimum slope, cover,
 * and drop manhole checks.
 */
export function solveGravitySewer(rawInput: GravitySewerInput): CalcOutput<GravitySewerDetail> {
  const parsed = gravitySewerInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    throw new GravitySewerInputError(
      first ? `${first.path.join(".") || "input"}: ${first.message}` : "Invalid gravity sewer input.",
    );
  }
  const input = parsed.data;

  // Step 1: Resolve peak design flow (direct peak OR ADF/population + Harmon peaking + I/I).
  let flowMode: GravitySewerFlowMode;
  let designPopulation: number | null = null;
  let perCapitaGpcd: number | null = null;
  let averageDailyFlowGpd: number | null = null;
  let harmonRawFactor: number | null = null;
  let peakingFactor: number | null = null;
  let peakingSource: "harmon" | "explicit" | null = null;
  let infiltrationInflowGpd = 0;
  let peakDryWeatherGpd: number | null = null;
  let peakDesignFlowCfs: number;
  let peakDesignFlowGpm: number;
  let peakDesignFlowGpd: number;
  let peakDesignFlowMgd: number;

  if (input.peak_design_flow_cfs !== undefined) {
    flowMode = "direct_peak";
    peakDesignFlowCfs = input.peak_design_flow_cfs;
    peakDesignFlowGpm = peakDesignFlowCfs * GPM_PER_CFS;
    peakDesignFlowGpd = peakDesignFlowCfs * GPD_PER_CFS;
    peakDesignFlowMgd = peakDesignFlowGpd / GPD_PER_MGD;
  } else if (input.peak_design_flow_gpm !== undefined) {
    flowMode = "direct_peak";
    peakDesignFlowGpm = input.peak_design_flow_gpm;
    peakDesignFlowCfs = peakDesignFlowGpm / GPM_PER_CFS;
    peakDesignFlowGpd = peakDesignFlowGpm * MIN_PER_DAY;
    peakDesignFlowMgd = peakDesignFlowGpd / GPD_PER_MGD;
  } else if (input.peak_design_flow_mgd !== undefined) {
    flowMode = "direct_peak";
    peakDesignFlowMgd = input.peak_design_flow_mgd;
    peakDesignFlowGpd = peakDesignFlowMgd * GPD_PER_MGD;
    peakDesignFlowGpm = peakDesignFlowGpd / MIN_PER_DAY;
    peakDesignFlowCfs = peakDesignFlowGpd / GPD_PER_CFS;
  } else {
    perCapitaGpcd = input.per_capita_flow_gpcd ?? DEFAULT_SEWER_PER_CAPITA_GPCD;
    if (input.average_daily_flow_gpd !== undefined) {
      flowMode = "adf_peaking";
      averageDailyFlowGpd = input.average_daily_flow_gpd;
      designPopulation = input.design_population ?? averageDailyFlowGpd / perCapitaGpcd;
    } else {
      flowMode = "population_peaking";
      designPopulation = input.design_population ?? 0;
      averageDailyFlowGpd = designPopulation * perCapitaGpcd;
    }
    const harmon = harmonPeakingFactor(designPopulation);
    harmonRawFactor = harmon.raw;
    if (input.peaking_factor !== undefined) {
      peakingFactor = input.peaking_factor;
      peakingSource = "explicit";
    } else {
      peakingFactor = harmon.clamped;
      peakingSource = "harmon";
    }
    infiltrationInflowGpd = input.infiltration_inflow_gpd ?? 0;
    peakDryWeatherGpd = averageDailyFlowGpd * peakingFactor;
    peakDesignFlowGpd = peakDryWeatherGpd + infiltrationInflowGpd;
    peakDesignFlowMgd = peakDesignFlowGpd / GPD_PER_MGD;
    peakDesignFlowGpm = peakDesignFlowGpd / MIN_PER_DAY;
    peakDesignFlowCfs = peakDesignFlowGpd / GPD_PER_CFS;
  }

  // Step 2: Resolve pipe slope and invert profile.
  let slopeFtPerFt: number;
  let slopeSource: "explicit" | "inverts";
  const issues: { severity: "error" | "warning" | "info"; message: string; cite: readonly CivilCitation[] }[] = [];

  const hasAllInverts =
    input.upstream_invert_ft !== undefined &&
    input.downstream_invert_ft !== undefined &&
    input.run_length_ft !== undefined;
  if (input.slope_ft_per_ft !== undefined) {
    slopeFtPerFt = input.slope_ft_per_ft;
    slopeSource = "explicit";
    if (hasAllInverts) {
      const invertSlope =
        ((input.upstream_invert_ft as number) - (input.downstream_invert_ft as number)) / (input.run_length_ft as number);
      if (Math.abs(invertSlope - slopeFtPerFt) / slopeFtPerFt > 0.02) {
        issues.push({
          severity: "warning",
          message: `Specified slope (${(slopeFtPerFt * 100).toFixed(3)}%) differs from invert-derived slope (${(invertSlope * 100).toFixed(3)}%) by more than 2%; hydraulic checks use the explicit slope.`,
          cite: [TEN_STATES_CH30_CITE],
        });
      }
    }
  } else {
    slopeFtPerFt =
      ((input.upstream_invert_ft as number) - (input.downstream_invert_ft as number)) / (input.run_length_ft as number);
    slopeSource = "inverts";
  }
  const slopePct = slopeFtPerFt * 100;

  let upstreamInvertFt: number | null = input.upstream_invert_ft ?? null;
  let downstreamInvertFt: number | null = input.downstream_invert_ft ?? null;
  const runLengthFt: number | null = input.run_length_ft ?? null;
  if (runLengthFt !== null) {
    if (upstreamInvertFt !== null && downstreamInvertFt === null) {
      downstreamInvertFt = upstreamInvertFt - slopeFtPerFt * runLengthFt;
    } else if (downstreamInvertFt !== null && upstreamInvertFt === null) {
      upstreamInvertFt = downstreamInvertFt + slopeFtPerFt * runLengthFt;
    }
  }
  const fallFt =
    upstreamInvertFt !== null && downstreamInvertFt !== null
      ? upstreamInvertFt - downstreamInvertFt
      : runLengthFt !== null
        ? slopeFtPerFt * runLengthFt
        : null;

  // Step 3: Exact circular full-flow and partial-flow Manning hydraulics.
  const diameterIn = input.pipe_diameter_in;
  const diameterFt = diameterIn / 12;
  const manningN = input.manning_n ?? DEFAULT_SEWER_MANNING_N;
  const maxDepthRatio = input.max_depth_ratio ?? defaultMaxDepthRatioFor(diameterIn);
  const minVelocityFps = input.min_velocity_fps ?? DEFAULT_SEWER_MIN_VELOCITY_FPS;
  const maxVelocityFps = input.max_velocity_fps ?? DEFAULT_SEWER_MAX_VELOCITY_FPS;
  const minTractiveForcePsf = input.min_tractive_force_psf ?? DEFAULT_SEWER_MIN_TRACTIVE_FORCE_PSF;
  const minCoverFt = input.min_cover_ft ?? DEFAULT_SEWER_MIN_COVER_FT;
  const coverDepthFt = input.cover_depth_ft ?? null;
  const dropHeightFt = input.drop_height_ft ?? null;

  const partial = circularPartialFlow(diameterFt, slopeFtPerFt, manningN, peakDesignFlowCfs);
  const fullAreaFt2 = (Math.PI * diameterFt * diameterFt) / 4;
  const fullHydraulicRadiusFt = diameterFt / 4;
  const fullCapacityCfs = partial.fullCapacityCfs;
  const fullCapacityGpm = fullCapacityCfs * GPM_PER_CFS;
  const fullCapacityMgd = (fullCapacityCfs * GPD_PER_CFS) / GPD_PER_MGD;
  const fullVelocityFps = partial.fullVelocityFps;
  const fullTractiveForcePsf = SEWER_WATER_UNIT_WEIGHT_PCF * fullHydraulicRadiusFt * slopeFtPerFt;

  const centralAngleRad = centralAngleFromDepthRatio(partial.depthRatio, partial.surcharged);
  const normalDepthFt = partial.normalDepthFt;
  const normalDepthIn = normalDepthFt * 12;
  const depthRatio = partial.depthRatio;
  const peakVelocityFps = partial.velocityFps;
  const hydraulicRadiusFt = partial.hydraulicRadiusFt;
  const tractiveForcePsf = SEWER_WATER_UNIT_WEIGHT_PCF * hydraulicRadiusFt * slopeFtPerFt;
  const froudeNumber = partial.froudeNumber;
  const flowRegime: GravitySewerFlowRegime =
    froudeNumber > 1.05 ? "supercritical" : froudeNumber >= 0.95 ? "near_critical" : "subcritical";
  const capacityUtilization = fullCapacityCfs > 0 ? peakDesignFlowCfs / fullCapacityCfs : Number.POSITIVE_INFINITY;

  // Step 4: Ten States minimum slope, diameter recommendation, and compliance checks.
  const minSlope = tenStatesMinSewerSlopeFtPerFt(diameterIn);
  const minSlopeFtPerFt = minSlope.slopeFtPerFt;
  const minSlopePct = minSlopeFtPerFt * 100;

  const minDiameterOk = diameterIn >= TEN_STATES_MIN_PUBLIC_DIAMETER_IN - 1e-6;
  const minSlopeOk = slopeFtPerFt >= minSlopeFtPerFt - 1e-7;
  const capacityOk = !partial.surcharged && depthRatio <= maxDepthRatio + 1e-6;
  const fullVelocityOk = fullVelocityFps >= minVelocityFps - 1e-6;
  const peakVelocityOk = peakVelocityFps >= minVelocityFps - 1e-6;
  const minVelocityOk = fullVelocityOk && peakVelocityOk;
  const maxVelocityOk = peakVelocityFps <= maxVelocityFps + 1e-6;
  const tractiveForceOk = tractiveForcePsf >= minTractiveForcePsf - 1e-7;
  const coverOk = coverDepthFt === null ? true : coverDepthFt >= minCoverFt - 1e-6;
  const dropManholeRequired = dropHeightFt !== null && dropHeightFt >= TEN_STATES_DROP_MANHOLE_THRESHOLD_FT - 1e-6;

  const recommendedDiameterIn =
    capacityOk && minDiameterOk
      ? diameterIn
      : recommendStandardDiameterIn(peakDesignFlowCfs, slopeFtPerFt, manningN, input.max_depth_ratio);

  const status: "pass" | "fail" =
    minDiameterOk && minSlopeOk && capacityOk && minVelocityOk && maxVelocityOk && tractiveForceOk && coverOk
      ? "pass"
      : "fail";

  // Step 5: Issues & engineering advisories.
  if (!minDiameterOk) {
    issues.push({
      severity: "error",
      message: `Pipe diameter ${diameterIn} in is smaller than the Ten States §33.1 minimum of 8 in for public gravity sanitary sewer mains (recommended minimum ${recommendedDiameterIn ?? 8} in).`,
      cite: [TEN_STATES_CH30_CITE],
    });
  }
  if (!minSlopeOk) {
    issues.push({
      severity: "error",
      message: `Pipe slope ${slopePct.toFixed(3)}% (${slopeFtPerFt.toFixed(5)} ft/ft) is flatter than the Ten States §33.41 minimum ${minSlopePct.toFixed(3)}% (${minSlopeFtPerFt.toFixed(5)} ft/ft) for a ${diameterIn} in sewer.`,
      cite: [TEN_STATES_CH30_CITE],
    });
  }
  if (partial.surcharged) {
    issues.push({
      severity: "error",
      message: `Peak design flow (${peakDesignFlowCfs.toFixed(3)} cfs / ${peakDesignFlowGpm.toFixed(1)} gpm) exceeds full gravity capacity (${fullCapacityCfs.toFixed(3)} cfs / ${fullCapacityGpm.toFixed(1)} gpm); pipe surcharges${recommendedDiameterIn !== null ? ` (increase to ${recommendedDiameterIn} in nominal diameter or steepen slope)` : ""}.`,
      cite: [ASCE_MOP60_CITE, MANNING_EQUATION],
    });
  } else if (!capacityOk) {
    issues.push({
      severity: "error",
      message: `Peak flow depth ratio d/D = ${depthRatio.toFixed(3)} exceeds maximum allowed ${maxDepthRatio.toFixed(2)} for ${diameterIn} in sewer${recommendedDiameterIn !== null ? ` (recommended minimum standard diameter: ${recommendedDiameterIn} in)` : ""}.`,
      cite: [ASCE_MOP60_CITE],
    });
  }
  if (!fullVelocityOk) {
    issues.push({
      severity: "error",
      message: `Full-pipe velocity (${fullVelocityFps.toFixed(2)} ft/s) is below the ${minVelocityFps.toFixed(2)} ft/s self-cleansing minimum per Ten States §33.41.`,
      cite: [TEN_STATES_CH30_CITE],
    });
  } else if (!peakVelocityOk) {
    issues.push({
      severity: "error",
      message: `Partial-flow peak velocity (${peakVelocityFps.toFixed(2)} ft/s at d/D = ${depthRatio.toFixed(3)}) is below the ${minVelocityFps.toFixed(2)} ft/s self-cleansing minimum.`,
      cite: [TEN_STATES_CH30_CITE, ASCE_MOP60_CITE],
    });
  }
  if (!maxVelocityOk) {
    issues.push({
      severity: "error",
      message: `Peak velocity (${peakVelocityFps.toFixed(2)} ft/s) exceeds the ${maxVelocityFps.toFixed(1)} ft/s maximum limit per Ten States §33.42 / ASCE MOP 60; reduce slope, add drop manholes, or specify abrasion-resistant pipe with energy dissipation.`,
      cite: [TEN_STATES_CH30_CITE, ASCE_MOP60_CITE],
    });
  } else if (peakVelocityFps > SEWER_HIGH_VELOCITY_WARNING_FPS) {
    issues.push({
      severity: "warning",
      message: `Peak velocity (${peakVelocityFps.toFixed(2)} ft/s) exceeds ${SEWER_HIGH_VELOCITY_WARNING_FPS.toFixed(1)} ft/s; verify pipe abrasion protection, concrete thrust/slope anchorage, and manhole energy dissipation per Ten States §33.42.`,
      cite: [TEN_STATES_CH30_CITE, ASCE_MOP60_CITE],
    });
  }
  if (slopeFtPerFt >= TEN_STATES_STEEP_ANCHOR_SLOPE_FT_PER_FT) {
    issues.push({
      severity: "warning",
      message: `Slope (${slopePct.toFixed(2)}%) meets or exceeds 20%; provide concrete pipe anchors per Ten States §33.45.`,
      cite: [TEN_STATES_CH30_CITE],
    });
  }
  if (!tractiveForceOk) {
    issues.push({
      severity: "error",
      message: `Boundary shear / tractive force at peak flow (${tractiveForcePsf.toFixed(4)} psf) is below the ${minTractiveForcePsf.toFixed(3)} psf self-cleansing threshold per ASCE MOP 60 / WEF FD-5.`,
      cite: [ASCE_MOP60_CITE],
    });
  }
  if (!coverOk && coverDepthFt !== null) {
    issues.push({
      severity: "error",
      message: `Provided cover depth (${coverDepthFt.toFixed(2)} ft) is below the ${minCoverFt.toFixed(2)} ft minimum frost/traffic cover per Ten States §33.5.`,
      cite: [TEN_STATES_CH30_CITE],
    });
  }
  if (dropManholeRequired && dropHeightFt !== null) {
    issues.push({
      severity: "warning",
      message: `Receiving manhole invert drop (${dropHeightFt.toFixed(2)} ft) meets or exceeds the 2.0 ft Ten States §34.2 threshold; provide an outside (or approved inside) drop pipe connection.`,
      cite: [TEN_STATES_CH30_CITE],
    });
  }
  if (flowRegime === "supercritical") {
    issues.push({
      severity: "warning",
      message: `Supercritical flow regime (Fr = ${froudeNumber.toFixed(2)} > 1.05); check downstream slope transitions for hydraulic jump and air entrainment per ASCE MOP 60.`,
      cite: [ASCE_MOP60_CITE],
    });
  } else if (flowRegime === "near_critical") {
    issues.push({
      severity: "warning",
      message: `Near-critical flow regime (Fr = ${froudeNumber.toFixed(2)} in 0.95–1.05); unstable surface waves can develop in gravity conduits per ASCE MOP 60.`,
      cite: [ASCE_MOP60_CITE],
    });
  }

  // Step 6: Plain-language calculation steps.
  const steps: { label: string; detail: string; cite: readonly CivilCitation[] }[] = [
    flowMode === "direct_peak"
      ? {
          label: "Peak sanitary design flow",
          detail: `Direct peak design flow Q_peak = ${peakDesignFlowCfs.toFixed(4)} cfs (${peakDesignFlowGpm.toFixed(1)} gpm, ${peakDesignFlowMgd.toFixed(3)} MGD).`,
          cite: [ASCE_MOP60_CITE],
        }
      : {
          label: "Harmon peaking & peak sanitary flow",
          detail: `ADF = ${Math.round(averageDailyFlowGpd ?? 0).toLocaleString("en-US")} gpd (equiv. pop = ${Math.round(designPopulation ?? 0).toLocaleString("en-US")} at ${perCapitaGpcd} gpcd); ${peakingSource === "explicit" ? "explicit" : "Harmon"} PF = ${(peakingFactor ?? 0).toFixed(4)}${infiltrationInflowGpd > 0 ? ` + I/I ${Math.round(infiltrationInflowGpd).toLocaleString("en-US")} gpd` : ""} -> Q_peak = ${peakDesignFlowCfs.toFixed(4)} cfs (${peakDesignFlowGpm.toFixed(1)} gpm, ${peakDesignFlowMgd.toFixed(3)} MGD).`,
          cite: [TEN_STATES_HARMON_CITE],
        },
    {
      label: "Ten States minimum slope & full-pipe Manning capacity",
      detail: `D = ${diameterIn} in, S = ${slopePct.toFixed(3)}% (${slopeFtPerFt.toFixed(5)} ft/ft) vs Ten States min ${minSlopePct.toFixed(3)}% (${minSlopeOk ? "PASS" : "FAIL"}); n = ${manningN} -> Q_full = ${fullCapacityCfs.toFixed(4)} cfs (${fullCapacityGpm.toFixed(1)} gpm), V_full = ${fullVelocityFps.toFixed(2)} ft/s.`,
      cite: [TEN_STATES_CH30_CITE, MANNING_EQUATION],
    },
    {
      label: "Exact circular partial-flow hydraulics (central angle theta)",
      detail: `Solved theta = ${centralAngleRad.toFixed(4)} rad -> normal depth d = ${normalDepthIn.toFixed(2)} in (d/D = ${depthRatio.toFixed(4)} vs ${maxDepthRatio.toFixed(2)} max: ${capacityOk ? "PASS" : "FAIL"}), A = ${partial.areaFt2.toFixed(4)} ft^2, R = ${hydraulicRadiusFt.toFixed(4)} ft, V_peak = ${peakVelocityFps.toFixed(2)} ft/s, Fr = ${froudeNumber.toFixed(3)} (${flowRegime}).`,
      cite: [ASCE_MOP60_CITE, MANNING_EQUATION],
    },
    {
      label: "Self-cleansing velocity, tractive force & manhole checks",
      detail: `Velocity check [${minVelocityFps.toFixed(1)}, ${maxVelocityFps.toFixed(1)}] ft/s: ${minVelocityOk && maxVelocityOk ? "PASS" : "FAIL"}; boundary shear tau = gamma_w * R * S = ${tractiveForcePsf.toFixed(4)} psf vs ${minTractiveForcePsf.toFixed(3)} psf min (${tractiveForceOk ? "PASS" : "FAIL"})${coverDepthFt !== null ? `; cover ${coverDepthFt.toFixed(2)} ft vs ${minCoverFt.toFixed(2)} ft min (${coverOk ? "PASS" : "FAIL"})` : ""}${dropHeightFt !== null ? `; manhole drop ${dropHeightFt.toFixed(2)} ft (${dropManholeRequired ? "drop pipe required per §34.2" : "standard benching"})` : ""}.`,
      cite: [TEN_STATES_CH30_CITE, ASCE_MOP60_CITE],
    },
  ];

  const detail: GravitySewerDetail = {
    mark: input.mark ?? null,
    basis: input.basis ?? null,
    flow: {
      mode: flowMode,
      designPopulation: designPopulation !== null ? roundTo(designPopulation, 2) : null,
      perCapitaGpcd,
      averageDailyFlowGpd: averageDailyFlowGpd !== null ? roundTo(averageDailyFlowGpd, 2) : null,
      harmonRawFactor: harmonRawFactor !== null ? roundTo(harmonRawFactor, 5) : null,
      peakingFactor: peakingFactor !== null ? roundTo(peakingFactor, 5) : null,
      peakingSource,
      infiltrationInflowGpd: roundTo(infiltrationInflowGpd, 2),
      peakDryWeatherGpd: peakDryWeatherGpd !== null ? roundTo(peakDryWeatherGpd, 2) : null,
      peakDesignFlowGpd: roundTo(peakDesignFlowGpd, 2),
      peakDesignFlowMgd: roundTo(peakDesignFlowMgd, 5),
      peakDesignFlowGpm: roundTo(peakDesignFlowGpm, 3),
      peakDesignFlowCfs: roundTo(peakDesignFlowCfs, 5),
    },
    pipe: {
      diameterIn,
      diameterFt: roundTo(diameterFt, 5),
      slopeFtPerFt: roundTo(slopeFtPerFt, 6),
      slopePct: roundTo(slopePct, 4),
      slopeSource,
      manningN,
      minSlopeFtPerFt: roundTo(minSlopeFtPerFt, 6),
      minSlopePct: roundTo(minSlopePct, 4),
      minSlopeSource: minSlope.source,
      recommendedDiameterIn,
    },
    hydraulics: {
      fullAreaFt2: roundTo(fullAreaFt2, 5),
      fullHydraulicRadiusFt: roundTo(fullHydraulicRadiusFt, 5),
      fullCapacityCfs: roundTo(fullCapacityCfs, 5),
      fullCapacityGpm: roundTo(fullCapacityGpm, 3),
      fullCapacityMgd: roundTo(fullCapacityMgd, 5),
      fullVelocityFps: roundTo(fullVelocityFps, 4),
      fullTractiveForcePsf: roundTo(fullTractiveForcePsf, 5),
      centralAngleRad: roundTo(centralAngleRad, 5),
      normalDepthFt: roundTo(normalDepthFt, 5),
      normalDepthIn: roundTo(normalDepthIn, 3),
      criticalDepthFt: roundTo(partial.criticalDepthFt, 5),
      depthRatio: roundTo(depthRatio, 5),
      maxDepthRatio,
      wettedAreaFt2: roundTo(partial.areaFt2, 5),
      wettedPerimeterFt: roundTo(partial.wettedPerimeterFt, 5),
      hydraulicRadiusFt: roundTo(hydraulicRadiusFt, 5),
      topWidthFt: roundTo(partial.topWidthFt, 5),
      peakVelocityFps: roundTo(peakVelocityFps, 4),
      velocityHeadFt: roundTo(partial.velocityHeadFt, 5),
      froudeNumber: roundTo(froudeNumber, 4),
      flowRegime,
      tractiveForcePsf: roundTo(tractiveForcePsf, 5),
      minTractiveForcePsf,
      capacityUtilization: roundTo(capacityUtilization, 4),
      surcharged: partial.surcharged,
    },
    profile: {
      runLengthFt,
      upstreamInvertFt: upstreamInvertFt !== null ? roundTo(upstreamInvertFt, 3) : null,
      downstreamInvertFt: downstreamInvertFt !== null ? roundTo(downstreamInvertFt, 3) : null,
      fallFt: fallFt !== null ? roundTo(fallFt, 3) : null,
      coverDepthFt,
      minCoverFt,
      dropHeightFt,
      dropManholeRequired,
    },
    checks: {
      minDiameterOk,
      minSlopeOk,
      capacityOk,
      fullVelocityOk,
      peakVelocityOk,
      minVelocityOk,
      maxVelocityOk,
      tractiveForceOk,
      coverOk,
      minVelocityFps,
      maxVelocityFps,
    },
    status,
  };

  // Strictly alphabetical snake_case keys (zero digits) with valid bim-units codes.
  return {
    values: [
      { key: "average_daily_flow_gpd", label: "Average daily sanitary flow (ADF)", value: detail.flow.averageDailyFlowGpd, unit: "gpd", cite: [TEN_STATES_HARMON_CITE] },
      { key: "peaking_factor", label: "Harmon / design peaking factor", value: detail.flow.peakingFactor, unit: "1", cite: [TEN_STATES_HARMON_CITE] },
      { key: "infiltration_inflow_gpd", label: "Peak infiltration and inflow (I/I)", value: detail.flow.infiltrationInflowGpd, unit: "gpd", cite: [TEN_STATES_CH30_CITE] },
      { key: "peak_design_flow_cfs", label: "Peak design flow (cfs)", value: detail.flow.peakDesignFlowCfs, unit: "cfs", cite: [ASCE_MOP60_CITE] },
      { key: "peak_design_flow_gpm", label: "Peak design flow (gpm)", value: detail.flow.peakDesignFlowGpm, unit: "gpm", cite: [ASCE_MOP60_CITE] },
      { key: "peak_design_flow_mgd", label: "Peak design flow (MGD)", value: detail.flow.peakDesignFlowMgd, unit: "mgd", cite: [ASCE_MOP60_CITE] },
      { key: "slope_ft_per_ft", label: "Pipe longitudinal slope (ft/ft)", value: detail.pipe.slopeFtPerFt, unit: "ft/ft", cite: [TEN_STATES_CH30_CITE] },
      { key: "slope_pct", label: "Pipe longitudinal slope (%)", value: detail.pipe.slopePct, unit: "%", cite: [TEN_STATES_CH30_CITE] },
      { key: "min_slope_ft_per_ft", label: "Ten States minimum slope (ft/ft)", value: detail.pipe.minSlopeFtPerFt, unit: "ft/ft", cite: [TEN_STATES_CH30_CITE] },
      { key: "min_slope_pct", label: "Ten States minimum slope (%)", value: detail.pipe.minSlopePct, unit: "%", cite: [TEN_STATES_CH30_CITE] },
      { key: "full_capacity_cfs", label: "Full-pipe Manning capacity (cfs)", value: detail.hydraulics.fullCapacityCfs, unit: "cfs", cite: [MANNING_EQUATION] },
      { key: "full_capacity_gpm", label: "Full-pipe Manning capacity (gpm)", value: detail.hydraulics.fullCapacityGpm, unit: "gpm", cite: [MANNING_EQUATION] },
      { key: "full_velocity_fps", label: "Full-pipe velocity", value: detail.hydraulics.fullVelocityFps, unit: "ft/s", cite: [TEN_STATES_CH30_CITE, MANNING_EQUATION] },
      { key: "central_angle_rad", label: "Partial-flow central angle theta", value: detail.hydraulics.centralAngleRad, unit: "rad", cite: [ASCE_MOP60_CITE] },
      { key: "normal_depth_in", label: "Partial-flow normal depth", value: detail.hydraulics.normalDepthIn, unit: "in", cite: [ASCE_MOP60_CITE] },
      { key: "depth_ratio", label: "Partial-flow depth ratio (d/D)", value: detail.hydraulics.depthRatio, unit: "1", cite: [ASCE_MOP60_CITE] },
      { key: "max_depth_ratio", label: "Maximum allowable depth ratio (d/D)", value: detail.hydraulics.maxDepthRatio, unit: "1", cite: [ASCE_MOP60_CITE] },
      { key: "peak_velocity_fps", label: "Partial-flow velocity at peak", value: detail.hydraulics.peakVelocityFps, unit: "ft/s", cite: [ASCE_MOP60_CITE, TEN_STATES_CH30_CITE] },
      { key: "hydraulic_radius_ft", label: "Partial-flow hydraulic radius", value: detail.hydraulics.hydraulicRadiusFt, unit: "ft", cite: [ASCE_MOP60_CITE] },
      { key: "froude_number", label: "Froude number at peak flow", value: detail.hydraulics.froudeNumber, unit: "1", cite: [ASCE_MOP60_CITE] },
      { key: "tractive_force_psf", label: "Boundary shear / tractive force", value: detail.hydraulics.tractiveForcePsf, unit: "psf", cite: [ASCE_MOP60_CITE] },
      { key: "recommended_diameter_in", label: "Recommended minimum standard diameter", value: detail.pipe.recommendedDiameterIn, unit: "in", cite: [TEN_STATES_CH30_CITE, ASCE_MOP60_CITE] },
      { key: "min_diameter_ok", label: "Minimum 8 in public sewer diameter check", value: detail.checks.minDiameterOk, unit: null, cite: [TEN_STATES_CH30_CITE] },
      { key: "min_slope_ok", label: "Ten States minimum slope check", value: detail.checks.minSlopeOk, unit: null, cite: [TEN_STATES_CH30_CITE] },
      { key: "capacity_ok", label: "Capacity and max d/D check", value: detail.checks.capacityOk, unit: null, cite: [ASCE_MOP60_CITE] },
      { key: "min_velocity_ok", label: "Self-cleansing minimum velocity check", value: detail.checks.minVelocityOk, unit: null, cite: [TEN_STATES_CH30_CITE] },
      { key: "max_velocity_ok", label: "Maximum velocity / abrasion limit check", value: detail.checks.maxVelocityOk, unit: null, cite: [TEN_STATES_CH30_CITE, ASCE_MOP60_CITE] },
      { key: "tractive_force_ok", label: "Tractive force self-cleansing check", value: detail.checks.tractiveForceOk, unit: null, cite: [ASCE_MOP60_CITE] },
      { key: "cover_ok", label: "Minimum cover depth check", value: detail.checks.coverOk, unit: null, cite: [TEN_STATES_CH30_CITE] },
      { key: "drop_manhole_required", label: "Drop manhole required (>= 2.0 ft drop)", value: detail.profile.dropManholeRequired, unit: null, cite: [TEN_STATES_CH30_CITE] },
      { key: "status", label: "Overall gravity sewer check status", value: detail.status, unit: null, cite: [TEN_STATES_CH30_CITE, ASCE_MOP60_CITE] },
    ],
    steps,
    issues,
    detail,
  };
}

export const GRAVITY_SEWER_EXAMPLE: z.input<typeof gravitySewerInputSchema> = {
  pipe_diameter_in: 8,
  slope_ft_per_ft: 0.0045,
  average_daily_flow_gpd: 120000,
  manning_n: 0.013,
};

export const GRAVITY_SEWER_CALC = defineCalc({
  id: GRAVITY_SEWER_ID,
  version: "1.0.0",
  domain: "civil",
  title: "Sanitary gravity sewer sizing & partial-flow hydraulics (Ten States / ASCE MOP 60)",
  summary:
    "Sizes and verifies sanitary gravity sewer pipes per Ten States Standards Ch. 30 and ASCE MOP 60 / WEF FD-5: Harmon peaking factor, infiltration/inflow, exact circular partial-flow Manning hydraulics (d/D, V_peak, Froude number), self-cleansing velocity (>= 2.0 fps), boundary tractive force (tau >= 0.04 psf), minimum slope, cover depth, and drop manhole checks.",
  codeFamily: null,
  needsModel: false,
  input: gravitySewerInputSchema,
  example: GRAVITY_SEWER_EXAMPLE,
  references: GRAVITY_SEWER_REFERENCES,
  run: (input) => solveGravitySewer(input),
});
