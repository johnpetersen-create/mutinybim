// SPDX-License-Identifier: Apache-2.0
import { round } from "@permitzip/bim-calc";
import type { CalcSheetBuildRequest, CalcSheetInput, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import {
  GROUND_GRID_IEEE80_CALC_ID,
  GROUND_GRID_INPUTS_NOTE,
  GROUND_GRID_SCOPE_NOTE,
  computeGroundGridIeee80,
  groundGridIeee80InputSchema,
  type GroundGridIeee80Input,
} from "./ground-grid-ieee80";

/**
 * `electrical.ground_grid_ieee80` as a live calculation block on a sheet.
 * All options are flat scalar keys matching the IEEE Std 80-2013 calc schema,
 * so the sheet block and `electrical.groundGridIeee80` run the exact same solver.
 */

export const GROUND_GRID_IEEE80_SHEET_ID = GROUND_GRID_IEEE80_CALC_ID;

const NUMBER_KEYS = [
  "lx_m",
  "ly_m",
  "d_m",
  "h_m",
  "n_rods",
  "lr_m",
  "rho_ohm_m",
  "rho_s_ohm_m",
  "hs_m",
  "if_a",
  "sf",
  "df",
  "xr_ratio",
  "freq_hz",
  "tf_s",
  "cp",
  "d_cond_mm",
  "cond_area_mm2",
  "ta_c",
] as const;

const STRING_KEYS = ["mark", "body_weight", "conductor_material"] as const;

const KNOWN = new Set<string>([...NUMBER_KEYS, ...STRING_KEYS]);

const fmt = (v: number, places = 2) =>
  round(v, places).toLocaleString("en-US", { minimumFractionDigits: places, maximumFractionDigits: places });

/** Clean printable sheet text without pipe delimiters or non-Latin-1 glyphs. */
const cleanText = (s: string) =>
  s
    .replace(/\|/g, "/")
    .replace(/[–—]/g, "-")
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/≥/g, ">=")
    .replace(/≤/g, "<=")
    .replace(/×/g, "x")
    .replace(/Ω/g, "ohm")
    .replace(/ρ/g, "rho")
    .replace(/²/g, "2")
    .replace(/°/g, " deg ")
    .replace(/§/g, "Sec. ");

/** Convert typed `GroundGridIeee80Input` into flat scalar options for `documents.placeCalcBlock`. */
export function groundGridIeee80SheetOptions(
  input: GroundGridIeee80Input,
): { readonly options: Record<string, string | number> } | { readonly refused: string } {
  const parsed = groundGridIeee80InputSchema.safeParse(input);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      refused: `The grounding grid block's inputs aren't valid: ${first ? `${first.path.join(".") || "inputs"}: ${first.message}` : "check them"}`,
    };
  }
  const i = parsed.data;
  const options: Record<string, string | number> = {
    lx_m: i.lx_m,
    ly_m: i.ly_m,
    d_m: i.d_m,
    h_m: i.h_m,
    n_rods: i.n_rods,
    lr_m: i.lr_m,
    rho_ohm_m: i.rho_ohm_m,
    hs_m: i.hs_m,
    if_a: i.if_a,
    sf: i.sf,
    tf_s: i.tf_s,
    cp: i.cp,
    body_weight: i.body_weight,
    conductor_material: i.conductor_material,
    ta_c: i.ta_c,
  };
  if (i.mark !== undefined) options.mark = i.mark;
  if (i.rho_s_ohm_m !== undefined) options.rho_s_ohm_m = i.rho_s_ohm_m;
  if (i.df !== undefined) options.df = i.df;
  if (i.xr_ratio !== undefined) {
    options.xr_ratio = i.xr_ratio;
    options.freq_hz = i.freq_hz;
  }
  if (i.d_cond_mm !== undefined) options.d_cond_mm = i.d_cond_mm;
  if (i.cond_area_mm2 !== undefined) options.cond_area_mm2 = i.cond_area_mm2;
  return { options };
}

/** Rebuild structured `electrical.ground_grid_ieee80` inputs from flat sheet block options. */
export function groundGridIeee80InputsFromOptions(
  options: Readonly<Record<string, unknown>> | undefined,
): { readonly inputs: Record<string, unknown> } | { readonly refused: string } {
  const opts = options ?? {};
  const unknown = Object.keys(opts)
    .filter((k) => !KNOWN.has(k))
    .sort();
  if (unknown.length > 0) {
    return {
      refused: `The grounding grid block doesn't take ${unknown.join(", ")}: give lx_m, ly_m, d_m, h_m, rho_ohm_m, if_a, tf_s, cond_area_mm2 or d_cond_mm, and optional mark, n_rods, lr_m, rho_s_ohm_m, hs_m, sf, df or xr_ratio, freq_hz, cp, body_weight, conductor_material, ta_c.`,
    };
  }
  const inputs: Record<string, unknown> = {};
  for (const key of [...STRING_KEYS, ...NUMBER_KEYS]) {
    if (opts[key] !== undefined) inputs[key] = opts[key];
  }
  return { inputs };
}

export function groundGridIeee80SheetSpec(
  request: CalcSheetBuildRequest,
): CalcSheetSpec | { readonly refused: string } {
  const read = groundGridIeee80InputsFromOptions(request.options);
  if ("refused" in read) return read;
  const parsed = groundGridIeee80InputSchema.safeParse(read.inputs);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      refused: `The grounding grid block's options aren't complete: ${first ? `${first.path.join(".") || "options"}: ${first.message}` : "check them"}`,
    };
  }
  const r = computeGroundGridIeee80(parsed.data);

  const typed = (
    key: string,
    label: string,
    unit: string,
    value: number,
    basis: string,
    maximumFractionDigits = 4,
  ): CalcSheetInput => ({
    key,
    label: cleanText(label),
    unit,
    bind: { from: "typed", value },
    basis: cleanText(basis),
    maximumFractionDigits,
  });

  const dfBasis =
    r.dfSource === "xr_ratio"
      ? `Computed from X/R = ${r.xrRatio} at ${r.freqHz} Hz, tf = ${r.tfS} s (Eq. 79-80)`
      : r.dfSource === "given"
        ? "Typed decrement factor Df"
        : "Default Df = 1.0";

  const inputs: CalcSheetInput[] = [
    typed("lx", "Grid length Lx", "m", r.lxM, `Width Ly = ${fmt(r.lyM, 2)} m, area A = ${fmt(r.areaM2, 1)} m2`, 2),
    typed("d_spacing", "Conductor spacing D", "m", r.dM, `${r.nyConductors} x ${fmt(r.lxM, 1)} m + ${r.nxConductors} x ${fmt(r.lyM, 1)} m -> Lc = ${fmt(r.lcM, 1)} m`, 2),
    typed("h_burial", "Burial depth h", "m", r.hM, r.nRods > 0 ? `${r.nRods} perimeter rods x ${fmt(r.lrSingleM, 2)} m (Lr = ${fmt(r.lrTotalM, 1)} m)` : "No ground rods (n_rods = 0)", 2),
    typed("rho", "Soil resistivity rho", "ohm.m", r.rhoOhmM, r.hsM > 0 ? `Surface layer rho_s = ${fmt(r.rhoSOhmM, 0)} ohm-m, hs = ${fmt(r.hsM, 3)} m, Cs = ${fmt(r.cs, 4)}` : "No surface layer (hs = 0, Cs = 1.0000)", 1),
    typed("if_a", "Symmetrical fault current If", "A", r.ifA, `Sf = ${fmt(r.sf, 3)}, Cp = ${fmt(r.cp, 2)}, tf = ${fmt(r.tfS, 3)} s, ${r.bodyWeight}`, 1),
    typed("df", "Decrement factor Df", "1", round(r.df, 4), dfBasis, 4),
    typed("ig_a", "Max grid current Ig", "A", round(r.igA, 2), "Ig = Df x Sf x Cp x If (Sec. 15)", 2),
    typed("rg", "Grid resistance Rg (Sverak)", "ohm", round(r.rgOhm, 4), `Lt = ${fmt(r.ltM, 1)} m (Eq. 57)`, 4),
    typed("etouch", `Tolerable touch voltage (${r.bodyWeight})`, "V", round(r.etouchV, 2), `k = ${r.kBody}, Cs = ${fmt(r.cs, 4)} (Eq. 29-34)`, 2),
    typed("estep", `Tolerable step voltage (${r.bodyWeight})`, "V", round(r.estepV, 2), `k = ${r.kBody}, Cs = ${fmt(r.cs, 4)} (Eq. 29-34)`, 2),
    typed("em", "Mesh (touch) voltage Em", "V", round(r.emV, 2), `Km = ${fmt(r.km, 4)}, Ki = ${fmt(r.ki, 4)}, Lm = ${fmt(r.lmM, 1)} m (Eq. 85-91)`, 2),
    typed("es", "Step voltage Es", "V", round(r.esV, 2), `Ks = ${fmt(r.ks, 4)}, Ki = ${fmt(r.ki, 4)}, Ls = ${fmt(r.lsM, 1)} m (Eq. 95-97)`, 2),
  ];

  const safetyRows: string[][] = [
    [
      "Mesh (touch) voltage",
      `Em = ${fmt(r.emV, 1)} V`,
      `Etouch = ${fmt(r.etouchV, 1)} V (${r.bodyWeight})`,
      fmt(r.touchUtilization, 3),
      r.touchOk ? "PASS" : "FAIL",
    ],
    [
      "Step voltage",
      `Es = ${fmt(r.esV, 1)} V`,
      `Estep = ${fmt(r.estepV, 1)} V (${r.bodyWeight})`,
      fmt(r.stepUtilization, 3),
      r.stepOk ? "PASS" : "FAIL",
    ],
    [
      "Conductor thermal size (Eq. 37)",
      `A = ${fmt(r.condAreaMm2, 2)} mm2 (d = ${fmt(r.dCondMm / 1000, 4)} m)`,
      `Amin = ${fmt(r.amm2Min, 2)} mm2 (${r.conductorMaterial})`,
      fmt(r.conductorUtilization, 3),
      r.conductorOk ? "PASS" : "FAIL",
    ],
  ];

  const resistanceRows: string[][] = [
    [
      "Grid resistance Rg (Sverak Eq. 57)",
      `${fmt(r.rgOhm, 4)} ohm`,
      "<= 5.0 ohm advisory",
      r.rgExceeds5Ohm ? "ADVISORY (> 5 ohm)" : "OK",
    ],
    [
      "Ground potential rise (GPR = Ig x Rg)",
      `${fmt(r.gprV, 1)} V`,
      `Etouch = ${fmt(r.etouchV, 1)} V`,
      r.gprExceedsEtouch ? "CHECK TRANSFERRED POTENTIAL" : "GPR <= Etouch",
    ],
    [
      "Geometry factors (Sec. 16.5)",
      `n = ${fmt(r.nEffective, 3)}, Km = ${fmt(r.km, 4)}, Ks = ${fmt(r.ks, 4)}`,
      `Ki = ${fmt(r.ki, 4)}, Kii = ${fmt(r.kii, 4)}, Kh = ${fmt(r.kh, 4)}`,
      r.nEffective > 25 ? "ADVISORY (n > 25)" : "In range",
    ],
  ];

  const summaryRows: string[][] = [
    [
      cleanText(r.mark ?? "Grounding Grid"),
      `${fmt(r.lxM, 1)} m x ${fmt(r.lyM, 1)} m, D = ${fmt(r.dM, 2)} m, ${r.nRods} rods`,
      `Touch ${fmt(r.touchUtilization, 3)}, Step ${fmt(r.stepUtilization, 3)}, Cond ${fmt(r.conductorUtilization, 3)}`,
      r.failedChecks.length === 0 ? "All IEEE 80 checks satisfied" : cleanText(`Failed: ${r.failedChecks.join(", ")}`),
      r.status,
    ],
  ];

  return {
    template: GROUND_GRID_IEEE80_SHEET_ID,
    title: cleanText(`IEEE Std 80-2013 grounding grid check${r.mark ? ` - ${r.mark}` : ""}`),
    inputs,
    lookups: [],
    steps: [
      { key: "gpr", label: "Ground potential rise GPR = Ig x Rg", formula: "{ig_a} * {rg}", unit: "V" },
      { key: "touch_dc", label: "Touch voltage utilization Em / Etouch", formula: "{em} / {etouch}", unit: "1" },
      { key: "step_dc", label: "Step voltage utilization Es / Estep", formula: "{es} / {estep}", unit: "1" },
    ],
    checks: [],
    citations: [
      { section: "IEEE Std 80-2013 Eq. 27, 29-34", edition: "2013", note: cleanText("Surface layer derating Cs and tolerable touch/step voltages for 50 kg or 70 kg body weight") },
      { section: "IEEE Std 80-2013 Eq. 37, Table 1, Eq. 57, Sec. 15.10, Sec. 16.5", edition: "2013", note: cleanText("Onderdonk conductor sizing, Sverak grid resistance Rg, decrement factor Df, mesh Em, and step Es") },
      { section: "Basis", note: cleanText(GROUND_GRID_INPUTS_NOTE) },
      { section: "Not checked here", note: cleanText(GROUND_GRID_SCOPE_NOTE) },
    ],
    sections: [
      {
        title: "Touch, step and conductor safety checks (IEEE Std 80-2013)",
        headers: ["Check", "Computed / Provided", "Limit / Requirement", "Utilization", "Status"],
        rows: safetyRows.map((row) => row.map(cleanText)),
      },
      {
        title: "Resistance, GPR and geometric parameters",
        headers: ["Parameter", "Value", "Reference / Basis", "Note"],
        rows: resistanceRows.map((row) => row.map(cleanText)),
      },
      {
        title: "Governing grounding grid status",
        headers: ["Grid", "Layout", "Utilizations", "Summary", "Status"],
        rows: summaryRows.map((row) => row.map(cleanText)),
      },
    ],
    result: { key: "touch_dc", label: `Governing status: ${r.status} (Touch D/C)` },
  };
}

export const GROUND_GRID_IEEE80_SHEET: CalcSheetTemplateRow = {
  id: GROUND_GRID_IEEE80_SHEET_ID,
  label: "IEEE 80-2013 grounding grid touch & step voltage",
  discipline: "electrical",
  build: (_model, request) => groundGridIeee80SheetSpec(request),
  additionalReads: () => () => false,
};
