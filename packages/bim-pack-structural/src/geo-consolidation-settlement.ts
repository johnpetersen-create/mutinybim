// SPDX-License-Identifier: Apache-2.0
import { defineCalc, type CalcOutput } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import { CalcRangeError, givenCite, notChecked, roundTo, sourced, type CalcCitation, type CalcIssueRow, type CalcStepRow, type CalcValueRow } from "./calc-inputs";
import { GEO_CONSOLIDATION_SETTLEMENT_CALC_ID, GEO_CONSOLIDATION_SETTLEMENT_CALC_VERSION } from "./geo-calcs-id";
import { GEO_CONSOLIDATION_SETTLEMENT_REFERENCES } from "./geo-calcs-references";

/**
 * `struct.geo_consolidation_settlement`: 1D primary consolidation settlement
 * of layered clay beneath a rectangular footing (#2318).
 *
 * For each compressible clay layer below the footing base, computes the
 * vertical stress increase delta_sigma_v at the layer midpoint using either
 * the 2:1 trapezoidal spread method or Boussinesq elastic stress beneath the
 * footing center (Newmark 1935), determines the consolidation regime (NC,
 * OC staying below pc', or OC crossing pc'), and sums layer settlements S_c.
 *
 * No soil property or stress history is built in: every geotechnical parameter
 * carries `{ value, source }`. An OC layer without `cr` is refused; omitted
 * `s_allow_in` yields `utilization: null` with a "Not checked" warning.
 */

export { GEO_CONSOLIDATION_SETTLEMENT_CALC_ID, GEO_CONSOLIDATION_SETTLEMENT_CALC_VERSION } from "./geo-calcs-id";

const methodCite = (code: string, clause: string, detail: string): CalcCitation => ({
  source: "method",
  code,
  edition: null,
  clause,
  detail,
  text: `${code} (${clause}): ${detail}`,
});

export const GEO_CONSOL_TERZAGHI = methodCite("Terzaghi (1943) / Das, Principles of Foundation Engineering", "1D primary consolidation", "NC: s = (Cc·H/(1+e0))·log10((sigma_v0'+delta_sigma)/sigma_v0'); OC below pc': Cr replaces Cc; OC crossing pc': Cr to pc' plus Cc from pc' to sigma_v0'+delta_sigma");
export const GEO_CONSOL_STRESS_2_1 = methodCite("Das, Principles of Foundation Engineering", "2:1 approximate stress distribution", "delta_sigma_v = delta_q·B·L / ((B + z)·(L + z)) at depth z = z_mid - Df below footing base");
export const GEO_CONSOL_STRESS_BOUSSINESQ = methodCite("Boussinesq (1885) / Newmark (1935)", "Center of rectangular loaded area", "delta_sigma_v = 4·I3(B/(2z), L/(2z))·delta_q at depth z = z_mid - Df below footing base");
export const GEO_CONSOL_LIMIT = methodCite("Serviceability check", "Consolidation settlement utilization", "utilization = S_c / s_allow");

export const GEO_CONSOLIDATION_SETTLEMENT_INPUTS_NOTE =
  "Inputs taken as given: void ratio e0, compression index Cc, recompression index Cr, initial effective vertical stress sigma_v0' and preconsolidation pressure pc' (or OCR) for every clay layer come from laboratory consolidation tests or the geotechnical report; none are built in. Check each against its source, and compare the result with a hand calculation from the same inputs.";

export type StressDistributionMethod = "two_to_one" | "boussinesq_center";
export type ConsolidationRegime = "normally_consolidated" | "overconsolidated_below_pc" | "overconsolidated_crossing_pc" | "below_influence_depth";

export const consolidationLayerSchema = z
  .object({
    /** Layer name or boring stratum label. */
    name: z.string().trim().min(1).max(80),
    /** Depth from ground surface to the top of this clay layer, ft (must be >= Df). */
    top_depth_ft: z.number().finite().min(0).max(1000),
    /** Thickness of this clay layer H, ft. */
    thickness_ft: z.number().finite().positive().max(500),
    /** Initial void ratio e0. */
    e0: sourced(z.number().finite().positive().max(10)),
    /** Compression index Cc (virgin compression slope on e vs log10(sigma')). */
    cc: sourced(z.number().finite().positive().max(5)),
    /** Recompression (swell) index Cr. Required whenever the layer is overconsolidated (pc' > sigma_v0'). */
    cr: sourced(z.number().finite().positive().max(5)).optional(),
    /** Initial effective vertical stress at layer midpoint sigma_v0', psf. */
    sigma_v0_psf: sourced(z.number().finite().positive().max(1e7)),
    /** Preconsolidation pressure pc' at layer midpoint, psf. Give pc_psf or ocr (or both consistently). */
    pc_psf: sourced(z.number().finite().positive().max(1e7)).optional(),
    /** Overconsolidation ratio OCR = pc' / sigma_v0' (>= 1). Give pc_psf or ocr (or both consistently). */
    ocr: sourced(z.number().finite().min(1).max(100)).optional(),
  })
  .strict()
  .superRefine((layer, ctx) => {
    if (layer.pc_psf === undefined && layer.ocr === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["pc_psf"],
        message: `Layer "${layer.name}" must give pc_psf or ocr with its source so stress history (NC vs OC) is explicit`,
      });
      return;
    }
    if (layer.pc_psf !== undefined && layer.ocr !== undefined) {
      const expectedPc = layer.ocr.value * layer.sigma_v0_psf.value;
      if (Math.abs(layer.pc_psf.value - expectedPc) / Math.max(expectedPc, 1) > 0.01) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["pc_psf"],
          message: `Layer "${layer.name}" gives conflicting pc_psf (${layer.pc_psf.value} psf) and ocr x sigma_v0_psf (${roundTo(expectedPc, 2)} psf); omit one or make them match`,
        });
      }
    }
    const pc = layer.pc_psf ? layer.pc_psf.value : (layer.ocr?.value ?? 1) * layer.sigma_v0_psf.value;
    if (pc < layer.sigma_v0_psf.value * (1 - 1e-9)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["pc_psf"],
        message: `Layer "${layer.name}" has pc_psf below sigma_v0_psf. This method requires normally consolidated or overconsolidated soil (OCR >= 1).`,
      });
    }
    if (pc > layer.sigma_v0_psf.value * (1 + 1e-9) && layer.cr === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["cr"],
        message: `Layer "${layer.name}" is overconsolidated (pc' = ${roundTo(pc, 2)} psf > sigma_v0' = ${layer.sigma_v0_psf.value} psf) and requires recompression index cr with its source`,
      });
    }
  });

export const geoConsolidationSettlementInputSchema = z
  .object({
    /** Footing width B, ft. */
    b_ft: z.number().finite().positive().max(500),
    /** Footing length L (L >= B), ft. */
    l_ft: z.number().finite().positive().max(2000),
    /** Footing embedment depth Df from ground surface to footing base, ft. */
    df_ft: z.number().finite().min(0).max(200),
    /** Net applied bearing pressure at footing base delta_q, psf. */
    delta_q_psf: z.number().finite().positive().max(1e7),
    /** Compressible clay layers below the footing base (1 to 20 layers). */
    layers: z.array(consolidationLayerSchema).min(1).max(20),
    /** Vertical stress distribution method: "two_to_one" (default) or "boussinesq_center". */
    stress_method: z.enum(["two_to_one", "boussinesq_center"]).default("two_to_one"),
    /** Optional stress influence depth below footing base, ft. Split at Df + influence_depth_ft. Layers entirely below that boundary contribute zero. */
    influence_depth_ft: z.number().finite().positive().max(1000).optional(),
    /** Optional allowable primary consolidation settlement limit, in. Omit to leave utilization unchecked. */
    s_allow_in: z.number().finite().positive().max(100).optional(),
  })
  .strict()
  .superRefine((i, ctx) => {
    if (i.l_ft < i.b_ft) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["l_ft"], message: "Footing length l_ft must be at least width b_ft" });
    }
    // Preserve input order for reports. Only compare physical intervals in depth order.
    const ordered = i.layers.map((layer, idx) => ({ layer, idx })).sort((a, b) => a.layer.top_depth_ft - b.layer.top_depth_ft);
    const cutoff = i.influence_depth_ft === undefined ? undefined : i.df_ft + i.influence_depth_ft;
    const depthToleranceFt = 1e-9;
    ordered.forEach(({ layer, idx }, position) => {
      const previous = ordered[position - 1]?.layer;
      if (previous && previous.top_depth_ft + previous.thickness_ft > layer.top_depth_ft + depthToleranceFt) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["layers", idx, "top_depth_ft"],
          message: `Layer "${layer.name}" overlaps "${previous.name}". Use nonoverlapping depth intervals to avoid counting settlement twice.`,
        });
      }
      if (cutoff !== undefined && layer.top_depth_ft < cutoff - depthToleranceFt && layer.top_depth_ft + layer.thickness_ft > cutoff + depthToleranceFt) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["influence_depth_ft"],
          message: `Split layer "${layer.name}" at ${cutoff} ft below ground and supply midpoint stresses for each part. The influence depth cuts through this layer.`,
        });
      }
      if (layer.top_depth_ft < i.df_ft) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["layers", idx, "top_depth_ft"],
          message: `Layer "${layer.name}" top_depth_ft (${layer.top_depth_ft} ft) is above the footing base df_ft (${i.df_ft} ft)`,
        });
      }
    });
  });

export type GeoConsolidationSettlementInput = z.input<typeof geoConsolidationSettlementInputSchema>;

export interface GeoConsolidationLayerResult {
  readonly name: string;
  readonly topDepthFt: number;
  readonly thicknessFt: number;
  readonly zMidFt: number;
  readonly zBelowBaseFt: number;
  readonly sigmaV0Psf: number;
  readonly pcPsf: number;
  readonly ocr: number;
  readonly deltaSigmaVPsf: number;
  readonly sigmaFinalPsf: number;
  readonly regime: ConsolidationRegime;
  readonly settlementIn: number;
}

export interface GeoConsolidationSettlementResult {
  readonly stressMethod: StressDistributionMethod;
  readonly influenceDepthFt: number | null;
  readonly layers: readonly GeoConsolidationLayerResult[];
  readonly totalSettlementIn: number;
  readonly utilization: number | null;
}

/**
 * Newmark (1935) Boussinesq vertical stress influence factor under the center
 * of a uniformly loaded B x L rectangle at depth z > 0 below the footing base.
 */
export function boussinesqCenterFactor(bFt: number, lFt: number, zFt: number): number {
  const m = bFt / (2 * zFt);
  const n = lFt / (2 * zFt);
  const m2 = m * m;
  const n2 = n * n;
  const r = Math.sqrt(m2 + n2 + 1);
  const num = 2 * m * n * r;
  const term1 = (num / (m2 + n2 + m2 * n2 + 1)) * ((m2 + n2 + 2) / (m2 + n2 + 1));
  // atan2 handles the sign flip when m^2*n^2 > m^2 + n^2 + 1 cleanly in [0, pi].
  const term2 = Math.atan2(num, m2 + n2 + 1 - m2 * n2);
  const iCorner = (term1 + term2) / (4 * Math.PI);
  return 4 * iCorner;
}

/** Vertical stress increase delta_sigma_v (psf) at depth z below a B x L footing. */
export function verticalStressIncrease(deltaQPsf: number, bFt: number, lFt: number, zBelowBaseFt: number, method: StressDistributionMethod): number {
  if (method === "two_to_one") {
    return (deltaQPsf * bFt * lFt) / ((bFt + zBelowBaseFt) * (lFt + zBelowBaseFt));
  }
  return deltaQPsf * boussinesqCenterFactor(bFt, lFt, zBelowBaseFt);
}

/** Pure arithmetic for 1D primary consolidation settlement of layered clay (US units: ft, psf, in). */
export function geoConsolidationSettlement(i: z.output<typeof geoConsolidationSettlementInputSchema>): GeoConsolidationSettlementResult {
  const layers: GeoConsolidationLayerResult[] = [];
  let totalSettlementIn = 0;

  for (const layer of i.layers) {
    const zMidFt = layer.top_depth_ft + layer.thickness_ft / 2;
    const zBelowBaseFt = zMidFt - i.df_ft;
    const sigmaV0Psf = layer.sigma_v0_psf.value;
    const pcPsf = layer.pc_psf !== undefined ? layer.pc_psf.value : (layer.ocr?.value ?? 1) * sigmaV0Psf;
    const ocr = pcPsf / sigmaV0Psf;

    if (i.influence_depth_ft !== undefined && zBelowBaseFt > i.influence_depth_ft) {
      layers.push({
        name: layer.name,
        topDepthFt: layer.top_depth_ft,
        thicknessFt: layer.thickness_ft,
        zMidFt,
        zBelowBaseFt,
        sigmaV0Psf,
        pcPsf,
        ocr,
        deltaSigmaVPsf: 0,
        sigmaFinalPsf: sigmaV0Psf,
        regime: "below_influence_depth",
        settlementIn: 0,
      });
      continue;
    }

    const deltaSigmaVPsf = verticalStressIncrease(i.delta_q_psf, i.b_ft, i.l_ft, zBelowBaseFt, i.stress_method);
    const sigmaFinalPsf = sigmaV0Psf + deltaSigmaVPsf;
    const hIn = layer.thickness_ft * 12;
    const denom = 1 + layer.e0.value;
    const cc = layer.cc.value;

    let regime: ConsolidationRegime;
    let settlementIn: number;
    if (sigmaV0Psf >= pcPsf * (1 - 1e-9)) {
      regime = "normally_consolidated";
      settlementIn = ((cc * hIn) / denom) * Math.log10(sigmaFinalPsf / sigmaV0Psf);
    } else if (sigmaFinalPsf <= pcPsf) {
      regime = "overconsolidated_below_pc";
      const cr = layer.cr?.value ?? 0;
      settlementIn = ((cr * hIn) / denom) * Math.log10(sigmaFinalPsf / sigmaV0Psf);
    } else {
      regime = "overconsolidated_crossing_pc";
      const cr = layer.cr?.value ?? 0;
      settlementIn = ((cr * hIn) / denom) * Math.log10(pcPsf / sigmaV0Psf) + ((cc * hIn) / denom) * Math.log10(sigmaFinalPsf / pcPsf);
    }

    if (![zMidFt, zBelowBaseFt, deltaSigmaVPsf, sigmaFinalPsf, settlementIn].every((n) => Number.isFinite(n)) || settlementIn < 0) {
      throw new CalcRangeError();
    }
    totalSettlementIn += settlementIn;
    layers.push({
      name: layer.name,
      topDepthFt: layer.top_depth_ft,
      thicknessFt: layer.thickness_ft,
      zMidFt,
      zBelowBaseFt,
      sigmaV0Psf,
      pcPsf,
      ocr,
      deltaSigmaVPsf,
      sigmaFinalPsf,
      regime,
      settlementIn,
    });
  }

  const utilization = i.s_allow_in !== undefined ? totalSettlementIn / i.s_allow_in : null;
  if (!Number.isFinite(totalSettlementIn) || (utilization !== null && !Number.isFinite(utilization))) {
    throw new CalcRangeError();
  }

  return {
    stressMethod: i.stress_method,
    influenceDepthFt: i.influence_depth_ft ?? null,
    layers,
    totalSettlementIn,
    utilization,
  };
}

const REGIME_LABEL: Readonly<Record<ConsolidationRegime, string>> = {
  normally_consolidated: "NC (sigma_v0' = pc')",
  overconsolidated_below_pc: "OC below pc' (Cr only)",
  overconsolidated_crossing_pc: "OC crossing pc' (Cr + Cc)",
  below_influence_depth: "Below influence depth (0)",
};

type Output = CalcOutput<GeoConsolidationSettlementResult>;

export function runGeoConsolidationSettlement(i: z.output<typeof geoConsolidationSettlementInputSchema>): Output {
  const r = geoConsolidationSettlement(i);
  const stressCite = i.stress_method === "two_to_one" ? GEO_CONSOL_STRESS_2_1 : GEO_CONSOL_STRESS_BOUSSINESQ;
  const allLayerCites: CalcCitation[] = [];

  const values: CalcValueRow[] = [
    { key: "stress_method", label: "Vertical stress distribution method", value: i.stress_method === "two_to_one" ? "2:1 trapezoidal spread" : "Boussinesq center (Newmark)", unit: null, cite: [stressCite] },
  ];
  const steps: CalcStepRow[] = [];

  r.layers.forEach((layer, idx) => {
    const src = i.layers[idx];
    if (!src) return;
    const layerCites: CalcCitation[] = [
      GEO_CONSOL_TERZAGHI,
      stressCite,
      givenCite(`${layer.name} e0`, src.e0, "design_criteria"),
      givenCite(`${layer.name} Cc`, src.cc, "design_criteria"),
      ...(src.cr ? [givenCite(`${layer.name} Cr`, src.cr, "design_criteria")] : []),
      givenCite(`${layer.name} sigma_v0'`, src.sigma_v0_psf, "design_criteria"),
      ...(src.pc_psf ? [givenCite(`${layer.name} pc'`, src.pc_psf, "design_criteria")] : []),
      ...(src.ocr ? [givenCite(`${layer.name} OCR`, src.ocr, "design_criteria")] : []),
    ];
    allLayerCites.push(...layerCites.slice(2));
    const prefix = `layer_${idx + 1}`;
    values.push(
      { key: `${prefix}_z_mid`, label: `Layer ${idx + 1} (${layer.name}) midpoint depth z_mid`, value: roundTo(layer.zMidFt, 2), unit: "ft", cite: [stressCite] },
      { key: `${prefix}_delta_sigma_v`, label: `Layer ${idx + 1} (${layer.name}) stress increase delta_sigma_v`, value: roundTo(layer.deltaSigmaVPsf, 2), unit: "psf", cite: [stressCite] },
      { key: `${prefix}_regime`, label: `Layer ${idx + 1} (${layer.name}) consolidation regime`, value: REGIME_LABEL[layer.regime], unit: null, cite: layerCites },
      { key: `${prefix}_settlement`, label: `Layer ${idx + 1} (${layer.name}) settlement s_${idx + 1}`, value: roundTo(layer.settlementIn, 4), unit: "in", cite: layerCites },
    );
    steps.push({
      label: `Layer ${idx + 1}: ${layer.name}`,
      detail:
        layer.regime === "below_influence_depth"
          ? `z_mid = ${roundTo(layer.zMidFt, 2)} ft (z = ${roundTo(layer.zBelowBaseFt, 2)} ft below base > influence depth ${i.influence_depth_ft} ft): delta_sigma_v = 0 psf, s_${idx + 1} = 0 in`
          : `z_mid = ${roundTo(layer.zMidFt, 2)} ft (z = ${roundTo(layer.zBelowBaseFt, 2)} ft below base): sigma_v0' = ${roundTo(layer.sigmaV0Psf, 2)} psf, pc' = ${roundTo(layer.pcPsf, 2)} psf (OCR = ${roundTo(layer.ocr, 3)}), delta_sigma_v = ${roundTo(layer.deltaSigmaVPsf, 2)} psf -> ${REGIME_LABEL[layer.regime]}, s_${idx + 1} = ${roundTo(layer.settlementIn, 4)} in`,
      cite: layerCites,
    });
  });

  values.push(
    { key: "total_settlement", label: "Total primary consolidation settlement S_c", value: roundTo(r.totalSettlementIn, 4), unit: "in", cite: [GEO_CONSOL_TERZAGHI, stressCite, ...allLayerCites] },
    {
      key: "utilization",
      label: "Consolidation settlement utilization S_c / s_allow",
      value: r.utilization !== null ? roundTo(r.utilization, 4) : null,
      unit: r.utilization !== null ? "ratio" : null,
      cite: [GEO_CONSOL_LIMIT],
    },
  );

  steps.push({
    label: "Total consolidation settlement",
    detail: `S_c = ${r.layers.map((l) => roundTo(l.settlementIn, 4)).join(" + ")} = ${roundTo(r.totalSettlementIn, 4)} in${r.utilization !== null ? `; utilization = ${roundTo(r.totalSettlementIn, 4)} / ${i.s_allow_in} = ${roundTo(r.utilization, 4)}` : ""}`,
    cite: [GEO_CONSOL_TERZAGHI, ...(r.utilization !== null ? [GEO_CONSOL_LIMIT] : [])],
  });

  const issues: CalcIssueRow[] = [];
  if (r.utilization === null) {
    issues.push(notChecked("Allowable settlement limit (s_allow_in) was not given, so consolidation settlement utilization was not checked. Give s_allow_in to compare S_c against a limit."));
  }
  const skipped = r.layers.filter((l) => l.regime === "below_influence_depth");
  if (skipped.length > 0) {
    issues.push({
      severity: "info",
      message: `${skipped.length} layer(s) (${skipped.map((l) => l.name).join(", ")}) lie below the specified influence depth (${i.influence_depth_ft} ft below footing base) and contribute 0 in.`,
      cite: [stressCite],
    });
  }
  issues.push({ severity: "info", message: "1D primary consolidation settlement only: immediate elastic settlement, secondary compression (creep), time rate of consolidation, Skempton-Bjerrum 3D correction and differential settlement are not checked here.", cite: [] });
  issues.push({ severity: "info", message: GEO_CONSOLIDATION_SETTLEMENT_INPUTS_NOTE, cite: [] });

  return { values, steps, issues, detail: r };
}

const EX_SRC = "Synthetic lab consolidation values for the example (use the project's geotechnical report)";
export const GEO_CONSOLIDATION_SETTLEMENT_EXAMPLE: GeoConsolidationSettlementInput = {
  b_ft: 8,
  l_ft: 12,
  df_ft: 4,
  delta_q_psf: 2500,
  stress_method: "two_to_one",
  s_allow_in: 4.0,
  layers: [
    {
      name: "Upper OC clay",
      top_depth_ft: 6,
      thickness_ft: 8,
      e0: { value: 0.9, source: EX_SRC },
      cc: { value: 0.3, source: EX_SRC },
      cr: { value: 0.06, source: EX_SRC },
      sigma_v0_psf: { value: 1000, source: EX_SRC },
      pc_psf: { value: 1500, source: EX_SRC },
    },
    {
      name: "Lower NC clay",
      top_depth_ft: 14,
      thickness_ft: 10,
      e0: { value: 0.8, source: EX_SRC },
      cc: { value: 0.25, source: EX_SRC },
      sigma_v0_psf: { value: 1600, source: EX_SRC },
      ocr: { value: 1.0, source: EX_SRC },
    },
  ],
};

export const GEO_CONSOLIDATION_SETTLEMENT_CALC = defineCalc({
  id: GEO_CONSOLIDATION_SETTLEMENT_CALC_ID,
  version: GEO_CONSOLIDATION_SETTLEMENT_CALC_VERSION,
  domain: "struct",
  title: "Primary consolidation settlement of layered clay (1D Terzaghi)",
  summary: "1D primary consolidation settlement S_c across compressible clay layers beneath a rectangular footing, with 2:1 trapezoidal or Boussinesq center stress distribution and explicit NC, OC-below-pc' and OC-crossing-pc' regimes. Every soil parameter is an input with its source; none are built in.",
  codeFamily: null,
  needsModel: false,
  input: geoConsolidationSettlementInputSchema,
  example: GEO_CONSOLIDATION_SETTLEMENT_EXAMPLE,
  references: GEO_CONSOLIDATION_SETTLEMENT_REFERENCES,
  run: (input) => runGeoConsolidationSettlement(input),
});
