// SPDX-License-Identifier: Apache-2.0
import { lengthText, unitSystemOf, type ModelState } from "@permitzip/bim-kernel";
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
import { CONDENSATION_RISK_SHEET_ID } from "./condensation-risk-id";
import {
  condensationRiskInputSchema,
  solveCondensationRisk,
  type CondensationRiskInput,
} from "./condensation-risk";

/**
 * Live calculation sheet block for `mech.condensation_risk` (ISO 13788 /
 * ASHRAE Fundamentals Ch. 25 Glaser interstitial condensation & dew-point
 * profile), contributed to `CALC_SHEET_POINT`.
 *
 * Reads nothing from the model: its flat options carry boundary conditions and
 * `layers_json` (or chunked `layers_json_0`, ... via kernel `optionPieces`).
 * Validates and solves through the exact same schema and solver as `CALC_POINT`
 * so script and sheet outputs cannot diverge.
 */

export const CONDENSATION_RISK_SCALAR_KEYS = [
  "interior_temp_c",
  "interior_rh_pct",
  "exterior_temp_c",
  "exterior_rh_pct",
  "r_si_m2k_w",
  "r_se_m2k_w",
  "sd_si_m",
  "sd_se_m",
  "condensation_duration_hours",
  "assembly_name",
  "basis",
] as const;

const KNOWN_OPTIONS = new Set<string>([
  ...CONDENSATION_RISK_SCALAR_KEYS,
  "layers_json",
  "mark",
  "useBuiltinFallback",
]);

function roundTo(v: number, digits: number): number {
  const k = 10 ** digits;
  return Math.round(v * k) / k;
}

function fmt(v: number, digits = 2): string {
  return roundTo(v, digits).toLocaleString("en-US", { maximumFractionDigits: digits });
}

function cleanText(s: string): string {
  return s.replace(/\s+/g, " ").replace(/\|/g, "/").trim();
}

/**
 * Build flat `CalcBlockSpec` options for `mech.condensation_risk`, chunking
 * `layers_json` when longer than `CALC_OPTION_LENGTH`.
 */
export function condensationRiskSheetOptions(
  inputs: CondensationRiskInput,
  mark?: string,
): Record<string, string | number> {
  const out: Record<string, string | number> = {
    interior_temp_c: inputs.interior_temp_c,
    interior_rh_pct: inputs.interior_rh_pct,
    exterior_temp_c: inputs.exterior_temp_c,
    exterior_rh_pct: inputs.exterior_rh_pct,
    ...(inputs.r_si_m2k_w !== undefined ? { r_si_m2k_w: inputs.r_si_m2k_w } : {}),
    ...(inputs.r_se_m2k_w !== undefined ? { r_se_m2k_w: inputs.r_se_m2k_w } : {}),
    ...(inputs.sd_si_m !== undefined ? { sd_si_m: inputs.sd_si_m } : {}),
    ...(inputs.sd_se_m !== undefined ? { sd_se_m: inputs.sd_se_m } : {}),
    ...(inputs.condensation_duration_hours !== undefined
      ? { condensation_duration_hours: inputs.condensation_duration_hours }
      : {}),
    ...(inputs.assembly_name !== undefined ? { assembly_name: inputs.assembly_name } : {}),
    ...(inputs.basis !== undefined ? { basis: inputs.basis } : {}),
    ...(mark !== undefined ? { mark } : {}),
  };
  const encoded = JSON.stringify(inputs.layers);
  if (encoded.length <= CALC_OPTION_LENGTH) out.layers_json = encoded;
  else Object.assign(out, optionPieces("layers_json_", encoded));
  return out;
}

/**
 * Parse flat sheet options back into the `mech.condensation_risk` input shape.
 * Unknown or conflicting options are refused, never silently dropped.
 */
export function condensationRiskInputsFromOptions(
  options: Readonly<Record<string, unknown>> | undefined,
): { readonly inputs: Record<string, unknown> } | { readonly refused: string } {
  const opts = options ?? {};
  const unknown = Object.keys(opts)
    .filter((k) => !KNOWN_OPTIONS.has(k) && !/^layers_json_\d+$/.test(k))
    .sort();
  if (unknown.length > 0) {
    return {
      refused: `The condensation risk block doesn't take ${unknown.join(", ")}: give interior_temp_c, interior_rh_pct, exterior_temp_c, exterior_rh_pct, optional surface/duration fields, and layers_json (or layers_json_0, ...).`,
    };
  }
  const pieces = readOptionPieces(opts, "layers_json_");
  if (pieces !== null && typeof pieces === "object" && "refused" in pieces) return pieces;
  if (pieces !== null && opts.layers_json !== undefined) {
    return { refused: "Provide either layers_json or its numbered pieces (layers_json_0, ...), not both." };
  }
  const rawLayers = pieces ?? (typeof opts.layers_json === "string" ? opts.layers_json : null);
  if (rawLayers === null) {
    return { refused: "The condensation risk block requires layers_json (or layers_json_0, ...)." };
  }
  let layers: unknown;
  try {
    layers = JSON.parse(rawLayers);
  } catch {
    return { refused: "The condensation risk block's layers_json is not valid JSON." };
  }
  const inputs: Record<string, unknown> = { layers };
  for (const key of CONDENSATION_RISK_SCALAR_KEYS) {
    if (opts[key] !== undefined) inputs[key] = opts[key];
  }
  return { inputs };
}

function typed(
  key: string,
  label: string,
  unit: string,
  value: number,
  basis: string,
  maximumFractionDigits = 3,
): CalcSheetInput {
  return {
    key,
    label: cleanText(label),
    unit,
    bind: { from: "typed", value },
    basis: cleanText(basis),
    maximumFractionDigits,
  };
}

export function condensationRiskSheetSpec(
  request: CalcSheetBuildRequest,
  model?: ModelState,
): CalcSheetSpec | { readonly refused: string } {
  const read = condensationRiskInputsFromOptions(request.options);
  if ("refused" in read) return read;
  const parsed = condensationRiskInputSchema.safeParse(read.inputs);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      refused: `The condensation risk block's options aren't valid: ${first ? `${first.path.join(".") || "options"}: ${first.message}` : "check inputs"}`,
    };
  }

  const r = solveCondensationRisk(parsed.data).detail;
  const mark = typeof request.options?.mark === "string" && request.options.mark.trim() ? request.options.mark.trim() : null;
  const titleSuffix = mark ?? r.assemblyName;

  const inputs: CalcSheetInput[] = [
    typed("t_i", "Interior dry-bulb temperature T_i", "degC", r.boundary.interiorTempC, `RH ${fmt(r.boundary.interiorRhPct, 1)}% -> p_i = ${fmt(r.boundary.interiorVaporPressurePa, 1)} Pa, T_dp = ${r.boundary.interiorDewPointC !== null ? `${fmt(r.boundary.interiorDewPointC, 2)} °C` : "none"}`, 2),
    typed("t_e", "Exterior dry-bulb temperature T_e", "degC", r.boundary.exteriorTempC, `RH ${fmt(r.boundary.exteriorRhPct, 1)}% -> p_e = ${fmt(r.boundary.exteriorVaporPressurePa, 1)} Pa, T_dp = ${r.boundary.exteriorDewPointC !== null ? `${fmt(r.boundary.exteriorDewPointC, 2)} °C` : "none"}`, 2),
    typed("total_r", "Total thermal resistance R_T", "m2.K/W", r.thermal.totalRM2KW, `R_si = ${fmt(r.boundary.rSiM2KW, 3)}, R_se = ${fmt(r.boundary.rSeM2KW, 3)}, ${r.layers.length} layer(s), ${lengthText(r.thermal.totalThicknessMm, model ? unitSystemOf(model) : "metric")}`, 4),
    typed("total_sd", "Total vapor diffusion thickness S_d", "m", r.vapor.totalSdM, `sd_si = ${fmt(r.boundary.sdSiM, 2)} m, sd_se = ${fmt(r.boundary.sdSeM, 2)} m; drive: ${r.boundary.vaporDriveDirection}`, 3),
    typed("t_si", "Interior surface temperature T_si", "degC", r.surface.interiorSurfaceTempC, `f_Rsi = ${r.surface.temperatureFactorFRsi !== null ? fmt(r.surface.temperatureFactorFRsi, 4) : "n/a (Ti = Te)"}`, 2),
    typed("rh_si", "Interior surface relative humidity", "%", r.surface.interiorSurfaceRhPct, r.surface.surfaceCondensation ? "SURFACE CONDENSATION (>= 100%)" : r.surface.moldRisk ? "MOLD RISK (>= 80% per ISO 13788 5.2)" : "OK (< 80% mold threshold)", 1),
    typed("cond_rate", "Total interstitial condensation flux", "g/(m2.day)", r.vapor.totalCondensationRateGM2Day, r.vapor.interstitialCondensation ? `${r.condensationPlanes.length} active condensation plane(s)` : "No interstitial condensation (p < p_sat everywhere)", 3),
  ];

  const steps: CalcSheetStep[] = [
    { key: "u_value", label: "Overall thermal transmittance U = 1 / R_T", formula: "1 / {total_r}", unit: "W/m2.K" },
    { key: "heat_flux", label: "Steady-state heat flux q = U * (T_i - T_e)", formula: "{u_value} * ({t_i} - {t_e})", unit: "W/m2" },
  ];

  const sections: NonNullable<CalcSheetSpec["sections"]>[number][] = [
    {
      title: "Assembly Layers (Interior to Exterior)",
      headers: ["#", "Layer", "d (mm)", "lambda (W/m.K)", "R (m2.K/W)", "mu", "sd (m)", "Source"],
      rows: r.layers.map((l) => [
        String(l.index),
        cleanText(l.name),
        fmt(l.thicknessMm, 2),
        fmt(l.thermalConductivityWMK, 4),
        fmt(l.rValueM2KW, 4),
        fmt(l.mu, 1),
        fmt(l.sdM, 3),
        cleanText(l.source),
      ]),
    },
    {
      title: "Glaser Interface Temperature & Vapor Pressure Profile (ISO 13788)",
      headers: ["#", "Interface", "Pos (mm)", "Cum R", "Cum sd (m)", "T (degC)", "p_sat (Pa)", "p_lin (Pa)", "p (Pa)", "RH (%)", "g_c (g/m2.d)"],
      rows: r.interfaces.map((f) => [
        String(f.index),
        cleanText(f.label),
        fmt(f.positionMm, 1),
        fmt(f.cumulativeRM2KW, 3),
        fmt(f.cumulativeSdM, 3),
        fmt(f.tempC, 2),
        fmt(f.satPressurePa, 1),
        fmt(f.linearVaporPressurePa, 1),
        fmt(f.vaporPressurePa, 1),
        fmt(f.relativeHumidityPct, 1),
        f.condensationActive ? fmt(f.condensationRateGM2Day, 3) : "0",
      ]),
    },
    {
      title: "Hygrothermal Risk Verdict & Accumulation Summary",
      headers: ["Check", "Result", "Basis"],
      rows: [
        ["Overall status", r.status.toUpperCase(), r.basis ? cleanText(r.basis) : "ISO 13788 steady-state Glaser screening"],
        ["Interior surface mold risk", r.surface.moldRisk ? "RISK (>= 80% RH)" : "PASS (< 80% RH)", `T_si = ${fmt(r.surface.interiorSurfaceTempC, 2)} degC, RH_si = ${fmt(r.surface.interiorSurfaceRhPct, 1)}%, f_Rsi = ${r.surface.temperatureFactorFRsi !== null ? fmt(r.surface.temperatureFactorFRsi, 4) : "n/a"}`],
        ["Interior surface condensation", r.surface.surfaceCondensation ? "CONDENSATION (>= 100% RH)" : "PASS (< 100% RH)", `p_i = ${fmt(r.boundary.interiorVaporPressurePa, 1)} Pa vs p_sat(T_si) = ${fmt(r.surface.interiorSurfaceSatPressurePa, 1)} Pa`],
        ["Interstitial condensation", r.vapor.interstitialCondensation ? `CONDENSATION (${r.condensationPlanes.length} plane(s))` : "PASS (0 planes)", r.vapor.interstitialCondensation ? r.condensationPlanes.map((p) => `${cleanText(p.label)}: ${fmt(p.condensationRateGM2Day, 2)} g/(m2.d)`).join("; ") : "Linear vapor pressure below saturation at every interface"],
        ...(r.vapor.condensationDurationHours !== null && r.vapor.accumulatedMoistureGM2 !== null
          ? [["Accumulated moisture", `${fmt(r.vapor.accumulatedMoistureGM2, 1)} g/m2`, `Steady rate ${fmt(r.vapor.totalCondensationRateGM2Day, 3)} g/(m2.d) over ${fmt(r.vapor.condensationDurationHours, 1)} h`]]
          : []),
      ],
    },
  ];

  return {
    template: CONDENSATION_RISK_SHEET_ID,
    title: cleanText(`Glaser Condensation & Dew-Point Profile (ISO 13788)${titleSuffix ? ` - ${titleSuffix}` : ""}`),
    inputs,
    lookups: [],
    steps,
    checks: [],
    sections,
    citations: [
      { section: "ISO 13788", edition: "2012", note: "Section 5 interior surface mold/condensation check (f_Rsi, 80% RH) and Section 6 Glaser lower-convex-hull vapor profile with delta_0 = 2.0e-10 kg/(m.s.Pa)" },
      { section: "ISO 6946", edition: "2017", note: `Table 7 surface thermal resistances (${cleanText(r.boundary.rSiSource)}; ${cleanText(r.boundary.rSeSource)})` },
      { section: "ASHRAE Handbook—Fundamentals", edition: "Ch. 1 & Ch. 25", note: "Hyland-Wexler saturation vapor pressure (over water and ice) and steady-state vapor diffusion method" },
      { section: "Method limits", note: "Steady-state 1D diffusion only; air leakage, capillary suction, built-in moisture, and solar drying are not modeled. Verify condensation cases with a transient hygrothermal tool (WUFI / EN 15026)." },
    ],
    result: { key: "cond_rate", label: "Total interstitial condensation flux (g/(m2.day))" },
  };
}

export const CONDENSATION_RISK_SHEET: CalcSheetTemplateRow = {
  id: CONDENSATION_RISK_SHEET_ID,
  label: "Glaser Condensation & Dew-Point Profile (ISO 13788)",
  discipline: "mechanical",
  build: (model, request) => condensationRiskSheetSpec(request, model),
  // Every input is stored on the block: no model element edit changes what it prints.
  additionalReads: () => () => false,
};
