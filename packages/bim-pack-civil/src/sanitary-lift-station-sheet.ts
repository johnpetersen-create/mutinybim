// SPDX-License-Identifier: Apache-2.0
import type { CalcSheetBuildRequest, CalcSheetInput, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import {
  LIFT_STATION_SCOPE_NOTE,
  SANITARY_LIFT_STATION_CALC_ID,
  runSanitaryLiftStation,
  sanitaryLiftStationInput,
  type SanitaryLiftStationRawInput,
} from "./sanitary-lift-station";

/**
 * `civil.sanitary_lift_station` as a live calculation block on a drawing sheet
 * (`CALC_SHEET_POINT`). All block options are flat scalars matching the
 * registered calc input schema so script results (`civil.sanitaryLiftStation`)
 * and sheet prints (`documents.placeCalcBlock`) always evaluate the exact same
 * Ten States Standards / WEF MOP FD-4 engine.
 */

export const SANITARY_LIFT_STATION_SHEET_ID = SANITARY_LIFT_STATION_CALC_ID;

const NUMBER_OPTION_KEYS = [
  "peak_flow_gpm",
  "average_flow_gpm",
  "average_daily_flow_gpd",
  "population",
  "peaking_factor",
  "ii_allowance_gpm",
  "pump_capacity_gpm",
  "force_main_length_ft",
  "force_main_diameter_in",
  "pipe_id_in",
  "c_factor",
  "c_factor_new",
  "minor_loss_k",
  "pump_efficiency",
  "motor_efficiency",
  "wet_well_diameter_ft",
  "wet_well_area_ft2",
  "active_depth_ft",
  "min_cycle_minutes",
  "bottom_elev_ft",
  "pump_off_elev_ft",
  "min_submergence_ft",
  "lag_offset_ft",
  "alarm_offset_ft",
  "influent_invert_elev_ft",
  "discharge_invert_ft",
  "high_point_elev_ft",
  "rim_elev_ft",
  "groundwater_elev_ft",
  "structure_weight_kips",
  "wall_thickness_in",
  "base_thickness_in",
  "top_thickness_in",
  "base_projection_in",
] as const;

const STRING_OPTION_KEYS = [
  "mark",
  "pump_configuration",
  "wastewater_type",
  "pipe_material",
] as const;

const ALLOWED_SHEET_OPTIONS = new Set<string>([
  ...NUMBER_OPTION_KEYS,
  ...STRING_OPTION_KEYS,
  "useBuiltinFallback",
]);

function roundTo(value: number, places: number): number {
  const factor = 10 ** places;
  return Math.round(value * factor) / factor;
}

const fmt = (value: number, places = 2) =>
  roundTo(value, places).toLocaleString("en-US", { minimumFractionDigits: places, maximumFractionDigits: places });

/** Clean printable sheet text: ASCII comparisons, never a pipe character (`|`). */
const clean = (s: string) =>
  s
    .replace(/\|/g, "/")
    .replace(/≥/g, ">=")
    .replace(/≤/g, "<=")
    .replace(/§/g, "Sec. ")
    .replace(/²/g, "2")
    .replace(/³/g, "3");

/** Convert typed lift-station input into flat scalar block options for `documents.placeCalcBlock`. */
export function sanitaryLiftStationSheetOptions(
  input: SanitaryLiftStationRawInput,
): { readonly options: Record<string, string | number> } | { readonly refused: string } {
  const parsed = sanitaryLiftStationInput.safeParse(input);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      refused: `Lift station block inputs are invalid: ${first ? `${first.path.join(".") || "inputs"}: ${first.message}` : "check inputs"}`,
    };
  }
  const options: Record<string, string | number> = {};
  const raw = input as Record<string, unknown>;
  for (const key of STRING_OPTION_KEYS) {
    const val = raw[key];
    if (typeof val === "string") options[key] = val;
  }
  for (const key of NUMBER_OPTION_KEYS) {
    const val = raw[key];
    if (typeof val === "number") options[key] = val;
  }
  return { options };
}

/** Rebuild calc inputs from flat sheet block options, refusing unknown keys cleanly. */
export function sanitaryLiftStationInputsFromOptions(
  options: Readonly<Record<string, unknown>> | undefined,
): { readonly inputs: Record<string, unknown> } | { readonly refused: string } {
  const opts = options ?? {};
  const unknown = Object.keys(opts)
    .filter((k) => !ALLOWED_SHEET_OPTIONS.has(k))
    .sort();
  if (unknown.length > 0) {
    return {
      refused: `The sanitary lift station block does not accept ${unknown.join(", ")}.`,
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

export function sanitaryLiftStationSheetSpec(
  request: CalcSheetBuildRequest,
): CalcSheetSpec | { readonly refused: string } {
  const read = sanitaryLiftStationInputsFromOptions(request.options);
  if ("refused" in read) return read;
  const parsed = sanitaryLiftStationInput.safeParse(read.inputs);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      refused: `Lift station block options are incomplete or invalid: ${first ? `${first.path.join(".") || "options"}: ${first.message}` : "check options"}`,
    };
  }

  const r = runSanitaryLiftStation(parsed.data).detail;
  const mark = r.mark ?? "Lift Station";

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

  const inputs: CalcSheetInput[] = [
    typed("q_avg", "Average dry-weather flow", "gpm", roundTo(r.averageFlowGpm, 2), `${Math.round(r.averageDailyFlowGpd).toLocaleString("en-US")} gpd; ${r.peakingBasis}`),
    typed("q_peak", "Design peak flow", "gpm", roundTo(r.designPeakGpm, 2), r.iiAllowanceGpm > 0 ? `Sanitary ${fmt(r.peakSanitaryGpm, 1)} + I/I ${fmt(r.iiAllowanceGpm, 1)} gpm` : "Peak sanitary inflow"),
    typed("q_pump", "Single-pump capacity", "gpm", roundTo(r.singlePumpCapacityGpm, 2), `${r.pumpConfiguration} (${r.dutyPumpCount} duty + ${r.standbyPumpCount} standby; firm ${fmt(r.firmCapacityGpm, 1)} gpm)`),
    typed("pipe_id", "Force main internal diameter", "in", roundTo(r.pipeIdIn, 3), `${r.pipeIdBasis}; L = ${fmt(r.forceMainLengthFt, 0)} ft`, 3),
    typed("h_static", "Static lift", "ft", roundTo(r.staticLiftFt, 2), r.airReleaseValveRequired ? `Summit ${fmt(r.governingStaticElevFt, 2)} - Pump-Off ${fmt(r.pumpOffElevFt, 2)} ft (ARV req.)` : `Discharge ${fmt(r.dischargeInvertFt, 2)} - Pump-Off ${fmt(r.pumpOffElevFt, 2)} ft`),
    typed("hf_aged", `Friction head loss (C=${r.cFactorAged})`, "ft", roundTo(r.frictionLossAgedFt, 2), `Aged sewage C=${r.cFactorAged} (new C=${r.cFactorNew} gives ${fmt(r.frictionLossNewFt, 2)} ft)`),
    typed("h_minor", "Minor head losses", "ft", roundTo(r.minorLossFt, 2), `K_total = ${fmt(r.minorLossK, 2)} at V_peak = ${fmt(r.velocityPeakFps, 2)} ft/s`),
    typed("eta_p", "Pump efficiency", "1", r.pumpEfficiency, `Motor efficiency ${fmt(r.motorEfficiency * 100, 0)}%; selected ${r.selectedMotorHp} HP NEMA`, 2),
    typed("v_act", "Active wet well volume", "gal", roundTo(r.actualActiveVolGal, 1), `${r.wetWellDiameterFt !== null ? `D=${fmt(r.wetWellDiameterFt, 1)} ft` : `A=${fmt(r.wetWellAreaFt2, 1)} ft2`}, h=${fmt(r.actualActiveDepthFt, 2)} ft (${r.activeDepthAutoSized ? "auto" : "set"})`, 1),
  ];

  const hydraulicRows: string[][] = [
    [
      "Pump redundancy (Sec. 42.31)",
      `Firm ${fmt(r.firmCapacityGpm, 1)} gpm (${r.pumpConfiguration})`,
      `>= ${fmt(r.designPeakGpm, 1)} gpm, min duplex`,
      r.redundancyOk ? "PASS" : "FAIL",
    ],
    [
      "Force main nominal dia. (Sec. 49.1)",
      `${fmt(r.forceMainNominalIn, 1)} in. ${r.pipeMaterial} (ID ${fmt(r.pipeIdIn, 3)} in.)`,
      `>= ${r.minNominalDiameterIn} in. (${r.wastewaterType})`,
      r.minDiameterOk ? "PASS" : "FAIL",
    ],
    [
      "Scouring velocity (single pump)",
      `${fmt(r.velocitySingleFps, 2)} ft/s @ ${fmt(r.singlePumpCapacityGpm, 1)} gpm`,
      ">= 2.00 ft/s (Sec. 49.1)",
      r.scouringVelocityOk ? "PASS" : "FAIL",
    ],
    [
      "Max velocity (peak duty)",
      `${fmt(r.velocityPeakFps, 2)} ft/s @ ${fmt(r.dutyTotalFlowGpm, 1)} gpm`,
      "<= 8.00 ft/s (surge / erosion)",
      r.maxVelocityOk ? "PASS" : "FAIL",
    ],
    [
      "TDH envelope (C_aged / C_new)",
      `${fmt(r.tdhAgedFt, 2)} ft (C=${r.cFactorAged}) / ${fmt(r.tdhNewFt, 2)} ft (C=${r.cFactorNew})`,
      `H_static ${fmt(r.staticLiftFt, 2)} + hf + hm`,
      r.airReleaseValveRequired ? "ARV REQ." : "OK",
    ],
    [
      "Pump power & NEMA motor",
      `WHP ${fmt(r.hydraulicWhp, 2)} / BHP ${fmt(r.shaftBhp, 2)} / ${r.selectedMotorHp} HP (${fmt(r.electricalPowerKw, 2)} kW)`,
      `1.15x margin = ${fmt(r.requiredMotorHp, 2)} HP`,
      "SIZED",
    ],
    [
      "Force main detention (avg flow)",
      `${fmt(r.forceMainDetentionHr, 2)} hr (${fmt(r.forceMainVolumeGal, 0)} gal)`,
      "<= 2.00 hr (H2S / septicity)",
      r.forceMainSepticityRisk ? "WARN" : "OK",
    ],
  ];

  const wetWellRows: string[][] = [
    [
      "Active drawdown volume",
      `${fmt(r.actualActiveVolGal, 0)} gal (h = ${fmt(r.actualActiveDepthFt, 2)} ft)`,
      `>= ${fmt(r.requiredActiveVolGal, 0)} gal (h_req = ${fmt(r.requiredActiveDepthFt, 2)} ft)`,
      r.cycleTimeOk ? "PASS" : "FAIL",
    ],
    [
      "Minimum cycle time / starts",
      `${fmt(r.actualMinCycleMin, 2)} min (${fmt(r.maxStartsPerHr, 2)} starts/hr)`,
      `>= ${fmt(r.governingMinCycleMin, 1)} min (${fmt(60 / r.governingMinCycleMin, 1)}/hr max)`,
      r.cycleTimeOk ? "PASS" : "FAIL",
    ],
    [
      "Avg-flow retention (Sec. 42.23)",
      `${fmt(r.retentionTimeMin, 1)} min`,
      "<= 30.0 min (septicity limit)",
      r.retentionOk ? "PASS" : "FAIL",
    ],
    [
      "Volute submergence",
      `${fmt(r.submergenceFt, 2)} ft (Pump-Off ${fmt(r.pumpOffElevFt, 2)} ft)`,
      `>= ${fmt(r.minSubmergenceFt, 2)} ft above floor ${fmt(r.bottomElevFt, 2)} ft`,
      r.submergenceOk ? "PASS" : "FAIL",
    ],
    [
      "Influent freeboard (no surcharge)",
      `HWA ${fmt(r.highWaterAlarmElevFt, 2)} ft vs Inv ${fmt(r.influentInvertElevFt, 2)} ft (${fmt(r.influentFreeboardFt, 2)} ft)`,
      "HWA <= Influent invert",
      r.noSurchargeOk ? "PASS" : "FAIL",
    ],
  ];

  const elevationRows: string[][] = [
    ...(r.rimElevFt !== null ? [["Top / Rim", `${fmt(r.rimElevFt, 2)} ft`, "Grade / top slab elevation"]] : []),
    ["Influent Invert", `${fmt(r.influentInvertElevFt, 2)} ft`, `Freeboard above HWA: ${fmt(r.influentFreeboardFt, 2)} ft`],
    ["High-Water Alarm (HWA)", `${fmt(r.highWaterAlarmElevFt, 2)} ft`, "Must remain <= influent invert"],
    ["Lag-On", `${fmt(r.lagOnElevFt, 2)} ft`, r.pumpConfiguration === "simplex" ? "Simplex (no lag pump)" : "Standby / lag start level"],
    ["Lead-On", `${fmt(r.leadOnElevFt, 2)} ft`, `Active drawdown h = ${fmt(r.actualActiveDepthFt, 2)} ft`],
    ["Pump-Off", `${fmt(r.pumpOffElevFt, 2)} ft`, `Submergence = ${fmt(r.submergenceFt, 2)} ft`],
    ["Wet Well Floor", `${fmt(r.bottomElevFt, 2)} ft`, r.wetWellDiameterFt !== null ? `Circular D = ${fmt(r.wetWellDiameterFt, 1)} ft` : `Area = ${fmt(r.wetWellAreaFt2, 1)} ft2`],
    ["Discharge Invert", `${fmt(r.dischargeInvertFt, 2)} ft`, r.highPointElevFt !== null ? `Summit = ${fmt(r.highPointElevFt, 2)} ft` : "Force main terminus"],
  ];

  const buoyancySections =
    r.buoyancyEvaluated &&
    r.groundwaterElevFt !== null &&
    r.structureWeightKips !== null &&
    r.submergedVolumeFt3 !== null &&
    r.buoyantForceKips !== null &&
    r.requiredBallastKips !== null &&
    r.requiredSubmergedConcreteCy !== null
      ? [
          {
            title: "Anti-flotation / buoyancy check (Ten States Sec. 42.22)",
            headers: ["Parameter", "Value", "Limit / Requirement", "Status"],
            rows: [
              [
                "Empty concrete dead weight",
                `${fmt(r.structureWeightKips, 2)} kips`,
                clean(r.structureWeightBasis ?? "Empty wet well dead weight"),
                "INFO",
              ],
              [
                "Buoyant uplift (GWT " + fmt(r.groundwaterElevFt, 2) + " ft)",
                `${fmt(r.buoyantForceKips, 2)} kips (V_sub = ${fmt(r.submergedVolumeFt3, 1)} ft3)`,
                "gamma_w = 62.4 pcf",
                "INFO",
              ],
              [
                "Anti-flotation safety factor",
                r.flotationFs === null ? "No uplift (GWT below base)" : `FS = ${fmt(r.flotationFs, 3)}`,
                ">= 1.25 (Ten States Sec. 42.22)",
                r.flotationOk ? "PASS" : "FAIL",
              ],
              ...(r.flotationOk === false
                ? [
                    [
                      "Required anti-flotation ballast",
                      `${fmt(r.requiredBallastKips, 2)} kips dry / ${fmt(r.requiredSubmergedConcreteCy, 2)} yd3 submerged`,
                      "Brings FS up to 1.25",
                      "ACTION",
                    ],
                  ]
                : []),
            ].map((row) => row.map(clean)),
          },
        ]
      : [];

  return {
    template: SANITARY_LIFT_STATION_SHEET_ID,
    title: clean(`Sanitary lift station sizing (Ten States / WEF MOP FD-4) - ${mark}`),
    inputs,
    lookups: [],
    steps: [
      { key: "tdh_design", label: "Design Total Dynamic Head TDH = H_static + hf_aged + h_minor", formula: "{h_static} + {hf_aged} + {h_minor}", unit: "ft" },
      { key: "whp_step", label: "Hydraulic water horsepower WHP = (Q_pump * TDH) / 3960", formula: "({q_pump} * {tdh_design}) / 3960", unit: "hp" },
      { key: "bhp_step", label: "Shaft brake horsepower BHP = WHP / eta_p", formula: "{whp_step} / {eta_p}", unit: "hp" },
      { key: "t_min_step", label: "Minimum pump cycle time T_min = 4 * V_act / Q_pump", formula: "(4 * {v_act}) / {q_pump}", unit: "min" },
      { key: "t_ret_step", label: "Wet well average-flow retention t_ret = V_act / Q_avg", formula: "{v_act} / {q_avg}", unit: "min" },
    ],
    checks: [],
    citations: [
      {
        section: "Ten States Standards Ch. 40 (Sec. 42.2, 42.22, 42.23, 42.31, 49.1, 49.4)",
        edition: "2014",
        note: clean("Duplex redundancy, wet well <= 30 min retention, anti-flotation FS >= 1.25, >= 4 in. raw-sewage force main, >= 2.0 ft/s scouring, high-point ARV"),
      },
      {
        section: "WEF MOP FD-4",
        edition: "1993",
        note: clean("Wet well cycle-time formula T_min = 4*V/Q, dual Hazen-Williams C-factor envelope, and 1.15 non-overloading NEMA motor sizing"),
      },
      {
        section: "Scope & limitations",
        note: clean(LIFT_STATION_SCOPE_NOTE),
      },
    ],
    sections: [
      {
        title: "Force main hydraulics, redundancy & motor sizing",
        headers: ["Check", "Computed / Provided", "Criterion / Basis", "Status"],
        rows: hydraulicRows.map((row) => row.map(clean)),
      },
      {
        title: "Wet well sizing, cycle time & retention checks",
        headers: ["Check", "Computed / Provided", "Criterion / Basis", "Status"],
        rows: wetWellRows.map((row) => row.map(clean)),
      },
      {
        title: "Wet well elevation schedule",
        headers: ["Level", "Elevation", "Notes"],
        rows: elevationRows.map((row) => row.map(clean)),
      },
      ...buoyancySections,
      {
        title: "Governing lift station status",
        headers: ["Station", "Duty Point", "Motor", "Summary", "Status"],
        rows: [
          [
            clean(mark),
            `${fmt(r.singlePumpCapacityGpm, 1)} gpm @ ${fmt(r.tdhAgedFt, 2)} ft TDH`,
            `${r.selectedMotorHp} HP NEMA (${r.pumpConfiguration})`,
            r.failedChecks.length === 0 ? "All Ten States / WEF MOP FD-4 checks satisfied" : clean(`Failed: ${r.failedChecks.join(", ")}`),
            r.status,
          ],
        ],
      },
    ],
    result: { key: "tdh_design", label: `Governing status: ${r.status} (Design TDH)` },
  };
}

export const SANITARY_LIFT_STATION_SHEET: CalcSheetTemplateRow = {
  id: SANITARY_LIFT_STATION_SHEET_ID,
  label: "Sanitary lift station wet well & force main sizing (Ten States / WEF MOP FD-4)",
  discipline: "civil",
  build: (_model, request) => sanitaryLiftStationSheetSpec(request),
  additionalReads: () => () => false,
};
