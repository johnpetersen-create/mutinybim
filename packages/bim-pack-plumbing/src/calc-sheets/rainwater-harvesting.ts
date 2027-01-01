// SPDX-License-Identifier: Apache-2.0
import {
  CALC_OPTION_LENGTH,
  optionPieces,
  readOptionPieces,
  type CalcSheetBuildRequest,
  type CalcSheetInput,
  type CalcSheetSpec,
  type CalcSheetStep,
  type CalcSheetTemplateRow,
} from "@permitzip/bim-kernel/calc-sheets";
import { round } from "@permitzip/bim-calc";
import {
  RAINWATER_HARVESTING_CALC_ID,
  rainwaterHarvestingInputSchema,
  runRainwaterHarvesting,
  type RainwaterHarvestingInput,
} from "../calc/plumbing/rainwater-harvesting";

/**
 * `plumbing.rainwater_harvesting` as a live calculation sheet block.
 * Reads nothing from the model: its flat options carry the catchment,
 * first-flush, 12-month rainfall, non-potable demand, cistern sizing, and
 * target parameters, chunking JSON arrays via kernel `optionPieces` when
 * needed. Validates and solves through the exact same Zod schema and solver
 * as `CALC_POINT` so script and sheet outputs cannot diverge.
 */

export const RAINWATER_HARVESTING_SHEET_ID = RAINWATER_HARVESTING_CALC_ID;

const SCALAR_KEYS = [
  "catchment_area_sf",
  "roof_surface",
  "runoff_coeff",
  "filter_efficiency",
  "first_flush_gal_per_1000sf",
  "storm_events_per_month",
  "toilet_urinal_gpd",
  "cooling_tower_makeup_gpd",
  "operating_days_per_month",
  "cistern_capacity_gal",
  "drought_reserve_days",
  "usable_fraction",
  "initial_storage_fraction",
  "target_potable_offset_pct",
  "makeup_supply_gpm",
] as const;

const ARRAY_KEYS = [
  "monthly_rainfall_in_json",
  "monthly_demand_gal_json",
  "irrigation_monthly_gal_json",
  "storm_events_per_month_json",
] as const;

const KNOWN = new Set<string>([
  ...SCALAR_KEYS,
  ...ARRAY_KEYS,
  "mark",
  "useBuiltinFallback",
]);

const fmtInt = (v: number): string => Math.round(v).toLocaleString("en-US");
const fmtDec = (v: number, places: number): string =>
  round(v, places).toLocaleString("en-US", { minimumFractionDigits: places, maximumFractionDigits: places });

function encodeArrayOption(out: Record<string, string | number>, key: string, values: readonly number[]): void {
  const encoded = JSON.stringify(values);
  if (encoded.length <= CALC_OPTION_LENGTH) out[key] = encoded;
  else Object.assign(out, optionPieces(`${key}_`, encoded));
}

function decodeArrayOption(
  opts: Readonly<Record<string, unknown>>,
  key: string,
): { readonly present: boolean; readonly value?: unknown } | { readonly refused: string } {
  const pieces = readOptionPieces(opts, `${key}_`);
  if (pieces !== null && typeof pieces === "object" && "refused" in pieces) return pieces;
  if (pieces !== null && opts[key] !== undefined) {
    return { refused: `Provide either ${key} or its numbered pieces, not both.` };
  }
  const raw = pieces ?? (typeof opts[key] === "string" ? opts[key] : null);
  if (raw === null) {
    if (opts[key] !== undefined) return { refused: `${key} must be a JSON array of 12 numbers.` };
    return { present: false };
  }
  try {
    return { present: true, value: JSON.parse(raw) };
  } catch {
    return { refused: `${key} is not valid JSON.` };
  }
}

/** Build flat `CalcBlockSpec` options for `plumbing.rainwater_harvesting`. */
export function rainwaterHarvestingSheetOptions(
  inputs: RainwaterHarvestingInput,
  mark?: string,
): Record<string, string | number> {
  const out: Record<string, string | number> = {
    catchment_area_sf: inputs.catchment_area_sf,
    ...(inputs.roof_surface !== undefined ? { roof_surface: inputs.roof_surface } : {}),
    ...(inputs.runoff_coeff !== undefined ? { runoff_coeff: inputs.runoff_coeff } : {}),
    filter_efficiency: inputs.filter_efficiency,
    first_flush_gal_per_1000sf: inputs.first_flush_gal_per_1000sf,
    operating_days_per_month: inputs.operating_days_per_month,
    drought_reserve_days: inputs.drought_reserve_days,
    usable_fraction: inputs.usable_fraction,
    initial_storage_fraction: inputs.initial_storage_fraction,
    ...(inputs.toilet_urinal_gpd !== undefined ? { toilet_urinal_gpd: inputs.toilet_urinal_gpd } : {}),
    ...(inputs.cooling_tower_makeup_gpd !== undefined ? { cooling_tower_makeup_gpd: inputs.cooling_tower_makeup_gpd } : {}),
    ...(inputs.cistern_capacity_gal !== undefined ? { cistern_capacity_gal: inputs.cistern_capacity_gal } : {}),
    ...(inputs.target_potable_offset_pct !== undefined ? { target_potable_offset_pct: inputs.target_potable_offset_pct } : {}),
    ...(inputs.makeup_supply_gpm !== undefined ? { makeup_supply_gpm: inputs.makeup_supply_gpm } : {}),
    ...(mark !== undefined ? { mark } : {}),
  };
  if (Array.isArray(inputs.storm_events_per_month)) {
    encodeArrayOption(out, "storm_events_per_month_json", inputs.storm_events_per_month);
  } else {
    out.storm_events_per_month = inputs.storm_events_per_month;
  }
  encodeArrayOption(out, "monthly_rainfall_in_json", inputs.monthly_rainfall_in);
  if (inputs.monthly_demand_gal !== undefined) {
    encodeArrayOption(out, "monthly_demand_gal_json", inputs.monthly_demand_gal);
  }
  if (inputs.irrigation_monthly_gal !== undefined) {
    encodeArrayOption(out, "irrigation_monthly_gal_json", inputs.irrigation_monthly_gal);
  }
  return out;
}

/** Parse flat sheet options into the calc's input shape. Unknown or conflicting options are refused. */
export function rainwaterHarvestingInputsFromOptions(
  options: Readonly<Record<string, unknown>> | undefined,
): { readonly inputs: Record<string, unknown> } | { readonly refused: string } {
  const opts = options ?? {};
  const unknown = Object.keys(opts)
    .filter((k) => !KNOWN.has(k) && !/^(monthly_rainfall_in_json|monthly_demand_gal_json|irrigation_monthly_gal_json|storm_events_per_month_json)_\d+$/.test(k))
    .sort();
  if (unknown.length > 0) {
    return {
      refused: `The rainwater harvesting block doesn't take ${unknown.join(", ")}.`,
    };
  }
  const rain = decodeArrayOption(opts, "monthly_rainfall_in_json");
  if ("refused" in rain) return rain;
  if (!rain.present) return { refused: "The rainwater harvesting block requires monthly_rainfall_in_json." };

  const demand = decodeArrayOption(opts, "monthly_demand_gal_json");
  if ("refused" in demand) return demand;

  const irrigation = decodeArrayOption(opts, "irrigation_monthly_gal_json");
  if ("refused" in irrigation) return irrigation;

  const stormsArr = decodeArrayOption(opts, "storm_events_per_month_json");
  if ("refused" in stormsArr) return stormsArr;
  if (stormsArr.present && opts.storm_events_per_month !== undefined) {
    return { refused: "Provide either storm_events_per_month or storm_events_per_month_json, not both." };
  }

  const inputs: Record<string, unknown> = {
    monthly_rainfall_in: rain.value,
  };
  for (const key of SCALAR_KEYS) {
    if (key === "storm_events_per_month" && stormsArr.present) continue;
    if (opts[key] !== undefined) inputs[key] = opts[key];
  }
  if (stormsArr.present) inputs.storm_events_per_month = stormsArr.value;
  if (demand.present) inputs.monthly_demand_gal = demand.value;
  if (irrigation.present) inputs.irrigation_monthly_gal = irrigation.value;

  return { inputs };
}

const typed = (key: string, label: string, unit: string, value: number, basis: string, maximumFractionDigits = 2): CalcSheetInput => ({
  key,
  label,
  unit,
  bind: { from: "typed", value },
  basis,
  maximumFractionDigits,
});

export function rainwaterHarvestingSheetSpec(request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const read = rainwaterHarvestingInputsFromOptions(request.options);
  if ("refused" in read) return read;
  const parsed = rainwaterHarvestingInputSchema.safeParse(read.inputs);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      refused: `The rainwater harvesting block's options aren't valid: ${first ? `${first.path.join(".") || "options"}: ${first.message}` : "check inputs"}`,
    };
  }
  const res = runRainwaterHarvesting(parsed.data);
  const d = res.detail;
  const mark = typeof request.options?.mark === "string" && request.options.mark.trim() ? request.options.mark.trim() : "";

  const inputs: CalcSheetInput[] = [
    typed("catchment_area_sf", "Roof catchment area", "sf", d.catchmentAreaSf, d.roofSurfaceLabel, 0),
    typed("runoff_coeff", "Runoff coefficient C", "1", d.runoffCoeff, d.runoffCoeffSource === "explicit" ? "Explicit input" : `ARCSA/ASPE 63 (${d.roofSurfaceLabel})`, 2),
    typed("filter_efficiency", "Pre-filter efficiency", "1", d.filterEfficiency, "Vortex / screen filter", 2),
    typed("first_flush_gal", "First-flush diverter", "gal", d.firstFlushGal, `${fmtDec(d.firstFlushGalPer1000Sf, 1)} gal/1,000 sf per storm (ARCSA/ASPE 63 5.2)`, 1),
    typed("annual_yield_gal", "Annual net harvestable yield", "gal", d.annualYieldGal, `${fmtDec(d.annualRainfallIn, 2)} in/yr rain less ${fmtInt(d.annualFirstFlushDivertedGal)} gal first-flush`, 0),
    typed("annual_demand_gal", "Annual non-potable demand", "gal", d.annualDemandGal, d.demandMode === "monthly_array" ? "Monthly demand schedule" : `${d.operatingDaysPerMonth} operating days/mo`, 0),
    typed("annual_rainwater_used_gal", "Annual rainwater utilized", "gal", d.annualRainwaterUsedGal, `Periodic year (${fmtInt(d.annualPotableMakeupGal)} gal potable makeup)`, 0),
    typed("active_cistern_gal", "Evaluated gross cistern", "gal", d.activeCisternGal, `${d.cisternSizingMode === "provided" ? "Provided" : "Auto-sized"}; ${fmtInt(d.usableStorageGal)} gal usable (${Math.round(d.usableFraction * 100)}%)`, 0),
    typed("recommended_cistern_gal", "Recommended gross cistern", "gal", d.recommendedCisternGal, `Max(${d.droughtReserveDays}-day drought ${fmtInt(d.droughtReserveNetGal)} gal, mass-curve ${fmtInt(d.massCurveNetGal)} gal) / ${fmtDec(d.usableFraction, 2)}`, 0),
  ];

  const steps: CalcSheetStep[] = [
    { key: "potable_offset_pct", label: "Annual potable water offset", formula: "{annual_rainwater_used_gal} / {annual_demand_gal} * 100", unit: "%" },
    { key: "capture_efficiency_pct", label: "Rainwater capture efficiency", formula: "{annual_rainwater_used_gal} / {annual_yield_gal} * 100", unit: "%" },
    { key: "usable_storage_gal", label: "Evaluated usable cistern volume", formula: "{active_cistern_gal} * " + String(d.usableFraction), unit: "gal" },
  ];

  const statusText = d.pass ? "PASS" : "FAIL";
  const offsetCheckText =
    d.targetPotableOffsetPct !== null
      ? `${fmtDec(d.potableOffsetPct, 1)}% vs ${fmtDec(d.targetPotableOffsetPct, 1)}% target (${d.offsetTargetPass ? "PASS" : "FAIL"})`
      : `${fmtDec(d.potableOffsetPct, 1)}% (no target set)`;
  const makeupCheckText =
    d.makeupSupplyGpm !== null
      ? `${fmtDec(d.makeupSupplyGpm, 2)} gpm vs ${fmtDec(d.requiredMakeupGpm, 2)} gpm req (${d.makeupSupplyPass ? "PASS" : "FAIL"})`
      : `${fmtDec(d.requiredMakeupGpm, 2)} gpm req (8-hr refill; supply not checked)`;

  const sections: NonNullable<CalcSheetSpec["sections"]>[number][] = [
    {
      title: "Steady-state 12-month water balance",
      headers: ["Mo", "Rain (in)", "Yield (gal)", "Demand (gal)", "Used (gal)", "Makeup (gal)", "Overflow (gal)", "End Vol (gal)"],
      rows: [
        ...d.months.map((m) => [
          m.month,
          fmtDec(m.rainfallIn, 2),
          fmtInt(m.inflowGal),
          fmtInt(m.demandGal),
          fmtInt(m.rainwaterUsedGal),
          fmtInt(m.potableMakeupGal),
          fmtInt(m.overflowGal),
          fmtInt(m.endStorageGal),
        ]),
        [
          "Total",
          fmtDec(d.annualRainfallIn, 2),
          fmtInt(d.annualYieldGal),
          fmtInt(d.annualDemandGal),
          fmtInt(d.annualRainwaterUsedGal),
          fmtInt(d.annualPotableMakeupGal),
          fmtInt(d.annualOverflowGal),
          fmtInt(d.periodicEndStorageGal),
        ],
      ],
    },
    {
      title: "Cistern sizing & verification summary",
      headers: ["Metric", "Result", "Basis / Check"],
      rows: [
        ["Annual potable water offset", `${fmtDec(d.potableOffsetPct, 1)}%`, offsetCheckText],
        ["Rainwater capture efficiency", `${fmtDec(d.captureEfficiencyPct, 1)}%`, `${fmtInt(d.annualOverflowGal)} gal/yr overflow (peak: ${d.peakOverflowMonth})`],
        ["Peak potable makeup deficit", d.peakDeficitMonth === "None" ? "None (0 gal)" : `${d.peakDeficitMonth} (${fmtInt(d.peakDeficitGal)} gal)`, `Annual makeup: ${fmtInt(d.annualPotableMakeupGal)} gal`],
        ["Recommended vs evaluated cistern", `${fmtInt(d.recommendedCisternGal)} gal rec / ${fmtInt(d.activeCisternGal)} gal eval`, `${d.cisternSizingMode === "provided" ? "Provided" : "Auto-sized"}; ${fmtInt(d.usableStorageGal)} gal usable`],
        ["Potable makeup air-gap rate", makeupCheckText, "IPC 1301.4 / 608.15.1 & ARCSA/ASPE 63 8.3"],
        ["Overall status", statusText, d.pass ? "All specified targets satisfied" : "One or more specified targets not met"],
      ],
    },
    {
      title: "IPC Chapter 13 & ARCSA/ASPE 63 compliance notes",
      headers: ["Code", "Topic", "Requirement"],
      rows: d.complianceNotes.map((n) => [n.code.replace(/§/g, ""), n.topic, n.requirement.replace(/§/g, "").replace(/×/g, "x")]),
    },
  ];

  return {
    template: RAINWATER_HARVESTING_SHEET_ID,
    title: `Rainwater harvesting cistern & water balance (ARCSA/ASPE 63)${mark ? ` - ${mark}` : ""}`,
    inputs,
    lookups: [],
    steps,
    checks: [],
    citations: [
      { section: "ARCSA/ASPE/ANSI 63-2020 4.2, 5.1 & 5.2", note: "Yield = A x 0.623377 gal/(in-ft2) x R x C x eta_filter minus first-flush diversion (7.48052 / 12)." },
      { section: "ARCSA/ASPE/ANSI 63-2020 6 & CSA B805", note: "Periodic monthly water balance with drought-day reserve and mass-curve cistern sizing." },
      { section: "IPC 2021 Ch. 13 (1301.2, 1301.4, 1302.6, 1302.7)", note: "Air-gap potable makeup backflow protection (608.15.1), purple non-potable identification, filtration/UV disinfection, and screened cistern overflow." },
      { section: "Summary", note: `${statusText}: ${fmtDec(d.potableOffsetPct, 1)}% potable offset, ${fmtDec(d.captureEfficiencyPct, 1)}% capture efficiency, ${fmtInt(d.activeCisternGal)} gal cistern (${fmtInt(d.recommendedCisternGal)} gal recommended).` },
      { section: "Not checked here", note: "Sub-monthly storm intensity peaking, structural foundation/buoyancy design of underground cisterns, booster pump head curves, and AHJ water-quality sampling schedules." },
    ],
    sections,
    result: { key: "potable_offset_pct", label: "Annual potable water offset (%)" },
  };
}

export const RAINWATER_HARVESTING_TEMPLATE: CalcSheetTemplateRow = {
  id: RAINWATER_HARVESTING_SHEET_ID,
  label: "Rainwater harvesting cistern & water balance",
  discipline: "plumbing",
  build: (_model, request) => rainwaterHarvestingSheetSpec(request),
  additionalReads: () => () => false,
};
