// SPDX-License-Identifier: Apache-2.0
import type { CalcSheetBuildRequest, CalcSheetInput, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import { round } from "@permitzip/bim-calc";
import { FIRE_PUMP_NFPA20_CALC_ID } from "../calc/plumbing/fire-pump-nfpa20-id";
import {
  FIRE_PUMP_NFPA20_INPUTS_NOTE,
  FIRE_PUMP_NFPA20_SCOPE_NOTE,
  firePumpNfpa20InputSchema,
  runFirePumpNfpa20,
  type FirePumpNfpa20Input,
} from "../calc/plumbing/fire-pump-nfpa20";

/**
 * `plumbing.fire_pump_nfpa20` as a live calculation block on a sheet (NFPA 20-2022).
 * Flat scalar options map 1:1 onto the `plumbing.fire_pump_nfpa20` calculation schema
 * so script runs and sheet blocks always produce identical engineering outputs.
 */

export const FIRE_PUMP_NFPA20_SHEET_ID = FIRE_PUMP_NFPA20_CALC_ID;

const DIRECT_NUMBER_KEYS = [
  "demand_flow_gpm",
  "demand_pressure_psi",
  "suction_static_psi",
  "suction_residual_psi",
  "rated_flow_gpm",
  "rated_pressure_psi",
  "max_operating_pct",
  "churn_factor",
  "overload_factor",
  "churn_pressure_psi",
  "overload_pressure_psi",
  "component_rating_psi",
  "min_suction_150_psi",
  "suction_pipe_in",
  "driver_hp",
  "pump_efficiency_rated",
  "pump_efficiency_overload",
  "service_factor",
  "voltage_v",
  "motor_efficiency",
  "power_factor",
  "lra_multiplier",
  "elevation_ft",
  "ambient_temp_f",
  "fire_pump_start_offset_psi",
] as const;

const FLOW_TEST_FLAT_KEYS = [
  "flow_test_static_psi",
  "flow_test_residual_psi",
  "flow_test_gpm",
] as const;

const ALLOWED_OPTIONS = new Set<string>([
  ...DIRECT_NUMBER_KEYS,
  ...FLOW_TEST_FLAT_KEYS,
  "mark",
  "driver_type",
  "useBuiltinFallback",
]);

const fmt = (v: number, digits = 1): string =>
  round(v, digits).toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });

const cleanText = (s: string): string =>
  s
    .replace(/\|/g, "/")
    .replace(/≥/g, ">=")
    .replace(/≤/g, "<=")
    .replace(/§/g, "Sec. ")
    .replace(/–/g, "-");

/** Convert typed `FirePumpNfpa20Input` into flat scalar options for `documents.placeCalcBlock`. */
export function firePumpNfpa20SheetOptions(
  input: FirePumpNfpa20Input,
): { readonly options: Record<string, string | number> } | { readonly refused: string } {
  const parsed = firePumpNfpa20InputSchema.safeParse(input);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      refused: `The NFPA 20 fire pump block's inputs aren't valid: ${first ? `${first.path.join(".") || "inputs"}: ${first.message}` : "check them"}`,
    };
  }
  const options: Record<string, string | number> = {};
  if (input.mark !== undefined) options.mark = input.mark;
  if (input.driver_type !== undefined) options.driver_type = input.driver_type;
  for (const key of DIRECT_NUMBER_KEYS) {
    const v = input[key];
    if (v !== undefined) options[key] = v;
  }
  if (input.flow_test !== undefined) {
    options.flow_test_static_psi = input.flow_test.static_psi;
    options.flow_test_residual_psi = input.flow_test.residual_psi;
    options.flow_test_gpm = input.flow_test.test_flow_gpm;
  }
  return { options };
}

/** Rebuild structured `plumbing.fire_pump_nfpa20` inputs from flat sheet block options. */
export function firePumpNfpa20InputsFromOptions(
  options: Readonly<Record<string, unknown>> | undefined,
): { readonly inputs: Record<string, unknown> } | { readonly refused: string } {
  const opts = options ?? {};
  const unknown = Object.keys(opts)
    .filter((k) => !ALLOWED_OPTIONS.has(k))
    .sort();
  if (unknown.length > 0) {
    return {
      refused: `The NFPA 20 fire pump block doesn't take ${unknown.join(", ")}: pass demand_flow_gpm, demand_pressure_psi, suction_static_psi/suction_residual_psi (or flow_test_static_psi/flow_test_residual_psi/flow_test_gpm), driver_type, and optional curve, driver, or pipe overrides.`,
    };
  }
  const inputs: Record<string, unknown> = {};
  if (opts.mark !== undefined) inputs.mark = opts.mark;
  if (opts.driver_type !== undefined) inputs.driver_type = opts.driver_type;
  for (const key of DIRECT_NUMBER_KEYS) {
    if (opts[key] !== undefined) inputs[key] = opts[key];
  }
  const hasFlowTest = FLOW_TEST_FLAT_KEYS.some((k) => opts[k] !== undefined);
  if (hasFlowTest) {
    inputs.flow_test = {
      static_psi: opts.flow_test_static_psi,
      residual_psi: opts.flow_test_residual_psi,
      test_flow_gpm: opts.flow_test_gpm,
    };
  }
  return { inputs };
}

export function firePumpNfpa20SheetSpec(request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const read = firePumpNfpa20InputsFromOptions(request.options);
  if ("refused" in read) return read;
  const parsed = firePumpNfpa20InputSchema.safeParse(read.inputs);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      refused: `The NFPA 20 fire pump block's options aren't complete: ${first ? `${first.path.join(".") || "options"}: ${first.message}` : "check them"}`,
    };
  }

  const r = runFirePumpNfpa20(parsed.data).detail;
  const mark = typeof request.options?.mark === "string" && request.options.mark.trim() ? request.options.mark.trim() : r.mark;

  const typed = (key: string, label: string, unit: string, value: number, basis: string, maximumFractionDigits = 2): CalcSheetInput => ({
    key,
    label: cleanText(label),
    unit,
    bind: { from: "typed", value },
    basis: cleanText(basis),
    maximumFractionDigits,
  });

  const inputs: CalcSheetInput[] = [
    typed("q_dem", "System demand flow", "gpm", round(r.demandFlowGpm, 1), "Sprinkler + hose demand", 1),
    typed("p_dem", "Required discharge pressure", "psi", round(r.demandPressurePsi, 1), "At pump discharge flange", 1),
    typed("p_stat", "Suction static pressure", "psi", round(r.suctionStaticPsi, 1), r.suctionSource === "flow_test" ? "Hydrant flow test" : "Direct input", 1),
    typed("p_res", "Suction residual at demand", "psi", round(r.suctionResidualPsi, 1), r.suctionSource === "flow_test" ? "Hazen-Williams Q^1.85" : "Direct input", 1),
    typed("q_rat", "Rated fire pump capacity", "gpm", r.ratedFlowGpm, r.ratedFlowAutoSelected ? `Auto-selected (${fmt(r.operatingPct, 1)}% of rated)` : `Entered (${fmt(r.operatingPct, 1)}% of rated)`, 0),
    typed("p_rat", "Rated net boost pressure", "psi", round(r.ratedPressurePsi, 1), r.ratedPressureAutoSelected ? "Auto-sized (5 psi step)" : "Entered on block", 1),
    typed("p_ch", "Churn (0% flow) boost", "psi", round(r.churnPressurePsi, 1), `${fmt(r.churnRatio * 100, 1)}% of rated (max 140%)`, 1),
    typed("p_150", "150% overload boost", "psi", round(r.overloadPressurePsi, 1), `${fmt(r.overloadRatio * 100, 1)}% of rated (min 65%)`, 1),
    typed("p_lim", "Component pressure rating", "psi", round(r.componentRatingPsi, 0), r.pressureReliefOrHighRatingRequired ? "EXCEEDED AT CHURN" : "NFPA 20 Sec. 4.7.6", 0),
    typed("bhp", "Peak hydraulic BHP", "hp", round(r.bhpPeak, 2), `Governs at ${r.peakBhpPoint} flow (100%: ${fmt(r.bhpAt100, 1)}, 150%: ${fmt(r.bhpAt150, 1)})`, 2),
    typed("hp_drv", `Selected ${r.driverType} driver`, "hp", r.selectedDriverHp, `Required >= ${fmt(r.requiredDriverHp, 1)} hp`, 1),
    typed("v_suc", "Suction velocity at 150%", "ft/s", round(r.suctionVelocity150Fps, 2), `${r.selectedSuctionPipeIn} in Sch 40 (limit 15.0 ft/s)`, 2),
  ];

  const curveRows: string[][] = [
    ["0% Churn (shutoff)", "0 gpm", `${fmt(r.churnPressurePsi, 1)} psi`, `${fmt(r.maxSystemPressurePsi, 1)} psi`, `${fmt(r.churnRatio * 100, 1)}% (<= 140%)`, r.churnRatioOk ? "PASS" : "FAIL"],
    ["Design demand", `${fmt(r.demandFlowGpm, 0)} gpm`, `${fmt(r.pumpBoostAtDemandPsi, 1)} psi`, `${fmt(r.dischargePressureAtDemandPsi, 1)} psi`, `${fmt(r.operatingPct, 1)}% (<= 150%)`, r.demandPressureOk && r.operatingPointOk ? "PASS" : "FAIL"],
    ["100% Rated", `${fmt(r.ratedFlowGpm, 0)} gpm`, `${fmt(r.ratedPressurePsi, 1)} psi`, `${fmt(r.suctionResidualPsi + r.ratedPressurePsi, 1)} psi`, "100.0% rated", "REF"],
    ["150% Overload", `${fmt(r.overloadFlowGpm, 0)} gpm`, `${fmt(r.overloadPressurePsi, 1)} psi`, `${fmt(r.suctionPressure150Psi + r.overloadPressurePsi, 1)} psi`, `${fmt(r.overloadRatio * 100, 1)}% (>= 65%)`, r.overloadRatioOk ? "PASS" : "FAIL"],
    ["Max churn working pressure", "0 gpm", `${fmt(r.maxSystemPressurePsi, 1)} psi`, `Limit ${fmt(r.componentRatingPsi, 0)} psi`, r.pressureReliefOrHighRatingRequired ? "Relief / 300 psi req." : "Within rating", r.churnOverpressureOk ? "PASS" : "FAIL"],
    ["Suction gauge at 150%", `${fmt(r.overloadFlowGpm, 0)} gpm`, `${fmt(r.suctionPressure150Psi, 1)} psi`, `Min ${fmt(r.minSuction150Psi, 1)} psi`, "NFPA 20 Sec. 4.15.3.2", r.suctionPositiveOk ? "PASS" : "FAIL"],
  ];

  const driverRows: string[][] =
    r.driverType === "electric"
      ? [
          ["Peak hydraulic load", `${fmt(r.bhpPeak, 2)} bhp (at ${r.peakBhpPoint})`, `eta 100%=${fmt(r.pumpEfficiencyRated * 100, 0)}%, 150%=${fmt(r.pumpEfficiencyOverload * 100, 0)}%`, "INFO"],
          ["Electric motor HP (Ch. 9)", `${r.selectedDriverHp} hp selected`, `Req >= ${fmt(r.requiredDriverHp, 2)} hp (SF ${fmt(r.serviceFactor ?? 1.15, 2)})`, r.driverCapacityOk ? "PASS" : "FAIL"],
          ["Motor FLA / LRA (NEC 695)", `FLA ${fmt(r.fullLoadAmps ?? 0, 1)} A / LRA ${fmt(r.lockedRotorAmps ?? 0, 1)} A`, `${r.voltageV} V 3ph, eff ${fmt((r.motorEfficiency ?? 0.93) * 100, 0)}%, PF ${fmt(r.powerFactor ?? 0.85, 2)}`, "INFO"],
          ["Min feeder ampacity (125%)", `${fmt(r.minFeederAmpacityA ?? 0, 1)} A`, "NEC 695.6(B) continuous sizing basis", "INFO"],
        ]
      : [
          ["Peak hydraulic load", `${fmt(r.bhpPeak, 2)} bhp (at ${r.peakBhpPoint})`, `eta 100%=${fmt(r.pumpEfficiencyRated * 100, 0)}%, 150%=${fmt(r.pumpEfficiencyOverload * 100, 0)}%`, "INFO"],
          ["Site derating (Sec. 11.2.2)", `${fmt(r.totalDeratePct ?? 0, 2)}% total (factor ${fmt(r.dieselDerateFactor ?? 1, 3)})`, `Elev ${fmt(r.elevationFt ?? 300, 0)} ft (${fmt(r.elevationDeratePct ?? 0, 1)}%) + Temp ${fmt(r.ambientTempF ?? 77, 0)} F (${fmt(r.temperatureDeratePct ?? 0, 1)}%)`, "INFO"],
          ["Diesel engine HP (Ch. 11)", `${r.selectedDriverHp} hp selected`, `Req >= ${fmt(r.requiredDriverHp, 2)} hp sea-level rated`, r.driverCapacityOk ? "PASS" : "FAIL"],
          ["Fuel supply tank (Sec. 11.4.2.2)", `${fmt(r.minFuelTankGal ?? 0, 1)} gal minimum`, `${fmt(r.fuelUsableGal ?? 0, 0)} usable + ${fmt(r.fuelExpansionGal ?? 0, 1)} exp. + ${fmt(r.fuelSumpGal ?? 0, 1)} sump`, "INFO"],
        ];

  const pipeRows: string[][] = [
    ["Suction pipe (Sch 40)", `${r.selectedSuctionPipeIn} in`, `Table min ${r.tableRow.suctionIn} in`, `V_150 = ${fmt(r.suctionVelocity150Fps, 2)} ft/s (<= 15.0)`, r.suctionSizeOk && r.suctionVelocityOk ? "PASS" : "FAIL"],
    ["Discharge pipe", `${r.tableRow.dischargeIn} in`, `Table min ${r.tableRow.dischargeIn} in`, "NFPA 20 Table 4.28(a)", "REF"],
    ["Relief valve / discharge", `${r.tableRow.reliefValveIn} in / ${r.tableRow.reliefDischargeIn} in`, "Main relief & waste cone", "NFPA 20 Table 4.28(a)", "REF"],
    ["Flow meter / test header", `${r.tableRow.meterDeviceIn} in / ${r.tableRow.testHeaderSupplyIn} in`, `${r.tableRow.hoseValveCount} x ${r.tableRow.hoseValveSizeIn} in hose valves`, "NFPA 20 Table 4.28(a)", "REF"],
  ];

  const jockeyRows: string[][] = [
    ["Jockey pump sizing", `${fmt(r.jockeyFlowGpm, 1)} gpm @ ${fmt(r.jockeyHeadPsi, 1)} psi`, "1% of rated (min 10 gpm), churn head", "REF"],
    ["Controller setpoints", `Jockey stop ${fmt(r.jockeyStopPsi, 1)} / start ${fmt(r.jockeyStartPsi, 1)} psi`, `Fire pump start ${fmt(r.firePumpStartPsi, 1)} psi (margin ${fmt(r.firePumpStartMarginPsi, 1)} psi vs demand)`, r.firePumpStartMarginPsi >= 0 ? "PASS" : "CHECK"],
    ["Governing NFPA 20 status", mark ?? "Fire Pump", r.failedChecks.length === 0 ? "All checks satisfied" : `Failed: ${r.failedChecks.join(", ")}`, r.status],
  ];

  return {
    template: FIRE_PUMP_NFPA20_SHEET_ID,
    title: cleanText(`NFPA 20-2022 fire pump sizing${mark ? ` - ${mark}` : ""}`),
    inputs,
    lookups: [],
    steps: [
      { key: "p_boost_req", label: "Required net boost = P_demand - P_suction_res", formula: "{p_dem} - {p_res}", unit: "psi" },
      { key: "p_max_sys", label: "Max system working pressure = P_static + P_churn", formula: "{p_stat} + {p_ch}", unit: "psi" },
      { key: "p_j_start", label: "Jockey pump start = P_max_sys - 10 psi", formula: "{p_max_sys} - 10", unit: "psi" },
      { key: "p_fp_start", label: `Fire pump start = P_jockey_start - ${r.firePumpStartOffsetPsi} psi`, formula: `{p_j_start} - ${r.firePumpStartOffsetPsi}`, unit: "psi" },
    ],
    checks: [],
    citations: [
      { section: "NFPA 20-2022 Sec. 4.7.6, 4.10.2, 4.15.3, 6.2 & Table 4.28(a)", edition: "2022", note: cleanText("Standard pump ratings, 3-point curve limits, churn working pressure, suction pressure/velocity, and minimum pipe/fitting sizes") },
      { section: "NFPA 20-2022 Ch. 9, Ch. 11 & Sec. 4.26", edition: "2022", note: cleanText("Electric motor service factor & NEC Art. 695 feeder basis, diesel site derating & fuel tank sizing, jockey pump setpoints") },
      { section: "Basis", note: cleanText(FIRE_PUMP_NFPA20_INPUTS_NOTE) },
      { section: "Not checked here", note: cleanText(FIRE_PUMP_NFPA20_SCOPE_NOTE) },
    ],
    sections: [
      {
        title: "Performance curve & churn working pressure (NFPA 20 Sec. 4.7.6 & 6.2)",
        headers: ["Operating point", "Flow", "Net boost / Suction", "Total / Limit", "Ratio / Note", "Status"],
        rows: curveRows.map((row) => row.map(cleanText)),
      },
      {
        title: r.driverType === "electric" ? "Electric motor driver sizing (NFPA 20 Ch. 9 & NEC Art. 695)" : "Diesel engine driver & fuel sizing (NFPA 20 Ch. 11)",
        headers: ["Item", "Value", "Basis / Criteria", "Status"],
        rows: driverRows.map((row) => row.map(cleanText)),
      },
      {
        title: "Minimum pipe, valve & header sizes (NFPA 20 Table 4.28(a) & Sec. 4.15.3.1)",
        headers: ["Component", "Selected / Min", "Table 4.28(a)", "Check / Note", "Status"],
        rows: pipeRows.map((row) => row.map(cleanText)),
      },
      {
        title: "Jockey pump, setpoints & governing status (NFPA 20 Sec. 4.26)",
        headers: ["Item", "Result", "Basis / Summary", "Status"],
        rows: jockeyRows.map((row) => row.map(cleanText)),
      },
    ],
    result: { key: "p_max_sys", label: `Governing status: ${r.status} (Max churn working pressure)` },
  };
}

export const FIRE_PUMP_NFPA20_TEMPLATE: CalcSheetTemplateRow = {
  id: FIRE_PUMP_NFPA20_SHEET_ID,
  label: "NFPA 20 fire pump sizing",
  discipline: "plumbing",
  build: (_model, request) => firePumpNfpa20SheetSpec(request),
  additionalReads: () => () => false,
};
