// SPDX-License-Identifier: Apache-2.0
import type { CalcSheetBuildRequest, CalcSheetInput, CalcSheetSpec, CalcSheetStep, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import { round } from "@permitzip/bim-calc";
import { EXPANSION_TANK_SIZING_CALC_ID } from "../calc/plumbing/expansion-tank-sizing-id";
import {
  expansionTankSizingInputSchema,
  runExpansionTankSizing,
  type ExpansionTankSizingInput,
  type ReliefValveStatus,
} from "../calc/plumbing/expansion-tank-sizing";

/**
 * `plumbing.expansion_tank_sizing` as a live calculation block on a sheet.
 * Every input lives directly on the block's flat options; validates and solves
 * through the exact same Zod schema and solver as `CALC_POINT` so script and
 * sheet outputs cannot diverge.
 */
export const EXPANSION_TANK_SIZING_SHEET_ID = EXPANSION_TANK_SIZING_CALC_ID;

export const EXPANSION_TANK_SIZING_OPTION_KEYS = [
  "system_mode",
  "system_volume_gal",
  "heater_volume_gal",
  "piping_volume_gal",
  "fluid",
  "glycol_pct",
  "t_min_f",
  "t_max_f",
  "pipe_material",
  "tank_type",
  "p_fill_psig",
  "p_max_psig",
  "static_height_ft",
  "min_top_psig",
  "relief_valve_psig",
  "relief_elevation_diff_ft",
  "elevation_ft",
  "safety_factor_pct",
  "selected_tank_gal",
  "selected_acceptance_gal",
  "mark",
] as const;

const KNOWN_KEYS = new Set<string>(EXPANSION_TANK_SIZING_OPTION_KEYS);

const fmt = (v: number, digits = 2): string =>
  round(v, digits).toLocaleString("en-US", { maximumFractionDigits: digits });

const safeText = (s: string): string => s.replace(/\|/g, "/").replace(/§/g, "Sec. ");

const typed = (key: string, label: string, unit: string, value: number, basis: string, maximumFractionDigits = 4): CalcSheetInput => ({
  key,
  label: safeText(label),
  unit,
  bind: { from: "typed", value },
  basis: safeText(basis),
  maximumFractionDigits,
});

const RELIEF_STATUS_WORD: Readonly<Record<ReliefValveStatus, string>> = {
  ok: "PASS (>= 10% margin)",
  tight_margin: "WARN (< 10% margin)",
  fail: "FAIL (exceeds relief setting)",
  not_checked: "Not checked",
};

/** Build flat `CalcBlockSpec` options for `plumbing.expansion_tank_sizing`. */
export function expansionTankSizingSheetOptions(
  inputs: ExpansionTankSizingInput,
  mark?: string,
): Record<string, string | number> {
  const out: Record<string, string | number> = {
    system_mode: inputs.system_mode,
    t_min_f: inputs.t_min_f,
    t_max_f: inputs.t_max_f,
    p_max_psig: inputs.p_max_psig,
  };
  if (inputs.system_volume_gal !== undefined) out.system_volume_gal = inputs.system_volume_gal;
  if (inputs.heater_volume_gal !== undefined) out.heater_volume_gal = inputs.heater_volume_gal;
  if (inputs.piping_volume_gal !== undefined) out.piping_volume_gal = inputs.piping_volume_gal;
  if (inputs.fluid !== undefined) out.fluid = inputs.fluid;
  if (inputs.glycol_pct !== undefined) out.glycol_pct = inputs.glycol_pct;
  if (inputs.pipe_material !== undefined) out.pipe_material = inputs.pipe_material;
  if (inputs.tank_type !== undefined) out.tank_type = inputs.tank_type;
  if (inputs.p_fill_psig !== undefined) out.p_fill_psig = inputs.p_fill_psig;
  if (inputs.static_height_ft !== undefined) out.static_height_ft = inputs.static_height_ft;
  if (inputs.min_top_psig !== undefined) out.min_top_psig = inputs.min_top_psig;
  if (inputs.relief_valve_psig !== undefined) out.relief_valve_psig = inputs.relief_valve_psig;
  if (inputs.relief_elevation_diff_ft !== undefined) out.relief_elevation_diff_ft = inputs.relief_elevation_diff_ft;
  if (inputs.elevation_ft !== undefined) out.elevation_ft = inputs.elevation_ft;
  if (inputs.safety_factor_pct !== undefined) out.safety_factor_pct = inputs.safety_factor_pct;
  if (inputs.selected_tank_gal !== undefined) out.selected_tank_gal = inputs.selected_tank_gal;
  if (inputs.selected_acceptance_gal !== undefined) out.selected_acceptance_gal = inputs.selected_acceptance_gal;
  if (mark !== undefined && mark.trim().length > 0) out.mark = mark.trim();
  return out;
}

/** Parse flat sheet options into the calc's input shape; refuses unknown keys fail-closed. */
export function expansionTankSizingInputsFromOptions(
  options: Readonly<Record<string, unknown>> | undefined,
): { readonly inputs: Record<string, unknown>; readonly mark?: string } | { readonly refused: string } {
  const opts = options ?? {};
  const unknown = Object.keys(opts)
    .filter((k) => !KNOWN_KEYS.has(k))
    .sort();
  if (unknown.length > 0) {
    return {
      refused: `The thermal expansion tank sizing block doesn't take ${unknown.join(", ")}.`,
    };
  }
  const inputs: Record<string, unknown> = {};
  for (const key of EXPANSION_TANK_SIZING_OPTION_KEYS) {
    if (key === "mark") continue;
    if (opts[key] !== undefined) inputs[key] = opts[key];
  }
  const mark = typeof opts.mark === "string" && opts.mark.trim().length > 0 ? opts.mark.trim() : undefined;
  return { inputs, ...(mark !== undefined ? { mark } : {}) };
}

export function expansionTankSizingSheetSpec(
  request: CalcSheetBuildRequest,
): CalcSheetSpec | { readonly refused: string } {
  const read = expansionTankSizingInputsFromOptions(request.options);
  if ("refused" in read) return read;
  const parsed = expansionTankSizingInputSchema.safeParse(read.inputs);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      refused: `The thermal expansion tank sizing block's options aren't valid: ${first ? `${first.path.join(".") || "options"}: ${first.message}` : "check inputs"}`,
    };
  }
  const out = runExpansionTankSizing(parsed.data);
  const r = out.detail;

  const modeLabel = r.systemMode === "potable_dhw" ? "Potable DHW (IPC Sec. 607.3)" : "Closed-loop hydronic (ASHRAE Ch. 13)";
  const fluidLabel =
    r.fluid === "water"
      ? "Water (0% glycol)"
      : `${r.glycolPct}% ${r.fluid === "propylene_glycol" ? "propylene glycol" : "ethylene glycol"}`;
  const tankLabel = r.tankType === "diaphragm_bladder" ? "Diaphragm / bladder (precharged)" : "Plain steel compression";

  const inputs: CalcSheetInput[] = [
    typed(
      "system_volume",
      "System fluid volume Vs",
      "gal",
      round(r.systemVolumeGal, 2),
      r.heaterVolumeGal !== null
        ? `Heater ${fmt(r.heaterVolumeGal, 1)} + piping ${fmt(r.pipingVolumeGal ?? 0, 1)} gal`
        : modeLabel,
      2,
    ),
    typed("t_min", "Minimum temperature T_min", "degF", r.tMinF, fluidLabel, 1),
    typed("t_max", "Maximum temperature T_max", "degF", r.tMaxF, `Delta T = ${fmt(r.deltaTF, 1)} degF`, 1),
    typed(
      "net_expansion_gal",
      "Net thermal expansion Ve",
      "gal",
      round(r.netExpansionGal, 3),
      `${fmt(r.netExpansionFraction * 100, 3)}% net (pipe credit: ${r.pipeMaterial})`,
      3,
    ),
    typed("p_atm", "Atmospheric pressure Patm", "psi", round(r.atmosphericPressurePsia, 3), `Elevation ${fmt(r.elevationFt, 0)} ft`, 3),
    typed(
      "p_fill",
      "Fill pressure Pf at tank",
      "psi",
      round(r.pFillPsig, 2),
      r.fillPressureComputedFromStatic ? "Computed from static height + top margin" : "Given at tank",
      2,
    ),
    typed("p_max", "Maximum operating pressure Pmax", "psi", round(r.pMaxPsig, 2), "At tank elevation", 2),
    typed("acceptance_factor", "Acceptance factor Fa", "1", round(r.acceptanceFactor, 5), tankLabel, 5),
    typed(
      "required_acceptance",
      "Required acceptance volume",
      "gal",
      round(r.requiredAcceptanceGal, 3),
      r.safetyFactorPct > 0 ? `Includes ${fmt(r.safetyFactorPct, 1)}% safety factor` : "Unfactored net expansion",
      3,
    ),
    typed(
      "required_tank",
      "Required total tank volume Vt",
      "gal",
      round(r.requiredTankGal, 2),
      r.tankType === "plain_steel" ? "ASHRAE Eq. 12 plain steel (incl. 0.02*Vs air)" : "Ve / Fa",
      2,
    ),
  ];

  const steps: CalcSheetStep[] = [
    { key: "p_fill_abs", label: "Absolute fill pressure P1 = Pf + Patm", formula: "{p_fill} + {p_atm}", unit: "psi" },
    { key: "p_max_abs", label: "Absolute maximum pressure P2 = Pmax + Patm", formula: "{p_max} + {p_atm}", unit: "psi" },
    { key: "required_tank_out", label: "Required total tank volume Vt", formula: "{required_tank}", unit: "gal" },
  ];

  const expansionRows: string[][] = [
    ["Fluid", fluidLabel, `v1 = ${fmt(r.specificVolumeMinFt3Lb, 5)} / v2 = ${fmt(r.specificVolumeMaxFt3Lb, 5)} ft3/lb`],
    ["Fluid expansion", `${fmt(r.fluidExpansionFraction * 100, 3)}%`, r.fluid === "water" ? "IAPWS-95 saturated water" : `${fmt(r.glycolExpansionMultiplier, 2)}x pure water`],
    ["Pipe offset (3*alpha*dT)", `${fmt(r.pipeExpansionFraction * 100, 3)}%`, r.pipeMaterial === "none" ? "Omitted (conservative)" : `${r.pipeMaterial} (alpha = ${r.pipeAlphaPerF.toExponential(2)} /degF)`],
    ["Net expansion Ve", `${fmt(r.netExpansionGal, 3)} gal`, `${fmt(r.netExpansionFraction * 100, 3)}% of ${fmt(r.systemVolumeGal, 1)} gal`],
    ["Acceptance factor Fa", fmt(r.acceptanceFactor, 4), tankLabel],
    ["Recommended precharge", `${fmt(r.recommendedPrechargePsig, 1)} psig`, r.tankType === "diaphragm_bladder" ? "Match cold fill pressure Pf" : "Atmospheric (0 psig uncharged)"],
  ];

  const checkRows: string[][] = [
    [
      "Total tank volume",
      `${fmt(r.requiredTankGal, 2)} gal`,
      r.selectedTankGal !== null ? `${fmt(r.selectedTankGal, 2)} gal` : "Not selected",
      r.tankVolumePass === null
        ? "Sizing only"
        : `${fmt((r.tankVolumeUtilization ?? 0) * 100, 1)}% ${r.tankVolumePass ? "PASS" : "FAIL"}`,
    ],
    [
      "Acceptance volume",
      `${fmt(r.requiredAcceptanceGal, 2)} gal`,
      r.selectedAcceptanceGal !== null ? `${fmt(r.selectedAcceptanceGal, 2)} gal` : "Not selected",
      r.acceptanceVolumePass === null
        ? "Sizing only"
        : `${fmt((r.acceptanceUtilization ?? 0) * 100, 1)}% ${r.acceptanceVolumePass ? "PASS" : "FAIL"}`,
    ],
    [
      "Relief valve margin",
      r.reliefValvePsig !== null ? `<= ${fmt(r.reliefValvePsig * 0.9, 1)} psig (90%)` : "Not given",
      r.reliefValvePsig !== null
        ? `${fmt(r.pressureAtReliefValvePsig, 1)} / ${fmt(r.reliefValvePsig, 1)} psig`
        : "Not checked",
      RELIEF_STATUS_WORD[r.reliefValveStatus],
    ],
  ];

  if (r.staticHeightFt !== null && r.minFillFromStaticPsig !== null) {
    checkRows.push([
      "Static head fill",
      `>= ${fmt(r.minFillFromStaticPsig, 1)} psig`,
      `${fmt(r.pFillPsig, 1)} psig (${fmt(r.staticHeightFt, 0)} ft)`,
      r.staticHeadPass ? "PASS" : "FAIL",
    ]);
  }

  const overallSummary =
    r.passes === true
      ? "PASS (all tank volume, acceptance, relief-valve, and static-head checks met)"
      : r.passes === false
        ? "FAIL (one or more tank volume, acceptance, relief-valve, or static-head checks exceeded)"
        : "SIZING ONLY (provide selected_tank_gal and/or relief_valve_psig for PASS/FAIL verification)";

  const sections: NonNullable<CalcSheetSpec["sections"]>[number][] = [
    {
      title: "Expansion & acceptance breakdown",
      headers: ["Parameter", "Value", "Basis"],
      rows: expansionRows,
    },
    {
      title: "Tank selection & pressure checks",
      headers: ["Check", "Required / limit", "Provided / actual", "Status"],
      rows: checkRows,
    },
  ];

  if (out.issues.length > 0) {
    sections.push({
      title: "Findings & warnings",
      headers: ["Level", "Note"],
      rows: out.issues.map((iss) => [iss.severity.toUpperCase(), safeText(iss.message)]),
    });
  }

  return {
    template: EXPANSION_TANK_SIZING_SHEET_ID,
    title: safeText(
      `Thermal expansion tank sizing (${r.systemMode === "potable_dhw" ? "IPC Sec. 607.3" : "ASHRAE Ch. 13"})${read.mark ? ` - ${read.mark}` : ""}`,
    ),
    inputs,
    lookups: [],
    steps,
    checks: [],
    citations: [
      {
        section: r.systemMode === "potable_dhw" ? "IPC 2021 Sec. 607.3 / ASPE" : "ASHRAE HVAC Systems & Equipment Ch. 13",
        note: "Net thermal expansion Ve = Vs * [(v2/v1 - 1) - 3*alpha*dT]; Vt = Ve / Fa (diaphragm/bladder) or (Ve + 0.02*Vs)/(Patm/P1 - Patm/P2) (plain steel).",
      },
      {
        section: r.fluid === "water" ? "ASHRAE Fundamentals (IAPWS-95)" : "ASHRAE Fundamentals Ch. 31",
        note:
          r.fluid === "water"
            ? "Saturated liquid water density and specific volume across 32 to 250 degF."
            : "Inhibited aqueous propylene/ethylene glycol solution density across 0 to 50% by volume, 32 to 250 degF.",
      },
      {
        section: "ASME BPVC Section VIII",
        note: "Verify maximum operating pressure at relief valve does not exceed set pressure (recommended <= 90% of relief setting).",
      },
      { section: "Status", note: overallSummary },
    ],
    sections,
    result: { key: "required_tank_out", label: "Required total tank volume Vt" },
  };
}

export const EXPANSION_TANK_SIZING_TEMPLATE: CalcSheetTemplateRow = {
  id: EXPANSION_TANK_SIZING_SHEET_ID,
  label: "Thermal expansion tank sizing (IPC 607.3 / ASHRAE Ch. 13)",
  discipline: "plumbing",
  build: (_model, request) => expansionTankSizingSheetSpec(request),
  // Every input is on the block: no element edit changes what it prints.
  additionalReads: () => () => false,
};
