// SPDX-License-Identifier: Apache-2.0
import type { ModelState } from "@permitzip/bim-kernel";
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
import { DHW_RECIRC_SHEET_ID } from "../calc/plumbing/dhw-recirc-id";
import {
  dhwRecircInputSchema,
  solveDhwRecirculationLoop,
  type DhwRecircInput,
} from "../calc/plumbing/dhw-recirc";

/**
 * Live calculation sheet block for `plumbing.dhw_recirculation_loop`
 * (ASPE Vol. 2 / ASHRAE 90.1-2022 Table 6.8.3-1 / IECC C404.4 / ASHRAE 188),
 * contributed to `CALC_SHEET_POINT`.
 *
 * Reads nothing from the model: its flat options carry loop parameters and
 * `segments_json` (or chunked `segments_json_0`, ... via kernel `optionPieces`).
 * Validates and solves through the exact same schema and solver as `CALC_POINT`
 * so script runs and live sheet blocks cannot diverge.
 */

export const DHW_RECIRC_SCALAR_KEYS = [
  "loop_name",
  "basis",
  "supply_temp_f",
  "allowable_delta_t_f",
  "fitting_allowance_pct",
  "static_balancing_loss_ft",
  "pump_efficiency",
  "operating_hours_per_day",
  "return_pipe_size_in",
  "return_pipe_material",
  "provided_pump_gpm",
  "provided_pump_head_ft",
] as const;

const KNOWN_OPTIONS = new Set<string>([
  ...DHW_RECIRC_SCALAR_KEYS,
  "segments_json",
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
 * Build flat `CalcBlockSpec` options for `plumbing.dhw_recirculation_loop`,
 * chunking `segments_json` when longer than `CALC_OPTION_LENGTH`.
 */
export function dhwRecircSheetOptions(
  inputs: DhwRecircInput,
  mark?: string,
): Record<string, string | number> {
  const out: Record<string, string | number> = {
    ...(inputs.loop_name !== undefined ? { loop_name: inputs.loop_name } : {}),
    ...(inputs.basis !== undefined ? { basis: inputs.basis } : {}),
    ...(inputs.supply_temp_f !== undefined ? { supply_temp_f: inputs.supply_temp_f } : {}),
    ...(inputs.allowable_delta_t_f !== undefined ? { allowable_delta_t_f: inputs.allowable_delta_t_f } : {}),
    ...(inputs.fitting_allowance_pct !== undefined ? { fitting_allowance_pct: inputs.fitting_allowance_pct } : {}),
    ...(inputs.static_balancing_loss_ft !== undefined ? { static_balancing_loss_ft: inputs.static_balancing_loss_ft } : {}),
    ...(inputs.pump_efficiency !== undefined ? { pump_efficiency: inputs.pump_efficiency } : {}),
    ...(inputs.operating_hours_per_day !== undefined ? { operating_hours_per_day: inputs.operating_hours_per_day } : {}),
    ...(inputs.return_pipe_size_in !== undefined ? { return_pipe_size_in: inputs.return_pipe_size_in } : {}),
    ...(inputs.return_pipe_material !== undefined ? { return_pipe_material: inputs.return_pipe_material } : {}),
    ...(inputs.provided_pump_gpm !== undefined ? { provided_pump_gpm: inputs.provided_pump_gpm } : {}),
    ...(inputs.provided_pump_head_ft !== undefined ? { provided_pump_head_ft: inputs.provided_pump_head_ft } : {}),
    ...(mark !== undefined ? { mark } : {}),
  };
  const encoded = JSON.stringify(inputs.segments);
  if (encoded.length <= CALC_OPTION_LENGTH) out.segments_json = encoded;
  else Object.assign(out, optionPieces("segments_json_", encoded));
  return out;
}

/**
 * Parse flat sheet options back into the `plumbing.dhw_recirculation_loop`
 * input shape. Unknown or conflicting options are refused, never dropped.
 */
export function dhwRecircInputsFromOptions(
  options: Readonly<Record<string, unknown>> | undefined,
): { readonly inputs: Record<string, unknown> } | { readonly refused: string } {
  const opts = options ?? {};
  const unknown = Object.keys(opts)
    .filter((k) => !KNOWN_OPTIONS.has(k) && !/^segments_json_\d+$/.test(k))
    .sort();
  if (unknown.length > 0) {
    return {
      refused: `The DHW recirculation loop block doesn't take ${unknown.join(", ")}: give loop parameters and segments_json (or segments_json_0, ...).`,
    };
  }
  const pieces = readOptionPieces(opts, "segments_json_");
  if (pieces !== null && typeof pieces === "object" && "refused" in pieces) return pieces;
  if (pieces !== null && opts.segments_json !== undefined) {
    return { refused: "Provide either segments_json or its numbered pieces (segments_json_0, ...), not both." };
  }
  const rawSegments = pieces ?? (typeof opts.segments_json === "string" ? opts.segments_json : null);
  if (rawSegments === null) {
    return { refused: "The DHW recirculation loop block requires segments_json (or segments_json_0, ...)." };
  }
  let segments: unknown;
  try {
    segments = JSON.parse(rawSegments);
  } catch {
    return { refused: "The DHW recirculation loop block's segments_json is not valid JSON." };
  }
  const inputs: Record<string, unknown> = { segments };
  for (const key of DHW_RECIRC_SCALAR_KEYS) {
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

export function dhwRecircSheetSpec(
  request: CalcSheetBuildRequest,
  _model?: ModelState,
): CalcSheetSpec | { readonly refused: string } {
  const read = dhwRecircInputsFromOptions(request.options);
  if ("refused" in read) return read;
  const parsed = dhwRecircInputSchema.safeParse(read.inputs);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      refused: `The DHW recirculation loop block's options aren't valid: ${first ? `${first.path.join(".") || "options"}: ${first.message}` : "check inputs"}`,
    };
  }

  const { detail: r } = solveDhwRecirculationLoop(parsed.data);
  const mark = typeof request.options?.mark === "string" && request.options.mark.trim() ? request.options.mark.trim() : null;
  const titleSuffix = mark ?? r.loopName;

  const inputs: CalcSheetInput[] = [
    typed("t_sup", "Supply temperature T_sup", "degF", r.thermal.supplyTempF, `ΔT_allow = ${fmt(r.thermal.allowableDeltaTF, 1)} °F -> T_ret = ${fmt(r.thermal.returnTempF, 1)} °F, T_avg = ${fmt(r.thermal.averageLoopTempF, 1)} °F`, 1),
    typed("cw_factor", "Water heat-capacity factor C_w", "1", r.thermal.heatCapacityFactorBtuhPerGpmF, `rho = ${fmt(r.thermal.waterDensityLbFt3, 3)} lb/ft³, S_g = ${fmt(r.thermal.specificGravity, 4)} at T_avg`, 2),
    typed("q_loss", "Total loop heat loss Q_loss", "Btu/h", r.thermal.totalHeatLossBtuh, `${r.segments.length} segment(s), ${fmt(r.thermal.totalLoopLengthFt, 1)} ft straight (${fmt(r.thermal.totalEquivalentLengthFt, 1)} ft eq.)`, 1),
    typed("delta_t", "Allowable temperature drop ΔT", "delta_degF", r.thermal.allowableDeltaTF, "ASPE Vol. 2 loop design ΔT (5–20 °F)", 1),
    typed("hf_pipe", "Index circuit friction head H_f", "ft_wc", r.hydraulics.frictionHeadFt, `Hazen-Williams with ${fmt(r.hydraulics.fittingAllowancePct, 0)}% fitting allowance`, 2),
    typed("h_bal", "Static / balancing valve head loss", "ft_wc", r.hydraulics.staticBalancingLossFt, "Circuit setters, check valve, strainer, thermometer", 2),
    typed("v_ret", "Governing return velocity V_ret", "ft/s", r.velocity.governingVelocityFps, `${cleanText(r.velocity.governingSegmentId)} (${r.velocity.governingNominalSizeIn}\" ${cleanText(r.velocity.governingMaterial)}): limit <= ${fmt(r.velocity.governingLimitFps, 1)} fps`, 3),
  ];

  const steps: CalcSheetStep[] = [
    { key: "q_recirc", label: "Required circulator flow Q_recirc = Q_loss / (C_w * ΔT)", formula: "{q_loss} / ({cw_factor} * {delta_t})", unit: "gpm" },
    { key: "tdh_total", label: "Total dynamic head TDH = H_f + H_bal", formula: "{hf_pipe} + {h_bal}", unit: "ft_wc" },
  ];

  const sections: NonNullable<CalcSheetSpec["sections"]>[number][] = [
    {
      title: "Recirculation Loop Segments (Heat Loss, Insulation & Hydraulics)",
      headers: ["Segment", "Role", "Size (in)", "Material", "L (ft)", "Ins (in)", "90.1 Min", "q (Btu/hr.ft)", "Q (Btu/hr)", "V (fps)", "H_f (ft)"],
      rows: r.segments.map((s) => [
        cleanText(s.id),
        s.segmentRole ? cleanText(s.segmentRole.replace(/_/g, " ")) : "-",
        String(s.nominalSizeIn),
        cleanText(s.materialLabel),
        fmt(s.lengthFt, 1),
        `${fmt(s.insulationThicknessIn, 1)} (${s.insulationCompliant ? "OK" : "FAIL"})`,
        `${fmt(s.minInsulationRequiredIn, 1)}`,
        fmt(s.heatLossPerFtBtuh, 2),
        fmt(s.heatLossBtuh, 1),
        `${fmt(s.velocityFps, 2)}${s.velocityCompliant ? "" : " FAIL"}`,
        fmt(s.frictionHeadFt, 2),
      ]),
    },
    {
      title: "Circulator Selection, Velocity & Energy Compliance Summary",
      headers: ["Check / Metric", "Result", "Basis"],
      rows: [
        ["Overall loop verdict", r.status.toUpperCase(), r.basis ? cleanText(r.basis) : "ASPE Vol. 2 / ASHRAE 90.1-2022 / IECC C404.4"],
        ["Required / design pump flow", `${fmt(r.hydraulics.requiredPumpGpm, 2)} gpm${r.hydraulics.providedPumpGpm !== null ? ` (provided ${fmt(r.hydraulics.providedPumpGpm, 2)} gpm)` : ""}`, r.hydraulics.pumpFlowCompliant ? "PASS" : "FAIL (provided flow below required)"],
        ["Total dynamic head (TDH)", `${fmt(r.hydraulics.totalDynamicHeadFt, 2)} ft w.c.${r.hydraulics.providedPumpHeadFt !== null ? ` (provided ${fmt(r.hydraulics.providedPumpHeadFt, 2)} ft)` : ""}`, r.hydraulics.pumpHeadCompliant ? `H_f = ${fmt(r.hydraulics.frictionHeadFt, 2)} ft + H_bal = ${fmt(r.hydraulics.staticBalancingLossFt, 2)} ft` : "FAIL (provided head below TDH)"],
        ["ASHRAE 90.1 / IECC insulation", r.compliance.allInsulationCompliant ? "PASS" : `FAIL (${r.compliance.nonCompliantInsulationSegments.join(", ")})`, "Min 1.0 in. (< 1.5 in. pipe), min 1.5 in. (>= 1.5 in. pipe)"],
        ["Erosion-corrosion velocity", r.compliance.velocityCompliant ? (r.velocity.copperHighTempCaution ? "PASS (CAUTION > 3.0 fps)" : "PASS") : `FAIL (${r.compliance.velocityExceedanceSegments.join(", ")})`, `Governing ${fmt(r.velocity.governingVelocityFps, 2)} fps vs <= ${fmt(r.velocity.governingLimitFps, 1)} fps limit`],
        ["Circulator power & annual energy", `${fmt(r.hydraulics.pumpInputW, 1)} W (${fmt(r.hydraulics.pumpInputHp, 4)} hp), ${fmt(r.hydraulics.annualPumpKwh, 1)} kWh/yr`, `eff = ${fmt(r.hydraulics.pumpEfficiency * 100, 0)}% over ${fmt(r.thermal.annualOperatingHours, 0)} hr/yr`],
        ["Annual standby heat loss", `${fmt(r.thermal.annualStandbyLossMmbtu, 2)} MMBtu/yr (${fmt(r.thermal.annualStandbyLossKwh, 0)} kWh_th/yr)`, "Provide ASHRAE 90.1 §6.5.4.1 / IECC C404.6.1.1 automatic pump controls"],
        ...(r.compliance.legionellaRiskAdvisory
          ? [["ASHRAE 188 temperature advisory", "WARNING (< 120 °F)", `Supply ${fmt(r.thermal.supplyTempF, 1)} °F increases Legionella growth risk`]]
          : []),
        ...(r.compliance.highTempScaldAdvisory
          ? [["Scald protection advisory", "WARNING (> 145 °F)", `Supply ${fmt(r.thermal.supplyTempF, 1)} °F requires ASSE 1017 mixing valve`]]
          : []),
      ],
    },
  ];

  return {
    template: DHW_RECIRC_SHEET_ID,
    title: cleanText(`DHW Recirculation Loop Sizing (ASPE / ASHRAE 90.1)${titleSuffix ? ` - ${titleSuffix}` : ""}`),
    inputs,
    lookups: [],
    steps,
    checks: [],
    sections,
    citations: [
      { section: "ASPE Vol. 2", edition: "Plumbing Engineering Design Handbook", note: `Cylindrical heat loss (h_o = ${r.thermal.surfaceFilmHo} Btu/(hr.ft2.F)), Q = Q_loss / (C_w * dT), Hazen-Williams head loss, and CDA copper velocity limits (<= 4.0 fps > 120 F; <= 3.0 fps recommended >= 140 F)` },
      { section: "ASHRAE 90.1-2022 / IECC", edition: "Table 6.8.3-1 / C404.4 & §6.5.4.1 / C404.6.1.1", note: "Min 1.0 in. (< 1.5 in. pipe) and 1.5 in. (>= 1.5 in. pipe) insulation; automatic aquastat, timer, or demand pump controls required" },
      { section: "ASHRAE Standard 188", edition: "Legionella Risk Management", note: "Maintain DHW circulation >= 120 F (typically 140 F supply with ASSE 1017 master mixing valve)" },
    ],
    result: { key: "tdh_total", label: "Total dynamic head (ft w.c.)" },
  };
}

export const DHW_RECIRC_TEMPLATE: CalcSheetTemplateRow = {
  id: DHW_RECIRC_SHEET_ID,
  label: "DHW recirculation loop (ASPE / ASHRAE 90.1)",
  discipline: "plumbing",
  build: (model, request) => dhwRecircSheetSpec(request, model),
  // All loop inputs live on the block options: no model element edit changes what it prints.
  additionalReads: () => () => false,
};
