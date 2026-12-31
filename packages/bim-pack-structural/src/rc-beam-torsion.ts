// SPDX-License-Identifier: Apache-2.0
import { defineCalc, type CalcOutput } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import { PHI_SHEAR, aci } from "./aci-concrete";
import {
  CalcRangeError,
  roundTo,
  type CalcCitation,
  type CalcIssueRow,
  type CalcStepRow,
  type CalcValueRow,
} from "./calc-inputs";
import { RC_BEAM_TORSION_CALC_ID, RC_BEAM_TORSION_CALC_VERSION } from "./rc-beam-torsion-id";
import { RC_BEAM_TORSION_REFERENCES } from "./rc-beam-torsion-references";

/**
 * `struct.rc_beam_torsion`: ACI 318-19 §22.7 reinforced concrete beam combined
 * torsion and shear check for solid rectangular and flanged (L/T-spandrel) sections.
 *
 * Covers:
 * - Gross area Acp and outer perimeter pcp with automatic ACI 318-19 §9.2.4.4
 *   overhanging flange projection cap <= min(h - hf, 4*hf), and the flange left
 *   out where it would lower Acp^2/pcp.
 * - Closed stirrup centerline geometry (x1, y1, Aoh, ph, Ao = 0.85*Aoh per §22.7.6.1.1).
 * - Material caps: sqrt(f'c) <= 100 psi (§22.7.2.1), fyt & fyl <= 60,000 psi
 *   (Table 20.2.2.4(a)), strut angle theta in [30°, 60°] (§22.7.6.1.2).
 * - Threshold torsion Tth (§22.7.4) and cracking torsion Tcr (§22.7.5),
 *   compatibility torsion redistribution to min(Tu, phi*Tcr) (§22.7.3.2) vs
 *   unreduced equilibrium torsion (§22.7.3.1).
 * - Solid-section combined shear + torsion concrete crushing check (§22.7.7.1(a)).
 * - Closed transverse stirrups At/s + Av/(2s), minimum combined transverse
 *   reinforcement (§9.6.4.2), and maximum closed stirrup spacing (§9.7.6.3.3).
 * - Longitudinal torsional steel Al (§22.7.6.1), minimum Al,min (§9.6.4.3),
 *   minimum bar diameter (§9.7.5.2), and max 12 in perimeter spacing (§9.7.5.1).
 */

export { RC_BEAM_TORSION_CALC_ID, RC_BEAM_TORSION_CALC_VERSION } from "./rc-beam-torsion-id";

export const RC_BEAM_TORSION_INPUTS_NOTE =
  "Inputs taken as given: concrete strength f'c, steel yield strengths fyt/fyl, section geometry, reinforcement, and factored shear/torsion demands Vu/Tu are supplied by the engineer. Four hand-worked synthetic reference cases are pinned to this version.";

export const RC_BEAM_TORSION_SCOPE_NOTE =
  "Nonprestressed solid rectangular or flanged L/T-spandrel beam with Nu = 0 (closed stirrup cage enclosed within the beam web). Outside this check: hollow/box sections (§22.7.7.1(b)), axial tension/compression modifiers on Tth/Tcr/Vc, flexural tension steel combined with longitudinal torsion steel (add Al to flexural As separately per §9.5.4.3), bar anchorage/hook detailing (§9.7.6.3.2), and seismic Chapter 18 detailing.";

export const RC_BEAM_TORSION_TYPES = ["equilibrium", "compatibility"] as const;
export type RcBeamTorsionType = (typeof RC_BEAM_TORSION_TYPES)[number];
export type RcBeamTorsionStatus = "PASS" | "FAIL" | "INCOMPLETE";

export const rcBeamTorsionInputSchema = z
  .object({
    mark: z.string().trim().min(1).max(80).optional(),
    /** Web width bw, in. */
    web_width_in: z.number().finite().positive().max(240),
    /** Overall beam depth h, in. */
    total_depth_in: z.number().finite().positive().max(240),
    /** Effective flexural/shear depth d, in (< total_depth_in). */
    effective_depth_in: z.number().finite().positive().max(240),
    /** Clear cover to closed stirrup outer face, in (default 1.5 in). */
    clear_cover_in: z.number().finite().min(0.5).max(6).default(1.5),
    /** Closed transverse stirrup bar diameter ds, in (default 0.5 in for #4). */
    stirrup_bar_dia_in: z.number().finite().min(0.25).max(1.5).default(0.5),
    /** Optional overhanging flange projection width per side, in (capped per §9.2.4.4). */
    flange_width_in: z.number().finite().positive().max(240).optional(),
    /** Optional overhanging flange thickness hf, in (must pair with flange_width_in). */
    flange_thickness_in: z.number().finite().positive().max(120).optional(),
    /** Number of overhanging flange sides (1 = spandrel L-beam, 2 = interior T-beam; default 1). */
    flange_sides: z.union([z.literal(1), z.literal(2)]).default(1),
    /** Specified concrete compressive strength f'c, psi (sqrt(f'c) capped at 100 psi per §22.7.2.1). */
    fc_psi: z.number().finite().min(2500).max(15_000),
    /** Lightweight concrete modification factor lambda (Table 19.2.4.2; default 1.0). */
    lambda_concrete: z.number().finite().min(0.75).max(1).default(1),
    /** Transverse stirrup yield strength fyt, psi (capped at 60,000 psi per Table 20.2.2.4(a); default 60,000). */
    fyt_psi: z.number().finite().min(40_000).max(100_000).default(60_000),
    /** Longitudinal torsional bar yield strength fyl, psi (capped at 60,000 psi per Table 20.2.2.4(a); default 60,000). */
    fyl_psi: z.number().finite().min(40_000).max(100_000).default(60_000),
    /** Diagonal compression strut angle theta, degrees (30..60 per §22.7.6.1.2; default 45). */
    theta_deg: z.number().finite().min(30).max(60).default(45),
    /** Optional shear reduction factor applied to Vc = 2*lambda*sqrt(f'c)*bw*d (default 1.0). */
    vc_reduction_factor: z.number().finite().gt(0).max(1).default(1),
    /** Factored shear force Vu, kips. */
    vu_kips: z.number().finite().nonnegative().max(1_000_000),
    /** Factored torsional moment Tu, kip-ft. */
    tu_kip_ft: z.number().finite().nonnegative().max(1_000_000),
    /** Torsion classification: equilibrium (unreduced) vs compatibility (capped at phi*Tcr per §22.7.3.2). */
    torsion_type: z.enum(RC_BEAM_TORSION_TYPES).default("equilibrium"),
    /** Provided closed stirrup spacing s, in (must pair with provided_stirrup_leg_area_in2). */
    provided_stirrup_spacing_in: z.number().finite().positive().max(48).optional(),
    /** Provided area of ONE leg of a closed stirrup, in² (e.g. 0.20 for #4; must pair with provided_stirrup_spacing_in). */
    provided_stirrup_leg_area_in2: z.number().finite().positive().max(4).optional(),
    /** Provided total longitudinal torsional reinforcement area Al distributed around perimeter, in² (default 0). */
    provided_al_in2: z.number().finite().nonnegative().max(100).default(0),
    /** Optional provided longitudinal torsional bar diameter, in (checked >= max(s/24, 0.375 in) per §9.7.5.2). */
    provided_al_bar_dia_in: z.number().finite().positive().max(2.5).optional(),
    /** Optional provided maximum spacing between longitudinal torsional bars around perimeter, in (checked <= 12 in per §9.7.5.1). */
    provided_al_spacing_in: z.number().finite().positive().max(48).optional(),
    /** Optional provenance note for material strengths and design demands. */
    material_source: z.string().trim().min(1).max(200).optional(),
  })
  .strict()
  .superRefine((i, ctx) => {
    if (i.effective_depth_in >= i.total_depth_in) {
      ctx.addIssue({
        code: "custom",
        path: ["effective_depth_in"],
        message: "effective_depth_in must be less than total_depth_in",
      });
    }
    const x1 = i.web_width_in - 2 * (i.clear_cover_in + i.stirrup_bar_dia_in / 2);
    if (x1 <= 0) {
      ctx.addIssue({
        code: "custom",
        path: ["clear_cover_in"],
        message: "Closed stirrup centerline width x1 = web_width_in - 2*(clear_cover_in + stirrup_bar_dia_in/2) must be positive",
      });
    }
    const y1 = i.total_depth_in - 2 * (i.clear_cover_in + i.stirrup_bar_dia_in / 2);
    if (y1 <= 0) {
      ctx.addIssue({
        code: "custom",
        path: ["clear_cover_in"],
        message: "Closed stirrup centerline depth y1 = total_depth_in - 2*(clear_cover_in + stirrup_bar_dia_in/2) must be positive",
      });
    }
    const hasFlangeW = i.flange_width_in !== undefined;
    const hasFlangeT = i.flange_thickness_in !== undefined;
    if (hasFlangeW !== hasFlangeT) {
      ctx.addIssue({
        code: "custom",
        path: [hasFlangeW ? "flange_thickness_in" : "flange_width_in"],
        message: "Provide both flange_width_in and flange_thickness_in together for a flanged beam, or omit both",
      });
    }
    if (i.flange_thickness_in !== undefined && i.flange_thickness_in >= i.total_depth_in) {
      ctx.addIssue({
        code: "custom",
        path: ["flange_thickness_in"],
        message: "flange_thickness_in must be less than total_depth_in",
      });
    }
    const hasSpacing = i.provided_stirrup_spacing_in !== undefined;
    const hasLegArea = i.provided_stirrup_leg_area_in2 !== undefined;
    if (hasSpacing !== hasLegArea) {
      ctx.addIssue({
        code: "custom",
        path: [hasSpacing ? "provided_stirrup_leg_area_in2" : "provided_stirrup_spacing_in"],
        message: "Provide both provided_stirrup_spacing_in and provided_stirrup_leg_area_in2 together, or omit both",
      });
    }
  });

export type RcBeamTorsionInput = z.input<typeof rcBeamTorsionInputSchema>;
export type RcBeamTorsionParsed = z.output<typeof rcBeamTorsionInputSchema>;

export interface RcBeamTorsionResult {
  readonly status: RcBeamTorsionStatus;
  readonly overall_pass: boolean;
  readonly failed_checks: readonly string[];
  readonly mark: string | null;
  readonly section_type: "rectangular" | "l_spandrel" | "t_beam";
  readonly web_width_in: number;
  readonly total_depth_in: number;
  readonly effective_depth_in: number;
  readonly clear_cover_in: number;
  readonly stirrup_bar_dia_in: number;
  readonly flange_sides: number;
  readonly flange_thickness_in: number | null;
  readonly flange_width_input_in: number | null;
  readonly effective_flange_overhang_in: number;
  readonly flange_overhang_limit_in: number | null;
  readonly flange_overhang_capped: boolean;
  readonly flange_neglected: boolean;
  readonly a_cp_in2: number;
  readonly p_cp_in: number;
  readonly x1_in: number;
  readonly y1_in: number;
  readonly a_oh_in2: number;
  readonly p_h_in: number;
  readonly a_o_in2: number;
  readonly fc_psi: number;
  readonly sqrt_fc_eff_psi: number;
  readonly sqrt_fc_capped: boolean;
  readonly lambda_concrete: number;
  readonly fyt_input_psi: number;
  readonly fyt_eff_psi: number;
  readonly fyt_capped: boolean;
  readonly fyl_input_psi: number;
  readonly fyl_eff_psi: number;
  readonly fyl_capped: boolean;
  readonly theta_deg: number;
  readonly cot_theta: number;
  readonly phi: number;
  readonly vu_kips: number;
  readonly tu_kip_ft: number;
  readonly torsion_type: RcBeamTorsionType;
  readonly t_th_kip_ft: number;
  readonly phi_t_th_kip_ft: number;
  readonly torsion_can_be_neglected: boolean;
  readonly t_cr_kip_ft: number;
  readonly phi_t_cr_kip_ft: number;
  readonly redistribution_applied: boolean;
  readonly tu_design_kip_ft: number;
  readonly vc_kips: number;
  readonly phi_vc_kips: number;
  readonly shear_stress_psi: number;
  readonly torsion_stress_psi: number;
  readonly combined_stress_psi: number;
  readonly max_allowable_stress_psi: number;
  readonly section_crushing_dc: number;
  readonly section_size_ok: boolean;
  readonly at_per_s_req_in2_per_in: number;
  readonly av_per_s_req_in2_per_in: number;
  readonly av_plus_2at_per_s_strength_in2_per_in: number;
  readonly av_plus_2at_per_s_min_in2_per_in: number;
  readonly av_plus_2at_per_s_req_in2_per_in: number;
  readonly provided_stirrup_spacing_in: number | null;
  readonly provided_stirrup_leg_area_in2: number | null;
  readonly av_plus_2at_per_s_prov_in2_per_in: number;
  readonly transverse_steel_dc: number;
  readonly transverse_steel_ok: boolean;
  readonly s_max_torsion_in: number;
  readonly s_max_shear_in: number;
  readonly s_max_in: number;
  readonly stirrup_spacing_required: boolean;
  readonly stirrup_spacing_ok: boolean;
  readonly al_strength_in2: number;
  readonly al_min_in2: number;
  readonly al_req_in2: number;
  readonly provided_al_in2: number;
  readonly longitudinal_steel_dc: number;
  readonly min_al_bar_dia_in: number;
  readonly max_al_perimeter_spacing_in: number;
  readonly al_bar_dia_ok: boolean | null;
  readonly al_spacing_ok: boolean | null;
  readonly longitudinal_steel_ok: boolean;
  readonly governing_dc: number;
  readonly material_source: string;
}

const CITE_OVERHANG = aci("9.2.4.4", "overhanging flange width for torsion <= min(h - hf, 4*hf), and flanges neglected where they lower Acp^2/pcp");
const CITE_PHI = aci("Table 21.2.1", "strength reduction factor phi = 0.75 for shear and torsion");
const CITE_SQRT_FC = aci("22.7.2.1", "sqrt(f'c) upper limit of 100 psi for torsion calculations");
const CITE_FY_CAP = aci("Table 20.2.2.4(a)", "maximum design yield strength 60,000 psi for torsional reinforcement");
const CITE_TTH = aci("Table 22.7.4.1(a)", "threshold torsion Tth = lambda * sqrt(f'c) * (Acp^2 / pcp) for nonprestressed solid beams");
const CITE_NEGLECT = aci("22.7.1.1", "torsional effects may be neglected when Tu <= phi * Tth");
const CITE_TCR = aci("Table 22.7.5.1", "cracking torsion Tcr = 4 * lambda * sqrt(f'c) * (Acp^2 / pcp) for nonprestressed solid beams");
const CITE_EQUILIBRIUM = aci("22.7.3.1", "equilibrium torsion shall not be reduced");
const CITE_COMPATIBILITY = aci("22.7.3.2", "compatibility torsion in indeterminate members may be reduced to phi * Tcr with redistribution");
const CITE_CRUSHING = aci("22.7.7.1(a)", "solid-section cross-sectional crushing limit combining shear and torsion stresses");
const CITE_TUBE = aci("22.7.6.1", "thin-walled tube space truss model (Ao = 0.85 * Aoh, 30 deg <= theta <= 60 deg)");
const CITE_MIN_TRANSVERSE = aci("9.6.4.2", "minimum combined transverse reinforcement (Av + 2*At)/s >= max(0.75*sqrt(f'c), 50)*bw/fyt");
const CITE_MIN_SHEAR = aci("9.6.3.4", "minimum shear reinforcement Av,min/s = max(0.75*sqrt(f'c), 50)*bw/fyt where Vu > 0.5*phi*Vc");
const CITE_SMAX_TORSION = aci("9.7.6.3.3", "maximum closed stirrup spacing smax = min(ph/8, 12 in)");
const CITE_SMAX_SHEAR = aci("Table 9.7.6.2.2", "maximum shear stirrup spacing smax based on Vs vs 4*sqrt(f'c)*bw*d");
const CITE_AL_MIN = aci("9.6.4.3", "minimum longitudinal torsional steel Al,min with (At/s)_eff >= 25*bw/fyt floor");
const CITE_AL_DETAIL = aci("9.7.5.1 & 9.7.5.2", "longitudinal torsion bar perimeter spacing <= 12 in and db >= max(s/24, 3/8 in)");
const CITE_VC = aci("Table 22.5.5.1(a)", "concrete one-way shear strength Vc = 2 * lambda * sqrt(f'c) * bw * d (Nu = 0)");
const CITE_GIVEN: CalcCitation = {
  source: "design_criteria",
  code: "Calc inputs",
  edition: null,
  clause: "geometry, materials, and factored demands as given",
  detail: "section dimensions, reinforcement, and factored Vu/Tu supplied by the engineer",
  text: "Section dimensions, reinforcement, and factored Vu/Tu as given (calc inputs)",
};

const MAX_AL_PERIMETER_SPACING_IN = 12;

/** Geometry for the §9.2.4.4 comparison and the downstream torsion check. */
function torsionSection(i: RcBeamTorsionParsed) {
  const { web_width_in: bw, total_depth_in: h, flange_width_in: width, flange_thickness_in: thickness } = i;
  const hasFlange = width !== undefined && thickness !== undefined;
  const flangeSides = hasFlange ? i.flange_sides : 0;
  const hf = thickness ?? 0;
  const flangeOverhangLimit = hasFlange ? Math.min(h - hf, 4 * hf) : null;
  const cappedOverhang = Math.min(width ?? 0, flangeOverhangLimit ?? 0);
  const section = (projection: number) => {
    const aCp = bw * h + projection * hf;
    const pCp = 2 * (bw + h + projection);
    return { aCp, pCp, ratio: aCp * aCp / pCp };
  };
  const web = section(0);
  const flanged = section(flangeSides * cappedOverhang);
  // Compare the whole capped section, never a single side of a T. Retain ties
  // including numerical roundoff at the equality boundary.
  const flangeNeglected = hasFlange && web.ratio - flanged.ratio > 8 * Number.EPSILON * web.ratio;
  return {
    hasFlange, flangeSides, hf, flangeOverhangLimit, flangeNeglected,
    effectiveFlangeOverhang: flangeNeglected ? 0 : cappedOverhang,
    flangeOverhangCapped: hasFlange && !flangeNeglected && width > cappedOverhang + 1e-9,
    web, flanged, governing: flangeNeglected ? web : flanged,
  };
}

/** Pure ACI 318-19 §22.7 reinforced concrete beam combined torsion and shear solver. */
export function evaluateRcBeamTorsion(i: RcBeamTorsionParsed): RcBeamTorsionResult {
  return solveTorsion(i, torsionSection(i));
}

function solveTorsion(i: RcBeamTorsionParsed, section: ReturnType<typeof torsionSection>): RcBeamTorsionResult {
  const bw = i.web_width_in;
  const h = i.total_depth_in;
  const d = i.effective_depth_in;
  const cover = i.clear_cover_in;
  const ds = i.stirrup_bar_dia_in;
  const { hasFlange, flangeSides, hf, flangeOverhangLimit, flangeNeglected, effectiveFlangeOverhang, flangeOverhangCapped } = section;
  const sectionType = !hasFlange ? "rectangular" : flangeSides === 1 ? "l_spandrel" : "t_beam";
  const { aCp, pCp } = section.governing;

  const x1 = bw - 2 * (cover + ds / 2);
  const y1 = h - 2 * (cover + ds / 2);
  const aOh = x1 * y1;
  const pH = 2 * (x1 + y1);
  const aO = 0.85 * aOh;

  const rawSqrtFc = Math.sqrt(i.fc_psi);
  const sqrtFcEff = Math.min(rawSqrtFc, 100);
  const sqrtFcCapped = rawSqrtFc > 100 + 1e-9;

  const fytEff = Math.min(i.fyt_psi, 60_000);
  const fytCapped = i.fyt_psi > 60_000 + 1e-9;
  const fylEff = Math.min(i.fyl_psi, 60_000);
  const fylCapped = i.fyl_psi > 60_000 + 1e-9;

  const thetaRad = (i.theta_deg * Math.PI) / 180;
  const cotTheta = 1 / Math.tan(thetaRad);
  const phi = PHI_SHEAR;

  // Threshold & cracking torsion (§22.7.4 & §22.7.5)
  const tThLbIn = (i.lambda_concrete * sqrtFcEff * aCp * aCp) / pCp;
  const tThKipFt = tThLbIn / 12_000;
  const phiTThKipFt = phi * tThKipFt;
  const torsionCanBeNeglected = i.tu_kip_ft <= phiTThKipFt + 1e-9;

  const tCrKipFt = 4 * tThKipFt;
  const phiTCrKipFt = phi * tCrKipFt;

  const redistributionApplied = !torsionCanBeNeglected && i.torsion_type === "compatibility" && i.tu_kip_ft > phiTCrKipFt + 1e-9;
  const tuDesignKipFt = redistributionApplied ? phiTCrKipFt : i.tu_kip_ft;
  const tuDesignLbIn = tuDesignKipFt * 12_000;

  // Concrete shear & cross-sectional crushing check (§22.7.7.1(a))
  const vuLb = i.vu_kips * 1000;
  const vcLb = i.vc_reduction_factor * 2 * i.lambda_concrete * sqrtFcEff * bw * d;
  const vcKips = vcLb / 1000;
  const phiVcKips = phi * vcKips;

  const shearStressPsi = vuLb / (bw * d);
  const torsionStressPsi = (tuDesignLbIn * pH) / (1.7 * aOh * aOh);
  const combinedStressPsi = Math.hypot(shearStressPsi, torsionStressPsi);
  const maxAllowableStressPsi = phi * (vcLb / (bw * d) + 8 * sqrtFcEff);
  const sectionCrushingDc = combinedStressPsi / maxAllowableStressPsi;
  const sectionSizeOk = combinedStressPsi <= maxAllowableStressPsi + 1e-9;

  // Transverse reinforcement At/s + Av/s (§22.7.6.1, §9.6.4.2, §9.7.6.3.3)
  const atPerSReq = torsionCanBeNeglected ? 0 : tuDesignLbIn / (2 * phi * aO * fytEff * cotTheta);
  const avPerSReq = Math.max(0, (vuLb - phi * vcLb) / (phi * fytEff * d));
  const avPlus2AtStrength = avPerSReq + 2 * atPerSReq;
  const avPlus2AtMin = Math.max((0.75 * sqrtFcEff * bw) / fytEff, (50 * bw) / fytEff);

  const shearRequiresMinStirrups = i.vu_kips > 0.5 * phiVcKips + 1e-9;
  const transverseRequired = !torsionCanBeNeglected || shearRequiresMinStirrups;
  const avPlus2AtReq = transverseRequired ? Math.max(avPlus2AtStrength, avPlus2AtMin) : avPlus2AtStrength;

  const hasStirrups = i.provided_stirrup_spacing_in !== undefined && i.provided_stirrup_leg_area_in2 !== undefined;
  const avPlus2AtProv = hasStirrups ? (2 * (i.provided_stirrup_leg_area_in2 as number)) / (i.provided_stirrup_spacing_in as number) : 0;

  const transverseSteelDc = avPlus2AtReq <= 1e-12 ? 0 : avPlus2AtProv > 0 ? avPlus2AtReq / avPlus2AtProv : Number.POSITIVE_INFINITY;
  const transverseSteelOk = avPlus2AtReq <= 1e-12 || avPlus2AtProv >= avPlus2AtReq - 1e-9;

  // Stirrup spacing limits (§9.7.6.3.3 and Table 9.7.6.2.2)
  const sMaxTorsion = Math.min(pH / 8, 12);
  const vsReqLb = Math.max(0, vuLb / phi - vcLb);
  const vsThresholdLb = 4 * sqrtFcEff * bw * d;
  const sMaxShear = vsReqLb <= vsThresholdLb + 1e-9 ? Math.min(d / 2, 24) : Math.min(d / 4, 12);
  const sMaxGoverning = torsionCanBeNeglected ? sMaxShear : Math.min(sMaxTorsion, sMaxShear);
  const stirrupSpacingRequired = transverseRequired;
  const stirrupSpacingOk = !stirrupSpacingRequired || (hasStirrups && (i.provided_stirrup_spacing_in as number) <= sMaxGoverning + 1e-9);

  // Longitudinal torsional steel Al (§22.7.6.1, §9.6.4.3, §9.7.5)
  const alStrength = torsionCanBeNeglected ? 0 : atPerSReq * pH * (fytEff / fylEff) * cotTheta * cotTheta;
  const atPerSMinFloor = (25 * bw) / fytEff;
  const atPerSEff = Math.max(atPerSReq, atPerSMinFloor);
  const alMin = torsionCanBeNeglected ? 0 : Math.max(0, (5 * sqrtFcEff * aCp) / fylEff - atPerSEff * pH * (fytEff / fylEff));
  const alReq = Math.max(alStrength, alMin);
  const longitudinalSteelDc = alReq <= 1e-12 ? 0 : i.provided_al_in2 > 0 ? alReq / i.provided_al_in2 : Number.POSITIVE_INFINITY;

  const spacingForBarDia = i.provided_stirrup_spacing_in ?? sMaxTorsion;
  const minAlBarDia = torsionCanBeNeglected ? 0 : Math.max(spacingForBarDia / 24, 0.375);
  // A supplied area cannot establish the diameter or distribution of those bars.
  const alBarDiaOk = torsionCanBeNeglected ? true : i.provided_al_bar_dia_in === undefined ? null : i.provided_al_bar_dia_in >= minAlBarDia - 1e-9;
  const alSpacingOk = torsionCanBeNeglected ? true : i.provided_al_spacing_in === undefined ? null : i.provided_al_spacing_in <= MAX_AL_PERIMETER_SPACING_IN + 1e-9;
  const detailMissing = alBarDiaOk === null || alSpacingOk === null;
  const longitudinalFailure = i.provided_al_in2 < alReq - 1e-9 || alBarDiaOk === false || alSpacingOk === false;
  const longitudinalSteelOk = !longitudinalFailure && !detailMissing;

  const failedChecks: string[] = [];
  if (!sectionSizeOk) failedChecks.push("section_crushing");
  if (!transverseSteelOk) failedChecks.push("transverse_steel");
  if (!stirrupSpacingOk) failedChecks.push("stirrup_spacing");
  if (longitudinalFailure) failedChecks.push("longitudinal_steel");

  const status: RcBeamTorsionStatus = failedChecks.length ? "FAIL" : detailMissing ? "INCOMPLETE" : "PASS";
  const overallPass = status === "PASS";

  const finiteChecks = [
    aCp,
    pCp,
    x1,
    y1,
    aOh,
    pH,
    aO,
    sqrtFcEff,
    cotTheta,
    tThKipFt,
    phiTThKipFt,
    tCrKipFt,
    phiTCrKipFt,
    tuDesignKipFt,
    vcKips,
    shearStressPsi,
    torsionStressPsi,
    combinedStressPsi,
    maxAllowableStressPsi,
    sectionCrushingDc,
    atPerSReq,
    avPerSReq,
    avPlus2AtReq,
    sMaxGoverning,
    alStrength,
    alMin,
    alReq,
  ];
  if (!finiteChecks.every((n) => Number.isFinite(n))) throw new CalcRangeError();

  const finiteDcs = [
    sectionCrushingDc,
    Number.isFinite(transverseSteelDc) ? transverseSteelDc : 999,
    Number.isFinite(longitudinalSteelDc) ? longitudinalSteelDc : 999,
    stirrupSpacingRequired && hasStirrups ? (i.provided_stirrup_spacing_in as number) / sMaxGoverning : 0,
  ];
  const governingDc = Math.max(...finiteDcs);

  return {
    status,
    overall_pass: overallPass,
    failed_checks: failedChecks,
    mark: i.mark ?? null,
    section_type: sectionType,
    web_width_in: bw,
    total_depth_in: h,
    effective_depth_in: d,
    clear_cover_in: cover,
    stirrup_bar_dia_in: ds,
    flange_sides: flangeSides,
    flange_thickness_in: hasFlange ? hf : null,
    flange_width_input_in: hasFlange ? (i.flange_width_in as number) : null,
    effective_flange_overhang_in: effectiveFlangeOverhang,
    flange_overhang_limit_in: flangeOverhangLimit,
    flange_overhang_capped: flangeOverhangCapped,
    flange_neglected: flangeNeglected,
    a_cp_in2: aCp,
    p_cp_in: pCp,
    x1_in: x1,
    y1_in: y1,
    a_oh_in2: aOh,
    p_h_in: pH,
    a_o_in2: aO,
    fc_psi: i.fc_psi,
    sqrt_fc_eff_psi: sqrtFcEff,
    sqrt_fc_capped: sqrtFcCapped,
    lambda_concrete: i.lambda_concrete,
    fyt_input_psi: i.fyt_psi,
    fyt_eff_psi: fytEff,
    fyt_capped: fytCapped,
    fyl_input_psi: i.fyl_psi,
    fyl_eff_psi: fylEff,
    fyl_capped: fylCapped,
    theta_deg: i.theta_deg,
    cot_theta: cotTheta,
    phi,
    vu_kips: i.vu_kips,
    tu_kip_ft: i.tu_kip_ft,
    torsion_type: i.torsion_type,
    t_th_kip_ft: tThKipFt,
    phi_t_th_kip_ft: phiTThKipFt,
    torsion_can_be_neglected: torsionCanBeNeglected,
    t_cr_kip_ft: tCrKipFt,
    phi_t_cr_kip_ft: phiTCrKipFt,
    redistribution_applied: redistributionApplied,
    tu_design_kip_ft: tuDesignKipFt,
    vc_kips: vcKips,
    phi_vc_kips: phiVcKips,
    shear_stress_psi: shearStressPsi,
    torsion_stress_psi: torsionStressPsi,
    combined_stress_psi: combinedStressPsi,
    max_allowable_stress_psi: maxAllowableStressPsi,
    section_crushing_dc: sectionCrushingDc,
    section_size_ok: sectionSizeOk,
    at_per_s_req_in2_per_in: atPerSReq,
    av_per_s_req_in2_per_in: avPerSReq,
    av_plus_2at_per_s_strength_in2_per_in: avPlus2AtStrength,
    av_plus_2at_per_s_min_in2_per_in: avPlus2AtMin,
    av_plus_2at_per_s_req_in2_per_in: avPlus2AtReq,
    provided_stirrup_spacing_in: i.provided_stirrup_spacing_in ?? null,
    provided_stirrup_leg_area_in2: i.provided_stirrup_leg_area_in2 ?? null,
    av_plus_2at_per_s_prov_in2_per_in: avPlus2AtProv,
    transverse_steel_dc: Number.isFinite(transverseSteelDc) ? transverseSteelDc : 999,
    transverse_steel_ok: transverseSteelOk,
    s_max_torsion_in: sMaxTorsion,
    s_max_shear_in: sMaxShear,
    s_max_in: sMaxGoverning,
    stirrup_spacing_required: stirrupSpacingRequired,
    stirrup_spacing_ok: stirrupSpacingOk,
    al_strength_in2: alStrength,
    al_min_in2: alMin,
    al_req_in2: alReq,
    provided_al_in2: i.provided_al_in2,
    longitudinal_steel_dc: Number.isFinite(longitudinalSteelDc) ? longitudinalSteelDc : 999,
    min_al_bar_dia_in: minAlBarDia,
    max_al_perimeter_spacing_in: MAX_AL_PERIMETER_SPACING_IN,
    al_bar_dia_ok: alBarDiaOk,
    al_spacing_ok: alSpacingOk,
    longitudinal_steel_ok: longitudinalSteelOk,
    governing_dc: governingDc,
    material_source: i.material_source ?? "Calc inputs as given",
  };
}

type Output = CalcOutput<RcBeamTorsionResult>;

export function runRcBeamTorsion(i: RcBeamTorsionParsed): Output {
  const section = torsionSection(i);
  const r = solveTorsion(i, section);

  const values: CalcValueRow[] = [
    { key: "gross_area_acp", label: "Gross concrete area Acp", value: roundTo(r.a_cp_in2, 2), unit: "in2", cite: r.flange_sides > 0 ? [CITE_GIVEN, CITE_OVERHANG] : [CITE_GIVEN] },
    { key: "outer_perimeter_pcp", label: "Outer concrete perimeter pcp", value: roundTo(r.p_cp_in, 2), unit: "in", cite: r.flange_sides > 0 ? [CITE_GIVEN, CITE_OVERHANG] : [CITE_GIVEN] },
    { key: "effective_flange_overhang", label: "Effective flange overhang per side", value: roundTo(r.effective_flange_overhang_in, 2), unit: "in", cite: [CITE_OVERHANG] },
    { key: "flange_neglected", label: "Flange left out of Acp and pcp", value: r.flange_neglected, unit: null, cite: [CITE_OVERHANG] },
    { key: "stirrup_width_x", label: "Closed stirrup centerline width x1", value: roundTo(r.x1_in, 3), unit: "in", cite: [CITE_TUBE] },
    { key: "stirrup_depth_y", label: "Closed stirrup centerline depth y1", value: roundTo(r.y1_in, 3), unit: "in", cite: [CITE_TUBE] },
    { key: "enclosed_area_aoh", label: "Area enclosed by stirrup centerline Aoh", value: roundTo(r.a_oh_in2, 2), unit: "in2", cite: [CITE_TUBE] },
    { key: "stirrup_perimeter_ph", label: "Perimeter of stirrup centerline ph", value: roundTo(r.p_h_in, 2), unit: "in", cite: [CITE_TUBE] },
    { key: "shear_flow_area_ao", label: "Shear flow enclosed area Ao = 0.85 Aoh", value: roundTo(r.a_o_in2, 2), unit: "in2", cite: [CITE_TUBE] },
    { key: "sqrt_fc_eff", label: "Effective sqrt(f'c) (capped at 100 psi)", value: roundTo(r.sqrt_fc_eff_psi, 3), unit: "psi", cite: [CITE_SQRT_FC] },
    { key: "threshold_torsion_tth", label: "Threshold torsion Tth", value: roundTo(r.t_th_kip_ft, 3), unit: "kip.ft", cite: [CITE_TTH] },
    { key: "phi_threshold_torsion", label: "Design threshold torsion phi*Tth", value: roundTo(r.phi_t_th_kip_ft, 3), unit: "kip.ft", cite: [CITE_TTH, CITE_PHI, CITE_NEGLECT] },
    { key: "torsion_can_be_neglected", label: "Torsion can be neglected (Tu <= phi*Tth)", value: r.torsion_can_be_neglected, unit: null, cite: [CITE_NEGLECT] },
    { key: "cracking_torsion_tcr", label: "Cracking torsion Tcr", value: roundTo(r.t_cr_kip_ft, 3), unit: "kip.ft", cite: [CITE_TCR] },
    { key: "phi_cracking_torsion", label: "Design cracking torsion phi*Tcr", value: roundTo(r.phi_t_cr_kip_ft, 3), unit: "kip.ft", cite: [CITE_TCR, CITE_PHI] },
    { key: "redistribution_applied", label: "Compatibility torsion redistribution applied", value: r.redistribution_applied, unit: null, cite: [CITE_COMPATIBILITY, CITE_EQUILIBRIUM] },
    { key: "design_torsion_tu", label: "Design factored torsion Tu,design", value: roundTo(r.tu_design_kip_ft, 3), unit: "kip.ft", cite: [r.torsion_type === "compatibility" ? CITE_COMPATIBILITY : CITE_EQUILIBRIUM] },
    { key: "concrete_shear_vc", label: "Concrete shear strength Vc", value: roundTo(r.vc_kips, 2), unit: "kip", cite: [CITE_VC, CITE_SQRT_FC] },
    { key: "combined_stress_psi", label: "Combined shear + torsion stress", value: roundTo(r.combined_stress_psi, 2), unit: "psi", cite: [CITE_CRUSHING] },
    { key: "max_allowable_stress_psi", label: "Maximum allowable concrete stress", value: roundTo(r.max_allowable_stress_psi, 2), unit: "psi", cite: [CITE_CRUSHING, CITE_PHI] },
    { key: "section_crushing_dc", label: "Section crushing utilization", value: roundTo(r.section_crushing_dc, 3), unit: "ratio", cite: [CITE_CRUSHING] },
    { key: "section_size_ok", label: "Cross-sectional crushing check ok", value: r.section_size_ok, unit: null, cite: [CITE_CRUSHING] },
    { key: "required_at_per_s", label: "Required torsional stirrup leg At/s (in2/in)", value: roundTo(r.at_per_s_req_in2_per_in, 5), unit: "in", cite: [CITE_TUBE, CITE_FY_CAP] },
    { key: "required_av_per_s", label: "Required shear stirrup both legs Av/s (in2/in)", value: roundTo(r.av_per_s_req_in2_per_in, 5), unit: "in", cite: [CITE_VC, CITE_PHI] },
    { key: "min_transverse_per_s", label: "Minimum combined transverse (Av + 2At)/s (in2/in)", value: roundTo(r.av_plus_2at_per_s_min_in2_per_in, 5), unit: "in", cite: [CITE_MIN_TRANSVERSE, CITE_MIN_SHEAR] },
    { key: "required_transverse_per_s", label: "Governing required (Av + 2At)/s (in2/in)", value: roundTo(r.av_plus_2at_per_s_req_in2_per_in, 5), unit: "in", cite: [CITE_TUBE, CITE_MIN_TRANSVERSE] },
    { key: "provided_transverse_per_s", label: "Provided closed stirrups 2*Aleg/s (in2/in)", value: roundTo(r.av_plus_2at_per_s_prov_in2_per_in, 5), unit: "in", cite: [CITE_GIVEN] },
    { key: "transverse_steel_dc", label: "Transverse reinforcement utilization", value: roundTo(r.transverse_steel_dc, 3), unit: "ratio", cite: [CITE_TUBE, CITE_MIN_TRANSVERSE] },
    { key: "transverse_steel_ok", label: "Transverse closed stirrups check ok", value: r.transverse_steel_ok, unit: null, cite: [CITE_TUBE, CITE_MIN_TRANSVERSE] },
    { key: "max_stirrup_spacing_in", label: "Maximum stirrup spacing smax", value: roundTo(r.s_max_in, 2), unit: "in", cite: [CITE_SMAX_TORSION, CITE_SMAX_SHEAR] },
    { key: "stirrup_spacing_ok", label: "Stirrup spacing check ok", value: r.stirrup_spacing_ok, unit: null, cite: [CITE_SMAX_TORSION, CITE_SMAX_SHEAR] },
    { key: "required_al_strength", label: "Strength-required longitudinal steel Al", value: roundTo(r.al_strength_in2, 3), unit: "in2", cite: [CITE_TUBE, CITE_FY_CAP] },
    { key: "min_al_torsion", label: "Minimum longitudinal torsional steel Al,min", value: roundTo(r.al_min_in2, 3), unit: "in2", cite: [CITE_AL_MIN] },
    { key: "required_al_total", label: "Governing required longitudinal steel Al,req", value: roundTo(r.al_req_in2, 3), unit: "in2", cite: [CITE_TUBE, CITE_AL_MIN] },
    { key: "provided_al_total", label: "Provided longitudinal torsional steel Al", value: roundTo(r.provided_al_in2, 3), unit: "in2", cite: [CITE_GIVEN] },
    { key: "longitudinal_steel_dc", label: "Longitudinal torsional steel utilization", value: roundTo(r.longitudinal_steel_dc, 3), unit: "ratio", cite: [CITE_TUBE, CITE_AL_MIN] },
    { key: "min_al_bar_dia_in", label: "Minimum longitudinal torsion bar diameter", value: roundTo(r.min_al_bar_dia_in, 3), unit: "in", cite: [CITE_AL_DETAIL] },
    { key: "max_al_perimeter_spacing_in", label: "Maximum longitudinal bar perimeter spacing", value: r.max_al_perimeter_spacing_in, unit: "in", cite: [CITE_AL_DETAIL] },
    { key: "longitudinal_steel_ok", label: "Longitudinal torsional steel check ok", value: r.longitudinal_steel_ok, unit: null, cite: [CITE_TUBE, CITE_AL_MIN, CITE_AL_DETAIL] },
    { key: "overall_pass", label: "Overall ACI 318-19 torsion & shear pass", value: r.overall_pass, unit: null, cite: [CITE_CRUSHING, CITE_TUBE, CITE_AL_MIN, CITE_SMAX_TORSION] },
    { key: "status", label: "Governing torsion & shear check status", value: r.status, unit: null, cite: [CITE_CRUSHING, CITE_TUBE, CITE_AL_MIN, CITE_SMAX_TORSION] },
  ];

  const flangeDesc = r.flange_neglected
    ? ` (flange ${r.flange_thickness_in} in thick left out: it would lower Acp^2/pcp)`
    : r.flange_sides > 0
      ? ` + ${r.flange_sides} overhanging flange(s) of eff. projection ${roundTo(r.effective_flange_overhang_in, 2)} in x ${r.flange_thickness_in} in (limit ${roundTo(r.flange_overhang_limit_in ?? 0, 2)} in)`
      : " (rectangular)";

  const steps: CalcStepRow[] = [
    {
      label: "Section & closed stirrup geometry",
      detail: `bw = ${r.web_width_in} in, h = ${r.total_depth_in} in, d = ${r.effective_depth_in} in${flangeDesc}; Acp = ${roundTo(r.a_cp_in2, 2)} in2, pcp = ${roundTo(r.p_cp_in, 2)} in; cover = ${r.clear_cover_in} in, ds = ${r.stirrup_bar_dia_in} in -> x1 = ${roundTo(r.x1_in, 3)} in, y1 = ${roundTo(r.y1_in, 3)} in, Aoh = ${roundTo(r.a_oh_in2, 2)} in2, ph = ${roundTo(r.p_h_in, 2)} in, Ao = 0.85*Aoh = ${roundTo(r.a_o_in2, 2)} in2`,
      cite: r.flange_sides > 0 ? [CITE_GIVEN, CITE_OVERHANG, CITE_TUBE] : [CITE_GIVEN, CITE_TUBE],
    },
    {
      label: "Threshold & cracking torsion",
      detail: `Tth = ${roundTo(r.t_th_kip_ft, 3)} kip-ft (phi*Tth = ${roundTo(r.phi_t_th_kip_ft, 3)} kip-ft); Tcr = ${roundTo(r.t_cr_kip_ft, 3)} kip-ft (phi*Tcr = ${roundTo(r.phi_t_cr_kip_ft, 3)} kip-ft); Tu = ${roundTo(r.tu_kip_ft, 3)} kip-ft (${r.torsion_type}) -> ${r.torsion_can_be_neglected ? "torsion neglected (Tu <= phi*Tth)" : r.redistribution_applied ? `compatibility redistribution applied, Tu,design = ${roundTo(r.tu_design_kip_ft, 3)} kip-ft` : `Tu,design = ${roundTo(r.tu_design_kip_ft, 3)} kip-ft`}`,
      cite: [CITE_TTH, CITE_TCR, CITE_NEGLECT, r.torsion_type === "compatibility" ? CITE_COMPATIBILITY : CITE_EQUILIBRIUM],
    },
    {
      label: "Cross-sectional crushing check",
      detail: `Vc = ${roundTo(r.vc_kips, 2)} kip; vu = ${roundTo(r.shear_stress_psi, 2)} psi, vtu = ${roundTo(r.torsion_stress_psi, 2)} psi -> sqrt(vu^2 + vtu^2) = ${roundTo(r.combined_stress_psi, 2)} psi vs max ${roundTo(r.max_allowable_stress_psi, 2)} psi (D/C = ${roundTo(r.section_crushing_dc, 3)}) -> ${r.section_size_ok ? "OK" : "FAIL"}`,
      cite: [CITE_CRUSHING, CITE_VC, CITE_PHI],
    },
    {
      label: "Closed transverse stirrups & spacing",
      detail: `At/s = ${roundTo(r.at_per_s_req_in2_per_in, 5)} in2/in (theta = ${r.theta_deg} deg), Av/s = ${roundTo(r.av_per_s_req_in2_per_in, 5)} in2/in; req (Av + 2At)/s = ${roundTo(r.av_plus_2at_per_s_req_in2_per_in, 5)} in2/in (min ${roundTo(r.av_plus_2at_per_s_min_in2_per_in, 5)}) vs prov ${roundTo(r.av_plus_2at_per_s_prov_in2_per_in, 5)} in2/in; smax = ${roundTo(r.s_max_in, 2)} in (torsion ${roundTo(r.s_max_torsion_in, 2)}, shear ${roundTo(r.s_max_shear_in, 2)}) vs prov ${r.provided_stirrup_spacing_in ?? "none"}`,
      cite: [CITE_TUBE, CITE_MIN_TRANSVERSE, CITE_SMAX_TORSION, CITE_SMAX_SHEAR],
    },
    {
      label: "Longitudinal torsional reinforcement",
      detail: `Al,strength = ${roundTo(r.al_strength_in2, 3)} in2, Al,min = ${roundTo(r.al_min_in2, 3)} in2 -> Al,req = ${roundTo(r.al_req_in2, 3)} in2 vs prov ${roundTo(r.provided_al_in2, 3)} in2 (D/C = ${roundTo(r.longitudinal_steel_dc, 3)}); min bar dia = ${roundTo(r.min_al_bar_dia_in, 3)} in, max perimeter spacing = ${r.max_al_perimeter_spacing_in} in`,
      cite: [CITE_TUBE, CITE_AL_MIN, CITE_AL_DETAIL],
    },
  ];

  const issues: CalcIssueRow[] = [];
  if (!r.section_size_ok) {
    issues.push({
      severity: "error",
      message: `Cross-sectional crushing FAIL (ACI 318-19 22.7.7.1(a)): combined shear + torsion stress ${roundTo(r.combined_stress_psi, 2)} psi exceeds limit ${roundTo(r.max_allowable_stress_psi, 2)} psi (D/C = ${roundTo(r.section_crushing_dc, 3)}). Enlarge section dimensions or increase f'c.`,
      cite: [CITE_CRUSHING, CITE_PHI],
    });
  }
  if (!r.transverse_steel_ok) {
    issues.push({
      severity: "error",
      message: `Closed transverse stirrups FAIL (ACI 318-19 22.7.6.1 / 9.6.4.2): provided (Av + 2At)/s = ${roundTo(r.av_plus_2at_per_s_prov_in2_per_in, 5)} in2/in is below required ${roundTo(r.av_plus_2at_per_s_req_in2_per_in, 5)} in2/in.`,
      cite: [CITE_TUBE, CITE_MIN_TRANSVERSE],
    });
  }
  if (!r.stirrup_spacing_ok) {
    issues.push({
      severity: "error",
      message: `Stirrup spacing FAIL (ACI 318-19 9.7.6.3.3 / Table 9.7.6.2.2): provided spacing ${r.provided_stirrup_spacing_in ?? "none"} in exceeds smax = ${roundTo(r.s_max_in, 2)} in.`,
      cite: [CITE_SMAX_TORSION, CITE_SMAX_SHEAR],
    });
  }
  if (r.al_bar_dia_ok === null || r.al_spacing_ok === null) {
    const missing = [r.al_bar_dia_ok === null && "bar diameter", r.al_spacing_ok === null && "maximum perimeter spacing"].filter(Boolean);
    issues.push({ severity: "warning", message: "Provide longitudinal torsion " + missing.join(" and ") + " to finish the check.", cite: [CITE_AL_DETAIL] });
  }
  if (r.failed_checks.includes("longitudinal_steel")) {
    issues.push({
      severity: "error",
      message: `Longitudinal torsional reinforcement FAIL (ACI 318-19 22.7.6.1 / 9.6.4.3 / 9.7.5): provided Al = ${roundTo(r.provided_al_in2, 3)} in2 vs required ${roundTo(r.al_req_in2, 3)} in2${r.al_bar_dia_ok === false ? `; bar diameter below min ${roundTo(r.min_al_bar_dia_in, 3)} in` : ""}${r.al_spacing_ok === false ? `; perimeter bar spacing exceeds 12 in` : ""}.`,
      cite: [CITE_TUBE, CITE_AL_MIN, CITE_AL_DETAIL],
    });
  }
  if (r.redistribution_applied) {
    issues.push({
      severity: "info",
      message: `Compatibility torsion reduction applied (ACI 318-19 22.7.3.2): Tu = ${roundTo(r.tu_kip_ft, 2)} kip-ft reduced to phi*Tcr = ${roundTo(r.phi_t_cr_kip_ft, 2)} kip-ft. Ensure adjoining members are designed for redistributed bending moments and shears.`,
      cite: [CITE_COMPATIBILITY],
    });
  }
  if (r.torsion_can_be_neglected) {
    issues.push({
      severity: "info",
      message: `Torsion may be neglected (ACI 318-19 22.7.1.1): Tu = ${roundTo(r.tu_kip_ft, 2)} kip-ft <= phi*Tth = ${roundTo(r.phi_t_th_kip_ft, 2)} kip-ft; zero torsional stirrups and zero longitudinal torsional steel required.`,
      cite: [CITE_NEGLECT, CITE_TTH],
    });
  }
  if (r.flange_neglected) {
    const withFlange = roundTo(section.flanged.ratio, 1);
    const web = roundTo(section.web.ratio, 1);
    const comparison = withFlange === web
      ? `both values round to ${web} in3, but the flange lowers Acp^2/pcp before rounding`
      : `with it, Acp^2/pcp would be ${withFlange} in3, below ${web} in3 for the web alone`;
    issues.push({
      severity: "info",
      message: `Flange left out (ACI 318-19 9.2.4.4): ${comparison}. Torsion is checked on the web alone.`,
      cite: [CITE_OVERHANG],
    });
  }
  if (r.flange_overhang_capped) {
    issues.push({
      severity: "info",
      message: `Flange overhang capped per ACI 318-19 9.2.4.4 from ${r.flange_width_input_in} in to min(h - hf, 4*hf) = ${roundTo(r.effective_flange_overhang_in, 2)} in per side.`,
      cite: [CITE_OVERHANG],
    });
  }
  if (r.sqrt_fc_capped) {
    issues.push({
      severity: "info",
      message: `sqrt(f'c) = ${roundTo(Math.sqrt(r.fc_psi), 2)} psi capped at 100 psi per ACI 318-19 22.7.2.1.`,
      cite: [CITE_SQRT_FC],
    });
  }
  if (r.fyt_capped || r.fyl_capped) {
    issues.push({
      severity: "warning",
      message: `Torsional reinforcement yield strength capped at 60,000 psi per ACI 318-19 Table 20.2.2.4(a) (input fyt = ${r.fyt_input_psi} psi, fyl = ${r.fyl_input_psi} psi).`,
      cite: [CITE_FY_CAP],
    });
  }
  issues.push({ severity: "info", message: RC_BEAM_TORSION_SCOPE_NOTE, cite: [CITE_TUBE, CITE_CRUSHING] });
  issues.push({ severity: "info", message: RC_BEAM_TORSION_INPUTS_NOTE, cite: [] });

  return { values, steps, issues, detail: r };
}

export const RC_BEAM_TORSION_EXAMPLE: RcBeamTorsionInput = {
  mark: "SP-1",
  web_width_in: 18,
  total_depth_in: 30,
  effective_depth_in: 27.5,
  clear_cover_in: 1.5,
  stirrup_bar_dia_in: 0.5,
  fc_psi: 5000,
  lambda_concrete: 1,
  fyt_psi: 60_000,
  fyl_psi: 60_000,
  theta_deg: 45,
  vu_kips: 45,
  tu_kip_ft: 35,
  torsion_type: "equilibrium",
  provided_stirrup_spacing_in: 6,
  provided_stirrup_leg_area_in2: 0.2,
  provided_al_in2: 2.2,
  provided_al_bar_dia_in: 0.5,
  provided_al_spacing_in: 9,
  material_source: "Synthetic structural notes (5,000 psi NWC, ASTM A615 Gr. 60)",
};

export const RC_BEAM_TORSION_CALC = defineCalc({
  id: RC_BEAM_TORSION_CALC_ID,
  version: RC_BEAM_TORSION_CALC_VERSION,
  domain: "struct",
  title: "ACI 318-19 RC beam combined torsion & shear",
  summary:
    "Reinforced concrete rectangular and flanged L/T-spandrel beam combined torsion and shear per ACI 318-19 §22.7, §9.5.4, §9.6.4, §9.7.5, and §9.7.6.3: §9.2.4.4 flanges (capped, or left out where they lower Acp^2/pcp), threshold torsion Tth, cracking torsion Tcr, compatibility vs equilibrium torsion redistribution, solid-section crushing interaction, thin-walled tube closed transverse stirrups (At/s + Av/(2s)), smax, and longitudinal torsional steel Al.",
  codeFamily: null,
  needsModel: false,
  input: rcBeamTorsionInputSchema,
  example: RC_BEAM_TORSION_EXAMPLE,
  references: RC_BEAM_TORSION_REFERENCES,
  run: (input) => runRcBeamTorsion(input),
});
