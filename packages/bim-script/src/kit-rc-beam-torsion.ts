// SPDX-License-Identifier: Apache-2.0
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

const RC_BEAM_TORSION_CALC_ID = "struct.rc_beam_torsion" as const;

export type RcBeamTorsionType = "equilibrium" | "compatibility";
export type RcBeamTorsionStatus = "PASS" | "FAIL" | "INCOMPLETE";
export type RcBeamTorsionSectionType = "rectangular" | "l_spandrel" | "t_beam";

export interface RcBeamTorsionSpec {
  readonly mark?: string;
  readonly web_width_in: number;
  readonly total_depth_in: number;
  readonly effective_depth_in: number;
  readonly clear_cover_in?: number;
  readonly stirrup_bar_dia_in?: number;
  readonly flange_width_in?: number;
  readonly flange_thickness_in?: number;
  readonly flange_sides?: 1 | 2;
  readonly fc_psi: number;
  readonly lambda_concrete?: number;
  readonly fyt_psi?: number;
  readonly fyl_psi?: number;
  readonly theta_deg?: number;
  readonly vc_reduction_factor?: number;
  readonly vu_kips: number;
  readonly tu_kip_ft: number;
  readonly torsion_type?: RcBeamTorsionType;
  readonly provided_stirrup_spacing_in?: number;
  readonly provided_stirrup_leg_area_in2?: number;
  readonly provided_al_in2?: number;
  readonly provided_al_bar_dia_in?: number;
  readonly provided_al_spacing_in?: number;
  readonly material_source?: string;
}

export interface RcBeamTorsionBlockSpec extends RcBeamTorsionSpec {
  readonly title?: string;
}

export interface RcBeamTorsionResult {
  readonly status: RcBeamTorsionStatus;
  readonly overall_pass: boolean;
  readonly failed_checks: readonly string[];
  readonly mark: string | null;
  readonly section_type: RcBeamTorsionSectionType;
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

export interface RcBeamTorsionCheckResult {
  readonly calc: "struct.rc_beam_torsion";
  readonly status: RcBeamTorsionStatus;
  readonly detail: RcBeamTorsionResult;
  readonly calculation: ReturnType<ScriptContext["calc"]>;
}

export interface RcBeamTorsionBlockResult {
  readonly template: "struct.rc_beam_torsion";
  readonly title: string;
  readonly options: Readonly<Record<string, string | number>>;
}

const RC_BEAM_TORSION_SPEC_FIELDS = knownOptionKeys<RcBeamTorsionSpec>({
  mark: true,
  web_width_in: true,
  total_depth_in: true,
  effective_depth_in: true,
  clear_cover_in: true,
  stirrup_bar_dia_in: true,
  flange_width_in: true,
  flange_thickness_in: true,
  flange_sides: true,
  fc_psi: true,
  lambda_concrete: true,
  fyt_psi: true,
  fyl_psi: true,
  theta_deg: true,
  vc_reduction_factor: true,
  vu_kips: true,
  tu_kip_ft: true,
  torsion_type: true,
  provided_stirrup_spacing_in: true,
  provided_stirrup_leg_area_in2: true,
  provided_al_in2: true,
  provided_al_bar_dia_in: true,
  provided_al_spacing_in: true,
  material_source: true,
});

const RC_BEAM_TORSION_BLOCK_FIELDS = knownOptionKeys<RcBeamTorsionBlockSpec>({
  mark: true,
  web_width_in: true,
  total_depth_in: true,
  effective_depth_in: true,
  clear_cover_in: true,
  stirrup_bar_dia_in: true,
  flange_width_in: true,
  flange_thickness_in: true,
  flange_sides: true,
  fc_psi: true,
  lambda_concrete: true,
  fyt_psi: true,
  fyl_psi: true,
  theta_deg: true,
  vc_reduction_factor: true,
  vu_kips: true,
  tu_kip_ft: true,
  torsion_type: true,
  provided_stirrup_spacing_in: true,
  provided_stirrup_leg_area_in2: true,
  provided_al_in2: true,
  provided_al_bar_dia_in: true,
  provided_al_spacing_in: true,
  material_source: true,
  title: true,
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Check a reinforced concrete rectangular or flanged L/T-spandrel beam for
 * combined torsion and shear per ACI 318-19 §22.7, §9.5.4, §9.6.4, §9.7.5, and
 * §9.7.6.3 (`struct.rc_beam_torsion`). Read-only.
 */
function rcBeamTorsion(ctx: ScriptContext, spec: RcBeamTorsionSpec): RcBeamTorsionCheckResult {
  assertKnownOptions(spec, RC_BEAM_TORSION_SPEC_FIELDS, "structural.rcBeamTorsion");
  if (!isRecord(spec)) throw new ScriptRunError("structural.rcBeamTorsion requires a specification object.");
  const calculation = ctx.calc({ calc: RC_BEAM_TORSION_CALC_ID, inputs: spec });
  if (!calculation.ok) throw new ScriptRunError(`struct.rc_beam_torsion did not run: ${calculation.reason}`);
  const detail = calculation.run.detail as RcBeamTorsionResult;
  return { calc: RC_BEAM_TORSION_CALC_ID, status: detail.status, detail, calculation };
}

function validateBlockScalars(raw: RcBeamTorsionSpec): Record<string, string | number> {
  const mustBePositive = (val: unknown, name: string) => {
    if (typeof val !== "number" || !Number.isFinite(val) || val <= 0) {
      throw new ScriptRunError(`structural.rcBeamTorsionBlock: ${name} must be a positive finite number.`);
    }
  };
  const mustBeNonNeg = (val: unknown, name: string) => {
    if (typeof val !== "number" || !Number.isFinite(val) || val < 0) {
      throw new ScriptRunError(`structural.rcBeamTorsionBlock: ${name} must be a non-negative finite number.`);
    }
  };
  mustBePositive(raw.web_width_in, "web_width_in");
  mustBePositive(raw.total_depth_in, "total_depth_in");
  mustBePositive(raw.effective_depth_in, "effective_depth_in");
  if (raw.effective_depth_in >= raw.total_depth_in) {
    throw new ScriptRunError("structural.rcBeamTorsionBlock: effective_depth_in must be less than total_depth_in.");
  }
  mustBePositive(raw.fc_psi, "fc_psi");
  mustBeNonNeg(raw.vu_kips, "vu_kips");
  mustBeNonNeg(raw.tu_kip_ft, "tu_kip_ft");
  const hasFlangeW = raw.flange_width_in !== undefined;
  const hasFlangeT = raw.flange_thickness_in !== undefined;
  if (hasFlangeW !== hasFlangeT) {
    throw new ScriptRunError("structural.rcBeamTorsionBlock: provide flange_width_in and flange_thickness_in together.");
  }
  const hasSpacing = raw.provided_stirrup_spacing_in !== undefined;
  const hasLegArea = raw.provided_stirrup_leg_area_in2 !== undefined;
  if (hasSpacing !== hasLegArea) {
    throw new ScriptRunError("structural.rcBeamTorsionBlock: provide provided_stirrup_spacing_in and provided_stirrup_leg_area_in2 together.");
  }
  if (raw.torsion_type !== undefined && raw.torsion_type !== "equilibrium" && raw.torsion_type !== "compatibility") {
    throw new ScriptRunError('structural.rcBeamTorsionBlock: torsion_type must be "equilibrium" or "compatibility".');
  }
  const options: Record<string, string | number> = {};
  for (const [field, val] of Object.entries(raw)) {
    if (val === undefined) continue;
    if (typeof val === "number" || typeof val === "string") {
      options[field] = val;
    } else {
      throw new ScriptRunError(`structural.rcBeamTorsionBlock: ${field} must be a string or number.`);
    }
  }
  return options;
}

/**
 * Build a live `struct.rc_beam_torsion` ACI 318-19 calculation sheet block spec
 * (`{ template, title, options }`) ready for `documents.placeCalcBlock`.
 */
function rcBeamTorsionBlock(spec: RcBeamTorsionBlockSpec): RcBeamTorsionBlockResult {
  assertKnownOptions(spec, RC_BEAM_TORSION_BLOCK_FIELDS, "structural.rcBeamTorsionBlock");
  if (!isRecord(spec)) throw new ScriptRunError("structural.rcBeamTorsionBlock requires a specification object.");
  const { title, ...rawInputs } = spec;
  const options = validateBlockScalars(rawInputs);
  const cleanMark = typeof rawInputs.mark === "string" && rawInputs.mark.trim() ? rawInputs.mark.trim() : undefined;
  const resolvedTitle =
    typeof title === "string" && title.trim()
      ? title.trim()
      : cleanMark
        ? `ACI 318-19 RC BEAM TORSION & SHEAR — ${cleanMark.toUpperCase()}`
        : "ACI 318-19 RC BEAM COMBINED TORSION & SHEAR";
  return { template: RC_BEAM_TORSION_CALC_ID, title: resolvedTitle, options };
}

export const rcBeamTorsionKit = Object.freeze({ rcBeamTorsion, rcBeamTorsionBlock });
