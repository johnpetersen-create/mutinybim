// SPDX-License-Identifier: Apache-2.0
import { defineCalc, type CalcOutput } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import { CalcRangeError, givenCite, notChecked, roundTo, sourced, type CalcCitation, type CalcIssueRow, type CalcStepRow, type CalcValueRow } from "./calc-inputs";
import { GEO_BEARING_CAPACITY_CALC_ID, GEO_BEARING_CAPACITY_CALC_VERSION } from "./geo-calcs-id";
import { GEO_BEARING_CAPACITY_REFERENCES } from "./geo-calcs-references";

/**
 * `struct.geo_bearing_capacity_general`: Meyerhof / Hansen / Vesic general
 * bearing capacity equation for shallow rectangular footings (#2318):
 *
 *   q_u = c·Nc·sc·dc·ic + q·Nq·sq·dq·iq + 0.5·gamma_eff·B'·Ngamma·sgamma·dgamma·igamma
 *
 * No soil property, groundwater depth or factor of safety is built in: each
 * comes in as `{ value, source }` and its source is cited back in the result.
 * Omitting optional `q_applied_psf` returns `utilization: null` with a
 * "Not checked" warning, never zero.
 */

export { GEO_BEARING_CAPACITY_CALC_ID, GEO_BEARING_CAPACITY_CALC_VERSION } from "./geo-calcs-id";

/** Standard unit weight of fresh water in US customary units, pcf. */
export const WATER_UNIT_WEIGHT_PCF = 62.4;

const methodCite = (code: string, clause: string, detail: string): CalcCitation => ({
  source: "method",
  code,
  edition: null,
  clause,
  detail,
  text: `${code} (${clause}): ${detail}`,
});

export const GEO_BC_EQUATION = methodCite("Vesic (1973) / Meyerhof (1963)", "General bearing capacity", "q_u = c·Nc·sc·dc·ic + q·Nq·sq·dq·iq + 0.5·gamma_eff·B'·Ngamma·sgamma·dgamma·igamma");
export const GEO_BC_FACTORS_VESIC = methodCite("Prandtl (1921) / Reissner (1924) / Vesic (1973)", "Bearing capacity factors", "Nq = exp(pi·tan(phi))·tan^2(45° + phi/2), Nc = (Nq - 1)·cot(phi) (2 + pi at phi = 0), Ngamma = 2·(Nq + 1)·tan(phi)");
export const GEO_BC_FACTORS_MEYERHOF = methodCite("Prandtl (1921) / Reissner (1924) / Meyerhof (1963)", "Bearing capacity factors", "Nq = exp(pi·tan(phi))·tan^2(45° + phi/2), Nc = (Nq - 1)·cot(phi) (2 + pi at phi = 0), Ngamma = (Nq - 1)·tan(1.4·phi)");
export const GEO_BC_SHAPE_VESIC = methodCite("De Beer (1970) / Vesic (1973)", "Shape factors", "sc = 1 + (B'/L')·(Nq/Nc), sq = 1 + (B'/L')·tan(phi), sgamma = 1 - 0.4·(B'/L')");
export const GEO_BC_SHAPE_MEYERHOF = methodCite("Meyerhof (1963)", "Shape factors", "sc = 1 + 0.2·Kp·(B'/L'); sq = sgamma = 1 + 0.1·Kp·(B'/L') for phi > 10° (1.0 otherwise)");
export const GEO_BC_DEPTH_VESIC = methodCite("Hansen (1970) / Vesic (1973)", "Depth factors", "dc = 1 + 0.4·k, dq = 1 + 2·tan(phi)·(1 - sin(phi))^2·k, dgamma = 1.0, k = Df/B (or atan(Df/B) rad for Df/B > 1)");
export const GEO_BC_DEPTH_MEYERHOF = methodCite("Meyerhof (1963)", "Depth factors", "dc = 1 + 0.2·sqrt(Kp)·(Df/B); dq = dgamma = 1 + 0.1·sqrt(Kp)·(Df/B) for phi > 10° (1.0 otherwise)");
export const GEO_BC_INCLINATION = methodCite("Meyerhof (1963)", "Load inclination factors", "ic = iq = (1 - beta°/90°)^2; igamma = max(0, 1 - beta°/phi°)^2 for phi > 0 (1.0 when beta = 0 or phi = 0)");
export const GEO_BC_WATER_TABLE = methodCite("Das, Principles of Foundation Engineering", "Water table modification", "gamma_w = 62.4 pcf; undrained (phi = 0) uses total q = gamma_above·Df; drained q = gamma_above·Df - gamma_w·max(0, Df - zw); gamma_eff = gamma_below - gamma_w (zw <= Df), interpolated over Df < zw < Df + B', or gamma_below (zw >= Df + B')");
export const GEO_BC_ECCENTRICITY = methodCite("Meyerhof (1953)", "Effective area method", "B' and L' are the smaller and larger of B - 2·eB and L - 2·eL");
export const GEO_BC_ALLOWABLE = methodCite("Allowable stress design", "Bearing capacity safety factor", "q_allow = q_u / FS (gross); q_net_allow = (q_u - q) / FS (net)");

export const GEO_BEARING_CAPACITY_INPUTS_NOTE =
  "Inputs taken as given: cohesion c, friction angle phi, soil unit weights, groundwater depth (when given) and factor of safety FS come from the project's geotechnical report or criteria; none are built in. Check each against its source, and compare the result with a hand calculation from the same inputs.";

export type BearingCapacityMethod = "vesic" | "meyerhof";

export const geoBearingCapacityInputSchema = z
  .object({
    /** Footing width B (least lateral dimension), ft. */
    b_ft: z.number().finite().positive().max(500),
    /** Footing length L (L >= B), ft. */
    l_ft: z.number().finite().positive().max(2000),
    /** Embedment depth Df from ground surface to footing base, ft. */
    df_ft: z.number().finite().min(0).max(200),
    /** Soil cohesion c, psf. */
    c_psf: sourced(z.number().finite().min(0).max(1e6)),
    /** Soil internal friction angle phi, degrees (0 for undrained clay). */
    phi_deg: sourced(z.number().finite().min(0).max(50)),
    /** Total (moist or saturated) soil unit weight above footing base, pcf. */
    gamma_above_pcf: sourced(z.number().finite().positive().max(250)),
    /** Total (moist or saturated) soil unit weight below footing base, pcf. */
    gamma_below_pcf: sourced(z.number().finite().positive().max(250)),
    /** Depth of groundwater table below ground surface zw, ft. Omit if deep/dry (no buoyancy reduction). */
    zw_ft: sourced(z.number().finite().min(0).max(1000)).optional(),
    /** Factor of safety FS applied to ultimate bearing capacity. */
    fs: sourced(z.number().finite().min(1).max(20)),
    /** Applied gross bearing pressure q_applied, psf. Optional; omit to leave utilization unchecked. */
    q_applied_psf: z.number().finite().positive().max(1e7).optional(),
    /** Bearing capacity, shape and depth factor formulation: "vesic" (default) or "meyerhof". */
    method: z.enum(["vesic", "meyerhof"]).default("vesic"),
    /** Load eccentricity parallel to width B, ft (optional, default 0). */
    e_b_ft: z.number().finite().min(0).max(250).default(0),
    /** Load eccentricity parallel to length L, ft (optional, default 0). */
    e_l_ft: z.number().finite().min(0).max(1000).default(0),
    /** Load inclination angle from vertical beta, degrees (optional, default 0). */
    beta_deg: z.number().finite().min(0).max(89).default(0),
  })
  .strict()
  .refine((i) => i.l_ft >= i.b_ft, { message: "Footing length l_ft must be at least width b_ft (B is the smaller dimension)", path: ["l_ft"] })
  .refine((i) => i.b_ft - 2 * i.e_b_ft > 0, { message: "Eccentricity e_b_ft must be less than b_ft / 2 so effective width B' > 0", path: ["e_b_ft"] })
  .refine((i) => i.l_ft - 2 * i.e_l_ft > 0, { message: "Eccentricity e_l_ft must be less than l_ft / 2 so effective length L' > 0", path: ["e_l_ft"] })
  .refine((i) => i.zw_ft === undefined || i.zw_ft.value >= i.df_ft || i.gamma_above_pcf.value > WATER_UNIT_WEIGHT_PCF, {
    message: `When groundwater is above the footing base (zw_ft < df_ft), gamma_above_pcf must exceed water unit weight (${WATER_UNIT_WEIGHT_PCF} pcf)`,
    path: ["gamma_above_pcf"],
  })
  .refine(
    (i) => {
      if (i.zw_ft === undefined) return true;
      const bEff = Math.min(i.b_ft - 2 * i.e_b_ft, i.l_ft - 2 * i.e_l_ft);
      return i.zw_ft.value >= i.df_ft + bEff || i.gamma_below_pcf.value > WATER_UNIT_WEIGHT_PCF;
    },
    {
      message: `When groundwater is within Df + B' of the surface, gamma_below_pcf must exceed water unit weight (${WATER_UNIT_WEIGHT_PCF} pcf)`,
      path: ["gamma_below_pcf"],
    },
  );

export type GeoBearingCapacityInput = z.input<typeof geoBearingCapacityInputSchema>;

export interface GeoBearingCapacityResult {
  readonly method: BearingCapacityMethod;
  readonly bEffFt: number;
  readonly lEffFt: number;
  readonly nc: number;
  readonly nq: number;
  readonly ngamma: number;
  readonly sc: number;
  readonly sq: number;
  readonly sgamma: number;
  readonly dc: number;
  readonly dq: number;
  readonly dgamma: number;
  readonly ic: number;
  readonly iq: number;
  readonly igamma: number;
  readonly waterTableCase: "not_given" | "above_or_at_base" | "within_b_below_base" | "below_influence";
  readonly qOverburdenPsf: number;
  readonly gammaEffPcf: number;
  readonly cohesionTermPsf: number;
  readonly overburdenTermPsf: number;
  readonly unitWeightTermPsf: number;
  readonly qUltPsf: number;
  readonly qAllowPsf: number;
  readonly qNetUltPsf: number;
  readonly qNetAllowPsf: number;
  readonly utilization: number | null;
}

/** Pure arithmetic for general shallow-footing bearing capacity (US units: ft, psf, pcf, deg). */
export function geoBearingCapacity(i: z.output<typeof geoBearingCapacityInputSchema>): GeoBearingCapacityResult {
  const bPrimeRaw = i.b_ft - 2 * i.e_b_ft;
  const lPrimeRaw = i.l_ft - 2 * i.e_l_ft;
  const bEffFt = Math.min(bPrimeRaw, lPrimeRaw);
  const lEffFt = Math.max(bPrimeRaw, lPrimeRaw);
  const bOverL = bEffFt / lEffFt;

  const phiDeg = i.phi_deg.value;
  const phiRad = (phiDeg * Math.PI) / 180;
  const tanPhi = Math.tan(phiRad);
  const sinPhi = Math.sin(phiRad);
  const kp = Math.tan(Math.PI / 4 + phiRad / 2) ** 2;

  let nq: number;
  let nc: number;
  let ngamma: number;
  if (tanPhi === 0) {
    nq = 1;
    nc = 2 + Math.PI;
    ngamma = 0;
  } else {
    // log(Kp) = 2 asinh(tan(phi)). Avoid loss of significance in Nc near zero.
    const nqMinusOne = Math.expm1(Math.PI * tanPhi + 2 * Math.asinh(tanPhi));
    nq = 1 + nqMinusOne;
    nc = nqMinusOne / tanPhi;
    ngamma = i.method === "vesic" ? 2 * (nq + 1) * tanPhi : nqMinusOne * Math.tan(1.4 * phiRad);
  }

  let sc: number;
  let sq: number;
  let sgamma: number;
  let dc: number;
  let dq: number;
  let dgamma: number;
  const dfOverB = i.df_ft / i.b_ft;

  if (i.method === "vesic") {
    sc = 1 + bOverL * (nq / nc);
    sq = 1 + bOverL * tanPhi;
    sgamma = 1 - 0.4 * bOverL;
    const k = dfOverB <= 1 ? dfOverB : Math.atan(dfOverB);
    dc = 1 + 0.4 * k;
    dq = phiDeg === 0 ? 1 : 1 + 2 * tanPhi * (1 - sinPhi) ** 2 * k;
    dgamma = 1;
  } else {
    const sqrtKp = Math.sqrt(kp);
    sc = 1 + 0.2 * kp * bOverL;
    sq = phiDeg > 10 ? 1 + 0.1 * kp * bOverL : 1;
    sgamma = sq;
    dc = 1 + 0.2 * sqrtKp * dfOverB;
    dq = phiDeg > 10 ? 1 + 0.1 * sqrtKp * dfOverB : 1;
    dgamma = dq;
  }

  let ic = 1;
  let iq = 1;
  let igamma = 1;
  if (i.beta_deg > 0) {
    ic = (1 - i.beta_deg / 90) ** 2;
    iq = ic;
    igamma = phiDeg === 0 ? 1 : Math.max(0, 1 - i.beta_deg / phiDeg) ** 2;
  }

  let waterTableCase: GeoBearingCapacityResult["waterTableCase"];
  // Undrained clay uses total stress. Only drained analyses deduct pore pressure.
  const porePressurePsf = phiDeg > 0 && i.zw_ft ? WATER_UNIT_WEIGHT_PCF * Math.max(0, i.df_ft - i.zw_ft.value) : 0;
  const qOverburdenPsf = i.gamma_above_pcf.value * i.df_ft - porePressurePsf;
  let gammaEffPcf: number;
  if (i.zw_ft === undefined) {
    waterTableCase = "not_given";
    gammaEffPcf = i.gamma_below_pcf.value;
  } else {
    const zw = i.zw_ft.value;
    if (zw <= i.df_ft) {
      waterTableCase = "above_or_at_base";
      gammaEffPcf = i.gamma_below_pcf.value - WATER_UNIT_WEIGHT_PCF;
    } else if (zw < i.df_ft + bEffFt) {
      waterTableCase = "within_b_below_base";
      const d = zw - i.df_ft;
      gammaEffPcf = i.gamma_below_pcf.value - WATER_UNIT_WEIGHT_PCF * (1 - d / bEffFt);
    } else {
      waterTableCase = "below_influence";
      gammaEffPcf = i.gamma_below_pcf.value;
    }
  }

  const cohesionTermPsf = i.c_psf.value * nc * sc * dc * ic;
  const overburdenTermPsf = qOverburdenPsf * nq * sq * dq * iq;
  const unitWeightTermPsf = 0.5 * gammaEffPcf * bEffFt * ngamma * sgamma * dgamma * igamma;
  const qUltPsf = cohesionTermPsf + overburdenTermPsf + unitWeightTermPsf;
  const qAllowPsf = qUltPsf / i.fs.value;
  const qNetUltPsf = qUltPsf - qOverburdenPsf;
  const qNetAllowPsf = qNetUltPsf / i.fs.value;
  const utilization = i.q_applied_psf !== undefined ? i.q_applied_psf / qAllowPsf : null;

  const checkFinite = [bEffFt, lEffFt, nc, nq, ngamma, sc, sq, sgamma, dc, dq, dgamma, ic, iq, igamma, qOverburdenPsf, gammaEffPcf, qUltPsf, qAllowPsf, qNetUltPsf, qNetAllowPsf, ...(utilization !== null ? [utilization] : [])];
  if (!checkFinite.every((n) => Number.isFinite(n)) || qUltPsf < 0 || qAllowPsf < 0) throw new CalcRangeError();
  if (i.q_applied_psf !== undefined && qAllowPsf <= 0) throw new CalcRangeError();

  return {
    method: i.method,
    bEffFt,
    lEffFt,
    nc,
    nq,
    ngamma,
    sc,
    sq,
    sgamma,
    dc,
    dq,
    dgamma,
    ic,
    iq,
    igamma,
    waterTableCase,
    qOverburdenPsf,
    gammaEffPcf,
    cohesionTermPsf,
    overburdenTermPsf,
    unitWeightTermPsf,
    qUltPsf,
    qAllowPsf,
    qNetUltPsf,
    qNetAllowPsf,
    utilization,
  };
}

type Output = CalcOutput<GeoBearingCapacityResult>;

export function runGeoBearingCapacity(i: z.output<typeof geoBearingCapacityInputSchema>): Output {
  const r = geoBearingCapacity(i);
  const given = {
    c: givenCite("c", i.c_psf, "design_criteria"),
    phi: givenCite("phi", i.phi_deg, "design_criteria"),
    gammaAbove: givenCite("gamma_above", i.gamma_above_pcf, "design_criteria"),
    gammaBelow: givenCite("gamma_below", i.gamma_below_pcf, "design_criteria"),
    fs: givenCite("FS", i.fs, "design_criteria"),
    ...(i.zw_ft ? { zw: givenCite("zw", i.zw_ft, "design_criteria") } : {}),
  };
  const factorsCite = i.method === "vesic" ? GEO_BC_FACTORS_VESIC : GEO_BC_FACTORS_MEYERHOF;
  const shapeCite = i.method === "vesic" ? GEO_BC_SHAPE_VESIC : GEO_BC_SHAPE_MEYERHOF;
  const depthCite = i.method === "vesic" ? GEO_BC_DEPTH_VESIC : GEO_BC_DEPTH_MEYERHOF;
  const wtCites = given.zw ? [GEO_BC_WATER_TABLE, given.zw] : [GEO_BC_WATER_TABLE];
  const eccCites = i.e_b_ft > 0 || i.e_l_ft > 0 ? [GEO_BC_ECCENTRICITY] : [];

  const values: CalcValueRow[] = [
    { key: "nc", label: "Bearing capacity factor Nc", value: roundTo(r.nc, 4), unit: "ratio", cite: [factorsCite, given.phi] },
    { key: "nq", label: "Bearing capacity factor Nq", value: roundTo(r.nq, 4), unit: "ratio", cite: [factorsCite, given.phi] },
    { key: "ngamma", label: "Bearing capacity factor Ngamma", value: roundTo(r.ngamma, 4), unit: "ratio", cite: [factorsCite, given.phi] },
    { key: "sc", label: "Shape factor sc", value: roundTo(r.sc, 4), unit: "ratio", cite: [shapeCite, ...eccCites, given.phi] },
    { key: "sq", label: "Shape factor sq", value: roundTo(r.sq, 4), unit: "ratio", cite: [shapeCite, ...eccCites, given.phi] },
    { key: "sgamma", label: "Shape factor sgamma", value: roundTo(r.sgamma, 4), unit: "ratio", cite: [shapeCite, ...eccCites] },
    { key: "dc", label: "Depth factor dc", value: roundTo(r.dc, 4), unit: "ratio", cite: [depthCite, given.phi] },
    { key: "dq", label: "Depth factor dq", value: roundTo(r.dq, 4), unit: "ratio", cite: [depthCite, given.phi] },
    { key: "dgamma", label: "Depth factor dgamma", value: roundTo(r.dgamma, 4), unit: "ratio", cite: [depthCite, given.phi] },
    { key: "ic", label: "Inclination factor ic", value: roundTo(r.ic, 4), unit: "ratio", cite: [GEO_BC_INCLINATION] },
    { key: "iq", label: "Inclination factor iq", value: roundTo(r.iq, 4), unit: "ratio", cite: [GEO_BC_INCLINATION] },
    { key: "igamma", label: "Inclination factor igamma", value: roundTo(r.igamma, 4), unit: "ratio", cite: [GEO_BC_INCLINATION, given.phi] },
    { key: "q_overburden", label: i.phi_deg.value === 0 ? "Total overburden pressure at footing base q (undrained)" : "Effective overburden pressure at footing base q", value: roundTo(r.qOverburdenPsf, 2), unit: "psf", cite: [given.gammaAbove, ...wtCites] },
    { key: "gamma_eff", label: "Effective unit weight below footing gamma_eff", value: roundTo(r.gammaEffPcf, 2), unit: "lb/ft3", cite: [given.gammaBelow, ...wtCites] },
    { key: "q_ult", label: "Ultimate gross bearing capacity q_ult", value: roundTo(r.qUltPsf, 2), unit: "psf", cite: [GEO_BC_EQUATION, factorsCite, shapeCite, depthCite, given.c, given.phi, given.gammaAbove, given.gammaBelow, ...(given.zw ? [given.zw] : [])] },
    { key: "q_allow", label: "Allowable gross bearing capacity q_allow", value: roundTo(r.qAllowPsf, 2), unit: "psf", cite: [GEO_BC_ALLOWABLE, GEO_BC_EQUATION, given.fs] },
    { key: "q_net_allow", label: "Allowable net bearing capacity q_net_allow", value: roundTo(r.qNetAllowPsf, 2), unit: "psf", cite: [GEO_BC_ALLOWABLE, GEO_BC_EQUATION, given.fs] },
    {
      key: "utilization",
      label: "Gross bearing utilization q_applied / q_allow",
      value: r.utilization !== null ? roundTo(r.utilization, 4) : null,
      unit: r.utilization !== null ? "ratio" : null,
      cite: [GEO_BC_ALLOWABLE, given.fs],
    },
  ];

  const wtDetail =
    r.waterTableCase === "not_given"
      ? `No groundwater depth given; q = ${i.gamma_above_pcf.value} x ${i.df_ft} = ${roundTo(r.qOverburdenPsf, 2)} psf, gamma_eff = ${roundTo(r.gammaEffPcf, 2)} pcf`
      : r.waterTableCase === "above_or_at_base"
        ? `zw = ${i.zw_ft?.value} ft <= Df = ${i.df_ft} ft: q = ${roundTo(r.qOverburdenPsf, 2)} psf, gamma_eff = ${i.gamma_below_pcf.value} - ${WATER_UNIT_WEIGHT_PCF} = ${roundTo(r.gammaEffPcf, 2)} pcf`
        : r.waterTableCase === "within_b_below_base"
          ? `Df < zw = ${i.zw_ft?.value} ft < Df + B' (${roundTo(i.df_ft + r.bEffFt, 2)} ft): q = ${roundTo(r.qOverburdenPsf, 2)} psf, interpolated gamma_eff = ${roundTo(r.gammaEffPcf, 2)} pcf`
          : `zw = ${i.zw_ft?.value} ft >= Df + B' (${roundTo(i.df_ft + r.bEffFt, 2)} ft): no buoyancy reduction, q = ${roundTo(r.qOverburdenPsf, 2)} psf, gamma_eff = ${roundTo(r.gammaEffPcf, 2)} pcf`;

  const steps: CalcStepRow[] = [
    { label: "Effective dimensions", detail: `B' = ${roundTo(r.bEffFt, 4)} ft, L' = ${roundTo(r.lEffFt, 4)} ft (B = ${i.b_ft} ft, L = ${i.l_ft} ft, eB = ${i.e_b_ft} ft, eL = ${i.e_l_ft} ft)`, cite: eccCites.length > 0 ? eccCites : [GEO_BC_EQUATION] },
    { label: "Bearing capacity factors", detail: `Method ${i.method}, phi = ${i.phi_deg.value} deg: Nc = ${roundTo(r.nc, 4)}, Nq = ${roundTo(r.nq, 4)}, Ngamma = ${roundTo(r.ngamma, 4)}`, cite: [factorsCite, given.phi] },
    { label: "Shape, depth and inclination factors", detail: `sc = ${roundTo(r.sc, 4)}, sq = ${roundTo(r.sq, 4)}, sgamma = ${roundTo(r.sgamma, 4)}; dc = ${roundTo(r.dc, 4)}, dq = ${roundTo(r.dq, 4)}, dgamma = ${roundTo(r.dgamma, 4)}; ic = ${roundTo(r.ic, 4)}, iq = ${roundTo(r.iq, 4)}, igamma = ${roundTo(r.igamma, 4)}`, cite: [shapeCite, depthCite, GEO_BC_INCLINATION] },
    { label: "Overburden and groundwater", detail: wtDetail, cite: wtCites },
    { label: "Ultimate bearing capacity", detail: `q_ult = ${roundTo(r.cohesionTermPsf, 2)} (cohesion) + ${roundTo(r.overburdenTermPsf, 2)} (overburden) + ${roundTo(r.unitWeightTermPsf, 2)} (unit weight) = ${roundTo(r.qUltPsf, 2)} psf`, cite: [GEO_BC_EQUATION] },
    {
      label: "Allowable bearing capacity",
      detail: `q_allow = ${roundTo(r.qUltPsf, 2)} / ${i.fs.value} = ${roundTo(r.qAllowPsf, 2)} psf; q_net_allow = (${roundTo(r.qUltPsf, 2)} - ${roundTo(r.qOverburdenPsf, 2)}) / ${i.fs.value} = ${roundTo(r.qNetAllowPsf, 2)} psf${r.utilization !== null ? `; utilization = ${i.q_applied_psf} / ${roundTo(r.qAllowPsf, 2)} = ${roundTo(r.utilization, 4)}` : ""}`,
      cite: [GEO_BC_ALLOWABLE, given.fs],
    },
  ];

  const issues: CalcIssueRow[] = [];
  if (r.utilization === null) {
    issues.push(notChecked("Applied gross bearing pressure (q_applied_psf) was not given, so bearing utilization was not checked. Give q_applied_psf to compare demand against q_allow."));
  }
  if (i.zw_ft === undefined) {
    issues.push(notChecked("Groundwater depth (zw_ft) was not given; no water-table buoyancy reduction was applied to q or gamma_eff. Give zw_ft with its source if groundwater is within Df + B' of the ground surface."));
  }
  if (i.beta_deg > 0 && i.phi_deg.value > 0 && i.beta_deg >= i.phi_deg.value) {
    issues.push({ severity: "warning", message: `Load inclination beta (${i.beta_deg} deg) is at or above friction angle phi (${i.phi_deg.value} deg), giving igamma = 0; check base sliding separately.`, cite: [GEO_BC_INCLINATION] });
  }
  if (i.method === "meyerhof" && i.phi_deg.value > 0 && i.phi_deg.value <= 10) {
    issues.push({ severity: "info", message: "Meyerhof (1963) sets sq = sgamma = dq = dgamma = 1.0 for phi <= 10 deg.", cite: [GEO_BC_SHAPE_MEYERHOF, GEO_BC_DEPTH_MEYERHOF] });
  }
  issues.push({ severity: "info", message: "General shear bearing capacity for a shallow rectangular footing on homogeneous soil only: local/punching shear, layered soil punching, base sliding, overturning, seismic bearing reduction and settlement are not checked here.", cite: [] });
  issues.push({ severity: "info", message: GEO_BEARING_CAPACITY_INPUTS_NOTE, cite: [] });

  return { values, steps, issues, detail: r };
}

export const GEO_BEARING_CAPACITY_EXAMPLE: GeoBearingCapacityInput = {
  b_ft: 6,
  l_ft: 10,
  df_ft: 3,
  c_psf: { value: 0, source: "Synthetic cohesionless sand for the example (use the project's geotechnical report)" },
  phi_deg: { value: 30, source: "Synthetic friction angle for the example (use the project's geotechnical report)" },
  gamma_above_pcf: { value: 120, source: "Synthetic soil unit weight for the example (use the project's geotechnical report)" },
  gamma_below_pcf: { value: 120, source: "Synthetic soil unit weight for the example (use the project's geotechnical report)" },
  zw_ft: { value: 6, source: "Synthetic groundwater depth for the example (use the project's boring logs)" },
  fs: { value: 3.0, source: "Project foundation design criteria (example FS = 3.0)" },
  q_applied_psf: 3500,
  method: "vesic",
};

export const GEO_BEARING_CAPACITY_CALC = defineCalc({
  id: GEO_BEARING_CAPACITY_CALC_ID,
  version: GEO_BEARING_CAPACITY_CALC_VERSION,
  domain: "struct",
  title: "General bearing capacity of a shallow footing (Vesic / Meyerhof)",
  summary: "General bearing capacity equation (Vesic 1973 or Meyerhof 1963) with bearing capacity, shape, depth and load inclination factors, Meyerhof effective area for eccentricity, and groundwater buoyancy adjustment. Soil parameters, groundwater depth and FS are inputs with their sources; none are built in.",
  codeFamily: null,
  needsModel: false,
  input: geoBearingCapacityInputSchema,
  example: GEO_BEARING_CAPACITY_EXAMPLE,
  references: GEO_BEARING_CAPACITY_REFERENCES,
  run: (input) => runGeoBearingCapacity(input),
});
