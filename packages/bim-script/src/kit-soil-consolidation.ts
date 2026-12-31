// SPDX-License-Identifier: Apache-2.0
import { round } from "@permitzip/bim-calc";
import type { Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { documents } from "./kit-documents";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

/**
 * `civil.soilConsolidation` and `civil.soilConsolidationBlock`:
 * Terzaghi 1D primary consolidation settlement (3-case NC / OC elastic / OC yielding),
 * optional Boussinesq or 2:1 footing stress distribution, Skempton-Bjerrum mu correction,
 * exact Terzaghi time-rate (Tv, U, t50, t90), secondary compression creep (C_alpha),
 * and residual preload/surcharge evaluation per USACE EM 1110-1-1904 & FHWA GEC-5.
 *
 * Strictly pack-decoupled: imports nothing from `@permitzip/bim-pack-civil`.
 */

export type CivilConsolidationRegime =
  | "normally_consolidated"
  | "overconsolidated_elastic"
  | "overconsolidated_yielding";

export type CivilDrainageBoundary = "double" | "single";

export type CivilStressDistributionMethod = "two_to_one" | "boussinesq_center";

export type CivilSoilConsolidationStatus = "PASS" | "FAIL";

export interface CivilSoilConsolidationSpec {
  readonly mark?: string;
  readonly layer_thickness_ft: number;
  readonly initial_void_ratio: number;
  readonly compression_index_cc: number;
  readonly recompression_index_cr?: number;
  readonly initial_effective_stress_psf: number;
  readonly preconsolidation_pressure_psf?: number;
  readonly delta_stress_psf?: number;
  readonly footing_pressure_psf?: number;
  readonly footing_width_ft?: number;
  readonly footing_length_ft?: number;
  readonly depth_below_footing_ft?: number;
  readonly stress_distribution_method?: CivilStressDistributionMethod;
  readonly skempton_bjerrum_mu?: number;
  readonly cv_ft2_per_day: number;
  readonly drainage?: CivilDrainageBoundary;
  readonly elapsed_time_years?: number;
  readonly target_consolidation_pct?: number;
  readonly secondary_compression_index_ca?: number;
  readonly design_life_years?: number;
  readonly end_of_primary_years?: number;
  readonly allowable_total_settlement_in?: number;
  readonly allowable_residual_settlement_in?: number;
}

export interface CivilSoilConsolidationResult {
  readonly runKey: string;
  readonly mark: string | null;
  readonly status: CivilSoilConsolidationStatus;
  readonly consolidationRegime: CivilConsolidationRegime;
  readonly layerThicknessFt: number;
  readonly initialVoidRatio: number;
  readonly endOfPrimaryVoidRatio: number;
  readonly compressionIndexCc: number;
  readonly recompressionIndexCr: number | null;
  readonly initialEffectiveStressPsf: number;
  readonly preconsolidationPressurePsf: number;
  readonly ocr: number;
  readonly stressDistributionMethod: "direct" | CivilStressDistributionMethod;
  readonly stressInfluenceFactor: number | null;
  readonly deltaStressPsf: number;
  readonly finalEffectiveStressPsf: number;
  readonly skemptonBjerrumMu: number;
  readonly primarySettlementIn: number;
  readonly skemptonCorrectedSettlementIn: number;
  readonly drainage: CivilDrainageBoundary;
  readonly drainagePathFt: number;
  readonly cvFt2PerDay: number;
  readonly elapsedTimeYears: number;
  readonly targetConsolidationPct: number;
  readonly timeFactorAtElapsed: number;
  readonly degreeAtElapsedPct: number;
  readonly settlementAtElapsedIn: number;
  readonly residualPrimarySettlementIn: number;
  readonly timeTo50PctYears: number;
  readonly timeTo90PctYears: number;
  readonly timeToTargetYears: number;
  readonly secondaryCompressionIndexCa: number;
  readonly designLifeYears: number;
  readonly endOfPrimaryYears: number;
  readonly secondarySettlementIn: number;
  readonly totalSettlementIn: number;
  readonly residualTotalSettlementIn: number;
  readonly allowableTotalSettlementIn: number;
  readonly allowableResidualSettlementIn: number | null;
  readonly effectiveResidualLimitIn: number;
  readonly totalSettlementUtilization: number;
  readonly residualSettlementUtilization: number;
  readonly totalSettlementOk: boolean;
  readonly residualSettlementOk: boolean;
  readonly surchargeRecommended: boolean;
  readonly failedChecks: readonly string[];
  readonly warnings: readonly string[];
}

export interface CivilSoilConsolidationBlockSpec {
  readonly sheet: string;
  readonly at: { readonly x: Measure; readonly y: Measure };
  readonly inputs: CivilSoilConsolidationSpec;
  readonly title?: string;
  readonly mark?: string;
  readonly id?: string;
  readonly textSize?: Measure;
}

export interface CivilSoilConsolidationBlockResult {
  readonly itemId: string;
  readonly template: "civil.soil_consolidation";
  readonly title: string;
  readonly options: Readonly<Record<string, string | number | boolean>>;
  readonly result: CivilSoilConsolidationResult;
}

const SOIL_CONSOLIDATION_OPTIONS = knownOptionKeys<CivilSoilConsolidationSpec>({
  mark: true,
  layer_thickness_ft: true,
  initial_void_ratio: true,
  compression_index_cc: true,
  recompression_index_cr: true,
  initial_effective_stress_psf: true,
  preconsolidation_pressure_psf: true,
  delta_stress_psf: true,
  footing_pressure_psf: true,
  footing_width_ft: true,
  footing_length_ft: true,
  depth_below_footing_ft: true,
  stress_distribution_method: true,
  skempton_bjerrum_mu: true,
  cv_ft2_per_day: true,
  drainage: true,
  elapsed_time_years: true,
  target_consolidation_pct: true,
  secondary_compression_index_ca: true,
  design_life_years: true,
  end_of_primary_years: true,
  allowable_total_settlement_in: true,
  allowable_residual_settlement_in: true,
});

const SOIL_CONSOLIDATION_BLOCK_OPTIONS = knownOptionKeys<CivilSoilConsolidationBlockSpec>({
  sheet: true,
  at: true,
  inputs: true,
  title: true,
  mark: true,
  id: true,
  textSize: true,
});

type RawSoilConsolidationDetail = Omit<CivilSoilConsolidationResult, "runKey" | "warnings">;

function flatScalarOptions(
  inputs: CivilSoilConsolidationSpec,
  overrideMark?: string,
): Record<string, string | number | boolean> {
  const options: Record<string, string | number | boolean> = {};
  for (const [k, v] of Object.entries(inputs)) {
    if (v !== undefined && (typeof v === "string" || typeof v === "number" || typeof v === "boolean")) {
      options[k] = v;
    }
  }
  if (overrideMark !== undefined && overrideMark.trim().length > 0) {
    options.mark = overrideMark.trim();
  }
  return options;
}

/**
 * Runs the registered Terzaghi 1D soil consolidation settlement & time-rate calculation
 * (`civil.soil_consolidation`) via `ctx.calc`. Read-only.
 */
export function soilConsolidation(
  ctx: ScriptContext,
  spec: CivilSoilConsolidationSpec,
): CivilSoilConsolidationResult {
  assertKnownOptions(spec, SOIL_CONSOLIDATION_OPTIONS, "civil.soilConsolidation");
  const outcome = ctx.calc({ calc: "civil.soil_consolidation", inputs: spec });
  if (!outcome.ok) throw new ScriptRunError(`civil.soilConsolidation: ${outcome.reason}`);
  const errIssue = outcome.run.issues.find((i) => i.severity === "error");
  if (errIssue) throw new ScriptRunError(`civil.soilConsolidation: ${errIssue.message}`);
  const detail = outcome.run.detail as RawSoilConsolidationDetail | null;
  if (!detail || typeof detail !== "object") {
    throw new ScriptRunError("civil.soilConsolidation: calculation returned no structured detail.");
  }
  return {
    runKey: outcome.run.runKey,
    mark: detail.mark,
    status: detail.status,
    consolidationRegime: detail.consolidationRegime,
    layerThicknessFt: detail.layerThicknessFt,
    initialVoidRatio: detail.initialVoidRatio,
    endOfPrimaryVoidRatio: round(detail.endOfPrimaryVoidRatio, 4),
    compressionIndexCc: detail.compressionIndexCc,
    recompressionIndexCr: detail.recompressionIndexCr,
    initialEffectiveStressPsf: detail.initialEffectiveStressPsf,
    preconsolidationPressurePsf: detail.preconsolidationPressurePsf,
    ocr: round(detail.ocr, 4),
    stressDistributionMethod: detail.stressDistributionMethod,
    stressInfluenceFactor: detail.stressInfluenceFactor === null ? null : round(detail.stressInfluenceFactor, 5),
    deltaStressPsf: round(detail.deltaStressPsf, 2),
    finalEffectiveStressPsf: round(detail.finalEffectiveStressPsf, 2),
    skemptonBjerrumMu: detail.skemptonBjerrumMu,
    primarySettlementIn: round(detail.primarySettlementIn, 4),
    skemptonCorrectedSettlementIn: round(detail.skemptonCorrectedSettlementIn, 4),
    drainage: detail.drainage,
    drainagePathFt: round(detail.drainagePathFt, 4),
    cvFt2PerDay: detail.cvFt2PerDay,
    elapsedTimeYears: detail.elapsedTimeYears,
    targetConsolidationPct: detail.targetConsolidationPct,
    timeFactorAtElapsed: round(detail.timeFactorAtElapsed, 4),
    degreeAtElapsedPct: round(detail.degreeAtElapsedPct, 2),
    settlementAtElapsedIn: round(detail.settlementAtElapsedIn, 4),
    residualPrimarySettlementIn: round(detail.residualPrimarySettlementIn, 4),
    timeTo50PctYears: round(detail.timeTo50PctYears, 4),
    timeTo90PctYears: round(detail.timeTo90PctYears, 4),
    timeToTargetYears: round(detail.timeToTargetYears, 4),
    secondaryCompressionIndexCa: detail.secondaryCompressionIndexCa,
    designLifeYears: detail.designLifeYears,
    endOfPrimaryYears: round(detail.endOfPrimaryYears, 4),
    secondarySettlementIn: round(detail.secondarySettlementIn, 4),
    totalSettlementIn: round(detail.totalSettlementIn, 4),
    residualTotalSettlementIn: round(detail.residualTotalSettlementIn, 4),
    allowableTotalSettlementIn: detail.allowableTotalSettlementIn,
    allowableResidualSettlementIn: detail.allowableResidualSettlementIn,
    effectiveResidualLimitIn: detail.effectiveResidualLimitIn,
    totalSettlementUtilization: round(detail.totalSettlementUtilization, 4),
    residualSettlementUtilization: round(detail.residualSettlementUtilization, 4),
    totalSettlementOk: detail.totalSettlementOk,
    residualSettlementOk: detail.residualSettlementOk,
    surchargeRecommended: detail.surchargeRecommended,
    failedChecks: detail.failedChecks,
    warnings: outcome.run.issues.filter((i) => i.severity === "warning").map((i) => i.message),
  };
}

/**
 * Validates and runs `civil.soil_consolidation`, encodes flat scalar options,
 * and places the live `civil.soil_consolidation` calculation block on `spec.sheet` at `spec.at`.
 */
export function soilConsolidationBlock(
  ctx: ScriptContext,
  spec: CivilSoilConsolidationBlockSpec,
): CivilSoilConsolidationBlockResult {
  assertKnownOptions(spec, SOIL_CONSOLIDATION_BLOCK_OPTIONS, "civil.soilConsolidationBlock");
  if (typeof spec.sheet !== "string" || spec.sheet.trim().length === 0) {
    throw new ScriptRunError("civil.soilConsolidationBlock: sheet must be a non-empty sheet id or sheet number.");
  }
  if (!spec.at || typeof spec.at !== "object") {
    throw new ScriptRunError("civil.soilConsolidationBlock: at must be a sheet coordinate { x, y }.");
  }
  assertKnownOptions(spec.inputs, SOIL_CONSOLIDATION_OPTIONS, "civil.soilConsolidationBlock inputs");

  const resolvedInputs: CivilSoilConsolidationSpec =
    spec.mark !== undefined && spec.mark.trim().length > 0
      ? { ...spec.inputs, mark: spec.mark.trim() }
      : spec.inputs;
  const result = soilConsolidation(ctx, resolvedInputs);
  const options = flatScalarOptions(resolvedInputs);
  const markLabel = result.mark ? ` - ${result.mark}` : "";
  const title = spec.title ?? `TERZAGHI 1D SOIL CONSOLIDATION${markLabel} (${result.status})`;
  const itemId = documents.placeCalcBlock(ctx, spec.sheet, "civil.soil_consolidation", spec.at, {
    title,
    caption: `Terzaghi 1D soil consolidation${markLabel}`,
    options,
    ...(spec.id !== undefined ? { id: spec.id } : {}),
    ...(spec.textSize !== undefined ? { textSize: spec.textSize } : {}),
  });
  return {
    itemId,
    template: "civil.soil_consolidation",
    title,
    options,
    result,
  };
}
