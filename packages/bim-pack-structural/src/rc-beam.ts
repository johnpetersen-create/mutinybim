// SPDX-License-Identifier: Apache-2.0
import { defineCalc, type CalcOutput } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import {
  EPS_CU,
  ES_PSI,
  PHI_COMPRESSION_TIED,
  PHI_FLEXURE_TC,
  PHI_SHEAR,
  aci,
  bar,
  barSizeSchema,
  beta1,
  oneWayShearVc,
  requiredFlexuralSteel,
  rootFcForShear,
  sizeEffect,
  type BarSize,
} from "./aci-concrete";
import {
  CalcRangeError,
  givenCite,
  roundTo,
  sourced,
  type CalcCitation,
  type CalcIssueRow,
  type CalcStepRow,
  type CalcValueRow,
  type Sourced,
} from "./calc-inputs";
import { RC_BEAM_CALC_ID, RC_BEAM_CALC_VERSION } from "./rc-beam-id";
import { RC_BEAM_REFERENCES } from "./rc-beam-references";

/**
 * `struct.rc_beam`: ACI 318-19 reinforced concrete rectangular and flanged
 * (T-beam) flexure, one-way shear, ductility, and reinforcement limit checks.
 *
 * Covers:
 * - Rectangular and flanged (T-beam) sections, automatically classifying
 *   whether the equivalent rectangular stress block lies within the flange
 *   (a <= hf, width b_eff) or extends into the web (a > hf, flange overhang
 *   force Cf + web force Cw).
 * - Optional compression reinforcement (as_prime_in2, d_prime_in) solved by
 *   exact strain-compatibility force equilibrium without assuming yielding.
 * - Exact ACI 318-19 Table 22.2.2.4.3 β1, Table 21.2.2 φ_flexure, and §9.3.3.1
 *   minimum net tensile strain (εt >= εty + 0.003) for nonprestressed beams.
 * - §9.6.1.2 minimum flexural reinforcement As,min with transparent §9.6.1.3
 *   (4/3 As,req) relief evaluation.
 * - §22.5 and Table 22.5.5.1 one-way shear Vc (both Av >= Av,min simplified
 *   Eq. (a) and Av < Av,min size-effect Eq. (c) with λs and 5λ√f'c cap,
 *   √f'c <= 100 psi per §22.5.3.1), Vs (§22.5.8.5.3), Vs,max (§22.5.1.2),
 *   Av,min (§9.6.3.1, §9.6.3.4), fyt <= 60,000 psi (Table 20.2.2.4(a)), and
 *   Table 9.7.6.2.2 maximum stirrup spacing smax.
 */

export { RC_BEAM_CALC_ID, RC_BEAM_CALC_VERSION } from "./rc-beam-id";

export const RC_BEAM_INPUTS_NOTE =
  "Inputs taken as given: concrete strength f'c, steel yield strengths fy/fyt, section dimensions, reinforcement, and factored demands Mu/Vu are supplied by the engineer; none are built in. Compare results with a hand calculation from the same inputs (four hand-worked reference cases are attached).";

export const RC_BEAM_SCOPE_NOTE =
  "Nonprestressed rectangular or flanged T-beam with zero axial load (Nu = 0 assumed in Vc), pure one-way bending and one-way shear. Outside this check: torsion, biaxial bending, axial-flexure interaction, deep-beam strut-and-tie (Chapter 23), bar development/lap lengths, crack control bar spacing (24.3), deflection (24.2), and seismic detailing (Chapter 18).";

const tensionBarsSchema = z
  .object({
    count: z.number().int().min(1).max(60),
    bar_size: barSizeSchema,
  })
  .strict();

const stirrupsSchema = z
  .object({
    legs: z.number().int().min(1).max(12),
    bar_size: barSizeSchema,
    spacing_in: z.number().finite().positive().max(120),
    fyt_psi: sourced(z.number().finite().min(40_000).max(80_000)).optional(),
  })
  .strict();

export const rcBeamInputSchema = z
  .object({
    mark: z.string().trim().min(1).max(80).optional(),
    /** Web width bw, in. */
    bw_in: z.number().finite().positive().max(240),
    /** Overall beam depth h, in. */
    h_in: z.number().finite().positive().max(240),
    /** Effective depth d to centroid of tension reinforcement, in. */
    d_in: z.number().finite().positive().max(240),
    /** Optional depth dt to extreme tension steel layer, in (defaults to d_in). */
    dt_in: z.number().finite().positive().max(240).optional(),
    /** Optional effective flange width b_eff for a T-beam, in (must pair with hf_in). */
    b_eff_in: z.number().finite().positive().max(1200).optional(),
    /** Optional flange thickness hf for a T-beam, in (must pair with b_eff_in). */
    hf_in: z.number().finite().positive().max(120).optional(),
    /** Specified concrete compressive strength f'c, psi, with source provenance. */
    fc_psi: sourced(z.number().finite().min(2500).max(15_000)),
    /** Specified yield strength of longitudinal reinforcement fy, psi, with source provenance. */
    fy_psi: sourced(z.number().finite().min(40_000).max(100_000)),
    /** Lightweight concrete modification factor λ (Table 19.2.4.2; 1.0 normalweight, 0.75/0.85 lightweight). */
    lambda: z.number().finite().min(0.75).max(1).default(1),
    /** Explicit tension steel area As, in². Provide either as_in2 or tension_bars, not both. */
    as_in2: z.number().finite().positive().max(200).optional(),
    /** Tension steel by ASTM A615 bar count and size. Provide either tension_bars or as_in2, not both. */
    tension_bars: tensionBarsSchema.optional(),
    /** Optional compression steel area A's, in² (must pair with d_prime_in). */
    as_prime_in2: z.number().finite().positive().max(200).optional(),
    /** Optional depth d' from extreme compression fiber to centroid of compression steel, in (must pair with as_prime_in2). */
    d_prime_in: z.number().finite().positive().max(120).optional(),
    /** Optional transverse stirrup reinforcement. Omit to evaluate unreinforced-for-shear section. */
    stirrups: stirrupsSchema.optional(),
    /** Factored bending moment Mu, kip-ft. */
    mu_kip_ft: z.number().finite().nonnegative().max(1_000_000),
    /** Factored shear force Vu, kip. */
    vu_kip: z.number().finite().nonnegative().max(1_000_000),
  })
  .strict()
  .superRefine((i, ctx) => {
    if (i.d_in >= i.h_in) {
      ctx.addIssue({ code: "custom", path: ["d_in"], message: "Effective depth d_in must be less than overall depth h_in" });
    }
    if (i.dt_in !== undefined) {
      if (i.dt_in < i.d_in) {
        ctx.addIssue({ code: "custom", path: ["dt_in"], message: "Extreme tension steel depth dt_in must be at least effective depth d_in" });
      }
      if (i.dt_in >= i.h_in) {
        ctx.addIssue({ code: "custom", path: ["dt_in"], message: "Extreme tension steel depth dt_in must be less than overall depth h_in" });
      }
    }
    const hasBeff = i.b_eff_in !== undefined;
    const hasHf = i.hf_in !== undefined;
    if (hasBeff !== hasHf) {
      ctx.addIssue({
        code: "custom",
        path: [hasBeff ? "hf_in" : "b_eff_in"],
        message: "Provide both b_eff_in and hf_in together for a flanged T-beam, or omit both for a rectangular beam",
      });
    }
    if (i.b_eff_in !== undefined && i.b_eff_in < i.bw_in) {
      ctx.addIssue({ code: "custom", path: ["b_eff_in"], message: "Effective flange width b_eff_in must be at least web width bw_in" });
    }
    if (i.hf_in !== undefined && i.hf_in >= i.d_in) {
      ctx.addIssue({ code: "custom", path: ["hf_in"], message: "Flange thickness hf_in must be less than effective depth d_in" });
    }
    const hasAs = i.as_in2 !== undefined;
    const hasBars = i.tension_bars !== undefined;
    if (!hasAs && !hasBars) {
      ctx.addIssue({ code: "custom", path: ["as_in2"], message: "Provide tension reinforcement via as_in2 or tension_bars" });
    }
    if (hasAs && hasBars) {
      ctx.addIssue({ code: "custom", path: ["tension_bars"], message: "Provide either as_in2 or tension_bars, not both" });
    }
    const hasAsPrime = i.as_prime_in2 !== undefined;
    const hasDPrime = i.d_prime_in !== undefined;
    if (hasAsPrime !== hasDPrime) {
      ctx.addIssue({
        code: "custom",
        path: [hasAsPrime ? "d_prime_in" : "as_prime_in2"],
        message: "Provide both as_prime_in2 and d_prime_in together for compression steel, or omit both",
      });
    }
    if (i.d_prime_in !== undefined && i.d_prime_in >= i.d_in) {
      ctx.addIssue({ code: "custom", path: ["d_prime_in"], message: "Compression steel depth d_prime_in must be less than effective depth d_in" });
    }
  });

export type RcBeamInput = z.input<typeof rcBeamInputSchema>;
export type RcBeamParsed = z.output<typeof rcBeamInputSchema>;

export type RcBeamSectionBehavior = "rectangular" | "rectangular_in_flange" | "t_beam";
export type RcBeamDuctilityClass = "tension_controlled" | "transition" | "compression_controlled";
export type RcBeamAsMinStatus = "PASS" | "RELIEVED_9_6_1_3" | "FAIL";
/**
 * NOT_PROVEN: Av,min is not provided, and either only a Table 9.6.3.1 exception these inputs can't show would
 * excuse it, or Vu is under the trigger but above φVc, so strength counts on stirrups under the minimum area.
 */
export type RcBeamMinShearSteelStatus = "PASS" | "NOT_REQUIRED" | "NOT_PROVEN" | "FAIL";
export type RcBeamStatus = "PASS" | "FAIL" | "INCOMPLETE";

export interface RcBeamOutputItem<T extends number | string | boolean | null = number | string | boolean | null> {
  readonly value: T;
  readonly unit: string | null;
  readonly basis: string;
}

export interface RcBeamResult {
  readonly status: RcBeamStatus;
  readonly failedChecks: readonly string[];
  readonly sectionBehavior: RcBeamSectionBehavior;
  readonly hasFlange: boolean;
  readonly hasCompressionSteel: boolean;
  readonly beta1: number;
  readonly bwIn: number;
  readonly hIn: number;
  readonly dIn: number;
  readonly dtIn: number;
  readonly bEffIn: number;
  readonly hfIn: number | null;
  readonly fcPsi: number;
  readonly fyPsi: number;
  readonly lambda: number;
  readonly asIn2: number;
  readonly tensionBarsLabel: string | null;
  readonly asPrimeIn2: number;
  readonly dPrimeIn: number | null;
  readonly compressionSteelYielded: boolean | null;
  readonly fsPrimePsi: number | null;
  readonly tensionSteelYielded: boolean;
  readonly fsPsi: number;
  readonly aIn: number;
  readonly cIn: number;
  readonly cfKip: number;
  readonly cwKip: number;
  readonly csKip: number;
  readonly epsT: number;
  readonly epsTy: number;
  readonly epsTensionControlledLimit: number;
  readonly ductilityClass: RcBeamDuctilityClass;
  readonly ductilityOk: boolean;
  readonly phiFlexure: number;
  readonly mnKipFt: number;
  readonly phiMnKipFt: number;
  readonly muKipFt: number;
  readonly flexureUtilization: number;
  readonly flexureOk: boolean;
  readonly asMinIn2: number;
  readonly asReqIn2: number | null;
  readonly fourThirdsAsReqIn2: number | null;
  readonly asMinStatus: RcBeamAsMinStatus;
  readonly asMinOk: boolean;
  readonly rootFcShearPsi: number;
  readonly hasStirrups: boolean;
  readonly stirrupsLabel: string | null;
  readonly avIn2: number;
  readonly fytPsi: number | null;
  readonly fytDesignPsi: number | null;
  readonly spacingIn: number | null;
  readonly avMinIn2: number | null;
  readonly hasMinShearReinf: boolean;
  readonly minShearTriggerKip: number;
  readonly minShearSteelStatus: RcBeamMinShearSteelStatus;
  readonly vcEquation: "Table 22.5.5.1(a)" | "Table 22.5.5.1(c)";
  readonly lambdaS: number;
  readonly lambdaSApplied: boolean;
  readonly rhoW: number;
  readonly vcKip: number;
  readonly vsKip: number;
  readonly vsMaxKip: number;
  readonly vsLimitOk: boolean;
  readonly vnKip: number;
  readonly phiShear: number;
  readonly phiVcKip: number;
  readonly phiVnKip: number;
  readonly vuKip: number;
  readonly shearUtilization: number;
  readonly shearOk: boolean;
  readonly sMaxIn: number;
  readonly shearExceedsHalfPhiVc: boolean;
  readonly spacingChecked: boolean;
  /** Vu is above φVc with no stirrups, but not above 0.5·φVc with them: strength counts on the stirrups though Table 9.7.6.2.2 isn't triggered. */
  readonly spacingCountedOn: boolean;
  /** φVc of the same section with no stirrups, kip. */
  readonly phiVcNoStirrupsKip: number;
  readonly spacingOk: boolean;
  readonly outputs: Readonly<Record<string, RcBeamOutputItem>>;
}

interface ForceState {
  readonly a: number;
  readonly sectionBehavior: RcBeamSectionBehavior;
  readonly cfLb: number;
  readonly cwLb: number;
  readonly ccLb: number;
  readonly csLb: number;
  readonly fsPrimePsi: number | null;
  readonly compressionSteelYielded: boolean | null;
  readonly fsPsi: number;
  readonly tensionSteelYielded: boolean;
  readonly tLb: number;
  readonly mcConcreteLbIn: number;
  readonly mcSteelLbIn: number;
}

const CITE_BETA1 = aci("Table 22.2.2.4.3", "equivalent rectangular concrete stress distribution factor β1");
const CITE_FLEXURE = aci("22.2", "design assumptions for flexural strength and strain compatibility");
const CITE_PHI_FLEX = aci("Table 21.2.2", "strength reduction factor φ for moment based on net tensile strain εt");
const CITE_DUCTILITY = aci("9.3.3.1", "nonprestressed beam minimum net tensile strain εt ≥ εty + 0.003");
const CITE_AS_MIN = aci("9.6.1.2", "minimum flexural reinforcement As,min = max(3√f'c/fy, 200/fy)·bw·d, with fy no higher than 80,000 psi");
const CITE_AS_MIN_RELIEF = aci("9.6.1.3", "minimum flexural reinforcement waived where provided As ≥ (4/3)·As,req");
const CITE_ROOT_FC = aci("22.5.3.1", "√f'c upper limit of 100 psi for shear calculations");
const CITE_AV_MIN = aci("9.6.3.4", "minimum shear reinforcement Av,min = max(0.75√f'c·bw·s/fyt, 50·bw·s/fyt)");
const CITE_VC_A = aci("Table 22.5.5.1(a)", "concrete one-way shear strength Vc = 2·λ·√f'c·bw·d where Av ≥ Av,min (Nu = 0)");
const CITE_VC_C = aci("Table 22.5.5.1(c)", "concrete one-way shear strength Vc = min(8·λs·λ·ρw^(1/3), 5·λ)·√f'c·bw·d where Av < Av,min (Nu = 0)");
const CITE_LAMBDA_S = aci("22.5.5.1.3", "size effect modification factor λs = min(1.0, √(2 / (1 + d/10)))");
const CITE_VS = aci("22.5.8.5.3", "shear strength provided by perpendicular stirrups Vs = Av·fyt·d/s");
const CITE_VS_MAX = aci("22.5.1.2", "maximum shear strength from shear reinforcement Vs,max = 8·√f'c·bw·d");
const CITE_PHI_SHEAR = aci("Table 21.2.1", "strength reduction factor φ = 0.75 for shear");
const CITE_S_MAX = aci("Table 9.7.6.2.2", "maximum stirrup spacing smax: min(d/2, 24 in) for Vs ≤ 4√f'c·bw·d, else min(d/4, 12 in)");
const CITE_SHEAR_MIN_TRIGGER = aci("9.6.3.1", "minimum shear reinforcement required where Vu > φ·λ·√f'c·bw·d, or where Vu > φ·Vc for the Table 9.6.3.1 cases");
const CITE_FYT_MAX = aci("Table 20.2.2.4(a)", "maximum design yield strength fyt of 60,000 psi for stirrups");
const CITE_REBAR_TABLE: CalcCitation = {
  source: "code",
  code: "ASTM A615",
  edition: null,
  clause: "Standard deformed bar areas",
  detail: "nominal cross-sectional area of deformed reinforcing bars",
  text: "ASTM A615 standard deformed reinforcing bar areas",
};
const CITE_GIVEN_DEMAND: CalcCitation = {
  source: "design_criteria",
  code: "Calc inputs",
  edition: null,
  clause: "factored demands as given",
  detail: "factored bending moment Mu and shear force Vu supplied by the engineer",
  text: "Factored demands Mu and Vu as given (calc inputs)",
};

const FYT_MAX_PSI = 60_000;
const AS_MIN_FY_MAX_PSI = 80_000;
/** Table 9.6.3.1 excepts beams no deeper than this; its other cases need facts the inputs don't carry. */
const SHALLOW_BEAM_H_IN = 10;

function evaluateForces(
  c: number,
  params: {
    readonly beta1Val: number;
    readonly fc: number;
    readonly fy: number;
    readonly bw: number;
    readonly d: number;
    readonly hasFlange: boolean;
    readonly bEff: number;
    readonly hf: number;
    readonly asIn2: number;
    readonly hasCompressionSteel: boolean;
    readonly asPrimeIn2: number;
    readonly dPrimeIn: number;
  },
): ForceState {
  const { beta1Val, fc, fy, bw, d, hasFlange, bEff, hf, asIn2, hasCompressionSteel, asPrimeIn2, dPrimeIn } = params;
  const a = beta1Val * c;

  let sectionBehavior: RcBeamSectionBehavior;
  let cfLb: number;
  let cwLb: number;
  let mcConcreteLbIn: number;

  if (hasFlange) {
    if (a <= hf + 1e-12) {
      sectionBehavior = "rectangular_in_flange";
      cfLb = 0.85 * fc * bEff * a;
      cwLb = 0;
      mcConcreteLbIn = cfLb * (d - a / 2);
    } else {
      sectionBehavior = "t_beam";
      cfLb = 0.85 * fc * (bEff - bw) * hf;
      cwLb = 0.85 * fc * bw * a;
      mcConcreteLbIn = cfLb * (d - hf / 2) + cwLb * (d - a / 2);
    }
  } else {
    sectionBehavior = "rectangular";
    cfLb = 0;
    cwLb = 0.85 * fc * bw * a;
    mcConcreteLbIn = cwLb * (d - a / 2);
  }
  const ccLb = cfLb + cwLb;

  let csLb = 0;
  let fsPrimePsi: number | null = null;
  let compressionSteelYielded: boolean | null = null;
  let mcSteelLbIn = 0;
  if (hasCompressionSteel) {
    const epsPrimeS = (EPS_CU * (c - dPrimeIn)) / c;
    const rawStress = ES_PSI * epsPrimeS;
    fsPrimePsi = Math.max(-fy, Math.min(fy, rawStress));
    compressionSteelYielded = rawStress >= fy - 1e-6;
    csLb = asPrimeIn2 * fsPrimePsi;
    mcSteelLbIn = csLb * (d - dPrimeIn);
  }

  const epsS = (EPS_CU * (d - c)) / c;
  const rawTensionStress = ES_PSI * epsS;
  const fsPsi = Math.max(-fy, Math.min(fy, rawTensionStress));
  const tensionSteelYielded = rawTensionStress >= fy - 1e-6;
  const tLb = asIn2 * fsPsi;

  return {
    a,
    sectionBehavior,
    cfLb,
    cwLb,
    ccLb,
    csLb,
    fsPrimePsi,
    compressionSteelYielded,
    fsPsi,
    tensionSteelYielded,
    tLb,
    mcConcreteLbIn,
    mcSteelLbIn,
  };
}

function solveNeutralAxis(params: {
  readonly beta1Val: number;
  readonly fc: number;
  readonly fy: number;
  readonly bw: number;
  readonly d: number;
  readonly hasFlange: boolean;
  readonly bEff: number;
  readonly hf: number;
  readonly asIn2: number;
  readonly hasCompressionSteel: boolean;
  readonly asPrimeIn2: number;
  readonly dPrimeIn: number;
}): { readonly c: number; readonly forces: ForceState } {
  const { beta1Val, fc, fy, bw, d, hasFlange, bEff, hf, asIn2, hasCompressionSteel } = params;
  const epsTy = fy / ES_PSI;

  // Singly reinforced closed form when tension steel yields.
  if (!hasCompressionSteel) {
    const tYield = asIn2 * fy;
    let aTrial: number;
    if (hasFlange) {
      const cFlangeFull = 0.85 * fc * bEff * hf;
      if (tYield <= cFlangeFull) {
        aTrial = tYield / (0.85 * fc * bEff);
      } else {
        const cfOverhang = 0.85 * fc * (bEff - bw) * hf;
        aTrial = (tYield - cfOverhang) / (0.85 * fc * bw);
      }
    } else {
      aTrial = tYield / (0.85 * fc * bw);
    }
    const cTrial = aTrial / beta1Val;
    if (cTrial > 0 && cTrial < d) {
      const epsSTrial = (EPS_CU * (d - cTrial)) / cTrial;
      if (epsSTrial >= epsTy - 1e-12) {
        const forces = evaluateForces(cTrial, params);
        return { c: cTrial, forces };
      }
    }
  }

  // Exact strain-compatibility bisection for doubly reinforced or over-reinforced sections.
  // g(c) = C_c(c) + C_s(c) - T(c) is strictly increasing on (0, d) with g(0+) < 0 < g(d).
  let lo = 1e-9;
  let hi = d;
  for (let iter = 0; iter < 100; iter++) {
    const mid = 0.5 * (lo + hi);
    const state = evaluateForces(mid, params);
    const residual = state.ccLb + state.csLb - state.tLb;
    if (residual < 0) lo = mid;
    else hi = mid;
  }
  const c = 0.5 * (lo + hi);
  return { c, forces: evaluateForces(c, params) };
}

function requiredTensionSteelForMu(
  muKipFt: number,
  bw: number,
  d: number,
  fc: number,
  fy: number,
  hasFlange: boolean,
  bEff: number,
  hf: number,
): number | null {
  if (muKipFt <= 0) return 0;
  const muLbIn = muKipFt * 12_000;
  if (!hasFlange) {
    return requiredFlexuralSteel(muLbIn, bw, d, fc, fy);
  }
  const phiMnFlange = PHI_FLEXURE_TC * 0.85 * fc * bEff * hf * (d - hf / 2);
  if (muLbIn <= phiMnFlange) {
    return requiredFlexuralSteel(muLbIn, bEff, d, fc, fy);
  }
  const cfOverhang = 0.85 * fc * (bEff - bw) * hf;
  const phiMnOverhang = PHI_FLEXURE_TC * cfOverhang * (d - hf / 2);
  const muWebLbIn = muLbIn - phiMnOverhang;
  const asWeb = requiredFlexuralSteel(muWebLbIn, bw, d, fc, fy);
  if (asWeb === null) return null;
  return cfOverhang / fy + asWeb;
}

/** Pure ACI 318-19 rectangular and flanged RC beam flexure, shear, and reinforcement check. */
export function rcBeam(i: RcBeamParsed): RcBeamResult {
  const fc = i.fc_psi.value;
  const fy = i.fy_psi.value;
  const lambda = i.lambda;
  const bw = i.bw_in;
  const h = i.h_in;
  const d = i.d_in;
  const dt = i.dt_in ?? d;

  const hasFlange = i.b_eff_in !== undefined && i.hf_in !== undefined && i.b_eff_in > bw;
  const bEff = hasFlange ? (i.b_eff_in as number) : bw;
  const hf = hasFlange ? (i.hf_in as number) : 0;

  let asIn2: number;
  let tensionBarsLabel: string | null = null;
  if (i.as_in2 !== undefined) {
    asIn2 = i.as_in2;
  } else {
    const tb = i.tension_bars as { readonly count: number; readonly bar_size: BarSize };
    asIn2 = tb.count * bar(tb.bar_size).area;
    tensionBarsLabel = `${tb.count}-${tb.bar_size}`;
  }

  const hasCompressionSteel = i.as_prime_in2 !== undefined && i.d_prime_in !== undefined;
  const asPrimeIn2 = i.as_prime_in2 ?? 0;
  const dPrimeIn = i.d_prime_in ?? null;

  const beta1Val = beta1(fc);
  const { c: cIn, forces } = solveNeutralAxis({
    beta1Val,
    fc,
    fy,
    bw,
    d,
    hasFlange,
    bEff,
    hf,
    asIn2,
    hasCompressionSteel,
    asPrimeIn2,
    dPrimeIn: dPrimeIn ?? 0,
  });

  const aIn = forces.a;
  const cfKip = forces.cfLb / 1000;
  const cwKip = forces.cwLb / 1000;
  const csKip = forces.csLb / 1000;

  const epsTy = fy / ES_PSI;
  const epsTensionControlledLimit = epsTy + 0.003;
  const epsT = (EPS_CU * (dt - cIn)) / cIn;

  let ductilityClass: RcBeamDuctilityClass;
  let phiFlexure: number;
  if (epsT >= epsTensionControlledLimit - 1e-12) {
    ductilityClass = "tension_controlled";
    phiFlexure = PHI_FLEXURE_TC;
  } else if (epsT <= epsTy + 1e-12) {
    ductilityClass = "compression_controlled";
    phiFlexure = PHI_COMPRESSION_TIED;
  } else {
    ductilityClass = "transition";
    phiFlexure = PHI_COMPRESSION_TIED + (0.25 * (epsT - epsTy)) / 0.003;
  }
  const ductilityOk = epsT >= epsTensionControlledLimit - 1e-9;

  const mnLbIn = forces.mcConcreteLbIn + forces.mcSteelLbIn;
  const mnKipFt = mnLbIn / 12_000;
  const phiMnKipFt = phiFlexure * mnKipFt;
  const flexureUtilization = i.mu_kip_ft / phiMnKipFt;
  const flexureOk = i.mu_kip_ft <= phiMnKipFt + 1e-9;

  // Minimum flexural steel (§9.6.1.2) and 4/3 relief (§9.6.1.3)
  const fyAsMin = Math.min(fy, AS_MIN_FY_MAX_PSI);
  const asMinIn2 = Math.max(((3 * Math.sqrt(fc)) / fyAsMin) * bw * d, (200 / fyAsMin) * bw * d);
  const asReqIn2 = requiredTensionSteelForMu(i.mu_kip_ft, bw, d, fc, fy, hasFlange, bEff, hf);
  const fourThirdsAsReqIn2 = asReqIn2 !== null ? (4 / 3) * asReqIn2 : null;
  const meetsAsMinDirect = asIn2 >= asMinIn2 - 1e-9;
  const asMinReliefApplies = !meetsAsMinDirect && i.mu_kip_ft > 0 && fourThirdsAsReqIn2 !== null && asIn2 >= fourThirdsAsReqIn2 - 1e-9;
  const asMinOk = meetsAsMinDirect || asMinReliefApplies;
  const asMinStatus: RcBeamAsMinStatus = meetsAsMinDirect ? "PASS" : asMinReliefApplies ? "RELIEVED_9_6_1_3" : "FAIL";

  // One-way shear (§22.5, §9.6.3.4, Table 9.7.6.2.2)
  const rootFcShearPsi = rootFcForShear(fc);
  const rhoW = asIn2 / (bw * d);
  const lambdaS = sizeEffect(d);

  const hasStirrups = i.stirrups !== undefined;
  let avIn2 = 0;
  let fytPsi: number | null = null;
  let fytDesignPsi: number | null = null;
  let spacingIn: number | null = null;
  let avMinIn2: number | null = null;
  let stirrupsLabel: string | null = null;
  let hasMinShearReinf = false;

  if (i.stirrups) {
    avIn2 = i.stirrups.legs * bar(i.stirrups.bar_size).area;
    spacingIn = i.stirrups.spacing_in;
    fytPsi = (i.stirrups.fyt_psi ?? i.fy_psi).value;
    fytDesignPsi = Math.min(fytPsi, FYT_MAX_PSI);
    avMinIn2 = Math.max((0.75 * rootFcShearPsi * bw * spacingIn) / fytDesignPsi, (50 * bw * spacingIn) / fytDesignPsi);
    hasMinShearReinf = avIn2 >= avMinIn2 - 1e-9;
    stirrupsLabel = `${i.stirrups.legs}-leg ${i.stirrups.bar_size} @ ${i.stirrups.spacing_in} in`;
  }

  let vcKip: number;
  let vcEquation: "Table 22.5.5.1(a)" | "Table 22.5.5.1(c)";
  let lambdaSApplied: boolean;
  if (hasMinShearReinf) {
    vcEquation = "Table 22.5.5.1(a)";
    vcKip = (2 * lambda * rootFcShearPsi * bw * d) / 1000;
    lambdaSApplied = false;
  } else {
    vcEquation = "Table 22.5.5.1(c)";
    vcKip = oneWayShearVc(bw, d, asIn2, fc, lambda, lambdaS).vc / 1000;
    lambdaSApplied = true;
  }

  const vsKip = hasStirrups && fytDesignPsi !== null && spacingIn !== null ? (avIn2 * fytDesignPsi * d) / (spacingIn * 1000) : 0;
  const vsMaxKip = (8 * rootFcShearPsi * bw * d) / 1000;
  const vsLimitOk = vsKip <= vsMaxKip + 1e-9;

  const vnKip = vcKip + vsKip;
  const phiVcKip = PHI_SHEAR * vcKip;
  const phiVnKip = PHI_SHEAR * vnKip;
  const shearUtilization = i.vu_kip / phiVnKip;
  const shearOk = i.vu_kip <= phiVnKip + 1e-9;

  const vsSpacingThresholdKip = (4 * rootFcShearPsi * bw * d) / 1000;
  const sMaxIn = vsKip <= vsSpacingThresholdKip + 1e-9 ? Math.min(d / 2, 24) : Math.min(d / 4, 12);
  const shearExceedsHalfPhiVc = i.vu_kip > 0.5 * phiVcKip + 1e-9;
  const spacingChecked = shearExceedsHalfPhiVc && spacingIn !== null;
  // Stirrups at Av,min raise Vc, which can lift 0.5·φVc past Vu and switch the spacing check off on a beam that fails without them.
  const phiVcNoStirrupsKip = (PHI_SHEAR * oneWayShearVc(bw, d, asIn2, fc, lambda, lambdaS).vc) / 1000;
  const spacingCountedOn = spacingIn !== null && !spacingChecked && i.vu_kip > phiVcNoStirrupsKip + 1e-9;
  const spacingNotProven = spacingCountedOn && spacingIn !== null && spacingIn > sMaxIn + 1e-9;
  const spacingOk = !spacingChecked || (spacingIn !== null && spacingIn <= sMaxIn + 1e-9);

  // §9.6.3.1: the Table 9.6.3.1 cases need Av,min only above φVc; every other beam needs it above the trigger.
  const minShearTriggerKip = (PHI_SHEAR * lambda * rootFcShearPsi * bw * d) / 1000;
  let minShearSteelStatus: RcBeamMinShearSteelStatus;
  // A deep, lightly reinforced beam can have φVc below the trigger. Its strength then counts on whatever stirrups it has.
  const countsOnStirrups = hasStirrups && i.vu_kip > phiVcKip + 1e-9;
  if (i.vu_kip <= minShearTriggerKip + 1e-9) minShearSteelStatus = countsOnStirrups && !hasMinShearReinf ? "NOT_PROVEN" : "NOT_REQUIRED";
  else if (hasMinShearReinf) minShearSteelStatus = "PASS";
  else if (i.vu_kip > phiVcKip + 1e-9) minShearSteelStatus = "FAIL";
  else minShearSteelStatus = h <= SHALLOW_BEAM_H_IN ? "NOT_REQUIRED" : "NOT_PROVEN";

  const failedChecks: string[] = [];
  if (!flexureOk) failedChecks.push("flexure_strength");
  if (!ductilityOk) failedChecks.push("ductility_9_3_3_1");
  if (!asMinOk) failedChecks.push("min_flexural_steel_9_6_1_2");
  if (!shearOk) failedChecks.push("shear_strength");
  if (minShearSteelStatus === "FAIL") failedChecks.push("min_shear_steel_9_6_3_1");
  if (!vsLimitOk) failedChecks.push("max_shear_steel_22_5_1_2");
  if (!spacingOk) failedChecks.push("max_stirrup_spacing_9_7_6_2_2");

  const status: RcBeamStatus = failedChecks.length > 0 ? "FAIL" : minShearSteelStatus === "NOT_PROVEN" || spacingNotProven ? "INCOMPLETE" : "PASS";

  const finiteNumbers = [
    beta1Val,
    asIn2,
    aIn,
    cIn,
    epsT,
    epsTy,
    phiFlexure,
    mnKipFt,
    phiMnKipFt,
    flexureUtilization,
    asMinIn2,
    rootFcShearPsi,
    lambdaS,
    rhoW,
    vcKip,
    vsKip,
    vsMaxKip,
    vnKip,
    phiVcKip,
    phiVnKip,
    shearUtilization,
    sMaxIn,
  ];
  if (!finiteNumbers.every((n) => Number.isFinite(n))) throw new CalcRangeError();

  const vcBasis = vcEquation === "Table 22.5.5.1(a)" ? CITE_VC_A.text : CITE_VC_C.text;
  const outputs: Readonly<Record<string, RcBeamOutputItem>> = {
    section_behavior: { value: forces.sectionBehavior, unit: null, basis: CITE_FLEXURE.text },
    beta1: { value: roundTo(beta1Val, 4), unit: "1", basis: CITE_BETA1.text },
    as_in2: { value: roundTo(asIn2, 3), unit: "in2", basis: tensionBarsLabel ? `${CITE_REBAR_TABLE.text} (${tensionBarsLabel})` : "Explicit tension steel area As (calc input)" },
    a_in: { value: roundTo(aIn, 3), unit: "in", basis: CITE_FLEXURE.text },
    c_in: { value: roundTo(cIn, 3), unit: "in", basis: `${CITE_FLEXURE.text}; ${CITE_BETA1.text}` },
    cf_kip: { value: roundTo(cfKip, 2), unit: "kip", basis: CITE_FLEXURE.text },
    cw_kip: { value: roundTo(cwKip, 2), unit: "kip", basis: CITE_FLEXURE.text },
    eps_t: { value: roundTo(epsT, 5), unit: "1", basis: CITE_FLEXURE.text },
    eps_ty: { value: roundTo(epsTy, 5), unit: "1", basis: CITE_PHI_FLEX.text },
    ductility_class: { value: ductilityClass, unit: null, basis: CITE_PHI_FLEX.text },
    phi_flexure: { value: roundTo(phiFlexure, 4), unit: "1", basis: CITE_PHI_FLEX.text },
    mn_kip_ft: { value: roundTo(mnKipFt, 2), unit: "kip.ft", basis: CITE_FLEXURE.text },
    phi_mn_kip_ft: { value: roundTo(phiMnKipFt, 2), unit: "kip.ft", basis: `${CITE_FLEXURE.text}; ${CITE_PHI_FLEX.text}` },
    flexure_utilization: { value: roundTo(flexureUtilization, 3), unit: "ratio", basis: `${CITE_GIVEN_DEMAND.text}; ${CITE_PHI_FLEX.text}` },
    as_min_in2: { value: roundTo(asMinIn2, 3), unit: "in2", basis: CITE_AS_MIN.text },
    as_req_in2: { value: asReqIn2 !== null ? roundTo(asReqIn2, 3) : null, unit: asReqIn2 !== null ? "in2" : null, basis: CITE_AS_MIN_RELIEF.text },
    as_min_status: { value: asMinStatus, unit: null, basis: `${CITE_AS_MIN.text}; ${CITE_AS_MIN_RELIEF.text}` },
    av_in2: { value: roundTo(avIn2, 3), unit: "in2", basis: stirrupsLabel ? `${CITE_REBAR_TABLE.text} (${stirrupsLabel})` : "No stirrups provided (Av = 0)" },
    av_min_in2: { value: avMinIn2 !== null ? roundTo(avMinIn2, 4) : null, unit: avMinIn2 !== null ? "in2" : null, basis: CITE_AV_MIN.text },
    min_shear_steel_status: { value: minShearSteelStatus, unit: null, basis: `${CITE_SHEAR_MIN_TRIGGER.text}; ${CITE_AV_MIN.text}` },
    lambda_s: { value: roundTo(lambdaS, 4), unit: "1", basis: CITE_LAMBDA_S.text },
    vc_kip: { value: roundTo(vcKip, 2), unit: "kip", basis: vcBasis },
    vs_kip: { value: roundTo(vsKip, 2), unit: "kip", basis: CITE_VS.text },
    vs_max_kip: { value: roundTo(vsMaxKip, 2), unit: "kip", basis: CITE_VS_MAX.text },
    vn_kip: { value: roundTo(vnKip, 2), unit: "kip", basis: `${vcBasis}; ${CITE_VS.text}` },
    phi_vn_kip: { value: roundTo(phiVnKip, 2), unit: "kip", basis: `${CITE_PHI_SHEAR.text}; ${vcBasis}; ${CITE_VS.text}` },
    shear_utilization: { value: roundTo(shearUtilization, 3), unit: "ratio", basis: `${CITE_GIVEN_DEMAND.text}; ${CITE_PHI_SHEAR.text}` },
    s_max_in: { value: roundTo(sMaxIn, 2), unit: "in", basis: CITE_S_MAX.text },
    status: { value: status, unit: null, basis: "Governing ACI 318-19 flexure, ductility, As,min, shear, Av,min, Vs,max, and stirrup spacing checks" },
  };

  return {
    status,
    failedChecks,
    sectionBehavior: forces.sectionBehavior,
    hasFlange,
    hasCompressionSteel,
    beta1: beta1Val,
    bwIn: bw,
    hIn: h,
    dIn: d,
    dtIn: dt,
    bEffIn: bEff,
    hfIn: hasFlange ? hf : null,
    fcPsi: fc,
    fyPsi: fy,
    lambda,
    asIn2,
    tensionBarsLabel,
    asPrimeIn2,
    dPrimeIn,
    compressionSteelYielded: forces.compressionSteelYielded,
    fsPrimePsi: forces.fsPrimePsi,
    tensionSteelYielded: forces.tensionSteelYielded,
    fsPsi: forces.fsPsi,
    aIn,
    cIn,
    cfKip,
    cwKip,
    csKip,
    epsT,
    epsTy,
    epsTensionControlledLimit,
    ductilityClass,
    ductilityOk,
    phiFlexure,
    mnKipFt,
    phiMnKipFt,
    muKipFt: i.mu_kip_ft,
    flexureUtilization,
    flexureOk,
    asMinIn2,
    asReqIn2,
    fourThirdsAsReqIn2,
    asMinStatus,
    asMinOk,
    rootFcShearPsi,
    hasStirrups,
    stirrupsLabel,
    avIn2,
    fytPsi,
    fytDesignPsi,
    spacingIn,
    avMinIn2,
    hasMinShearReinf,
    minShearTriggerKip,
    minShearSteelStatus,
    vcEquation,
    lambdaS,
    lambdaSApplied,
    rhoW,
    vcKip,
    vsKip,
    vsMaxKip,
    vsLimitOk,
    vnKip,
    phiShear: PHI_SHEAR,
    phiVcKip,
    phiVnKip,
    vuKip: i.vu_kip,
    shearUtilization,
    shearOk,
    sMaxIn,
    shearExceedsHalfPhiVc,
    spacingChecked,
    spacingCountedOn,
    phiVcNoStirrupsKip,
    spacingOk,
    outputs,
  };
}

type Output = CalcOutput<RcBeamResult>;

export function runRcBeam(i: RcBeamParsed): Output {
  const r = rcBeam(i);
  const fcCite = givenCite("f'c", i.fc_psi, "design_criteria");
  const fyCite = givenCite("fy", i.fy_psi, "design_criteria");
  const fytGiven: Sourced | null = i.stirrups ? (i.stirrups.fyt_psi ?? i.fy_psi) : null;
  const fytCite = fytGiven ? givenCite("fyt", fytGiven, "design_criteria") : null;
  const vcCite = r.vcEquation === "Table 22.5.5.1(a)" ? CITE_VC_A : CITE_VC_C;

  const values: CalcValueRow[] = [
    { key: "section_behavior", label: "Flexural section behavior", value: r.sectionBehavior, unit: null, cite: [CITE_FLEXURE] },
    { key: "beta1", label: "Stress block factor β1", value: roundTo(r.beta1, 4), unit: "1", cite: [CITE_BETA1, fcCite] },
    {
      key: "as_in2",
      label: "Tension reinforcement area As",
      value: roundTo(r.asIn2, 3),
      unit: "in2",
      cite: r.tensionBarsLabel ? [CITE_REBAR_TABLE] : [CITE_GIVEN_DEMAND],
    },
    { key: "a_in", label: "Equivalent stress block depth a", value: roundTo(r.aIn, 3), unit: "in", cite: [CITE_FLEXURE, fcCite, fyCite] },
    { key: "c_in", label: "Neutral axis depth c", value: roundTo(r.cIn, 3), unit: "in", cite: [CITE_FLEXURE, CITE_BETA1] },
    { key: "cf_kip", label: "Flange compression force Cf", value: roundTo(r.cfKip, 2), unit: "kip", cite: [CITE_FLEXURE, fcCite] },
    { key: "cw_kip", label: "Web compression force Cw", value: roundTo(r.cwKip, 2), unit: "kip", cite: [CITE_FLEXURE, fcCite] },
    { key: "eps_t", label: "Net tensile strain εt", value: roundTo(r.epsT, 5), unit: "1", cite: [CITE_FLEXURE, CITE_PHI_FLEX] },
    { key: "eps_ty", label: "Steel yield strain εty = fy / Es", value: roundTo(r.epsTy, 5), unit: "1", cite: [CITE_PHI_FLEX, fyCite] },
    { key: "ductility_class", label: "Section ductility classification", value: r.ductilityClass, unit: null, cite: [CITE_PHI_FLEX, CITE_DUCTILITY] },
    { key: "phi_flexure", label: "Flexural strength reduction factor φ", value: roundTo(r.phiFlexure, 4), unit: "1", cite: [CITE_PHI_FLEX] },
    { key: "mn_kip_ft", label: "Nominal flexural strength Mn", value: roundTo(r.mnKipFt, 2), unit: "kip.ft", cite: [CITE_FLEXURE, fcCite, fyCite] },
    { key: "phi_mn_kip_ft", label: "Design flexural strength φMn", value: roundTo(r.phiMnKipFt, 2), unit: "kip.ft", cite: [CITE_FLEXURE, CITE_PHI_FLEX] },
    { key: "flexure_utilization", label: "Flexural utilization Mu / φMn", value: roundTo(r.flexureUtilization, 3), unit: "ratio", cite: [CITE_GIVEN_DEMAND, CITE_PHI_FLEX] },
    { key: "as_min_in2", label: "Minimum flexural reinforcement As,min", value: roundTo(r.asMinIn2, 3), unit: "in2", cite: [CITE_AS_MIN, fcCite, fyCite] },
    {
      key: "as_req_in2",
      label: "Required flexural steel As,req for Mu",
      value: r.asReqIn2 !== null ? roundTo(r.asReqIn2, 3) : null,
      unit: r.asReqIn2 !== null ? "in2" : null,
      cite: [CITE_AS_MIN_RELIEF, CITE_GIVEN_DEMAND],
    },
    { key: "as_min_status", label: "Minimum flexural steel status", value: r.asMinStatus, unit: null, cite: [CITE_AS_MIN, CITE_AS_MIN_RELIEF] },
    { key: "av_in2", label: "Stirrup shear area Av", value: roundTo(r.avIn2, 3), unit: "in2", cite: r.hasStirrups ? [CITE_REBAR_TABLE] : [CITE_VC_C] },
    {
      key: "av_min_in2",
      label: "Minimum stirrup area Av,min",
      value: r.avMinIn2 !== null ? roundTo(r.avMinIn2, 4) : null,
      unit: r.avMinIn2 !== null ? "in2" : null,
      cite: fytCite ? [CITE_AV_MIN, CITE_FYT_MAX, fcCite, fytCite] : [CITE_AV_MIN],
    },
    { key: "min_shear_steel_status", label: "Minimum stirrups status", value: r.minShearSteelStatus, unit: null, cite: [CITE_SHEAR_MIN_TRIGGER, CITE_AV_MIN] },
    { key: "lambda_s", label: "Shear size effect factor λs", value: roundTo(r.lambdaS, 4), unit: "1", cite: [CITE_LAMBDA_S] },
    { key: "vc_kip", label: `Concrete shear strength Vc (${r.vcEquation})`, value: roundTo(r.vcKip, 2), unit: "kip", cite: [vcCite, CITE_ROOT_FC, fcCite] },
    { key: "vs_kip", label: "Stirrup shear strength Vs", value: roundTo(r.vsKip, 2), unit: "kip", cite: fytCite ? [CITE_VS, CITE_FYT_MAX, fytCite] : [CITE_VS] },
    { key: "vs_max_kip", label: "Maximum stirrup shear strength Vs,max", value: roundTo(r.vsMaxKip, 2), unit: "kip", cite: [CITE_VS_MAX, CITE_ROOT_FC, fcCite] },
    { key: "vn_kip", label: "Nominal shear strength Vn = Vc + Vs", value: roundTo(r.vnKip, 2), unit: "kip", cite: [vcCite, CITE_VS] },
    { key: "phi_vn_kip", label: "Design shear strength φVn", value: roundTo(r.phiVnKip, 2), unit: "kip", cite: [CITE_PHI_SHEAR, vcCite, CITE_VS] },
    { key: "shear_utilization", label: "Shear utilization Vu / φVn", value: roundTo(r.shearUtilization, 3), unit: "ratio", cite: [CITE_GIVEN_DEMAND, CITE_PHI_SHEAR] },
    { key: "s_max_in", label: "Maximum stirrup spacing smax", value: roundTo(r.sMaxIn, 2), unit: "in", cite: [CITE_S_MAX] },
    { key: "status", label: "Governing beam check status", value: r.status, unit: null, cite: [CITE_FLEXURE, CITE_DUCTILITY, CITE_AS_MIN, vcCite, CITE_PHI_SHEAR, CITE_SHEAR_MIN_TRIGGER, CITE_S_MAX] },
  ];

  const sectionDesc = r.hasFlange
    ? `Flanged T-beam bw = ${r.bwIn} in, b_eff = ${r.bEffIn} in, hf = ${r.hfIn} in, h = ${r.hIn} in, d = ${r.dIn} in (dt = ${r.dtIn} in)`
    : `Rectangular beam bw = ${r.bwIn} in, h = ${r.hIn} in, d = ${r.dIn} in (dt = ${r.dtIn} in)`;
  const steelDesc = `${r.tensionBarsLabel ? `${r.tensionBarsLabel} → ` : ""}As = ${roundTo(r.asIn2, 3)} in²${
    r.hasCompressionSteel ? `; compression steel A's = ${roundTo(r.asPrimeIn2, 3)} in² at d' = ${r.dPrimeIn} in` : ""
  }`;
  const flexEquilDesc =
    r.sectionBehavior === "t_beam"
      ? `a = ${roundTo(r.aIn, 3)} in > hf = ${r.hfIn} in (true T-beam): Cf = ${roundTo(r.cfKip, 2)} kip, Cw = ${roundTo(r.cwKip, 2)} kip, c = a/β1 = ${roundTo(r.cIn, 3)} in`
      : r.sectionBehavior === "rectangular_in_flange"
        ? `a = ${roundTo(r.aIn, 3)} in ≤ hf = ${r.hfIn} in (rectangular behavior within flange width b_eff = ${r.bEffIn} in): Cf = ${roundTo(r.cfKip, 2)} kip, c = a/β1 = ${roundTo(r.cIn, 3)} in`
        : `a = ${roundTo(r.aIn, 3)} in, c = a/β1 = ${roundTo(r.cIn, 3)} in (β1 = ${roundTo(r.beta1, 4)})`;

  const steps: CalcStepRow[] = [
    {
      label: "Section & materials",
      detail: `${sectionDesc}; f'c = ${r.fcPsi} psi, fy = ${r.fyPsi} psi, λ = ${r.lambda}, β1 = ${roundTo(r.beta1, 4)}; ${steelDesc}`,
      cite: [CITE_BETA1, fcCite, fyCite],
    },
    {
      label: "Flexural equilibrium",
      detail: `${flexEquilDesc}${
        r.hasCompressionSteel && r.fsPrimePsi !== null
          ? `; compression steel f's = ${roundTo(r.fsPrimePsi, 1)} psi (${r.compressionSteelYielded ? "yielded" : "elastic"}, displaced concrete not deducted)`
          : ""
      }${!r.tensionSteelYielded ? `; tension steel elastic fs = ${roundTo(r.fsPsi, 1)} psi < fy` : ""}`,
      cite: [CITE_FLEXURE, CITE_BETA1],
    },
    {
      label: "Ductility & flexural strength",
      detail: `εt = ${roundTo(r.epsT, 5)} vs εty + 0.003 = ${roundTo(r.epsTensionControlledLimit, 5)} (${r.ductilityClass}, φ = ${roundTo(r.phiFlexure, 4)}); Mn = ${roundTo(r.mnKipFt, 2)} kip·ft, φMn = ${roundTo(r.phiMnKipFt, 2)} kip·ft, Mu / φMn = ${roundTo(r.flexureUtilization, 3)}`,
      cite: [CITE_PHI_FLEX, CITE_DUCTILITY],
    },
    {
      label: "Minimum flexural steel",
      detail: `As,min = ${roundTo(r.asMinIn2, 3)} in² vs As = ${roundTo(r.asIn2, 3)} in²${
        r.fourThirdsAsReqIn2 !== null ? ` (§9.6.1.3 4/3·As,req = ${roundTo(r.fourThirdsAsReqIn2, 3)} in²)` : ""
      } → ${r.asMinStatus}`,
      cite: [CITE_AS_MIN, CITE_AS_MIN_RELIEF],
    },
    {
      label: "One-way concrete shear Vc",
      detail:
        r.vcEquation === "Table 22.5.5.1(a)"
          ? `Av = ${roundTo(r.avIn2, 3)} in² ≥ Av,min = ${roundTo(r.avMinIn2 ?? 0, 4)} in² → ${r.vcEquation}: Vc = 2·λ·√f'c·bw·d = ${roundTo(r.vcKip, 2)} kip (√f'c = ${roundTo(r.rootFcShearPsi, 2)} psi, Nu = 0)`
          : `${r.hasStirrups ? `Av = ${roundTo(r.avIn2, 3)} in² < Av,min = ${roundTo(r.avMinIn2 ?? 0, 4)} in²` : "No stirrups (Av = 0)"} → ${r.vcEquation}: λs = ${roundTo(r.lambdaS, 4)}, ρw = ${roundTo(r.rhoW, 5)}, Vc = ${roundTo(r.vcKip, 2)} kip (√f'c = ${roundTo(r.rootFcShearPsi, 2)} psi, Nu = 0)`,
      cite: [vcCite, CITE_ROOT_FC, ...(r.lambdaSApplied ? [CITE_LAMBDA_S] : [CITE_AV_MIN])],
    },
    {
      label: "Minimum stirrups",
      detail: `Vu = ${roundTo(r.vuKip, 2)} kip vs φ·λ·√f'c·bw·d = ${roundTo(r.minShearTriggerKip, 2)} kip and φVc = ${roundTo(r.phiVcKip, 2)} kip → ${r.minShearSteelStatus}`,
      cite: [CITE_SHEAR_MIN_TRIGGER, CITE_AV_MIN],
    },
    {
      label: "Stirrup shear & spacing",
      detail: `Vs = ${roundTo(r.vsKip, 2)} kip vs Vs,max = ${roundTo(r.vsMaxKip, 2)} kip; φVn = 0.75 × (${roundTo(r.vcKip, 2)} + ${roundTo(r.vsKip, 2)}) = ${roundTo(r.phiVnKip, 2)} kip; Vu / φVn = ${roundTo(r.shearUtilization, 3)}; smax = ${roundTo(r.sMaxIn, 2)} in${
        r.spacingIn !== null ? ` (provided s = ${r.spacingIn} in)` : " (no stirrups)"
      }`,
      cite: [CITE_VS, CITE_VS_MAX, CITE_PHI_SHEAR, CITE_S_MAX],
    },
  ];

  const issues: CalcIssueRow[] = [];
  if (!r.flexureOk) {
    issues.push({
      severity: "error",
      message: `Flexural strength FAIL: factored moment Mu = ${roundTo(r.muKipFt, 2)} kip·ft exceeds φMn = ${roundTo(r.phiMnKipFt, 2)} kip·ft (D/C = ${roundTo(r.flexureUtilization, 3)}).`,
      cite: [CITE_FLEXURE, CITE_PHI_FLEX],
    });
  }
  if (!r.ductilityOk) {
    issues.push({
      severity: "error",
      message: `Ductility FAIL (ACI 318-19 §9.3.3.1): net tensile strain εt = ${roundTo(r.epsT, 5)} is below εty + 0.003 = ${roundTo(r.epsTensionControlledLimit, 5)} (${r.ductilityClass}, φ = ${roundTo(r.phiFlexure, 4)}). Nonprestressed beams must be tension-controlled.`,
      cite: [CITE_DUCTILITY, CITE_PHI_FLEX],
    });
  }
  if (!r.asMinOk) {
    issues.push({
      severity: "error",
      message: `Minimum flexural reinforcement FAIL (ACI 318-19 §9.6.1.2): provided As = ${roundTo(r.asIn2, 3)} in² is below As,min = ${roundTo(r.asMinIn2, 3)} in² and does not satisfy §9.6.1.3 4/3·As,req relief${
        r.fourThirdsAsReqIn2 !== null ? ` (${roundTo(r.fourThirdsAsReqIn2, 3)} in²)` : ""
      }.`,
      cite: [CITE_AS_MIN, CITE_AS_MIN_RELIEF],
    });
  } else if (r.asMinStatus === "RELIEVED_9_6_1_3") {
    issues.push({
      severity: "info",
      message: `Minimum flexural steel §9.6.1.3 relief applies: provided As = ${roundTo(r.asIn2, 3)} in² < As,min = ${roundTo(r.asMinIn2, 3)} in², but As ≥ (4/3)·As,req = ${roundTo(r.fourThirdsAsReqIn2 ?? 0, 3)} in².`,
      cite: [CITE_AS_MIN_RELIEF],
    });
  }
  if (!r.shearOk) {
    issues.push({
      severity: "error",
      message: `One-way shear FAIL: factored shear Vu = ${roundTo(r.vuKip, 2)} kip exceeds φVn = ${roundTo(r.phiVnKip, 2)} kip (D/C = ${roundTo(r.shearUtilization, 3)}).`,
      cite: [vcCite, CITE_VS, CITE_PHI_SHEAR],
    });
  }
  if (!r.vsLimitOk) {
    issues.push({
      severity: "error",
      message: `Maximum shear reinforcement FAIL (ACI 318-19 §22.5.1.2): Vs = ${roundTo(r.vsKip, 2)} kip exceeds Vs,max = 8√f'c·bw·d = ${roundTo(r.vsMaxKip, 2)} kip; enlarge the concrete cross-section.`,
      cite: [CITE_VS_MAX, CITE_ROOT_FC],
    });
  }
  if (!r.spacingOk) {
    issues.push({
      severity: "error",
      message: `Stirrup spacing FAIL (ACI 318-19 Table 9.7.6.2.2): provided spacing s = ${r.spacingIn} in exceeds smax = ${roundTo(r.sMaxIn, 2)} in while Vu = ${roundTo(r.vuKip, 2)} kip > 0.5·φVc = ${roundTo(0.5 * r.phiVcKip, 2)} kip.`,
      cite: [CITE_S_MAX],
    });
  }
  if (r.spacingCountedOn && r.spacingIn !== null && r.spacingIn > r.sMaxIn + 1e-9) {
    issues.push({
      severity: "warning",
      message: `Stirrup spacing not proven: this beam's shear strength counts on stirrups spaced wider than the maximum. Vu = ${roundTo(r.vuKip, 2)} kip is more than φVc = ${roundTo(r.phiVcNoStirrupsKip, 2)} kip with no stirrups, and s = ${r.spacingIn} in is over smax = ${roundTo(r.sMaxIn, 2)} in. This check assumes stirrups that wide can't be counted on, so it does not pass the beam. Space them at smax or less to settle it.`,
      cite: [CITE_S_MAX],
    });
  }
  const stirrupsProvided = r.hasStirrups
    ? `the stirrups given (Av = ${roundTo(r.avIn2, 3)} in²) are below Av,min = ${roundTo(r.avMinIn2 ?? 0, 4)} in²`
    : "there are no stirrups";
  if (r.minShearSteelStatus === "FAIL") {
    issues.push({
      severity: "error",
      message: `Minimum stirrups FAIL (ACI 318-19 §9.6.3.1): Vu = ${roundTo(r.vuKip, 2)} kip is above both φ·λ·√f'c·bw·d = ${roundTo(r.minShearTriggerKip, 2)} kip and φVc = ${roundTo(r.phiVcKip, 2)} kip, so it needs at least Av,min, and ${stirrupsProvided}.`,
      cite: [CITE_SHEAR_MIN_TRIGGER, CITE_AV_MIN],
    });
  } else if (r.minShearSteelStatus === "NOT_PROVEN" && r.vuKip <= r.minShearTriggerKip + 1e-9) {
    issues.push({
      severity: "warning",
      message: `Minimum stirrups not proven (ACI 318-19 §9.6.3.1): this beam's shear strength counts on stirrups that are below the minimum area. Vu = ${roundTo(r.vuKip, 2)} kip is more than the concrete carries alone (φVc = ${roundTo(r.phiVcKip, 2)} kip), and ${stirrupsProvided}. Vu is not above φ·λ·√f'c·bw·d = ${roundTo(r.minShearTriggerKip, 2)} kip, where §9.6.3.1 starts to ask for Av,min, so this check doesn't fail. Provide Av,min to settle it.`,
      cite: [CITE_SHEAR_MIN_TRIGGER, CITE_AV_MIN],
    });
  } else if (r.minShearSteelStatus === "NOT_PROVEN") {
    issues.push({
      severity: "warning",
      message: `Minimum stirrups not proven (ACI 318-19 §9.6.3.1): Vu = ${roundTo(r.vuKip, 2)} kip is above φ·λ·√f'c·bw·d = ${roundTo(r.minShearTriggerKip, 2)} kip, and ${stirrupsProvided}. Table 9.6.3.1 excuses a few kinds of beam, such as joists and shallow beams cast with a slab, and these inputs can't show that this is one. Provide Av,min, or check that table by hand.`,
      cite: [CITE_SHEAR_MIN_TRIGGER, CITE_AV_MIN],
    });
  } else if (!r.hasMinShearReinf && r.vuKip > r.minShearTriggerKip + 1e-9) {
    issues.push({
      severity: "info",
      message: `Minimum stirrups not required (ACI 318-19 Table 9.6.3.1): h = ${r.hIn} in is no more than ${SHALLOW_BEAM_H_IN} in and Vu is no more than φVc = ${roundTo(r.phiVcKip, 2)} kip.`,
      cite: [CITE_SHEAR_MIN_TRIGGER],
    });
  }
  if (r.fytPsi !== null && r.fytPsi > FYT_MAX_PSI) {
    issues.push({
      severity: "warning",
      message: `Stirrup fyt = ${r.fytPsi} psi is above the 60,000 psi that ACI 318-19 Table 20.2.2.4(a) allows for stirrups; 60,000 psi was used for Vs and Av,min.`,
      cite: [CITE_FYT_MAX],
    });
  }
  if (Math.sqrt(r.fcPsi) > 100) {
    issues.push({
      severity: "info",
      message: `√f'c = ${roundTo(Math.sqrt(r.fcPsi), 2)} psi exceeds 100 psi and is capped at 100 psi for shear per ACI 318-19 §22.5.3.1.`,
      cite: [CITE_ROOT_FC],
    });
  }
  issues.push({ severity: "info", message: RC_BEAM_SCOPE_NOTE, cite: [CITE_FLEXURE, vcCite] });
  issues.push({ severity: "info", message: RC_BEAM_INPUTS_NOTE, cite: [] });

  return { values, steps, issues, detail: r };
}

export const RC_BEAM_EXAMPLE: RcBeamInput = {
  mark: "B-101",
  bw_in: 14,
  h_in: 24,
  d_in: 21.5,
  fc_psi: { value: 4000, source: "Project structural notes, normalweight concrete (example value)" },
  fy_psi: { value: 60000, source: "ASTM A615 Grade 60 reinforcing steel (example value)" },
  lambda: 1,
  tension_bars: { count: 4, bar_size: "#8" },
  stirrups: { legs: 2, bar_size: "#3", spacing_in: 8 },
  mu_kip_ft: 240,
  vu_kip: 45,
};

export const RC_BEAM_CALC = defineCalc({
  id: RC_BEAM_CALC_ID,
  version: RC_BEAM_CALC_VERSION,
  domain: "struct",
  title: "ACI 318-19 RC beam flexure, one-way shear & reinforcement limits",
  summary:
    "Reinforced concrete rectangular and flanged T-beam flexure (Whitney stress block / strain compatibility, Table 21.2.2 φ, §9.3.3.1 ductility, §9.6.1.2 As,min with §9.6.1.3 4/3 relief) and one-way shear (Table 22.5.5.1 Vc with λs size effect when Av < Av,min, Vs with fyt up to 60,000 psi, §9.6.3.1 minimum stirrups, §22.5.1.2 Vs,max, Table 9.7.6.2.2 smax). INCOMPLETE means minimum stirrups are missing or too few, and either the inputs can't show that ACI excuses the beam or its shear strength counts on those stirrups; or the shear strength counts on stirrups spaced wider than smax.",
  codeFamily: null,
  needsModel: false,
  input: rcBeamInputSchema,
  example: RC_BEAM_EXAMPLE,
  references: RC_BEAM_REFERENCES,
  run: (input) => runRcBeam(input),
});
