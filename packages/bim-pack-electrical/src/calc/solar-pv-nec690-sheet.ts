// SPDX-License-Identifier: Apache-2.0
import { round } from "@permitzip/bim-calc";
import type { CalcSheetBuildRequest, CalcSheetInput, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import {
  SOLAR_PV_CALC_ID,
  SOLAR_PV_INPUTS_NOTE,
  SOLAR_PV_SCOPE_NOTE,
  runSolarPvNec690,
  solarPvInputSchema,
  type SolarPvInput,
} from "./solar-pv-nec690";

/**
 * `electrical.solar_pv_nec690` as a live calculation sheet block (NEC 2023 Articles 690 & 705).
 * Every option is a flat scalar so sheet blocks store exact, deterministic array parameters.
 */

export const SOLAR_PV_SHEET_ID = SOLAR_PV_CALC_ID;

const SOLAR_PV_NUMBER_KEYS = [
  "module_pmax_w",
  "module_voc_v",
  "module_vmp_v",
  "module_isc_a",
  "module_imp_a",
  "voc_temp_coeff_pct_per_c",
  "vmp_temp_coeff_pct_per_c",
  "module_max_series_fuse_a",
  "min_ambient_temp_c",
  "max_ambient_temp_c",
  "cell_temp_rise_c",
  "inverter_max_dc_v",
  "mppt_min_v",
  "mppt_max_v",
  "inverter_ac_kw",
  "inverter_ac_voltage_v",
  "inverter_phases",
  "inverter_max_ac_output_a",
  "inverter_count",
  "modules_per_string",
  "parallel_strings_per_inverter",
  "panel_busbar_rating_a",
  "main_breaker_rating_a",
  "service_rating_a",
] as const;

const KNOWN_BLOCK_OPTIONS = new Set<string>([
  ...SOLAR_PV_NUMBER_KEYS,
  "mark",
  "interconnection_method",
  "useBuiltinFallback",
]);

const fmt = (v: number, places = 2) =>
  round(v, places).toLocaleString("en-US", { minimumFractionDigits: places, maximumFractionDigits: places });

const cleanText = (s: string) =>
  s
    .replace(/…/g, "...")
    .replace(/[–—]/g, "-")
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/\|/g, "/")
    .replace(/≥/g, ">=")
    .replace(/≤/g, "<=")
    .replace(/§/g, "");

/** Convert typed `SolarPvInput` into flat scalar block options for `documents.placeCalcBlock`. */
export function solarPvSheetOptions(
  input: SolarPvInput,
): { readonly options: Record<string, string | number> } | { readonly refused: string } {
  const parsed = solarPvInputSchema.safeParse(input);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      refused: `The solar PV block's inputs aren't valid: ${first ? `${first.path.join(".") || "inputs"}: ${first.message}` : "check them"}`,
    };
  }
  const i = parsed.data;
  const options: Record<string, string | number> = {
    module_pmax_w: i.module_pmax_w,
    module_voc_v: i.module_voc_v,
    module_vmp_v: i.module_vmp_v,
    module_isc_a: i.module_isc_a,
    module_imp_a: i.module_imp_a,
    voc_temp_coeff_pct_per_c: i.voc_temp_coeff_pct_per_c,
    vmp_temp_coeff_pct_per_c: i.vmp_temp_coeff_pct_per_c,
    min_ambient_temp_c: i.min_ambient_temp_c,
    max_ambient_temp_c: i.max_ambient_temp_c,
    cell_temp_rise_c: i.cell_temp_rise_c,
    inverter_max_dc_v: i.inverter_max_dc_v,
    mppt_min_v: i.mppt_min_v,
    mppt_max_v: i.mppt_max_v,
    inverter_ac_kw: i.inverter_ac_kw,
    inverter_ac_voltage_v: i.inverter_ac_voltage_v,
    inverter_phases: i.inverter_phases,
    inverter_count: i.inverter_count,
    modules_per_string: i.modules_per_string,
    parallel_strings_per_inverter: i.parallel_strings_per_inverter,
  };
  if (i.mark !== undefined) options.mark = i.mark;
  if (i.module_max_series_fuse_a !== undefined) options.module_max_series_fuse_a = i.module_max_series_fuse_a;
  if (i.inverter_max_ac_output_a !== undefined) options.inverter_max_ac_output_a = i.inverter_max_ac_output_a;
  if (i.panel_busbar_rating_a !== undefined) options.panel_busbar_rating_a = i.panel_busbar_rating_a;
  if (i.main_breaker_rating_a !== undefined) options.main_breaker_rating_a = i.main_breaker_rating_a;
  if (i.service_rating_a !== undefined) options.service_rating_a = i.service_rating_a;
  if (i.interconnection_method !== undefined) options.interconnection_method = i.interconnection_method;
  return { options };
}

/** Rebuild structured `electrical.solar_pv_nec690` calc inputs from flat sheet block options. */
export function solarPvInputsFromOptions(
  options: Readonly<Record<string, unknown>> | undefined,
): { readonly inputs: Record<string, unknown> } | { readonly refused: string } {
  const opts = options ?? {};
  const unknown = Object.keys(opts)
    .filter((k) => !KNOWN_BLOCK_OPTIONS.has(k))
    .sort();
  if (unknown.length > 0) {
    return {
      refused: `The solar PV block doesn't take ${unknown.join(", ")}.`,
    };
  }
  const inputs: Record<string, unknown> = {};
  if (opts.mark !== undefined) inputs.mark = opts.mark;
  if (opts.interconnection_method !== undefined) inputs.interconnection_method = opts.interconnection_method;
  for (const key of SOLAR_PV_NUMBER_KEYS) {
    if (opts[key] !== undefined) inputs[key] = opts[key];
  }
  return { inputs };
}

export function solarPvNec690SheetSpec(request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const read = solarPvInputsFromOptions(request.options);
  if ("refused" in read) return read;
  const parsed = solarPvInputSchema.safeParse(read.inputs);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      refused: `The solar PV block's options aren't complete: ${first ? `${first.path.join(".") || "options"}: ${first.message}` : "check them"}`,
    };
  }
  const i = parsed.data;
  let r: ReturnType<typeof runSolarPvNec690>["detail"];
  try {
    r = runSolarPvNec690(i).detail;
  } catch (error) {
    if (error instanceof RangeError) return { refused: error.message };
    throw error;
  }

  const mark = typeof request.options?.mark === "string" && request.options.mark.trim() ? request.options.mark.trim() : i.mark;
  const typed = (key: string, label: string, unit: string, value: number, basis: string, maximumFractionDigits = 2): CalcSheetInput => ({
    key,
    label: cleanText(label),
    unit,
    bind: { from: "typed", value },
    basis: cleanText(basis),
    maximumFractionDigits,
  });

  const inputs: CalcSheetInput[] = [
    typed("mod_pmax", "Module STC Pmax", "W", i.module_pmax_w, `Voc ${fmt(i.module_voc_v, 1)} V, Vmp ${fmt(i.module_vmp_v, 1)} V, Isc ${fmt(i.module_isc_a, 2)} A`, 1),
    typed("n_series", "Modules per string", "ea", i.modules_per_string, `Allowed window: ${r.minModulesPerString} to ${r.maxModulesPerString} modules`, 0),
    typed("n_parallel", "Parallel strings / inverter", "ea", i.parallel_strings_per_inverter, `${i.inverter_count} inverter(s), ${r.totalModules} modules total`, 0),
    typed("voc_cold", "Cold module Voc", "V", r.vocColdV, `Tmin = ${i.min_ambient_temp_c} C, beta_Voc = ${i.voc_temp_coeff_pct_per_c}%/C`, 2),
    typed("vmp_hot", "Hot module Vmp", "V", r.vmpHotV, `Tcell = ${r.cellTempHotC} C (${i.max_ambient_temp_c} C + ${i.cell_temp_rise_c} C rise), beta_Vmp = ${i.vmp_temp_coeff_pct_per_c}%/C`, 2),
    typed("p_dc", "Array DC capacity", "kW", r.dcCapacityKw, `${r.totalModules} x ${i.module_pmax_w} W`, 2),
    typed("p_ac", "Inverter AC capacity", "kW", r.acCapacityKw, `${i.inverter_count} x ${i.inverter_ac_kw} kW at ${i.inverter_ac_voltage_v} V ${i.inverter_phases}-ph`, 2),
    typed("i_isc", "Module STC Isc", "A", i.module_isc_a, r.moduleMaxSeriesFuseA !== null ? `Max series fuse ${r.moduleMaxSeriesFuseA} A` : "Max series fuse not specified", 2),
    typed("i_ac", "Total PV AC output current", "A", r.totalAcOutputA, `${round(r.inverterAcOutputA, 2)} A/inverter x ${i.inverter_count}`, 2),
  ];

  const stringRows: string[][] = [
    [
      "Cold string Voc (690.7(A)(1))",
      `${fmt(r.stringVocMaxV, 2)} V (${i.modules_per_string} x ${fmt(r.vocColdV, 2)} V)`,
      `<= ${fmt(r.inverterMaxDcV, 0)} V (max ${r.maxModulesPerString} mod/str)`,
      fmt(r.stringVocMaxV / r.inverterMaxDcV, 3),
      r.stringVocOk ? "PASS" : "FAIL",
    ],
    [
      "Hot string Vmp (MPPT min)",
      `${fmt(r.stringVmpHotV, 2)} V (${i.modules_per_string} x ${fmt(r.vmpHotV, 2)} V)`,
      `>= ${fmt(r.mpptMinV, 0)} V (min ${r.minModulesPerString} mod/str)`,
      fmt(r.stringVmpHotV / r.mpptMinV, 3),
      r.stringMpptMinOk ? "PASS" : "FAIL",
    ],
    [
      "Cold string Vmp (MPPT max)",
      `${fmt(r.stringVmpColdV, 2)} V (${i.modules_per_string} x ${fmt(r.vmpColdV, 2)} V)`,
      `<= ${fmt(r.mpptMaxV, 0)} V`,
      fmt(r.stringVmpColdV / r.mpptMaxV, 3),
      r.stringMpptMaxOk ? "PASS" : "FAIL",
    ],
  ];

  const circuitRows: string[][] = [
    [
      "DC String (690.8 / 690.9)",
      `${fmt(r.stringMaxCurrentA, 2)} A (1.25 x Isc)`,
      `${fmt(r.stringMinAmpacityA, 2)} A (1.5625 x Isc)`,
      r.stringOcpdA !== null ? `${r.stringOcpdA} A` : "OVER 6000 A",
      r.stringFusingRequired
        ? r.moduleMaxSeriesFuseA !== null
          ? `${r.stringFuseOk ? "PASS" : "FAIL"} (fuse <= ${r.moduleMaxSeriesFuseA} A)`
          : "VERIFY FUSE"
        : "NO FUSE REQ (<3 str)",
    ],
    [
      `DC Combined (${i.parallel_strings_per_inverter} strings)`,
      `${fmt(r.combinedDcMaxCurrentA, 2)} A`,
      `${fmt(r.combinedDcMinAmpacityA, 2)} A`,
      r.combinedDcOcpdA !== null ? `${r.combinedDcOcpdA} A` : "OVER 6000 A",
      r.combinedDcOcpdA !== null ? "SIZED" : "FAIL",
    ],
    [
      `AC Output (${i.inverter_ac_voltage_v} V ${i.inverter_phases}-ph)`,
      `${fmt(r.totalAcOutputA, 2)} A`,
      `${fmt(r.pvAcMinAmpacityA, 2)} A (125%)`,
      r.pvAcOcpdA !== null ? `${r.pvAcOcpdA} A` : "OVER 6000 A",
      r.pvAcOcpdA !== null ? "SIZED" : "FAIL",
    ],
  ];

  const interRows: string[][] =
    r.interconnectionMethod === null
      ? [["Not evaluated", "-", "-", "-", "NOT_EVALUATED"]]
      : r.interconnectionMethod === "supply_side_tap"
        ? [
            [
              "Supply-side tap (705.11)",
              `PV OCPD ${r.pvAcOcpdA ?? "-"} A`,
              r.serviceRatingA !== null ? `Service ${r.serviceRatingA} A` : "Service rating not given",
              r.busbarUtilization !== null ? fmt(r.busbarUtilization, 3) : "n/a",
              r.interconnectionStatus,
            ],
          ]
        : [
            [
              r.interconnectionMethod === "120_pct_opposite_end" ? "120% opposite end (705.12(B)(3)(2))" : "Sum of breakers (705.12(B)(3)(1))",
              `${r.mainBreakerRatingA} A main + ${r.pvAcOcpdA ?? "-"} A PV = ${r.combinedOcpdA ?? "-"} A`,
              `Limit ${fmt(r.busbarLimitA ?? 0, 1)} A (max PV ${r.maxPvBreakerA} A on ${r.panelBusbarRatingA} A bus)`,
              r.busbarUtilization !== null ? fmt(r.busbarUtilization, 3) : "n/a",
              r.interconnectionStatus,
            ],
          ];

  const summaryRows: string[][] = [
    [
      cleanText(mark ?? "PV Array"),
      `${fmt(r.dcCapacityKw, 2)} kW DC / ${fmt(r.acCapacityKw, 2)} kW AC (ILR ${fmt(r.dcAcRatio, 3)})`,
      `String ${i.modules_per_string}s x ${i.parallel_strings_per_inverter}p x ${i.inverter_count} inv`,
      r.failedChecks.length === 0 ? "All NEC 690 / 705 checks satisfied" : cleanText(`Failed: ${r.failedChecks.join(", ")}`),
      r.status,
    ],
  ];

  return {
    template: SOLAR_PV_SHEET_ID,
    title: cleanText(`NEC 2023 Art. 690 / 705 Solar PV Sizing${mark ? ` - ${mark}` : ""}`),
    inputs,
    lookups: [],
    steps: [
      { key: "v_str_max", label: "Cold string Voc = N_series x Voc_cold", formula: "{n_series} * {voc_cold}", unit: "V" },
      { key: "v_str_vmp", label: "Hot string Vmp = N_series x Vmp_hot", formula: "{n_series} * {vmp_hot}", unit: "V" },
      { key: "ilr", label: "DC/AC loading ratio (ILR) = P_dc / P_ac", formula: "{p_dc} / {p_ac}", unit: "1" },
      { key: "i_dc_str", label: "String continuous ampacity = 1.5625 x Isc", formula: "1.5625 * {i_isc}", unit: "A" },
      { key: "i_ac_min", label: "PV AC continuous ampacity = 1.25 x I_ac", formula: "1.25 * {i_ac}", unit: "A" },
    ],
    checks: [],
    citations: [
      { section: "NEC 690.7(A)(1)", edition: "2023", note: cleanText("Maximum PV DC string open-circuit voltage at site minimum ambient temperature") },
      { section: "NEC 690.8 & 690.9, Table 240.6(A)", edition: "2023", note: cleanText("DC maximum current (1.25 x Isc), continuous ampacity & OCPD (1.5625 x Isc), and 3+ parallel string fusing") },
      { section: "NEC 690.8(A)(3), 705.28, 705.12(B)(3), 705.11", edition: "2023", note: cleanText("Inverter AC output circuit sizing (125%) and load-side 120% / sum-of-breakers or supply-side tap interconnection") },
      { section: "Basis", note: cleanText(SOLAR_PV_INPUTS_NOTE) },
      { section: "Not checked here", note: cleanText(SOLAR_PV_SCOPE_NOTE) },
    ],
    sections: [
      {
        title: "String Voltage Window (NEC 690.7(A)(1) & MPPT)",
        headers: ["Check", "Calculated", "Limit / Window", "Ratio", "Status"],
        rows: stringRows.map((row) => row.map(cleanText)),
      },
      {
        title: "DC & AC Circuits (NEC 690.8, 690.9, 705.28)",
        headers: ["Circuit", "Max Current", "Min Ampacity (125%)", "OCPD Rating", "Status / Notes"],
        rows: circuitRows.map((row) => row.map(cleanText)),
      },
      {
        title: "Interconnection Compliance (NEC 705.12(B)(3) / 705.11)",
        headers: ["Method", "Applied Current", "Allowable Limit", "Utilization", "Status"],
        rows: interRows.map((row) => row.map(cleanText)),
      },
      {
        title: "Governing Solar PV Summary",
        headers: ["Mark", "Capacity & ILR", "Array Layout", "Summary", "Status"],
        rows: summaryRows.map((row) => row.map(cleanText)),
      },
    ],
    result: { key: "ilr", label: `Governing status: ${r.status} (DC/AC Ratio)` },
  };
}

export const SOLAR_PV_NEC690_SHEET: CalcSheetTemplateRow = {
  id: SOLAR_PV_SHEET_ID,
  label: "NEC 690 / 705 Solar PV Sizing & Interconnection",
  discipline: "electrical",
  build: (_model, request) => solarPvNec690SheetSpec(request),
  additionalReads: () => () => false,
};
