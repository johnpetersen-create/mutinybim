import type { CalcSheetBuildRequest, CalcSheetInput, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import { CalcRangeError, roundTo, type Sourced } from "./calc-inputs";
import { printableCalcText } from "./calc-words";
import { ASCE7_22_ELF_EQ as EQ, SEISMIC_BASE_SHEAR_CALC_ID, SEISMIC_BASE_SHEAR_INPUTS_NOTE, SEISMIC_BASE_SHEAR_METHOD_NOTE, printedSeismicCoefficient, runSeismicBaseShear, seismicBaseShearInputSchema } from "./seismic-elf";

/**
 * `struct.asce7_seismic_base_shear` as a live calculation block on a sheet
 * (#2318). The block reads nothing from the model: its options are the calc's
 * inputs, flat, with each table or site value's source beside it
 * (`sds_g` and `sds_g_source`, `r` and `r_source`, and so on). A value without
 * its source is refused, as the calc refuses it. The block prints the period
 * (Ta, and Cu·Ta when a computed period is given), each limit on Cs and which
 * one set it, then V = Cs·W as a worked step. Display precision is chosen
 * separately so the full coefficient goes into the calculation.
 */

export const SEISMIC_BASE_SHEAR_SHEET_ID = SEISMIC_BASE_SHEAR_CALC_ID;

/** The inputs given as `{ value, source }`: on the block, `<key>` and `<key>_source`. */
export const SEISMIC_BASE_SHEAR_SOURCED_KEYS = ["sds_g", "sd1_g", "s1_g", "tl_s", "r", "ie", "ct", "x", "cu"] as const;
/** The plain numbers. */
export const SEISMIC_BASE_SHEAR_NUMBER_KEYS = ["hn_ft", "w_kip", "t_computed_s"] as const;
const KNOWN = new Set<string>([...SEISMIC_BASE_SHEAR_SOURCED_KEYS, ...SEISMIC_BASE_SHEAR_SOURCED_KEYS.map((k) => `${k}_source`), ...SEISMIC_BASE_SHEAR_NUMBER_KEYS, "mark", "useBuiltinFallback"]);

const fmt = (v: number, places: number) => roundTo(v, places).toLocaleString("en-US", { maximumFractionDigits: places });
const text = (s: string) => printableCalcText(s).replace(/≥/g, ">=").replace(/§/g, "");

/** The block's flat options as the calc's inputs. An option it doesn't know is refused, never dropped. */
export function seismicBaseShearInputsFromOptions(options: Readonly<Record<string, unknown>> | undefined): { readonly inputs: Record<string, unknown> } | { readonly refused: string } {
  const opts = options ?? {};
  const unknown = Object.keys(opts).filter((k) => !KNOWN.has(k)).sort();
  if (unknown.length > 0) return { refused: `The seismic base shear block doesn't take ${unknown.join(", ")}: give ${SEISMIC_BASE_SHEAR_SOURCED_KEYS.join(", ")} each with a <key>_source, and ${SEISMIC_BASE_SHEAR_NUMBER_KEYS.join(", ")}` };
  const inputs: Record<string, unknown> = {};
  for (const key of SEISMIC_BASE_SHEAR_SOURCED_KEYS) {
    const value = opts[key];
    const source = opts[`${key}_source`];
    if (value === undefined && source === undefined) continue;
    inputs[key] = { value, source };
  }
  for (const key of SEISMIC_BASE_SHEAR_NUMBER_KEYS) if (opts[key] !== undefined) inputs[key] = opts[key];
  return { inputs };
}

export function seismicBaseShearSheetSpec(request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const read = seismicBaseShearInputsFromOptions(request.options);
  if ("refused" in read) return read;
  const parsed = seismicBaseShearInputSchema.safeParse(read.inputs);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return { refused: `The seismic base shear block's options aren't complete: ${first ? `${first.path.join(".") || "options"}: ${first.message}` : "check them"}` };
  }
  const i = parsed.data;
  let r: ReturnType<typeof runSeismicBaseShear>["detail"];
  try {
    r = runSeismicBaseShear(i).detail;
  } catch (error) {
    if (error instanceof CalcRangeError) return { refused: error.message };
    throw error;
  }
  const mark = request.options?.mark;
  const typed = (key: string, label: string, unit: string, value: number, basis: string, maximumFractionDigits = 20): CalcSheetInput => ({ key, label: text(label), unit, bind: { from: "typed", value }, basis: text(basis), maximumFractionDigits });
  // Keep the given precision next to the source, especially just below the S1 cutoff.
  const given = (key: string, label: string, unit: string, { value, source }: Sourced) =>
    typed(key, label, unit, value, roundTo(value, 3) === value ? source : `Given ${value} (${source})`);
  // Match the period precision in the Value and How columns.
  const ta6 = roundTo(r.taS, 6);
  const taWords = `Eq. ${EQ.ta}: Ct x hn^x = ${i.ct.value} x ${i.hn_ft}^${i.x.value} = ${ta6} s`;
  const capWords = i.cu ? `Cu x Ta = ${i.cu.value} x ${ta6} = ${roundTo(i.cu.value * r.taS, 6)} s (12.8.2)` : "";
  const periodBasis =
    r.periodBasis === "approximate"
      ? `T = Ta = ${roundTo(r.tS, 6)} s, no computed period given`
      : r.periodBasis === "capped"
        ? `Computed ${i.t_computed_s} s is above Cu x Ta, so T = Cu x Ta = ${roundTo(r.tS, 6)} s`
        : `Computed ${i.t_computed_s} s, not above Cu x Ta, so T = ${roundTo(r.tS, 6)} s`;
  const printedCs = printedSeismicCoefficient(r, i.w_kip);
  const inputs: CalcSheetInput[] = [
    given("sds", "SDS (g)", "1", i.sds_g),
    given("sd1", "SD1 (g)", "1", i.sd1_g),
    ...(i.s1_g ? [given("s1", "S1 (g)", "1", i.s1_g)] : []),
    given("tl", "TL", "s", i.tl_s),
    given("r", "R", "1", i.r),
    given("ie", "Ie", "1", i.ie),
    typed("hn", "Structural height hn", "ft", i.hn_ft, "Typed on the block"),
    given("ct", "Period coefficient Ct", "1", i.ct),
    given("x", "Period exponent x", "1", i.x),
    typed("ta", "Approximate period Ta", "s", r.taS, taWords, 6),
    ...(i.t_computed_s !== undefined ? [typed("t_computed", "Computed period", "s", i.t_computed_s, "Typed on the block (from analysis)")] : []),
    ...(i.cu ? [given("cu", "Period limit coefficient Cu", "1", i.cu), typed("cu_ta", "Period limit Cu x Ta", "s", i.cu.value * r.taS, capWords, 6)] : []),
    typed("t", "Period used T", "s", r.tS, periodBasis, 6),
    typed("cs", "Seismic response coefficient Cs", "1", r.cs, `Method 2, Eq. ${EQ[r.governs]} sets it: Cs = ${printedCs.text}`, printedCs.digits),
    typed("w", "Effective seismic weight W", "kip", i.w_kip, "Typed on the block"),
  ];
  const s1Words = typeof r.csMinS1 === "number" ? fmt(r.csMinS1, 6) : r.csMinS1 === "not_applicable" ? "not applicable (S1 below 0.6g)" : "not checked: S1 not given";
  const limitRow = (limit: typeof r.governs, what: string, value: string) => [`Eq. ${EQ[limit]}`, what, r.governs === limit ? printedCs.text : value, r.governs === limit ? "SETS Cs" : ""];
  return {
    template: SEISMIC_BASE_SHEAR_SHEET_ID,
    title: text(`Seismic base shear, equivalent lateral force${typeof mark === "string" && mark.trim() ? ` — ${mark.trim()}` : ""}`),
    inputs,
    lookups: [],
    steps: [{ key: "base_shear", label: "V = Cs x W", formula: "{cs} * {w}", unit: "kip" }],
    checks: [],
    citations: [
      { section: `ASCE/SEI 7 12.8.1, Eq. ${EQ.baseShear} and ${EQ.cs} to ${EQ.csMinS1}`, edition: "7-22", note: "Base shear, Cs and its upper and lower limits" },
      { section: "Method", note: text(SEISMIC_BASE_SHEAR_METHOD_NOTE) },
      { section: `ASCE/SEI 7 12.8.2, 12.8.2.1, Eq. ${EQ.ta}`, edition: "7-22", note: "Approximate period Ta = Ct hn^x; a computed period capped at Cu Ta" },
      { section: "Basis", note: text(SEISMIC_BASE_SHEAR_INPUTS_NOTE) },
      { section: "Not checked here", note: "whether ELF is permitted (12.6), the maximum SDS value of 12.8.1.3, redundancy, the vertical distribution of forces and drift" },
    ],
    sections: [
      {
        title: "Limits on Cs",
        headers: ["Equation", "Limit", "Cs", "Result"],
        rows: [
          limitRow("cs", "SDS / (R/Ie)", fmt(r.csSds, 6)),
          limitRow(r.csMaxBy, r.csMaxBy === "csMaxShort" ? "Upper: SD1 / (T R/Ie), T up to TL" : "Upper: SD1 TL / (T^2 R/Ie), T over TL", fmt(r.csMax, 6)),
          limitRow("csMin", "Lower: max(0.044 SDS Ie, 0.01)", fmt(r.csMin, 6)),
          limitRow("csMinS1", "Lower where S1 is 0.6g or more: 0.5 S1 / (R/Ie)", s1Words),
        ],
      },
    ],
    result: { key: "base_shear", label: "Seismic base shear V" },
  };
}

export const SEISMIC_BASE_SHEAR_SHEET: CalcSheetTemplateRow = {
  id: SEISMIC_BASE_SHEAR_SHEET_ID,
  label: "Seismic base shear (ASCE 7-22 ELF)",
  discipline: "structure",
  build: (_model, request) => seismicBaseShearSheetSpec(request),
  // Every input is on the block: no element edit changes what it prints.
  additionalReads: () => () => false,
};
