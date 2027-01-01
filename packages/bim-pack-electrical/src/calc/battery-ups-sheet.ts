// SPDX-License-Identifier: Apache-2.0
import { round } from "@permitzip/bim-calc";
import type { CalcSheetBuildRequest, CalcSheetInput, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import {
  BATTERY_UPS_IEEE485_CALC_ID,
  BATTERY_UPS_INPUTS_NOTE,
  BATTERY_UPS_SCOPE_NOTE,
  batteryUpsIeee485InputSchema,
  runBatteryUpsIeee485,
  type BatteryUpsIeee485Input,
} from "./battery-ups";

/**
 * `electrical.battery_ups_ieee485` as a live calculation block on a sheet.
 * All options are flat scalars so sheet blocks store exact, deterministic
 * parameters. Multi-period duty cycles use `p<n>_duration_min` and `p<n>_load_a`
 * (n = 1..10, no gaps).
 */

export const BATTERY_UPS_IEEE485_SHEET_ID = BATTERY_UPS_IEEE485_CALC_ID;

const SCALAR_KEYS = [
  "mark",
  "mode",
  "chemistry",
  "nominal_v",
  "dc_bus_v",
  "ups_load_kw",
  "ups_load_pf",
  "inverter_efficiency",
  "load_a",
  "load_kw",
  "runtime_min",
  "min_system_v",
  "max_system_v",
  "eod_v_per_cell",
  "float_v_per_cell",
  "ambient_temp_f",
  "design_margin",
  "aging_factor",
  "recharge_hours",
  "recharge_efficiency_factor",
  "continuous_dc_load_a",
  "parallel_strings",
  "provided_ah_per_string",
] as const;

const KNOWN_SCALARS = new Set<string>(SCALAR_KEYS);
const PERIOD_KEY = /^p([1-9]|10)_(duration_min|load_a)$/;

const fmt = (v: number, places = 2): string =>
  round(v, places).toLocaleString("en-US", { minimumFractionDigits: places, maximumFractionDigits: places });

const clean = (s: string): string =>
  s
    .replace(/\|/g, "/")
    .replace(/[–—]/g, "-")
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/≥/g, ">=")
    .replace(/≤/g, "<=")
    .replace(/§/g, "Sec. ")
    .replace(/°/g, " deg ")
    .replace(/×/g, "x");

/** Convert typed `BatteryUpsIeee485Input` into flat scalar block options for `documents.placeCalcBlock`. */
export function batteryUpsIeee485SheetOptions(
  input: BatteryUpsIeee485Input,
): { readonly options: Record<string, string | number> } | { readonly refused: string } {
  const parsed = batteryUpsIeee485InputSchema.safeParse(input);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      refused: `The IEEE 485 battery/UPS block's inputs aren't valid: ${first ? `${first.path.join(".") || "inputs"}: ${first.message}` : "check them"}`,
    };
  }
  const i = parsed.data;
  const options: Record<string, string | number> = {
    mode: i.mode,
    chemistry: i.chemistry,
    ambient_temp_f: i.ambient_temp_f,
    design_margin: i.design_margin,
    aging_factor: i.aging_factor,
    recharge_hours: i.recharge_hours,
    continuous_dc_load_a: i.continuous_dc_load_a,
    parallel_strings: i.parallel_strings,
  };
  if (i.mark !== undefined) options.mark = i.mark;
  if (i.nominal_v !== undefined) options.nominal_v = i.nominal_v;
  if (i.dc_bus_v !== undefined) options.dc_bus_v = i.dc_bus_v;
  if (i.mode === "ac_ups") {
    options.ups_load_pf = i.ups_load_pf;
    options.inverter_efficiency = i.inverter_efficiency;
  }
  if (i.ups_load_kw !== undefined) options.ups_load_kw = i.ups_load_kw;
  if (i.load_a !== undefined) options.load_a = i.load_a;
  if (i.load_kw !== undefined) options.load_kw = i.load_kw;
  if (i.runtime_min !== undefined) options.runtime_min = i.runtime_min;
  if (i.min_system_v !== undefined) options.min_system_v = i.min_system_v;
  if (i.max_system_v !== undefined) options.max_system_v = i.max_system_v;
  if (i.eod_v_per_cell !== undefined) options.eod_v_per_cell = i.eod_v_per_cell;
  if (i.float_v_per_cell !== undefined) options.float_v_per_cell = i.float_v_per_cell;
  if (i.recharge_efficiency_factor !== undefined) options.recharge_efficiency_factor = i.recharge_efficiency_factor;
  if (i.provided_ah_per_string !== undefined) options.provided_ah_per_string = i.provided_ah_per_string;
  if (i.periods !== undefined) {
    for (let idx = 0; idx < i.periods.length; idx++) {
      const p = i.periods[idx];
      if (!p) continue;
      options[`p${idx + 1}_duration_min`] = p.duration_min;
      options[`p${idx + 1}_load_a`] = p.load_a;
    }
  }
  return { options };
}

/** Rebuild structured `electrical.battery_ups_ieee485` calc inputs from flat sheet block options. */
export function batteryUpsIeee485InputsFromOptions(
  options: Readonly<Record<string, unknown>> | undefined,
): { readonly inputs: Record<string, unknown> } | { readonly refused: string } {
  const opts = options ?? {};
  const unknown = Object.keys(opts)
    .filter((k) => !KNOWN_SCALARS.has(k) && !PERIOD_KEY.test(k))
    .sort();
  if (unknown.length > 0) {
    return {
      refused: `The IEEE 485 battery/UPS block doesn't take ${unknown.join(", ")}: give mode, chemistry, nominal_v/dc_bus_v, duty cycle (runtime_min + load_a/load_kw/ups_load_kw, or p1_duration_min/p1_load_a..p10_*), and optional IEEE 485/946 factors.`,
    };
  }
  const inputs: Record<string, unknown> = {};
  for (const key of SCALAR_KEYS) {
    if (opts[key] !== undefined) inputs[key] = opts[key];
  }
  const periodIndices = [
    ...new Set(
      Object.keys(opts)
        .map((k) => PERIOD_KEY.exec(k)?.[1])
        .filter((n): n is string => n !== undefined)
        .map(Number),
    ),
  ].sort((a, b) => a - b);

  if (periodIndices.length > 0) {
    if (periodIndices.some((n, idx) => n !== idx + 1)) {
      return {
        refused: `Number duty-cycle periods consecutively from p1 to p${periodIndices.length} with no gaps; found ${periodIndices.map((n) => `p${n}`).join(", ")}.`,
      };
    }
    inputs.periods = periodIndices.map((n) => ({
      duration_min: opts[`p${n}_duration_min`],
      load_a: opts[`p${n}_load_a`],
    }));
  }
  return { inputs };
}

export function batteryUpsIeee485SheetSpec(request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const read = batteryUpsIeee485InputsFromOptions(request.options);
  if ("refused" in read) return read;
  const parsed = batteryUpsIeee485InputSchema.safeParse(read.inputs);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      refused: `The IEEE 485 battery/UPS block's options aren't complete: ${first ? `${first.path.join(".") || "options"}: ${first.message}` : "check them"}`,
    };
  }
  const r = runBatteryUpsIeee485(parsed.data).detail;
  const mark = r.mark;

  const typed = (key: string, label: string, unit: string, value: number, basis: string, maximumFractionDigits = 2): CalcSheetInput => ({
    key,
    label: clean(label),
    unit,
    bind: { from: "typed", value },
    basis: clean(basis),
    maximumFractionDigits,
  });

  const inputs: CalcSheetInput[] = [
    typed("v_nom", "Nominal DC bus voltage", "V", r.nominalV, `Window ${fmt(r.minSystemV, 1)}-${fmt(r.maxSystemV, 1)} V (${r.mode === "ac_ups" ? "AC UPS DC bus" : "DC stationary"})`, 1),
    typed("n_cells", "Series cells selected", "cells", r.nCellsSelected, `Bounds ${r.nCellsMin}..${r.nCellsMax} cells (EOD ${fmt(r.eodVPerCell, 2)} V, float ${fmt(r.floatVPerCell, 2)} V)`, 0),
    typed("i_dc", "Governing DC discharge current", "A", round(r.iDcA, 2), r.upsLoadKw !== null ? `UPS ${fmt(r.upsLoadKw, 1)} kW (${fmt(r.upsLoadKva ?? 0, 1)} kVA @ PF ${fmt(r.upsLoadPf ?? 0.9, 2)}, eff ${fmt((r.inverterEfficiency ?? 0.94) * 100, 1)}%)` : `${r.sections.length} duty period(s), total ${fmt(r.totalDurationMin, 1)} min`, 2),
    typed("ah_unc", "Uncorrected C8 capacity", "Ah", round(r.ahUncorrected, 2), `Raw ${fmt(r.ahRaw, 2)} Ah; Peukert k = ${fmt(r.peukertK, 2)}, governing S${r.governingSection}`, 2),
    typed("kt", "Temperature factor Kt", "1", round(r.ktFactor, 4), `Ambient ${fmt(r.ambientTempF, 1)} F (${r.chemistryLabel})`, 4),
    typed("md", "Design margin Md", "1", round(r.designMargin, 3), "IEEE 485 Sec. 6.3.2", 3),
    typed("fa", "Aging factor Fa", "1", round(r.agingFactor, 3), "IEEE 485 Sec. 6.3.3", 3),
    typed("strings", "Parallel strings", "1", r.parallelStrings, r.parallelStringsWarning ? "ADVISORY: >4 parallel strings (IEEE 485 Sec. 5.2)" : "Within IEEE 485 <=4 strings guideline", 0),
    typed("i_chg", "Minimum charger current", "A", round(r.chargerAmpsMin, 2), `IEEE 946: ${fmt(r.continuousDcLoadA, 1)} A cont + (${fmt(r.ahRaw, 1)} Ah x ${fmt(r.rechargeEfficiencyFactor, 2)}) / ${fmt(r.rechargeHours, 1)} h -> ${r.chargerStandardA} A std`, 2),
  ];

  const dutyRows: string[][] = r.sections.map((s) => [
    `S${s.section}${s.section === r.governingSection ? " (GOV)" : ""}`,
    `${fmt(s.durationMin, 1)} min`,
    `${fmt(s.cumulativeMin, 1)} min`,
    `${fmt(s.loadA, 2)} A`,
    `${fmt(s.rawAhCumulative, 2)} Ah`,
    `${fmt(s.uncorrectedAh, 2)} Ah`,
  ]);

  const sizingRows: string[][] = [
    [
      "Cell count window",
      `${r.nCellsSelected} cells`,
      `${r.nCellsMin} to ${r.nCellsMax} cells (${fmt(r.eodBusV, 1)}-${fmt(r.floatBusV, 1)} V)`,
      r.windowConflict ? "CONFLICT" : "PASS",
    ],
    [
      "Required bank capacity",
      `${fmt(r.ahRequired, 2)} Ah (${fmt(r.ahPerStringRequired, 2)} Ah/str)`,
      `Recommend ${r.recommendedAhPerString} Ah/str x ${r.parallelStrings}`,
      r.providedAhPerString === null
        ? "SIZED"
        : r.capacityOk
          ? `PASS (${fmt((r.capacityUtilization ?? 0) * 100, 1)}%)`
          : `FAIL (${fmt((r.capacityUtilization ?? 0) * 100, 1)}%)`,
    ],
    [
      "Provided bank capacity",
      r.providedAhPerString !== null ? `${fmt(r.providedAhPerString, 1)} Ah/str (${fmt(r.providedAhTotal ?? 0, 1)} Ah total)` : "Not specified (sizing mode)",
      r.parallelStringsWarning ? `Warning: ${r.parallelStrings} > 4 strings` : `${r.parallelStrings} string(s)`,
      r.capacityOk ? "PASS" : "FAIL",
    ],
    [
      "Battery charger (IEEE 946)",
      `${fmt(r.chargerAmpsMin, 2)} A min`,
      `${r.chargerStandardA} A standard; recharge heat ${fmt(r.heatRejectionBtuh, 0)} BTU/h`,
      r.chargerAmpsMin > 400 ? "REVIEW" : "PASS",
    ],
    [
      "Room ventilation (NEC 480)",
      r.emitsHydrogen ? `${fmt(r.qVentCfm, 2)} cfm H2 exhaust` : "0 cfm H2 (sealed LFP)",
      r.emitsHydrogen ? "IEEE 1635 / ASHRAE 21 (<1% H2)" : "Verify UL 9540A / IFC 1207",
      "ADVISORY",
    ],
  ];

  return {
    template: BATTERY_UPS_IEEE485_SHEET_ID,
    title: clean(`IEEE 485-2020 Battery & UPS Sizing${mark ? ` - ${mark}` : ""} (${r.chemistryLabel})`),
    inputs,
    lookups: [],
    steps: [
      { key: "ah_req", label: "Required C8 capacity = Ah_unc x Kt x Md x Fa", formula: "{ah_unc} * {kt} * {md} * {fa}", unit: "Ah" },
      { key: "ah_str", label: "Required capacity per string = Ah_req / strings", formula: "{ah_req} / {strings}", unit: "Ah" },
    ],
    checks: [],
    citations: [
      { section: "IEEE Std 485-2020 Sec. 5.2, 5.3, 6.2, 6.3, Table 1", edition: "2020", note: clean("Lead-acid stationary battery cell bounds, duty-cycle sections, temperature/margin/aging derating, and parallel strings") },
      { section: "IEEE Std 1115 / IEEE Std 946 / NEC 480.10 / IEEE 1635", note: clean("Ni-Cd/LFP rate adjustment, battery charger sizing, recharge thermal rejection, and H2 dilution ventilation") },
      { section: "Basis", note: clean(BATTERY_UPS_INPUTS_NOTE) },
      { section: "Not checked here", note: clean(BATTERY_UPS_SCOPE_NOTE) },
    ],
    sections: [
      {
        title: "Duty cycle sections (IEEE 485 Sec. 6.2 + Peukert C8)",
        headers: ["Section", "Step Time", "Cumul. Time", "Load (A)", "Raw Ah", "Uncorrected C8 Ah"],
        rows: dutyRows.map((row) => row.map(clean)),
      },
      {
        title: "Sizing, charger & ventilation summary",
        headers: ["Check", "Demand / Calculated", "Selection / Basis", "Status"],
        rows: sizingRows.map((row) => row.map(clean)),
      },
    ],
    result: { key: "ah_str", label: `Governing status: ${r.status} (Required Ah/string; recommend ${r.recommendedAhPerString} Ah)` },
  };
}

export const BATTERY_UPS_IEEE485_SHEET: CalcSheetTemplateRow = {
  id: BATTERY_UPS_IEEE485_SHEET_ID,
  label: "IEEE 485-2020 battery bank & UPS sizing",
  discipline: "electrical",
  build: (_model, request) => batteryUpsIeee485SheetSpec(request),
  additionalReads: () => () => false,
};
