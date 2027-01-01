// SPDX-License-Identifier: Apache-2.0
import {
  optionPieces,
  readOptionPieces,
  type CalcSheetBuildRequest,
  type CalcSheetInput,
  type CalcSheetSpec,
  type CalcSheetTemplateRow,
} from "@permitzip/bim-kernel/calc-sheets";
import { round } from "@permitzip/bim-calc";
import {
  MOTOR_STARTING_VD_SHEET_ID,
  MOTOR_STARTER_LABELS,
  MotorStartingVdInputError,
  motorStartingVdInputSchema,
  runMotorStartingVd,
  type MotorStartingVdInput,
} from "../calc/motor-starting-vd";

export { MOTOR_STARTING_VD_SHEET_ID };

const OPTION_PREFIX = "ms";
const KNOWN_EXTRA_KEYS = new Set(["mark", "useBuiltinFallback"]);

/**
 * Encodes a validated `MotorStartingVdInput` into chunked flat calc-block options
 * (`ms0`, `ms1`, ..., each <= 400 chars per kernel `CALC_OPTION_LENGTH`) plus optional `mark`.
 */
export function motorStartingVdSheetOptions(
  input: MotorStartingVdInput,
  extra: { readonly mark?: string } = {},
): Readonly<Record<string, string>> {
  const parsed = motorStartingVdInputSchema.parse(input);
  const out: Record<string, string> = optionPieces(OPTION_PREFIX, JSON.stringify(parsed));
  if (extra.mark !== undefined && extra.mark.trim().length > 0) {
    out.mark = extra.mark.trim();
  }
  return out;
}

/** Decodes chunked calc-block options back to a validated `MotorStartingVdInput`. Refuses unknown keys or corrupted JSON. */
export function motorStartingVdInputFromOptions(
  options: Readonly<Record<string, unknown>> | undefined,
): { readonly input: MotorStartingVdInput; readonly mark?: string } | { readonly refused: string } {
  const opts = options ?? {};
  const unknown = Object.keys(opts)
    .filter((k) => !KNOWN_EXTRA_KEYS.has(k) && !/^ms\d+$/.test(k))
    .sort();
  if (unknown.length > 0) {
    return {
      refused: `Motor starting voltage dip block does not accept option(s): ${unknown.join(", ")}. Build options with electrical.motorStartingVdBlock or motorStartingVdSheetOptions.`,
    };
  }
  const encoded = readOptionPieces(opts, OPTION_PREFIX);
  if (encoded === null) {
    return {
      refused:
        "Motor starting voltage dip block has no input payload (ms0..). Place it with electrical.motorStartingVdBlock or supply motorStartingVdSheetOptions(input).",
    };
  }
  if (typeof encoded !== "string") return encoded;
  let raw: unknown;
  try {
    raw = JSON.parse(encoded);
  } catch {
    return { refused: "Motor starting voltage dip block payload (ms0..) is not valid JSON." };
  }
  const parsed = motorStartingVdInputSchema.safeParse(raw);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      refused: `Motor starting voltage dip block inputs are invalid: ${first ? `${first.path.join(".") || "inputs"}: ${first.message}` : "check inputs"}`,
    };
  }
  const mark = typeof opts.mark === "string" && opts.mark.trim().length > 0 ? opts.mark.trim() : undefined;
  return { input: parsed.data, ...(mark !== undefined ? { mark } : {}) };
}

function fmt(n: number, digits = 2): string {
  return round(n, digits).toFixed(digits);
}

/**
 * Builds the live `electrical.motor_starting_vd` calculation sheet block:
 * - Motor, Source & Voltage Dip Summary inputs
 * - Source & Feeder Impedance Summary
 * - Reduced-Voltage Starter Comparison Schedule (all 8 starter types)
 * - Warnings (when any limit is violated or marginal)
 */
export function motorStartingVdSheetSpec(
  request: CalcSheetBuildRequest,
): CalcSheetSpec | { readonly refused: string } {
  const decoded = motorStartingVdInputFromOptions(request.options);
  if ("refused" in decoded) return decoded;

  let detail: ReturnType<typeof runMotorStartingVd>["detail"];
  try {
    detail = runMotorStartingVd(decoded.input).detail;
  } catch (err) {
    if (err instanceof MotorStartingVdInputError) return { refused: err.message };
    throw err;
  }

  const { motor, impedances, limits, selected, recommendedStarter, starterComparison } = detail;
  const typed = (key: string, label: string, unit: string, value: number, basis: string, digits = 2): CalcSheetInput => ({
    key,
    label,
    unit,
    bind: { from: "typed", value },
    basis,
    maximumFractionDigits: digits,
  });

  const inputs: CalcSheetInput[] = [
    typed("motor_hp", "Motor rating", "hp", motor.hp, `${motor.systemVoltageV} V 3-ph, NEMA Code ${motor.nemaCodeLetter} (${motor.kvaPerHp.toFixed(2)} kVA/hp)`, 1),
    typed("motor_fla", "Full-load current (FLA)", "A", round(motor.flaA, 2), motor.flaBasis, 1),
    typed("locked_rotor_kva", "Full-voltage locked-rotor kVA", "kVA", round(motor.lockedRotorKva, 2), `LRA = ${fmt(motor.lockedRotorAmps, 1)} A (${fmt(motor.lraToFlaRatio, 2)}x FLA)`, 1),
    typed("starting_kva", "Starter-adjusted starting kVA", "kVA", round(selected.startingKvaRated, 2), `${selected.label}, k_I=${fmt(selected.lineCurrentFactor, 3)}, PF=${fmt(selected.startingPf, 2)}`, 1),
    typed("starting_current", "Actual starting current", "A", round(selected.actualStartingCurrentA, 1), `Depressed-voltage inrush (rated-V ${fmt(selected.startingCurrentRatedA, 1)} A)`, 1),
    typed("bus_dip", "MCC / transformer bus dip", "%", round(selected.busVoltageDipPct, 2), `Limit <= ${fmt(limits.maxBusDipPct, 1)}%${limits.sharedLightingBus ? " (shared lighting bus)" : ""}; kVA-base check ${fmt(selected.kvaBaseBusDipPct, 2)}%`, 2),
    typed("term_dip", "Motor terminal voltage dip", "%", round(selected.terminalVoltageDipPct, 2), `Limit <= ${fmt(limits.maxTerminalDipPct, 1)}% (min ${fmt(limits.minTerminalVoltagePct, 1)}% terminal V)`, 2),
    typed("term_voltage", "Motor terminal voltage", "%", round(selected.terminalVoltagePct, 2), `Bus V = ${fmt(selected.busVoltagePu * 100, 2)}%, terminal V = ${fmt(selected.terminalVoltagePct, 2)}%`, 2),
    typed("eff_torque", "Effective starting torque ratio", "1", round(selected.effectiveTorqueRatio, 3), `T_eff / T_LRT = (V_term_pu)^2 x ${fmt(selected.torqueFactor, 3)}${limits.minStartingTorqueRatio !== null ? ` (req >= ${fmt(limits.minStartingTorqueRatio, 2)})` : ""}`, 3),
  ];

  const impedanceRows: readonly (readonly string[])[] = [
    ["Utility Source", fmt(impedances.utility.rOhm, 5), fmt(impedances.utility.xOhm, 5), fmt(impedances.utility.zOhm, 5)],
    ["Supply Transformer", fmt(impedances.transformer.rOhm, 5), fmt(impedances.transformer.xOhm, 5), fmt(impedances.transformer.zOhm, 5)],
    ["Total Source to Bus", fmt(impedances.sourceTotal.rOhm, 5), fmt(impedances.sourceTotal.xOhm, 5), fmt(impedances.sourceTotal.zOhm, 5)],
    ["Motor Feeder", fmt(impedances.feeder.rOhm, 5), fmt(impedances.feeder.xOhm, 5), fmt(impedances.feeder.zOhm, 5)],
    ["Motor + Starter (Locked Rotor)", fmt(impedances.motorStarting.rOhm, 5), fmt(impedances.motorStarting.xOhm, 5), fmt(impedances.motorStarting.zOhm, 5)],
  ];

  const comparisonRows = starterComparison.map((r) => [
    r.starterType === selected.starterType ? `${r.label} *` : r.label,
    fmt(r.lineCurrentFactor, 2),
    fmt(r.startingKvaRated, 1),
    fmt(r.actualStartingCurrentA, 0),
    fmt(r.busVoltageDipPct, 2),
    fmt(r.terminalVoltagePct, 2),
    fmt(r.effectiveTorqueRatio, 2),
    r.status,
  ]);

  const summaryRows: readonly (readonly string[])[] = [
    ["Selected Starter", selected.label],
    ["MCC / Transformer Bus Dip", `${fmt(selected.busVoltageDipPct, 2)}% (limit <= ${fmt(limits.maxBusDipPct, 1)}%)`],
    ["Motor Terminal Voltage", `${fmt(selected.terminalVoltagePct, 2)}% (limit >= ${fmt(limits.minTerminalVoltagePct, 1)}%)`],
    ["Effective Torque Ratio (T_eff / T_LRT)", fmt(selected.effectiveTorqueRatio, 3)],
    ["Recommended Compliant Starter", recommendedStarter ? `${MOTOR_STARTER_LABELS[recommendedStarter]} (${recommendedStarter})` : "None (upsize source or feeder)"],
    ["Overall Status", selected.status],
  ];

  const sections = [
    {
      title: "Circuit Impedance Summary (Ohms at Motor Voltage Base)",
      headers: ["Component", "R (ohm)", "X (ohm)", "Z (ohm)"],
      rows: impedanceRows,
    },
    {
      title: "Reduced-Voltage Starter Comparison (* = Selected)",
      headers: ["Starter", "kI", "kVA", "Amps", "Dip%", "V%", "T/T0", "Pass"],
      rows: comparisonRows,
    },
    {
      title: "Compliance & Starter Recommendation",
      headers: ["Parameter", "Value"],
      rows: summaryRows,
    },
    ...(detail.warnings.length > 0
      ? [
          {
            title: "Findings & Advisories",
            headers: ["#", "Finding"],
            rows: detail.warnings.map((w, idx) => [String(idx + 1), w]),
          },
        ]
      : []),
  ];

  const titleSuffix = decoded.mark ?? motor.label;
  return {
    template: MOTOR_STARTING_VD_SHEET_ID,
    title: `IEEE Std 399 Motor Starting Voltage Dip${titleSuffix ? ` - ${titleSuffix}` : ""} (${selected.status})`,
    inputs,
    lookups: [],
    steps: [
      { key: "term_v_out", label: "Motor terminal voltage during start (100 - dip)", formula: "100 - {term_dip}", unit: "%" },
    ],
    checks: [],
    citations: [
      { section: "IEEE Std 399 Ch. 9", edition: "1997", note: "Complex source + transformer + feeder + locked-rotor motor impedance voltage divider" },
      { section: "NEC Table 430.7(B)", edition: "2023", note: "NEMA code letter locked-rotor kVA/hp bands (conservative upper bound)" },
      { section: "NEMA MG 1", note: "Effective starting torque T_eff / T_LRT = (V_term_pu)^2 x k_torque_starter; 80% terminal voltage contactor dropout threshold" },
      { section: "Scope", note: "Static locked-rotor voltage dip check; dynamic acceleration time-torque curves and sub-cycle transient DC offset are out of scope." },
    ],
    sections,
    result: { key: "term_v_out", label: `Motor terminal voltage (${selected.status}) [%]` },
  };
}

export const MOTOR_STARTING_VD_TEMPLATE: CalcSheetTemplateRow = {
  id: MOTOR_STARTING_VD_SHEET_ID,
  label: "IEEE Std 399 motor starting voltage dip",
  discipline: "electrical",
  build: (_model, request) => motorStartingVdSheetSpec(request),
  // Self-contained inputs stored on the block: no model element edit alters the calculation.
  additionalReads: () => () => false,
};
