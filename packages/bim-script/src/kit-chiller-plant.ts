// SPDX-License-Identifier: Apache-2.0
import type { RunResult } from "@permitzip/bim-calc";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

export type ChillerType =
  | "air_cooled_with_condenser"
  | "water_cooled_positive_displacement"
  | "water_cooled_centrifugal";

export type ChillerRedundancy = "N" | "N+1" | "2x67%" | "3x50%";
export type ChillerCompliancePath = "path_a" | "path_b";
export type ChillerRatingBasis = "IPLV" | "NPLV";
export type ChillerEfficiencyInputMode =
  | "direct_kw_per_ton"
  | "direct_eer"
  | "four_point_kw_per_ton"
  | "four_point_eer";

/** Inputs for `mechanical.chillerPlantSizing` (`mech.chiller_plant`). */
export interface ChillerPlantSizingSpec {
  readonly design_cooling_tons?: number;
  readonly design_cooling_mbh?: number;
  readonly diversity_factor?: number;
  readonly redundancy?: ChillerRedundancy;
  readonly chiller_count?: number;
  readonly per_chiller_tons?: number;
  readonly chiller_type: ChillerType;
  readonly compliance_path?: ChillerCompliancePath;
  readonly full_load_kw_per_ton?: number;
  readonly iplv_kw_per_ton?: number;
  readonly full_load_eer?: number;
  readonly iplv_eer?: number;
  readonly kw_per_ton_100?: number;
  readonly kw_per_ton_75?: number;
  readonly kw_per_ton_50?: number;
  readonly kw_per_ton_25?: number;
  readonly eer_100?: number;
  readonly eer_75?: number;
  readonly eer_50?: number;
  readonly eer_25?: number;
  readonly chw_supply_f?: number;
  readonly chw_return_f?: number;
  readonly glycol_pct?: number;
  readonly cw_entering_f?: number;
  readonly cw_leaving_f?: number;
  readonly ambient_db_f?: number;
  readonly power_factor?: number;
  readonly voltage_v?: number;
}

export interface ChillerPlantAshrae901Limit {
  readonly chillerType: ChillerType;
  readonly capacityBracket: string;
  readonly compliancePath: ChillerCompliancePath;
  readonly metric: "eer" | "kw_per_ton";
  readonly flLimit: number;
  readonly iplvLimit: number;
}

export interface ChillerPlantGlycolProperties {
  readonly glycolPct: number;
  readonly specificGravity: number;
  readonly specificHeatBtuLbF: number;
  readonly fluidFactor: number;
}

export interface ChillerPlantDetail {
  readonly grossDesignTons: number;
  readonly grossDesignMbh: number;
  readonly diversityFactor: number;
  readonly netDesignTons: number;
  readonly netDesignMbh: number;
  readonly redundancy: ChillerRedundancy;
  readonly activeChillers: number;
  readonly standbyChillers: number;
  readonly totalChillers: number;
  readonly perChillerTons: number;
  readonly installedCapacityTons: number;
  readonly firmCapacityTons: number;
  readonly firmCapacityRatio: number;
  readonly installedCapacityRatio: number;
  readonly capacityAdequate: boolean;
  readonly chillerType: ChillerType;
  readonly compliancePath: ChillerCompliancePath;
  readonly efficiencyInputMode: ChillerEfficiencyInputMode;
  readonly ratingBasis: ChillerRatingBasis;
  readonly fullLoadKwPerTon: number;
  readonly iplvKwPerTon: number;
  readonly fullLoadEer: number;
  readonly iplvEer: number;
  readonly fullLoadCop: number;
  readonly iplvCop: number;
  readonly partLoadPointsKwPerTon: { readonly load100: number; readonly load75: number; readonly load50: number; readonly load25: number } | null;
  readonly limit: ChillerPlantAshrae901Limit;
  readonly flPasses: boolean;
  readonly iplvPasses: boolean;
  readonly passes: boolean;
  readonly perChillerKw: number;
  readonly peakKw: number;
  readonly installedKw: number;
  readonly powerFactor: number | null;
  readonly voltageV: number | null;
  readonly perChillerKva: number | null;
  readonly peakKva: number | null;
  readonly perChillerAmps3Ph: number | null;
  readonly peakAmps3Ph: number | null;
  readonly chwSupplyF: number;
  readonly chwReturnF: number;
  readonly chwDeltaTF: number;
  readonly glycol: ChillerPlantGlycolProperties;
  readonly chwGpmPerTon: number;
  readonly perChillerChwGpm: number;
  readonly plantChwGpm: number;
  readonly heatRejBtuhPerTon: number;
  readonly perChillerHeatRejMbh: number;
  readonly plantHeatRejMbh: number;
  readonly cwEnteringF: number | null;
  readonly cwLeavingF: number | null;
  readonly cwDeltaTF: number | null;
  readonly cwGpmPerTon: number | null;
  readonly perChillerCwGpm: number | null;
  readonly plantCwGpm: number | null;
  readonly ambientDbF: number | null;
  readonly highAmbientDerateApplies: boolean;
}

export interface ChillerPlantSizingResult {
  readonly calc: "mech.chiller_plant";
  readonly passes: boolean;
  readonly flPasses: boolean;
  readonly iplvPasses: boolean;
  readonly ratingBasis: ChillerRatingBasis;
  readonly detail: ChillerPlantDetail;
  readonly calculation: RunResult;
}

export interface ChillerPlantBlockSpec extends ChillerPlantSizingSpec {
  /** Optional mark appended to the sheet block heading (e.g. "Central CHW Plant"). */
  readonly mark?: string;
  /** Optional explicit sheet block title. */
  readonly title?: string;
}

export interface ChillerPlantBlockOptions {
  readonly template: "mech.chiller_plant";
  readonly title: string;
  readonly options: Readonly<Record<string, string | number>>;
}

const CHILLER_CALC_ID = "mech.chiller_plant" as const;

const ALLOWED_OPTIONS = knownOptionKeys<ChillerPlantSizingSpec>({
  design_cooling_tons: true,
  design_cooling_mbh: true,
  diversity_factor: true,
  redundancy: true,
  chiller_count: true,
  per_chiller_tons: true,
  chiller_type: true,
  compliance_path: true,
  full_load_kw_per_ton: true,
  iplv_kw_per_ton: true,
  full_load_eer: true,
  iplv_eer: true,
  kw_per_ton_100: true,
  kw_per_ton_75: true,
  kw_per_ton_50: true,
  kw_per_ton_25: true,
  eer_100: true,
  eer_75: true,
  eer_50: true,
  eer_25: true,
  chw_supply_f: true,
  chw_return_f: true,
  glycol_pct: true,
  cw_entering_f: true,
  cw_leaving_f: true,
  ambient_db_f: true,
  power_factor: true,
  voltage_v: true,
});

const BLOCK_OPTIONS = knownOptionKeys<ChillerPlantBlockSpec>({
  design_cooling_tons: true,
  design_cooling_mbh: true,
  diversity_factor: true,
  redundancy: true,
  chiller_count: true,
  per_chiller_tons: true,
  chiller_type: true,
  compliance_path: true,
  full_load_kw_per_ton: true,
  iplv_kw_per_ton: true,
  full_load_eer: true,
  iplv_eer: true,
  kw_per_ton_100: true,
  kw_per_ton_75: true,
  kw_per_ton_50: true,
  kw_per_ton_25: true,
  eer_100: true,
  eer_75: true,
  eer_50: true,
  eer_25: true,
  chw_supply_f: true,
  chw_return_f: true,
  glycol_pct: true,
  cw_entering_f: true,
  cw_leaving_f: true,
  ambient_db_f: true,
  power_factor: true,
  voltage_v: true,
  mark: true,
  title: true,
});

const sanitizeLabel = (s: string): string => s.replace(/\|/g, "/").trim();

/**
 * Sizes a commercial chiller plant per ASHRAE Handbook Ch. 43, calculates
 * AHRI 550/590 IPLV/NPLV, checks ASHRAE 90.1-2022 Table 6.8.1-3 Path A/B
 * efficiency compliance, and computes CHW/CW hydronics (with propylene glycol
 * cp/sg correction) and electrical demand via `mech.chiller_plant`. Read only.
 */
export function chillerPlantSizing(ctx: ScriptContext, spec: ChillerPlantSizingSpec): ChillerPlantSizingResult {
  assertKnownOptions(spec, ALLOWED_OPTIONS, "mechanical.chillerPlantSizing");
  const calculation = ctx.calc({ calc: CHILLER_CALC_ID, inputs: spec });
  if (!calculation.ok) throw new ScriptRunError(`${CHILLER_CALC_ID} did not run: ${calculation.reason}`);
  const detail = calculation.run.detail as ChillerPlantDetail;
  return {
    calc: CHILLER_CALC_ID,
    passes: detail.passes,
    flPasses: detail.flPasses,
    iplvPasses: detail.iplvPasses,
    ratingBasis: detail.ratingBasis,
    detail,
    calculation,
  };
}

/**
 * Builds flat live calculation sheet block options (`template`, `title`,
 * `options`) for `mech.chiller_plant`. Pass directly to `documents.placeCalcBlock`.
 */
export function chillerPlantBlock(spec: ChillerPlantBlockSpec): ChillerPlantBlockOptions {
  assertKnownOptions(spec, BLOCK_OPTIONS, "mechanical.chillerPlantBlock");
  const { mark, title, ...rawInputs } = spec;
  if (rawInputs.design_cooling_tons === undefined && rawInputs.design_cooling_mbh === undefined) {
    throw new ScriptRunError("mechanical.chillerPlantBlock: provide either design_cooling_tons or design_cooling_mbh.");
  }
  const options: Record<string, string | number> = {};
  for (const [k, v] of Object.entries(rawInputs)) {
    if (typeof v === "number" && Number.isFinite(v)) options[k] = v;
    else if (typeof v === "string" && v.trim().length > 0) options[k] = v.trim();
  }
  const cleanMark = typeof mark === "string" && mark.trim().length > 0 ? sanitizeLabel(mark) : undefined;
  if (cleanMark !== undefined) options.mark = cleanMark;
  const resolvedTitle =
    typeof title === "string" && title.trim().length > 0
      ? sanitizeLabel(title)
      : cleanMark
        ? `CHILLER PLANT SIZING & 90.1-2022 COMPLIANCE - ${cleanMark.toUpperCase()}`
        : "CHILLER PLANT SIZING & 90.1-2022 COMPLIANCE";
  return {
    template: CHILLER_CALC_ID,
    title: resolvedTitle,
    options,
  };
}

export const chillerPlantKit = {
  chillerPlantSizing,
  chillerPlantBlock,
} as const;
