import type { CalcSheetBuildRequest, CalcSheetInput, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import { CalcRangeError, roundTo, type Sourced } from "./calc-inputs";
import { printableCalcText } from "./calc-words";
import { DIAPHRAGM_SHEAR_CALC_ID, DIAPHRAGM_SHEAR_INPUTS_NOTE, DIAPHRAGM_SHEAR_SCOPE_NOTE, diaphragmShearInputSchema, runDiaphragmShear } from "./diaphragm-shear";

/**
 * `struct.diaphragm_shear` as a live calculation block on a sheet (#2318).
 * All options are flat (`w_plf` or `f_kip`, `span_ft`, `depth_ft`, optional
 * `v_cap_plf` + `v_cap_plf_source`, `chord_cap_kip` + `chord_cap_kip_source`,
 * `load_basis`, `mark`). Unknown options or capacities without sources are
 * refused; omitted capacities print "not checked", never zero.
 */

export const DIAPHRAGM_SHEAR_SHEET_ID = DIAPHRAGM_SHEAR_CALC_ID;

export const DIAPHRAGM_SHEAR_SOURCED_KEYS = ["v_cap_plf", "chord_cap_kip"] as const;
export const DIAPHRAGM_SHEAR_NUMBER_KEYS = ["w_plf", "f_kip", "span_ft", "depth_ft"] as const;
const KNOWN = new Set<string>([
  ...DIAPHRAGM_SHEAR_SOURCED_KEYS,
  ...DIAPHRAGM_SHEAR_SOURCED_KEYS.map((k) => `${k}_source`),
  ...DIAPHRAGM_SHEAR_NUMBER_KEYS,
  "load_basis",
  "mark",
  "useBuiltinFallback",
]);

const fmt = (v: number, places = 2) => roundTo(v, places).toLocaleString("en-US", { minimumFractionDigits: places, maximumFractionDigits: places });
const text = (s: string) => printableCalcText(s).replace(/≥/g, ">=").replace(/≤/g, "<=").replace(/§/g, "");

export function diaphragmShearInputsFromOptions(options: Readonly<Record<string, unknown>> | undefined): { readonly inputs: Record<string, unknown> } | { readonly refused: string } {
  const opts = options ?? {};
  const unknown = Object.keys(opts).filter((k) => !KNOWN.has(k)).sort();
  if (unknown.length > 0) {
    return {
      refused: `The diaphragm shear block doesn't take ${unknown.join(", ")}: give w_plf or f_kip, span_ft, depth_ft, and optional v_cap_plf / chord_cap_kip each with <key>_source`,
    };
  }
  const inputs: Record<string, unknown> = {};
  for (const key of DIAPHRAGM_SHEAR_SOURCED_KEYS) {
    const value = opts[key];
    const source = opts[`${key}_source`];
    if (value === undefined && source === undefined) continue;
    inputs[key] = { value, source };
  }
  for (const key of DIAPHRAGM_SHEAR_NUMBER_KEYS) if (opts[key] !== undefined) inputs[key] = opts[key];
  if (opts.load_basis !== undefined) inputs.load_basis = opts.load_basis;
  return { inputs };
}

export function diaphragmShearSheetSpec(request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const read = diaphragmShearInputsFromOptions(request.options);
  if ("refused" in read) return read;
  const parsed = diaphragmShearInputSchema.safeParse(read.inputs);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      refused: `The diaphragm shear block's options aren't complete: ${first ? `${first.path.join(".") || "options"}: ${first.message}` : "check them"}`,
    };
  }
  const i = parsed.data;
  let r: ReturnType<typeof runDiaphragmShear>["detail"];
  try {
    r = runDiaphragmShear(i).detail;
  } catch (error) {
    if (error instanceof CalcRangeError) return { refused: error.message };
    throw error;
  }

  const mark = request.options?.mark;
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

  const inputs: CalcSheetInput[] = [
    r.loadInputKind === "w_plf"
      ? typed("w", "Uniform lateral load w", "plf", r.uniformLoadPlf, "Typed on the block")
      : typed("w", "Equivalent uniform load w", "plf", r.uniformLoadPlf, `From typed total force F = ${i.f_kip} kip / ${i.span_ft} ft`),
    typed("span", "Diaphragm span L", "ft", i.span_ft, "Typed on the block"),
    typed("depth", "Diaphragm depth B", "ft", i.depth_ft, "Typed on the block"),
    ...(i.v_cap_plf ? [given("v_cap", "Unit shear capacity v_cap", "plf", i.v_cap_plf)] : []),
    ...(i.chord_cap_kip ? [given("chord_cap", "Chord capacity T_cap", "kip", i.chord_cap_kip)] : []),
  ];

  const utilRows: string[][] = [
    [
      "Unit shear v",
      `${fmt(r.unitShearPlf, 2)} plf`,
      i.v_cap_plf ? `${fmt(i.v_cap_plf.value, 2)} plf` : "not checked: v_cap_plf not given",
      r.shearUtilization !== null ? fmt(r.shearUtilization, 3) : "not checked",
    ],
    [
      "Chord force T = C",
      `${fmt(r.chordForceKip, 2)} kip`,
      i.chord_cap_kip ? `${fmt(i.chord_cap_kip.value, 2)} kip` : "not checked: chord_cap_kip not given",
      r.chordUtilization !== null ? fmt(r.chordUtilization, 3) : "not checked",
    ],
  ];

  return {
    template: DIAPHRAGM_SHEAR_SHEET_ID,
    title: text(`Diaphragm unit shear and chord force${typeof mark === "string" && mark.trim() ? ` — ${mark.trim()}` : ""}`),
    inputs,
    lookups: [],
    steps: [
      { key: "reaction", label: "End reaction R = w x L / 2000", formula: "{w} * {span} / 2000", unit: "kip" },
      { key: "unit_shear", label: "End unit shear v = R x 1000 / B", formula: "{reaction} * 1000 / {depth}", unit: "plf" },
      { key: "moment", label: "Midspan moment M = w x L^2 / 8000", formula: "{w} * {span} * {span} / 8000", unit: "kip.ft" },
      { key: "chord_force", label: "Chord force T = C = M / B", formula: "{moment} / {depth}", unit: "kip" },
      { key: "aspect", label: "Aspect ratio L / B", formula: "{span} / {depth}", unit: "1" },
    ],
    checks: [],
    citations: [
      { section: "Simple-span flexible diaphragm statics", note: "R = w L / 2, v = R / B, M = w L^2 / 8, T = C = M / B" },
      ...(i.load_basis ? [{ section: "Load basis", note: `${i.load_basis} (no load-factor conversion applied)` }] : []),
      { section: "Basis", note: text(DIAPHRAGM_SHEAR_INPUTS_NOTE) },
      { section: "Not checked here", note: text(DIAPHRAGM_SHEAR_SCOPE_NOTE) },
    ],
    sections: [
      {
        title: "Capacity utilization summary",
        headers: ["Demand", "Value", "Capacity", "D/C ratio"],
        rows: utilRows,
      },
    ],
    result: { key: "unit_shear", label: "End unit shear v (plf)" },
  };
}

export const DIAPHRAGM_SHEAR_SHEET: CalcSheetTemplateRow = {
  id: DIAPHRAGM_SHEAR_SHEET_ID,
  label: "Diaphragm unit shear and chord force",
  discipline: "structure",
  build: (_model, request) => diaphragmShearSheetSpec(request),
  additionalReads: () => () => false,
};
