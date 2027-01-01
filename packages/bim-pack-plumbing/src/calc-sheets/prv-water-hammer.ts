// SPDX-License-Identifier: Apache-2.0
import type { ModelState } from "@permitzip/bim-kernel";
import type {
  CalcSheetBuildRequest,
  CalcSheetInput,
  CalcSheetSpec,
  CalcSheetStep,
  CalcSheetTemplateRow,
} from "@permitzip/bim-kernel/calc-sheets";
import { round } from "@permitzip/bim-calc";
import { PRV_WATER_HAMMER_SHEET_ID } from "../calc/plumbing/prv-water-hammer-id";
import {
  prvWaterHammerInputSchema,
  solvePrvWaterHammer,
  type PrvWaterHammerInput,
} from "../calc/plumbing/prv-water-hammer";

/**
 * Live calculation sheet block for `plumbing.prv_water_hammer` (ASPE /
 * IPC §604.8, §604.9, §607.3 & PDI-WH 201 PRV station, cavitation check, and
 * water hammer arrester sizing), contributed to `CALC_SHEET_POINT`.
 *
 * All inputs travel on the placed block's flat options and validate/solve
 * through the exact same Zod schema and `solvePrvWaterHammer` solver as
 * `CALC_POINT` so script and sheet outputs cannot diverge.
 */

export const PRV_WATER_HAMMER_OPTION_KEYS = [
  "station_label",
  "basis",
  "inlet_static_psi",
  "inlet_residual_psi",
  "outlet_setpoint_psi",
  "peak_flow_gpm",
  "low_flow_gpm",
  "water_temp_f",
  "pipe_material",
  "branch_diameter_in",
  "fixture_units_wsfu",
  "quick_closing_fixture_count",
  "branch_length_ft",
  "closure_time_s",
  "max_transient_psi",
  "two_stage_provided",
  "arrester_provided",
  "arrester_distance_ft",
] as const;

const KNOWN_OPTIONS = new Set<string>([
  ...PRV_WATER_HAMMER_OPTION_KEYS,
  "mark",
  "useBuiltinFallback",
]);

function cleanText(s: string): string {
  return s.replace(/\s+/g, " ").replace(/\|/g, "/").trim();
}

function fmt(v: number, digits = 2): string {
  return round(v, digits).toLocaleString("en-US", { maximumFractionDigits: digits });
}

function parseBooleanOption(val: unknown): unknown {
  if (typeof val === "boolean") return val;
  if (val === "true" || val === 1) return true;
  if (val === "false" || val === 0) return false;
  return val;
}

/** Build flat `CalcBlockSpec` options for `plumbing.prv_water_hammer`. */
export function prvWaterHammerSheetOptions(
  inputs: PrvWaterHammerInput,
  mark?: string,
): Record<string, string | number> {
  const out: Record<string, string | number> = {
    inlet_static_psi: inputs.inlet_static_psi,
    inlet_residual_psi: inputs.inlet_residual_psi,
    peak_flow_gpm: inputs.peak_flow_gpm,
    pipe_material: inputs.pipe_material,
    branch_diameter_in: inputs.branch_diameter_in,
    ...(inputs.station_label !== undefined ? { station_label: inputs.station_label } : {}),
    ...(inputs.basis !== undefined ? { basis: inputs.basis } : {}),
    ...(inputs.outlet_setpoint_psi !== undefined ? { outlet_setpoint_psi: inputs.outlet_setpoint_psi } : {}),
    ...(inputs.low_flow_gpm !== undefined ? { low_flow_gpm: inputs.low_flow_gpm } : {}),
    ...(inputs.water_temp_f !== undefined ? { water_temp_f: inputs.water_temp_f } : {}),
    ...(inputs.fixture_units_wsfu !== undefined ? { fixture_units_wsfu: inputs.fixture_units_wsfu } : {}),
    ...(inputs.quick_closing_fixture_count !== undefined
      ? { quick_closing_fixture_count: inputs.quick_closing_fixture_count }
      : {}),
    ...(inputs.branch_length_ft !== undefined ? { branch_length_ft: inputs.branch_length_ft } : {}),
    ...(inputs.closure_time_s !== undefined ? { closure_time_s: inputs.closure_time_s } : {}),
    ...(inputs.max_transient_psi !== undefined ? { max_transient_psi: inputs.max_transient_psi } : {}),
    ...(inputs.two_stage_provided !== undefined ? { two_stage_provided: inputs.two_stage_provided ? "true" : "false" } : {}),
    ...(inputs.arrester_provided !== undefined ? { arrester_provided: inputs.arrester_provided ? "true" : "false" } : {}),
    ...(inputs.arrester_distance_ft !== undefined ? { arrester_distance_ft: inputs.arrester_distance_ft } : {}),
    ...(mark !== undefined ? { mark } : {}),
  };
  return out;
}

/** Parse flat sheet options back into `plumbing.prv_water_hammer` inputs; unknown options are refused. */
export function prvWaterHammerInputsFromOptions(
  options: Readonly<Record<string, unknown>> | undefined,
): { readonly inputs: Record<string, unknown> } | { readonly refused: string } {
  const opts = options ?? {};
  const unknown = Object.keys(opts)
    .filter((k) => !KNOWN_OPTIONS.has(k))
    .sort();
  if (unknown.length > 0) {
    return {
      refused: `The PRV & water hammer block doesn't take ${unknown.join(", ")}: give inlet_static_psi, inlet_residual_psi, peak_flow_gpm, pipe_material, branch_diameter_in, and optional PRV/arrester fields.`,
    };
  }
  const inputs: Record<string, unknown> = {};
  for (const key of PRV_WATER_HAMMER_OPTION_KEYS) {
    const val = opts[key];
    if (val === undefined) continue;
    if (key === "two_stage_provided" || key === "arrester_provided") {
      inputs[key] = parseBooleanOption(val);
    } else {
      inputs[key] = val;
    }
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

export function prvWaterHammerSheetSpec(
  request: CalcSheetBuildRequest,
  _model?: ModelState,
): CalcSheetSpec | { readonly refused: string } {
  const read = prvWaterHammerInputsFromOptions(request.options);
  if ("refused" in read) return read;
  const parsed = prvWaterHammerInputSchema.safeParse(read.inputs);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      refused: `The PRV & water hammer block's options aren't valid: ${first ? `${first.path.join(".") || "options"}: ${first.message}` : "check inputs"}`,
    };
  }

  const solved = solvePrvWaterHammer(parsed.data);
  const d = solved.detail;
  const mark =
    typeof request.options?.mark === "string" && request.options.mark.trim()
      ? request.options.mark.trim()
      : null;
  const titleSuffix = mark ?? d.stationLabel;

  const inputs: CalcSheetInput[] = [
    typed(
      "inlet_static",
      "Inlet static pressure",
      "psi",
      d.prv.inletStaticPsi,
      `Street/main static pressure (IPC §604.8 limit 80 psig)`,
      1,
    ),
    typed(
      "inlet_residual",
      "Inlet residual pressure",
      "psi",
      d.prv.inletResidualPsi,
      `Flowing inlet pressure at ${fmt(d.prv.peakFlowGpm, 1)} gpm peak demand`,
      1,
    ),
    typed(
      "outlet_setpoint",
      "Downstream setpoint pressure",
      "psi",
      d.prv.outletSetpointPsi,
      d.prv.required ? `PRV required (r = ${fmt(d.prv.reductionRatio, 2)}:1)` : "Static <= 80 psig (PRV not mandated)",
      1,
    ),
    typed(
      "peak_flow",
      "Peak simultaneous flow",
      "gpm",
      d.prv.peakFlowGpm,
      `Low flow ${fmt(d.prv.lowFlowGpm, 1)} gpm (turndown ${fmt(d.prv.flowTurndownRatio, 1)}:1) at ${fmt(d.fluid.waterTempF, 0)} °F`,
      1,
    ),
    typed(
      "cv_peak",
      "Required PRV Cv (peak)",
      "1",
      d.prv.requiredCvPeak,
      d.prv.active
        ? `Low-flow Cv ${fmt(d.prv.requiredCvLow, 3)}; ${d.prv.configuration === "parallel_1_3_2_3" ? `parallel ${d.prv.lowFlowPrvSizeIn}" (1/3) + ${d.prv.highFlowPrvSizeIn}" (2/3)` : d.prv.recommendedPrvSizeIn !== null ? `single ${d.prv.recommendedPrvSizeIn}" PRV` : "no differential"}`
        : "No PRV active",
      2,
    ),
    typed(
      "velocity",
      "Branch water velocity",
      "ft/s",
      d.waterHammer.branchVelocityFps,
      `${d.waterHammer.nominalDiameterIn}" ${d.waterHammer.pipeMaterialLabel} (ID ${fmt(d.waterHammer.insideDiameterIn, 3)} in); limit <= ${fmt(d.waterHammer.maxVelocityFps, 1)} ft/s`,
      2,
    ),
    typed(
      "surge_dp",
      "Effective water hammer surge",
      "psi",
      d.waterHammer.effectiveSurgePsi,
      `Wave speed a = ${fmt(d.waterHammer.waveSpeedFps, 0)} ft/s, tc = ${fmt(d.waterHammer.criticalClosureTimeS, 4)} s (${d.waterHammer.closureRegime} closure)`,
      1,
    ),
    typed(
      "peak_transient",
      "Unmitigated peak transient",
      "psi",
      d.waterHammer.peakTransientUnmitigatedPsi,
      `Allowable ${fmt(d.waterHammer.maxTransientPsi, 0)} psig; PDI-WH 201 ${d.waterHammer.pdiRangeLabel}`,
      1,
    ),
  ];

  const steps: CalcSheetStep[] = [
    {
      key: "peak_dp",
      label: "PRV peak flowing differential (P_res - P_out)",
      formula: "{inlet_residual} - {outlet_setpoint}",
      unit: "psi",
    },
    {
      key: "peak_check",
      label: "Unmitigated peak transient (P_out + dP_surge)",
      formula: "{outlet_setpoint} + {surge_dp}",
      unit: "psi",
    },
  ];

  const sections: NonNullable<CalcSheetSpec["sections"]>[number][] = [
    {
      title: "PRV Station Sizing & Cavitation Check (IPC §604.8, ASPE Vol. 2, ISA)",
      headers: ["Parameter", "Value", "Basis / Status"],
      rows: [
        ["PRV required (IPC §604.8)", d.prv.required ? "YES (> 80 psig)" : "NO (<= 80 psig)", `Inlet static ${fmt(d.prv.inletStaticPsi, 1)} psig`],
        ["Staging configuration", d.prv.configuration === "parallel_1_3_2_3" ? "Parallel 1/3 + 2/3 Bank" : d.prv.configuration === "single" ? "Single PRV" : "None required", `Peak ${fmt(d.prv.peakFlowGpm, 1)} gpm, turndown ${fmt(d.prv.flowTurndownRatio, 1)}:1`],
        ...(d.prv.valves.length > 0
          ? d.prv.valves.map((v) => [
              v.role === "low_flow_1_3" ? "Low-flow PRV (1/3)" : v.role === "high_flow_2_3" ? "High-flow PRV (2/3)" : "Primary PRV",
              `${v.nominalSizeIn}" (Cv ${fmt(v.ratedCv, 1)})`,
              `Set ${fmt(v.setpointPsi, 0)} psig, req Cv ${fmt(v.requiredCv, 2)} (${fmt(v.cvUtilizationPct, 0)}% cap, ~${fmt(v.estimatedFalloffPsi, 1)} psi falloff)`,
            ])
          : []),
        ["Reduction ratio (P1/P2)", `${fmt(d.prv.reductionRatio, 2)}:1`, d.prv.reductionRatio > 3 ? "EXCEEDS 3.0:1 -> two-stage required" : "OK (<= 3.0:1)"],
        ["Cavitation index (sigma)", d.prv.cavitationIndex !== null ? fmt(d.prv.cavitationIndex, 3) : "n/a", d.prv.cavitationRisk ? "BELOW 1.5 -> cavitation risk" : "OK (>= 1.5)"],
        ["Two-stage reduction", d.prv.twoStageRequired ? (d.prv.twoStageProvided ? "REQUIRED (PROVIDED)" : "REQUIRED (MISSING)") : "Not required", d.prv.recommendedIntermediatePsi !== null ? `Target intermediate ~${fmt(d.prv.recommendedIntermediatePsi, 0)} psig` : "Single stage within limits"],
        ["Thermal expansion (IPC §607.3)", d.prv.thermalExpansionRequired ? "REQUIRED (Closed System)" : "Not triggered by PRV", d.prv.thermalExpansionRequired ? "Provide potable expansion tank on downstream DHW heater(s)" : "No PRV barrier"],
      ],
    },
    {
      title: "Water Hammer Surge & PDI-WH 201 Arrester Sizing (IPC §604.9)",
      headers: ["Parameter", "Value", "Basis / Status"],
      rows: [
        ["Branch pipe", `${d.waterHammer.nominalDiameterIn}" ${d.waterHammer.pipeMaterialLabel}`, `${d.waterHammer.pipeStandard}; ID ${fmt(d.waterHammer.insideDiameterIn, 3)} in, wall ${fmt(d.waterHammer.wallThicknessIn, 3)} in`],
        ["Flow velocity", `${fmt(d.waterHammer.branchVelocityFps, 2)} ft/s`, d.waterHammer.velocityOk ? `PASS (<= ${fmt(d.waterHammer.maxVelocityFps, 1)} ft/s)` : `FAIL (> ${fmt(d.waterHammer.maxVelocityFps, 1)} ft/s)`],
        ["Wave speed & critical time", `${fmt(d.waterHammer.waveSpeedFps, 0)} ft/s | tc = ${fmt(d.waterHammer.criticalClosureTimeS, 4)} s`, `Branch length ${fmt(d.waterHammer.branchLengthFt, 1)} ft; ${d.waterHammer.closureRegime} closure`],
        ["Surge & peak transient", `+${fmt(d.waterHammer.effectiveSurgePsi, 1)} psi -> ${fmt(d.waterHammer.peakTransientUnmitigatedPsi, 1)} psig`, d.waterHammer.transientOk ? (d.waterHammer.arresterRequired ? "PASS (mitigated by PDI arrester)" : `PASS (<= ${fmt(d.waterHammer.maxTransientPsi, 0)} psig)`) : `FAIL (> ${fmt(d.waterHammer.maxTransientPsi, 0)} psig, no arrester)`],
        ["PDI-WH 201 Arrester", d.waterHammer.pdiRangeLabel, `${fmt(d.waterHammer.effectiveWsfu, 1)} WSFU (${d.waterHammer.wsfuSource}); max distance <= ${d.waterHammer.maxBranchDistanceFt} ft${d.waterHammer.arresterDistanceFt !== null ? ` (installed ${fmt(d.waterHammer.arresterDistanceFt, 1)} ft)` : ""}`],
        ["Overall verdict", d.status, d.basis ? cleanText(d.basis) : "ASPE Vol. 2 / IPC 2021 §604.8, §604.9, §607.3 / PDI-WH 201"],
      ],
    },
  ];

  return {
    template: PRV_WATER_HAMMER_SHEET_ID,
    title: cleanText(`PRV Station & Water Hammer Sizing${titleSuffix ? ` - ${titleSuffix}` : ""}`),
    inputs,
    lookups: [],
    steps,
    checks: [],
    sections,
    citations: [
      { section: "IPC 2021 §604.8 & §607.3", note: "PRV required where static > 80 psig (max 80 psig downstream); closed system requires thermal expansion control." },
      { section: "ASPE PEDH Vol. 2 & ISA-RP75.23", note: "Cv = Q / sqrt(dP / Sg); parallel 1/3 + 2/3 staging for > 30 gpm or > 5:1 turndown; two-stage reduction for r > 3.0 or sigma < 1.5." },
      { section: "IPC 2021 §604.9 & PDI-WH 201", note: "Joukowsky/Korteweg surge analysis and PDI-WH 201 arrester sizing (Sizes A–F, locate <= 20 ft from quick-closing valves)." },
    ],
    result: { key: "peak_transient", label: `Overall: ${d.status} | Peak transient (unmitigated, psig)` },
  };
}

export const PRV_WATER_HAMMER_TEMPLATE: CalcSheetTemplateRow = {
  id: PRV_WATER_HAMMER_SHEET_ID,
  label: "PRV Station & Water Hammer",
  discipline: "plumbing",
  build: (model, request) => prvWaterHammerSheetSpec(request, model),
  // All inputs live on the block options: no model element edit changes what it prints.
  additionalReads: () => () => false,
};
