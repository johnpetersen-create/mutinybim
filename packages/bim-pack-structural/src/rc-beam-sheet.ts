// SPDX-License-Identifier: Apache-2.0
import type { CalcSheetBuildRequest, CalcSheetInput, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import { CalcRangeError, roundTo, type Sourced } from "./calc-inputs";
import { printableCalcText } from "./calc-words";
import {
  RC_BEAM_CALC_ID,
  RC_BEAM_INPUTS_NOTE,
  RC_BEAM_SCOPE_NOTE,
  rcBeamInputSchema,
  runRcBeam,
  type RcBeamInput,
} from "./rc-beam";

/**
 * `struct.rc_beam` as a live calculation block on a sheet (ACI 318-19).
 * All options are flat scalars so sheet blocks store exact, deterministic
 * parameters (`fc_psi` + `fc_psi_source`, `fy_psi` + `fy_psi_source`, geometry,
 * reinforcement, optional stirrups and compression steel, Mu, Vu).
 */

export const RC_BEAM_SHEET_ID = RC_BEAM_CALC_ID;

export const RC_BEAM_SOURCED_KEYS = ["fc_psi", "fy_psi"] as const;
export const RC_BEAM_NUMBER_KEYS = [
  "bw_in",
  "h_in",
  "d_in",
  "dt_in",
  "b_eff_in",
  "hf_in",
  "lambda",
  "as_in2",
  "as_prime_in2",
  "d_prime_in",
  "mu_kip_ft",
  "vu_kip",
] as const;

const STIRRUP_KEYS = ["stirrup_legs", "stirrup_bar_size", "stirrup_spacing_in", "fyt_psi", "fyt_psi_source"] as const;
const TENSION_BAR_KEYS = ["tension_bar_count", "tension_bar_size"] as const;

const KNOWN = new Set<string>([
  ...RC_BEAM_SOURCED_KEYS,
  ...RC_BEAM_SOURCED_KEYS.map((k) => `${k}_source`),
  ...RC_BEAM_NUMBER_KEYS,
  ...TENSION_BAR_KEYS,
  ...STIRRUP_KEYS,
  "mark",
  "useBuiltinFallback",
]);

const fmt = (v: number, places = 2) =>
  roundTo(v, places).toLocaleString("en-US", { minimumFractionDigits: places, maximumFractionDigits: places });

/** Clean sheet text: printable glyphs and never a pipe character (`|`) in cell text. */
const text = (s: string) =>
  printableCalcText(s)
    .replace(/\|/g, "/")
    .replace(/≥/g, ">=")
    .replace(/≤/g, "<=")
    .replace(/§/g, "");

/** Convert typed `RcBeamInput` into flat scalar block options for `documents.placeCalcBlock`. */
export function rcBeamSheetOptions(input: RcBeamInput): { readonly options: Record<string, string | number> } | { readonly refused: string } {
  const parsed = rcBeamInputSchema.safeParse(input);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      refused: `The RC beam block's inputs aren't valid: ${first ? `${first.path.join(".") || "inputs"}: ${first.message}` : "check them"}`,
    };
  }
  const i = parsed.data;
  const options: Record<string, string | number> = {
    bw_in: i.bw_in,
    h_in: i.h_in,
    d_in: i.d_in,
    fc_psi: i.fc_psi.value,
    fc_psi_source: i.fc_psi.source,
    fy_psi: i.fy_psi.value,
    fy_psi_source: i.fy_psi.source,
    lambda: i.lambda,
    mu_kip_ft: i.mu_kip_ft,
    vu_kip: i.vu_kip,
  };
  if (i.mark !== undefined) options.mark = i.mark;
  if (i.dt_in !== undefined) options.dt_in = i.dt_in;
  if (i.b_eff_in !== undefined) options.b_eff_in = i.b_eff_in;
  if (i.hf_in !== undefined) options.hf_in = i.hf_in;
  if (i.as_in2 !== undefined) options.as_in2 = i.as_in2;
  if (i.tension_bars !== undefined) {
    options.tension_bar_count = i.tension_bars.count;
    options.tension_bar_size = i.tension_bars.bar_size;
  }
  if (i.as_prime_in2 !== undefined) options.as_prime_in2 = i.as_prime_in2;
  if (i.d_prime_in !== undefined) options.d_prime_in = i.d_prime_in;
  if (i.stirrups !== undefined) {
    options.stirrup_legs = i.stirrups.legs;
    options.stirrup_bar_size = i.stirrups.bar_size;
    options.stirrup_spacing_in = i.stirrups.spacing_in;
    if (i.stirrups.fyt_psi !== undefined) {
      options.fyt_psi = i.stirrups.fyt_psi.value;
      options.fyt_psi_source = i.stirrups.fyt_psi.source;
    }
  }
  return { options };
}

/** Rebuild structured `struct.rc_beam` calc inputs from flat sheet block options. */
export function rcBeamInputsFromOptions(
  options: Readonly<Record<string, unknown>> | undefined,
): { readonly inputs: Record<string, unknown> } | { readonly refused: string } {
  const opts = options ?? {};
  const unknown = Object.keys(opts)
    .filter((k) => !KNOWN.has(k))
    .sort();
  if (unknown.length > 0) {
    return {
      refused: `The RC beam block doesn't take ${unknown.join(", ")}: give bw_in, h_in, d_in, fc_psi/fc_psi_source, fy_psi/fy_psi_source, as_in2 or tension_bar_count/tension_bar_size, mu_kip_ft, vu_kip, and optional dt_in, b_eff_in, hf_in, lambda, as_prime_in2, d_prime_in, stirrup_legs, stirrup_bar_size, stirrup_spacing_in, fyt_psi/fyt_psi_source, mark`,
    };
  }
  const inputs: Record<string, unknown> = {};
  if (opts.mark !== undefined) inputs.mark = opts.mark;
  for (const key of RC_BEAM_SOURCED_KEYS) {
    const value = opts[key];
    const source = opts[`${key}_source`];
    if (value === undefined && source === undefined) continue;
    inputs[key] = { value, source };
  }
  for (const key of RC_BEAM_NUMBER_KEYS) {
    if (opts[key] !== undefined) inputs[key] = opts[key];
  }
  if (opts.tension_bar_count !== undefined || opts.tension_bar_size !== undefined) {
    inputs.tension_bars = {
      count: opts.tension_bar_count,
      bar_size: opts.tension_bar_size,
    };
  }
  const hasAnyStirrup = STIRRUP_KEYS.some((k) => opts[k] !== undefined);
  if (hasAnyStirrup) {
    const stirrups: Record<string, unknown> = {
      legs: opts.stirrup_legs,
      bar_size: opts.stirrup_bar_size,
      spacing_in: opts.stirrup_spacing_in,
    };
    if (opts.fyt_psi !== undefined || opts.fyt_psi_source !== undefined) {
      stirrups.fyt_psi = { value: opts.fyt_psi, source: opts.fyt_psi_source };
    }
    inputs.stirrups = stirrups;
  }
  return { inputs };
}

export function rcBeamSheetSpec(request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const read = rcBeamInputsFromOptions(request.options);
  if ("refused" in read) return read;
  const parsed = rcBeamInputSchema.safeParse(read.inputs);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      refused: `The RC beam block's options aren't complete: ${first ? `${first.path.join(".") || "options"}: ${first.message}` : "check them"}`,
    };
  }
  const i = parsed.data;
  let r: ReturnType<typeof runRcBeam>["detail"];
  try {
    r = runRcBeam(i).detail;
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
  const given = (key: string, label: string, unit: string, { value, source }: Sourced) =>
    typed(key, label, unit, value, roundTo(value, 3) === value ? source : `Given ${value} (${source})`);

  const sectionLabel =
    r.sectionBehavior === "t_beam"
      ? `T-beam (a > hf), b_eff = ${fmt(r.bEffIn, 1)} in, hf = ${fmt(r.hfIn ?? 0, 1)} in`
      : r.sectionBehavior === "rectangular_in_flange"
        ? `Flanged (a <= hf, width b_eff = ${fmt(r.bEffIn, 1)} in)`
        : "Rectangular section";

  const fytCapped = r.fytPsi !== null && r.fytPsi !== r.fytDesignPsi;
  const inputs: CalcSheetInput[] = [
    typed("bw", "Web width bw", "in", r.bwIn, `${sectionLabel}; h = ${fmt(r.hIn, 2)} in`),
    typed("d", "Effective depth d", "in", r.dIn, r.dtIn !== r.dIn ? `dt = ${fmt(r.dtIn, 2)} in` : "dt = d"),
    given("fc", "Concrete f'c", "psi", i.fc_psi),
    given("fy", "Longitudinal steel fy", "psi", i.fy_psi),
    typed("as", "Tension steel As", "in2", roundTo(r.asIn2, 3), r.tensionBarsLabel ? `${r.tensionBarsLabel} (ASTM A615)` : "Typed on block", 3),
    typed("phi_f", "Flexure factor phi", "1", roundTo(r.phiFlexure, 4), `eps_t = ${fmt(r.epsT, 5)} (${r.ductilityClass.replace(/_/g, " ")})`, 4),
    typed("mn", "Nominal moment Mn", "kip.ft", roundTo(r.mnKipFt, 2), `a = ${fmt(r.aIn, 3)} in, c = ${fmt(r.cIn, 3)} in, beta1 = ${fmt(r.beta1, 2)}`, 2),
    typed("mu", "Factored moment Mu", "kip.ft", r.muKipFt, "Typed factored demand"),
    typed("vc", "Concrete shear Vc", "kip", roundTo(r.vcKip, 2), `${r.vcEquation}, lambda = ${r.lambda}${r.lambdaSApplied ? `, lambda_s = ${fmt(r.lambdaS, 3)}` : ""}`, 2),
    typed("vs", "Stirrup shear Vs", "kip", roundTo(r.vsKip, 2), r.stirrupsLabel ? `${r.stirrupsLabel} (Vs,max = ${fmt(r.vsMaxKip, 2)} kip)${fytCapped ? `, fyt ${fmt(r.fytDesignPsi ?? 0, 0)} psi used (${fmt(r.fytPsi ?? 0, 0)} given)` : ""}` : "No stirrups (Av = 0)", 2),
    typed("vu", "Factored shear Vu", "kip", r.vuKip, "Typed factored demand"),
  ];

  const flexureRows: string[][] = [
    [
      "Flexural strength",
      `Mu = ${fmt(r.muKipFt, 2)} kip-ft`,
      `phi Mn = ${fmt(r.phiMnKipFt, 2)} kip-ft (phi = ${fmt(r.phiFlexure, 3)})`,
      fmt(r.flexureUtilization, 3),
      r.flexureOk ? "PASS" : "FAIL",
    ],
    [
      "Net tensile strain (9.3.3.1)",
      `eps_t = ${fmt(r.epsT, 5)}`,
      `min ${fmt(r.epsTensionControlledLimit, 5)} (eps_ty + 0.003)`,
      r.ductilityClass.replace(/_/g, " "),
      r.ductilityOk ? "PASS" : "FAIL",
    ],
    [
      "Min tension steel (9.6.1.2)",
      `As = ${fmt(r.asIn2, 3)} in2`,
      `As,min = ${fmt(r.asMinIn2, 3)} in2${r.fourThirdsAsReqIn2 !== null ? ` (4/3 As,req = ${fmt(r.fourThirdsAsReqIn2, 3)})` : ""}`,
      fmt(r.asMinIn2 / r.asIn2, 3),
      r.asMinStatus === "RELIEVED_9_6_1_3" ? "PASS (9.6.1.3)" : r.asMinStatus,
    ],
  ];

  const pastTrigger = r.vuKip > r.minShearTriggerKip + 1e-9;
  const minStirrupsLimit =
    r.minShearSteelStatus === "NOT_PROVEN" && !pastTrigger
      ? `Counted on above phi Vc = ${fmt(r.phiVcKip, 2)} kip`
      : r.minShearSteelStatus === "NOT_REQUIRED" && pastTrigger
        ? `Not needed up to phi Vc = ${fmt(r.phiVcKip, 2)} kip (h <= 10 in)`
        : `Needed above ${fmt(r.minShearTriggerKip, 2)} kip`;
  const spacingLooked = r.spacingChecked || r.spacingCountedOn;
  const spacingTooWide = r.spacingIn !== null && r.spacingIn > r.sMaxIn + 1e-9;

  const shearRows: string[][] = [
    [
      "One-way shear strength",
      `Vu = ${fmt(r.vuKip, 2)} kip`,
      `phi Vn = ${fmt(r.phiVnKip, 2)} kip (Vc ${fmt(r.vcKip, 2)} + Vs ${fmt(r.vsKip, 2)})`,
      fmt(r.shearUtilization, 3),
      r.shearOk ? "PASS" : "FAIL",
    ],
    [
      "Min stirrups (9.6.3.1)",
      `Vu = ${fmt(r.vuKip, 2)} kip; ${r.avMinIn2 !== null ? `Av = ${fmt(r.avIn2, 3)} in2` : "no stirrups"}`,
      `${minStirrupsLimit}${r.avMinIn2 !== null ? `; Av,min = ${fmt(r.avMinIn2, 3)} in2` : ""}`,
      r.avMinIn2 !== null ? fmt(r.avMinIn2 / r.avIn2, 3) : "n/a",
      r.minShearSteelStatus === "NOT_REQUIRED" ? "n/a" : r.minShearSteelStatus.replace(/_/g, " "),
    ],
    [
      "Max shear steel (22.5.1.2)",
      `Vs = ${fmt(r.vsKip, 2)} kip`,
      `Vs,max = ${fmt(r.vsMaxKip, 2)} kip`,
      fmt(r.vsKip / r.vsMaxKip, 3),
      r.vsLimitOk ? "PASS" : "FAIL",
    ],
    [
      "Stirrup spacing (T9.7.6.2.2)",
      r.spacingIn !== null ? `s = ${fmt(r.spacingIn, 2)} in` : "No stirrups",
      `s_max = ${fmt(r.sMaxIn, 2)} in${r.spacingCountedOn ? ` (counted on: Vu > phi Vc = ${fmt(r.phiVcNoStirrupsKip, 2)} kip with no stirrups)` : r.shearExceedsHalfPhiVc ? " (Vu > 0.5 phi Vc)" : " (Vu <= 0.5 phi Vc)"}`,
      spacingLooked && r.spacingIn !== null ? fmt(r.spacingIn / r.sMaxIn, 3) : "n/a",
      !spacingLooked ? "n/a" : !spacingTooWide ? "PASS" : r.spacingChecked ? "FAIL" : "NOT PROVEN",
    ],
  ];

  const statusWords = r.status === "INCOMPLETE" ? "NOT PROVEN" : r.status;
  const notProvenText =
    r.minShearSteelStatus !== "NOT_PROVEN"
      ? "Stirrups are spaced wider than the maximum"
      : r.hasStirrups
        ? "Stirrups are below the minimum area (9.6.3.1)"
        : "Minimum stirrups are missing (9.6.3.1)";
  const governingRows: string[][] = [
    [
      text(mark ?? "RC Beam"),
      text(sectionLabel),
      `Flexure ${fmt(r.flexureUtilization, 3)}, Shear ${fmt(r.shearUtilization, 3)}`,
      r.status === "PASS" ? "All checks satisfied" : r.status === "INCOMPLETE" ? notProvenText : text(`Failed: ${r.failedChecks.join(", ")}`),
      statusWords,
    ],
  ];

  return {
    template: RC_BEAM_SHEET_ID,
    title: text(`ACI 318-19 RC beam check${mark ? ` - ${mark}` : ""}`),
    inputs,
    lookups: [],
    steps: [
      { key: "phi_mn", label: "Design flexural strength phi Mn = phi x Mn", formula: "{phi_f} * {mn}", unit: "kip.ft" },
      { key: "flexure_dc", label: "Flexural utilization Mu / phi Mn", formula: "{mu} / {phi_mn}", unit: "1" },
      { key: "phi_vn", label: "Design shear strength phi Vn = 0.75 x (Vc + Vs)", formula: "0.75 * ({vc} + {vs})", unit: "kip" },
      { key: "shear_dc", label: "Shear utilization Vu / phi Vn", formula: "{vu} / {phi_vn}", unit: "1" },
    ],
    checks: [],
    citations: [
      { section: "ACI 318-19 22.2, Table 21.2.2, 9.3.3.1, 9.6.1.2", edition: "2019", note: text("Flexural strength, stress block beta1, ductility classification, and minimum tension steel") },
      { section: "ACI 318-19 22.5, Table 22.5.5.1, 9.6.3.1, 9.6.3.4, Table 9.7.6.2.2, Table 20.2.2.4(a)", edition: "2019", note: text("One-way shear Vc with size effect lambda_s when Av < Av,min, Vs with fyt up to 60,000 psi, Vs,max, minimum stirrups, and stirrup spacing") },
      { section: "Basis", note: text(RC_BEAM_INPUTS_NOTE) },
      { section: "Not checked here", note: text(RC_BEAM_SCOPE_NOTE) },
    ],
    sections: [
      {
        title: "Flexure and ductility summary (ACI 318-19)",
        headers: ["Check", "Demand / Provided", "Capacity / Limit", "Ratio / Class", "Status"],
        rows: flexureRows.map((row) => row.map(text)),
      },
      {
        title: "One-way shear and stirrup summary (ACI 318-19)",
        headers: ["Check", "Demand / Provided", "Capacity / Limit", "D/C Ratio", "Status"],
        rows: shearRows.map((row) => row.map(text)),
      },
      {
        title: "Governing beam status",
        headers: ["Mark", "Section", "Demand / Capacity", "Summary", "Status"],
        rows: governingRows.map((row) => row.map(text)),
      },
    ],
    result: { key: "flexure_dc", label: `Governing status: ${statusWords} (Flexure D/C)` },
  };
}

export const RC_BEAM_SHEET: CalcSheetTemplateRow = {
  id: RC_BEAM_SHEET_ID,
  label: "ACI 318-19 RC beam flexure & one-way shear",
  discipline: "structure",
  build: (_model, request) => rcBeamSheetSpec(request),
  additionalReads: () => () => false,
};
