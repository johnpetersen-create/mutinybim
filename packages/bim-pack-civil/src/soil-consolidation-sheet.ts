// SPDX-License-Identifier: Apache-2.0
import type { CalcSheetBuildRequest, CalcSheetInput, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import { SOIL_CONSOLIDATION_SHEET_ID } from "./soil-consolidation-id";
import {
  SOIL_CONSOLIDATION_INPUTS_NOTE,
  SOIL_CONSOLIDATION_SCOPE_NOTE,
  runSoilConsolidation,
  soilConsolidationInputSchema,
  type SoilConsolidationInput,
} from "./soil-consolidation";

/**
 * `civil.soil_consolidation` as a live calculation block on a sheet
 * (`CALC_SHEET_POINT`). Stores only flat scalar options so blocks stay
 * deterministic, pipe-free, and directly inspectable on printed sheets.
 */

export const SOIL_CONSOLIDATION_NUMBER_KEYS = [
  "layer_thickness_ft",
  "initial_void_ratio",
  "compression_index_cc",
  "recompression_index_cr",
  "initial_effective_stress_psf",
  "preconsolidation_pressure_psf",
  "delta_stress_psf",
  "footing_pressure_psf",
  "footing_width_ft",
  "footing_length_ft",
  "depth_below_footing_ft",
  "skempton_bjerrum_mu",
  "cv_ft2_per_day",
  "elapsed_time_years",
  "target_consolidation_pct",
  "secondary_compression_index_ca",
  "design_life_years",
  "end_of_primary_years",
  "allowable_total_settlement_in",
  "allowable_residual_settlement_in",
] as const;

export const SOIL_CONSOLIDATION_STRING_KEYS = [
  "mark",
  "stress_distribution_method",
  "drainage",
] as const;

const KNOWN_OPTIONS = new Set<string>([
  ...SOIL_CONSOLIDATION_NUMBER_KEYS,
  ...SOIL_CONSOLIDATION_STRING_KEYS,
]);

const fmt = (v: number, places = 2): string =>
  v.toLocaleString("en-US", { minimumFractionDigits: places, maximumFractionDigits: places });

/** Sanitize sheet text: strip control chars, replace pipe (`|`) with `/`, ASCII inequalities. */
const clean = (s: string): string =>
  s
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\|/g, "/")
    .replace(/≥/g, ">=")
    .replace(/≤/g, "<=")
    .replace(/§/g, "Sec. ")
    .replace(/\s{2,}/g, " ")
    .trim();

const REGIME_LABELS: Readonly<Record<string, string>> = {
  normally_consolidated: "Normally consolidated (NC)",
  overconsolidated_elastic: "Overconsolidated elastic (sigma'_vf <= sigma'_p)",
  overconsolidated_yielding: "Overconsolidated yielding (crosses sigma'_p)",
};

/** Convert typed `SoilConsolidationInput` into flat scalar block options for `documents.placeCalcBlock`. */
export function soilConsolidationSheetOptions(
  input: SoilConsolidationInput,
): { readonly options: Record<string, string | number | boolean> } | { readonly refused: string } {
  const parsed = soilConsolidationInputSchema.safeParse(input);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      refused: `Soil consolidation block inputs are not valid: ${first ? `${first.path.join(".") || "inputs"}: ${first.message}` : "check them"}`,
    };
  }
  const d = parsed.data;
  const options: Record<string, string | number | boolean> = {
    layer_thickness_ft: d.layer_thickness_ft,
    initial_void_ratio: d.initial_void_ratio,
    compression_index_cc: d.compression_index_cc,
    initial_effective_stress_psf: d.initial_effective_stress_psf,
    skempton_bjerrum_mu: d.skempton_bjerrum_mu,
    cv_ft2_per_day: d.cv_ft2_per_day,
    drainage: d.drainage,
    elapsed_time_years: d.elapsed_time_years,
    target_consolidation_pct: d.target_consolidation_pct,
    secondary_compression_index_ca: d.secondary_compression_index_ca,
    design_life_years: d.design_life_years,
    allowable_total_settlement_in: d.allowable_total_settlement_in,
  };
  if (d.mark !== undefined) options.mark = d.mark;
  if (d.recompression_index_cr !== undefined) options.recompression_index_cr = d.recompression_index_cr;
  if (d.preconsolidation_pressure_psf !== undefined) options.preconsolidation_pressure_psf = d.preconsolidation_pressure_psf;
  if (d.delta_stress_psf !== undefined) options.delta_stress_psf = d.delta_stress_psf;
  if (d.footing_pressure_psf !== undefined) options.footing_pressure_psf = d.footing_pressure_psf;
  if (d.footing_width_ft !== undefined) options.footing_width_ft = d.footing_width_ft;
  if (d.footing_length_ft !== undefined) options.footing_length_ft = d.footing_length_ft;
  if (d.depth_below_footing_ft !== undefined) options.depth_below_footing_ft = d.depth_below_footing_ft;
  if (d.stress_distribution_method !== undefined) options.stress_distribution_method = d.stress_distribution_method;
  if (d.end_of_primary_years !== undefined) options.end_of_primary_years = d.end_of_primary_years;
  if (d.allowable_residual_settlement_in !== undefined) options.allowable_residual_settlement_in = d.allowable_residual_settlement_in;
  return { options };
}

/** Rebuild `civil.soil_consolidation` inputs from flat sheet block options. */
export function soilConsolidationInputsFromOptions(
  options: Readonly<Record<string, unknown>> | undefined,
): { readonly inputs: Record<string, unknown> } | { readonly refused: string } {
  const opts = options ?? {};
  const unknown = Object.keys(opts)
    .filter((k) => !KNOWN_OPTIONS.has(k))
    .sort();
  if (unknown.length > 0) {
    return {
      refused: `The soil consolidation block does not take ${unknown.join(", ")}: give layer_thickness_ft, initial_void_ratio, compression_index_cc, initial_effective_stress_psf, cv_ft2_per_day, delta_stress_psf (or footing_pressure_psf, footing_width_ft, depth_below_footing_ft), and optional recompression_index_cr, preconsolidation_pressure_psf, drainage, skempton_bjerrum_mu, elapsed_time_years, target_consolidation_pct, secondary_compression_index_ca, design_life_years, end_of_primary_years, allowable_total_settlement_in, allowable_residual_settlement_in, mark`,
    };
  }
  const inputs: Record<string, unknown> = {};
  for (const k of [...SOIL_CONSOLIDATION_STRING_KEYS, ...SOIL_CONSOLIDATION_NUMBER_KEYS]) {
    if (opts[k] !== undefined) inputs[k] = opts[k];
  }
  return { inputs };
}

export function soilConsolidationSheetSpec(request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const read = soilConsolidationInputsFromOptions(request.options);
  if ("refused" in read) return read;
  const parsed = soilConsolidationInputSchema.safeParse(read.inputs);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      refused: `The soil consolidation block options are not complete: ${first ? `${first.path.join(".") || "options"}: ${first.message}` : "check them"}`,
    };
  }

  const r = runSoilConsolidation(parsed.data).detail;
  const mark = r.mark;

  const typed = (key: string, label: string, unit: string, value: number, basis: string, maximumFractionDigits = 3): CalcSheetInput => ({
    key,
    label: clean(label),
    unit,
    bind: { from: "typed", value },
    basis: clean(basis),
    maximumFractionDigits,
  });

  const stressBasis =
    r.stressDistributionMethod === "direct"
      ? "Direct mid-depth stress increase"
      : `${r.stressDistributionMethod === "boussinesq_center" ? "Boussinesq center" : "2:1 method"} (I = ${fmt(r.stressInfluenceFactor ?? 1, 4)})`;

  const inputs: CalcSheetInput[] = [
    typed("layer_thickness", "Clay stratum thickness H0", "ft", r.layerThicknessFt, `${r.drainage} drainage; H_dr = ${fmt(r.drainagePathFt, 2)} ft`, 2),
    typed("initial_void_ratio", "Initial void ratio e0", "1", r.initialVoidRatio, `Cc = ${fmt(r.compressionIndexCc, 3)}${r.recompressionIndexCr !== null ? `; Cr = ${fmt(r.recompressionIndexCr, 3)}` : ""}; e_p = ${fmt(r.endOfPrimaryVoidRatio, 3)}`, 3),
    typed("initial_stress", "Initial effective stress sigma'_v0", "psf", r.initialEffectiveStressPsf, `sigma'_p = ${fmt(r.preconsolidationPressurePsf, 0)} psf; OCR = ${fmt(r.ocr, 2)}`, 1),
    typed("delta_stress", "Applied vertical stress delta_sigma'_v", "psf", r.deltaStressPsf, stressBasis, 1),
    typed("primary_settlement", "1D primary consolidation Sc", "in", r.primarySettlementIn, REGIME_LABELS[r.consolidationRegime] ?? r.consolidationRegime, 3),
    typed("skempton_mu", "Skempton-Bjerrum factor mu", "1", r.skemptonBjerrumMu, `3D pore-pressure corrected Sc = ${fmt(r.skemptonCorrectedSettlementIn, 3)} in`, 2),
    typed("secondary_settlement", "Secondary creep settlement Ss", "in", r.secondarySettlementIn, r.secondaryCompressionIndexCa > 0 ? `C_alpha = ${fmt(r.secondaryCompressionIndexCa, 4)}; t_p = ${fmt(r.endOfPrimaryYears, 2)} yr to ${fmt(r.designLifeYears, 0)} yr` : "C_alpha = 0 (not evaluated)", 3),
    typed("allowable_total", "Allowable total settlement", "in", r.allowableTotalSettlementIn, r.allowableResidualSettlementIn !== null ? `Residual limit = ${fmt(r.allowableResidualSettlementIn, 2)} in` : "Total & residual limit", 2),
  ];

  const settlementRows: string[][] = [
    [
      "Stress regime & OCR",
      `sigma'_v0 = ${fmt(r.initialEffectiveStressPsf, 0)} psf, sigma'_vf = ${fmt(r.finalEffectiveStressPsf, 0)} psf`,
      `sigma'_p = ${fmt(r.preconsolidationPressurePsf, 0)} psf (OCR = ${fmt(r.ocr, 2)})`,
      REGIME_LABELS[r.consolidationRegime] ?? r.consolidationRegime,
      "INFO",
    ],
    [
      "Primary consolidation (Sc)",
      `Sc,1D = ${fmt(r.primarySettlementIn, 3)} in; mu = ${fmt(r.skemptonBjerrumMu, 2)}`,
      `Sc,corr = ${fmt(r.skemptonCorrectedSettlementIn, 3)} in`,
      `e_p = ${fmt(r.endOfPrimaryVoidRatio, 3)}`,
      "INFO",
    ],
    [
      "Secondary compression (Ss)",
      r.secondaryCompressionIndexCa > 0 ? `C_alpha = ${fmt(r.secondaryCompressionIndexCa, 4)}, t2 = ${fmt(r.designLifeYears, 0)} yr` : "C_alpha = 0",
      `Ss = ${fmt(r.secondarySettlementIn, 3)} in (from t_p = ${fmt(r.endOfPrimaryYears, 2)} yr)`,
      r.totalSettlementIn > 0 ? `${fmt((r.secondarySettlementIn / r.totalSettlementIn) * 100, 1)}% of total` : "0.0%",
      "INFO",
    ],
    [
      "Total long-term settlement",
      `${fmt(r.totalSettlementIn, 3)} in`,
      `<= ${fmt(r.allowableTotalSettlementIn, 2)} in`,
      fmt(r.totalSettlementUtilization, 3),
      r.totalSettlementOk ? "PASS" : "FAIL",
    ],
  ];

  const timeRateRows: string[][] = [
    [
      "Drainage & cv",
      `${r.drainage} drainage, H_dr = ${fmt(r.drainagePathFt, 2)} ft`,
      `cv = ${fmt(r.cvFt2PerDay, 3)} ft2/day`,
      `t50 = ${fmt(r.timeTo50PctYears, 2)} yr; t90 = ${fmt(r.timeTo90PctYears, 2)} yr`,
      "INFO",
    ],
    [
      `Target U = ${fmt(r.targetConsolidationPct, 1)}%`,
      `Time to ${fmt(r.targetConsolidationPct, 1)}% consolidation`,
      `${fmt(r.timeToTargetYears, 2)} yr`,
      `${fmt(r.timeToTargetYears * 12, 1)} months`,
      "INFO",
    ],
    [
      `Elapsed t = ${fmt(r.elapsedTimeYears, 2)} yr`,
      `Tv = ${fmt(r.timeFactorAtElapsed, 4)}, U = ${fmt(r.degreeAtElapsedPct, 1)}%`,
      `S(t) = ${fmt(r.settlementAtElapsedIn, 3)} in`,
      `Residual primary = ${fmt(r.residualPrimarySettlementIn, 3)} in`,
      "INFO",
    ],
    [
      "Post-construction residual",
      `${fmt(r.residualTotalSettlementIn, 3)} in (primary rem. + creep)`,
      `<= ${fmt(r.effectiveResidualLimitIn, 2)} in`,
      fmt(r.residualSettlementUtilization, 3),
      r.residualSettlementOk ? "PASS" : "SURCHARGE REC.",
    ],
  ];

  const governingRows: string[][] = [
    [
      clean(mark ?? "Clay Stratum"),
      clean(`H0 = ${fmt(r.layerThicknessFt, 1)} ft, ${r.drainage} drainage, OCR = ${fmt(r.ocr, 2)}`),
      `Total ${fmt(r.totalSettlementIn, 2)} in; t90 = ${fmt(r.timeTo90PctYears, 2)} yr`,
      r.surchargeRecommended ? "Preload / surcharge or wick drains recommended" : "Within allowable total and residual limits",
      r.status,
    ],
  ];

  return {
    template: SOIL_CONSOLIDATION_SHEET_ID,
    title: clean(`Terzaghi 1D soil consolidation${mark ? ` - ${mark}` : ""}`),
    inputs,
    lookups: [],
    steps: [
      { key: "final_stress", label: "Final effective vertical stress sigma'_vf = sigma'_v0 + delta_sigma'_v", formula: "{initial_stress} + {delta_stress}", unit: "psf" },
      { key: "corrected_primary", label: "Skempton-Bjerrum corrected primary settlement Sc,corr = Sc * mu", formula: "{primary_settlement} * {skempton_mu}", unit: "in" },
      { key: "total_settlement", label: "Total long-term settlement S_total = Sc,corr + Ss", formula: "{corrected_primary} + {secondary_settlement}", unit: "in" },
      { key: "total_utilization", label: "Total settlement utilization S_total / S_allow", formula: "{total_settlement} / {allowable_total}", unit: "1" },
    ],
    checks: [],
    citations: [
      { section: "USACE EM 1110-1-1904 Ch. 3", edition: "1990", note: clean("3-case 1D primary consolidation settlement, Skempton-Bjerrum mu, Terzaghi U(Tv), and secondary creep Ss") },
      { section: "FHWA-NHI-06-088 / GEC-5", edition: "2006", note: clean("Stress distribution (2:1 / Boussinesq), OCR regimes, and preload/surcharge settlement criteria") },
      { section: "Basis", note: clean(SOIL_CONSOLIDATION_INPUTS_NOTE) },
      { section: "Not checked here", note: clean(SOIL_CONSOLIDATION_SCOPE_NOTE) },
    ],
    sections: [
      {
        title: "Consolidation settlement summary (EM 1110-1-1904)",
        headers: ["Item", "Computed", "Limit / Result", "Notes / D/C", "Status"],
        rows: settlementRows.map((row) => row.map(clean)),
      },
      {
        title: "Terzaghi time-rate & residual settlement check",
        headers: ["Stage", "Parameters / Demand", "Value / Limit", "Time / Ratio", "Status"],
        rows: timeRateRows.map((row) => row.map(clean)),
      },
      {
        title: "Governing soil consolidation status",
        headers: ["Mark", "Clay Layer", "Key Results", "Recommendation", "Status"],
        rows: governingRows.map((row) => row.map(clean)),
      },
    ],
    result: {
      key: "total_settlement",
      label: clean(`Total settlement (${r.status}; t90 = ${fmt(r.timeTo90PctYears, 2)} yr${r.surchargeRecommended ? "; surcharge rec." : ""})`),
    },
  };
}

export const SOIL_CONSOLIDATION_SHEET: CalcSheetTemplateRow = {
  id: SOIL_CONSOLIDATION_SHEET_ID,
  label: "Terzaghi 1D soil consolidation settlement",
  discipline: "civil",
  build: (_model, request) => soilConsolidationSheetSpec(request),
  additionalReads: () => () => false,
};
