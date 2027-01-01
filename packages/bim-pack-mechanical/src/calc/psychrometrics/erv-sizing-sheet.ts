// SPDX-License-Identifier: Apache-2.0
import type { CalcSheetBuildRequest, CalcSheetInput, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import { round } from "@permitzip/bim-calc";
import {
  ERV_INPUTS_NOTE,
  ERV_PSYCHROMETRIC_SIZING_CALC_ID,
  ERV_SCOPE_NOTE,
  ervPsychrometricSizingInputSchema,
  runErvPsychrometricSizing,
  type ErvPsychrometricSizingInput,
} from "./erv-sizing";

/**
 * `mech.erv_psychrometric_sizing` as a live calculation block on a sheet.
 * All options are flat scalars so sheet blocks store exact, deterministic
 * inputs (`device_type`, airflows, elevation, effectiveness, EATR/OACF,
 * cooling/heating design air states, climate zone, frost threshold, and core
 * static airway resistance).
 */

export const ERV_PSYCHROMETRIC_SHEET_ID = ERV_PSYCHROMETRIC_SIZING_CALC_ID;

const SCALAR_NUMBER_KEYS = [
  "oa_cfm",
  "ea_cfm",
  "supply_cfm",
  "elevation_ft",
  "sensible_effectiveness",
  "latent_effectiveness",
  "eatr_pct",
  "oacf",
  "operating_hours_per_year",
  "min_err_override",
  "frost_threshold_f",
  "oa_pd_inwg",
  "ea_pd_inwg",
  "fan_efficiency",
  "motor_efficiency",
] as const;

const COOL_KEYS = [
  "cool_oa_db_f",
  "cool_oa_wb_f",
  "cool_oa_rh_pct",
  "cool_ea_db_f",
  "cool_ea_wb_f",
  "cool_ea_rh_pct",
] as const;

const HEAT_KEYS = [
  "heat_oa_db_f",
  "heat_oa_wb_f",
  "heat_oa_rh_pct",
  "heat_ea_db_f",
  "heat_ea_wb_f",
  "heat_ea_rh_pct",
] as const;

const ALLOWED_SHEET_OPTIONS = new Set<string>([
  "mark",
  "device_type",
  "climate_zone",
  ...SCALAR_NUMBER_KEYS,
  ...COOL_KEYS,
  ...HEAT_KEYS,
  "useBuiltinFallback",
]);

const fmt = (v: number, places = 2) =>
  round(v, places).toLocaleString("en-US", { minimumFractionDigits: places, maximumFractionDigits: places });

/** Clean sheet text: ASCII-safe printable glyphs and never a pipe character (`|`). */
const clean = (s: string) =>
  s
    .replace(/\|/g, "/")
    .replace(/°/g, " deg")
    .replace(/≥/g, ">=")
    .replace(/≤/g, "<=")
    .replace(/§/g, "Sec. ")
    .replace(/—/g, " - ")
    .replace(/–/g, "-");

/** Convert typed `ErvPsychrometricSizingInput` into flat scalar block options for `documents.placeCalcBlock`. */
export function ervPsychrometricSheetOptions(
  input: ErvPsychrometricSizingInput,
): { readonly options: Record<string, string | number> } | { readonly refused: string } {
  const parsed = ervPsychrometricSizingInputSchema.safeParse(input);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      refused: `The ERV psychrometric block's inputs aren't valid: ${first ? `${first.path.join(".") || "inputs"}: ${first.message}` : "check them"}`,
    };
  }
  const i = parsed.data;
  const options: Record<string, string | number> = {
    device_type: i.device_type,
    oa_cfm: i.oa_cfm,
    elevation_ft: i.elevation_ft,
    sensible_effectiveness: i.sensible_effectiveness,
    latent_effectiveness: i.latent_effectiveness,
    eatr_pct: i.eatr_pct,
    oacf: i.oacf,
    operating_hours_per_year: i.operating_hours_per_year,
    oa_pd_inwg: i.oa_pd_inwg,
    ea_pd_inwg: i.ea_pd_inwg,
    fan_efficiency: i.fan_efficiency,
    motor_efficiency: i.motor_efficiency,
  };
  if (i.mark !== undefined) options.mark = i.mark;
  if (i.ea_cfm !== undefined) options.ea_cfm = i.ea_cfm;
  if (i.supply_cfm !== undefined) options.supply_cfm = i.supply_cfm;
  if (i.climate_zone !== undefined) options.climate_zone = i.climate_zone;
  if (i.min_err_override !== undefined) options.min_err_override = i.min_err_override;
  if (i.frost_threshold_f !== undefined) options.frost_threshold_f = i.frost_threshold_f;
  if (i.cooling !== undefined) {
    options.cool_oa_db_f = i.cooling.oa_db_f;
    if (i.cooling.oa_wb_f !== undefined) options.cool_oa_wb_f = i.cooling.oa_wb_f;
    if (i.cooling.oa_rh_pct !== undefined) options.cool_oa_rh_pct = i.cooling.oa_rh_pct;
    options.cool_ea_db_f = i.cooling.ea_db_f;
    if (i.cooling.ea_wb_f !== undefined) options.cool_ea_wb_f = i.cooling.ea_wb_f;
    if (i.cooling.ea_rh_pct !== undefined) options.cool_ea_rh_pct = i.cooling.ea_rh_pct;
  }
  if (i.heating !== undefined) {
    options.heat_oa_db_f = i.heating.oa_db_f;
    if (i.heating.oa_wb_f !== undefined) options.heat_oa_wb_f = i.heating.oa_wb_f;
    if (i.heating.oa_rh_pct !== undefined) options.heat_oa_rh_pct = i.heating.oa_rh_pct;
    options.heat_ea_db_f = i.heating.ea_db_f;
    if (i.heating.ea_wb_f !== undefined) options.heat_ea_wb_f = i.heating.ea_wb_f;
    if (i.heating.ea_rh_pct !== undefined) options.heat_ea_rh_pct = i.heating.ea_rh_pct;
  }
  return { options };
}

/** Rebuild structured `mech.erv_psychrometric_sizing` calc inputs from flat sheet block options. */
export function ervPsychrometricInputsFromOptions(
  options: Readonly<Record<string, unknown>> | undefined,
): { readonly inputs: Record<string, unknown> } | { readonly refused: string } {
  const opts = options ?? {};
  const unknown = Object.keys(opts)
    .filter((k) => !ALLOWED_SHEET_OPTIONS.has(k))
    .sort();
  if (unknown.length > 0) {
    return {
      refused: `The ERV psychrometric block doesn't take ${unknown.join(", ")}.`,
    };
  }
  const inputs: Record<string, unknown> = {};
  if (opts.mark !== undefined) inputs.mark = opts.mark;
  if (opts.device_type !== undefined) inputs.device_type = opts.device_type;
  if (opts.climate_zone !== undefined) inputs.climate_zone = opts.climate_zone;
  for (const key of SCALAR_NUMBER_KEYS) {
    if (opts[key] !== undefined) inputs[key] = opts[key];
  }
  if (COOL_KEYS.some((k) => opts[k] !== undefined)) {
    const cooling: Record<string, unknown> = {};
    if (opts.cool_oa_db_f !== undefined) cooling.oa_db_f = opts.cool_oa_db_f;
    if (opts.cool_oa_wb_f !== undefined) cooling.oa_wb_f = opts.cool_oa_wb_f;
    if (opts.cool_oa_rh_pct !== undefined) cooling.oa_rh_pct = opts.cool_oa_rh_pct;
    if (opts.cool_ea_db_f !== undefined) cooling.ea_db_f = opts.cool_ea_db_f;
    if (opts.cool_ea_wb_f !== undefined) cooling.ea_wb_f = opts.cool_ea_wb_f;
    if (opts.cool_ea_rh_pct !== undefined) cooling.ea_rh_pct = opts.cool_ea_rh_pct;
    inputs.cooling = cooling;
  }
  if (HEAT_KEYS.some((k) => opts[k] !== undefined)) {
    const heating: Record<string, unknown> = {};
    if (opts.heat_oa_db_f !== undefined) heating.oa_db_f = opts.heat_oa_db_f;
    if (opts.heat_oa_wb_f !== undefined) heating.oa_wb_f = opts.heat_oa_wb_f;
    if (opts.heat_oa_rh_pct !== undefined) heating.oa_rh_pct = opts.heat_oa_rh_pct;
    if (opts.heat_ea_db_f !== undefined) heating.ea_db_f = opts.heat_ea_db_f;
    if (opts.heat_ea_wb_f !== undefined) heating.ea_wb_f = opts.heat_ea_wb_f;
    if (opts.heat_ea_rh_pct !== undefined) heating.ea_rh_pct = opts.heat_ea_rh_pct;
    inputs.heating = heating;
  }
  return { inputs };
}

export function ervPsychrometricSheetSpec(request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const read = ervPsychrometricInputsFromOptions(request.options);
  if ("refused" in read) return read;
  const parsed = ervPsychrometricSizingInputSchema.safeParse(read.inputs);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      refused: `The ERV psychrometric block's options aren't complete: ${first ? `${first.path.join(".") || "options"}: ${first.message}` : "check them"}`,
    };
  }
  const d = runErvPsychrometricSizing(parsed.data).detail;
  const mark = typeof request.options?.mark === "string" && request.options.mark.trim() ? request.options.mark.trim() : d.mark;
  const primary = d.cooling ?? d.heating;
  if (!primary) return { refused: "Provide at least one design season (cooling or heating)." };

  const typed = (key: string, label: string, unit: string, value: number, basis: string, maximumFractionDigits = 2): CalcSheetInput => ({
    key,
    label: clean(label),
    unit,
    bind: { from: "typed", value },
    basis: clean(basis),
    maximumFractionDigits,
  });

  const inputs: CalcSheetInput[] = [
    typed("oa_cfm", "Outdoor supply airflow", "cfm", d.oa_cfm, `${d.device_label}; EA = ${fmt(d.ea_cfm, 0)} cfm, C_min/C_max = ${fmt(primary.mass_flow_ratio_cmin_cmax, 3)}`, 0),
    typed("supply_cfm", "Total AHU supply airflow", "cfm", d.supply_cfm, `OA fraction = ${fmt(d.oa_fraction_pct, 1)}%; net fresh OA = ${fmt(d.net_oa_cfm, 0)} cfm`, 0),
    typed("elev_ft", "Site elevation", "ft", d.elevation_ft, `P_atm = ${fmt(d.barometric_pressure_psia, 3)} psia; rho_da = ${fmt(primary.oa.rho_da_lb_ft3, 4)} lb/ft3`, 0),
    typed("eps_s", "Sensible effectiveness", "1", d.sensible_effectiveness, `Latent = ${fmt(d.latent_effectiveness, 2)}, EATR = ${fmt(d.eatr_pct, 1)}%, OACF = ${fmt(d.oacf, 2)}`, 3),
    typed("oa_pd", "OA core static resistance", "in_wc", d.fan_balance.oa_pd_inwg, `EA core static resistance = ${fmt(d.fan_balance.ea_pd_inwg, 2)} in. w.g.`, 2),
    typed("ea_pd", "EA core static resistance", "in_wc", d.fan_balance.ea_pd_inwg, `Fan eff = ${fmt(d.fan_balance.fan_efficiency * 100, 0)}%, motor eff = ${fmt(d.fan_balance.motor_efficiency * 100, 0)}%`, 2),
    typed("eta_tot", "Combined fan-motor efficiency", "1", round(d.fan_balance.fan_efficiency * d.fan_balance.motor_efficiency, 4), `fan ${fmt(d.fan_balance.fan_efficiency, 2)} x motor ${fmt(d.fan_balance.motor_efficiency, 2)}`, 4),
    typed("ea_cfm", "Exhaust airflow", "cfm", d.ea_cfm, "Core exhaust stream flow", 0),
    typed("peak_kw", "Peak recovered thermal demand", "kW", round(d.fan_balance.peak_recovered_kw_th, 2), `${fmt(d.fan_balance.peak_recovered_tons, 2)} tons equivalent`, 2),
  ];

  const stateRows: string[][] = [];
  const pushSeasonStates = (tag: string, s: NonNullable<typeof d.cooling>) => {
    const row = (stream: string, st: typeof s.oa) => [
      `${tag} ${stream}`,
      `${fmt(st.db_f, 1)} F`,
      `${fmt(st.wb_f, 1)} F`,
      `${fmt(st.dp_f, 1)} F`,
      `${fmt(st.rh_pct, 1)}%`,
      `${fmt(st.w_gr_lb, 1)} gr/lb`,
      `${fmt(st.h_btu_lb, 2)} Btu/lb`,
    ];
    stateRows.push(row("OA Entering", s.oa), row("SA Leaving", s.sa), row("EA Entering", s.ea), row("LA Exhaust", s.la));
  };
  if (d.cooling) pushSeasonStates("Summer", d.cooling);
  if (d.heating) pushSeasonStates("Winter", d.heating);

  const recoveryRows: string[][] = [];
  if (d.cooling) {
    recoveryRows.push([
      "Cooling (Summer)",
      `${fmt(d.cooling.sensible_mbh, 2)} MBH`,
      `${fmt(d.cooling.latent_mbh, 2)} MBH`,
      `${fmt(d.cooling.total_mbh, 2)} MBH (${fmt(d.cooling.total_tons, 2)} tons)`,
      d.cooling.coil_load_reduction_pct === null ? "N/A" : `${fmt(d.cooling.coil_load_reduction_pct, 1)}%`,
      `${fmt(d.cooling.err_apparent * 100, 1)}% / ${fmt(d.cooling.err_net * 100, 1)}%`,
    ]);
  }
  if (d.heating) {
    recoveryRows.push([
      "Heating (Winter)",
      `${fmt(d.heating.sensible_mbh, 2)} MBH`,
      `${fmt(d.heating.latent_mbh, 2)} MBH`,
      `${fmt(d.heating.total_mbh, 2)} MBH`,
      d.heating.coil_load_reduction_pct === null ? "N/A" : `${fmt(d.heating.coil_load_reduction_pct, 1)}%`,
      `${fmt(d.heating.err_apparent * 100, 1)}% / ${fmt(d.heating.err_net * 100, 1)}%`,
    ]);
  }

  const complianceRows: string[][] = [
    [
      "ASHRAE 90.1-2022 Sec. 6.5.6.1",
      d.code_check.evaluated
        ? `CZ ${d.code_check.climate_zone}, ${d.code_check.oa_band_label}, ${fmt(d.supply_cfm, 0)} cfm (${d.code_check.table})`
        : "Climate zone not specified",
      d.code_check.evaluated
        ? `Threshold: ${d.code_check.threshold_cfm === null ? "NR" : `${fmt(d.code_check.threshold_cfm, 0)} cfm`}; ERR_net ${fmt(d.code_check.governing_err * 100, 1)}% vs min ${fmt((d.code_check.required_min_err ?? 0.5) * 100, 1)}%`
        : `Governing ERR_net = ${fmt(d.code_check.governing_err * 100, 1)}%`,
      d.code_check.status,
    ],
    [
      "Winter Frost & Preheat (Ch. 26)",
      d.frost.evaluated
        ? `LA DB = ${fmt(d.frost.la_db_f ?? 0, 1)} F (EA DP = ${fmt(d.frost.ea_dp_f ?? 0, 1)} F)`
        : "Heating season omitted",
      d.frost.evaluated
        ? d.frost.frost_risk
          ? `Threshold ${fmt(d.frost.frost_threshold_f, 1)} F -> Preheat ${fmt(d.frost.preheat_mbh, 2)} MBH (OA to ${fmt(d.frost.frost_free_oa_db_f ?? 0, 1)} F)`
          : `Above frost threshold (${fmt(d.frost.frost_threshold_f, 1)} F); preheat 0.00 MBH`
        : "n/a",
      d.frost.evaluated ? (d.frost.frost_risk ? "FROST CONTROL" : "CLEAR") : "n/a",
    ],
    [
      "Core Fan Penalty & Balance",
      `OA ${fmt(d.fan_balance.oa_fan_penalty_kw, 3)} kW + EA ${fmt(d.fan_balance.ea_fan_penalty_kw, 3)} kW = ${fmt(d.fan_balance.fan_penalty_kw, 3)} kW`,
      `Peak recovered ${fmt(d.fan_balance.peak_recovered_kw_th, 2)} kW_th (${fmt(d.fan_balance.peak_recovered_tons, 2)} tons); COP = ${fmt(d.fan_balance.recovery_cop, 1)}`,
      d.status,
    ],
  ];

  return {
    template: ERV_PSYCHROMETRIC_SHEET_ID,
    title: clean(`ERV/HRV Psychrometric Sizing${mark ? ` - ${mark}` : ""}`),
    inputs,
    lookups: [],
    steps: [
      { key: "oa_pct", label: "Outdoor air fraction = 100 x OA / Supply", formula: "100 * {oa_cfm} / {supply_cfm}", unit: "%" },
      { key: "fan_kw", label: "Core static fan power penalty (OA + EA)", formula: "({oa_cfm} * {oa_pd} + {ea_cfm} * {ea_pd}) * 0.7457 / (6356 * {eta_tot})", unit: "kW" },
      ...(d.fan_balance.fan_penalty_kw > 0
        ? [{ key: "cop_th", label: "Thermal recovery to fan penalty COP", formula: "{peak_kw} / {fan_kw}", unit: "1" }]
        : []),
    ],
    checks: [],
    citations: [
      { section: "ASHRAE Handbook - Fundamentals Ch. 1", note: clean("ISA barometric pressure, Hyland-Wexler saturation vapor pressure, moist-air enthalpy and altitude-corrected air factors") },
      { section: "AHRI Standard 1060 / ASHRAE Standard 84", note: clean("Sensible, latent, and net enthalpy recovery effectiveness with unbalanced flow, EATR, and OACF") },
      { section: "ANSI/ASHRAE/IES 90.1-2022 Sec. 6.5.6.1", edition: "2022", note: clean("Tables 6.5.6.1-1 (< 8,000 hrs/yr) and 6.5.6.1-2 (>= 8,000 hrs/yr) and Sec. 6.5.6.1.2.1 minimum ERR") },
      { section: "ASHRAE HVAC Systems and Equipment Ch. 26", note: clean("Exhaust frost/condensation threshold, OA preheat sizing, and device frost mitigation") },
      { section: "Basis", note: clean(ERV_INPUTS_NOTE) },
      { section: "Not checked here", note: clean(ERV_SCOPE_NOTE) },
    ],
    sections: [
      {
        title: "Design Air States (Altitude-Corrected ASHRAE Ch. 1)",
        headers: ["Stream", "DB", "WB", "DP", "RH", "W", "Enthalpy"],
        rows: stateRows.map((r) => r.map(clean)),
      },
      {
        title: "Signed Recovery and OA Enthalpy Gap to Exhaust Inlet",
        headers: ["Season", "Sensible", "Latent", "Total Recovered", "Gap Reduction", "ERR (App / Net)"],
        rows: recoveryRows.map((r) => r.map(clean)),
      },
      {
        title: "ASHRAE 90.1-2022, Frost Control & Fan Energy Balance",
        headers: ["Check", "Condition / Basis", "Result / Requirement", "Status"],
        rows: complianceRows.map((r) => r.map(clean)),
      },
    ],
    result: { key: "fan_kw", label: `Governing status: ${d.status} (Core fan penalty)` },
  };
}

export const ERV_PSYCHROMETRIC_SHEET: CalcSheetTemplateRow = {
  id: ERV_PSYCHROMETRIC_SHEET_ID,
  label: "ASHRAE 90.1 / AHRI 1060 ERV psychrometric sizing",
  discipline: "mechanical",
  build: (_model, request) => ervPsychrometricSheetSpec(request),
  additionalReads: () => () => false,
};
