// SPDX-License-Identifier: Apache-2.0
import type { CalcSheetBuildRequest, CalcSheetInput, CalcSheetSpec, CalcSheetStep, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import { round } from "@permitzip/bim-calc";
import { BOILER_SIZING_CALC_ID } from "./boiler-sizing-id";
import { boilerSizingInputSchema, runBoilerSizing, type BoilerSizingInput } from "./boiler-sizing";

/**
 * `mech.boiler_sizing` as a live calculation block on a sheet (Part of #822).
 * Validates and solves through the exact same Zod schema and pure solver as
 * `CALC_POINT` (`boilerSizingCalc`) so script runs, MCP calls, and live sheet
 * blocks cannot diverge.
 */

export const BOILER_SIZING_SHEET_ID = BOILER_SIZING_CALC_ID;

const NUMERIC_OPTION_KEYS = [
  "design_load_mbh",
  "piping_pickup_factor",
  "dhw_indirect_load_mbh",
  "snowmelt_load_mbh",
  "boiler_count",
  "per_boiler_output_mbh",
  "thermal_efficiency",
  "elevation_ft",
  "altitude_derate_pct_per_1000ft",
  "supply_water_temp_f",
  "return_water_temp_f",
  "delta_t_f",
  "glycol_pct",
  "fluid_sg",
  "fluid_cp",
  "steam_pressure_psig",
  "steam_hfg_btu_lb",
  "gas_hhv_btu_cf",
  "oil_hhv_btu_gal",
  "voltage",
  "turndown_ratio",
  "min_building_load_mbh",
] as const;

const STRING_OPTION_KEYS = ["redundancy", "boiler_type", "mark"] as const;

const KNOWN_SHEET_OPTIONS = new Set<string>([
  ...NUMERIC_OPTION_KEYS,
  ...STRING_OPTION_KEYS,
  "useBuiltinFallback",
]);

/** Sanitize text for print-clean tables (strip `|` so pipe-delimited renderers stay aligned). */
const clean = (s: string): string =>
  s
    .replace(/\s*\|\s*/g, " / ")
    .replace(/≥/g, ">=")
    .replace(/≤/g, "<=")
    .replace(/°/g, " deg ")
    .replace(/×/g, "x")
    .replace(/\s+/g, " ")
    .trim();

const fmt = (v: number, places = 2): string =>
  round(v, places).toLocaleString("en-US", { maximumFractionDigits: places });

const typed = (
  key: string,
  label: string,
  unit: string,
  value: number,
  basis: string,
  maximumFractionDigits = 2,
): CalcSheetInput => ({
  key,
  label: clean(label),
  unit,
  bind: { from: "typed", value },
  basis: clean(basis),
  maximumFractionDigits,
});

/** Build flat `CalcBlockSpec` options for `mech.boiler_sizing`. */
export function boilerSizingSheetOptions(
  inputs: BoilerSizingInput,
  mark?: string,
): Record<string, string | number> {
  const out: Record<string, string | number> = {
    design_load_mbh: inputs.design_load_mbh,
    boiler_type: inputs.boiler_type,
  };
  if (inputs.redundancy !== undefined) out.redundancy = inputs.redundancy;
  for (const key of NUMERIC_OPTION_KEYS) {
    if (key === "design_load_mbh") continue;
    const val = inputs[key];
    if (val !== undefined) out[key] = val;
  }
  if (mark !== undefined && mark.trim() !== "") out.mark = mark.trim();
  return out;
}

/** Parse flat sheet options into the calc's input shape; refuse unknown options instead of dropping them. */
export function boilerSizingInputsFromOptions(
  options: Readonly<Record<string, unknown>> | undefined,
): { readonly inputs: Record<string, unknown> } | { readonly refused: string } {
  const opts = options ?? {};
  const unknown = Object.keys(opts)
    .filter((k) => !KNOWN_SHEET_OPTIONS.has(k))
    .sort();
  if (unknown.length > 0) {
    return {
      refused: `The boiler sizing block does not accept ${unknown.join(", ")}. Pass valid mech.boiler_sizing options (design_load_mbh, boiler_type, redundancy, etc.).`,
    };
  }
  const inputs: Record<string, unknown> = {};
  for (const key of NUMERIC_OPTION_KEYS) {
    if (opts[key] !== undefined) inputs[key] = opts[key];
  }
  if (opts.redundancy !== undefined) inputs.redundancy = opts.redundancy;
  if (opts.boiler_type !== undefined) inputs.boiler_type = opts.boiler_type;
  return { inputs };
}

export function boilerSizingSheetSpec(
  request: CalcSheetBuildRequest,
): CalcSheetSpec | { readonly refused: string } {
  const read = boilerSizingInputsFromOptions(request.options);
  if ("refused" in read) return read;
  const parsed = boilerSizingInputSchema.safeParse(read.inputs);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      refused: `The boiler sizing block options are incomplete or invalid: ${first ? `${first.path.join(".") || "options"}: ${first.message}` : "check inputs"}`,
    };
  }

  const { detail: d, issues } = runBoilerSizing(parsed.data);
  const mark = typeof request.options?.mark === "string" && request.options.mark.trim() !== "" ? request.options.mark.trim() : null;

  const inputs: CalcSheetInput[] = [
    typed("net_load", "Total net heating load", "MBH", d.totalNetLoadMbh, `Space ${fmt(d.designLoadMbh, 1)} + DHW ${fmt(d.dhwIndirectLoadMbh, 1)} + Snowmelt ${fmt(d.snowmeltLoadMbh, 1)} MBH`, 2),
    typed("pickup", "Piping and pickup factor", "1", d.pipingPickupFactor, "ASHRAE Ch. 32 piping/pickup multiplier", 3),
    typed("boilers", "Total installed boilers", "ea", d.totalBoilers, `${d.redundancy} (${d.activeBoilers} active, ${d.standbyBoilers} standby)`, 0),
    typed("unit_output", "Per-boiler site rated output", "MBH", d.perBoilerOutputMbh, d.perBoilerOutputSpecified ? "Explicitly selected unit output" : `Sized for ${d.redundancy} plant configuration`, 2),
    typed("eff", "Thermal efficiency", "1", d.thermalEfficiency, `${d.boilerTypeLabel}${d.thermalEfficiencyDefaulted ? " (default)" : ""}`, 4),
    typed("alt_factor", "Altitude derating factor", "1", d.altitudeDerateFactor, `Elevation ${fmt(d.elevationFt, 0)} ft (${fmt(d.altitudeDeratePctPer1000Ft, 1)}%/1,000 ft > 2,000 ft)`, 4),
    typed("turndown", "Single-boiler turndown ratio", "1", d.turndownRatio, `${fmt(d.turndownRatio, 1)}:1${d.turndownDefaulted ? " (default)" : ""}`, 2),
  ];

  const steps: CalcSheetStep[] = [
    { key: "gross_output", label: "Required gross boiler output", formula: "{net_load} * {pickup}", unit: "MBH" },
    { key: "installed_cap", label: "Total installed plant capacity", formula: "{boilers} * {unit_output}", unit: "MBH" },
    { key: "unit_site_input", label: "Per-boiler site fuel input", formula: "{unit_output} / {eff}", unit: "MBH" },
    { key: "unit_sl_input", label: "Per-boiler sea-level rated input", formula: "({unit_output} / {eff}) / {alt_factor}", unit: "MBH" },
    { key: "plant_sl_input", label: "Total installed sea-level rated input", formula: "{boilers} * (({unit_output} / {eff}) / {alt_factor})", unit: "MBH" },
    { key: "min_unit_output", label: "Single-boiler minimum firing output", formula: "{unit_output} / {turndown}", unit: "MBH" },
  ];

  const plantRows: (readonly string[])[] = [
    ["Boiler type", clean(d.boilerTypeLabel)],
    ["Redundancy configuration", `${d.redundancy} (${d.activeBoilers} active + ${d.standbyBoilers} standby = ${d.totalBoilers} total)`],
    ["Required gross output", `${fmt(d.grossOutputMbh, 2)} MBH (${fmt(d.grossOutputMbh / 33.475, 2)} BHP)`],
    ["Per-boiler site output", `${fmt(d.perBoilerOutputMbh, 2)} MBH (${fmt(d.perBoilerBhp, 2)} BHP)`],
    ["Installed plant capacity", `${fmt(d.installedCapacityMbh, 2)} MBH (${fmt(d.installedCoverageRatio * 100, 1)}% of peak)`],
    ["Firm capacity (N-1)", `${fmt(d.firmCapacityMbh, 2)} MBH (${fmt(d.firmCoverageRatio * 100, 1)}% of peak)`],
    ["Capacity check", d.capacityPass ? "PASS" : "FAIL"],
  ];

  const effAltRows: (readonly string[])[] = [
    ["Thermal efficiency", `${fmt(d.thermalEfficiency * 100, 1)}%${d.thermalEfficiencyDefaulted ? " (default)" : ""}`],
    [
      "ASHRAE 90.1-2022 Table 6.8.1-6",
      d.minEfficiencyRequired !== null
        ? `Min ${fmt(d.minEfficiencyRequired * 100, 1)}% ${d.efficiencyMetric} (${clean(d.efficiencyBracket)}) - ${d.efficiencyCheck}`
        : `${clean(d.efficiencyBracket)} - N/A`,
    ],
    ["Site elevation / derate factor", `${fmt(d.elevationFt, 0)} ft / factor ${fmt(d.altitudeDerateFactor, 4)} (${fmt(d.altitudeDeratePctPer1000Ft, 1)}%/1,000 ft)`],
    ["Per-boiler site / sea-level input", `${fmt(d.perBoilerSiteInputMbh, 2)} MBH site / ${fmt(d.perBoilerSeaLevelInputMbh, 2)} MBH sea-level`],
    ["Plant site / sea-level input", `${fmt(d.plantSiteInputMbh, 2)} MBH site / ${fmt(d.plantSeaLevelInputMbh, 2)} MBH sea-level`],
  ];

  const serviceRows: (readonly string[])[] = [];
  if (d.perBoilerGasCfh !== null && d.plantGasCfh !== null) {
    serviceRows.push(["Natural gas demand", `${fmt(d.perBoilerGasCfh, 1)} CFH/boiler / ${fmt(d.plantGasCfh, 1)} CFH plant (@ ${fmt(d.gasHhvBtuCf ?? 1000, 0)} Btu/ft3)`]);
  }
  if (d.perBoilerOilGph !== null && d.plantOilGph !== null) {
    serviceRows.push(["No. 2 fuel oil rate", `${fmt(d.perBoilerOilGph, 2)} GPH/boiler / ${fmt(d.plantOilGph, 2)} GPH plant (@ ${fmt(d.oilHhvBtuGal ?? 140000, 0)} Btu/gal)`]);
  }
  if (d.perBoilerElectricKw !== null && d.plantElectricKw !== null) {
    serviceRows.push([
      "Electric power demand",
      `${fmt(d.perBoilerElectricKw, 2)} kW/boiler / ${fmt(d.plantElectricKw, 2)} kW plant${d.perBoilerAmps3Ph !== null && d.plantAmps3Ph !== null ? ` (${fmt(d.perBoilerAmps3Ph, 1)} A/boiler, ${fmt(d.plantAmps3Ph, 1)} A plant @ ${d.voltageV} V 3-ph)` : ""}`,
    ]);
  }
  if (d.perBoilerFlowGpm !== null && d.plantDesignFlowGpm !== null) {
    serviceRows.push([
      "Hydronic flow & temperatures",
      `${fmt(d.perBoilerFlowGpm, 2)} gpm/boiler, ${fmt(d.plantDesignFlowGpm, 2)} gpm design (${fmt(d.supplyWaterTempF ?? 0, 1)}/${fmt(d.returnWaterTempF ?? 0, 1)} deg F, dT ${fmt(d.deltaTF ?? 0, 1)} deg F, ${fmt(d.glycolPct ?? 0, 0)}% glycol)`,
    ]);
  }
  if (d.condensingRisk !== null) {
    serviceRows.push([
      "Condensing dew-point check",
      d.condensingRisk
        ? `WARNING: Return ${fmt(d.returnWaterTempF ?? 0, 1)} deg F > 130 deg F dew point`
        : `OK: Return ${fmt(d.returnWaterTempF ?? 0, 1)} deg F <= 130 deg F dew point`,
    ]);
  }
  if (d.perBoilerSteamLbHr !== null && d.plantDesignSteamLbHr !== null) {
    serviceRows.push([
      "Steam evaporation rate",
      `${fmt(d.perBoilerSteamLbHr, 1)} lb/h per boiler, ${fmt(d.plantDesignSteamLbHr, 1)} lb/h design (@ ${fmt(d.steamPressurePsig ?? 15, 1)} psig, h_fg ${fmt(d.steamHfgBtuLb ?? 945.5, 1)} Btu/lb)`,
    ]);
  }
  if (d.perBoilerCondensateGph !== null && d.plantCondensateGph !== null) {
    serviceRows.push(["Flue condensate neutralizer", `${fmt(d.perBoilerCondensateGph, 2)} GPH/boiler / ${fmt(d.plantCondensateGph, 2)} GPH plant (acidic, neutralizer required)`]);
  }
  serviceRows.push([
    "Turndown & short-cycling",
    `Min firing ${fmt(d.minSingleBoilerOutputMbh, 1)} MBH (${fmt(d.plantEffectiveTurndown, 1)}:1 plant)${d.minBuildingLoadMbh !== null ? ` vs ${fmt(d.minBuildingLoadMbh, 1)} MBH min load - ${d.shortCyclingRisk ? "RISK" : "OK"}` : " (min load not given)"}`,
  ]);

  const warningsAndErrors = issues.filter((i) => i.severity === "error" || i.severity === "warning");
  const sections: NonNullable<CalcSheetSpec["sections"]>[number][] = [
    { title: "Plant sizing & redundancy (ASHRAE Ch. 32)", headers: ["Parameter", "Value"], rows: plantRows },
    { title: "Efficiency & altitude derating (90.1-2022 & NFPA 54)", headers: ["Check", "Result"], rows: effAltRows },
    { title: "Fuel, hydronic / steam, condensate & turndown", headers: ["Service", "Requirement"], rows: serviceRows },
  ];
  if (warningsAndErrors.length > 0) {
    sections.push({
      title: "Findings & operational warnings",
      headers: ["Severity", "Note"],
      rows: warningsAndErrors.map((i) => [i.severity.toUpperCase(), clean(i.message)]),
    });
  }

  return {
    template: BOILER_SIZING_SHEET_ID,
    title: clean(`Commercial heating boiler plant sizing (ASHRAE Ch. 32)${mark ? ` - ${mark}` : ""}`),
    inputs,
    lookups: [],
    steps,
    checks: [],
    citations: [
      { section: "ASHRAE Handbook - HVAC Systems and Equipment, Ch. 32 (Boilers)", note: "Plant sizing, pickup, redundancy firm capacity, turndown, and condensing dew point (~130 deg F)" },
      { section: "ASHRAE/IES Standard 90.1 Table 6.8.1-6", edition: "2022", note: clean(`${d.efficiencyBracket}: ${d.efficiencyCheck}`) },
      { section: "NFPA 54 / IFGC High-Altitude Derating", edition: "2021", note: `Elevation ${fmt(d.elevationFt, 0)} ft, factor ${fmt(d.altitudeDerateFactor, 4)}` },
      { section: "Overall Status", note: d.passes ? "PASS (capacity and ASHRAE 90.1-2022 efficiency met)" : "FAIL (capacity and/or ASHRAE 90.1-2022 efficiency not met)" },
    ],
    sections,
    result: { key: "plant_sl_input", label: "Total installed sea-level rated input" },
  };
}

export const BOILER_SIZING_SHEET: CalcSheetTemplateRow = {
  id: BOILER_SIZING_SHEET_ID,
  label: "Commercial heating boiler plant sizing (ASHRAE Ch. 32 & 90.1-2022)",
  discipline: "mechanical",
  build: (_model, request) => boilerSizingSheetSpec(request),
  additionalReads: () => () => false,
};
