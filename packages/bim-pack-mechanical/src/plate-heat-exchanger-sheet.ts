// SPDX-License-Identifier: Apache-2.0
import type { ModelState } from "@permitzip/bim-kernel";
import type {
  CalcSheetBuildRequest,
  CalcSheetInput,
  CalcSheetSpec,
  CalcSheetStep,
  CalcSheetTemplateRow,
} from "@permitzip/bim-kernel/calc-sheets";
import { PLATE_HEAT_EXCHANGER_SHEET_ID } from "./plate-heat-exchanger-id";
import {
  plateHeatExchangerInputSchema,
  solvePlateHeatExchanger,
  type PlateHeatExchangerInput,
  type PlateHeatExchangerResult,
  type PlateHxFluid,
} from "./plate-heat-exchanger";

/**
 * Live calculation sheet block for `mech.plate_heat_exchanger` (AHRI Standard
 * 400 / ASHRAE HVAC Systems & Equipment Ch. 44
 * plate-and-frame liquid-to-liquid heat exchanger thermal and hydraulic sizing),
 * contributed to `CALC_SHEET_POINT`.
 *
 * Validates and solves through the exact same Zod schema and solver as
 * `CALC_POINT` so script and sheet outputs cannot diverge.
 */

export const PLATE_HX_SHEET_FIELDS = [
  "application",
  "hot_fluid",
  "hot_glycol_pct",
  "cold_fluid",
  "cold_glycol_pct",
  "hot_entering_temp_f",
  "hot_leaving_temp_f",
  "cold_entering_temp_f",
  "cold_leaving_temp_f",
  "duty_mbh",
  "duty_tons",
  "hot_gpm",
  "cold_gpm",
  "clean_u_btuh_sf_f",
  "hot_fouling_rf",
  "cold_fouling_rf",
  "surface_margin_pct",
  "effective_area_per_plate_sf",
  "provided_surface_area_sf",
  "hot_nozzle_in",
  "cold_nozzle_in",
  "max_head_loss_ft",
  "max_nozzle_velocity_fps",
  "max_approach_f",
  "mark",
  "basis",
] as const;

const KNOWN_SHEET_OPTIONS = new Set<string>([...PLATE_HX_SHEET_FIELDS, "useBuiltinFallback"]);

function roundTo(v: number, digits: number): number {
  const k = 10 ** digits;
  return Math.round(v * k) / k;
}

function fmt(v: number, digits = 2): string {
  return roundTo(v, digits).toLocaleString("en-US", { maximumFractionDigits: digits });
}

function cleanText(s: string): string {
  return s.replace(/\s+/g, " ").replace(/\|/g, ";").trim();
}

function fluidLabel(fluid: PlateHxFluid, glycolPct: number): string {
  if (fluid === "water") return "Water (100%)";
  const name = fluid === "ethylene_glycol" ? "Ethylene glycol" : "Propylene glycol";
  return `${fmt(glycolPct, 1)}% ${name}`;
}

function appLabel(app: PlateHeatExchangerResult["application"]): string {
  switch (app) {
    case "waterside_economizer":
      return "Waterside Economizer";
    case "hydronic_isolation":
      return "Hydronic Isolation";
    case "district_energy":
      return "District Energy";
    case "domestic_hot_water":
      return "Domestic Hot Water";
    case "custom":
      return "Custom Hydronic";
  }
}

/**
 * Build flat `CalcBlockSpec` options for `mech.plate_heat_exchanger`.
 */
export function plateHeatExchangerSheetOptions(
  inputs: PlateHeatExchangerInput,
): Record<string, string | number> {
  const out: Record<string, string | number> = {
    hot_entering_temp_f: inputs.hot_entering_temp_f,
    cold_entering_temp_f: inputs.cold_entering_temp_f,
  };
  for (const field of PLATE_HX_SHEET_FIELDS) {
    const val = inputs[field];
    if (val !== undefined) out[field] = val;
  }
  return out;
}

/**
 * Parse flat sheet options back into the `mech.plate_heat_exchanger` input shape.
 * Unknown options are refused, never silently dropped.
 */
export function plateHeatExchangerInputsFromOptions(
  options: Readonly<Record<string, unknown>> | undefined,
): { readonly inputs: Record<string, unknown> } | { readonly refused: string } {
  const opts = options ?? {};
  const unknown = Object.keys(opts)
    .filter((name) => !KNOWN_SHEET_OPTIONS.has(name))
    .sort();
  if (unknown.length > 0) {
    return {
      refused: `The plate heat exchanger block doesn't take ${unknown.join(", ")}: give entering temperatures, duty or flows/leaving temps, fluid properties, fouling, and hydraulic limits.`,
    };
  }
  const inputs: Record<string, unknown> = {};
  for (const field of PLATE_HX_SHEET_FIELDS) {
    if (opts[field] !== undefined) inputs[field] = opts[field];
  }
  return { inputs };
}

function typed(
  key: string,
  label: string,
  unit: string,
  value: number,
  basis: string,
  maximumFractionDigits = 2,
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

export function plateHeatExchangerSheetSpec(
  request: CalcSheetBuildRequest,
  _model?: ModelState,
): CalcSheetSpec | { readonly refused: string } {
  const read = plateHeatExchangerInputsFromOptions(request.options);
  if ("refused" in read) return read;
  const parsed = plateHeatExchangerInputSchema.safeParse(read.inputs);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      refused: `The plate heat exchanger block's options aren't valid: ${first ? `${first.path.join(".") || "options"}: ${first.message}` : "check inputs"}`,
    };
  }

  const r = solvePlateHeatExchanger(parsed.data).detail as PlateHeatExchangerResult;
  const titleSuffix = r.mark ? `${r.mark} (${appLabel(r.application)})` : appLabel(r.application);

  const coldEndLimited = r.thermal.limitedApproachEnd === "cold_end";

  const inputs: CalcSheetInput[] = [
    typed(
      "duty_mbh",
      "Thermal heat-transfer duty Q",
      "MBH",
      roundTo(r.dutyMbh, 2),
      `${fmt(r.dutyTons, 1)} tons; ${appLabel(r.application)}`,
      2,
    ),
    typed(
      "lmtd_f",
      "Counterflow LMTD",
      "degF",
      roundTo(r.thermal.lmtdF, 3),
      `Hot-end dT = ${fmt(r.thermal.terminalDtHotEndF, 2)} degF, Cold-end dT = ${fmt(r.thermal.terminalDtColdEndF, 2)} degF${r.thermal.lmtdUsedLimit ? " (balanced limit)" : ""}`,
      3,
    ),
    typed(
      "closest_approach_f",
      "Closest approach temperature",
      "degF",
      roundTo(r.thermal.closestApproachF, 2),
      r.thermal.maxApproachF !== null && !coldEndLimited
        ? `Limit <= ${fmt(r.thermal.maxApproachF, 1)} degF (${r.compliance.approachOk ? "PASS" : "FAIL"})`
        : `Minimum practical >= ${fmt(r.limits.minApproachF, 1)} degF (${r.compliance.minApproachOk ? "PASS" : "FAIL"})`,
      2,
    ),
    ...(coldEndLimited && r.thermal.maxApproachF !== null
      ? [
          typed(
            "cold_end_approach_f",
            "Cold-end approach (chilled water leaving - tower water entering)",
            "degF",
            roundTo(r.thermal.limitedApproachF, 2),
            `Limit <= ${fmt(r.thermal.maxApproachF, 1)} degF (${r.compliance.maxApproachOk ? "PASS" : "FAIL"})`,
            2,
          ),
        ]
      : []),
    typed(
      "effectiveness",
      "Counterflow effectiveness epsilon",
      "1",
      roundTo(r.thermal.effectiveness, 4),
      `Cr = ${fmt(r.thermal.capacityRateRatio, 4)}, NTU = ${fmt(r.thermal.ntu, 3)}`,
      4,
    ),
    typed(
      "design_u",
      "Design fouled U-value",
      "Btu/h.ft2.degF",
      roundTo(r.surface.designU, 2),
      `U_clean = ${fmt(r.surface.cleanU, 0)}, Rf_total = ${r.surface.totalFoulingRf.toFixed(5)} (${fmt(r.surface.foulingDeratePct, 1)}% fouling derate)`,
      2,
    ),
    typed(
      "surface_margin_factor",
      "Surface overdesign factor (1 + margin)",
      "1",
      roundTo(1 + r.surface.surfaceMarginPct / 100, 4),
      `+${fmt(r.surface.surfaceMarginPct, 1)}% surface margin over fouled area`,
      3,
    ),
    typed(
      "provided_area_sf",
      "Provided thermal surface area",
      "ft2",
      roundTo(r.surface.providedAreaSf, 2),
      `${r.surface.thermalPlateCount} thermal / ${r.surface.totalPlateCount} total plates @ ${fmt(r.surface.effectiveAreaPerPlateSf, 2)} ft2/plate (${r.surface.providedAreaExplicit ? "explicit" : "auto-sized"})`,
      2,
    ),
  ];

  const steps: CalcSheetStep[] = [
    {
      key: "fouled_area_sf",
      label: "Required fouled surface area A_fouled = (Q * 1000) / (U_design * LMTD)",
      formula: "({duty_mbh} * 1000) / ({design_u} * {lmtd_f})",
      unit: "ft2",
    },
    {
      key: "required_design_area_sf",
      label: "Required design area A_design = A_fouled * (1 + margin)",
      formula: "{fouled_area_sf} * {surface_margin_factor}",
      unit: "ft2",
    },
    {
      key: "area_utilization_pct",
      label: "Surface area utilization (A_design / A_provided) * 100",
      formula: "({required_design_area_sf} / {provided_area_sf}) * 100",
      unit: "%",
    },
  ];

  const sections: NonNullable<CalcSheetSpec["sections"]>[number][] = [
    {
      title: "Hot-Side and Cold-Side Fluid Summary (ASHRAE Fundamentals Ch. 31)",
      headers: ["Side", "Fluid", "In (degF)", "Out (degF)", "dT (degF)", "Flow (GPM)", "cp", "SG", "Rf"],
      rows: [
        [
          "Hot",
          cleanText(fluidLabel(r.hot.fluid, r.hot.glycolPct)),
          fmt(r.hot.enteringTempF, 1),
          fmt(r.hot.leavingTempF, 1),
          fmt(r.hot.deltaTF, 2),
          fmt(r.hot.gpm, 1),
          fmt(r.hot.specificHeat, 4),
          fmt(r.hot.specificGravity, 4),
          r.hot.foulingRf.toFixed(5),
        ],
        [
          "Cold",
          cleanText(fluidLabel(r.cold.fluid, r.cold.glycolPct)),
          fmt(r.cold.enteringTempF, 1),
          fmt(r.cold.leavingTempF, 1),
          fmt(r.cold.deltaTF, 2),
          fmt(r.cold.gpm, 1),
          fmt(r.cold.specificHeat, 4),
          fmt(r.cold.specificGravity, 4),
          r.cold.foulingRf.toFixed(5),
        ],
      ],
    },
    {
      title: "Thermal Sizing, Plate Pack & Hydraulic Summary (AHRI 400)",
      headers: ["Side", "Channels", "GPM/Ch", "V_ch (fps)", "Nozzle (in)", "V_noz (fps)", "Head Loss (ft)", "Head Loss (psi)"],
      rows: [
        [
          "Hot",
          String(r.hot.channels),
          fmt(r.hot.flowPerChannelGpm, 2),
          fmt(r.hot.channelVelocityFps, 2),
          `${fmt(r.hot.nozzleNominalIn, 2)}${r.hot.nozzleAutoSelected ? " (auto)" : ""}`,
          fmt(r.hot.nozzleVelocityFps, 2),
          fmt(r.hot.totalHeadLossFt, 2),
          fmt(r.hot.totalHeadLossPsi, 2),
        ],
        [
          "Cold",
          String(r.cold.channels),
          fmt(r.cold.flowPerChannelGpm, 2),
          fmt(r.cold.channelVelocityFps, 2),
          `${fmt(r.cold.nozzleNominalIn, 2)}${r.cold.nozzleAutoSelected ? " (auto)" : ""}`,
          fmt(r.cold.nozzleVelocityFps, 2),
          fmt(r.cold.totalHeadLossFt, 2),
          fmt(r.cold.totalHeadLossPsi, 2),
        ],
      ],
    },
    {
      title: "Code & Performance Compliance Verdict",
      headers: ["Check", "Status", "Basis"],
      rows: [
        [
          "Overall Sizing",
          r.compliance.overallPass ? "PASS" : "FAIL",
          r.basis ? cleanText(r.basis) : `AHRI 400 / ASHRAE Ch. 44 ${appLabel(r.application)}`,
        ],
        [
          "Second-Law Check",
          r.compliance.secondLawOk ? "PASS" : "FAIL",
          `dT_hot_end = ${fmt(r.thermal.terminalDtHotEndF, 2)} degF, dT_cold_end = ${fmt(r.thermal.terminalDtColdEndF, 2)} degF (no temperature crossover)`,
        ],
        [
          "Approach Temperature",
          r.compliance.approachOk ? "PASS" : "FAIL",
          coldEndLimited && r.thermal.maxApproachF !== null
            ? `Cold end ${fmt(r.thermal.limitedApproachF, 2)} degF vs <= ${fmt(r.thermal.maxApproachF, 1)} degF limit; closest end ${fmt(r.thermal.closestApproachF, 2)} degF (>= ${fmt(r.limits.minApproachF, 1)} degF min)`
            : `Closest approach ${fmt(r.thermal.closestApproachF, 2)} degF${r.thermal.maxApproachF !== null ? ` vs <= ${fmt(r.thermal.maxApproachF, 1)} degF limit` : ` (>= ${fmt(r.limits.minApproachF, 1)} degF min)`}`,
        ],
        [
          "Thermal Surface Area",
          r.compliance.surfaceAreaOk ? "PASS" : "FAIL",
          `Provided ${fmt(r.surface.providedAreaSf, 1)} ft2 vs required ${fmt(r.surface.requiredDesignAreaSf, 1)} ft2 (${fmt(r.surface.utilizationPct, 1)}% util; ${r.surface.thermalPlateCount} thermal / ${r.surface.totalPlateCount} total plates)`,
        ],
        [
          "Hydraulic Head Loss",
          r.compliance.headLossOk ? "PASS" : "FAIL",
          `Hot ${fmt(r.hot.totalHeadLossFt, 2)} ft, Cold ${fmt(r.cold.totalHeadLossFt, 2)} ft vs <= ${fmt(r.limits.maxHeadLossFt, 1)} ft limit`,
        ],
        [
          "Port Nozzle Velocity",
          r.compliance.nozzleVelocityOk ? "PASS" : "FAIL",
          `Hot ${fmt(r.hot.nozzleVelocityFps, 2)} fps (${r.hot.nozzleNominalIn} in), Cold ${fmt(r.cold.nozzleVelocityFps, 2)} fps (${r.cold.nozzleNominalIn} in) vs <= ${fmt(r.limits.maxNozzleVelocityFps, 1)} fps limit`,
        ],
      ],
    },
  ];

  return {
    template: PLATE_HEAT_EXCHANGER_SHEET_ID,
    title: cleanText(`Plate-and-Frame Heat Exchanger Sizing (AHRI 400) - ${titleSuffix}`),
    inputs,
    lookups: [],
    steps,
    checks: [],
    sections,
    citations: [
      {
        section: "AHRI Standard 400",
        note: "Performance rating of liquid-to-liquid plate-and-frame heat exchangers, fouling resistance, and surface area margin",
      },
      {
        section: "ASHRAE Handbook—HVAC Systems and Equipment",
        edition: "Ch. 44",
        note: "Counterflow LMTD, epsilon-NTU effectiveness, and chevron plate thermal/hydraulic sizing",
      },
      {
        section: "ASHRAE Handbook—Fundamentals",
        edition: "Ch. 31",
        note: "Temperature- and concentration-adjusted specific heat, specific gravity, and viscosity for water and glycol solutions",
      },
      {
        section: "Approach and head loss limits",
        note: "Design defaults unless a project limit is stated; not code limits",
      },
    ],
    result: { key: "required_design_area_sf", label: "Required design thermal surface area (ft2)" },
  };
}

export const PLATE_HEAT_EXCHANGER_SHEET: CalcSheetTemplateRow = {
  id: PLATE_HEAT_EXCHANGER_SHEET_ID,
  label: "Plate-and-Frame Heat Exchanger Sizing (AHRI 400)",
  discipline: "mechanical",
  build: (model, request) => plateHeatExchangerSheetSpec(request, model),
  additionalReads: () => () => false,
};
