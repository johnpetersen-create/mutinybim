// SPDX-License-Identifier: Apache-2.0
import { defineCalc, type CalcOutput, type CalcValue } from "@permitzip/bim-pack/runtime";
import { qty, to } from "@permitzip/bim-units";
import { z } from "zod";
import { BIORETENTION_BASIN_CALC_ID, BIORETENTION_BASIN_VERSION } from "./bioretention-basin-id";
import { BIORETENTION_BASIN_REFERENCES } from "./bioretention-basin-references";
import { MANNING_EQUATION, type CivilCitation } from "./citations";
import { FT2_PER_ACRE } from "./hydrology";
import { manningFullFlow } from "./manning";

/**
 * Stormwater Bioretention / Rain Garden & Infiltration Basin Sizing Calculation
 * (`civil.bioretention_basin`, v1.0.0):
 * - Water Quality Volume (WQv) per Center for Watershed Protection (CWP) /
 *   Maryland & Virginia Stormwater Design Manuals (Simple Method:
 *   Rv = 0.05 + 0.009 * I, WQv = P * Rv * A_sf / 12) or explicit override.
 * - Multi-layer storage geometry: trapezoidal frustum surface ponding volume,
 *   engineered soil media pore storage, and gravel/stone reservoir void storage,
 *   with exact quadratic auto-sizing of bottom surface area when omitted.
 * - Modified Darcy filter bed equation (CWP / MD / VA / FHWA HEC-22) for
 *   required media filter area Af, surface ponding draindown time, and full
 *   basin exfiltration/underdrain draindown time.
 * - Perforated underdrain full-pipe Manning capacity (reusing `manningFullFlow`)
 *   against peak media filtration flow, automatic underdrain requirement flag
 *   when design native subsoil infiltration fd < 0.50 in/h, optional sharp-crested
 *   emergency overflow weir check (Q = Cw * L * H^1.5), and seasonal high
 *   groundwater / bedrock vertical separation check (>= 2.0 ft standard).
 */

export const CWP_WQV_CITATION: CivilCitation = {
  source: "method",
  code: "CWP / Maryland & Virginia Stormwater Design Manuals",
  edition: "2000 / 2009",
  clause: "Simple Method Water Quality Volume (WQv)",
  detail: "Volumetric runoff coefficient Rv = 0.05 + 0.009·I and required water quality volume WQv = P·Rv·A_sf / 12 (ft³)",
  text: "CWP / Maryland & Virginia Stormwater Design Manual Simple Method Water Quality Volume (WQv)",
};

export const DARCY_FILTER_CITATION: CivilCitation = {
  source: "method",
  code: "Maryland / Virginia Stormwater Design Manual & FHWA HEC-22",
  edition: "4th ed.",
  clause: "Modified Darcy Filter Bed Equation & Bioretention Hydraulics",
  detail: "Required media surface area Af = (WQv·df) / [k·(hf + df)·tf], average gradient i = (hf + df)/df, and multi-layer storage",
  text: "Modified Darcy Filter Bed Equation (CWP / MD / VA Stormwater Manual & FHWA HEC-22)",
};

export const BMP_INFILTRATION_CRITERIA_CITATION: CivilCitation = {
  source: "design_criteria",
  code: "EPA / CWP Stormwater BMP Design Criteria",
  edition: "2009",
  clause: "Infiltration Safety Factor, Draindown, Ponding & Groundwater Separation",
  detail: "Design infiltration fd = fc / FS (default FS = 2.0); full infiltration requires fd >= 0.50 in/h; surface draindown <= 24 h; total draindown <= 48 h (or local limit); minimum 2.0 ft seasonal high groundwater separation below excavation invert",
  text: "EPA / CWP Stormwater BMP Criteria (FS = 2.0, fd >= 0.50 in/h for full infiltration, 24 h surface / 48 h total draindown, 2.0 ft groundwater separation)",
};

export const SHARP_CRESTED_WEIR_CITATION: CivilCitation = {
  source: "method",
  code: "FHWA HEC-22, Urban Drainage Design Manual",
  edition: "4th ed.",
  clause: "Chapter 8, Sharp-Crested Rectangular Weir",
  detail: "Q = Cw·L·H^1.5 with standard US customary discharge coefficient Cw = 3.33",
  text: "FHWA HEC-22 Chapter 8 sharp-crested rectangular weir equation Q = 3.33·L·H^1.5",
};

export const BIORETENTION_BASIN_INPUTS_NOTE =
  "Evaluates single-event water quality volume (WQv), multi-layer static storage, Modified Darcy media filtration, native subsoil exfiltration draindown, perforated underdrain Manning capacity, optional sharp-crested overflow weir capacity, and vertical groundwater separation from stated site inputs.";

export const BIORETENTION_BASIN_SCOPE_NOTE =
  "Does not perform dynamic multi-storm hydrograph routing (use civil.detention_routing), sediment forebay sizing, vegetation species selection, groundwater mounding finite-element analysis, or structural retaining wall design for vertical walled planters.";

export const BIORETENTION_FACILITY_MODES = [
  "bioretention_full_infiltration",
  "bioretention_underdrain",
  "infiltration_basin",
] as const;

export type BioretentionFacilityMode = (typeof BIORETENTION_FACILITY_MODES)[number];
export type BioretentionStatus = "PASS" | "FAIL";

const UNDERDRAIN_MIN_DESIGN_INFILTRATION_IN_PER_HR = 0.5;
const MIN_BIORETENTION_MEDIA_DEPTH_FT = 1.5;
const DEFAULT_WATER_QUALITY_RAINFALL_IN = 1.0;
const DEFAULT_MEDIA_K_IN_PER_HR = 1.5;
const DEFAULT_MEDIA_POROSITY = 0.25;
const DEFAULT_STONE_POROSITY = 0.4;
const DEFAULT_FREEBOARD_FT = 0.5;
const DEFAULT_INFILTRATION_SF = 2.0;
const DEFAULT_MAX_SURFACE_DRAIN_HR = 24;
const DEFAULT_MAX_TOTAL_DRAIN_HR = 48;
const DEFAULT_MIN_GROUNDWATER_SEP_FT = 2.0;
const DEFAULT_UNDERDRAIN_DIA_IN = 6;
const DEFAULT_UNDERDRAIN_SLOPE_PCT = 0.5;
const DEFAULT_UNDERDRAIN_MANNING_N = 0.012;
const DEFAULT_WEIR_COEFF = 3.33;

export const bioretentionBasinInputSchema = z
  .object({
    mark: z.string().trim().min(1).max(64).optional(),
    facility_mode: z.enum(BIORETENTION_FACILITY_MODES).default("bioretention_full_infiltration"),
    drainage_area_acres: z.number().positive().max(500).optional(),
    drainage_area_sf: z.number().positive().max(500 * FT2_PER_ACRE).optional(),
    impervious_pct: z.number().min(0).max(100).optional(),
    water_quality_rainfall_in: z.number().positive().max(25).default(DEFAULT_WATER_QUALITY_RAINFALL_IN),
    required_wqv_ft3: z.number().positive().optional(),
    basin_bottom_area_sf: z.number().positive().optional(),
    side_slope_h_to_v: z.number().min(0).max(10).default(3),
    ponding_depth_ft: z.number().positive().max(6).optional(),
    max_ponding_depth_ft: z.number().positive().max(6).optional(),
    media_depth_ft: z.number().min(0).max(8).optional(),
    media_porosity: z.number().min(0).max(0.6).default(DEFAULT_MEDIA_POROSITY),
    stone_depth_ft: z.number().min(0).max(8).optional(),
    stone_porosity: z.number().min(0).max(0.6).default(DEFAULT_STONE_POROSITY),
    freeboard_ft: z.number().min(0).max(4).default(DEFAULT_FREEBOARD_FT),
    excavation_depth_ft: z.number().positive().max(25).optional(),
    media_k_in_per_hr: z.number().positive().max(24).optional(),
    media_k_ft_per_day: z.number().positive().max(48).optional(),
    subsoil_infiltration_in_per_hr: z.number().min(0).max(50),
    infiltration_safety_factor: z.number().min(1).max(10).default(DEFAULT_INFILTRATION_SF),
    target_media_drain_hr: z.number().positive().max(120).optional(),
    max_surface_drain_hr: z.number().positive().max(120).default(DEFAULT_MAX_SURFACE_DRAIN_HR),
    max_total_drain_hr: z.number().positive().max(240).default(DEFAULT_MAX_TOTAL_DRAIN_HR),
    underdrain_dia_in: z.number().min(2).max(24).optional(),
    underdrain_slope_pct: z.number().positive().max(20).optional(),
    underdrain_manning_n: z.number().positive().max(0.05).default(DEFAULT_UNDERDRAIN_MANNING_N),
    underdrain_count: z.number().int().min(1).max(12).default(1),
    overflow_weir_length_ft: z.number().positive().max(100).optional(),
    peak_inflow_cfs: z.number().positive().max(1000).optional(),
    overflow_head_ft: z.number().positive().max(4).optional(),
    weir_coefficient: z.number().positive().max(5).default(DEFAULT_WEIR_COEFF),
    water_table_depth_ft: z.number().positive().max(200).optional(),
    min_groundwater_separation_ft: z.number().min(0).max(20).default(DEFAULT_MIN_GROUNDWATER_SEP_FT),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.drainage_area_acres !== undefined && v.drainage_area_sf !== undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["drainage_area_acres"],
        message: "give either drainage_area_acres or drainage_area_sf, not both",
      });
    }
    if (v.required_wqv_ft3 === undefined) {
      if (v.drainage_area_acres === undefined && v.drainage_area_sf === undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["drainage_area_acres"],
          message: "give drainage_area_acres (or drainage_area_sf) unless required_wqv_ft3 is provided directly",
        });
      }
      if (v.impervious_pct === undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["impervious_pct"],
          message: "give impervious_pct (0 to 100) unless required_wqv_ft3 is provided directly",
        });
      }
    }
    if (v.media_k_in_per_hr !== undefined && v.media_k_ft_per_day !== undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["media_k_in_per_hr"],
        message: "give either media_k_in_per_hr or media_k_ft_per_day, not both",
      });
    }
    if (v.facility_mode !== "infiltration_basin" && v.media_depth_ft === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["media_depth_ft"],
        message: "bioretention modes require a positive engineered soil media depth (media_depth_ft > 0); use infiltration_basin for basins without media",
      });
    }
    if (v.peak_inflow_cfs !== undefined && v.overflow_weir_length_ft === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["overflow_weir_length_ft"],
        message: "give overflow_weir_length_ft when checking peak_inflow_cfs",
      });
    }
    if (v.overflow_weir_length_ft !== undefined && v.overflow_head_ft === undefined && v.freeboard_ft <= 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["overflow_head_ft"],
        message: "give a positive overflow_head_ft when freeboard_ft is 0",
      });
    }
  });

export type BioretentionBasinInput = z.input<typeof bioretentionBasinInputSchema>;
export type BioretentionBasinParsedInput = z.output<typeof bioretentionBasinInputSchema>;

export interface BioretentionBasinResult {
  readonly status: BioretentionStatus;
  readonly overallPass: boolean;
  readonly failedChecks: readonly string[];
  readonly mark: string | null;
  readonly facilityMode: BioretentionFacilityMode;
  readonly drainageAreaAcres: number | null;
  readonly drainageAreaSf: number | null;
  readonly imperviousPct: number | null;
  readonly waterQualityRainfallIn: number;
  readonly runoffCoefficientRv: number | null;
  readonly requiredWqvFt3: number;
  readonly wqvSource: "simple_method" | "override";
  readonly autoSized: boolean;
  readonly basinBottomAreaSf: number;
  readonly basinTopAreaSf: number;
  readonly sideSlopeHToV: number;
  readonly pondingDepthFt: number;
  readonly maxPondingDepthFt: number;
  readonly mediaDepthFt: number;
  readonly mediaPorosity: number;
  readonly stoneDepthFt: number;
  readonly stonePorosity: number;
  readonly freeboardFt: number;
  readonly excavationDepthFt: number;
  readonly surfacePondingStorageFt3: number;
  readonly mediaPoreStorageFt3: number;
  readonly stoneReservoirStorageFt3: number;
  readonly totalProvidedStorageFt3: number;
  readonly storageRatio: number;
  readonly mediaKInPerHr: number;
  readonly mediaKFtPerDay: number;
  readonly subsoilInfiltrationInPerHr: number;
  readonly infiltrationSafetyFactor: number;
  readonly designSubsoilInfiltrationInPerHr: number;
  readonly targetMediaDrainHr: number;
  readonly darcyRequiredAreaSf: number;
  readonly mediaAvgGradient: number;
  readonly mediaAvgVelocityFtPerHr: number;
  readonly peakFilterFlowCfs: number;
  readonly maxSurfaceDrainHr: number;
  readonly maxTotalDrainHr: number;
  readonly surfaceDraindownHr: number | null;
  readonly totalDraindownHr: number | null;
  readonly underdrainRequired: boolean;
  readonly underdrainProvided: boolean;
  readonly underdrainDiaIn: number | null;
  readonly underdrainSlopePct: number | null;
  readonly underdrainManningN: number;
  readonly underdrainCount: number;
  readonly underdrainCapacityCfs: number | null;
  readonly underdrainVelocityFps: number | null;
  readonly underdrainUtilization: number | null;
  readonly overflowChecked: boolean;
  readonly overflowWeirLengthFt: number | null;
  readonly overflowHeadFt: number | null;
  readonly weirCoefficient: number;
  readonly peakInflowCfs: number | null;
  readonly overflowCapacityCfs: number | null;
  readonly overflowUtilization: number | null;
  readonly waterTableDepthFt: number | null;
  readonly minGroundwaterSeparationFt: number;
  readonly groundwaterSeparationFt: number | null;
  readonly checks: {
    readonly storageOk: boolean;
    readonly pondingDepthOk: boolean;
    readonly surfaceDraindownOk: boolean;
    readonly totalDraindownOk: boolean;
    readonly underdrainCapacityOk: boolean;
    readonly groundwaterSeparationOk: boolean | null;
    readonly overflowOk: boolean | null;
  };
}

function roundTo(value: number, digits: number): number {
  const factor = Math.pow(10, digits);
  return Math.round(value * factor) / factor;
}

/** Frustum top area and ponding volume for an equidimensional basin with bottom area Ab, depth dp, and side slope z (H:V). */
function pondingFrustum(bottomAreaSf: number, pondingDepthFt: number, sideSlopeHToV: number): { readonly topAreaSf: number; readonly volumeFt3: number } {
  const bottomSideFt = Math.sqrt(bottomAreaSf);
  const topSideFt = bottomSideFt + 2 * sideSlopeHToV * pondingDepthFt;
  const topAreaSf = topSideFt * topSideFt;
  const volumeFt3 = (pondingDepthFt / 3) * (bottomAreaSf + topAreaSf + Math.sqrt(bottomAreaSf * topAreaSf));
  return { topAreaSf, volumeFt3 };
}

/** Exact minimum bottom area (ft²) such that V_pond(Ab) + V_media(Ab) + V_stone(Ab) = targetVolumeFt3. */
function requiredBottomAreaForStorage(
  targetVolumeFt3: number,
  pondingDepthFt: number,
  sideSlopeHToV: number,
  mediaDepthFt: number,
  mediaPorosity: number,
  stoneDepthFt: number,
  stonePorosity: number,
): number {
  const effectiveDepth = pondingDepthFt + mediaDepthFt * mediaPorosity + stoneDepthFt * stonePorosity;
  if (sideSlopeHToV === 0) {
    return targetVolumeFt3 / effectiveDepth;
  }
  // V(L) = a*L^2 + b*L + c_0 where L = sqrt(Ab)
  const a = effectiveDepth;
  const b = 2 * sideSlopeHToV * pondingDepthFt * pondingDepthFt;
  const c = (4 / 3) * sideSlopeHToV * sideSlopeHToV * pondingDepthFt * pondingDepthFt * pondingDepthFt - targetVolumeFt3;
  if (c >= 0) return 25;
  const disc = b * b - 4 * a * c;
  const l = (-b + Math.sqrt(Math.max(0, disc))) / (2 * a);
  return l * l;
}

export function runBioretentionBasin(input: BioretentionBasinParsedInput): CalcOutput<BioretentionBasinResult> {
  const isInfiltrationOnly = input.facility_mode === "infiltration_basin";
  const isUnderdrained = input.facility_mode === "bioretention_underdrain";

  const pondingDepthFt = input.ponding_depth_ft ?? (isInfiltrationOnly ? 1.5 : 0.75);
  const maxPondingDepthFt = input.max_ponding_depth_ft ?? (isInfiltrationOnly ? 2.0 : 1.0);
  const mediaDepthFt = input.media_depth_ft ?? (isInfiltrationOnly ? 0 : 2.5);
  const stoneDepthFt = input.stone_depth_ft ?? (isInfiltrationOnly ? 0 : 1.0);
  const mediaPorosity = input.media_porosity;
  const stonePorosity = input.stone_porosity;
  const freeboardFt = input.freeboard_ft;
  const sideSlopeHToV = input.side_slope_h_to_v;

  const mediaKInPerHr =
    input.media_k_in_per_hr !== undefined
      ? input.media_k_in_per_hr
      : input.media_k_ft_per_day !== undefined
        ? input.media_k_ft_per_day / 2
        : DEFAULT_MEDIA_K_IN_PER_HR;
  const mediaKFtPerDay = mediaKInPerHr * 2;
  const mediaKFtPerHr = mediaKInPerHr / 12;

  const designSubsoilInfiltrationInPerHr = input.subsoil_infiltration_in_per_hr / input.infiltration_safety_factor;
  const designSubsoilFtPerHr = designSubsoilInfiltrationInPerHr / 12;
  const targetMediaDrainHr = input.target_media_drain_hr ?? input.max_surface_drain_hr;

  // 1. Drainage catchment & Water Quality Volume (WQv)
  const drainageAreaSf =
    input.drainage_area_sf !== undefined
      ? input.drainage_area_sf
      : input.drainage_area_acres !== undefined
        ? input.drainage_area_acres * FT2_PER_ACRE
        : null;
  const drainageAreaAcres = drainageAreaSf !== null ? drainageAreaSf / FT2_PER_ACRE : null;
  const imperviousPct = input.impervious_pct ?? null;
  const runoffCoefficientRv = imperviousPct !== null ? 0.05 + 0.009 * imperviousPct : null;

  let requiredWqvFt3: number;
  let wqvSource: "simple_method" | "override";
  if (input.required_wqv_ft3 !== undefined) {
    requiredWqvFt3 = input.required_wqv_ft3;
    wqvSource = "override";
  } else {
    // Guaranteed non-null by Zod superRefine
    requiredWqvFt3 = (input.water_quality_rainfall_in * (runoffCoefficientRv ?? 0) * (drainageAreaSf ?? 0)) / 12;
    wqvSource = "simple_method";
  }

  // 2. Modified Darcy required filter area Af
  const avgPondingHeadFt = pondingDepthFt / 2;
  const mediaAvgGradient = mediaDepthFt > 0 ? (avgPondingHeadFt + mediaDepthFt) / mediaDepthFt : 1.0;
  const mediaPeakGradient = mediaDepthFt > 0 ? (pondingDepthFt + mediaDepthFt) / mediaDepthFt : 1.0;
  const mediaAvgVelocityFtPerHr = mediaDepthFt > 0 ? mediaKFtPerHr * mediaAvgGradient : designSubsoilFtPerHr;

  let darcyRequiredAreaSf: number;
  if (mediaDepthFt > 0) {
    darcyRequiredAreaSf = (requiredWqvFt3 * mediaDepthFt) / (mediaKFtPerHr * (avgPondingHeadFt + mediaDepthFt) * targetMediaDrainHr);
  } else if (designSubsoilFtPerHr > 0) {
    darcyRequiredAreaSf = requiredWqvFt3 / (designSubsoilFtPerHr * input.max_total_drain_hr);
  } else {
    darcyRequiredAreaSf = Number.POSITIVE_INFINITY;
  }

  // 3. Basin bottom surface area (given or auto-sized)
  const autoSized = input.basin_bottom_area_sf === undefined;
  let basinBottomAreaSf: number;
  if (input.basin_bottom_area_sf !== undefined) {
    basinBottomAreaSf = input.basin_bottom_area_sf;
  } else {
    const areaForStorage = requiredBottomAreaForStorage(
      requiredWqvFt3,
      pondingDepthFt,
      sideSlopeHToV,
      mediaDepthFt,
      mediaPorosity,
      stoneDepthFt,
      stonePorosity,
    );
    const finiteDarcy = Number.isFinite(darcyRequiredAreaSf) ? darcyRequiredAreaSf : 0;
    basinBottomAreaSf = Math.ceil(Math.max(areaForStorage, finiteDarcy, 25) / 10) * 10;
  }

  // 4. Multi-layer static storage
  const ponding = pondingFrustum(basinBottomAreaSf, pondingDepthFt, sideSlopeHToV);
  const surfacePondingStorageFt3 = ponding.volumeFt3;
  const mediaPoreStorageFt3 = basinBottomAreaSf * mediaDepthFt * mediaPorosity;
  const stoneReservoirStorageFt3 = basinBottomAreaSf * stoneDepthFt * stonePorosity;
  const totalProvidedStorageFt3 = surfacePondingStorageFt3 + mediaPoreStorageFt3 + stoneReservoirStorageFt3;
  const storageRatio = totalProvidedStorageFt3 / requiredWqvFt3;
  const storageOk = totalProvidedStorageFt3 >= requiredWqvFt3;

  // 5. Peak media filtration flow & perforated underdrain Manning check
  const peakFilterFlowCfs =
    mediaDepthFt > 0
      ? (mediaKFtPerHr * mediaPeakGradient * basinBottomAreaSf) / 3600
      : (designSubsoilFtPerHr * basinBottomAreaSf) / 3600;

  const underdrainRequired = designSubsoilInfiltrationInPerHr < UNDERDRAIN_MIN_DESIGN_INFILTRATION_IN_PER_HR;
  const underdrainProvided = isUnderdrained;

  let underdrainDiaIn: number | null = null;
  let underdrainSlopePct: number | null = null;
  let underdrainCapacityCfs: number | null = null;
  let underdrainVelocityFps: number | null = null;
  let underdrainUtilization: number | null = null;
  let underdrainCapacityOk: boolean;

  if (underdrainProvided) {
    underdrainDiaIn = input.underdrain_dia_in ?? DEFAULT_UNDERDRAIN_DIA_IN;
    underdrainSlopePct = input.underdrain_slope_pct ?? DEFAULT_UNDERDRAIN_SLOPE_PCT;
    const singlePipe = manningFullFlow(
      qty("length", underdrainDiaIn, "in"),
      qty("slope", underdrainSlopePct, "%"),
      input.underdrain_manning_n,
    );
    underdrainCapacityCfs = to(singlePipe.capacity, "cfs") * input.underdrain_count;
    underdrainVelocityFps = to(singlePipe.velocity, "ft/s");
    underdrainUtilization = underdrainCapacityCfs > 0 ? peakFilterFlowCfs / underdrainCapacityCfs : Number.POSITIVE_INFINITY;
    underdrainCapacityOk = underdrainCapacityCfs >= peakFilterFlowCfs;
  } else {
    underdrainCapacityOk = !underdrainRequired;
  }

  // 6. Surface ponding & full basin draindown times
  let surfaceDraindownHr: number | null;
  let totalDraindownHr: number | null;

  if (isUnderdrained) {
    surfaceDraindownHr = surfacePondingStorageFt3 / (basinBottomAreaSf * mediaAvgVelocityFtPerHr);
    const mediaDrainHr = (surfacePondingStorageFt3 + mediaPoreStorageFt3) / (basinBottomAreaSf * mediaAvgVelocityFtPerHr);
    const stoneDrainHr =
      stoneReservoirStorageFt3 > 0 && underdrainCapacityCfs !== null && underdrainCapacityCfs > 0
        ? stoneReservoirStorageFt3 / (underdrainCapacityCfs * 3600)
        : 0;
    totalDraindownHr = mediaDrainHr + stoneDrainHr;
  } else if (isInfiltrationOnly) {
    if (designSubsoilFtPerHr > 0) {
      surfaceDraindownHr = surfacePondingStorageFt3 / (basinBottomAreaSf * designSubsoilFtPerHr);
      totalDraindownHr = totalProvidedStorageFt3 / (basinBottomAreaSf * designSubsoilFtPerHr);
    } else {
      surfaceDraindownHr = null;
      totalDraindownHr = null;
    }
  } else {
    // bioretention_full_infiltration: sustained rate governed by limiting layer min(media Darcy, design subsoil)
    const governingRateFtPerHr = Math.min(mediaAvgVelocityFtPerHr, designSubsoilFtPerHr);
    if (governingRateFtPerHr > 0 && designSubsoilFtPerHr > 0) {
      surfaceDraindownHr = surfacePondingStorageFt3 / (basinBottomAreaSf * governingRateFtPerHr);
      totalDraindownHr = totalProvidedStorageFt3 / (basinBottomAreaSf * designSubsoilFtPerHr);
    } else {
      surfaceDraindownHr = null;
      totalDraindownHr = null;
    }
  }

  const surfaceDraindownOk = surfaceDraindownHr !== null && surfaceDraindownHr <= input.max_surface_drain_hr;
  const totalDraindownOk = totalDraindownHr !== null && totalDraindownHr <= input.max_total_drain_hr;

  // 7. Ponding depth & groundwater / bedrock separation checks
  const pondingDepthOk = pondingDepthFt <= maxPondingDepthFt;
  const excavationDepthFt = input.excavation_depth_ft ?? (freeboardFt + pondingDepthFt + mediaDepthFt + stoneDepthFt);

  const waterTableDepthFt = input.water_table_depth_ft ?? null;
  const groundwaterSeparationFt = waterTableDepthFt !== null ? waterTableDepthFt - excavationDepthFt : null;
  const groundwaterSeparationOk =
    groundwaterSeparationFt !== null ? groundwaterSeparationFt >= input.min_groundwater_separation_ft : null;

  // 8. Optional emergency overflow weir check
  const overflowChecked = input.overflow_weir_length_ft !== undefined;
  let overflowWeirLengthFt: number | null = null;
  let overflowHeadFt: number | null = null;
  let peakInflowCfs: number | null = null;
  let overflowCapacityCfs: number | null = null;
  let overflowUtilization: number | null = null;
  let overflowOk: boolean | null = null;

  if (overflowChecked && input.overflow_weir_length_ft !== undefined) {
    overflowWeirLengthFt = input.overflow_weir_length_ft;
    overflowHeadFt = input.overflow_head_ft ?? freeboardFt;
    overflowCapacityCfs = input.weir_coefficient * overflowWeirLengthFt * Math.pow(overflowHeadFt, 1.5);
    peakInflowCfs = input.peak_inflow_cfs ?? null;
    if (peakInflowCfs !== null) {
      overflowUtilization = peakInflowCfs / overflowCapacityCfs;
      overflowOk = overflowCapacityCfs >= peakInflowCfs;
    } else {
      overflowOk = true;
    }
  }

  // 9. Overall compliance and issues
  const failedChecks: string[] = [];
  const issues: { readonly severity: "error" | "warning" | "info"; readonly message: string; readonly cite: readonly CivilCitation[] }[] = [];

  if (!storageOk) {
    failedChecks.push("storage");
    issues.push({
      severity: "error",
      message: `Provided storage (${roundTo(totalProvidedStorageFt3, 1)} ft3) is below required WQv (${roundTo(requiredWqvFt3, 1)} ft3); storage ratio = ${roundTo(storageRatio, 3)}.`,
      cite: [CWP_WQV_CITATION, DARCY_FILTER_CITATION],
    });
  }
  if (!pondingDepthOk) {
    failedChecks.push("ponding_depth");
    issues.push({
      severity: "error",
      message: `Surface ponding depth (${roundTo(pondingDepthFt, 2)} ft) exceeds the ${roundTo(maxPondingDepthFt, 2)} ft maximum for ${input.facility_mode}.`,
      cite: [BMP_INFILTRATION_CRITERIA_CITATION],
    });
  }
  if (!isInfiltrationOnly && mediaDepthFt < MIN_BIORETENTION_MEDIA_DEPTH_FT) {
    issues.push({
      severity: "warning",
      message: `Engineered bioretention media depth (${roundTo(mediaDepthFt, 2)} ft) is shallower than the ${MIN_BIORETENTION_MEDIA_DEPTH_FT.toFixed(1)} ft standard BMP minimum for pollutant filtration and root zone depth.`,
      cite: [DARCY_FILTER_CITATION, BMP_INFILTRATION_CRITERIA_CITATION],
    });
  }
  if (underdrainRequired && !underdrainProvided) {
    failedChecks.push("underdrain_required");
    issues.push({
      severity: "error",
      message: `Design native subsoil infiltration fd = ${roundTo(designSubsoilInfiltrationInPerHr, 3)} in/h (fc = ${roundTo(input.subsoil_infiltration_in_per_hr, 2)} in/h / FS ${input.infiltration_safety_factor}) is below the ${UNDERDRAIN_MIN_DESIGN_INFILTRATION_IN_PER_HR.toFixed(2)} in/h minimum for full infiltration; switch to facility_mode "bioretention_underdrain" with a perforated underdrain.`,
      cite: [BMP_INFILTRATION_CRITERIA_CITATION],
    });
  } else if (underdrainProvided && !underdrainCapacityOk && underdrainCapacityCfs !== null) {
    failedChecks.push("underdrain_capacity");
    issues.push({
      severity: "error",
      message: `Perforated underdrain capacity (${roundTo(underdrainCapacityCfs, 4)} cfs) is below peak media filtration flow (${roundTo(peakFilterFlowCfs, 4)} cfs); upsize pipe diameter, slope, or parallel pipe count.`,
      cite: [MANNING_EQUATION, DARCY_FILTER_CITATION],
    });
  }
  if (!surfaceDraindownOk) {
    failedChecks.push("surface_draindown");
    issues.push({
      severity: "error",
      message:
        surfaceDraindownHr === null
          ? `Zero native subsoil infiltration prevents surface ponding draindown within ${input.max_surface_drain_hr} h.`
          : `Surface ponding draindown time (${roundTo(surfaceDraindownHr, 2)} h) exceeds the ${input.max_surface_drain_hr} h limit.`,
      cite: [DARCY_FILTER_CITATION, BMP_INFILTRATION_CRITERIA_CITATION],
    });
  }
  if (!totalDraindownOk) {
    failedChecks.push("total_draindown");
    issues.push({
      severity: "error",
      message:
        totalDraindownHr === null
          ? `Zero native subsoil infiltration prevents full basin draindown within ${input.max_total_drain_hr} h.`
          : `Full basin draindown time (${roundTo(totalDraindownHr, 2)} h) exceeds the ${input.max_total_drain_hr} h limit.`,
      cite: [BMP_INFILTRATION_CRITERIA_CITATION],
    });
  }
  if (groundwaterSeparationOk === false && groundwaterSeparationFt !== null) {
    failedChecks.push("groundwater_separation");
    issues.push({
      severity: "error",
      message: `Seasonal high groundwater separation (${roundTo(groundwaterSeparationFt, 2)} ft = ${roundTo(waterTableDepthFt ?? 0, 2)} ft GWT - ${roundTo(excavationDepthFt, 2)} ft excavation) is below the ${roundTo(input.min_groundwater_separation_ft, 2)} ft BMP minimum.`,
      cite: [BMP_INFILTRATION_CRITERIA_CITATION],
    });
  } else if (groundwaterSeparationOk === null) {
    issues.push({
      severity: "info",
      message: "water_table_depth_ft was not provided; vertical separation to seasonal high groundwater / bedrock was not checked.",
      cite: [BMP_INFILTRATION_CRITERIA_CITATION],
    });
  }
  if (overflowOk === false && overflowCapacityCfs !== null && peakInflowCfs !== null) {
    failedChecks.push("overflow_weir");
    issues.push({
      severity: "error",
      message: `Emergency overflow weir capacity (${roundTo(overflowCapacityCfs, 3)} cfs) is below peak bypass inflow (${roundTo(peakInflowCfs, 3)} cfs).`,
      cite: [SHARP_CRESTED_WEIR_CITATION],
    });
  }
  if (underdrainProvided && underdrainSlopePct !== null && underdrainSlopePct < 0.5) {
    issues.push({
      severity: "warning",
      message: `Underdrain slope (${underdrainSlopePct}%) is flatter than the 0.5% recommended minimum for self-cleansing.`,
      cite: [MANNING_EQUATION],
    });
  }

  const overallPass =
    storageOk &&
    pondingDepthOk &&
    surfaceDraindownOk &&
    totalDraindownOk &&
    underdrainCapacityOk &&
    groundwaterSeparationOk !== false &&
    overflowOk !== false;
  const status: BioretentionStatus = overallPass ? "PASS" : "FAIL";

  const detail: BioretentionBasinResult = {
    status,
    overallPass,
    failedChecks,
    mark: input.mark ?? null,
    facilityMode: input.facility_mode,
    drainageAreaAcres,
    drainageAreaSf,
    imperviousPct,
    waterQualityRainfallIn: input.water_quality_rainfall_in,
    runoffCoefficientRv,
    requiredWqvFt3,
    wqvSource,
    autoSized,
    basinBottomAreaSf,
    basinTopAreaSf: ponding.topAreaSf,
    sideSlopeHToV,
    pondingDepthFt,
    maxPondingDepthFt,
    mediaDepthFt,
    mediaPorosity,
    stoneDepthFt,
    stonePorosity,
    freeboardFt,
    excavationDepthFt,
    surfacePondingStorageFt3,
    mediaPoreStorageFt3,
    stoneReservoirStorageFt3,
    totalProvidedStorageFt3,
    storageRatio,
    mediaKInPerHr,
    mediaKFtPerDay,
    subsoilInfiltrationInPerHr: input.subsoil_infiltration_in_per_hr,
    infiltrationSafetyFactor: input.infiltration_safety_factor,
    designSubsoilInfiltrationInPerHr,
    targetMediaDrainHr,
    darcyRequiredAreaSf,
    mediaAvgGradient,
    mediaAvgVelocityFtPerHr,
    peakFilterFlowCfs,
    maxSurfaceDrainHr: input.max_surface_drain_hr,
    maxTotalDrainHr: input.max_total_drain_hr,
    surfaceDraindownHr,
    totalDraindownHr,
    underdrainRequired,
    underdrainProvided,
    underdrainDiaIn,
    underdrainSlopePct,
    underdrainManningN: input.underdrain_manning_n,
    underdrainCount: input.underdrain_count,
    underdrainCapacityCfs,
    underdrainVelocityFps,
    underdrainUtilization,
    overflowChecked,
    overflowWeirLengthFt,
    overflowHeadFt,
    weirCoefficient: input.weir_coefficient,
    peakInflowCfs,
    overflowCapacityCfs,
    overflowUtilization,
    waterTableDepthFt,
    minGroundwaterSeparationFt: input.min_groundwater_separation_ft,
    groundwaterSeparationFt,
    checks: {
      storageOk,
      pondingDepthOk,
      surfaceDraindownOk,
      totalDraindownOk,
      underdrainCapacityOk,
      groundwaterSeparationOk,
      overflowOk,
    },
  };

  // All CalcValue keys are strictly alphabetical snake_case with ZERO digits.
  const values: CalcValue[] = [
    { key: "required_wqv", label: "Required water quality volume (WQv)", value: roundTo(requiredWqvFt3, 2), unit: "ft3", cite: [CWP_WQV_CITATION] },
  ];
  if (runoffCoefficientRv !== null) {
    values.push({ key: "runoff_coefficient", label: "Volumetric runoff coefficient (Rv)", value: roundTo(runoffCoefficientRv, 4), unit: "1", cite: [CWP_WQV_CITATION] });
  }
  values.push(
    { key: "basin_bottom_area", label: "Basin bottom surface area", value: roundTo(basinBottomAreaSf, 1), unit: "ft2", cite: [DARCY_FILTER_CITATION] },
    { key: "surface_ponding_storage", label: "Surface ponding storage", value: roundTo(surfacePondingStorageFt3, 2), unit: "ft3", cite: [DARCY_FILTER_CITATION] },
    { key: "media_pore_storage", label: "Engineered media pore storage", value: roundTo(mediaPoreStorageFt3, 2), unit: "ft3", cite: [DARCY_FILTER_CITATION] },
    { key: "stone_reservoir_storage", label: "Stone reservoir void storage", value: roundTo(stoneReservoirStorageFt3, 2), unit: "ft3", cite: [DARCY_FILTER_CITATION] },
    { key: "provided_storage", label: "Total provided storage", value: roundTo(totalProvidedStorageFt3, 2), unit: "ft3", cite: [DARCY_FILTER_CITATION] },
    { key: "storage_ratio", label: "Storage ratio (provided / required)", value: roundTo(storageRatio, 4), unit: "1", cite: [CWP_WQV_CITATION, DARCY_FILTER_CITATION] },
    {
      key: "darcy_required_area",
      label: "Modified Darcy required surface area (Af)",
      value: Number.isFinite(darcyRequiredAreaSf) ? roundTo(darcyRequiredAreaSf, 2) : null,
      unit: "ft2",
      cite: [DARCY_FILTER_CITATION],
    },
    { key: "design_infiltration_rate", label: "Design native subsoil infiltration (fd)", value: roundTo(designSubsoilInfiltrationInPerHr, 4), unit: "in/h", cite: [BMP_INFILTRATION_CRITERIA_CITATION] },
    {
      key: "surface_draindown_time",
      label: "Surface ponding draindown time",
      value: surfaceDraindownHr !== null ? roundTo(surfaceDraindownHr, 2) : null,
      unit: "h",
      cite: [DARCY_FILTER_CITATION, BMP_INFILTRATION_CRITERIA_CITATION],
    },
    {
      key: "total_draindown_time",
      label: "Full basin draindown time",
      value: totalDraindownHr !== null ? roundTo(totalDraindownHr, 2) : null,
      unit: "h",
      cite: [BMP_INFILTRATION_CRITERIA_CITATION],
    },
    { key: "peak_filter_flow", label: "Peak media filtration flow", value: roundTo(peakFilterFlowCfs, 4), unit: "cfs", cite: [DARCY_FILTER_CITATION] },
  );
  if (underdrainCapacityCfs !== null) {
    values.push({ key: "underdrain_capacity", label: "Perforated underdrain capacity", value: roundTo(underdrainCapacityCfs, 4), unit: "cfs", cite: [MANNING_EQUATION] });
  }
  if (overflowCapacityCfs !== null) {
    values.push({ key: "overflow_capacity", label: "Emergency overflow weir capacity", value: roundTo(overflowCapacityCfs, 3), unit: "cfs", cite: [SHARP_CRESTED_WEIR_CITATION] });
  }
  values.push({ key: "excavation_depth", label: "Total excavation depth", value: roundTo(excavationDepthFt, 2), unit: "ft", cite: [BMP_INFILTRATION_CRITERIA_CITATION] });
  if (groundwaterSeparationFt !== null) {
    values.push({ key: "groundwater_separation", label: "Groundwater vertical separation", value: roundTo(groundwaterSeparationFt, 2), unit: "ft", cite: [BMP_INFILTRATION_CRITERIA_CITATION] });
  }
  values.push({ key: "overall_status", label: "Overall compliance status", value: status, unit: null, cite: [CWP_WQV_CITATION, DARCY_FILTER_CITATION, BMP_INFILTRATION_CRITERIA_CITATION] });

  const steps: { readonly label: string; readonly detail: string; readonly cite: readonly CivilCitation[] }[] = [
    {
      label: "Water quality volume (WQv)",
      detail:
        wqvSource === "override"
          ? `Using explicit WQv override = ${roundTo(requiredWqvFt3, 2)} ft3.`
          : `Rv = 0.05 + 0.009 x ${imperviousPct}% = ${roundTo(runoffCoefficientRv ?? 0, 4)}; A = ${roundTo(drainageAreaSf ?? 0, 1)} ft2 (${roundTo(drainageAreaAcres ?? 0, 3)} ac); WQv = (${input.water_quality_rainfall_in} in x ${roundTo(runoffCoefficientRv ?? 0, 4)} x ${roundTo(drainageAreaSf ?? 0, 1)} ft2) / 12 = ${roundTo(requiredWqvFt3, 2)} ft3.`,
      cite: [CWP_WQV_CITATION],
    },
    {
      label: "Multi-layer storage geometry",
      detail: `${autoSized ? "Auto-sized" : "Specified"} bottom area Ab = ${roundTo(basinBottomAreaSf, 1)} ft2 (top area At = ${roundTo(ponding.topAreaSf, 1)} ft2 at ${sideSlopeHToV}:1 side slopes): V_pond = ${roundTo(surfacePondingStorageFt3, 2)} ft3 + V_media = ${roundTo(mediaPoreStorageFt3, 2)} ft3 + V_stone = ${roundTo(stoneReservoirStorageFt3, 2)} ft3 = ${roundTo(totalProvidedStorageFt3, 2)} ft3 (ratio ${roundTo(storageRatio, 3)}).`,
      cite: [DARCY_FILTER_CITATION],
    },
    {
      label: "Modified Darcy filtration & subsoil exfiltration",
      detail: `Media k = ${roundTo(mediaKInPerHr, 2)} in/h (${roundTo(mediaKFtPerDay, 2)} ft/day), Af = ${Number.isFinite(darcyRequiredAreaSf) ? `${roundTo(darcyRequiredAreaSf, 1)} ft2` : "unbounded"}; design subsoil infiltration fd = ${roundTo(input.subsoil_infiltration_in_per_hr, 2)} / ${input.infiltration_safety_factor} = ${roundTo(designSubsoilInfiltrationInPerHr, 3)} in/h; surface draindown = ${surfaceDraindownHr !== null ? `${roundTo(surfaceDraindownHr, 2)} h` : "infinite"} (limit ${input.max_surface_drain_hr} h), total draindown = ${totalDraindownHr !== null ? `${roundTo(totalDraindownHr, 2)} h` : "infinite"} (limit ${input.max_total_drain_hr} h).`,
      cite: [DARCY_FILTER_CITATION, BMP_INFILTRATION_CRITERIA_CITATION],
    },
    {
      label: "Underdrain & groundwater separation",
      detail: `${underdrainProvided ? `${input.underdrain_count}x ${underdrainDiaIn} in perforated underdrain at ${underdrainSlopePct}% (n=${input.underdrain_manning_n}): Q_cap = ${roundTo(underdrainCapacityCfs ?? 0, 4)} cfs vs Q_filter = ${roundTo(peakFilterFlowCfs, 4)} cfs` : `No underdrain (underdrain_required = ${underdrainRequired})`}; excavation = ${roundTo(excavationDepthFt, 2)} ft${groundwaterSeparationFt !== null ? `, GWT separation = ${roundTo(groundwaterSeparationFt, 2)} ft (min ${input.min_groundwater_separation_ft} ft)` : ", GWT not provided"}.`,
      cite: [MANNING_EQUATION, BMP_INFILTRATION_CRITERIA_CITATION],
    },
    ...(overflowChecked && overflowCapacityCfs !== null && overflowWeirLengthFt !== null && overflowHeadFt !== null
      ? [
          {
            label: "Emergency overflow weir",
            detail: `Q_weir = ${input.weir_coefficient} x ${overflowWeirLengthFt} ft x (${overflowHeadFt} ft)^1.5 = ${roundTo(overflowCapacityCfs, 3)} cfs${peakInflowCfs !== null ? ` vs peak inflow ${peakInflowCfs} cfs (${overflowOk ? "PASS" : "FAIL"})` : ""}.`,
            cite: [SHARP_CRESTED_WEIR_CITATION],
          },
        ]
      : []),
  ];

  return { values, steps, issues, detail };
}

export const BIORETENTION_BASIN_EXAMPLE: BioretentionBasinInput = {
  mark: "BIO-1",
  facility_mode: "bioretention_full_infiltration",
  drainage_area_acres: 1.5,
  impervious_pct: 75,
  water_quality_rainfall_in: 1.2,
  basin_bottom_area_sf: 2700,
  side_slope_h_to_v: 3,
  ponding_depth_ft: 0.75,
  media_depth_ft: 2.5,
  media_porosity: 0.25,
  stone_depth_ft: 1.0,
  stone_porosity: 0.4,
  freeboard_ft: 0.5,
  media_k_in_per_hr: 1.5,
  subsoil_infiltration_in_per_hr: 2.4,
  infiltration_safety_factor: 2.0,
  water_table_depth_ft: 8.0,
};

export const BIORETENTION_BASIN_CALC = defineCalc({
  id: BIORETENTION_BASIN_CALC_ID,
  version: BIORETENTION_BASIN_VERSION,
  domain: "civil",
  title: "Stormwater bioretention & infiltration basin sizing (WQv & Darcy)",
  summary:
    "Water Quality Volume (WQv, CWP Simple Method), multi-layer ponding/media/stone storage, Modified Darcy filter area & draindown, native subsoil exfiltration, perforated underdrain Manning capacity, emergency overflow weir, and seasonal groundwater separation check.",
  codeFamily: null,
  needsModel: false,
  input: bioretentionBasinInputSchema,
  example: BIORETENTION_BASIN_EXAMPLE,
  references: BIORETENTION_BASIN_REFERENCES,
  run: (input) => runBioretentionBasin(input),
});
