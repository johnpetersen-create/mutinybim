// SPDX-License-Identifier: Apache-2.0
import { round } from "@permitzip/bim-calc";
import type { CalcSheetBuildRequest, CalcSheetInput, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import {
  CHILLED_BEAM_CALC_ID,
  CHILLED_BEAM_INPUTS_NOTE,
  CHILLED_BEAM_SCOPE_NOTE,
  MIN_COMFORT_DISCHARGE_DB_F,
  chilledBeamInputSchema,
  evaluateChilledBeamSizing,
  type ChilledBeamInput,
} from "./engine";

/**
 * `mech.chilled_beam_sizing` as a live calculation block on a sheet
 * (`CALC_SHEET_POINT`), storing flat scalar options so Showcase/sheet blocks
 * re-evaluate deterministically with zero hidden defaults.
 */

export const CHILLED_BEAM_SHEET_ID = CHILLED_BEAM_CALC_ID;

const NUMBER_KEYS = [
  "room_db_f",
  "room_rh_pct",
  "elevation_ft",
  "space_sensible_btuh",
  "space_latent_btuh",
  "primary_air_cfm",
  "primary_air_db_f",
  "primary_air_dp_f",
  "primary_air_wb_f",
  "primary_air_w_gr_lb",
  "induction_ratio",
  "nozzle_static_in_wg",
  "ewt_f",
  "water_delta_t_f",
  "min_condensation_margin_f",
  "beam_rated_sensible_btuh_per_ft",
  "beam_length_ft",
  "beam_count",
  "space_heating_btuh",
  "heating_ewt_f",
  "heating_water_delta_t_f",
  "heating_room_db_f",
  "beam_rated_heating_btuh_per_ft",
] as const;

const KNOWN_OPTIONS = new Set<string>(["mark", "mode", ...NUMBER_KEYS, "useBuiltinFallback"]);

const fmt = (v: number, places = 2): string =>
  round(v, places).toLocaleString("en-US", { minimumFractionDigits: places, maximumFractionDigits: places });

/** Clean printable sheet text without pipe delimiters or non-ASCII symbols that break PDF font encoding. */
function text(s: string): string {
  return s
    .replace(/\|/g, "/")
    .replace(/°/g, " deg")
    .replace(/Δ/g, "d")
    .replace(/≥/g, ">=")
    .replace(/≤/g, "<=")
    .replace(/−/g, "-")
    .replace(/×/g, "x")
    .replace(/—/g, "-")
    .replace(/–/g, "-");
}

/** Convert typed chilled-beam inputs into flat scalar block options for `documents.placeCalcBlock`. */
export function chilledBeamSheetOptions(
  input: ChilledBeamInput,
): { readonly options: Record<string, string | number> } | { readonly refused: string } {
  const parsed = chilledBeamInputSchema.safeParse(input);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      refused: `The chilled beam block inputs aren't valid: ${first ? `${first.path.join(".") || "inputs"}: ${first.message}` : "check them"}`,
    };
  }
  const d = parsed.data;
  const options: Record<string, string | number> = {
    mode: d.mode,
    room_db_f: d.room_db_f,
    room_rh_pct: d.room_rh_pct,
    elevation_ft: d.elevation_ft,
    space_sensible_btuh: d.space_sensible_btuh,
    space_latent_btuh: d.space_latent_btuh,
    ewt_f: d.ewt_f,
    water_delta_t_f: d.water_delta_t_f,
    min_condensation_margin_f: d.min_condensation_margin_f,
    beam_length_ft: d.beam_length_ft,
  };
  if (d.mark !== undefined) options.mark = d.mark;
  if (d.primary_air_cfm !== undefined) options.primary_air_cfm = d.primary_air_cfm;
  if (d.primary_air_db_f !== undefined) options.primary_air_db_f = d.primary_air_db_f;
  if (d.primary_air_dp_f !== undefined) options.primary_air_dp_f = d.primary_air_dp_f;
  if (d.primary_air_wb_f !== undefined) options.primary_air_wb_f = d.primary_air_wb_f;
  if (d.primary_air_w_gr_lb !== undefined) options.primary_air_w_gr_lb = d.primary_air_w_gr_lb;
  if (d.induction_ratio !== undefined) options.induction_ratio = d.induction_ratio;
  if (d.nozzle_static_in_wg !== undefined) options.nozzle_static_in_wg = d.nozzle_static_in_wg;
  if (d.beam_rated_sensible_btuh_per_ft !== undefined) options.beam_rated_sensible_btuh_per_ft = d.beam_rated_sensible_btuh_per_ft;
  if (d.beam_count !== undefined) options.beam_count = d.beam_count;
  if (d.space_heating_btuh !== undefined) options.space_heating_btuh = d.space_heating_btuh;
  if (d.heating_ewt_f !== undefined) options.heating_ewt_f = d.heating_ewt_f;
  if (d.heating_water_delta_t_f !== undefined) options.heating_water_delta_t_f = d.heating_water_delta_t_f;
  if (d.heating_room_db_f !== undefined) options.heating_room_db_f = d.heating_room_db_f;
  if (d.beam_rated_heating_btuh_per_ft !== undefined) options.beam_rated_heating_btuh_per_ft = d.beam_rated_heating_btuh_per_ft;
  return { options };
}

/** Rebuild `mech.chilled_beam_sizing` inputs from flat sheet block options. */
export function chilledBeamInputsFromOptions(
  options: Readonly<Record<string, unknown>> | undefined,
): { readonly inputs: Record<string, unknown> } | { readonly refused: string } {
  const opts = options ?? {};
  const unknown = Object.keys(opts)
    .filter((k) => !KNOWN_OPTIONS.has(k))
    .sort();
  if (unknown.length > 0) {
    return {
      refused: `The chilled beam block doesn't take ${unknown.join(", ")}.`,
    };
  }
  const inputs: Record<string, unknown> = {};
  if (opts.mark !== undefined) inputs.mark = opts.mark;
  if (opts.mode !== undefined) inputs.mode = opts.mode;
  for (const key of NUMBER_KEYS) {
    if (opts[key] !== undefined) inputs[key] = opts[key];
  }
  return { inputs };
}

export function chilledBeamSheetSpec(request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const read = chilledBeamInputsFromOptions(request.options);
  if ("refused" in read) return read;
  const parsed = chilledBeamInputSchema.safeParse(read.inputs);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      refused: `The chilled beam block's options aren't complete: ${first ? `${first.path.join(".") || "options"}: ${first.message}` : "check them"}`,
    };
  }
  const r = evaluateChilledBeamSizing(parsed.data);
  const mark = typeof request.options?.mark === "string" && request.options.mark.trim() ? request.options.mark.trim() : r.mark;
  const modeLabel = r.mode === "active" ? "Active chilled beam" : "Passive chilled beam";

  const typed = (key: string, label: string, unit: string, value: number, basis: string, maximumFractionDigits = 2): CalcSheetInput => ({
    key,
    label: text(label),
    unit,
    bind: { from: "typed", value },
    basis: text(basis),
    maximumFractionDigits,
  });

  const inputs: CalcSheetInput[] = [
    typed("room_db", "Room dry-bulb temperature", "degF", r.roomDbF, `${fmt(r.roomRhPct, 1)}% RH at ${fmt(r.elevationFt, 0)} ft elev (alt factor ${fmt(r.altitudeFactor, 4)})`, 1),
    typed("room_dp", "Room dew-point temperature", "degF", round(r.roomDpF, 2), `ASHRAE Ch. 1; W_room = ${fmt(r.wRoomGrLb, 2)} gr/lb`, 2),
    typed("q_sens", "Space sensible cooling load", "Btu/h", r.spaceSensibleBtuh, "Typed design load", 0),
    typed("q_lat", "Space latent cooling load", "Btu/h", r.spaceLatentBtuh, "Typed design load (must be removed by DOAS)", 0),
    typed(
      "pa_cfm",
      "Primary air (DOAS) airflow",
      "cfm",
      r.primaryAirCfm,
      r.primaryAirDbF !== null && r.wPaGrLb !== null
        ? `${fmt(r.primaryAirDbF, 1)} degF DB / ${fmt(r.primaryAirDpF ?? 0, 1)} degF DP (W = ${fmt(r.wPaGrLb, 2)} gr/lb)`
        : "No primary air supplied",
      0,
    ),
    typed("ewt", "Chilled-water entering temp (EWT)", "degF", r.ewtF, `LWT = ${fmt(r.lwtF, 1)} degF, water dT = ${fmt(r.waterDeltaTF, 1)} degF`, 1),
    typed("water_dt", "Chilled-water temperature rise", "degF", r.waterDeltaTF, `Mean water temp MWT = ${fmt(r.mwtF, 1)} degF (dT_room-water = ${fmt(r.dtRoomWaterF, 1)} degF)`, 1),
    typed("q_sens_pa", "Primary air sensible cooling", "Btu/h", round(r.qSensiblePaBtuh, 1), `C_sens = ${fmt(r.sensibleFactorIp, 4)} Btu/(h*cfm*degF)`, 0),
    typed("beam_cap", "Installed beam coil capacity", "Btu/h", round(r.installedCoilCapacityBtuh, 1), `${r.providedBeamCount} x ${fmt(r.beamLengthFt, 1)} ft at ${fmt(r.effectiveSensibleBtuhPerFt, 1)} Btu/(h*ft)`, 0),
  ];

  const psychRows: string[][] = [
    [
      "Condensation safety margin",
      `EWT ${fmt(r.ewtF, 1)} degF - DP ${fmt(r.roomDpF, 2)} degF = ${fmt(r.condensationMarginF, 2)} degF`,
      `>= ${fmt(r.minCondensationMarginF, 1)} degF (ASHRAE/REHVA)`,
      r.condensationPass ? "PASS" : r.condensationRisk === "condensing" ? "FAIL (CONDENSING)" : "FAIL (MARGIN)",
    ],
    [
      "DOAS latent load balance",
      `DOAS ${fmt(r.qLatentPaBtuh, 0)} Btu/h vs ${fmt(r.spaceLatentBtuh, 0)} Btu/h load`,
      `Surplus ${r.latentSurplusBtuh >= 0 ? "+" : ""}${fmt(r.latentSurplusBtuh, 0)} Btu/h`,
      r.latentBalancePass ? "PASS" : "FAIL (DEFICIT)",
    ],
    [
      "Steady-state resulting dew point",
      r.resultingRoomDpF !== null ? `${fmt(r.resultingRoomDpF, 2)} degF (${fmt(r.resultingRoomRhPct ?? 0, 1)}% RH)` : "n/a",
      `Below EWT ${fmt(r.ewtF, 1)} degF - ${fmt(r.minCondensationMarginF, 1)} degF margin`,
      r.secondaryCondensationRisk ? "FAIL (SECONDARY)" : "OK",
    ],
  ];

  const sizingRows: string[][] = [
    [
      "Sensible cooling split",
      `Primary air ${fmt(r.qSensiblePaBtuh, 0)} Btu/h + Coil ${fmt(r.qCoilReqBtuh, 0)} Btu/h`,
      `Space sensible ${fmt(r.spaceSensibleBtuh, 0)} Btu/h`,
      "OK",
    ],
    [
      "Beam linear sizing",
      `${r.providedBeamCount} x ${fmt(r.beamLengthFt, 1)} ft = ${fmt(r.providedBeamFt, 1)} ft (${r.beamCountAutoSized ? "auto" : "verified"})`,
      `Need ${Number.isFinite(r.requiredBeamFt) ? fmt(r.requiredBeamFt, 2) : "n/a"} ft (${r.requiredBeamCount} beams); util ${r.beamUtilizationPct !== null ? `${fmt(r.beamUtilizationPct, 1)}%` : "n/a"}`,
      r.beamSizingPass ? "PASS" : "FAIL",
    ],
    [
      "Induced air & discharge comfort",
      r.mode === "active"
        ? `Primary ${fmt(r.primaryAirCfm, 0)} + Induced ${fmt(r.inducedAirCfm, 0)} = ${fmt(r.totalSupplyCfm, 0)} cfm (IR ${fmt(r.inductionRatio, 1)})`
        : "Passive buoyancy plume (IR 0.0)",
      r.dischargeDbF !== null ? `Discharge ${fmt(r.dischargeDbF, 1)} degF (min ${MIN_COMFORT_DISCHARGE_DB_F} degF)` : "n/a",
      r.dischargeComfortOk ? "OK" : "WARN (< 60 degF)",
    ],
    [
      "Hydronic chilled-water flow",
      `Total ${fmt(r.totalChwGpm, 2)} gpm at ${fmt(r.waterDeltaTF, 1)} degF dT`,
      `Per beam ${fmt(r.beamChwGpm, 2)} gpm (target 0.50-1.50 gpm)`,
      r.qCoilReqBtuh === 0 || (r.beamChwGpm >= 0.5 && r.beamChwGpm <= 1.5) ? "OK" : "ADVISORY",
    ],
  ];

  if (r.heating) {
    sizingRows.push([
      "4-pipe / changeover heating check",
      `Installed ${fmt(r.heating.installedHeatingCapacityBtuh, 0)} Btu/h at EWT ${fmt(r.heating.heatingEwtF, 1)} degF`,
      `Demand ${fmt(r.heating.spaceHeatingBtuh, 0)} Btu/h (${fmt(r.heating.heatingHwGpm, 2)} gpm)`,
      r.heating.heatingPass ? (r.heating.stratificationWarning ? "PASS (HIGH EWT)" : "PASS") : "FAIL",
    ]);
  }

  const governingRows: string[][] = [
    [
      text(mark ?? modeLabel),
      text(modeLabel),
      `Margin ${fmt(r.condensationMarginF, 2)} degF / ${r.providedBeamCount}x${fmt(r.beamLengthFt, 0)} ft / ${fmt(r.totalChwGpm, 2)} gpm`,
      r.failedChecks.length === 0 ? "All condensation, latent & coil checks satisfied" : text(`Failed: ${r.failedChecks.join("; ")}`),
      r.status,
    ],
  ];

  return {
    template: CHILLED_BEAM_SHEET_ID,
    title: text(`ASHRAE / REHVA chilled beam sizing${mark ? ` - ${mark}` : ""}`),
    inputs,
    lookups: [],
    steps: [
      { key: "condensation_margin", label: "Condensation margin = EWT - Room DP", formula: "{ewt} - {room_dp}", unit: "degF" },
      { key: "q_coil_req", label: "Required beam coil load = Q_sens - Q_sens_pa", formula: "max(0, {q_sens} - {q_sens_pa})", unit: "Btu/h" },
      { key: "total_chw_gpm", label: "Total chilled-water flow = Q_coil / (500 x dT)", formula: "{q_coil_req} / (500 * {water_dt})", unit: "gpm" },
      { key: "coil_util_pct", label: "Beam coil utilization = 100 x Q_coil / Capacity", formula: "100 * {q_coil_req} / max(1, {beam_cap})", unit: "%" },
    ],
    checks: [],
    citations: [
      { section: "ASHRAE Handbook-Fundamentals Ch. 1", note: text("Hyland-Wexler saturation pressure, ISA altitude barometric pressure, and density-corrected sensible/latent factors") },
      { section: "REHVA Guidebook No. 5 / ASHRAE Chilled Beam Application Guide", note: text("Condensation margin >= 2.0 degF, DOAS latent decoupling, sensible split, discharge comfort >= 60 degF, and hydronic coil sizing") },
      { section: "Basis", note: text(CHILLED_BEAM_INPUTS_NOTE) },
      { section: "Not checked here", note: text(CHILLED_BEAM_SCOPE_NOTE) },
    ],
    sections: [
      {
        title: "Psychrometrics, latent balance and condensation safety",
        headers: ["Check", "Calculated / Provided", "Criterion / Basis", "Status"],
        rows: psychRows.map((row) => row.map(text)),
      },
      {
        title: "Sensible split, induced air and hydronic beam sizing",
        headers: ["Item", "Design Value", "Target / Capacity", "Status"],
        rows: sizingRows.map((row) => row.map(text)),
      },
      {
        title: "Governing chilled beam status",
        headers: ["Mark", "Mode", "Summary", "Notes", "Status"],
        rows: governingRows.map((row) => row.map(text)),
      },
    ],
    result: { key: "condensation_margin", label: `Governing status: ${r.status} (Condensation margin)` },
  };
}

export const CHILLED_BEAM_SHEET: CalcSheetTemplateRow = {
  id: CHILLED_BEAM_SHEET_ID,
  label: "ASHRAE / REHVA active & passive chilled beam sizing",
  discipline: "mechanical",
  build: (_model, request) => chilledBeamSheetSpec(request),
  additionalReads: () => () => false,
};
