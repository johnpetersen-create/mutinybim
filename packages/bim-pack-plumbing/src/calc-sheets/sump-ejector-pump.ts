// SPDX-License-Identifier: Apache-2.0
import { optionPieces, readOptionPieces, type CalcSheetBuildRequest, type CalcSheetInput, type CalcSheetSpec, type CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import { round } from "@permitzip/bim-calc";
import {
  SUMP_EJECTOR_PUMP_SHEET_ID,
  SumpEjectorInputError,
  runSumpEjectorPump,
  sumpEjectorPumpInputSchema,
  type SumpEjectorPumpInput,
} from "../calc/plumbing/sump-ejector-pump";

export { SUMP_EJECTOR_PUMP_SHEET_ID };

const OPTION_PREFIX = "se";
const KNOWN_EXTRA_KEYS = new Set(["mark", "useBuiltinFallback"]);

/**
 * Encodes a validated `SumpEjectorPumpInput` into chunked flat calc-block
 * options (`se0`, `se1`, ..., each <= 400 chars) plus optional `mark`.
 */
export function sumpEjectorPumpSheetOptions(
  input: SumpEjectorPumpInput,
  extra: { readonly mark?: string } = {},
): Readonly<Record<string, string>> {
  const parsed = sumpEjectorPumpInputSchema.parse(input);
  const out: Record<string, string> = optionPieces(OPTION_PREFIX, JSON.stringify(parsed));
  if (extra.mark !== undefined && extra.mark.trim().length > 0) {
    out.mark = extra.mark.trim();
  }
  return out;
}

/** Decodes chunked calc-block options back to a validated `SumpEjectorPumpInput`. Refuses unknown keys or corrupted JSON. */
export function sumpEjectorPumpInputFromOptions(
  options: Readonly<Record<string, unknown>> | undefined,
): { readonly input: SumpEjectorPumpInput; readonly mark?: string } | { readonly refused: string } {
  const opts = options ?? {};
  const unknown = Object.keys(opts)
    .filter((k) => !KNOWN_EXTRA_KEYS.has(k) && !/^se\d+$/.test(k))
    .sort();
  if (unknown.length > 0) {
    return {
      refused: `Sump / sewage ejector block does not accept option(s): ${unknown.join(", ")}. Build options with plumbing.sumpEjectorPumpBlock or sumpEjectorPumpSheetOptions.`,
    };
  }
  const encoded = readOptionPieces(opts, OPTION_PREFIX);
  if (encoded === null) {
    return {
      refused: "Sump / sewage ejector block has no input payload (se0..). Place it with plumbing.sumpEjectorPumpBlock or supply sumpEjectorPumpSheetOptions(input).",
    };
  }
  if (typeof encoded !== "string") return encoded;
  let raw: unknown;
  try {
    raw = JSON.parse(encoded);
  } catch {
    return { refused: "Sump / sewage ejector block payload (se0..) is not valid JSON." };
  }
  const parsed = sumpEjectorPumpInputSchema.safeParse(raw);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      refused: `Sump / sewage ejector block inputs are invalid: ${first ? `${first.path.join(".") || "inputs"}: ${first.message}` : "check inputs"}`,
    };
  }
  const mark = typeof opts.mark === "string" && opts.mark.trim().length > 0 ? opts.mark.trim() : undefined;
  return { input: parsed.data, ...(mark !== undefined ? { mark } : {}) };
}

function fmt(n: number, digits = 2): string {
  return round(n, digits).toFixed(digits);
}

/**
 * Builds the live `plumbing.sump_ejector_pump` calculation sheet block:
 * - Design Basis inputs (inflow, pump capacity, velocity, TDH, motor HP, basin volume, cycling)
 * - Hydraulics & Motor Selection table
 * - Basin Geometry & Cycle-Time Analysis table (both simplex & duplex alternating documented)
 * - IPC 2021 §712 & ASPE Vol. 2 Compliance Checks table
 */
export function sumpEjectorPumpSheetSpec(request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const decoded = sumpEjectorPumpInputFromOptions(request.options);
  if ("refused" in decoded) return decoded;

  let detail: ReturnType<typeof runSumpEjectorPump>["detail"];
  try {
    detail = runSumpEjectorPump(decoded.input).detail;
  } catch (err) {
    if (err instanceof SumpEjectorInputError) return { refused: err.message };
    throw err;
  }

  const { inflow, hydraulics: hyd, power, basin, checks } = detail;
  const serviceLabel = detail.serviceType === "sewage_ejector" ? "Sanitary Sewage Ejector" : "Clear-Water Sump";

  const typed = (key: string, label: string, unit: string, value: number, basis: string, digits = 2): CalcSheetInput => ({
    key,
    label,
    unit,
    bind: { from: "typed", value },
    basis,
    maximumFractionDigits: digits,
  });

  const inputs: CalcSheetInput[] = [
    typed("peak_inflow", "Peak basin inflow", "gpm", round(inflow.peakInflowGpm, 2), `${serviceLabel}; ${inflow.basis}`, 2),
    typed("pump_flow", "Pump design capacity (each)", "gpm", round(hyd.pumpDesignGpm, 2), `${detail.pumpArrangement} (${hyd.pumpAutoSized ? "auto-sized" : "entered"})`, 2),
    typed(
      "discharge_vel",
      "Discharge pipe velocity",
      "ft/s",
      round(hyd.dischargeVelocityFps, 2),
      `${hyd.dischargePipeIn}" ${hyd.dischargeMaterialLabel} (ID ${hyd.insideDiameterIn}", C=${hyd.hazenC})`,
      2,
    ),
    typed("static_lift", "Static lift", "ft", round(hyd.staticLiftFt, 2), "Pump-off level to discharge high point", 2),
    typed("friction_loss", "Pipe friction loss", "ft", round(hyd.frictionLossFt, 2), `Hazen-Williams over ${fmt(hyd.dischargeLengthFt, 1)} ft (${fmt(hyd.frictionLossPer100Ft, 2)} ft/100 ft)`, 2),
    typed("minor_loss", "Minor fitting & valve loss", "ft", round(hyd.minorLossFt, 2), `K_total = ${fmt(hyd.minorLossKTotal, 2)} (check + isolation + elbows + exit)`, 2),
    typed("motor_hp", "Selected NEMA motor", "hp", power.motorHp, `BHP=${fmt(power.hydraulicBhp, 2)} hp (eff=${fmt(power.pumpEfficiency * 100, 0)}%), duty=${fmt(power.electricalKw, 2)} kW`, 2),
    typed("work_vol", "Basin working volume", "gal", round(basin.workingVolumeGal, 1), `${fmt(basin.pitDiameterIn, 0)}" dia x ${fmt(basin.drawdownDepthFt, 2)} ft drawdown; total depth ${fmt(basin.totalPitDepthFt, 2)} ft`, 1),
    typed(
      "starts_hr",
      `Worst-case starts/hr (${detail.pumpArrangement})`,
      "1",
      round(basin.worstCaseStartsPerHr, 2),
      `Limit <= ${basin.maxStartsPerHour}/hr; min run time ${fmt(basin.minRunTimeMin, 2)} min; detention ${fmt(basin.detentionMin, 1)} min`,
      2,
    ),
  ];

  const hydraulicsRows: readonly (readonly string[])[] = [
    ["Service / Arrangement", `${serviceLabel} — ${detail.pumpArrangement.toUpperCase()}`],
    ["Peak / Average Inflow", `${fmt(inflow.peakInflowGpm, 2)} gpm peak / ${fmt(inflow.averageInflowGpm, 2)} gpm avg`],
    ["Pump Capacity (Each)", `${fmt(hyd.pumpDesignGpm, 2)} gpm @ ${fmt(hyd.tdhFt, 2)} ft TDH`],
    ["Discharge Riser", `${hyd.dischargePipeIn}" ${hyd.dischargeMaterialLabel} (ID ${hyd.insideDiameterIn}", C=${hyd.hazenC})`],
    ["Discharge Velocity", `${fmt(hyd.dischargeVelocityFps, 2)} fps (${hyd.velocityMinFps !== null ? `min ${hyd.velocityMinFps.toFixed(1)} fps, ` : ""}max ${hyd.velocityMaxFps.toFixed(1)} fps)`],
    ["Head Breakdown", `Static ${fmt(hyd.staticLiftFt, 2)} + Friction ${fmt(hyd.frictionLossFt, 2)} + Minor ${fmt(hyd.minorLossFt, 2)} = ${fmt(hyd.tdhFt, 2)} ft`],
    ["Power & NEMA Motor", `WHP ${fmt(power.waterHp, 2)}; BHP ${fmt(power.hydraulicBhp, 2)} -> ${power.motorHp} HP NEMA (${fmt(power.electricalKw, 2)} kW duty)`],
  ];

  const basinRows: readonly (readonly string[])[] = [
    ["Pit Size & Area", `${fmt(basin.pitDiameterIn, 0)}" dia (${fmt(basin.pitAreaSqft, 2)} ft2) x ${fmt(basin.totalPitDepthFt, 2)} ft deep (${fmt(basin.totalPitDepthIn, 0)}")`],
    ["Elevations Below Rim", `Inlet ${fmt(basin.inletInvertBelowRimFt, 2)} ft; Pump-On ${fmt(basin.pumpOnBelowRimFt, 2)} ft; Pump-Off ${fmt(basin.pumpOffBelowRimFt, 2)} ft`],
    ["Working Volume", `${fmt(basin.workingVolumeGal, 1)} gal (${fmt(basin.drawdownDepthFt, 2)} ft drawdown; ${fmt(basin.bottomDeadDepthFt, 2)} ft dead depth)`],
    ["Min Volume Required", `Simplex ${fmt(basin.minWorkingVolumeSimplexGal, 1)} gal; Duplex alt. ${fmt(basin.minWorkingVolumeDuplexGal, 1)} gal (limit ${basin.maxStartsPerHour} starts/hr)`],
    ["Worst-Case Cycle Time", `Simplex ${fmt(basin.minCycleTimeSimplexMin, 2)} min (${fmt(basin.worstCaseStartsSimplexPerHr, 2)}/hr); Duplex ${fmt(basin.minCycleTimeDuplexMin, 2)} min (${fmt(basin.worstCaseStartsDuplexPerHr, 2)}/hr)`],
    ["Run Time & Detention", `Min run ${fmt(basin.minRunTimeMin, 2)} min (req >= 1.0 min); Avg-inflow detention ${fmt(basin.detentionMin, 1)} min`],
  ];

  const complianceRows = checks.map((c) => [c.label, c.citation, c.required, c.actual, c.status]);

  const sections = [
    {
      title: "Pump Hydraulics & Motor Selection",
      headers: ["Parameter", "Value"],
      rows: hydraulicsRows,
    },
    {
      title: "Basin Geometry, Detention & Cycle-Time Analysis",
      headers: ["Parameter", "Value"],
      rows: basinRows,
    },
    {
      title: "IPC 2021 §712 & ASPE Vol. 2 Compliance Checks",
      headers: ["Check", "Citation", "Required", "Actual", "Status"],
      rows: complianceRows,
    },
  ];

  return {
    template: SUMP_EJECTOR_PUMP_SHEET_ID,
    title: `IPC §712 Sump & Sewage Ejector Sizing${decoded.mark ? ` - ${decoded.mark}` : ""} (${detail.status})`,
    inputs,
    lookups: [],
    steps: [
      { key: "tdh_ft", label: "Total dynamic head (static + friction + minor)", formula: "{static_lift} + {friction_loss} + {minor_loss}", unit: "ft" },
    ],
    checks: [],
    citations: [
      { section: "IPC §712.2 & §712.3", edition: "2021", note: "Discharge check/isolation valves, min 18\"x24\" pit, gas-tight cover, vent, min discharge pipe size" },
      { section: "IPC §712.4.2", edition: "2021", note: "Ejector capacity/head, 2\" solids handling, high-water alarm, commercial duplex recommendation" },
      { section: "ASPE Vol. 2 / HI", note: "Scouring velocity >= 2.0 fps (sewage), <= 8.0 fps max, cycle-time V_min and >= 1.0 min run time" },
      { section: "ASME A17.1 §2.2.2.5", edition: "2022", note: "Elevator pit sump capacity of 50 gpm (3,000 gph) per elevator where applicable" },
    ],
    sections,
    result: { key: "tdh_ft", label: `Total dynamic head (${detail.status}) [ft]` },
  };
}

export const SUMP_EJECTOR_PUMP_TEMPLATE: CalcSheetTemplateRow = {
  id: SUMP_EJECTOR_PUMP_SHEET_ID,
  label: "IPC §712 sump & sewage ejector sizing",
  discipline: "plumbing",
  build: (_model, request) => sumpEjectorPumpSheetSpec(request),
  additionalReads: () => () => false,
};
