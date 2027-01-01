// SPDX-License-Identifier: Apache-2.0
import type { CalcSheetBuildRequest, CalcSheetInput, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import { round } from "@permitzip/bim-calc";
import { HYDRONIC_GLYCOL_SHEET_ID } from "./id";
import {
  HYDRONIC_GLYCOL_INPUTS_NOTE,
  HYDRONIC_GLYCOL_SCOPE_NOTE,
  hydronicGlycolInputSchema,
  runHydronicGlycolDerating,
  type HydronicGlycolInput,
} from "./engine";

/**
 * `mech.hydronic_glycol_derating` as a live calculation block on a sheet
 * (ASHRAE Fundamentals Ch. 31 & Systems Ch. 13/23). All options are flat
 * scalars so sheet blocks store exact, deterministic parameters.
 */

const NUMBER_KEYS = [
  "concentration_pct",
  "mean_fluid_temp_f",
  "load_btuh",
  "load_mbh",
  "delta_t_f",
  "base_water_head_ft",
  "pump_efficiency",
  "min_ambient_f",
  "safety_margin_f",
  "cold_start_temp_f",
  "system_volume_gal",
] as const;

const STRING_KEYS = [
  "mark",
  "glycol_type",
  "concentration_basis",
  "protection_mode",
  "application",
] as const;

const KNOWN = new Set<string>([...NUMBER_KEYS, ...STRING_KEYS, "useBuiltinFallback"]);

const fmt = (v: number, places = 2): string =>
  round(v, places).toLocaleString("en-US", {
    minimumFractionDigits: places,
    maximumFractionDigits: places,
  });

/** Clean printable sheet cell text (no pipe characters or non-ASCII symbols that font metrics drop). */
const text = (s: string): string =>
  s
    .replace(/\|/g, "/")
    .replace(/≥/g, ">=")
    .replace(/≤/g, "<=")
    .replace(/°/g, " deg ")
    .replace(/·/g, "*")
    .replace(/×/g, "x")
    .replace(/Δ/g, "d")
    .replace(/—/g, "-")
    .replace(/–/g, "-")
    .replace(/\s+/g, " ")
    .trim();

export function hydronicGlycolSheetOptions(
  input: HydronicGlycolInput,
): { readonly options: Record<string, string | number> } | { readonly refused: string } {
  const parsed = hydronicGlycolInputSchema.safeParse(input);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      refused: `The hydronic glycol block's inputs aren't valid: ${first ? `${first.path.join(".") || "inputs"}: ${first.message}` : "check them"}`,
    };
  }
  const i = parsed.data;
  const options: Record<string, string | number> = {
    glycol_type: i.glycol_type,
    concentration_pct: i.concentration_pct,
    concentration_basis: i.concentration_basis,
    mean_fluid_temp_f: i.mean_fluid_temp_f,
    delta_t_f: i.delta_t_f,
    pump_efficiency: i.pump_efficiency,
    safety_margin_f: i.safety_margin_f,
    protection_mode: i.protection_mode,
    application: i.application,
  };
  if (i.mark !== undefined) options.mark = i.mark;
  if (i.load_btuh !== undefined) options.load_btuh = i.load_btuh;
  else if (i.load_mbh !== undefined) options.load_mbh = i.load_mbh;
  if (i.base_water_head_ft !== undefined) options.base_water_head_ft = i.base_water_head_ft;
  if (i.min_ambient_f !== undefined) options.min_ambient_f = i.min_ambient_f;
  if (i.cold_start_temp_f !== undefined) options.cold_start_temp_f = i.cold_start_temp_f;
  if (i.system_volume_gal !== undefined) options.system_volume_gal = i.system_volume_gal;
  return { options };
}

export function hydronicGlycolInputsFromOptions(
  options: Readonly<Record<string, unknown>> | undefined,
): { readonly inputs: Record<string, unknown> } | { readonly refused: string } {
  const opts = options ?? {};
  const unknown = Object.keys(opts)
    .filter((k) => !KNOWN.has(k))
    .sort();
  if (unknown.length > 0) {
    return {
      refused: `The hydronic glycol block doesn't take ${unknown.join(", ")}: give glycol_type, concentration_pct, mean_fluid_temp_f, load_btuh or load_mbh, delta_t_f, and optional concentration_basis, base_water_head_ft, pump_efficiency, min_ambient_f, safety_margin_f, protection_mode, cold_start_temp_f, system_volume_gal, application, mark`,
    };
  }
  const inputs: Record<string, unknown> = {};
  for (const key of STRING_KEYS) {
    if (opts[key] !== undefined) inputs[key] = opts[key];
  }
  for (const key of NUMBER_KEYS) {
    if (opts[key] !== undefined) inputs[key] = opts[key];
  }
  return { inputs };
}

export function hydronicGlycolSheetSpec(
  request: CalcSheetBuildRequest,
): CalcSheetSpec | { readonly refused: string } {
  const read = hydronicGlycolInputsFromOptions(request.options);
  if ("refused" in read) return read;
  const parsed = hydronicGlycolInputSchema.safeParse(read.inputs);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      refused: `The hydronic glycol block's options aren't complete: ${first ? `${first.path.join(".") || "options"}: ${first.message}` : "check them"}`,
    };
  }
  const { detail: r } = runHydronicGlycolDerating(parsed.data);
  const mark =
    typeof request.options?.mark === "string" && request.options.mark.trim()
      ? request.options.mark.trim()
      : r.mark;

  const typed = (
    key: string,
    label: string,
    unit: string,
    value: number,
    basis: string,
    maximumFractionDigits = 4,
  ): CalcSheetInput => ({
    key,
    label: text(label),
    unit,
    bind: { from: "typed", value },
    basis: text(basis),
    maximumFractionDigits,
  });

  const fluidLabel = `${fmt(r.concentrationVolPct, 1)}% vol (${fmt(r.concentrationWtPct, 1)}% wt) ${r.glycolType} glycol`;
  const appLabel = r.application.replace(/_/g, " ");

  const inputs: CalcSheetInput[] = [
    typed("conc_vol", "Glycol concentration (vol)", "%", round(r.concentrationVolPct, 2), `${fluidLabel}; ${appLabel}`, 2),
    typed("temp_f", "Mean fluid temperature", "degF", round(r.meanFluidTempF, 1), `Freeze ${fmt(r.freezePointF, 1)} F / Burst ${fmt(r.burstPointF, 1)} F`, 1),
    typed("load_mbh", "Design thermal load", "MBH", round(r.loadMbh, 1), `${fmt(r.loadBtuh, 0)} Btu/h at dT = ${fmt(r.deltaTF, 1)} F`, 1),
    typed("sg", "Specific gravity SG", "1", round(r.sg, 4), `vs 60 F water (ASHRAE Ch. 31)`, 4),
    typed("cp", "Specific heat cp, Btu/(lb*F)", "1", round(r.cpBtuLbF, 4), `Glycol factor C = ${fmt(r.glycolFluidFactor, 2)} vs 500 water`, 4),
    typed("nu", "Kinematic viscosity nu, cSt", "1", round(r.nuCst, 3), `mu = ${fmt(r.muCp, 3)} cP; water ref ${fmt(r.waterRefNuCst, 3)} cSt at ${fmt(r.waterRefTempF, 0)} F`, 3),
    typed("gpm_w", "Water baseline flow", "gpm", round(r.gpmWater, 2), "Q / (500 * dT)", 2),
    typed("flow_r", "Flow multiplier", "1", round(r.flowRatio, 4), `GPM_glycol = ${fmt(r.gpmGlycol, 2)} gpm`, 4),
    typed("head_f", "Hydraulic head factor", "1", round(r.headFactor, 4), r.baseWaterHeadFt !== null && r.glycolHeadFt !== null ? `${fmt(r.baseWaterHeadFt, 1)} ft water -> ${fmt(r.glycolHeadFt, 2)} ft glycol` : "Blasius (flow_r^1.85)*(nu_g/nu_w)^0.15", 4),
    typed("eta_c", "ANSI/HI pump eta factor", "1", round(r.etaCorrection, 4), `eta ${fmt(r.pumpEfficiencyWater, 3)} -> ${fmt(r.pumpEfficiencyGlycol, 3)}`, 4),
  ];

  const fluidRows: string[][] = [
    ["Freeze / burst protection", `${fmt(r.freezePointF, 1)} F freeze / ${fmt(r.burstPointF, 1)} F burst`, r.minAmbientF !== null ? `Min ambient ${fmt(r.minAmbientF, 1)} F (margin ${fmt(r.safetyMarginF, 1)} F)` : "No min ambient given", r.freezeCheckStatus.toUpperCase()],
    ["Specific gravity & cp", `SG ${fmt(r.sg, 4)}, cp ${fmt(r.cpBtuLbF, 4)}`, `C_glycol = ${fmt(r.glycolFluidFactor, 2)} vs 500.0 water`, `${fmt((r.flowRatio - 1) * 100, 1)}% flow`],
    ["Viscosity & conductivity", `mu ${fmt(r.muCp, 3)} cP, nu ${fmt(r.nuCst, 3)} cSt`, `k = ${fmt(r.kBtuHrFtF, 4)} Btu/(hr*ft*F), Pr = ${fmt(r.prandtl, 2)}`, r.lowInhibitorWarning ? "LOW INHIBITOR" : r.highConcentrationWarning ? "HIGH CONC" : "OK"],
  ];

  const hydronicRows: string[][] = [
    ["Flow rate (water -> glycol)", `${fmt(r.gpmWater, 2)} -> ${fmt(r.gpmGlycol, 2)} gpm`, `Flow ratio x${fmt(r.flowRatio, 4)}`, `${fmt(r.deltaTF, 1)} F dT`],
    ["Coil capacity (fixed GPM)", `Factor ${fmt(r.coilCapacityFactor, 4)} (-${fmt(r.coilCapacityDeratePct, 1)}%)`, `Effective ${fmt(r.effectiveCoilCapacityBtuh / 1000, 1)} MBH (oversize x${fmt(r.requiredCoilOversizeFactor, 3)})`, `h_g/h_w ${fmt(r.tubesideHeatTransferRatio, 3)}`],
    ["Hydraulic head correction", r.baseWaterHeadFt !== null && r.glycolHeadFt !== null ? `${fmt(r.baseWaterHeadFt, 1)} -> ${fmt(r.glycolHeadFt, 2)} ft` : "Head not entered", `Head factor x${fmt(r.headFactor, 4)}`, `C_eta ${fmt(r.etaCorrection, 4)}`],
    ["Pump brake horsepower", r.bhpWater !== null && r.bhpGlycol !== null ? `${fmt(r.bhpWater, 3)} -> ${fmt(r.bhpGlycol, 3)} hp` : `Multiplier x${fmt(r.bhpRatio, 4)}`, `+${fmt(r.bhpIncreasePct, 1)}% power vs water`, `eta ${fmt(r.pumpEfficiencyGlycol, 3)}`],
  ];

  if (r.coldStart) {
    hydronicRows.push([
      `Cold start (${fmt(r.coldStart.tempF, 0)} F)`,
      `mu ${fmt(r.coldStart.muCp, 2)} cP, nu ${fmt(r.coldStart.nuCst, 2)} cSt`,
      `Head x${fmt(r.coldStart.headFactor, 3)}, BHP x${fmt(r.coldStart.bhpRatio, 3)} (+${fmt(r.coldStart.bhpIncreasePct, 1)}%)`,
      r.coldStart.frozen ? "FROZEN" : "LIQUID",
    ]);
  }

  if (r.charge) {
    hydronicRows.push([
      `Loop charge (${fmt(r.charge.systemVolumeGal, 0)} gal)`,
      `${fmt(r.charge.pureGlycolGal, 1)} gal glycol + ${fmt(r.charge.deionizedWaterGal, 1)} gal DI`,
      `${r.charge.drums55Gal} x 55-gal drums (${fmt(r.charge.drums55GalExact, 2)} exact)`,
      `Exp x${fmt(r.charge.expansionFactorVsWater, 2)}`,
    ]);
  }

  const governingRows: string[][] = [
    [
      text(mark ?? "Hydronic Loop"),
      text(fluidLabel),
      `Flow x${fmt(r.flowRatio, 3)} / Head x${fmt(r.headFactor, 3)} / BHP x${fmt(r.bhpRatio, 3)}`,
      r.failedChecks.length > 0
        ? text(`Failed: ${r.failedChecks.join(", ")}`)
        : r.warnings.length > 0
          ? text(`Warnings: ${r.warnings.length}`)
          : "All checks satisfied",
      r.status,
    ],
  ];

  return {
    template: HYDRONIC_GLYCOL_SHEET_ID,
    title: text(`ASHRAE Hydronic Glycol Properties & Derating${mark ? ` - ${mark}` : ""}`),
    inputs,
    lookups: [],
    steps: [
      { key: "c_glycol", label: "Glycol fluid factor C = 500.4 * SG * cp [Btu/(hr*GPM*F)]", formula: "500.4 * {sg} * {cp}", unit: "1" },
      { key: "gpm_glycol", label: "Required glycol flow GPM_g = GPM_w * flow_ratio", formula: "{gpm_w} * {flow_r}", unit: "gpm" },
      { key: "bhp_ratio", label: "Pump BHP multiplier = flow_r * head_f * SG / C_eta", formula: "{flow_r} * {head_f} * {sg} / {eta_c}", unit: "1" },
    ],
    checks: [],
    citations: [
      { section: "ASHRAE Fundamentals Ch. 31", note: text("Secondary coolants/brines: SG, cp, dynamic/kinematic viscosity, thermal conductivity, freeze & burst points") },
      { section: "ASHRAE Systems Ch. 13 & Ch. 23", note: text("Hydronic fluid factor, coil tubeside derating, Blasius hydraulic head correction, and ANSI/HI 9.6.7 pump viscosity derating") },
      { section: "Basis", note: text(HYDRONIC_GLYCOL_INPUTS_NOTE) },
      { section: "Not checked here", note: text(HYDRONIC_GLYCOL_SCOPE_NOTE) },
    ],
    sections: [
      {
        title: "Fluid Properties & Freeze / Burst Protection (ASHRAE Ch. 31)",
        headers: ["Property / Check", "Value", "Reference / Limit", "Status / Note"],
        rows: fluidRows.map((row) => row.map(text)),
      },
      {
        title: "Flow, Coil Derating, Hydraulic Head & Pump BHP (ASHRAE Ch. 13/23)",
        headers: ["Parameter", "Result", "Multiplier / Capacity", "Note"],
        rows: hydronicRows.map((row) => row.map(text)),
      },
      {
        title: "Governing Loop Status",
        headers: ["Loop", "Fluid", "Multipliers", "Summary", "Status"],
        rows: governingRows.map((row) => row.map(text)),
      },
    ],
    result: { key: "bhp_ratio", label: `Governing status: ${r.status} (Pump BHP Multiplier)` },
  };
}

export const HYDRONIC_GLYCOL_SHEET: CalcSheetTemplateRow = {
  id: HYDRONIC_GLYCOL_SHEET_ID,
  label: "ASHRAE hydronic glycol properties, coil derating & pump head/BHP",
  discipline: "mechanical",
  build: (_model, request) => hydronicGlycolSheetSpec(request),
  additionalReads: () => () => false,
};
