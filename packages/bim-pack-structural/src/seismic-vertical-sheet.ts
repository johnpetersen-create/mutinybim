// SPDX-License-Identifier: Apache-2.0
import { CALC_OPTION_LENGTH, optionPieces, readOptionPieces, type CalcSheetBuildRequest, type CalcSheetInput, type CalcSheetSpec, type CalcSheetStep, type CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import { CalcRangeError, roundTo, type Sourced } from "./calc-inputs";
import { printableCalcText } from "./calc-words";
import {
  ASCE7_22_VERTICAL_EQ as EQ,
  SEISMIC_VERTICAL_DISTRIBUTION_CALC_ID,
  SEISMIC_VERTICAL_INPUTS_NOTE,
  DIAPHRAGM_LIMITS,
  DIAPHRAGM_WEIGHT_BASIS,
  runSeismicVerticalDistribution,
  seismicVerticalDistributionInputSchema,
  type DiaphragmForceGoverns,
  type SeismicVerticalDistributionInput,
} from "./seismic-vertical";

/**
 * `struct.asce7_seismic_vertical_distribution` as a live calculation block on
 * a sheet (#2318). Reads nothing from the model: its flat options carry
 * `base_shear_kip`, `period_s`, optional `sds_g` and `ie` (each with
 * `<key>_source`), and `levels_json` (or chunked `levels_json_0`, ... via
 * kernel `optionPieces`). Validates and solves through the exact same schema
 * and solver as `CALC_POINT` so script and sheet outputs cannot diverge.
 */

export const SEISMIC_VERTICAL_DISTRIBUTION_SHEET_ID = SEISMIC_VERTICAL_DISTRIBUTION_CALC_ID;
export const SEISMIC_VERTICAL_SOURCED_KEYS = ["base_shear_kip", "period_s", "sds_g", "ie"] as const;
const KNOWN = new Set<string>([
  ...SEISMIC_VERTICAL_SOURCED_KEYS,
  ...SEISMIC_VERTICAL_SOURCED_KEYS.map((k) => `${k}_source`),
  "levels_json",
  "mark",
  "useBuiltinFallback",
]);

const fmt = (v: number, places: number) => roundTo(v, places).toLocaleString("en-US", { maximumFractionDigits: places });
const text = (s: string) => printableCalcText(s).replace(/≥/g, ">=").replace(/≤/g, "<=").replace(/§/g, "");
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

/** Build flat `CalcBlockSpec` options for `struct.asce7_seismic_vertical_distribution`, chunking `levels_json` when longer than `CALC_OPTION_LENGTH`. */
export function seismicVerticalDistributionSheetOptions(inputs: SeismicVerticalDistributionInput, mark?: string): Record<string, string | number> {
  const out: Record<string, string | number> = {
    base_shear_kip: inputs.base_shear_kip.value,
    base_shear_kip_source: inputs.base_shear_kip.source,
    period_s: inputs.period_s.value,
    period_s_source: inputs.period_s.source,
    ...(inputs.sds_g ? { sds_g: inputs.sds_g.value, sds_g_source: inputs.sds_g.source } : {}),
    ...(inputs.ie ? { ie: inputs.ie.value, ie_source: inputs.ie.source } : {}),
    ...(mark !== undefined ? { mark } : {}),
  };
  const encoded = JSON.stringify(inputs.levels);
  if (encoded.length <= CALC_OPTION_LENGTH) out.levels_json = encoded;
  else Object.assign(out, optionPieces("levels_json_", encoded));
  return out;
}

/** Parse flat sheet options into the calc's input shape. Unknown or conflicting options are refused, never dropped. */
export function seismicVerticalDistributionInputsFromOptions(options: Readonly<Record<string, unknown>> | undefined): { readonly inputs: Record<string, unknown> } | { readonly refused: string } {
  const opts = options ?? {};
  const unknown = Object.keys(opts).filter((k) => !KNOWN.has(k) && !/^levels_json_\d+$/.test(k)).sort();
  if (unknown.length > 0) {
    return {
      refused: `The seismic vertical distribution block doesn't take ${unknown.join(", ")}: give ${SEISMIC_VERTICAL_SOURCED_KEYS.join(", ")} each with a <key>_source, and levels_json (or levels_json_0, ...)`,
    };
  }
  const pieces = readOptionPieces(opts, "levels_json_");
  if (pieces !== null && typeof pieces === "object" && "refused" in pieces) return pieces;
  if (pieces !== null && opts.levels_json !== undefined) return { refused: "Provide either levels_json or its numbered pieces, not both." };
  const rawLevels = pieces ?? (typeof opts.levels_json === "string" ? opts.levels_json : null);
  if (rawLevels === null) return { refused: "The seismic vertical distribution block requires levels_json (or levels_json_0, ...)" };
  let levels: unknown;
  try {
    levels = JSON.parse(rawLevels);
  } catch {
    return { refused: "The seismic vertical distribution block's levels_json is not valid JSON" };
  }
  const inputs: Record<string, unknown> = { levels };
  for (const key of SEISMIC_VERTICAL_SOURCED_KEYS) {
    const value = opts[key];
    const source = opts[`${key}_source`];
    if (value === undefined && source === undefined) continue;
    inputs[key] = { value, source };
  }
  return { inputs };
}

const FPX_GOVERNS_LABEL: Readonly<Record<DiaphragmForceGoverns, string>> = {
  fpx: `Eq. ${EQ.fpx}`,
  fpxMin: `Min (Eq. ${EQ.fpxMin})`,
  fpxMax: `Max (Eq. ${EQ.fpxMax})`,
};

export function seismicVerticalDistributionSheetSpec(request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const read = seismicVerticalDistributionInputsFromOptions(request.options);
  if ("refused" in read) return read;
  const parsed = seismicVerticalDistributionInputSchema.safeParse(read.inputs);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return { refused: `The seismic vertical distribution block's options aren't complete: ${first ? `${first.path.join(".") || "options"}: ${first.message}` : "check them"}` };
  }
  const i = parsed.data;
  let r: ReturnType<typeof runSeismicVerticalDistribution>["detail"];
  try {
    r = runSeismicVerticalDistribution(i).detail;
  } catch (error) {
    if (error instanceof CalcRangeError) return { refused: error.message };
    throw error;
  }

  const mark = request.options?.mark;
  const kBasis =
    r.exponentBasis === "short_period"
      ? `12.8.3: T = ${r.periodS} s <= 0.5 s => k = 1.0`
      : r.exponentBasis === "long_period"
        ? `12.8.3: T = ${r.periodS} s >= 2.5 s => k = 2.0`
        : `12.8.3: 1 + 0.5 x (${r.periodS} - 0.5) = ${fmt(r.exponentK, 4)}`;

  const inputs: CalcSheetInput[] = [
    given("v", "Seismic base shear V", "kip", i.base_shear_kip),
    given("t", "Fundamental period T", "s", i.period_s),
    typed("k", "Distribution exponent k", "1", r.exponentK, kBasis, 4),
    typed("w_total", "Total seismic weight W", "kip", r.totalWeightKip, `Sum of w_x across ${r.levels.length} level(s)`, 2),
    ...(i.sds_g ? [given("sds", "SDS (g)", "1", i.sds_g)] : []),
    ...(i.ie ? [given("ie", "Ie", "1", i.ie)] : []),
    ...r.levels.map((lvl) =>
      typed(
        `m_${lvl.index}`,
        `Level ${lvl.index} (${lvl.name}) F_x x h_x`,
        "kip.ft",
        lvl.fxKip * lvl.heightFt,
        `C_vx = ${fmt(lvl.cvx, 4)}, F_x = ${fmt(lvl.fxKip, 2)} kip at h_x = ${lvl.heightFt} ft`,
        2,
      ),
    ),
  ];

  const momentSumFormula = r.levels.map((lvl) => `{m_${lvl.index}}`).join(" + ");
  const steps: CalcSheetStep[] = [
    { key: "base_overturning_moment", label: "Base overturning moment M_base = sum(F_x x h_x)", formula: momentSumFormula, unit: "kip.ft" },
    { key: "effective_height", label: "Resultant seismic force height h_eff = M_base / V", formula: "{base_overturning_moment} / {v}", unit: "ft" },
  ];

  // Structural seismic tables display Roof at top down to Base at bottom.
  const topDown = [...r.levels].reverse();
  const sections: NonNullable<CalcSheetSpec["sections"]>[number][] = [
    {
      title: "Vertical distribution, story shear and overturning (12.8.3, 12.8.4, 12.8.5)",
      headers: ["Level", "h_x (ft)", "w_x (kip)", "w_x h_x^k", "C_vx", "F_x (kip)", "V_x (kip)", "M_x (kip.ft)"],
      rows: [
        ...topDown.map((lvl) => [
          text(lvl.name),
          fmt(lvl.heightFt, 2),
          fmt(lvl.weightKip, 2),
          fmt(lvl.wHk, 1),
          fmt(lvl.cvx, 4),
          fmt(lvl.fxKip, 2),
          fmt(lvl.storyShearKip, 2),
          fmt(lvl.overturningMomentKipFt, 2),
        ]),
        ["Base (sum)", "0", fmt(r.totalWeightKip, 2), fmt(r.sumWHk, 1), fmt(r.sumCvx, 4), fmt(r.sumFxKip, 2), fmt(r.baseShearKip, 2), fmt(r.baseOverturningMomentKipFt, 2)],
      ],
    },
  ];

  if (r.diaphragmChecked) {
    sections.push({
      title: "Diaphragm design forces F_px (12.10.1.1)",
      headers: ["Level", "w_px (kip)", `Eq. ${EQ.fpx}`, `Min (Eq. ${EQ.fpxMin})`, `Max (Eq. ${EQ.fpxMax})`, "F_px (kip)", "Governs"],
      rows: topDown.map((lvl) => [
        text(lvl.name),
        fmt(lvl.wPxKip, 2),
        lvl.fpxRawKip !== null ? fmt(lvl.fpxRawKip, 2) : "—",
        lvl.fpxMinKip !== null ? fmt(lvl.fpxMinKip, 2) : "—",
        lvl.fpxMaxKip !== null ? fmt(lvl.fpxMaxKip, 2) : "—",
        lvl.fpxKip !== null ? fmt(lvl.fpxKip, 2) : "—",
        lvl.fpxGoverns !== null ? FPX_GOVERNS_LABEL[lvl.fpxGoverns] : "—",
      ]),
    });
  }

  const distinctWeightSources = [...new Set(r.levels.map((lvl) => lvl.weightSource))];
  const distinctWpxSources = [...new Set(r.levels.filter((lvl) => lvl.wPxExplicit).map((lvl) => lvl.wPxSource))];

  return {
    template: SEISMIC_VERTICAL_DISTRIBUTION_SHEET_ID,
    title: text(`Seismic vertical force distribution (ASCE 7-22 12.8.3)${typeof mark === "string" && mark.trim() ? ` — ${mark.trim()}` : ""}`),
    inputs,
    lookups: [],
    steps,
    checks: [],
    citations: [
      { section: `ASCE/SEI 7 12.8.3, Eq. ${EQ.fx} and ${EQ.cvx}`, edition: "7-22", note: "Vertical distribution F_x = C_vx V, C_vx = w_x h_x^k / sum(w_i h_i^k), k interpolated between 1.0 (T <= 0.5 s) and 2.0 (T >= 2.5 s)" },
      { section: `ASCE/SEI 7 12.8.4, Eq. ${EQ.vx}`, edition: "7-22", note: "Cumulative story shear V_x = sum(F_i) from level x to roof" },
      { section: "ASCE/SEI 7 12.8.5", edition: "7-22", note: "Story overturning moment M_x = sum(F_i (h_i - h_x)) and base overturning moment M_base = sum(F_i h_i)" },
      {
        section: `ASCE/SEI 7 12.10.1.1, Eq. ${EQ.fpx} to ${EQ.fpxMax}`,
        edition: "7-22",
        note: r.diaphragmChecked
          ? `Diaphragm design force F_px bounded by [0.2 SDS Ie w_px, 0.4 SDS Ie w_px]; peak F_px = ${fmt(r.maxFpxKip ?? 0, 2)} kip`
          : "Not checked: sds_g and ie were not given (f_px_kip is null)",
      },
      ...(r.diaphragmChecked ? [{ section: "Diaphragm scope", note: DIAPHRAGM_LIMITS }] : []),
      ...(r.diaphragmChecked && r.levels.some((level) => !level.wPxExplicit)
        ? [{ section: "Diaphragm weight", note: DIAPHRAGM_WEIGHT_BASIS }] : []),
      { section: "Basis", note: text(SEISMIC_VERTICAL_INPUTS_NOTE) },
      ...distinctWeightSources.map((src) => ({ section: "Story weight source", note: text(src) })),
      ...distinctWpxSources.map((src) => ({ section: "Diaphragm weight source", note: text(src) })),
      { section: "Not checked here", note: "torsion (12.8.4.2), story drift (12.8.6), P-delta (12.8.7), redundancy (rho), collector forces (12.10.2) and foundation overturning reduction (12.13.4)" },
    ],
    sections,
    result: { key: "base_overturning_moment", label: "Base overturning moment M_base" },
  };
}

export const SEISMIC_VERTICAL_DISTRIBUTION_SHEET: CalcSheetTemplateRow = {
  id: SEISMIC_VERTICAL_DISTRIBUTION_SHEET_ID,
  label: "Seismic vertical distribution (ASCE 7-22 12.8.3)",
  discipline: "structure",
  build: (_model, request) => seismicVerticalDistributionSheetSpec(request),
  // Every input is on the block: no element edit changes what it prints.
  additionalReads: () => () => false,
};
