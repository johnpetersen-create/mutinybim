// SPDX-License-Identifier: Apache-2.0
import type { CalcSheetBuildRequest, CalcSheetInput, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import { CalcRangeError, roundTo } from "./calc-inputs";
import { printableCalcText } from "./calc-words";
import {
  RC_BEAM_TORSION_CALC_ID,
  RC_BEAM_TORSION_INPUTS_NOTE,
  RC_BEAM_TORSION_SCOPE_NOTE,
  rcBeamTorsionInputSchema,
  runRcBeamTorsion,
  type RcBeamTorsionInput,
} from "./rc-beam-torsion";

/**
 * `struct.rc_beam_torsion` as a live calculation block on a sheet (ACI 318-19 §22.7).
 * All block options are flat scalars for deterministic sheet storage and rendering.
 */

export const RC_BEAM_TORSION_SHEET_ID = RC_BEAM_TORSION_CALC_ID;

export const RC_BEAM_TORSION_NUMBER_FIELDS = [
  "web_width_in",
  "total_depth_in",
  "effective_depth_in",
  "clear_cover_in",
  "stirrup_bar_dia_in",
  "flange_width_in",
  "flange_thickness_in",
  "flange_sides",
  "fc_psi",
  "lambda_concrete",
  "fyt_psi",
  "fyl_psi",
  "theta_deg",
  "vc_reduction_factor",
  "vu_kips",
  "tu_kip_ft",
  "provided_stirrup_spacing_in",
  "provided_stirrup_leg_area_in2",
  "provided_al_in2",
  "provided_al_bar_dia_in",
  "provided_al_spacing_in",
] as const;

export const RC_BEAM_TORSION_STRING_FIELDS = ["mark", "torsion_type", "material_source"] as const;

const KNOWN_FIELDS = new Set<string>([
  ...RC_BEAM_TORSION_NUMBER_FIELDS,
  ...RC_BEAM_TORSION_STRING_FIELDS,
  "useBuiltinFallback",
]);

const fmt = (v: number, places = 2) =>
  roundTo(v, places).toLocaleString("en-US", { minimumFractionDigits: places, maximumFractionDigits: places });

/** Clean sheet text: printable glyphs and never a pipe character (`|`) in cell text. */
const text = (s: string) =>
  printableCalcText(s)
    .replace(/\|/g, ";")
    .replace(/≥/g, ">=")
    .replace(/≤/g, "<=")
    .replace(/§/g, "");

/** Convert typed `RcBeamTorsionInput` into flat scalar block options for `documents.placeCalcBlock`. */
export function rcBeamTorsionSheetOptions(
  input: RcBeamTorsionInput,
): { readonly options: Record<string, string | number> } | { readonly refused: string } {
  const parsed = rcBeamTorsionInputSchema.safeParse(input);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      refused: `The RC beam torsion block's inputs aren't valid: ${first ? `${first.path.join(".") || "inputs"}: ${first.message}` : "check them"}`,
    };
  }
  const i = parsed.data;
  const options: Record<string, string | number> = {
    web_width_in: i.web_width_in,
    total_depth_in: i.total_depth_in,
    effective_depth_in: i.effective_depth_in,
    clear_cover_in: i.clear_cover_in,
    stirrup_bar_dia_in: i.stirrup_bar_dia_in,
    fc_psi: i.fc_psi,
    lambda_concrete: i.lambda_concrete,
    fyt_psi: i.fyt_psi,
    fyl_psi: i.fyl_psi,
    theta_deg: i.theta_deg,
    vc_reduction_factor: i.vc_reduction_factor,
    vu_kips: i.vu_kips,
    tu_kip_ft: i.tu_kip_ft,
    torsion_type: i.torsion_type,
    provided_al_in2: i.provided_al_in2,
  };
  if (i.mark !== undefined) options.mark = i.mark;
  if (i.flange_width_in !== undefined) options.flange_width_in = i.flange_width_in;
  if (i.flange_thickness_in !== undefined) options.flange_thickness_in = i.flange_thickness_in;
  if (i.flange_width_in !== undefined) options.flange_sides = i.flange_sides;
  if (i.provided_stirrup_spacing_in !== undefined) options.provided_stirrup_spacing_in = i.provided_stirrup_spacing_in;
  if (i.provided_stirrup_leg_area_in2 !== undefined) options.provided_stirrup_leg_area_in2 = i.provided_stirrup_leg_area_in2;
  if (i.provided_al_bar_dia_in !== undefined) options.provided_al_bar_dia_in = i.provided_al_bar_dia_in;
  if (i.provided_al_spacing_in !== undefined) options.provided_al_spacing_in = i.provided_al_spacing_in;
  if (i.material_source !== undefined) options.material_source = i.material_source;
  return { options };
}

/** Rebuild structured `struct.rc_beam_torsion` calc inputs from flat sheet block options. */
export function rcBeamTorsionInputsFromOptions(
  options: Readonly<Record<string, unknown>> | undefined,
): { readonly inputs: Record<string, unknown> } | { readonly refused: string } {
  const opts = options ?? {};
  const unknown = Object.keys(opts)
    .filter((f) => !KNOWN_FIELDS.has(f))
    .sort();
  if (unknown.length > 0) {
    return {
      refused: `The RC beam torsion block doesn't take ${unknown.join(", ")}: give web_width_in, total_depth_in, effective_depth_in, fc_psi, vu_kips, tu_kip_ft, torsion_type, and optional cover, flange, steel, and reinforcement parameters`,
    };
  }
  const inputs: Record<string, unknown> = {};
  for (const field of RC_BEAM_TORSION_NUMBER_FIELDS) {
    if (opts[field] !== undefined) inputs[field] = opts[field];
  }
  for (const field of RC_BEAM_TORSION_STRING_FIELDS) {
    if (opts[field] !== undefined) inputs[field] = opts[field];
  }
  return { inputs };
}

export function rcBeamTorsionSheetSpec(request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const read = rcBeamTorsionInputsFromOptions(request.options);
  if ("refused" in read) return read;
  const parsed = rcBeamTorsionInputSchema.safeParse(read.inputs);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      refused: `The RC beam torsion block's options aren't complete: ${first ? `${first.path.join(".") || "options"}: ${first.message}` : "check them"}`,
    };
  }
  const i = parsed.data;
  let r: ReturnType<typeof runRcBeamTorsion>["detail"];
  try {
    r = runRcBeamTorsion(i).detail;
  } catch (error) {
    if (error instanceof CalcRangeError) return { refused: error.message };
    throw error;
  }

  const mark = typeof request.options?.mark === "string" && request.options.mark.trim() ? request.options.mark.trim() : i.mark;
  const typed = (key: string, label: string, unit: string, value: number, basis: string, maximumFractionDigits = 20): CalcSheetInput => ({
    key,
    label: text(label),
    unit,
    bind: { from: "typed", value },
    basis: text(basis),
    maximumFractionDigits,
  });

  const sectionLabel = r.flange_neglected
    ? `flange left out (9.2.4.4): web only ${fmt(r.web_width_in, 1)} x ${fmt(r.total_depth_in, 1)} in; ${r.flange_sides} x ${fmt(r.flange_width_input_in ?? 0, 1)} in overhang, ${fmt(r.flange_thickness_in ?? 0, 1)} in thick, lowers Acp^2/pcp`
    : r.section_type === "l_spandrel"
      ? `L-spandrel bw=${fmt(r.web_width_in, 1)} in, h=${fmt(r.total_depth_in, 1)} in, eff overhang ${fmt(r.effective_flange_overhang_in, 1)} x ${fmt(r.flange_thickness_in ?? 0, 1)} in`
      : r.section_type === "t_beam"
        ? `T-beam bw=${fmt(r.web_width_in, 1)} in, h=${fmt(r.total_depth_in, 1)} in, 2 overhangs ${fmt(r.effective_flange_overhang_in, 1)} x ${fmt(r.flange_thickness_in ?? 0, 1)} in`
        : `Rectangular ${fmt(r.web_width_in, 1)} x ${fmt(r.total_depth_in, 1)} in (d = ${fmt(r.effective_depth_in, 2)} in)`;

  const inputs: CalcSheetInput[] = [
    typed("acp", "Gross area Acp", "in2", roundTo(r.a_cp_in2, 2), `${sectionLabel}; pcp = ${fmt(r.p_cp_in, 1)} in`, 2),
    typed("aoh", "Stirrup enclosed area Aoh", "in2", roundTo(r.a_oh_in2, 2), `x1 = ${fmt(r.x1_in, 2)} in, y1 = ${fmt(r.y1_in, 2)} in, ph = ${fmt(r.p_h_in, 1)} in, Ao = ${fmt(r.a_o_in2, 1)} in2`, 2),
    typed("fc", "Concrete f'c", "psi", r.fc_psi, `${r.material_source}; lambda = ${r.lambda_concrete}, eff sqrt(f'c) = ${fmt(r.sqrt_fc_eff_psi, 2)} psi`, 0),
    typed("fyt", "Steel yield fyt / fyl", "psi", r.fyt_eff_psi, `fyl eff = ${fmt(r.fyl_eff_psi, 0)} psi, theta = ${fmt(r.theta_deg, 1)} deg`, 0),
    typed("vu", "Factored shear Vu", "kip", r.vu_kips, `Vc = ${fmt(r.vc_kips, 2)} kip, phi Vc = ${fmt(r.phi_vc_kips, 2)} kip`, 2),
    typed("tu", "Factored torsion Tu", "kip.ft", r.tu_kip_ft, `${r.torsion_type} torsion; Tu,design = ${fmt(r.tu_design_kip_ft, 2)} kip-ft`, 2),
    typed("comb_stress", "Combined stress sqrt(vu^2+vtu^2)", "psi", roundTo(r.combined_stress_psi, 2), `vu = ${fmt(r.shear_stress_psi, 1)} psi, vtu = ${fmt(r.torsion_stress_psi, 1)} psi`, 2),
    typed("max_stress", "Max allowable stress (22.7.7.1)", "psi", roundTo(r.max_allowable_stress_psi, 2), "phi*(Vc/(bw*d) + 8*sqrt(f'c))", 2),
  ];

  const torsionThresholdsRows: string[][] = [
    [
      "Threshold torsion (22.7.4)",
      `Tu = ${fmt(r.tu_kip_ft, 2)} kip-ft`,
      `phi Tth = ${fmt(r.phi_t_th_kip_ft, 2)} kip-ft (Tth ${fmt(r.t_th_kip_ft, 2)})`,
      r.torsion_can_be_neglected ? "Neglect torsion" : "Torsion required",
    ],
    [
      "Cracking torsion (22.7.5)",
      `Mode: ${r.torsion_type}`,
      `phi Tcr = ${fmt(r.phi_t_cr_kip_ft, 2)} kip-ft (Tcr ${fmt(r.t_cr_kip_ft, 2)})`,
      r.redistribution_applied ? `Reduced to ${fmt(r.tu_design_kip_ft, 2)} kip-ft` : `Unreduced ${fmt(r.tu_design_kip_ft, 2)} kip-ft`,
    ],
  ];

  const designCheckRows: string[][] = [
    [
      "Section crushing (22.7.7.1)",
      `${fmt(r.combined_stress_psi, 1)} psi`,
      `${fmt(r.max_allowable_stress_psi, 1)} psi`,
      fmt(r.section_crushing_dc, 3),
      r.section_size_ok ? "PASS" : "FAIL",
    ],
    [
      "Closed stirrups (Av+2At)/s",
      `${fmt(r.av_plus_2at_per_s_prov_in2_per_in, 4)} in2/in`,
      `${fmt(r.av_plus_2at_per_s_req_in2_per_in, 4)} in2/in (At/s ${fmt(r.at_per_s_req_in2_per_in, 4)}, Av/s ${fmt(r.av_per_s_req_in2_per_in, 4)})`,
      r.transverse_steel_dc < 999 ? fmt(r.transverse_steel_dc, 3) : "N/P",
      r.transverse_steel_ok ? "PASS" : "FAIL",
    ],
    [
      "Stirrup spacing (9.7.6.3.3)",
      r.provided_stirrup_spacing_in !== null ? `s = ${fmt(r.provided_stirrup_spacing_in, 2)} in` : "None",
      `smax = ${fmt(r.s_max_in, 2)} in (ph/8 = ${fmt(r.p_h_in / 8, 2)} in)`,
      r.stirrup_spacing_required && r.provided_stirrup_spacing_in !== null ? fmt(r.provided_stirrup_spacing_in / r.s_max_in, 3) : "n/a",
      r.stirrup_spacing_ok ? "PASS" : "FAIL",
    ],
    [
      "Longitudinal steel Al (9.6.4.3)",
      `${fmt(r.provided_al_in2, 2)} in2`,
      `req ${fmt(r.al_req_in2, 2)} in2 (str ${fmt(r.al_strength_in2, 2)}, min ${fmt(r.al_min_in2, 2)}; db >= ${fmt(r.min_al_bar_dia_in, 3)} in)`,
      r.longitudinal_steel_dc < 999 ? fmt(r.longitudinal_steel_dc, 3) : "N/P",
      r.longitudinal_steel_ok ? "PASS" : r.failed_checks.includes("longitudinal_steel") ? "FAIL" : "INCOMPLETE",
    ],
  ];

  const summaryRows: string[][] = [
    [
      text(mark ?? "RC Spandrel"),
      text(r.torsion_type),
      `Crush ${fmt(r.section_crushing_dc, 2)}, Stirrup ${r.transverse_steel_dc < 999 ? fmt(r.transverse_steel_dc, 2) : "N/P"}, Al ${r.longitudinal_steel_dc < 999 ? fmt(r.longitudinal_steel_dc, 2) : "N/P"}`,
      r.status === "INCOMPLETE"
        ? text("Provide " + [r.al_bar_dia_ok === null && "bar diameter", r.al_spacing_ok === null && "perimeter spacing"].filter(Boolean).join(" and "))
        : r.overall_pass ? "All listed checks satisfied" : text(`Failed: ${r.failed_checks.join(", ")}`),
      r.status,
    ],
  ];

  return {
    template: RC_BEAM_TORSION_SHEET_ID,
    title: text(`ACI 318-19 RC beam torsion & shear${mark ? ` - ${mark}` : ""}`),
    inputs,
    lookups: [],
    steps: [
      { key: "crushing_dc", label: "Section crushing utilization (combined / max)", formula: "{comb_stress} / {max_stress}", unit: "1" },
    ],
    checks: [],
    citations: [
      { section: "ACI 318-19 9.2.4.4, 22.7.3, 22.7.4, 22.7.5", edition: "2019", note: text("Flange limits, threshold torsion Tth, cracking torsion Tcr, equilibrium vs compatibility redistribution") },
      { section: "ACI 318-19 22.7.6, 22.7.7.1, 9.6.4, 9.7.5, 9.7.6.3", edition: "2019", note: text("Thin-walled tube stirrups At/s, solid crushing check, Al,min, smax, and longitudinal detailing") },
      { section: "Basis", note: text(RC_BEAM_TORSION_INPUTS_NOTE) },
      { section: "Not checked here", note: text(RC_BEAM_TORSION_SCOPE_NOTE) },
    ],
    sections: [
      {
        title: "Torsion thresholds & classification (ACI 318-19 22.7.3-22.7.5)",
        headers: ["Criterion", "Input", "Threshold", "Result"],
        rows: torsionThresholdsRows.map((row) => row.map(text)),
      },
      {
        title: "Combined torsion & shear design checks (ACI 318-19 22.7 & Ch. 9)",
        headers: ["Check", "Provided", "Required", "D/C", "Status"],
        rows: designCheckRows.map((row) => row.map(text)),
      },
      {
        title: "Governing torsion status",
        headers: ["Mark", "Mode", "Ratios", "Summary", "Status"],
        rows: summaryRows.map((row) => row.map(text)),
      },
    ],
    result: { key: "crushing_dc", label: `Governing status: ${r.status} (Crushing D/C)` },
  };
}

export const RC_BEAM_TORSION_SHEET: CalcSheetTemplateRow = {
  id: RC_BEAM_TORSION_SHEET_ID,
  label: "ACI 318-19 RC beam combined torsion & shear",
  discipline: "structure",
  build: (_model, request) => rcBeamTorsionSheetSpec(request),
  additionalReads: () => () => false,
};
