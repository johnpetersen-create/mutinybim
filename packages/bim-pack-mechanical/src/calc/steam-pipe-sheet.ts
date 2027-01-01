// SPDX-License-Identifier: Apache-2.0
import { type CalcSheetBuildRequest, type CalcSheetInput, type CalcSheetSpec, type CalcSheetStep, type CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import { round } from "@permitzip/bim-calc";
import { STEAM_PIPE_SIZING_CALC_ID } from "./steam-pipe-id";
import {
  runSteamPipeSizing,
  steamPipeSizingInputSchema,
  type SteamPipeSizingRawInput,
} from "./steam-pipe";

/**
 * `mech.steam_pipe_sizing` as a live calculation block on a sheet
 * (`CALC_SHEET_POINT`). Flat block options carry the exact fields of
 * `steamPipeSizingInputSchema` plus optional `mark`, and validate/solve
 * through the exact same schema and `runSteamPipeSizing` solver as `CALC_POINT`
 * so script and sheet outputs cannot diverge.
 */

export const STEAM_PIPE_SIZING_SHEET_ID = STEAM_PIPE_SIZING_CALC_ID;

const KNOWN_SHEET_KEYS = new Set<string>([
  "inlet_psig",
  "barometric_psia",
  "steam_lb_hr",
  "load_mbh",
  "schedule",
  "service",
  "nominal_pipe_in",
  "equiv_length_ft",
  "fittings_pct",
  "max_velocity_fpm",
  "max_dp_psi_per_100ft",
  "max_total_dp_psi",
  "return_type",
  "return_schedule",
  "trap_downstream_psig",
  "return_dp_grade_psi_per_100ft",
  "return_nominal_pipe_in",
  "max_return_velocity_fps",
  "mark",
  "useBuiltinFallback",
]);

/** Sanitize text for print-clean calc sheets (strip pipe delimiters and control characters). */
function sanitizeSheetText(raw: string): string {
  return raw
    .replace(/\|/g, "/")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim();
}

const fmt = (value: number, digits: number): string =>
  round(value, digits).toLocaleString("en-US", { maximumFractionDigits: digits });

const typed = (
  key: string,
  label: string,
  unit: string,
  value: number,
  basis: string,
  maximumFractionDigits = 4,
): CalcSheetInput => ({
  key,
  label: sanitizeSheetText(label),
  unit,
  bind: { from: "typed", value },
  basis: sanitizeSheetText(basis),
  maximumFractionDigits,
});

/** Build flat `CalcBlockSpec` options for `mech.steam_pipe_sizing`. */
export function steamPipeSheetOptions(inputs: SteamPipeSizingRawInput, mark?: string): Record<string, string | number> {
  const out: Record<string, string | number> = {
    inlet_psig: inputs.inlet_psig,
    ...(inputs.barometric_psia !== undefined ? { barometric_psia: inputs.barometric_psia } : {}),
    ...(inputs.steam_lb_hr !== undefined ? { steam_lb_hr: inputs.steam_lb_hr } : {}),
    ...(inputs.load_mbh !== undefined ? { load_mbh: inputs.load_mbh } : {}),
    ...(inputs.schedule !== undefined ? { schedule: inputs.schedule } : {}),
    ...(inputs.service !== undefined ? { service: inputs.service } : {}),
    ...(inputs.nominal_pipe_in !== undefined ? { nominal_pipe_in: inputs.nominal_pipe_in } : {}),
    ...(inputs.equiv_length_ft !== undefined ? { equiv_length_ft: inputs.equiv_length_ft } : {}),
    ...(inputs.fittings_pct !== undefined ? { fittings_pct: inputs.fittings_pct } : {}),
    ...(inputs.max_velocity_fpm !== undefined ? { max_velocity_fpm: inputs.max_velocity_fpm } : {}),
    ...(inputs.max_dp_psi_per_100ft !== undefined ? { max_dp_psi_per_100ft: inputs.max_dp_psi_per_100ft } : {}),
    ...(inputs.max_total_dp_psi !== undefined ? { max_total_dp_psi: inputs.max_total_dp_psi } : {}),
    ...(inputs.return_type !== undefined ? { return_type: inputs.return_type } : {}),
    ...(inputs.return_schedule !== undefined ? { return_schedule: inputs.return_schedule } : {}),
    ...(inputs.trap_downstream_psig !== undefined ? { trap_downstream_psig: inputs.trap_downstream_psig } : {}),
    ...(inputs.return_dp_grade_psi_per_100ft !== undefined
      ? { return_dp_grade_psi_per_100ft: inputs.return_dp_grade_psi_per_100ft }
      : {}),
    ...(inputs.return_nominal_pipe_in !== undefined ? { return_nominal_pipe_in: inputs.return_nominal_pipe_in } : {}),
    ...(inputs.max_return_velocity_fps !== undefined ? { max_return_velocity_fps: inputs.max_return_velocity_fps } : {}),
    ...(mark !== undefined && mark.trim() !== "" ? { mark: sanitizeSheetText(mark) } : {}),
  };
  return out;
}

/** Parse flat sheet options into the calc's input shape; unknown options are refused. */
export function steamPipeInputsFromOptions(
  options: Readonly<Record<string, unknown>> | undefined,
): { readonly inputs: Record<string, unknown> } | { readonly refused: string } {
  const opts = options ?? {};
  const unknown = Object.keys(opts)
    .filter((k) => !KNOWN_SHEET_KEYS.has(k))
    .sort();
  if (unknown.length > 0) {
    return {
      refused: `The steam pipe sizing block doesn't take ${unknown.join(", ")}.`,
    };
  }
  const inputs: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(opts)) {
    if (k === "mark" || k === "useBuiltinFallback" || v === undefined) continue;
    inputs[k] = v;
  }
  return { inputs };
}

const REGIME_LABEL: Readonly<Record<string, string>> = {
  low_pressure: "low pressure",
  medium_pressure: "medium pressure",
  high_pressure: "high pressure",
};
const SERVICE_LABEL: Readonly<Record<string, string>> = {
  main: "main",
  branch: "branch",
  riser_upflow: "upflow riser",
  riser_counterflow: "counterflow riser",
};
const RETURN_LABEL: Readonly<Record<string, string>> = {
  dry_gravity: "dry gravity",
  wet_gravity: "wet gravity",
  vacuum: "vacuum",
  pumped_condensate: "pumped condensate",
};

export function steamPipeSheetSpec(request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const read = steamPipeInputsFromOptions(request.options);
  if ("refused" in read) return read;

  const parsed = steamPipeSizingInputSchema.safeParse(read.inputs);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      refused: `The steam pipe sizing block's options aren't valid: ${first ? `${first.path.join(".") || "options"}: ${first.message}` : "check inputs"}`,
    };
  }

  const i = parsed.data;
  const r = runSteamPipeSizing(i).detail;
  const mark = typeof request.options?.mark === "string" && request.options.mark.trim() !== "" ? sanitizeSheetText(request.options.mark) : null;
  const regimeText = REGIME_LABEL[r.regime] ?? r.regime;
  const serviceText = SERVICE_LABEL[r.service] ?? r.service;

  const inputs: CalcSheetInput[] = [
    typed("inlet_psig", "Inlet steam pressure", "psi", i.inlet_psig, `${fmt(r.steam.pressurePsia, 3)} psia (${regimeText})`, 2),
    typed("steam_lb_hr", "Steam mass flow rate", "lb/h", round(r.steamLbHr, 2), r.loadSource === "load_mbh" ? `From ${fmt(r.loadMbh, 1)} MBH / h_fg (${fmt(r.steam.latentHeatHfgBtuLb, 2)} Btu/lb)` : `${fmt(r.loadMbh, 1)} MBH equivalent load`, 2),
    typed("specific_volume", "Saturated vapor specific volume v_g", "ft3/lb", round(r.steam.specificVolumeVgFt3Lb, 4), `IAPWS-95 at T_sat = ${fmt(r.steam.saturationTempF, 2)} degF`, 4),
    typed("internal_id", `Supply pipe ID (${r.supply.nominalPipeLabel} ${r.schedule.toUpperCase()})`, "in", r.supply.internalDiameterIn, `ASME B36.10M ${r.mode === "auto_size" ? "auto-selected" : "checked"}`, 3),
    typed("equiv_len", "Total equivalent length", "ft", round(r.totalEquivLengthFt, 1), r.fittingsPct > 0 ? `${fmt(r.baseEquivLengthFt, 1)} ft + ${fmt(r.fittingsPct, 0)}% fittings` : "Given equivalent length", 1),
    typed("max_vel", "Allowable steam velocity", "ft/min", r.maxVelocityFpm, `ASHRAE Ch. 22 (${serviceText}, ${regimeText})`, 0),
    typed("max_dp", "Allowable friction rate", "psi/100ft", r.maxDpPsiPer100Ft, `ASHRAE Ch. 22 (${regimeText})`, 4),
    typed("dp_100", "Babcock pressure drop rate", "psi/100ft", round(r.supply.dpBabcockPsiPer100Ft, 4), `Darcy-Weisbach cross-check: ${fmt(r.supply.dpDarcyPsiPer100Ft, 4)} psi/100ft`, 4),
  ];

  const steps: CalcSheetStep[] = [
    {
      key: "steam_velocity_fpm",
      label: "Steam velocity V = 3.0558 * m_dot * v_g / d_i^2",
      formula: "3.0557749 * {steam_lb_hr} * {specific_volume} / ({internal_id} * {internal_id})",
      unit: "ft/min",
    },
    {
      key: "velocity_util",
      label: "Velocity utilization V / V_max",
      formula: "{steam_velocity_fpm} / {max_vel}",
      unit: "1",
    },
    {
      key: "dp_util",
      label: "Pressure drop rate utilization dP_100 / dP_max",
      formula: "{dp_100} / {max_dp}",
      unit: "1",
    },
    {
      key: "total_dp_psi",
      label: "Total run pressure drop dP_100 * (L_eq / 100)",
      formula: "{dp_100} * {equiv_len} / 100",
      unit: "psi",
    },
    {
      key: "outlet_psig",
      label: "Outlet gauge pressure P_in - dP_total",
      formula: "{inlet_psig} - {total_dp_psi}",
      unit: "psi",
    },
  ];

  const sections: NonNullable<CalcSheetSpec["sections"]>[number][] = [
    {
      title: "Saturated Steam Properties (IAPWS-95)",
      headers: ["Inlet (psig)", "Inlet (psia)", "T_sat (degF)", "v_g (ft3/lb)", "h_f (Btu/lb)", "h_fg (Btu/lb)", "Flow (cfm)"],
      rows: [
        [
          fmt(i.inlet_psig, 1),
          fmt(r.steam.pressurePsia, 3),
          fmt(r.steam.saturationTempF, 2),
          fmt(r.steam.specificVolumeVgFt3Lb, 4),
          fmt(r.steam.enthalpyLiquidHfBtuLb, 2),
          fmt(r.steam.latentHeatHfgBtuLb, 2),
          fmt(r.steamVolumetricFlowCfm, 1),
        ],
      ],
    },
    {
      title: "Steam Supply Pipe Sizing (ASHRAE Ch. 22 & ASME B36.10M)",
      headers: ["Nominal", "Sch", "ID (in)", "V (fpm)", "V_max", "Babcock dP/100", "Darcy dP/100", "Total dP", "P_out (psig)", "Status"],
      rows: [
        [
          sanitizeSheetText(r.supply.nominalPipeLabel),
          r.schedule.toUpperCase(),
          fmt(r.supply.internalDiameterIn, 3),
          fmt(r.supply.velocityFpm, 1),
          fmt(r.maxVelocityFpm, 0),
          fmt(r.supply.dpBabcockPsiPer100Ft, 4),
          fmt(r.supply.dpDarcyPsiPer100Ft, 4),
          fmt(r.supply.totalDpPsi, 3),
          fmt(r.supply.outletPsig, 2),
          r.supply.passes ? "PASS" : "FAIL",
        ],
      ],
    },
  ];

  if (r.flash || r.condensateReturn) {
    const ret = r.condensateReturn;
    const fl = r.flash;
    sections.push({
      title: "Flash Steam & Condensate Return Summary",
      headers: ["Return Type", "Down P (psig)", "Flash (%)", "Flash (cfm)", "Liquid (gpm)", "Pipe", "ID (in)", "Check Metric", "Status"],
      rows: [
        [
          ret ? (RETURN_LABEL[ret.returnType] ?? ret.returnType) : "flash only",
          fl ? fmt(fl.downstreamPsig, 1) : "—",
          fl ? fmt(fl.flashFractionPct, 2) : "—",
          fl ? fmt(fl.flashSteamCfm, 1) : "—",
          fl ? fmt(fl.liquidCondensateGpm, 2) : ret ? fmt(ret.condensateGpm, 2) : "—",
          ret ? sanitizeSheetText(`${ret.nominalPipeLabel} ${ret.schedule.toUpperCase()}`) : "—",
          ret ? fmt(ret.internalDiameterIn, 3) : "—",
          ret
            ? ret.returnType === "pumped_condensate"
              ? `${fmt(ret.liquidVelocityFps ?? 0, 2)} ft/s / ${fmt(ret.dpPsiPer100Ft ?? 0, 3)} psi/100ft`
              : `${fmt(ret.condensateMassLbHr, 0)} / ${ret.tableCapacityLbHr ?? "N/A"} lb/h${ret.flashVelocityFpm !== null ? `, V_fl ${fmt(ret.flashVelocityFpm, 0)} fpm` : ""}`
            : "—",
          ret ? (ret.passes ? "PASS" : "FAIL") : "INFO",
        ],
      ],
    });
  }

  return {
    template: STEAM_PIPE_SIZING_SHEET_ID,
    title: sanitizeSheetText(`Saturated steam & condensate pipe sizing (ASHRAE Ch. 22)${mark ? ` — ${mark}` : ""}`),
    inputs,
    lookups: [],
    steps,
    checks: [],
    citations: [
      {
        section: "ASHRAE Handbook—Fundamentals Ch. 22",
        edition: "SI / IP",
        note: "Babcock/Unwin steam pressure drop, Table 16 velocity limits, and gravity/pumped condensate return sizing",
      },
      {
        section: "ASME B36.10M",
        note: `Carbon steel pipe dimensions (${r.supply.nominalPipeLabel} ${r.schedule.toUpperCase()} ID = ${fmt(r.supply.internalDiameterIn, 3)} in.)`,
      },
      {
        section: "IAPWS-95 / ASME Steam Tables",
        note: `Saturated steam at ${fmt(i.inlet_psig, 1)} psig: T_sat = ${fmt(r.steam.saturationTempF, 2)} degF, h_fg = ${fmt(r.steam.latentHeatHfgBtuLb, 2)} Btu/lb`,
      },
      {
        section: "Summary",
        note: r.passes
          ? `PASS — ${r.supply.nominalPipeLabel} ${r.schedule.toUpperCase()} supply (${fmt(r.supply.velocityFpm, 0)} fpm, ${fmt(r.supply.dpBabcockPsiPer100Ft, 4)} psi/100ft)${r.condensateReturn ? `; ${r.condensateReturn.nominalPipeLabel} ${r.condensateReturn.schedule.toUpperCase()} return` : ""}`
          : "FAIL — one or more velocity, pressure drop, outlet pressure, or condensate return limits exceeded",
      },
      {
        section: "Not checked here",
        note: "Thermal expansion loops, drip legs and trap selection, startup warm-up condensate loads, ASME B31.1/B31.9 stress, and pipe insulation",
      },
    ],
    sections,
    result: { key: "outlet_psig", label: "Outlet gauge pressure (psig)" },
  };
}

export const STEAM_PIPE_SIZING_SHEET: CalcSheetTemplateRow = {
  id: STEAM_PIPE_SIZING_SHEET_ID,
  label: "Saturated steam & condensate pipe sizing (ASHRAE Ch. 22)",
  discipline: "mechanical",
  build: (_model, request) => steamPipeSheetSpec(request),
  additionalReads: () => () => false,
};
