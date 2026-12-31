// SPDX-License-Identifier: Apache-2.0
import type { CalcSheetBuildRequest, CalcSheetInput, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import { CalcRangeError, roundTo } from "./calc-inputs";
import { printableCalcText } from "./calc-words";
import {
  NDS_TIMBER_COLUMN_CALC_ID,
  NDS_TIMBER_COLUMN_INPUTS_NOTE,
  NDS_TIMBER_COLUMN_SCOPE_NOTE,
  ndsTimberColumnInputSchema,
  runNdsTimberColumn,
  timberColumnRatioDigits,
  type NdsTimberColumnInput,
} from "./nds-timber-column";

/**
 * `struct.nds_timber_column` as a live calculation block on a sheet (AWC NDS-2024).
 * All options are flat scalars so sheet blocks store exact, deterministic parameters.
 */

export const NDS_TIMBER_COLUMN_SHEET_ID = NDS_TIMBER_COLUMN_CALC_ID;

export const NDS_TIMBER_COLUMN_NUMBER_KEYS = [
  "Fc_psi",
  "Fb_psi",
  "Fb2_psi",
  "E_min_psi",
  "E_min_y_psi",
  "Fv_psi",
  "Fc_perp_psi",
  "b_in",
  "d_in",
  "lx_ft",
  "ly_ft",
  "kx",
  "ky",
  "lu_ft",
  "P_kips",
  "Mx_kip_ft",
  "My_kip_ft",
  "ex_in",
  "ey_in",
  "CD",
  "lambda",
  "CM",
  "Ct",
  "Ci",
  "CF",
  "CV",
] as const;

export const NDS_TIMBER_COLUMN_STRING_KEYS = [
  "mark",
  "design_basis",
  "member_type",
  "preset",
  "design_value_source",
] as const;

export const NDS_TIMBER_COLUMN_BOOL_KEYS = [
  "compression_edge_braced",
  "wet_service",
  "southern_pine",
] as const;

const KNOWN = new Set<string>([
  ...NDS_TIMBER_COLUMN_NUMBER_KEYS,
  ...NDS_TIMBER_COLUMN_STRING_KEYS,
  ...NDS_TIMBER_COLUMN_BOOL_KEYS,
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

/** Convert typed `NdsTimberColumnInput` into flat scalar block options for `documents.placeCalcBlock`. */
export function ndsTimberColumnSheetOptions(
  input: NdsTimberColumnInput,
): { readonly options: Record<string, string | number | boolean> } | { readonly refused: string } {
  const parsed = ndsTimberColumnInputSchema.safeParse(input);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      refused: `The NDS timber column block's inputs aren't valid: ${first ? `${first.path.join(".") || "inputs"}: ${first.message}` : "check them"}`,
    };
  }
  const i = parsed.data;
  const options: Record<string, string | number | boolean> = {
    design_basis: i.design_basis,
    b_in: i.b_in,
    d_in: i.d_in,
    lx_ft: i.lx_ft,
    kx: i.kx,
    ky: i.ky,
    P_kips: i.P_kips,
    Mx_kip_ft: i.Mx_kip_ft,
    My_kip_ft: i.My_kip_ft,
    ex_in: i.ex_in,
    ey_in: i.ey_in,
    compression_edge_braced: i.compression_edge_braced,
    wet_service: i.wet_service,
    Ct: i.Ct,
    Ci: i.Ci,
  };
  if (i.mark !== undefined) options.mark = i.mark;
  if (i.member_type !== undefined) options.member_type = i.member_type;
  if (i.preset !== undefined) options.preset = i.preset;
  if (i.Fc_psi !== undefined) options.Fc_psi = i.Fc_psi;
  if (i.Fb_psi !== undefined) options.Fb_psi = i.Fb_psi;
  if (i.Fb2_psi !== undefined) options.Fb2_psi = i.Fb2_psi;
  if (i.E_min_psi !== undefined) options.E_min_psi = i.E_min_psi;
  if (i.E_min_y_psi !== undefined) options.E_min_y_psi = i.E_min_y_psi;
  if (i.Fv_psi !== undefined) options.Fv_psi = i.Fv_psi;
  if (i.Fc_perp_psi !== undefined) options.Fc_perp_psi = i.Fc_perp_psi;
  if (i.design_value_source !== undefined) options.design_value_source = i.design_value_source;
  if (i.ly_ft !== undefined) options.ly_ft = i.ly_ft;
  if (i.lu_ft !== undefined) options.lu_ft = i.lu_ft;
  if (i.CD !== undefined) options.CD = i.CD;
  if (i.lambda !== undefined) options.lambda = i.lambda;
  if (i.CM !== undefined) options.CM = i.CM;
  if (i.CF !== undefined) options.CF = i.CF;
  if (i.CV !== undefined) options.CV = i.CV;
  if (i.southern_pine !== undefined) options.southern_pine = i.southern_pine;
  return { options };
}

/** Rebuild structured `struct.nds_timber_column` calc inputs from flat sheet block options. */
export function ndsTimberColumnInputsFromOptions(
  options: Readonly<Record<string, unknown>> | undefined,
): { readonly inputs: Record<string, unknown> } | { readonly refused: string } {
  const opts = options ?? {};
  const unknown = Object.keys(opts)
    .filter((k) => !KNOWN.has(k))
    .sort();
  if (unknown.length > 0) {
    return {
      refused: `The NDS timber column block doesn't take ${unknown.join(", ")}: give b_in, d_in, lx_ft, P_kips, preset or member_type + Fc_psi/E_min_psi, and optional design_basis, ly_ft, kx, ky, lu_ft, compression_edge_braced, Mx_kip_ft, My_kip_ft, ex_in, ey_in, CD, lambda, wet_service, CM, Ct, Ci, CF, CV, Fb_psi, Fb2_psi, E_min_y_psi, Fv_psi, Fc_perp_psi, southern_pine, design_value_source, mark`,
    };
  }
  const inputs: Record<string, unknown> = {};
  for (const key of [...NDS_TIMBER_COLUMN_STRING_KEYS, ...NDS_TIMBER_COLUMN_NUMBER_KEYS, ...NDS_TIMBER_COLUMN_BOOL_KEYS]) {
    if (opts[key] !== undefined) inputs[key] = opts[key];
  }
  return { inputs };
}

export function ndsTimberColumnSheetSpec(request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const read = ndsTimberColumnInputsFromOptions(request.options);
  if ("refused" in read) return read;
  const parsed = ndsTimberColumnInputSchema.safeParse(read.inputs);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      refused: `The NDS timber column block's options aren't complete: ${first ? `${first.path.join(".") || "options"}: ${first.message}` : "check them"}`,
    };
  }
  const i = parsed.data;
  let run: ReturnType<typeof runNdsTimberColumn>;
  try {
    run = runNdsTimberColumn(i);
  } catch (error) {
    if (error instanceof CalcRangeError) return { refused: error.message };
    throw error;
  }

  const r = run.detail;
  const axialDigits = timberColumnRatioDigits(r.axialUtilization);
  const loadDigits = axialDigits === 3 ? 2 : axialDigits;
  const combined = r.combinedDcr === null ? "UNSTABLE" : fmt(r.combinedDcr, timberColumnRatioDigits(r.combinedDcr));
  const mark = typeof request.options?.mark === "string" && request.options.mark.trim() ? request.options.mark.trim() : r.mark;
  const typed = (key: string, label: string, unit: string, value: number, basis: string, maximumFractionDigits = 20): CalcSheetInput => ({
    key,
    label: text(label),
    unit,
    bind: { from: "typed", value },
    basis: text(basis),
    maximumFractionDigits,
  });

  const basisFactorText =
    r.designBasis === "LRFD"
      ? `LRFD (lambda = ${r.factors.lambda}, KF,c = ${r.factors.kfFc}, phi_c = ${r.factors.phiC})`
      : `ASD (CD = ${r.factors.CD})`;

  const inputs: CalcSheetInput[] = [
    typed("b", "Net width b (weak axis d2)", "in", r.bIn, `${r.materialLabel}; ${r.memberType} (c = ${r.cFactor})`),
    typed("d", "Net depth d (strong axis d1)", "in", r.dIn, `Sx = ${fmt(r.sxIn3, 2)} in3, Sy = ${fmt(r.syIn3, 2)} in3`),
    typed("le1", "Effective length le1 (X-X)", "in", r.le1In, `kx = ${r.kx}, lx = ${r.lxFt} ft (le1/d1 = ${fmt(r.slendernessX, 2)})`, 2),
    typed("le2", "Effective length le2 (Y-Y)", "in", r.le2In, `ky = ${r.ky}, ly = ${r.lyFt} ft (le2/d2 = ${fmt(r.slendernessY, 2)})`, 2),
    typed("fc_star", "Pre-stability compression Fc*", "psi", r.fcStarPsi, `${basisFactorText}; Fc = ${r.fcRefPsi} psi, CM = ${r.factors.cmFc}, Ct = ${r.factors.Ct}`, axialDigits === 3 ? 1 : axialDigits),
    typed("cp", "Column stability factor CP", "1", r.factors.CP, `FcE = ${fmt(r.fcEGoverningPsi, 1)} psi (${r.governingAxis}), alpha_c = ${fmt(r.alphaC, 4)}`, Math.max(4, axialDigits)),
    typed("p_load", "Axial compression P", "kip", r.pKips, r.designBasis === "LRFD" ? "Factored axial compression Pu" : "Service axial compression P"),
    typed("mx_tot", "Total strong-axis moment Mx", "kip.ft", r.mxTotalKipFt, r.exIn > 0 ? `Mx = ${fmt(r.mxInputKipFt, 2)} + P*ex/12 (ex = ${r.exIn} in)` : "Typed strong-axis moment", 2),
    typed("my_tot", "Total weak-axis moment My", "kip.ft", r.myTotalKipFt, r.eyIn > 0 ? `My = ${fmt(r.myInputKipFt, 2)} + P*ey/12 (ey = ${r.eyIn} in)` : "Typed weak-axis moment", 2),
  ];

  const bucklingRows: string[][] = [
    [
      "Slenderness (3.7.1.4)",
      `le1/d1 = ${fmt(r.slendernessX, 2)}, le2/d2 = ${fmt(r.slendernessY, 2)}`,
      "Max 50.00",
      fmt(r.maxSlenderness / 50, 3),
      r.slendernessOk ? "PASS" : "FAIL",
    ],
    [
      "Buckling stability CP (Eq. 3.7-1)",
      `FcE1 = ${fmt(r.fcE1Psi, 1)} psi, FcE2 = ${fmt(r.fcE2Psi, 1)} psi`,
      `CP = ${fmt(r.factors.CP, 4)}, F'c = ${fmt(r.fcPrimePsi, 1)} psi`,
      `Axis ${r.governingAxis}`,
      r.eulerBucklingOk ? "PASS" : "FAIL",
    ],
    [
      "Pure axial compression (3.7.1)",
      `P = ${fmt(r.pKips, loadDigits)} kip (fc = ${fmt(r.fcStressPsi, 1)} psi)`,
      `P_cap = ${fmt(r.axialCapacityKips, loadDigits)} kip (F'c = ${fmt(r.fcPrimePsi, 1)} psi)`,
      fmt(r.axialUtilization, axialDigits),
      r.axialOk ? "PASS" : "FAIL",
    ],
  ];

  const interactionRows: string[][] = [
    [
      "Strong-axis bending (X-X)",
      `Mx = ${fmt(r.mxTotalKipFt, 2)} kip-ft (fb1 = ${fmt(r.fb1StressPsi, 1)} psi)`,
      r.fb1PrimePsi !== null ? `F'b1 = ${fmt(r.fb1PrimePsi, 1)} psi (CL=${fmt(r.factors.CL, 3)}, CV=${fmt(r.factors.CV, 3)})` : "Not evaluated",
      fmt(r.bendingXUtilization, 3),
      r.rbOk ? (r.bendingXUtilization <= 1 ? "PASS" : "FAIL") : "FAIL (RB>50)",
    ],
    [
      "Weak-axis bending (Y-Y)",
      `My = ${fmt(r.myTotalKipFt, 2)} kip-ft (fb2 = ${fmt(r.fb2StressPsi, 1)} psi)`,
      r.fb2PrimePsi !== null ? `F'b2 = ${fmt(r.fb2PrimePsi, 1)} psi` : "Not evaluated",
      fmt(r.bendingYUtilization, 3),
      r.bendingYUtilization <= 1 ? "PASS" : "FAIL",
    ],
    [
      "Combined interaction (Eq. 3.9-3)",
      `1 - fc/FcE1 = ${fmt(r.magnificationDenom1, 3)}${r.isBiaxial ? `, denom2 = ${fmt(r.magnificationDenom2, 3)}` : ""}`,
      "DCR <= 1.000",
      combined,
      r.combinedOk && r.eulerBucklingOk ? "PASS" : "FAIL",
    ],
    [
      "Bearing perp. advisory (3.10.2)",
      `fc = ${fmt(r.fcStressPsi, 1)} psi`,
      r.fcPerpPrimePsi !== null ? `Same-species F'c-perp = ${fmt(r.fcPerpPrimePsi, 1)} psi` : "Fc-perp not given",
      r.bearingPerpRatio !== null ? fmt(r.bearingPerpRatio, 2) : "n/a",
      r.bearingPerpAdvisory === "exceeds_fc_perp" ? "ADVISORY" : r.bearingPerpAdvisory === "ok" ? "OK" : "n/a",
    ],
  ];

  const governingRows: string[][] = [
    [
      text(mark ?? "Timber Column"),
      text(`${r.bIn}x${r.dIn} in ${r.materialLabel} (${r.designBasis})`),
      `Axial ${fmt(r.axialUtilization, axialDigits)}, Eq. 3.9-3 ${combined}`,
      r.failedChecks.length === 0 ? "All checks satisfied" : text(`Failed: ${r.failedChecks.join(", ")}`),
      r.status,
    ],
  ];

  return {
    template: NDS_TIMBER_COLUMN_SHEET_ID,
    retainStepPrecision: true,
    title: text(`AWC NDS-2024 timber column check${mark ? ` - ${mark}` : ""}`),
    inputs,
    lookups: [],
    steps: [
      { key: "area", label: "Cross-sectional area A = b x d", formula: "{b} * {d}", unit: "in2" },
      { key: "fc_prime", label: "Adjusted compression design value F'c = Fc* x CP", formula: "{fc_star} * {cp}", unit: "psi" },
      { key: "p_cap", label: "Adjusted axial capacity P_cap = F'c x A / 1000", formula: "{fc_prime} * {area} / 1000", unit: "kip" },
      { key: "axial_dc", label: "Pure axial utilization P / P_cap", formula: "{p_load} / {p_cap}", unit: "1", maximumFractionDigits: axialDigits },
    ],
    checks: [],
    citations: [
      { section: "AWC NDS-2024 3.7, Eq. 3.7-1, 3.7.1.4", edition: "2024", note: text("Solid column slenderness limit (le/d <= 50), critical buckling stress FcE, and column stability factor CP") },
      { section: "AWC NDS-2024 3.9.2, Eq. 3.9-3, 3.3.3", edition: "2024", note: text("Combined axial compression and biaxial bending interaction with beam stability CL and volume factor CV") },
      { section: "AWC NDS-2024 Tables 4.3.1 / 5.3.1 / Appendix N", edition: "2024", note: text(`${r.designValueSource}`) },
      ...run.issues.filter((issue) => issue.severity === "warning").map((issue) => ({
        section: "Advisory",
        note: text(issue.message),
      })),
      { section: "Basis", note: text(NDS_TIMBER_COLUMN_INPUTS_NOTE) },
      { section: "Not checked here", note: text(NDS_TIMBER_COLUMN_SCOPE_NOTE) },
    ],
    sections: [
      {
        title: "Column slenderness and buckling summary (NDS 3.7)",
        headers: ["Check", "Demand / Computed", "Capacity / Limit", "Ratio / Axis", "Status"],
        rows: bucklingRows.map((row) => row.map(text)),
      },
      {
        title: "Combined axial + biaxial bending interaction (NDS 3.9.2)",
        headers: ["Check", "Demand / Term", "Capacity / Limit", "D/C Ratio", "Status"],
        rows: interactionRows.map((row) => row.map(text)),
      },
      {
        title: "Governing timber column status",
        headers: ["Mark", "Member & Basis", "Demand / Capacity", "Summary", "Status"],
        rows: governingRows.map((row) => row.map(text)),
      },
    ],
    result: { key: "axial_dc", label: `Governing status: ${r.status} (${r.hasBending ? `Eq. 3.9-3 DCR ${combined}, axial D/C` : "Axial D/C"})` },
  };
}

export const NDS_TIMBER_COLUMN_SHEET: CalcSheetTemplateRow = {
  id: NDS_TIMBER_COLUMN_SHEET_ID,
  label: "AWC NDS-2024 timber column buckling & combined bending",
  discipline: "structure",
  build: (_model, request) => ndsTimberColumnSheetSpec(request),
  additionalReads: () => () => false,
};
