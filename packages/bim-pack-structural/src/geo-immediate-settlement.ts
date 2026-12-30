// SPDX-License-Identifier: Apache-2.0
import { defineCalc, type CalcOutput } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import { CalcRangeError, givenCite, notChecked, roundTo, sourced, type CalcCitation, type CalcIssueRow, type CalcStepRow, type CalcValueRow } from "./calc-inputs";
import { GEO_IMMEDIATE_SETTLEMENT_CALC_ID, GEO_IMMEDIATE_SETTLEMENT_CALC_VERSION } from "./geo-calcs-id";
import { GEO_IMMEDIATE_SETTLEMENT_REFERENCES } from "./geo-calcs-references";

/**
 * `struct.geo_immediate_settlement`: immediate (elastic) settlement of a
 * rectangular footing on a semi-infinite elastic half-space (#2318):
 *
 *   S_e = (delta_q · B · (1 - nu^2) / E_s) · I_s · I_f
 *
 * Soil modulus E_s, Poisson's ratio nu, and any explicitly supplied influence
 * factor I_s or depth factor I_f are given as `{ value, source }`. When I_s is
 * not supplied directly, it is computed analytically for a flexible center,
 * flexible corner, flexible average (Timoshenko & Goodier 1951 / Steinbrenner
 * 1934 / Giroud 1968) or rigid footing (0.93 · I_s,avg, Bowles Table 5-2).
 * Omitting `s_allow_in` returns `utilization: null` with a "Not checked" warning.
 */

export { GEO_IMMEDIATE_SETTLEMENT_CALC_ID, GEO_IMMEDIATE_SETTLEMENT_CALC_VERSION } from "./geo-calcs-id";

const methodCite = (code: string, clause: string, detail: string): CalcCitation => ({
  source: "method",
  code,
  edition: null,
  clause,
  detail,
  text: `${code} (${clause}): ${detail}`,
});

export const GEO_IMMED_EQUATION = methodCite("Timoshenko & Goodier (1951) / Bowles, Foundation Analysis and Design", "Elastic half-space settlement", "S_e = delta_q·B·(1 - nu^2)/E_s · I_s · I_f");
export const GEO_IMMED_IS_FLEX_CORNER = methodCite("Timoshenko & Goodier (1951) / Steinbrenner (1934)", "Influence factor, flexible corner", "I_s = (1/pi)·[ln(sqrt(1 + m^2) + m) + m·ln((sqrt(1 + m^2) + 1)/m)], m = L/B");
export const GEO_IMMED_IS_FLEX_CENTER = methodCite("Timoshenko & Goodier (1951) / Steinbrenner (1934)", "Influence factor, flexible center", "I_s = 2·I_s,corner(L/B) for a uniformly loaded B x L rectangle");
export const GEO_IMMED_IS_FLEX_AVG = methodCite("Giroud (1968) / Bowles Table 5-2", "Influence factor, flexible average", "I_s,avg = I_s,center(m) - (2/(3·pi·m))·((1 + m^2)^(3/2) - 1 - m^3)");
export const GEO_IMMED_IS_RIGID = methodCite("Bowles, Foundation Analysis and Design Table 5-2 / NAVFAC DM-7.1", "Influence factor, rigid rectangular footing", "Approximation: I_s,rigid = 0.93 · I_s,avg(L/B)");
export const GEO_IMMED_IF_SURFACE = methodCite("Elastic half-space surface assumption", "Embedment depth factor If", "I_f = 1.0 when no Fox (1948) embedment factor is supplied");
export const GEO_IMMED_LIMIT = methodCite("Serviceability check", "Immediate settlement utilization", "utilization = S_e / s_allow");

export const GEO_IMMEDIATE_SETTLEMENT_INPUTS_NOTE =
  "Inputs taken as given: elastic modulus E_s, Poisson's ratio nu, and any supplied influence factor I_s or depth factor I_f come from the project's geotechnical report or reference charts; no soil modulus or Poisson's ratio is built in. Check each against its source, and compare the result with a hand calculation from the same inputs.";

export type FootingRigidity = "flexible_center" | "flexible_corner" | "flexible_average" | "rigid";

export const geoImmediateSettlementInputSchema = z
  .object({
    /** Footing width B, ft. */
    b_ft: z.number().finite().positive().max(500),
    /** Footing length L (L >= B), ft. */
    l_ft: z.number().finite().positive().max(2000),
    /** Net applied bearing pressure delta_q, psf. */
    delta_q_psf: z.number().finite().positive().max(1e7),
    /** Soil elastic (Young's) modulus E_s, ksf. */
    es_ksf: sourced(z.number().finite().positive().max(1e6)),
    /** Soil Poisson's ratio nu (0 <= nu <= 0.5). */
    nu: sourced(z.number().finite().min(0).max(0.5)),
    /** Footing rigidity and evaluation location used when is_factor is not given directly. */
    footing_rigidity: z.enum(["flexible_center", "flexible_corner", "flexible_average", "rigid"]).default("flexible_center"),
    /** Optional explicit shape/rigidity influence factor I_s (overrides footing_rigidity formula when given). */
    is_factor: sourced(z.number().finite().positive().max(10)).optional(),
    /** Optional Fox (1948) embedment depth factor I_f (0 < I_f <= 1). Defaults to 1.0 (unreduced surface) if omitted. */
    if_factor: sourced(z.number().finite().positive().max(1)).optional(),
    /** Optional allowable immediate settlement limit, in. Omit to leave utilization unchecked. */
    s_allow_in: z.number().finite().positive().max(100).optional(),
  })
  .strict()
  .refine((i) => i.l_ft >= i.b_ft, { message: "Footing length l_ft must be at least width b_ft", path: ["l_ft"] });

export type GeoImmediateSettlementInput = z.input<typeof geoImmediateSettlementInputSchema>;

export interface GeoImmediateSettlementResult {
  readonly aspectRatio: number;
  readonly isFactor: number;
  readonly isBasis: "given" | FootingRigidity;
  readonly ifFactor: number;
  readonly ifBasis: "given" | "surface_default";
  readonly settlementIn: number;
  readonly utilization: number | null;
}

/** Exact Timoshenko & Goodier / Steinbrenner / Giroud elastic influence factor I_s for aspect ratio m = L/B >= 1. */
export function elasticInfluenceFactor(aspectRatio: number, rigidity: FootingRigidity): number {
  const m = aspectRatio;
  const r = Math.sqrt(1 + m * m);
  const iCorner = (Math.log(r + m) + m * Math.log((r + 1) / m)) / Math.PI;
  if (rigidity === "flexible_corner") return iCorner;
  const iCenter = 2 * iCorner;
  if (rigidity === "flexible_center") return iCenter;
  const iAvg = iCenter - (2 / (3 * Math.PI * m)) * ((1 + m * m) ** 1.5 - 1 - m ** 3);
  if (rigidity === "flexible_average") return iAvg;
  return 0.93 * iAvg;
}

/** Pure arithmetic for elastic immediate settlement (US units: ft, psf, ksf, in). */
export function geoImmediateSettlement(i: z.output<typeof geoImmediateSettlementInputSchema>): GeoImmediateSettlementResult {
  const aspectRatio = i.l_ft / i.b_ft;
  const isFactor = i.is_factor !== undefined ? i.is_factor.value : elasticInfluenceFactor(aspectRatio, i.footing_rigidity);
  const isBasis: GeoImmediateSettlementResult["isBasis"] = i.is_factor !== undefined ? "given" : i.footing_rigidity;
  const ifFactor = i.if_factor !== undefined ? i.if_factor.value : 1.0;
  const ifBasis: GeoImmediateSettlementResult["ifBasis"] = i.if_factor !== undefined ? "given" : "surface_default";

  const bIn = i.b_ft * 12;
  const esPsf = i.es_ksf.value * 1000;
  const nu = i.nu.value;
  const settlementIn = ((i.delta_q_psf * bIn * (1 - nu * nu)) / esPsf) * isFactor * ifFactor;
  const utilization = i.s_allow_in !== undefined ? settlementIn / i.s_allow_in : null;

  if (![aspectRatio, isFactor, ifFactor, settlementIn].every((n) => Number.isFinite(n) && n > 0) || (utilization !== null && !Number.isFinite(utilization))) {
    throw new CalcRangeError();
  }

  return { aspectRatio, isFactor, isBasis, ifFactor, ifBasis, settlementIn, utilization };
}

const IS_CITE: Readonly<Record<FootingRigidity, CalcCitation>> = {
  flexible_center: GEO_IMMED_IS_FLEX_CENTER,
  flexible_corner: GEO_IMMED_IS_FLEX_CORNER,
  flexible_average: GEO_IMMED_IS_FLEX_AVG,
  rigid: GEO_IMMED_IS_RIGID,
};

const IS_LABEL: Readonly<Record<GeoImmediateSettlementResult["isBasis"], string>> = {
  given: "supplied directly with source",
  flexible_center: "flexible footing, center (Timoshenko & Goodier)",
  flexible_corner: "flexible footing, corner (Timoshenko & Goodier)",
  flexible_average: "flexible footing, average (Giroud 1968)",
  rigid: "rigid rectangular footing (approx. 0.93 x I_s,avg)",
};

type Output = CalcOutput<GeoImmediateSettlementResult>;

export function runGeoImmediateSettlement(i: z.output<typeof geoImmediateSettlementInputSchema>): Output {
  const r = geoImmediateSettlement(i);
  const given = {
    es: givenCite("E_s", i.es_ksf, "design_criteria"),
    nu: givenCite("nu", i.nu, "design_criteria"),
    ...(i.is_factor ? { is: givenCite("I_s", i.is_factor, "design_criteria") } : {}),
    ...(i.if_factor ? { if: givenCite("I_f", i.if_factor, "design_criteria") } : {}),
  };
  const isCite = given.is ? [given.is] : [IS_CITE[i.footing_rigidity]];
  const ifCite = given.if ? [given.if] : [GEO_IMMED_IF_SURFACE];

  const values: CalcValueRow[] = [
    { key: "aspect_ratio", label: "Footing aspect ratio L / B", value: roundTo(r.aspectRatio, 4), unit: "ratio", cite: [GEO_IMMED_EQUATION] },
    { key: "is_factor", label: "Influence factor I_s", value: roundTo(r.isFactor, 4), unit: "ratio", cite: isCite },
    { key: "is_basis", label: "Influence factor basis", value: IS_LABEL[r.isBasis], unit: null, cite: isCite },
    { key: "if_factor", label: "Embedment depth factor I_f", value: roundTo(r.ifFactor, 4), unit: "ratio", cite: ifCite },
    { key: "immediate_settlement", label: "Immediate elastic settlement S_e", value: roundTo(r.settlementIn, 4), unit: "in", cite: [GEO_IMMED_EQUATION, given.es, given.nu, ...isCite, ...ifCite] },
    {
      key: "utilization",
      label: "Immediate settlement utilization S_e / s_allow",
      value: r.utilization !== null ? roundTo(r.utilization, 4) : null,
      unit: r.utilization !== null ? "ratio" : null,
      cite: [GEO_IMMED_LIMIT],
    },
  ];

  const steps: CalcStepRow[] = [
    { label: "Influence factor I_s", detail: `L/B = ${i.l_ft}/${i.b_ft} = ${roundTo(r.aspectRatio, 4)}; I_s = ${roundTo(r.isFactor, 4)} (${IS_LABEL[r.isBasis]})`, cite: isCite },
    { label: "Depth factor I_f", detail: r.ifBasis === "given" ? `I_f = ${roundTo(r.ifFactor, 4)} (${i.if_factor?.source})` : "I_f = 1.0 (unreduced elastic half-space surface; no embedment factor given)", cite: ifCite },
    {
      label: "Immediate settlement S_e",
      detail: `S_e = (${i.delta_q_psf} psf x ${roundTo(i.b_ft * 12, 2)} in x (1 - ${i.nu.value}^2) / ${roundTo(i.es_ksf.value * 1000, 1)} psf) x ${roundTo(r.isFactor, 4)} x ${roundTo(r.ifFactor, 4)} = ${roundTo(r.settlementIn, 4)} in${r.utilization !== null ? `; utilization = ${roundTo(r.settlementIn, 4)} / ${i.s_allow_in} = ${roundTo(r.utilization, 4)}` : ""}`,
      cite: [GEO_IMMED_EQUATION, given.es, given.nu],
    },
  ];

  const issues: CalcIssueRow[] = [];
  if (r.utilization === null) {
    issues.push(notChecked("Allowable settlement limit (s_allow_in) was not given, so immediate settlement utilization was not checked. Give s_allow_in to compare S_e against a limit."));
  }
  if (r.ifBasis === "surface_default") {
    issues.push({ severity: "info", message: "Embedment depth factor I_f was not given; I_f = 1.0 (unreduced surface half-space) was used.", cite: [GEO_IMMED_IF_SURFACE] });
  }
  issues.push({ severity: "info", message: "Elastic immediate settlement on a uniform semi-infinite half-space only: finite rigid stratum depth (H/B), soil modulus increasing with depth, Schmertmann strain-influence method and primary consolidation are not checked here.", cite: [] });
  issues.push({ severity: "info", message: GEO_IMMEDIATE_SETTLEMENT_INPUTS_NOTE, cite: [] });

  return { values, steps, issues, detail: r };
}

const EX_SRC = "Synthetic elastic soil parameters for the example (use the project's geotechnical report)";
export const GEO_IMMEDIATE_SETTLEMENT_EXAMPLE: GeoImmediateSettlementInput = {
  b_ft: 6,
  l_ft: 12,
  delta_q_psf: 3000,
  es_ksf: { value: 300, source: EX_SRC },
  nu: { value: 0.3, source: EX_SRC },
  footing_rigidity: "flexible_center",
  s_allow_in: 1.25,
};

export const GEO_IMMEDIATE_SETTLEMENT_CALC = defineCalc({
  id: GEO_IMMEDIATE_SETTLEMENT_CALC_ID,
  version: GEO_IMMEDIATE_SETTLEMENT_CALC_VERSION,
  domain: "struct",
  title: "Immediate (elastic) settlement of a shallow footing",
  summary: "Elastic immediate settlement S_e = delta_q·B·(1 - nu^2)/E_s · I_s · I_f on a semi-infinite elastic half-space, with closed-form Timoshenko & Goodier / Steinbrenner / Giroud influence factors (or an explicit sourced I_s) and optional depth factor I_f. Soil modulus and Poisson's ratio are inputs with their sources; none are built in.",
  codeFamily: null,
  needsModel: false,
  input: geoImmediateSettlementInputSchema,
  example: GEO_IMMEDIATE_SETTLEMENT_EXAMPLE,
  references: GEO_IMMEDIATE_SETTLEMENT_REFERENCES,
  run: (input) => runGeoImmediateSettlement(input),
});
