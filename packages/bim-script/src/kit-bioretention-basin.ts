// SPDX-License-Identifier: Apache-2.0
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

/**
 * Pack-decoupled script-kit helpers for `civil.bioretention_basin` (v1.0.0).
 * Keeps `@permitzip/bim-script/src` strictly free of direct civil pack imports.
 */

export const CIVIL_BIORETENTION_BASIN_CALC_ID = "civil.bioretention_basin" as const;

export type CivilBioretentionFacilityMode =
  | "bioretention_full_infiltration"
  | "bioretention_underdrain"
  | "infiltration_basin";

export type CivilBioretentionStatus = "PASS" | "FAIL";

export interface CivilBioretentionBasinSpec {
  readonly mark?: string;
  readonly facility_mode?: CivilBioretentionFacilityMode;
  readonly drainage_area_acres?: number;
  readonly drainage_area_sf?: number;
  readonly impervious_pct?: number;
  readonly water_quality_rainfall_in?: number;
  readonly required_wqv_ft3?: number;
  readonly basin_bottom_area_sf?: number;
  readonly side_slope_h_to_v?: number;
  readonly ponding_depth_ft?: number;
  readonly max_ponding_depth_ft?: number;
  readonly media_depth_ft?: number;
  readonly media_porosity?: number;
  readonly stone_depth_ft?: number;
  readonly stone_porosity?: number;
  readonly freeboard_ft?: number;
  readonly excavation_depth_ft?: number;
  readonly media_k_in_per_hr?: number;
  readonly media_k_ft_per_day?: number;
  readonly subsoil_infiltration_in_per_hr: number;
  readonly infiltration_safety_factor?: number;
  readonly target_media_drain_hr?: number;
  readonly max_surface_drain_hr?: number;
  readonly max_total_drain_hr?: number;
  readonly underdrain_dia_in?: number;
  readonly underdrain_slope_pct?: number;
  readonly underdrain_manning_n?: number;
  readonly underdrain_count?: number;
  readonly overflow_weir_length_ft?: number;
  readonly peak_inflow_cfs?: number;
  readonly overflow_head_ft?: number;
  readonly weir_coefficient?: number;
  readonly water_table_depth_ft?: number;
  readonly min_groundwater_separation_ft?: number;
}

export interface CivilBioretentionBasinBlockSpec extends CivilBioretentionBasinSpec {
  readonly title?: string;
}

export interface CivilBioretentionBasinResult {
  readonly status: CivilBioretentionStatus;
  readonly overallPass: boolean;
  readonly failedChecks: readonly string[];
  readonly mark: string | null;
  readonly facilityMode: CivilBioretentionFacilityMode;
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

export interface CivilBioretentionBasinCheckResult {
  readonly calc: "civil.bioretention_basin";
  readonly status: CivilBioretentionStatus;
  readonly detail: CivilBioretentionBasinResult;
  readonly calculation: ReturnType<ScriptContext["calc"]>;
}

export interface CivilBioretentionBasinBlockResult {
  readonly template: "civil.bioretention_basin";
  readonly title: string;
  readonly options: Readonly<Record<string, string | number | boolean>>;
}

const BIORETENTION_SPEC_FIELDS = knownOptionKeys<CivilBioretentionBasinSpec>({
  mark: true,
  facility_mode: true,
  drainage_area_acres: true,
  drainage_area_sf: true,
  impervious_pct: true,
  water_quality_rainfall_in: true,
  required_wqv_ft3: true,
  basin_bottom_area_sf: true,
  side_slope_h_to_v: true,
  ponding_depth_ft: true,
  max_ponding_depth_ft: true,
  media_depth_ft: true,
  media_porosity: true,
  stone_depth_ft: true,
  stone_porosity: true,
  freeboard_ft: true,
  excavation_depth_ft: true,
  media_k_in_per_hr: true,
  media_k_ft_per_day: true,
  subsoil_infiltration_in_per_hr: true,
  infiltration_safety_factor: true,
  target_media_drain_hr: true,
  max_surface_drain_hr: true,
  max_total_drain_hr: true,
  underdrain_dia_in: true,
  underdrain_slope_pct: true,
  underdrain_manning_n: true,
  underdrain_count: true,
  overflow_weir_length_ft: true,
  peak_inflow_cfs: true,
  overflow_head_ft: true,
  weir_coefficient: true,
  water_table_depth_ft: true,
  min_groundwater_separation_ft: true,
});

const BIORETENTION_BLOCK_FIELDS = knownOptionKeys<CivilBioretentionBasinBlockSpec>({
  mark: true,
  facility_mode: true,
  drainage_area_acres: true,
  drainage_area_sf: true,
  impervious_pct: true,
  water_quality_rainfall_in: true,
  required_wqv_ft3: true,
  basin_bottom_area_sf: true,
  side_slope_h_to_v: true,
  ponding_depth_ft: true,
  max_ponding_depth_ft: true,
  media_depth_ft: true,
  media_porosity: true,
  stone_depth_ft: true,
  stone_porosity: true,
  freeboard_ft: true,
  excavation_depth_ft: true,
  media_k_in_per_hr: true,
  media_k_ft_per_day: true,
  subsoil_infiltration_in_per_hr: true,
  infiltration_safety_factor: true,
  target_media_drain_hr: true,
  max_surface_drain_hr: true,
  max_total_drain_hr: true,
  underdrain_dia_in: true,
  underdrain_slope_pct: true,
  underdrain_manning_n: true,
  underdrain_count: true,
  overflow_weir_length_ft: true,
  peak_inflow_cfs: true,
  overflow_head_ft: true,
  weir_coefficient: true,
  water_table_depth_ft: true,
  min_groundwater_separation_ft: true,
  title: true,
});

const VALID_FACILITY_MODES = new Set<string>([
  "bioretention_full_infiltration",
  "bioretention_underdrain",
  "infiltration_basin",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Size or check a stormwater bioretention cell, rain garden, or infiltration
 * basin per CWP / Maryland & Virginia Stormwater Manuals (Simple Method WQv)
 * and FHWA HEC-22 (Modified Darcy filtration, native subsoil draindown,
 * perforated underdrain Manning capacity, sharp-crested emergency overflow
 * weir, and seasonal high groundwater separation). Read-only.
 */
export function bioretentionBasin(
  ctx: ScriptContext,
  spec: CivilBioretentionBasinSpec,
): CivilBioretentionBasinCheckResult {
  if (!isRecord(spec)) throw new ScriptRunError("civil.bioretentionBasin requires a specification object.");
  assertKnownOptions(spec, BIORETENTION_SPEC_FIELDS, "civil.bioretentionBasin");
  const calculation = ctx.calc({ calc: CIVIL_BIORETENTION_BASIN_CALC_ID, inputs: spec });
  if (!calculation.ok) throw new ScriptRunError(`civil.bioretention_basin did not run: ${calculation.reason}`);
  const detail = calculation.run.detail as CivilBioretentionBasinResult;
  return { calc: CIVIL_BIORETENTION_BASIN_CALC_ID, status: detail.status, detail, calculation };
}

/**
 * Build a live `civil.bioretention_basin` calculation sheet block spec
 * (`{ template, title, options }`) ready to pass directly into
 * `documents.placeCalcBlock(ctx, sheet, block.template, at, { title: block.title, options: block.options })`.
 */
export function bioretentionBasinBlock(spec: CivilBioretentionBasinBlockSpec): CivilBioretentionBasinBlockResult {
  if (!isRecord(spec)) throw new ScriptRunError("civil.bioretentionBasinBlock requires a specification object.");
  assertKnownOptions(spec, BIORETENTION_BLOCK_FIELDS, "civil.bioretentionBasinBlock");
  const { title, ...raw } = spec;

  if (raw.facility_mode !== undefined && !VALID_FACILITY_MODES.has(raw.facility_mode)) {
    throw new ScriptRunError(
      `civil.bioretentionBasinBlock: facility_mode must be bioretention_full_infiltration, bioretention_underdrain, or infiltration_basin.`,
    );
  }
  if (typeof raw.subsoil_infiltration_in_per_hr !== "number" || !Number.isFinite(raw.subsoil_infiltration_in_per_hr) || raw.subsoil_infiltration_in_per_hr < 0) {
    throw new ScriptRunError("civil.bioretentionBasinBlock: subsoil_infiltration_in_per_hr must be a finite number >= 0.");
  }
  if (raw.drainage_area_acres !== undefined && raw.drainage_area_sf !== undefined) {
    throw new ScriptRunError("civil.bioretentionBasinBlock: give either drainage_area_acres or drainage_area_sf, not both.");
  }
  if (raw.required_wqv_ft3 === undefined) {
    if (raw.drainage_area_acres === undefined && raw.drainage_area_sf === undefined) {
      throw new ScriptRunError("civil.bioretentionBasinBlock: give drainage_area_acres (or drainage_area_sf) unless required_wqv_ft3 is provided.");
    }
    if (raw.impervious_pct === undefined) {
      throw new ScriptRunError("civil.bioretentionBasinBlock: give impervious_pct (0 to 100) unless required_wqv_ft3 is provided.");
    }
  }
  if (raw.media_k_in_per_hr !== undefined && raw.media_k_ft_per_day !== undefined) {
    throw new ScriptRunError("civil.bioretentionBasinBlock: give either media_k_in_per_hr or media_k_ft_per_day, not both.");
  }
  if (raw.peak_inflow_cfs !== undefined && raw.overflow_weir_length_ft === undefined) {
    throw new ScriptRunError("civil.bioretentionBasinBlock: give overflow_weir_length_ft when checking peak_inflow_cfs.");
  }

  const options: Record<string, string | number | boolean> = {
    facility_mode: raw.facility_mode ?? "bioretention_full_infiltration",
  };
  for (const [field, value] of Object.entries(raw)) {
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
      options[field] = value;
    }
  }

  const cleanMark = typeof raw.mark === "string" && raw.mark.trim() ? raw.mark.trim() : undefined;
  const resolvedTitle =
    typeof title === "string" && title.trim()
      ? title.trim()
      : cleanMark
        ? `STORMWATER BIORETENTION BASIN - ${cleanMark.toUpperCase()}`
        : "STORMWATER BIORETENTION & INFILTRATION BASIN";

  return { template: CIVIL_BIORETENTION_BASIN_CALC_ID, title: resolvedTitle, options };
}
