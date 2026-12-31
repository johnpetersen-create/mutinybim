// SPDX-License-Identifier: Apache-2.0
import { defineCalc, type CalcOutput, type CalcValue } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import type { CivilCitation } from "./citations";
import { SOIL_CONSOLIDATION_CALC_ID } from "./soil-consolidation-id";
import { SOIL_CONSOLIDATION_REFERENCES } from "./soil-consolidation-references";

/**
 * `civil.soil_consolidation` (v1.0.0):
 * Terzaghi 1D primary consolidation settlement (3-case NC / OC elastic / OC yielding),
 * optional Boussinesq or 2:1 footing stress distribution, Skempton-Bjerrum 3D
 * pore-pressure correction, exact Terzaghi Fourier series time-rate (Tv, U, t50, t90),
 * secondary compression creep (C_alpha), and post-construction residual / surcharge check
 * per USACE EM 1110-1-1904 (Settlement Analysis) and FHWA-NHI-06-088 (GEC-5).
 */

export const DAYS_PER_YEAR = 365.25;

export const EM_1110_CONSOLIDATION_CITATION: CivilCitation = {
  source: "method",
  code: "USACE EM 1110-1-1904, Settlement Analysis",
  edition: "1990",
  clause: "Chapter 3, §3-4 to §3-8 (1D Primary, Time-Rate, Skempton-Bjerrum & Secondary Compression)",
  detail: "3-case 1D e-log(sigma') primary consolidation settlement, Skempton-Bjerrum 3D pore-pressure factor mu, Terzaghi 1D time-rate U(Tv), and secondary compression creep Ss",
  text: "USACE EM 1110-1-1904 (1990), Settlement Analysis, Ch. 3 (§3-4 to §3-8)",
};

export const FHWA_GEC5_CONSOLIDATION_CITATION: CivilCitation = {
  source: "method",
  code: "FHWA-NHI-06-088 / GEC-5, Soils and Foundations",
  edition: "2006 / 2017",
  clause: "Chapter 7 & Chapter 8 (Consolidation Settlement, Stress Distribution & Preload)",
  detail: "Vertical stress distribution (2:1 approximate and Boussinesq/Newmark rectangular footing center), OCR regimes, Terzaghi consolidation rate, and surcharge/preload criteria",
  text: "FHWA-NHI-06-088 / GEC-5, Soils and Foundations (Consolidation, Stress Distribution & Preload)",
};

export const SETTLEMENT_ALLOWABLE_CRITERION: CivilCitation = {
  source: "design_criteria",
  code: "Civil geotechnical settlement criteria",
  edition: null,
  clause: "Allowable total and post-construction residual settlement",
  detail: "Default 1.0 in for building shallow foundations (2.0 in typical for embankments) unless a project-specific limit is entered",
  text: "Allowable total / residual settlement criteria (default 1.0 in buildings; override per project geotech report)",
};

export const SOIL_CONSOLIDATION_SCOPE_NOTE =
  "Evaluates one homogeneous compressible clay stratum using 1D Terzaghi consolidation, optional Boussinesq or 2:1 mid-depth stress increase, Skempton-Bjerrum mu, and log-time secondary creep. Does not include immediate elastic settlement, radial prefabricated vertical drain (PVD) consolidation, or differential settlement across multiple footings.";

export const SOIL_CONSOLIDATION_INPUTS_NOTE =
  "Compressibility indices (e0, Cc, Cr, cv, C_alpha) and effective stresses (sigma'_v0, sigma'_p) are project-specific laboratory oedometer and site investigation inputs.";

export type ConsolidationRegime =
  | "normally_consolidated"
  | "overconsolidated_elastic"
  | "overconsolidated_yielding";

export type DrainageBoundary = "double" | "single";

export type StressDistributionMethod = "direct" | "two_to_one" | "boussinesq_center";

export type SoilConsolidationStatus = "PASS" | "FAIL";

export const soilConsolidationInputSchema = z
  .object({
    mark: z.string().trim().min(1).max(60).optional(),
    layer_thickness_ft: z.number().finite().positive().max(500),
    initial_void_ratio: z.number().finite().positive().max(10),
    compression_index_cc: z.number().finite().positive().max(5),
    recompression_index_cr: z.number().finite().nonnegative().max(2).optional(),
    initial_effective_stress_psf: z.number().finite().positive(),
    preconsolidation_pressure_psf: z.number().finite().positive().optional(),
    /** Direct applied vertical stress increase at clay mid-depth (psf). Mutually exclusive with footing_* inputs. */
    delta_stress_psf: z.number().finite().positive().optional(),
    /** Optional footing stress distribution parameters (psf, ft). */
    footing_pressure_psf: z.number().finite().positive().optional(),
    footing_width_ft: z.number().finite().positive().optional(),
    footing_length_ft: z.number().finite().positive().optional(),
    depth_below_footing_ft: z.number().finite().nonnegative().optional(),
    stress_distribution_method: z.enum(["two_to_one", "boussinesq_center"]).optional(),
    /** Skempton-Bjerrum 3D pore-pressure correction factor mu (default 1.0). */
    skempton_bjerrum_mu: z.number().finite().positive().max(1.2).default(1.0),
    /** Coefficient of consolidation cv (ft2/day). */
    cv_ft2_per_day: z.number().finite().positive(),
    /** Drainage boundary condition: "double" (H_dr = H0/2) or "single" (H_dr = H0). */
    drainage: z.enum(["double", "single"]).default("double"),
    /** Target evaluation time (years) for degree of consolidation and residual check (default 1.0 yr). */
    elapsed_time_years: z.number().finite().nonnegative().default(1.0),
    /** Target degree of consolidation U (%) for time_to_target_years (default 90%). */
    target_consolidation_pct: z.number().finite().gt(0).lte(99.5).default(90),
    /** Optional secondary compression index C_alpha (void-ratio change per log10 time cycle). */
    secondary_compression_index_ca: z.number().finite().nonnegative().max(1).default(0),
    /** Design life t2 (years) for secondary compression creep (default 50 yr). */
    design_life_years: z.number().finite().positive().max(500).default(50),
    /** Optional end-of-primary time t_p (years) override for secondary creep; defaults to t90. */
    end_of_primary_years: z.number().finite().positive().optional(),
    /** Allowable total long-term settlement (in); default 1.0 in (building footing). */
    allowable_total_settlement_in: z.number().finite().positive().default(1.0),
    /** Optional allowable post-construction residual settlement (in) after elapsed_time_years. */
    allowable_residual_settlement_in: z.number().finite().positive().optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    const hasDirect = v.delta_stress_psf !== undefined;
    const hasAnyFooting =
      v.footing_pressure_psf !== undefined ||
      v.footing_width_ft !== undefined ||
      v.footing_length_ft !== undefined ||
      v.depth_below_footing_ft !== undefined ||
      v.stress_distribution_method !== undefined;
    if (hasDirect && hasAnyFooting) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["delta_stress_psf"],
        message: "give either delta_stress_psf or footing stress inputs (footing_pressure_psf, footing_width_ft, depth_below_footing_ft), not both",
      });
    }
    if (!hasDirect) {
      if (v.footing_pressure_psf === undefined || v.footing_width_ft === undefined || v.depth_below_footing_ft === undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["delta_stress_psf"],
          message: "give delta_stress_psf, or give footing_pressure_psf, footing_width_ft, and depth_below_footing_ft for stress distribution",
        });
      }
    }
    const sigmaP = v.preconsolidation_pressure_psf ?? v.initial_effective_stress_psf;
    if (sigmaP > v.initial_effective_stress_psf) {
      if (v.recompression_index_cr === undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["recompression_index_cr"],
          message: "recompression_index_cr is required when preconsolidation_pressure_psf exceeds initial_effective_stress_psf (overconsolidated clay)",
        });
      } else if (v.recompression_index_cr <= 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["recompression_index_cr"],
          message: "recompression_index_cr must be greater than 0 for an overconsolidated clay layer",
        });
      }
    }
    if (v.recompression_index_cr !== undefined && v.recompression_index_cr > v.compression_index_cc) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["recompression_index_cr"],
        message: "recompression_index_cr cannot exceed compression_index_cc",
      });
    }
  });

export type SoilConsolidationInput = z.input<typeof soilConsolidationInputSchema>;
export type ParsedSoilConsolidationInput = z.output<typeof soilConsolidationInputSchema>;

export interface SoilConsolidationDetail {
  readonly mark: string | null;
  readonly status: SoilConsolidationStatus;
  readonly consolidationRegime: ConsolidationRegime;
  readonly layerThicknessFt: number;
  readonly initialVoidRatio: number;
  readonly endOfPrimaryVoidRatio: number;
  readonly compressionIndexCc: number;
  readonly recompressionIndexCr: number | null;
  readonly initialEffectiveStressPsf: number;
  readonly preconsolidationPressurePsf: number;
  readonly ocr: number;
  readonly stressDistributionMethod: StressDistributionMethod;
  readonly stressInfluenceFactor: number | null;
  readonly deltaStressPsf: number;
  readonly finalEffectiveStressPsf: number;
  readonly skemptonBjerrumMu: number;
  readonly primarySettlementIn: number;
  readonly skemptonCorrectedSettlementIn: number;
  readonly drainage: DrainageBoundary;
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
}

function roundTo(v: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(v * factor) / factor;
}

/**
 * Exact Terzaghi 1D average degree of consolidation U(Tv) in [0, 1] using the
 * Fourier series solution U(Tv) = 1 - sum_{m=0..inf} (2 / M^2) * exp(-M^2 * Tv),
 * with M = (pi / 2) * (2m + 1), and the exact short-time asymptote 2 * sqrt(Tv / pi)
 * for Tv < 1e-4.
 */
export function terzaghiDegreeOfConsolidation(tv: number): number {
  if (!Number.isFinite(tv) || tv <= 0) return 0;
  if (tv < 1e-4) return Math.min(1, 2 * Math.sqrt(tv / Math.PI));
  let sum = 0;
  for (let m = 0; m < 250; m++) {
    const M = (Math.PI / 2) * (2 * m + 1);
    const term = (2 / (M * M)) * Math.exp(-M * M * tv);
    sum += term;
    if (term < 1e-16) break;
  }
  return Math.max(0, Math.min(1, 1 - sum));
}

/**
 * Exact inverse Terzaghi time factor Tv(U) for U in (0, 0.9999), solved via
 * safeguarded bisection on the exact Terzaghi series to < 1e-12 accuracy.
 * Matches Tv(0.50) = 0.19673 (~0.197) and Tv(0.90) = 0.84809 (~0.848).
 */
export function terzaghiTimeFactorForDegree(uFraction: number): number {
  if (!Number.isFinite(uFraction) || uFraction <= 0) return 0;
  const clamped = Math.min(0.9999, uFraction);
  let lo = 0;
  let hi = 4;
  while (terzaghiDegreeOfConsolidation(hi) < clamped) hi *= 2;
  for (let i = 0; i < 80; i++) {
    const mid = 0.5 * (lo + hi);
    if (terzaghiDegreeOfConsolidation(mid) < clamped) lo = mid;
    else hi = mid;
  }
  return 0.5 * (lo + hi);
}

/**
 * 2:1 approximate vertical stress distribution under a rectangular footing B x L
 * at depth z below the footing base: I = (B * L) / ((B + z) * (L + z)).
 */
export function twoToOneInfluenceFactor(widthFt: number, lengthFt: number, depthFt: number): number {
  if (depthFt <= 0) return 1;
  return (widthFt * lengthFt) / ((widthFt + depthFt) * (lengthFt + depthFt));
}

/**
 * Exact Boussinesq / Newmark (1935) vertical stress influence factor under the
 * center of a uniformly loaded rectangular footing B x L at depth z below the
 * base: I_center = 4 * I_corner(m, n) where m = B / (2z), n = L / (2z).
 */
export function boussinesqCenterInfluenceFactor(widthFt: number, lengthFt: number, depthFt: number): number {
  if (depthFt <= 0) return 1;
  const m = widthFt / (2 * depthFt);
  const n = lengthFt / (2 * depthFt);
  const m2 = m * m;
  const n2 = n * n;
  const r = Math.sqrt(m2 + n2 + 1);
  const term1 = ((2 * m * n * r) / (m2 + n2 + m2 * n2 + 1)) * ((m2 + n2 + 2) / (m2 + n2 + 1));
  const denom = m2 + n2 - m2 * n2 + 1;
  const num = 2 * m * n * r;
  let term2: number;
  if (Math.abs(denom) < 1e-15) {
    term2 = Math.PI / 2;
  } else {
    const rawAtan = Math.atan(num / denom);
    term2 = denom < 0 ? rawAtan + Math.PI : rawAtan;
  }
  const iCorner = (term1 + term2) / (4 * Math.PI);
  return Math.max(0, Math.min(1, 4 * iCorner));
}

export function runSoilConsolidation(input: ParsedSoilConsolidationInput): CalcOutput<SoilConsolidationDetail> {
  const h0Ft = input.layer_thickness_ft;
  const h0In = h0Ft * 12;
  const e0 = input.initial_void_ratio;
  const cc = input.compression_index_cc;
  const cr = input.recompression_index_cr ?? null;
  const sigmaV0 = input.initial_effective_stress_psf;
  const sigmaP = input.preconsolidation_pressure_psf ?? sigmaV0;
  const ocr = sigmaP / sigmaV0;
  const mu = input.skempton_bjerrum_mu;

  // 1. Vertical stress increase at clay mid-depth
  let stressMethod: StressDistributionMethod;
  let influenceFactor: number | null;
  let deltaSigma: number;
  let stressDetailText: string;

  if (input.delta_stress_psf !== undefined) {
    stressMethod = "direct";
    influenceFactor = null;
    deltaSigma = input.delta_stress_psf;
    stressDetailText = `Direct mid-depth vertical stress increase delta_sigma'_v = ${deltaSigma.toFixed(1)} psf`;
  } else {
    const q0 = input.footing_pressure_psf;
    const bFt = input.footing_width_ft;
    const zFt = input.depth_below_footing_ft;
    if (q0 === undefined || bFt === undefined || zFt === undefined) {
      throw new RangeError("footing_pressure_psf, footing_width_ft, and depth_below_footing_ft are required when delta_stress_psf is omitted");
    }
    const lFt = input.footing_length_ft ?? bFt;
    stressMethod = input.stress_distribution_method ?? "two_to_one";
    influenceFactor =
      stressMethod === "boussinesq_center"
        ? boussinesqCenterInfluenceFactor(bFt, lFt, zFt)
        : twoToOneInfluenceFactor(bFt, lFt, zFt);
    deltaSigma = q0 * influenceFactor;
    const methodLabel = stressMethod === "boussinesq_center" ? "Boussinesq/Newmark center" : "2:1 approximate";
    stressDetailText = `${methodLabel} distribution for ${bFt} ft x ${lFt} ft footing at z = ${zFt} ft (q0 = ${q0.toFixed(1)} psf, I = ${influenceFactor.toFixed(4)}): delta_sigma'_v = ${deltaSigma.toFixed(1)} psf`;
  }

  const sigmaVf = sigmaV0 + deltaSigma;

  // 2. Three-case 1D primary consolidation settlement (EM 1110-1-1904)
  let regime: ConsolidationRegime;
  let deltaE: number;
  let primaryStepText: string;

  if (sigmaP <= sigmaV0) {
    regime = "normally_consolidated";
    deltaE = cc * Math.log10(sigmaVf / sigmaV0);
    primaryStepText = `Case 1 (normally consolidated, OCR = ${ocr.toFixed(2)}): Sc = (Cc * H0 / (1 + e0)) * log10(${sigmaVf.toFixed(1)} / ${sigmaV0.toFixed(1)})`;
  } else if (sigmaVf <= sigmaP) {
    regime = "overconsolidated_elastic";
    const crUse = cr ?? 0;
    deltaE = crUse * Math.log10(sigmaVf / sigmaV0);
    primaryStepText = `Case 2 (overconsolidated elastic, sigma'_vf = ${sigmaVf.toFixed(1)} <= sigma'_p = ${sigmaP.toFixed(1)} psf): Sc = (Cr * H0 / (1 + e0)) * log10(${sigmaVf.toFixed(1)} / ${sigmaV0.toFixed(1)})`;
  } else {
    regime = "overconsolidated_yielding";
    const crUse = cr ?? 0;
    deltaE = crUse * Math.log10(sigmaP / sigmaV0) + cc * Math.log10(sigmaVf / sigmaP);
    primaryStepText = `Case 3 (overconsolidated yielding past sigma'_p = ${sigmaP.toFixed(1)} psf): Sc = (Cr * H0 / (1 + e0)) * log10(${sigmaP.toFixed(1)} / ${sigmaV0.toFixed(1)}) + (Cc * H0 / (1 + e0)) * log10(${sigmaVf.toFixed(1)} / ${sigmaP.toFixed(1)})`;
  }

  const primarySettlementIn = (deltaE / (1 + e0)) * h0In;
  const skemptonCorrectedSettlementIn = mu * primarySettlementIn;
  const rawEp = e0 - deltaE;
  const endOfPrimaryVoidRatio = Math.max(0, rawEp);

  // 3. Terzaghi 1D time-rate of consolidation
  const drainagePathFt = input.drainage === "double" ? h0Ft / 2 : h0Ft;
  const cvPerYear = input.cv_ft2_per_day * DAYS_PER_YEAR;
  const tv50 = terzaghiTimeFactorForDegree(0.5);
  const tv90 = terzaghiTimeFactorForDegree(0.9);
  const tvTarget = terzaghiTimeFactorForDegree(input.target_consolidation_pct / 100);

  const timeTo50PctYears = (tv50 * drainagePathFt * drainagePathFt) / cvPerYear;
  const timeTo90PctYears = (tv90 * drainagePathFt * drainagePathFt) / cvPerYear;
  const timeToTargetYears = (tvTarget * drainagePathFt * drainagePathFt) / cvPerYear;

  const timeFactorAtElapsed = (cvPerYear * input.elapsed_time_years) / (drainagePathFt * drainagePathFt);
  const degreeAtElapsedPct = terzaghiDegreeOfConsolidation(timeFactorAtElapsed) * 100;
  const settlementAtElapsedIn = skemptonCorrectedSettlementIn * (degreeAtElapsedPct / 100);
  const residualPrimarySettlementIn = Math.max(0, skemptonCorrectedSettlementIn - settlementAtElapsedIn);

  // 4. Secondary compression (creep) settlement
  const ca = input.secondary_compression_index_ca;
  const designLifeYears = input.design_life_years;
  const endOfPrimaryYears = input.end_of_primary_years ?? timeTo90PctYears;
  const secondarySettlementIn =
    ca > 0 && designLifeYears > endOfPrimaryYears
      ? ((ca * h0In) / (1 + endOfPrimaryVoidRatio)) * Math.log10(designLifeYears / endOfPrimaryYears)
      : 0;

  // 5. Totals, allowable checks, and preload/surcharge recommendation
  const totalSettlementIn = skemptonCorrectedSettlementIn + secondarySettlementIn;
  const residualTotalSettlementIn = residualPrimarySettlementIn + secondarySettlementIn;

  const allowableTotal = input.allowable_total_settlement_in;
  const allowableResidual = input.allowable_residual_settlement_in ?? null;
  const effectiveResidualLimit = allowableResidual ?? allowableTotal;

  const totalSettlementUtilization = totalSettlementIn / allowableTotal;
  const residualSettlementUtilization = residualTotalSettlementIn / effectiveResidualLimit;
  const totalSettlementOk = totalSettlementIn <= allowableTotal;
  const residualSettlementOk = residualTotalSettlementIn <= effectiveResidualLimit;
  const surchargeRecommended = !residualSettlementOk;

  const failedChecks: string[] = [];
  if (!totalSettlementOk) failedChecks.push("total_settlement");
  if (!residualSettlementOk) failedChecks.push("residual_settlement");
  const status: SoilConsolidationStatus = failedChecks.length === 0 ? "PASS" : "FAIL";

  const issues: CalcOutput<SoilConsolidationDetail>["issues"][number][] = [];
  if (sigmaP < sigmaV0) {
    issues.push({
      severity: "warning",
      message: `Preconsolidation pressure (${sigmaP.toFixed(1)} psf) is less than initial effective stress (${sigmaV0.toFixed(1)} psf, OCR = ${ocr.toFixed(2)}); layer may be underconsolidated and is evaluated on the virgin Cc curve.`,
      cite: [EM_1110_CONSOLIDATION_CITATION],
    });
  }
  if (rawEp <= 0) {
    issues.push({
      severity: "warning",
      message: `Computed void ratio change (${deltaE.toFixed(3)}) meets or exceeds e0 (${e0}); linear e-log(sigma') theory is beyond large-strain bounds and e_p is clamped at 0.`,
      cite: [EM_1110_CONSOLIDATION_CITATION],
    });
  }
  if (!totalSettlementOk) {
    issues.push({
      severity: "warning",
      message: `Total long-term settlement (${totalSettlementIn.toFixed(2)} in) exceeds allowable limit (${allowableTotal.toFixed(2)} in).`,
      cite: [SETTLEMENT_ALLOWABLE_CRITERION, EM_1110_CONSOLIDATION_CITATION],
    });
  }
  if (surchargeRecommended) {
    issues.push({
      severity: "warning",
      message: `Residual post-construction settlement after ${input.elapsed_time_years.toFixed(2)} yr (${residualTotalSettlementIn.toFixed(2)} in) exceeds limit (${effectiveResidualLimit.toFixed(2)} in); preload/surcharge or wick drains (PVD) recommended.`,
      cite: [FHWA_GEC5_CONSOLIDATION_CITATION, SETTLEMENT_ALLOWABLE_CRITERION],
    });
  }
  if (ca > 0 && designLifeYears <= endOfPrimaryYears) {
    issues.push({
      severity: "info",
      message: `Design life (${designLifeYears.toFixed(1)} yr) does not exceed end-of-primary time (${endOfPrimaryYears.toFixed(2)} yr), so secondary compression creep Ss = 0 in.`,
      cite: [EM_1110_CONSOLIDATION_CITATION],
    });
  }

  const values: CalcValue[] = [
    { key: "ocr", label: "Overconsolidation ratio (OCR)", value: roundTo(ocr, 4), unit: "1", cite: [EM_1110_CONSOLIDATION_CITATION] },
    { key: "delta_stress", label: "Applied vertical stress increase", value: roundTo(deltaSigma, 2), unit: "psf", cite: [FHWA_GEC5_CONSOLIDATION_CITATION] },
    { key: "final_effective_stress", label: "Final effective vertical stress", value: roundTo(sigmaVf, 2), unit: "psf", cite: [EM_1110_CONSOLIDATION_CITATION] },
    { key: "consolidation_regime", label: "Consolidation stress regime", value: regime, unit: null, cite: [EM_1110_CONSOLIDATION_CITATION] },
    { key: "primary_settlement", label: "1D primary consolidation settlement (Sc)", value: roundTo(primarySettlementIn, 4), unit: "in", cite: [EM_1110_CONSOLIDATION_CITATION] },
    { key: "skempton_corrected_settlement", label: "Skempton-Bjerrum corrected primary settlement", value: roundTo(skemptonCorrectedSettlementIn, 4), unit: "in", cite: [EM_1110_CONSOLIDATION_CITATION] },
    { key: "end_of_primary_void_ratio", label: "Void ratio at end of primary consolidation (e_p)", value: roundTo(endOfPrimaryVoidRatio, 4), unit: "1", cite: [EM_1110_CONSOLIDATION_CITATION] },
    { key: "drainage_path", label: "Maximum drainage path (H_dr)", value: roundTo(drainagePathFt, 4), unit: "ft", cite: [EM_1110_CONSOLIDATION_CITATION] },
    { key: "time_factor_elapsed", label: "Terzaghi time factor at elapsed time (Tv)", value: roundTo(timeFactorAtElapsed, 4), unit: "1", cite: [EM_1110_CONSOLIDATION_CITATION] },
    { key: "degree_at_elapsed", label: "Average degree of consolidation at elapsed time (U)", value: roundTo(degreeAtElapsedPct, 2), unit: "%", cite: [EM_1110_CONSOLIDATION_CITATION] },
    { key: "settlement_at_elapsed", label: "Primary settlement achieved at elapsed time", value: roundTo(settlementAtElapsedIn, 4), unit: "in", cite: [EM_1110_CONSOLIDATION_CITATION] },
    { key: "residual_primary_settlement", label: "Remaining primary settlement after elapsed time", value: roundTo(residualPrimarySettlementIn, 4), unit: "in", cite: [FHWA_GEC5_CONSOLIDATION_CITATION] },
    { key: "time_to_fifty_pct", label: "Time to 50% primary consolidation (yr)", value: roundTo(timeTo50PctYears, 4), unit: null, cite: [EM_1110_CONSOLIDATION_CITATION] },
    { key: "time_to_ninety_pct", label: "Time to 90% primary consolidation (yr)", value: roundTo(timeTo90PctYears, 4), unit: null, cite: [EM_1110_CONSOLIDATION_CITATION] },
    { key: "time_to_target", label: `Time to ${input.target_consolidation_pct}% primary consolidation (yr)`, value: roundTo(timeToTargetYears, 4), unit: null, cite: [EM_1110_CONSOLIDATION_CITATION] },
    { key: "secondary_settlement", label: "Secondary compression creep settlement (Ss)", value: roundTo(secondarySettlementIn, 4), unit: "in", cite: [EM_1110_CONSOLIDATION_CITATION] },
    { key: "total_settlement", label: "Total long-term consolidation settlement", value: roundTo(totalSettlementIn, 4), unit: "in", cite: [EM_1110_CONSOLIDATION_CITATION] },
    { key: "residual_total_settlement", label: "Post-construction residual total settlement", value: roundTo(residualTotalSettlementIn, 4), unit: "in", cite: [FHWA_GEC5_CONSOLIDATION_CITATION] },
    { key: "settlement_utilization", label: "Total settlement utilization (S_total / S_allow)", value: roundTo(totalSettlementUtilization, 4), unit: "1", cite: [SETTLEMENT_ALLOWABLE_CRITERION] },
    { key: "surcharge_recommended", label: "Preload / surcharge recommended", value: surchargeRecommended, unit: null, cite: [FHWA_GEC5_CONSOLIDATION_CITATION] },
    { key: "status", label: "Governing settlement check status", value: status, unit: null, cite: [SETTLEMENT_ALLOWABLE_CRITERION] },
  ];

  const steps: CalcOutput<SoilConsolidationDetail>["steps"][number][] = [
    {
      label: "Vertical stress state & OCR",
      detail: `${stressDetailText}; sigma'_v0 = ${sigmaV0.toFixed(1)} psf, sigma'_p = ${sigmaP.toFixed(1)} psf (OCR = ${ocr.toFixed(2)}), sigma'_vf = ${sigmaVf.toFixed(1)} psf -> ${regime}`,
      cite: [EM_1110_CONSOLIDATION_CITATION, FHWA_GEC5_CONSOLIDATION_CITATION],
    },
    {
      label: "Primary consolidation settlement (Sc)",
      detail: `${primaryStepText} = ${primarySettlementIn.toFixed(3)} in (delta_e = ${deltaE.toFixed(4)}, e_p = ${endOfPrimaryVoidRatio.toFixed(4)}); with Skempton-Bjerrum mu = ${mu.toFixed(2)} -> ${skemptonCorrectedSettlementIn.toFixed(3)} in`,
      cite: [EM_1110_CONSOLIDATION_CITATION],
    },
    {
      label: "Terzaghi 1D time-rate (Tv & U)",
      detail: `${input.drainage} drainage (H_dr = ${drainagePathFt.toFixed(2)} ft), cv = ${input.cv_ft2_per_day} ft2/day (${cvPerYear.toFixed(2)} ft2/yr): t50 = ${timeTo50PctYears.toFixed(3)} yr (Tv = ${tv50.toFixed(4)}), t90 = ${timeTo90PctYears.toFixed(3)} yr (Tv = ${tv90.toFixed(4)}); at t = ${input.elapsed_time_years.toFixed(2)} yr, Tv = ${timeFactorAtElapsed.toFixed(4)} -> U = ${degreeAtElapsedPct.toFixed(2)}%, S(t) = ${settlementAtElapsedIn.toFixed(3)} in, residual primary = ${residualPrimarySettlementIn.toFixed(3)} in`,
      cite: [EM_1110_CONSOLIDATION_CITATION],
    },
    {
      label: "Secondary compression creep (Ss)",
      detail:
        ca > 0
          ? `C_alpha = ${ca}, e_p = ${endOfPrimaryVoidRatio.toFixed(4)}, t_p = ${endOfPrimaryYears.toFixed(3)} yr, design life t2 = ${designLifeYears.toFixed(1)} yr -> Ss = ${secondarySettlementIn.toFixed(3)} in; total S = ${totalSettlementIn.toFixed(3)} in`
          : `C_alpha = 0 (secondary creep not included); total S = ${totalSettlementIn.toFixed(3)} in`,
      cite: [EM_1110_CONSOLIDATION_CITATION],
    },
    {
      label: "Allowable settlement & surcharge check",
      detail: `Total ${totalSettlementIn.toFixed(3)} in vs allowable ${allowableTotal.toFixed(2)} in (D/C = ${totalSettlementUtilization.toFixed(3)}); post-construction residual ${residualTotalSettlementIn.toFixed(3)} in vs limit ${effectiveResidualLimit.toFixed(2)} in -> ${status}${surchargeRecommended ? " (preload/surcharge recommended)" : ""}`,
      cite: [SETTLEMENT_ALLOWABLE_CRITERION, FHWA_GEC5_CONSOLIDATION_CITATION],
    },
  ];

  const detail: SoilConsolidationDetail = {
    mark: input.mark ?? null,
    status,
    consolidationRegime: regime,
    layerThicknessFt: h0Ft,
    initialVoidRatio: e0,
    endOfPrimaryVoidRatio: roundTo(endOfPrimaryVoidRatio, 4),
    compressionIndexCc: cc,
    recompressionIndexCr: cr,
    initialEffectiveStressPsf: sigmaV0,
    preconsolidationPressurePsf: sigmaP,
    ocr: roundTo(ocr, 4),
    stressDistributionMethod: stressMethod,
    stressInfluenceFactor: influenceFactor === null ? null : roundTo(influenceFactor, 5),
    deltaStressPsf: roundTo(deltaSigma, 2),
    finalEffectiveStressPsf: roundTo(sigmaVf, 2),
    skemptonBjerrumMu: mu,
    primarySettlementIn: roundTo(primarySettlementIn, 4),
    skemptonCorrectedSettlementIn: roundTo(skemptonCorrectedSettlementIn, 4),
    drainage: input.drainage,
    drainagePathFt: roundTo(drainagePathFt, 4),
    cvFt2PerDay: input.cv_ft2_per_day,
    elapsedTimeYears: input.elapsed_time_years,
    targetConsolidationPct: input.target_consolidation_pct,
    timeFactorAtElapsed: roundTo(timeFactorAtElapsed, 4),
    degreeAtElapsedPct: roundTo(degreeAtElapsedPct, 2),
    settlementAtElapsedIn: roundTo(settlementAtElapsedIn, 4),
    residualPrimarySettlementIn: roundTo(residualPrimarySettlementIn, 4),
    timeTo50PctYears: roundTo(timeTo50PctYears, 4),
    timeTo90PctYears: roundTo(timeTo90PctYears, 4),
    timeToTargetYears: roundTo(timeToTargetYears, 4),
    secondaryCompressionIndexCa: ca,
    designLifeYears,
    endOfPrimaryYears: roundTo(endOfPrimaryYears, 4),
    secondarySettlementIn: roundTo(secondarySettlementIn, 4),
    totalSettlementIn: roundTo(totalSettlementIn, 4),
    residualTotalSettlementIn: roundTo(residualTotalSettlementIn, 4),
    allowableTotalSettlementIn: allowableTotal,
    allowableResidualSettlementIn: allowableResidual,
    effectiveResidualLimitIn: effectiveResidualLimit,
    totalSettlementUtilization: roundTo(totalSettlementUtilization, 4),
    residualSettlementUtilization: roundTo(residualSettlementUtilization, 4),
    totalSettlementOk,
    residualSettlementOk,
    surchargeRecommended,
    failedChecks,
  };

  return { values, steps, issues, detail };
}

export const SOIL_CONSOLIDATION_EXAMPLE: SoilConsolidationInput = {
  mark: "B-1",
  layer_thickness_ft: 20,
  initial_void_ratio: 1.1,
  compression_index_cc: 0.35,
  initial_effective_stress_psf: 1200,
  delta_stress_psf: 800,
  drainage: "double",
  cv_ft2_per_day: 0.08,
  elapsed_time_years: 1.0,
  allowable_total_settlement_in: 12.0,
};

export const SOIL_CONSOLIDATION_CALC = defineCalc({
  id: SOIL_CONSOLIDATION_CALC_ID,
  version: "1.0.0",
  domain: "civil",
  title: "Terzaghi 1D soil consolidation settlement & time-rate (EM 1110-1-1904 / FHWA GEC-5)",
  summary:
    "1D primary consolidation settlement (3-case NC / OC elastic / OC yielding) with optional Boussinesq or 2:1 footing stress distribution, Skempton-Bjerrum mu correction, exact Terzaghi time-rate (Tv, U, t50, t90), secondary compression creep (C_alpha), and residual preload check.",
  codeFamily: null,
  needsModel: false,
  input: soilConsolidationInputSchema,
  example: SOIL_CONSOLIDATION_EXAMPLE,
  references: SOIL_CONSOLIDATION_REFERENCES,
  run: (input) => runSoilConsolidation(input),
});
