// SPDX-License-Identifier: Apache-2.0
import type { CalcSheetBuildRequest, CalcSheetInput, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import { round } from "@permitzip/bim-calc";
import {
  BOOSTER_INPUTS_NOTE,
  BOOSTER_PUMP_SIZING_CALC_ID,
  BOOSTER_SCOPE_NOTE,
  boosterPumpSizingInputSchema,
  runBoosterPumpSizing,
} from "../calc/plumbing/booster-pump-sizing";

/**
 * `plumbing.booster_pump_sizing` as a live calculation block on a sheet
 * (ASPE Vol. 2 Ch. 5 / IPC 604.3 & 604.8). All options are flat scalars so
 * placed sheet blocks store deterministic engineering parameters.
 */

export const BOOSTER_PUMP_SIZING_SHEET_ID = BOOSTER_PUMP_SIZING_CALC_ID;

const NUMBER_OPTION_KEYS = [
  "design_flow_gpm",
  "total_wsfu",
  "min_suction_psi",
  "max_suction_psi",
  "pump_elevation_ft",
  "suction_friction_loss_psi",
  "highest_fixture_elevation_ft",
  "min_fixture_residual_psi",
  "meter_loss_psi",
  "rpz_loss_psi",
  "piping_friction_loss_psi",
  "safety_margin_psi",
  "lowest_fixture_elevation_ft",
  "max_allowed_pressure_psi",
  "pump_efficiency",
  "motor_efficiency",
  "service_factor_margin",
  "site_elevation_ft",
  "water_temp_f",
  "npshr_ft",
  "npsh_margin_ft",
  "min_cycle_minutes",
  "low_flow_shutdown_gpm",
  "cut_in_psi",
  "cut_out_psi",
  "precharge_psi",
] as const;

const STRING_OPTION_KEYS = ["mark", "system_type", "arrangement"] as const;

const ALLOWED_OPTIONS = new Set<string>([...NUMBER_OPTION_KEYS, ...STRING_OPTION_KEYS]);

const fmt = (v: number, places = 2) =>
  round(v, places).toLocaleString("en-US", { minimumFractionDigits: places, maximumFractionDigits: places });

const cleanText = (s: string) => s.replace(/\|/g, "/").replace(/≥/g, ">=").replace(/≤/g, "<=").replace(/§/g, "");

/** Convert typed `BoosterPumpSizingInput` into flat scalar block options for `documents.placeCalcBlock`. */
export function boosterPumpSizingSheetOptions(
  input: unknown,
): { readonly options: Record<string, string | number> } | { readonly refused: string } {
  const parsed = boosterPumpSizingInputSchema.safeParse(input);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      refused: `The booster pump sizing block's inputs aren't valid: ${first ? `${first.path.join(".") || "inputs"}: ${first.message}` : "review the parameters"}`,
    };
  }
  const options: Record<string, string | number> = {};
  const raw = input as Record<string, unknown>;
  for (const key of STRING_OPTION_KEYS) {
    const v = raw[key];
    if (typeof v === "string" && v.length > 0) options[key] = v;
  }
  for (const key of NUMBER_OPTION_KEYS) {
    const v = raw[key];
    if (typeof v === "number" && Number.isFinite(v)) options[key] = v;
  }
  // Ensure arrangement default is explicitly stored on the block when omitted so sheet readout is transparent.
  if (options.arrangement === undefined) options.arrangement = parsed.data.arrangement;
  return { options };
}

/** Rebuild `plumbing.booster_pump_sizing` calc inputs from flat sheet block options. */
export function boosterPumpSizingInputsFromOptions(
  options: Readonly<Record<string, unknown>> | undefined,
): { readonly inputs: Record<string, unknown> } | { readonly refused: string } {
  const opts = options ?? {};
  const unknown = Object.keys(opts)
    .filter((k) => !ALLOWED_OPTIONS.has(k))
    .sort();
  if (unknown.length > 0) {
    return {
      refused: `The booster pump sizing block does not accept ${unknown.join(", ")}.`,
    };
  }
  const inputs: Record<string, unknown> = {};
  for (const key of STRING_OPTION_KEYS) {
    if (opts[key] !== undefined) inputs[key] = opts[key];
  }
  for (const key of NUMBER_OPTION_KEYS) {
    if (opts[key] !== undefined) inputs[key] = opts[key];
  }
  return { inputs };
}

export function boosterPumpSizingSheetSpec(
  request: CalcSheetBuildRequest,
): CalcSheetSpec | { readonly refused: string } {
  const read = boosterPumpSizingInputsFromOptions(request.options);
  if ("refused" in read) return read;
  const parsed = boosterPumpSizingInputSchema.safeParse(read.inputs);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      refused: `The booster pump sizing block's options are incomplete: ${first ? `${first.path.join(".") || "options"}: ${first.message}` : "review the parameters"}`,
    };
  }
  const r = runBoosterPumpSizing(parsed.data).detail;
  const mark = r.mark;

  const typed = (key: string, label: string, unit: string, value: number, basis: string, maxDecimals = 2): CalcSheetInput => ({
    key,
    label: cleanText(label),
    unit,
    bind: { from: "typed", value: round(value, maxDecimals) },
    basis: cleanText(basis),
    maximumFractionDigits: maxDecimals,
  });

  const flowBasis =
    r.flowSource === "hunter_wsfu"
      ? `${r.totalWsfu} WSFU (${r.systemType?.replace(/_/g, " ")}, IPC Table E103.3(3))`
      : "Engineer-supplied peak demand";

  const inputs: CalcSheetInput[] = [
    typed("q_design", "Peak domestic demand", "gpm", r.designFlowGpm, flowBasis, 1),
    typed(
      "p_suc_pump",
      "Min suction at pump",
      "psi",
      r.minSuctionAtPumpPsi,
      `Street min ${fmt(r.minSuctionPsi, 1)} psi, elev ${fmt(r.pumpElevationFt, 1)} ft, suction loss ${fmt(r.suctionFrictionLossPsi, 1)} psi`,
      2,
    ),
    typed("p_static", "Static elevation head", "psi", r.staticHeadPsi, `${fmt(r.highestFixtureElevationFt, 1)} ft x 0.4335 psi/ft`, 2),
    typed(
      "p_disch",
      "Required discharge pressure",
      "psi",
      r.requiredDischargePsi,
      `Residual ${fmt(r.minFixtureResidualPsi, 1)} + meter ${fmt(r.meterLossPsi, 1)} + RPZ ${fmt(r.rpzLossPsi, 1)} + friction ${fmt(r.pipingFrictionLossPsi, 1)} + safety ${fmt(r.safetyMarginPsi, 1)} psi`,
      2,
    ),
    typed("boost_psi", "Required boost pressure", "psi", r.boostPsi, r.boostRequired ? "P_discharge - P_suction_min" : "Street pressure sufficient (no boost needed)", 2),
    typed("q_pump", "Per-pump design flow", "gpm", r.pumpFlowGpm, `${r.arrangementLabel}`, 1),
    typed("eta_p", "Pump efficiency", "1", r.pumpEfficiency, `Motor eff ${fmt(r.motorEfficiency, 2)}, SF margin ${fmt(r.serviceFactorMargin, 2)}`, 2),
    typed(
      "npsha",
      "NPSH available (NPSHa)",
      "ft",
      r.npshaFt,
      `Site ${fmt(r.siteElevationFt, 0)} ft, ${fmt(r.waterTempF, 0)} F; NPSHr ${fmt(r.npshrFt, 1)} ft + ${fmt(r.npshMarginRequiredFt, 1)} ft margin`,
      2,
    ),
    typed(
      "v_tank",
      "Hydropneumatic tank total",
      "gal",
      r.tankTotalGal,
      `Drawdown ${fmt(r.tankDrawdownGal, 1)} gal (${fmt(r.minCycleMinutes, 1)} min cycle), A = ${fmt(r.tankAcceptanceFactor, 4)}`,
      1,
    ),
  ];

  const pressureRows: string[][] = [
    ["Static elevation head", `${fmt(r.highestFixtureElevationFt, 1)} ft`, `${fmt(r.staticHeadPsi, 2)} psi`, "h x 0.4335 psi/ft"],
    ["Highest fixture residual", "IPC Table 604.3", `${fmt(r.minFixtureResidualPsi, 2)} psi`, "Minimum operating pressure"],
    ["Meter + RPZ + Piping + Safety", "Distribution losses", `${fmt(r.meterLossPsi + r.rpzLossPsi + r.pipingFrictionLossPsi + r.safetyMarginPsi, 2)} psi`, `M ${fmt(r.meterLossPsi, 1)} + RPZ ${fmt(r.rpzLossPsi, 1)} + F ${fmt(r.pipingFrictionLossPsi, 1)} + S ${fmt(r.safetyMarginPsi, 1)}`],
    ["Required discharge pressure", "Total system need", `${fmt(r.requiredDischargePsi, 2)} psi`, "Sum of static + residual + losses"],
    ["Min suction at pump flange", `Street ${fmt(r.minSuctionPsi, 1)} psi`, `${fmt(r.minSuctionAtPumpPsi, 2)} psi`, `Elev ${fmt(r.pumpElevationFt, 1)} ft, loss ${fmt(r.suctionFrictionLossPsi, 1)} psi`],
    ["Required boost / TDH", r.boostRequired ? "BOOST REQUIRED" : "NOT REQUIRED", `${fmt(r.boostPsi, 2)} psi / ${fmt(r.tdhFt, 2)} ft`, "TDH = boost_psi x 2.307"],
  ];

  const stagingRows: string[][] = [
    ["Arrangement", r.arrangementLabel, `${r.dutyPumps} duty / ${r.standbyPumps} standby`, `Firm capacity: ${fmt(r.firmCapacityGpm, 1)} gpm`],
    ["Hydraulic / Brake HP (each)", `${fmt(r.pumpFlowGpm, 1)} gpm @ ${fmt(r.tdhFt, 1)} ft`, `WHP ${fmt(r.whpPerPump, 2)} / BHP ${fmt(r.bhpPerPump, 2)} hp`, `eta_pump = ${fmt(r.pumpEfficiency, 2)}`],
    ["Selected NEMA motor (each)", `Req ${fmt(r.requiredMotorHp, 2)} hp`, r.selectedMotorHp !== null ? `${r.selectedMotorHp} HP` : "EXCEEDS 200 HP", `${fmt(r.motorInputKwPerPump, 2)} kW each (${fmt(r.totalDutyKw, 2)} kW peak)`],
  ];

  const complianceRows: string[][] = [
    [
      "IPC 604.8 max static (lowest)",
      `${fmt(r.maxStaticLowestPsi, 2)} psi`,
      `Limit ${fmt(r.maxAllowedPressurePsi, 1)} psi`,
      r.prvRequired ? `PRV REQUIRED (+${fmt(r.overpressurePsi, 1)} psi)` : "SINGLE ZONE OK",
    ],
    [
      "Cavitation (NPSHa vs NPSHr)",
      `NPSHa ${fmt(r.npshaFt, 2)} ft`,
      `Min ${fmt(r.npshrFt + r.npshMarginRequiredFt, 2)} ft`,
      r.cavitationOk ? `OK (margin ${fmt(r.cavitationMarginFt, 1)} ft)` : `FAIL (margin ${fmt(r.cavitationMarginFt, 1)} ft)`,
    ],
    [
      "Hydropneumatic tank (ASPE)",
      `Drawdown ${fmt(r.tankDrawdownGal, 1)} gal`,
      `${fmt(r.cutInPsi, 1)}-${fmt(r.cutOutPsi, 1)} psi (pre ${fmt(r.prechargePsi, 1)})`,
      `Total ${fmt(r.tankTotalGal, 1)} gal (A = ${fmt(r.tankAcceptanceFactor, 3)})`,
    ],
  ];

  return {
    template: BOOSTER_PUMP_SIZING_SHEET_ID,
    title: cleanText(`Domestic water booster pump sizing${mark ? ` - ${mark}` : ""}`),
    inputs,
    lookups: [],
    steps: [
      { key: "tdh_ft", label: "Total dynamic head TDH = boost_psi x 2.307", formula: "{boost_psi} * 2.307", unit: "ft" },
      { key: "whp", label: "Per-pump water horsepower WHP = Q_pump x TDH / 3960", formula: "{q_pump} * {tdh_ft} / 3960", unit: "hp" },
      { key: "bhp", label: "Per-pump brake horsepower BHP = WHP / eta_p", formula: "{whp} / {eta_p}", unit: "hp" },
    ],
    checks: [],
    citations: [
      { section: "ASPE Vol. 2 Ch. 5", note: cleanText("Domestic water booster pump head budget, lead/lag staging, BHP/NEMA motor sizing, NPSHa cavitation margin, and Boyle's Law hydropneumatic tank sizing") },
      { section: "IPC 604.3 & 604.8", note: cleanText("Minimum residual pressure at highest fixture and 80 psi maximum static pressure PRV threshold") },
      { section: "Pressure zoning", note: cleanText(r.pressureZoneRecommendation) },
      { section: "Basis", note: cleanText(BOOSTER_INPUTS_NOTE) },
      { section: "Not evaluated here", note: cleanText(BOOSTER_SCOPE_NOTE) },
    ],
    sections: [
      {
        title: "Hydraulic head & pressure budget (ASPE Vol. 2 Ch. 5)",
        headers: ["Component", "Basis", "Pressure / Head", "Notes"],
        rows: pressureRows.map((row) => row.map(cleanText)),
      },
      {
        title: "Lead/lag pump staging & motor sizing",
        headers: ["Parameter", "Design Condition", "Selection", "Capacity / Electrical"],
        rows: stagingRows.map((row) => row.map(cleanText)),
      },
      {
        title: "Code limits, cavitation & hydropneumatic tank",
        headers: ["Evaluation", "Calculated", "Limit / Band", "Result"],
        rows: complianceRows.map((row) => row.map(cleanText)),
      },
    ],
    result: {
      key: "tdh_ft",
      label: cleanText(
        `Status: ${r.status} | ${r.boostRequired ? `${r.totalPumps}x ${r.selectedMotorHp ?? ">200"} HP @ ${fmt(r.pumpFlowGpm, 0)} gpm` : "No boost required"}`,
      ),
    },
  };
}

export const BOOSTER_PUMP_SIZING_TEMPLATE: CalcSheetTemplateRow = {
  id: BOOSTER_PUMP_SIZING_SHEET_ID,
  label: "Domestic water booster pump sizing (ASPE / IPC)",
  discipline: "plumbing",
  optionsFromInputs: boosterPumpSizingSheetOptions,
  build: (_model, request) => boosterPumpSizingSheetSpec(request),
  additionalReads: () => () => false,
};
