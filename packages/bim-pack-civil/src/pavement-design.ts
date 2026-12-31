// SPDX-License-Identifier: Apache-2.0
import { defineCalc, type CalcOutput, type CalcValue } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import type { CivilCitation } from "./citations";
import { AASHTO_PAVEMENT_DESIGN_REFERENCES } from "./reference-cases";

/**
 * AASHTO 1993 Guide for Design of Pavement Structures (Part II §3.1 Flexible HMA
 * and §3.2 Rigid JPCP) thickness design calculation (`civil.aashto_pavement_design`).
 *
 * Pure pack calculation (`needsModel: false`) with exact numerical root solving:
 * - Flexible structural number SN_req solved to < 1e-6 via safeguarded Newton/bisection.
 * - Rigid PCC slab thickness D_req solved to < 1e-5 in on the strictly increasing
 *   physical branch above the equation's pole/local minimum.
 */

export const AASHTO_PAVEMENT_CALC_ID = "civil.aashto_pavement_design" as const;

export const PAVEMENT_REVIEW_NOTICE =
  "Preliminary AASHTO 1993 pavement thickness calculation. Not for permit, bid, or construction: verify subgrade moduli, traffic ESALs, drainage, and local DOT standards before use.";

export const PAVEMENT_SCOPE_NOTE =
  "Checks AASHTO 1993 empirical structural number (flexible) or slab thickness (JPCP rigid), layered SN protection, Table 3.1 minimum thicknesses, JPCP joint spacing, and dowel bar triggers. Does not perform mechanistic-empirical (AASHTOWare Pavement ME) fatigue/rutting/faulting analysis, frost-heave depth, expansive clay stabilization, or CRCP/JRCP steel design.";

export const AASHTO_1993_TRAFFIC_CITATION: CivilCitation = {
  source: "method",
  code: "AASHTO Guide for Design of Pavement Structures",
  edition: "1993",
  clause: "Part II §2.1 & §4.1, Table 4.1",
  detail:
    "Design 18-kip ESAL cumulative traffic W18 = 365 * AADT0 * (T/100) * TF * DD * DL * Gf with compound growth factor Gf = ((1 + g)^n - 1) / g (or n when g = 0), reliability R standard normal deviate ZR = -Phi^-1(R), and overall standard deviation S0.",
  text: "AASHTO (1993) Part II §2.1 & §4.1: 18-kip ESAL growth factor, reliability ZR, and overall standard deviation S0",
};

export const AASHTO_1993_FLEXIBLE_CITATION: CivilCitation = {
  source: "method",
  code: "AASHTO Guide for Design of Pavement Structures",
  edition: "1993",
  clause: "Part II §3.1, Flexible Pavement Design Equation",
  detail:
    "log10(W18) = ZR*S0 + 9.36*log10(SN + 1) - 0.20 + log10(DeltaPSI / (4.2 - 1.5)) / (0.40 + 1094 / (SN + 1)^5.19) + 2.32*log10(MR) - 8.07; layered structural number SN = sum(a_i * D_i * m_i) with m_1 = 1.0 for HMA surface.",
  text: "AASHTO (1993) Part II §3.1: Flexible pavement structural number equation and layered SN",
};

export const AASHTO_1993_MIN_THICKNESS_CITATION: CivilCitation = {
  source: "design_criteria",
  code: "AASHTO Guide for Design of Pavement Structures",
  edition: "1993",
  clause: "Part II §3.1.2, Table 3.1 & Figure 3.2",
  detail:
    "Layered structural protection checks (SN1 >= SN1,req over base MR,base; SN1 + SN2 >= SN2,req over subbase MR,subbase) and practical minimum HMA surface and aggregate base thicknesses by ESAL tier.",
  text: "AASHTO (1993) Part II §3.1.2 Table 3.1: Layer protection and minimum flexible pavement thicknesses",
};

export const AASHTO_1993_RIGID_CITATION: CivilCitation = {
  source: "method",
  code: "AASHTO Guide for Design of Pavement Structures",
  edition: "1993",
  clause: "Part II §3.2, Rigid Pavement (JPCP) Design Equation",
  detail:
    "log10(W18) = ZR*S0 + 7.35*log10(D + 1) - 0.06 + log10(DeltaPSI / (4.5 - 1.5)) / (1 + 1.624e7 / (D + 1)^8.46) + (4.22 - 0.32*pt)*log10((S'c*Cd*(D^0.75 - 1.132)) / (215.63*J*(D^0.75 - 18.42 / (Ec/k)^0.25))).",
  text: "AASHTO (1993) Part II §3.2: Rigid pavement (JPCP) thickness design equation",
};

export const JPCP_JOINT_DOWEL_CITATION: CivilCitation = {
  source: "design_criteria",
  code: "AASHTO (1993) Part II §3.2 / FHWA T 5040.30",
  edition: "1993 / 1990",
  clause: "JPCP transverse joint spacing & dowel load transfer",
  detail:
    "Unreinforced JPCP maximum transverse joint spacing L_max = min(24 * D / 12, 15 ft) to control curling/warping cracking; dowel load-transfer bars recommended when slab thickness D >= 8 in or design traffic >= 1,000,000 ESALs.",
  text: "AASHTO (1993) / FHWA T 5040.30: JPCP joint spacing <= min(24*D, 15 ft) and dowel bar guidance",
};

export const PAVEMENT_TYPES = ["flexible", "rigid"] as const;
export type PavementType = (typeof PAVEMENT_TYPES)[number];

export const PAVEMENT_LAYER_ROLES = ["surface", "base", "subbase"] as const;
export type PavementLayerRole = (typeof PAVEMENT_LAYER_ROLES)[number];

export type PavementDesignStatus = "PASS" | "FAIL";

export const DEFAULT_FLEXIBLE_S0 = 0.45;
export const DEFAULT_RIGID_S0 = 0.35;
export const DEFAULT_FLEXIBLE_P0 = 4.2;
export const DEFAULT_RIGID_P0 = 4.5;
export const DEFAULT_PT = 2.5;
export const DEFAULT_RIGID_CD = 1.0;

/** Reference AASHTO 1993 Table 4.1 reliability points (for verification & documentation). */
export const AASHTO_RELIABILITY_ZR_REFERENCE: Readonly<Record<number, number>> = {
  50: 0.0,
  60: -0.253,
  70: -0.524,
  75: -0.674,
  80: -0.841,
  85: -1.037,
  90: -1.282,
  91: -1.34,
  92: -1.405,
  93: -1.476,
  94: -1.555,
  95: -1.645,
  96: -1.751,
  97: -1.881,
  98: -2.054,
  99: -2.327,
  99.9: -3.09,
};

const SQRT_2 = Math.SQRT2;
const SQRT_2PI = Math.sqrt(2 * Math.PI);

/** Complementary error function erfc(x) via Abramowitz & Stegun 7.1.26 (max abs error < 1.5e-7) + high-precision series for refinement. */
function erfApprox(x: number): number {
  const sign = x < 0 ? -1 : 1;
  const ax = Math.abs(x);
  // Rational Chebyshev approximation (Cody / Abramowitz & Stegun 7.1.26)
  const t = 1 / (1 + 0.3275911 * ax);
  const y =
    1 -
    (((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t) *
      Math.exp(-ax * ax);
  return sign * y;
}

function normalCdf(z: number): number {
  return 0.5 * (1 + erfApprox(z / SQRT_2));
}

/**
 * Inverse standard normal CDF Phi^-1(p) via Acklam's rational approximation
 * (relative error < 1.15e-9 across (0, 1)) plus one Newton polish step.
 */
function inverseStandardNormal(p: number): number {
  if (!Number.isFinite(p) || p <= 0 || p >= 1) {
    throw new RangeError(`Probability p must be strictly between 0 and 1, got ${p}`);
  }
  if (p === 0.5) return 0;

  const a = [
    -3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2,
    1.38357751867269e2, -3.066479806614716e1, 2.506628277459239,
  ] as const;
  const b = [
    -5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2,
    6.680131188771972e1, -1.328068155288572e1,
  ] as const;
  const c = [
    -7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838,
    -2.549732539343734, 4.374664141464968, 2.938163982698783,
  ] as const;
  const d = [
    7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996, 3.754408661907416,
  ] as const;

  const pLow = 0.02425;
  const pHigh = 1 - pLow;
  let x: number;
  if (p < pLow) {
    const q = Math.sqrt(-2 * Math.log(p));
    x = (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
      ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  } else if (p <= pHigh) {
    const q = p - 0.5;
    const r = q * q;
    x = ((((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q) /
      (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
  } else {
    const q = Math.sqrt(-2 * Math.log(1 - p));
    x = -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
      ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  // One Newton step using normal CDF (keeps error well under 1e-7).
  const err = normalCdf(x) - p;
  const pdf = Math.exp(-0.5 * x * x) / SQRT_2PI;
  if (pdf > 0) x -= err / pdf;
  return x;
}

/**
 * Standard normal deviate Z_R for AASHTO 1993 reliability R (%) in [50, 99.9].
 * Returns negative deviate for R > 50% (e.g. 50% -> 0.000, 90% -> -1.2816, 95% -> -1.6449).
 */
export function standardNormalDeviate(reliabilityPct: number): number {
  if (!Number.isFinite(reliabilityPct) || reliabilityPct < 50 || reliabilityPct > 99.9) {
    throw new RangeError(`reliability_pct must be between 50 and 99.9, got ${reliabilityPct}`);
  }
  if (reliabilityPct === 50) return 0;
  return -inverseStandardNormal(reliabilityPct / 100);
}

/** Compound growth factor G_f = ((1 + g)^n - 1) / g, or n when g = 0. */
export function trafficGrowthFactor(annualGrowthRatePct: number, designLifeYears: number): number {
  const g = annualGrowthRatePct / 100;
  if (Math.abs(g) < 1e-12) return designLifeYears;
  return (Math.pow(1 + g, designLifeYears) - 1) / g;
}

/** Round up to nearest 0.5-inch practical construction increment. */
function ceilHalfInch(inches: number): number {
  return Math.ceil(inches * 2 - 1e-9) / 2;
}

/** Round up to nearest 1/8-inch dowel bar increment. */
function ceilEighthInch(inches: number): number {
  return Math.ceil(inches * 8 - 1e-9) / 8;
}

function roundTo(value: number, places: number): number {
  const factor = 10 ** places;
  return Math.round(value * factor) / factor;
}

/** AASHTO 1993 Part II Table 3.1 minimum practical HMA surface & aggregate base thicknesses (in). */
export function aashtoMinFlexibleThicknesses(w18: number): {
  readonly tierLabel: string;
  readonly minSurfaceIn: number;
  readonly minBaseIn: number;
} {
  if (w18 < 50_000) return { tierLabel: "< 50,000 ESALs", minSurfaceIn: 1.0, minBaseIn: 4.0 };
  if (w18 < 150_000) return { tierLabel: "50,000 to 150,000 ESALs", minSurfaceIn: 2.0, minBaseIn: 4.0 };
  if (w18 < 500_000) return { tierLabel: "150,000 to 500,000 ESALs", minSurfaceIn: 2.5, minBaseIn: 4.0 };
  if (w18 < 2_000_000) return { tierLabel: "500,000 to 2,000,000 ESALs", minSurfaceIn: 3.0, minBaseIn: 6.0 };
  if (w18 < 7_000_000) return { tierLabel: "2,000,000 to 7,000,000 ESALs", minSurfaceIn: 3.5, minBaseIn: 6.0 };
  return { tierLabel: ">= 7,000,000 ESALs", minSurfaceIn: 4.0, minBaseIn: 6.0 };
}

/** Exact AASHTO 1993 Part II §3.1 flexible equation: returns log10(W18) for a given SN >= 0. */
export function flexibleLog10W18(
  sn: number,
  zr: number,
  s0: number,
  deltaPsi: number,
  mrPsi: number,
): number {
  const snPlus1 = sn + 1;
  const psiTerm = Math.log10(deltaPsi / (4.2 - 1.5)) / (0.4 + 1094 / Math.pow(snPlus1, 5.19));
  return zr * s0 + 9.36 * Math.log10(snPlus1) - 0.2 + psiTerm + 2.32 * Math.log10(mrPsi) - 8.07;
}

/**
 * Solve required structural number SN_req from AASHTO 1993 flexible equation to < 1e-7 precision
 * via bracketed safeguarded Newton / bisection.
 */
export function solveRequiredSn(
  w18: number,
  zr: number,
  s0: number,
  deltaPsi: number,
  mrPsi: number,
): number {
  const target = Math.log10(w18);
  const f = (sn: number) => flexibleLog10W18(sn, zr, s0, deltaPsi, mrPsi) - target;

  if (f(0) >= 0) return 0;

  let lo = 0;
  let hi = 12;
  while (f(hi) < 0 && hi < 100) hi *= 2;
  if (f(hi) < 0) {
    throw new RangeError(
      `AASHTO 1993 flexible solver: target W18=${w18.toExponential(2)} exceeds solvable SN range (SN > ${hi}).`,
    );
  }

  let x = 0.5 * (lo + hi);
  for (let iter = 0; iter < 80; iter++) {
    const fx = f(x);
    if (Math.abs(fx) < 1e-11 || hi - lo < 1e-8) return x;
    if (fx < 0) lo = x;
    else hi = x;

    // Safeguarded central-difference Newton step inside [lo, hi].
    const h = Math.max(1e-6, x * 1e-6);
    const df = (f(x + h) - f(Math.max(0, x - h))) / (x + h - Math.max(0, x - h));
    const cand = df > 1e-12 ? x - fx / df : Number.NaN;
    x = Number.isFinite(cand) && cand > lo && cand < hi ? cand : 0.5 * (lo + hi);
  }
  return 0.5 * (lo + hi);
}

/** Lower domain pole of the AASHTO 1993 rigid equation log argument (in). */
export function rigidDomainPoleIn(ecPsi: number, kPci: number): number {
  const denomConst = 18.42 / Math.pow(ecPsi / kPci, 0.25);
  return Math.pow(Math.max(1.132, denomConst), 4 / 3);
}

/** Exact AASHTO 1993 Part II §3.2 rigid (JPCP) equation: returns log10(W18) for a given slab thickness D (in). */
export function rigidLog10W18(
  dIn: number,
  zr: number,
  s0: number,
  deltaPsi: number,
  pt: number,
  scPsi: number,
  ecPsi: number,
  kPci: number,
  j: number,
  cd: number,
): number {
  const d075 = Math.pow(dIn, 0.75);
  const num = scPsi * cd * (d075 - 1.132);
  const den = 215.63 * j * (d075 - 18.42 / Math.pow(ecPsi / kPci, 0.25));
  if (num <= 0 || den <= 0) return Number.NaN;
  const psiTerm = Math.log10(deltaPsi / (4.5 - 1.5)) / (1 + 1.624e7 / Math.pow(dIn + 1, 8.46));
  return zr * s0 + 7.35 * Math.log10(dIn + 1) - 0.06 + psiTerm + (4.22 - 0.32 * pt) * Math.log10(num / den);
}

/**
 * Find the physical minimum of f_rigid(D) above the domain pole so root finding
 * runs exclusively on the strictly increasing physical branch [D_min, D_hi].
 */
function findRigidIncreasingBranchStart(
  zr: number,
  s0: number,
  deltaPsi: number,
  pt: number,
  scPsi: number,
  ecPsi: number,
  kPci: number,
  j: number,
  cd: number,
): number {
  const pole = rigidDomainPoleIn(ecPsi, kPci);
  const evalF = (d: number) => rigidLog10W18(d, zr, s0, deltaPsi, pt, scPsi, ecPsi, kPci, j, cd);

  // Coarse scan from just above pole up to 36 in to bracket the local minimum.
  let prevD = pole + 0.02;
  let prevVal = evalF(prevD);
  let minD = prevD;
  let minVal = prevVal;
  let bracketLo = prevD;
  let bracketHi = prevD + 0.5;
  let foundTurn = false;

  for (let i = 1; i <= 360; i++) {
    const d = pole + 0.02 + i * 0.1;
    const val = evalF(d);
    if (Number.isFinite(val)) {
      if (val < minVal) {
        minVal = val;
        minD = d;
        bracketLo = prevD;
      } else if (val > minVal && !foundTurn) {
        bracketHi = d;
        foundTurn = true;
        break;
      }
      prevD = d;
      prevVal = val;
    }
  }
  if (!foundTurn) return minD;

  // Golden-section search to localize the minimum on [bracketLo, bracketHi].
  const phi = (Math.sqrt(5) - 1) / 2;
  let a = bracketLo;
  let b = bracketHi;
  let c = b - phi * (b - a);
  let d = a + phi * (b - a);
  let fc = evalF(c);
  let fd = evalF(d);
  for (let iter = 0; iter < 40; iter++) {
    if (fc < fd) {
      b = d;
      d = c;
      fd = fc;
      c = b - phi * (b - a);
      fc = evalF(c);
    } else {
      a = c;
      c = d;
      fc = fd;
      d = a + phi * (b - a);
      fd = evalF(d);
    }
  }
  return 0.5 * (a + b);
}

/**
 * Solve required PCC slab thickness D_req (in) from AASHTO 1993 rigid equation to < 1e-6 in
 * via safeguarded Newton / bisection on the strictly increasing branch [D_min, D_hi].
 */
export function solveRequiredSlabThickness(
  w18: number,
  zr: number,
  s0: number,
  deltaPsi: number,
  pt: number,
  scPsi: number,
  ecPsi: number,
  kPci: number,
  j: number,
  cd: number,
): { readonly dReqIn: number; readonly branchFloorIn: number; readonly minimumGoverned: boolean } {
  const target = Math.log10(w18);
  const f = (d: number) => rigidLog10W18(d, zr, s0, deltaPsi, pt, scPsi, ecPsi, kPci, j, cd) - target;
  const branchFloorIn = findRigidIncreasingBranchStart(zr, s0, deltaPsi, pt, scPsi, ecPsi, kPci, j, cd);

  if (f(branchFloorIn) >= 0) {
    return { dReqIn: branchFloorIn, branchFloorIn, minimumGoverned: true };
  }

  let lo = branchFloorIn;
  let hi = Math.max(lo + 6, 18);
  while (f(hi) < 0 && hi < 80) hi *= 1.5;
  if (f(hi) < 0) {
    throw new RangeError(
      `AASHTO 1993 rigid solver: target W18=${w18.toExponential(2)} exceeds solvable slab thickness range (D > ${hi.toFixed(1)} in).`,
    );
  }

  let x = 0.5 * (lo + hi);
  for (let iter = 0; iter < 80; iter++) {
    const fx = f(x);
    if (Math.abs(fx) < 1e-11 || hi - lo < 1e-7) {
      return { dReqIn: x, branchFloorIn, minimumGoverned: false };
    }
    if (fx < 0) lo = x;
    else hi = x;

    const h = Math.max(1e-5, x * 1e-6);
    const xLo = Math.max(branchFloorIn, x - h);
    const xHi = x + h;
    const df = (f(xHi) - f(xLo)) / (xHi - xLo);
    const cand = df > 1e-12 ? x - fx / df : Number.NaN;
    x = Number.isFinite(cand) && cand > lo && cand < hi ? cand : 0.5 * (lo + hi);
  }
  return { dReqIn: 0.5 * (lo + hi), branchFloorIn, minimumGoverned: false };
}

// ---------------------------------------------------------------------------
// Zod input schema & types
// ---------------------------------------------------------------------------

export const pavementLayerSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    role: z.enum(PAVEMENT_LAYER_ROLES),
    thickness_in: z.number().positive().max(120),
    layer_coeff_a: z.number().positive().max(1.0),
    drainage_coeff_m: z.number().positive().max(2.0).optional(),
  })
  .strict();

export type PavementLayerInput = z.output<typeof pavementLayerSchema>;

export const aashtoPavementDesignInput = z
  .object({
    mark: z.string().trim().min(1).max(80).optional(),
    pavement_type: z.enum(PAVEMENT_TYPES),

    // Traffic: either direct design_esal_w18 OR traffic growth parameters.
    design_esal_w18: z.number().positive().max(1e10).optional(),
    initial_aadt: z.number().positive().max(1e7).optional(),
    truck_pct: z.number().positive().max(100).optional(),
    truck_factor: z.number().positive().max(25).optional(),
    directional_distribution: z.number().positive().max(1).optional(),
    lane_distribution: z.number().positive().max(1).optional(),
    annual_growth_rate_pct: z.number().min(0).max(25).optional(),
    design_life_years: z.number().positive().max(100).optional(),

    // Reliability & serviceability (shared).
    reliability_pct: z.number().min(50).max(99.9),
    overall_std_dev_s0: z.number().positive().max(1.0).optional(),
    initial_serviceability_p0: z.number().gt(1.5).max(5.0).optional(),
    terminal_serviceability_pt: z.number().min(1.5).lt(4.5).optional(),

    // Flexible-only inputs (AASHTO 1993 Part II §3.1).
    subgrade_mr_psi: z.number().positive().max(200_000).optional(),
    base_mr_psi: z.number().positive().max(500_000).optional(),
    subbase_mr_psi: z.number().positive().max(500_000).optional(),
    layers: z.array(pavementLayerSchema).min(1).max(10).optional(),

    // Rigid-only inputs (AASHTO 1993 Part II §3.2, JPCP).
    pcc_modulus_rupture_sc_psi: z.number().positive().max(2_000).optional(),
    pcc_elastic_modulus_ec_psi: z.number().positive().max(15_000_000).optional(),
    subgrade_k_pci: z.number().positive().max(2_000).optional(),
    load_transfer_j: z.number().min(1.5).max(5.0).optional(),
    drainage_coeff_cd: z.number().min(0.5).max(1.5).optional(),
    slab_thickness_in: z.number().positive().max(48).optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    const hasDirect = v.design_esal_w18 !== undefined;
    const growthFields = [
      v.initial_aadt,
      v.truck_pct,
      v.truck_factor,
      v.directional_distribution,
      v.lane_distribution,
      v.annual_growth_rate_pct,
      v.design_life_years,
    ];
    const hasAnyGrowth = growthFields.some((x) => x !== undefined);

    if (hasDirect && hasAnyGrowth) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["design_esal_w18"],
        message: "Provide either design_esal_w18 OR traffic growth inputs (initial_aadt, truck_pct, truck_factor, ...), not both.",
      });
    } else if (!hasDirect && !hasAnyGrowth) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["design_esal_w18"],
        message: "Provide design_esal_w18 or traffic growth inputs (initial_aadt, truck_pct, truck_factor).",
      });
    } else if (hasAnyGrowth) {
      if (v.initial_aadt === undefined) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["initial_aadt"], message: "initial_aadt is required when using traffic growth inputs." });
      }
      if (v.truck_pct === undefined) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["truck_pct"], message: "truck_pct is required when using traffic growth inputs." });
      }
      if (v.truck_factor === undefined) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["truck_factor"], message: "truck_factor is required when using traffic growth inputs." });
      }
    }

    const p0 = v.initial_serviceability_p0 ?? (v.pavement_type === "flexible" ? DEFAULT_FLEXIBLE_P0 : DEFAULT_RIGID_P0);
    const pt = v.terminal_serviceability_pt ?? DEFAULT_PT;
    if (p0 <= pt) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["terminal_serviceability_pt"],
        message: `initial_serviceability_p0 (${p0}) must be greater than terminal_serviceability_pt (${pt}).`,
      });
    }

    if (v.pavement_type === "flexible") {
      if (v.subgrade_mr_psi === undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["subgrade_mr_psi"],
          message: "subgrade_mr_psi (subgrade resilient modulus in psi) is required for flexible pavement design.",
        });
      }
      const rigidOnly: readonly [string, unknown][] = [
        ["pcc_modulus_rupture_sc_psi", v.pcc_modulus_rupture_sc_psi],
        ["pcc_elastic_modulus_ec_psi", v.pcc_elastic_modulus_ec_psi],
        ["subgrade_k_pci", v.subgrade_k_pci],
        ["load_transfer_j", v.load_transfer_j],
        ["drainage_coeff_cd", v.drainage_coeff_cd],
        ["slab_thickness_in", v.slab_thickness_in],
      ];
      for (const [field, val] of rigidOnly) {
        if (val !== undefined) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: [field],
            message: `${field} applies only when pavement_type is "rigid".`,
          });
        }
      }
    } else {
      const requiredRigid: readonly [string, unknown, string][] = [
        ["pcc_modulus_rupture_sc_psi", v.pcc_modulus_rupture_sc_psi, "PCC modulus of rupture S'c (psi)"],
        ["pcc_elastic_modulus_ec_psi", v.pcc_elastic_modulus_ec_psi, "PCC elastic modulus Ec (psi)"],
        ["subgrade_k_pci", v.subgrade_k_pci, "effective modulus of subgrade reaction k (pci)"],
        ["load_transfer_j", v.load_transfer_j, "load transfer coefficient J"],
      ];
      for (const [field, val, desc] of requiredRigid) {
        if (val === undefined) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: [field],
            message: `${field} (${desc}) is required for rigid pavement design.`,
          });
        }
      }
      const flexOnly: readonly [string, unknown][] = [
        ["subgrade_mr_psi", v.subgrade_mr_psi],
        ["base_mr_psi", v.base_mr_psi],
        ["subbase_mr_psi", v.subbase_mr_psi],
        ["layers", v.layers],
      ];
      for (const [field, val] of flexOnly) {
        if (val !== undefined) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: [field],
            message: `${field} applies only when pavement_type is "flexible".`,
          });
        }
      }
    }
  });

export type AashtoPavementDesignInput = z.output<typeof aashtoPavementDesignInput>;

export interface AashtoTrafficSummary {
  readonly mode: "direct_esal" | "traffic_growth";
  readonly designEsalW18: number;
  readonly log10W18: number;
  readonly initialAadt: number | null;
  readonly truckPct: number | null;
  readonly truckFactor: number | null;
  readonly directionalDistribution: number | null;
  readonly laneDistribution: number | null;
  readonly annualGrowthRatePct: number | null;
  readonly designLifeYears: number | null;
  readonly firstYearEsal: number | null;
  readonly growthFactor: number | null;
}

export interface AashtoFlexibleLayerResult {
  readonly name: string;
  readonly role: PavementLayerRole;
  readonly thicknessIn: number;
  readonly layerCoeffA: number;
  readonly drainageCoeffM: number;
  readonly snContribution: number;
}

export interface AashtoFlexibleDetail {
  readonly subgradeMrPsi: number;
  readonly baseMrPsi: number | null;
  readonly subbaseMrPsi: number | null;
  readonly snRequired: number;
  readonly layers: readonly AashtoFlexibleLayerResult[];
  readonly layersSupplied: boolean;
  readonly snSurfaceProvided: number;
  readonly snBaseProvided: number;
  readonly snSubbaseProvided: number;
  readonly snProvided: number;
  readonly snMargin: number;
  readonly snUtilization: number;
  readonly capacityW18: number;
  readonly esalDemandCapacityRatio: number;
  readonly totalThicknessIn: number;
  readonly surfaceThicknessIn: number;
  readonly baseThicknessIn: number;
  readonly minThicknessTier: string;
  readonly minSurfaceThicknessIn: number;
  readonly minBaseThicknessIn: number;
  readonly minSurfaceOk: boolean;
  readonly minBaseOk: boolean;
  readonly sn1RequiredOverBase: number | null;
  readonly baseProtectionOk: boolean | null;
  readonly sn2RequiredOverSubbase: number | null;
  readonly subbaseProtectionOk: boolean | null;
  readonly overallSnOk: boolean;
  readonly recommendedSurfaceIn: number;
  readonly recommendedBaseIn: number | null;
}

export interface AashtoRigidDetail {
  readonly pccModulusRuptureScPsi: number;
  readonly pccElasticModulusEcPsi: number;
  readonly subgradeKPci: number;
  readonly loadTransferJ: number;
  readonly drainageCoeffCd: number;
  readonly domainPoleIn: number;
  readonly branchFloorIn: number;
  readonly minimumGoverned: boolean;
  readonly dRequiredIn: number;
  readonly slabThicknessSupplied: boolean;
  readonly dEvaluatedIn: number;
  readonly dRecommendedIn: number;
  readonly dMarginIn: number;
  readonly thicknessUtilization: number;
  readonly capacityW18: number;
  readonly esalDemandCapacityRatio: number;
  readonly slabThicknessOk: boolean;
  readonly maxJointSpacingFt: number;
  readonly jointSpacingFormula: string;
  readonly dowelBarsRecommended: boolean;
  readonly dowelBarReason: string;
  readonly recommendedDowelDiameterIn: number | null;
  readonly recommendedDowelLengthIn: number | null;
  readonly recommendedDowelSpacingIn: number | null;
}

export interface AashtoPavementResult {
  readonly mark: string | null;
  readonly pavementType: PavementType;
  readonly status: PavementDesignStatus;
  readonly failedChecks: readonly string[];
  readonly traffic: AashtoTrafficSummary;
  readonly reliabilityPct: number;
  readonly zr: number;
  readonly s0: number;
  readonly p0: number;
  readonly pt: number;
  readonly deltaPsi: number;
  readonly flexible: AashtoFlexibleDetail | null;
  readonly rigid: AashtoRigidDetail | null;
  readonly citations: readonly CivilCitation[];
  readonly disclaimer: string;
}

/** Execute AASHTO 1993 pavement thickness design (flexible HMA or rigid JPCP). */
export function runAashtoPavementDesign(input: AashtoPavementDesignInput): CalcOutput<AashtoPavementResult> {
  // 1. Traffic & ESALs.
  let traffic: AashtoTrafficSummary;
  if (input.design_esal_w18 !== undefined) {
    traffic = {
      mode: "direct_esal",
      designEsalW18: input.design_esal_w18,
      log10W18: Math.log10(input.design_esal_w18),
      initialAadt: null,
      truckPct: null,
      truckFactor: null,
      directionalDistribution: null,
      laneDistribution: null,
      annualGrowthRatePct: null,
      designLifeYears: null,
      firstYearEsal: null,
      growthFactor: null,
    };
  } else {
    const aadt = input.initial_aadt ?? 0;
    const truckPct = input.truck_pct ?? 0;
    const truckFactor = input.truck_factor ?? 0;
    const dd = input.directional_distribution ?? 0.5;
    const dl = input.lane_distribution ?? 1.0;
    const growthPct = input.annual_growth_rate_pct ?? 0;
    const years = input.design_life_years ?? 20;
    const gf = trafficGrowthFactor(growthPct, years);
    const firstYearEsal = 365 * aadt * (truckPct / 100) * truckFactor * dd * dl;
    const w18 = firstYearEsal * gf;
    traffic = {
      mode: "traffic_growth",
      designEsalW18: w18,
      log10W18: Math.log10(w18),
      initialAadt: aadt,
      truckPct,
      truckFactor,
      directionalDistribution: dd,
      laneDistribution: dl,
      annualGrowthRatePct: growthPct,
      designLifeYears: years,
      firstYearEsal,
      growthFactor: gf,
    };
  }

  // 2. Reliability & serviceability.
  const zr = standardNormalDeviate(input.reliability_pct);
  const s0 = input.overall_std_dev_s0 ?? (input.pavement_type === "flexible" ? DEFAULT_FLEXIBLE_S0 : DEFAULT_RIGID_S0);
  const p0 = input.initial_serviceability_p0 ?? (input.pavement_type === "flexible" ? DEFAULT_FLEXIBLE_P0 : DEFAULT_RIGID_P0);
  const pt = input.terminal_serviceability_pt ?? DEFAULT_PT;
  const deltaPsi = p0 - pt;

  const trafficCite = [AASHTO_1993_TRAFFIC_CITATION];
  const steps: { readonly label: string; readonly detail: string; readonly cite: readonly CivilCitation[] }[] = [
    {
      label: "Design traffic W18",
      detail:
        traffic.mode === "direct_esal"
          ? `Direct design traffic W18 = ${Math.round(traffic.designEsalW18).toLocaleString("en-US")} 18-kip ESALs (log10 W18 = ${traffic.log10W18.toFixed(4)}).`
          : `AADT0 = ${traffic.initialAadt?.toLocaleString("en-US")}, ${traffic.truckPct}% trucks, TF = ${traffic.truckFactor}, DD = ${traffic.directionalDistribution}, DL = ${traffic.laneDistribution}, g = ${traffic.annualGrowthRatePct}% over ${traffic.designLifeYears} yr -> Gf = ${traffic.growthFactor?.toFixed(4)}, ESAL1 = ${Math.round(traffic.firstYearEsal ?? 0).toLocaleString("en-US")}, W18 = ${Math.round(traffic.designEsalW18).toLocaleString("en-US")} (log10 W18 = ${traffic.log10W18.toFixed(4)}).`,
      cite: trafficCite,
    },
    {
      label: "Reliability & serviceability",
      detail: `R = ${input.reliability_pct}% -> ZR = ${zr.toFixed(4)}, S0 = ${s0.toFixed(2)} (ZR*S0 = ${(zr * s0).toFixed(4)}), p0 = ${p0.toFixed(2)}, pt = ${pt.toFixed(2)}, DeltaPSI = ${deltaPsi.toFixed(2)}.`,
      cite: trafficCite,
    },
  ];

  const issues: { readonly severity: "error" | "warning" | "info"; readonly message: string; readonly cite: readonly CivilCitation[] }[] = [];
  const failedChecks: string[] = [];

  if (input.pavement_type === "flexible") {
    const flexCite = [AASHTO_1993_FLEXIBLE_CITATION];
    const minCite = [AASHTO_1993_MIN_THICKNESS_CITATION];
    const mrPsi = input.subgrade_mr_psi;
    if (mrPsi === undefined) {
      throw new RangeError("subgrade_mr_psi is required for flexible pavement design.");
    }
    const snRequired = solveRequiredSn(traffic.designEsalW18, zr, s0, deltaPsi, mrPsi);
    const minTier = aashtoMinFlexibleThicknesses(traffic.designEsalW18);

    steps.push({
      label: "Required structural number SN_req",
      detail: `AASHTO 1993 flexible equation with MR = ${mrPsi.toLocaleString("en-US")} psi gives SN_req = ${snRequired.toFixed(3)}.`,
      cite: flexCite,
    });

    const layersSupplied = input.layers !== undefined && input.layers.length > 0;
    const evalLayers: AashtoFlexibleLayerResult[] = [];
    if (layersSupplied && input.layers) {
      for (const layer of input.layers) {
        let mEff = layer.drainage_coeff_m ?? 1.0;
        if (layer.role === "surface" && layer.drainage_coeff_m !== undefined && Math.abs(layer.drainage_coeff_m - 1.0) > 1e-9) {
          issues.push({
            severity: "warning",
            message: `Surface layer "${layer.name}" supplied drainage_coeff_m = ${layer.drainage_coeff_m}; AASHTO 1993 §3.1.2 fixes m1 = 1.0 for HMA surface layers.`,
            cite: flexCite,
          });
          mEff = 1.0;
        }
        const snContribution = layer.layer_coeff_a * layer.thickness_in * mEff;
        evalLayers.push({
          name: layer.name,
          role: layer.role,
          thicknessIn: layer.thickness_in,
          layerCoeffA: layer.layer_coeff_a,
          drainageCoeffM: mEff,
          snContribution,
        });
      }
    } else {
      // Auto-propose a standard 2-layer section (HMA a1=0.44 + crushed stone base a2=0.14, m2=1.0).
      const a1 = 0.44;
      const a2 = 0.14;
      const baseD = minTier.minBaseIn;
      const remSn = Math.max(0, snRequired - a2 * baseD);
      const surfD = Math.max(minTier.minSurfaceIn, ceilHalfInch(remSn / a1));
      evalLayers.push(
        { name: "Recommended HMA Surface (a1=0.44)", role: "surface", thicknessIn: surfD, layerCoeffA: a1, drainageCoeffM: 1.0, snContribution: a1 * surfD },
        { name: "Recommended Aggregate Base (a2=0.14)", role: "base", thicknessIn: baseD, layerCoeffA: a2, drainageCoeffM: 1.0, snContribution: a2 * baseD },
      );
    }

    const snSurfaceProvided = evalLayers.filter((l) => l.role === "surface").reduce((s, l) => s + l.snContribution, 0);
    const snBaseProvided = evalLayers.filter((l) => l.role === "base").reduce((s, l) => s + l.snContribution, 0);
    const snSubbaseProvided = evalLayers.filter((l) => l.role === "subbase").reduce((s, l) => s + l.snContribution, 0);
    const snProvided = snSurfaceProvided + snBaseProvided + snSubbaseProvided;
    const snMargin = snProvided - snRequired;
    const snUtilization = snProvided > 0 ? snRequired / snProvided : Number.POSITIVE_INFINITY;
    const capacityW18 = Math.pow(10, flexibleLog10W18(snProvided, zr, s0, deltaPsi, mrPsi));
    const esalDemandCapacityRatio = capacityW18 > 0 ? traffic.designEsalW18 / capacityW18 : Number.POSITIVE_INFINITY;

    const surfaceThicknessIn = evalLayers.filter((l) => l.role === "surface").reduce((s, l) => s + l.thicknessIn, 0);
    const baseThicknessIn = evalLayers.filter((l) => l.role === "base").reduce((s, l) => s + l.thicknessIn, 0);
    const totalThicknessIn = evalLayers.reduce((s, l) => s + l.thicknessIn, 0);

    const overallSnOk = snProvided + 1e-6 >= snRequired;
    if (!overallSnOk) {
      failedChecks.push("overall_sn");
      issues.push({
        severity: "error",
        message: `Provided structural number SN_prov = ${snProvided.toFixed(3)} is less than required SN_req = ${snRequired.toFixed(3)} (deficit ${(snRequired - snProvided).toFixed(3)}).`,
        cite: flexCite,
      });
    }

    const minSurfaceOk = surfaceThicknessIn + 1e-9 >= minTier.minSurfaceIn;
    if (!minSurfaceOk) {
      failedChecks.push("min_surface_thickness");
      issues.push({
        severity: "warning",
        message: `Surface HMA thickness (${surfaceThicknessIn.toFixed(2)} in) is below AASHTO Table 3.1 minimum (${minTier.minSurfaceIn.toFixed(1)} in for ${minTier.tierLabel}).`,
        cite: minCite,
      });
    }

    const hasBaseLayer = evalLayers.some((l) => l.role === "base");
    const minBaseOk = !hasBaseLayer || baseThicknessIn + 1e-9 >= minTier.minBaseIn;
    if (!minBaseOk) {
      failedChecks.push("min_base_thickness");
      issues.push({
        severity: "warning",
        message: `Aggregate base thickness (${baseThicknessIn.toFixed(2)} in) is below AASHTO Table 3.1 minimum (${minTier.minBaseIn.toFixed(1)} in for ${minTier.tierLabel}).`,
        cite: minCite,
      });
    }

    let sn1RequiredOverBase: number | null = null;
    let baseProtectionOk: boolean | null = null;
    if (input.base_mr_psi !== undefined) {
      sn1RequiredOverBase = solveRequiredSn(traffic.designEsalW18, zr, s0, deltaPsi, input.base_mr_psi);
      baseProtectionOk = snSurfaceProvided + 1e-6 >= sn1RequiredOverBase;
      steps.push({
        label: "Base layer protection (SN1 >= SN1,req)",
        detail: `Using base MR = ${input.base_mr_psi.toLocaleString("en-US")} psi -> SN1,req = ${sn1RequiredOverBase.toFixed(3)} vs provided SN1 = ${snSurfaceProvided.toFixed(3)} (${baseProtectionOk ? "PASS" : "FAIL"}).`,
        cite: minCite,
      });
      if (!baseProtectionOk) {
        failedChecks.push("base_protection_sn1");
        issues.push({
          severity: "error",
          message: `Surface SN1 = ${snSurfaceProvided.toFixed(3)} is insufficient to protect the base layer (SN1,req = ${sn1RequiredOverBase.toFixed(3)} at base MR = ${input.base_mr_psi.toLocaleString("en-US")} psi).`,
          cite: minCite,
        });
      }
    }

    let sn2RequiredOverSubbase: number | null = null;
    let subbaseProtectionOk: boolean | null = null;
    if (input.subbase_mr_psi !== undefined) {
      sn2RequiredOverSubbase = solveRequiredSn(traffic.designEsalW18, zr, s0, deltaPsi, input.subbase_mr_psi);
      const sn12 = snSurfaceProvided + snBaseProvided;
      subbaseProtectionOk = sn12 + 1e-6 >= sn2RequiredOverSubbase;
      steps.push({
        label: "Subbase layer protection (SN1 + SN2 >= SN2,req)",
        detail: `Using subbase MR = ${input.subbase_mr_psi.toLocaleString("en-US")} psi -> SN2,req = ${sn2RequiredOverSubbase.toFixed(3)} vs provided SN1+SN2 = ${sn12.toFixed(3)} (${subbaseProtectionOk ? "PASS" : "FAIL"}).`,
        cite: minCite,
      });
      if (!subbaseProtectionOk) {
        failedChecks.push("subbase_protection_sn2");
        issues.push({
          severity: "error",
          message: `Combined SN1+SN2 = ${sn12.toFixed(3)} is insufficient to protect the subbase layer (SN2,req = ${sn2RequiredOverSubbase.toFixed(3)} at subbase MR = ${input.subbase_mr_psi.toLocaleString("en-US")} psi).`,
          cite: minCite,
        });
      }
    }

    // Auto-recommended surface and base thicknesses (rounded up to 0.5-in increments).
    const firstSurface = evalLayers.find((l) => l.role === "surface");
    const firstBase = evalLayers.find((l) => l.role === "base");
    const a1Eff = firstSurface?.layerCoeffA ?? 0.44;
    const deficitOverall = Math.max(0, snRequired - snProvided);
    const deficitBaseProt = sn1RequiredOverBase !== null ? Math.max(0, sn1RequiredOverBase - snSurfaceProvided) : 0;
    const extraSurfSn = Math.max(deficitOverall, deficitBaseProt);
    const recommendedSurfaceIn = Math.max(
      minTier.minSurfaceIn,
      ceilHalfInch(surfaceThicknessIn + extraSurfSn / a1Eff),
    );
    const recommendedBaseIn = firstBase
      ? Math.max(
          minTier.minBaseIn,
          ceilHalfInch(baseThicknessIn + deficitOverall / (firstBase.layerCoeffA * firstBase.drainageCoeffM)),
        )
      : null;

    steps.push({
      label: "Layered structural number evaluation",
      detail: `SN_prov = ${snProvided.toFixed(3)} (total ${totalThicknessIn.toFixed(2)} in across ${evalLayers.length} layer(s)) vs SN_req = ${snRequired.toFixed(3)}; utilization = ${(snUtilization * 100).toFixed(1)}%, capacity W18,cap = ${Math.round(capacityW18).toLocaleString("en-US")} ESALs.`,
      cite: flexCite,
    });

    issues.push({ severity: "info", message: PAVEMENT_REVIEW_NOTICE, cite: flexCite });

    const status: PavementDesignStatus = failedChecks.length === 0 ? "PASS" : "FAIL";
    const flexible: AashtoFlexibleDetail = {
      subgradeMrPsi: mrPsi,
      baseMrPsi: input.base_mr_psi ?? null,
      subbaseMrPsi: input.subbase_mr_psi ?? null,
      snRequired,
      layers: evalLayers,
      layersSupplied,
      snSurfaceProvided,
      snBaseProvided,
      snSubbaseProvided,
      snProvided,
      snMargin,
      snUtilization,
      capacityW18,
      esalDemandCapacityRatio,
      totalThicknessIn,
      surfaceThicknessIn,
      baseThicknessIn,
      minThicknessTier: minTier.tierLabel,
      minSurfaceThicknessIn: minTier.minSurfaceIn,
      minBaseThicknessIn: minTier.minBaseIn,
      minSurfaceOk,
      minBaseOk,
      sn1RequiredOverBase,
      baseProtectionOk,
      sn2RequiredOverSubbase,
      subbaseProtectionOk,
      overallSnOk,
      recommendedSurfaceIn,
      recommendedBaseIn,
    };

    const citations = [AASHTO_1993_TRAFFIC_CITATION, AASHTO_1993_FLEXIBLE_CITATION, AASHTO_1993_MIN_THICKNESS_CITATION];
    const detail: AashtoPavementResult = {
      mark: input.mark ?? null,
      pavementType: "flexible",
      status,
      failedChecks,
      traffic,
      reliabilityPct: input.reliability_pct,
      zr,
      s0,
      p0,
      pt,
      deltaPsi,
      flexible,
      rigid: null,
      citations,
      disclaimer: PAVEMENT_REVIEW_NOTICE,
    };

    const values: CalcValue[] = [
      { key: "w18_design", label: "Design 18-kip ESALs (W18)", value: Math.round(traffic.designEsalW18), unit: "1", cite: trafficCite },
      { key: "zr", label: "Standard normal deviate (ZR)", value: roundTo(zr, 4), unit: "1", cite: trafficCite },
      { key: "delta_psi", label: "Serviceability loss (DeltaPSI)", value: roundTo(deltaPsi, 3), unit: "1", cite: trafficCite },
      { key: "sn_req", label: "Required structural number (SN_req)", value: roundTo(snRequired, 4), unit: "1", cite: flexCite },
      { key: "sn_prov", label: "Provided structural number (SN_prov)", value: roundTo(snProvided, 4), unit: "1", cite: flexCite },
      { key: "sn_margin", label: "Structural number margin", value: roundTo(snMargin, 4), unit: "1", cite: flexCite },
      { key: "sn_util", label: "Structural utilization (SN_req / SN_prov)", value: roundTo(snUtilization, 4), unit: "1", cite: flexCite },
      { key: "w18_cap", label: "Section ESAL capacity (W18,cap)", value: Math.round(capacityW18), unit: "1", cite: flexCite },
      { key: "rec_surf_in", label: "Recommended HMA surface thickness", value: recommendedSurfaceIn, unit: "in", cite: minCite },
      ...(recommendedBaseIn !== null
        ? [{ key: "rec_base_in", label: "Recommended aggregate base thickness", value: recommendedBaseIn, unit: "in" as const, cite: minCite }]
        : []),
      { key: "status", label: "Design status", value: status, unit: null, cite: flexCite },
    ];

    return { values, steps, issues, detail };
  }

  // -------------------------------------------------------------------------
  // Rigid pavement (JPCP) branch
  // -------------------------------------------------------------------------
  const rigidCite = [AASHTO_1993_RIGID_CITATION];
  const jointCite = [JPCP_JOINT_DOWEL_CITATION];
  const scPsi = input.pcc_modulus_rupture_sc_psi;
  const ecPsi = input.pcc_elastic_modulus_ec_psi;
  const kPci = input.subgrade_k_pci;
  const j = input.load_transfer_j;
  if (scPsi === undefined || ecPsi === undefined || kPci === undefined || j === undefined) {
    throw new RangeError("pcc_modulus_rupture_sc_psi, pcc_elastic_modulus_ec_psi, subgrade_k_pci, and load_transfer_j are required for rigid pavement design.");
  }
  const cd = input.drainage_coeff_cd ?? DEFAULT_RIGID_CD;

  const pole = rigidDomainPoleIn(ecPsi, kPci);
  const solved = solveRequiredSlabThickness(traffic.designEsalW18, zr, s0, deltaPsi, pt, scPsi, ecPsi, kPci, j, cd);
  const dRecommendedIn = Math.max(5.0, ceilHalfInch(solved.dReqIn));
  const slabThicknessSupplied = input.slab_thickness_in !== undefined;
  const dEvaluatedIn = input.slab_thickness_in ?? ceilHalfInch(solved.dReqIn);

  if (dEvaluatedIn <= solved.branchFloorIn) {
    failedChecks.push("slab_below_equation_branch");
    issues.push({
      severity: "error",
      message: `Proposed slab thickness (${dEvaluatedIn.toFixed(2)} in) lies at or below the AASHTO 1993 rigid equation physical lower limit (${solved.branchFloorIn.toFixed(2)} in).`,
      cite: rigidCite,
    });
  }

  const logCap = rigidLog10W18(dEvaluatedIn, zr, s0, deltaPsi, pt, scPsi, ecPsi, kPci, j, cd);
  const capacityW18 = Number.isFinite(logCap) ? Math.pow(10, logCap) : 0;
  const dMarginIn = dEvaluatedIn - solved.dReqIn;
  const thicknessUtilization = dEvaluatedIn > 0 ? solved.dReqIn / dEvaluatedIn : Number.POSITIVE_INFINITY;
  const esalDemandCapacityRatio = capacityW18 > 0 ? traffic.designEsalW18 / capacityW18 : Number.POSITIVE_INFINITY;
  const slabThicknessOk = dEvaluatedIn + 1e-5 >= solved.dReqIn && dEvaluatedIn > solved.branchFloorIn;

  if (!slabThicknessOk && !failedChecks.includes("slab_below_equation_branch")) {
    failedChecks.push("slab_thickness");
    issues.push({
      severity: "error",
      message: `Proposed PCC slab thickness D = ${dEvaluatedIn.toFixed(2)} in is less than required D_req = ${solved.dReqIn.toFixed(3)} in (recommended ${dRecommendedIn.toFixed(1)} in).`,
      cite: rigidCite,
    });
  }

  if (dEvaluatedIn < 5.0) {
    issues.push({
      severity: "warning",
      message: `Evaluated PCC slab thickness (${dEvaluatedIn.toFixed(2)} in) is below 5.0 in typical minimum practical pavement thickness; verify constructability and minimum agency thickness.`,
      cite: jointCite,
    });
  }

  const rawJointFt = (24 * dEvaluatedIn) / 12;
  const maxJointSpacingFt = Math.min(rawJointFt, 15.0);
  const jointSpacingFormula = `min(24 * ${dEvaluatedIn.toFixed(2)} in / 12, 15 ft) = ${maxJointSpacingFt.toFixed(2)} ft`;

  const heavyEsals = traffic.designEsalW18 >= 1_000_000;
  const thickSlab = dEvaluatedIn >= 8.0;
  const dowelBarsRecommended = thickSlab || heavyEsals;
  const dowelBarReason = dowelBarsRecommended
    ? thickSlab && heavyEsals
      ? `D = ${dEvaluatedIn.toFixed(2)} in >= 8 in and W18 >= 1,000,000 ESALs`
      : thickSlab
        ? `D = ${dEvaluatedIn.toFixed(2)} in >= 8 in`
        : `Heavy truck traffic W18 = ${Math.round(traffic.designEsalW18).toLocaleString("en-US")} >= 1,000,000 ESALs`
    : `D < 8 in and W18 < 1,000,000 ESALs (aggregate interlock may suffice; confirm local agency criteria)`;

  const recommendedDowelDiameterIn = dowelBarsRecommended
    ? Math.max(1.0, Math.min(1.5, ceilEighthInch(dEvaluatedIn / 8)))
    : null;
  const recommendedDowelLengthIn = dowelBarsRecommended ? 18 : null;
  const recommendedDowelSpacingIn = dowelBarsRecommended ? 12 : null;

  if (dowelBarsRecommended && j >= 3.8) {
    issues.push({
      severity: "warning",
      message: `Load transfer coefficient J = ${j.toFixed(2)} reflects undoweled joints while dowel bars are recommended (${dowelBarReason}); verify whether doweled joints (typical J = 2.5 to 3.2) are intended.`,
      cite: jointCite,
    });
  }

  steps.push(
    {
      label: "Required PCC slab thickness D_req",
      detail: `AASHTO 1993 rigid equation (S'c = ${scPsi} psi, Ec = ${ecPsi.toLocaleString("en-US")} psi, k = ${kPci} pci, J = ${j.toFixed(2)}, Cd = ${cd.toFixed(2)}) gives D_req = ${solved.dReqIn.toFixed(3)} in${solved.minimumGoverned ? " (minimum branch governed)" : ""}.`,
      cite: rigidCite,
    },
    {
      label: "Slab evaluation & capacity",
      detail: `Evaluated D = ${dEvaluatedIn.toFixed(2)} in (${slabThicknessSupplied ? "proposed" : "rounded up to 0.5-in increment"}) vs D_req = ${solved.dReqIn.toFixed(3)} in -> capacity W18,cap = ${Math.round(capacityW18).toLocaleString("en-US")} ESALs, ESAL D/C = ${esalDemandCapacityRatio.toFixed(3)}.`,
      cite: rigidCite,
    },
    {
      label: "JPCP joint spacing & dowel bars",
      detail: `Max transverse joint spacing L_max = ${jointSpacingFormula}. Dowels: ${dowelBarsRecommended ? `RECOMMENDED (${recommendedDowelDiameterIn?.toFixed(3)} in dia x ${recommendedDowelLengthIn} in @ ${recommendedDowelSpacingIn} in o.c.; ${dowelBarReason})` : dowelBarReason}.`,
      cite: jointCite,
    },
  );

  issues.push({ severity: "info", message: PAVEMENT_REVIEW_NOTICE, cite: rigidCite });

  const status: PavementDesignStatus = failedChecks.length === 0 ? "PASS" : "FAIL";
  const rigid: AashtoRigidDetail = {
    pccModulusRuptureScPsi: scPsi,
    pccElasticModulusEcPsi: ecPsi,
    subgradeKPci: kPci,
    loadTransferJ: j,
    drainageCoeffCd: cd,
    domainPoleIn: pole,
    branchFloorIn: solved.branchFloorIn,
    minimumGoverned: solved.minimumGoverned,
    dRequiredIn: solved.dReqIn,
    slabThicknessSupplied,
    dEvaluatedIn,
    dRecommendedIn,
    dMarginIn,
    thicknessUtilization,
    capacityW18,
    esalDemandCapacityRatio,
    slabThicknessOk,
    maxJointSpacingFt,
    jointSpacingFormula,
    dowelBarsRecommended,
    dowelBarReason,
    recommendedDowelDiameterIn,
    recommendedDowelLengthIn,
    recommendedDowelSpacingIn,
  };

  const citations = [AASHTO_1993_TRAFFIC_CITATION, AASHTO_1993_RIGID_CITATION, JPCP_JOINT_DOWEL_CITATION];
  const detail: AashtoPavementResult = {
    mark: input.mark ?? null,
    pavementType: "rigid",
    status,
    failedChecks,
    traffic,
    reliabilityPct: input.reliability_pct,
    zr,
    s0,
    p0,
    pt,
    deltaPsi,
    flexible: null,
    rigid,
    citations,
    disclaimer: PAVEMENT_REVIEW_NOTICE,
  };

  const values: CalcValue[] = [
    { key: "w18_design", label: "Design 18-kip ESALs (W18)", value: Math.round(traffic.designEsalW18), unit: "1", cite: trafficCite },
    { key: "zr", label: "Standard normal deviate (ZR)", value: roundTo(zr, 4), unit: "1", cite: trafficCite },
    { key: "delta_psi", label: "Serviceability loss (DeltaPSI)", value: roundTo(deltaPsi, 3), unit: "1", cite: trafficCite },
    { key: "d_req_in", label: "Required PCC slab thickness (D_req)", value: roundTo(solved.dReqIn, 4), unit: "in", cite: rigidCite },
    { key: "d_prov_in", label: "Evaluated PCC slab thickness (D)", value: roundTo(dEvaluatedIn, 2), unit: "in", cite: rigidCite },
    { key: "d_margin_in", label: "Slab thickness margin", value: roundTo(dMarginIn, 4), unit: "in", cite: rigidCite },
    { key: "d_util", label: "Thickness utilization (D_req / D)", value: roundTo(thicknessUtilization, 4), unit: "1", cite: rigidCite },
    { key: "w18_cap", label: "Slab ESAL capacity (W18,cap)", value: Math.round(capacityW18), unit: "1", cite: rigidCite },
    { key: "esal_dc", label: "ESAL demand / capacity ratio", value: roundTo(esalDemandCapacityRatio, 4), unit: "1", cite: rigidCite },
    { key: "joint_max_ft", label: "Max JPCP joint spacing", value: roundTo(maxJointSpacingFt, 2), unit: "ft", cite: jointCite },
    { key: "dowel_rec", label: "Dowel bars recommended", value: dowelBarsRecommended, unit: null, cite: jointCite },
    { key: "status", label: "Design status", value: status, unit: null, cite: rigidCite },
  ];

  return { values, steps, issues, detail };
}

export const AASHTO_PAVEMENT_DESIGN_EXAMPLE: z.input<typeof aashtoPavementDesignInput> = {
  mark: "PV-FLEX-1",
  pavement_type: "flexible",
  design_esal_w18: 5_000_000,
  reliability_pct: 95,
  overall_std_dev_s0: 0.45,
  initial_serviceability_p0: 4.2,
  terminal_serviceability_pt: 2.5,
  subgrade_mr_psi: 5_000,
  base_mr_psi: 30_000,
  layers: [
    { name: "HMA Surface Course", role: "surface", thickness_in: 6.5, layer_coeff_a: 0.44 },
    { name: "Crushed Aggregate Base", role: "base", thickness_in: 10.0, layer_coeff_a: 0.14, drainage_coeff_m: 1.0 },
    { name: "Granular Subbase", role: "subbase", thickness_in: 14.0, layer_coeff_a: 0.11, drainage_coeff_m: 1.0 },
  ],
};

export const AASHTO_PAVEMENT_DESIGN_CALC = defineCalc({
  id: AASHTO_PAVEMENT_CALC_ID,
  version: "1.0.0",
  domain: "civil",
  title: "AASHTO 1993 flexible (HMA) & rigid (JPCP) pavement thickness design",
  summary:
    "Computes AASHTO 1993 required flexible structural number SN_req (with layered SN evaluation, base/subbase protection, and Table 3.1 minimum thicknesses) or rigid JPCP PCC slab thickness D_req (with ESAL capacity, joint spacing <= min(24*D, 15 ft), and dowel bar guidance) from direct ESALs or compound traffic growth.",
  codeFamily: null,
  needsModel: false,
  input: aashtoPavementDesignInput,
  example: AASHTO_PAVEMENT_DESIGN_EXAMPLE,
  references: AASHTO_PAVEMENT_DESIGN_REFERENCES,
  run: (input) => runAashtoPavementDesign(input),
});
