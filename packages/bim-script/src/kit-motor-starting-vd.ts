// SPDX-License-Identifier: Apache-2.0
import { optionPieces } from "@permitzip/bim-kernel/calc-sheets";
import { round } from "@permitzip/bim-calc";
import type { Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { documents } from "./kit-documents";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

/**
 * `electrical.motorStartingVd` and `electrical.motorStartingVdBlock`:
 * IEEE Std 399 (Brown Book) & NEC Table 430.7(B) / NEMA MG 1 motor starting
 * voltage dip, locked-rotor inrush, effective starting torque, and
 * reduced-voltage starter sizing (`electrical.motor_starting_vd`) plus its live
 * calc sheet block. Validates options up front, calls `ctx.calc`, and places
 * the live block via `documents.placeCalcBlock`.
 */

export type NemaMotorCodeLetter =
  | "A"
  | "B"
  | "C"
  | "D"
  | "E"
  | "F"
  | "G"
  | "H"
  | "J"
  | "K"
  | "L"
  | "M"
  | "N"
  | "P"
  | "R"
  | "S"
  | "T"
  | "U"
  | "V";

export type MotorStarterType =
  | "dol"
  | "part_winding"
  | "autotransformer_80"
  | "autotransformer_65"
  | "soft_starter"
  | "wye_delta"
  | "autotransformer_50"
  | "vfd";

export interface MotorStartingVdSpec {
  /** Motor rated horsepower (0.5 to 5000 hp). */
  readonly motor_hp: number;
  /** Three-phase nominal line-to-line voltage in volts (e.g. 208, 240, 480, 600, 4160). */
  readonly system_voltage_v: number;
  /** NEMA MG 1 / NEC Table 430.7(B) locked-rotor code letter (A..V, default "G"). */
  readonly nema_code_letter?: NemaMotorCodeLetter;
  /** Optional explicit motor full-load current (A). */
  readonly motor_fla_a?: number;
  /** Optional locked-rotor current multiplier times FLA. */
  readonly lra_multiplier?: number;
  /** Optional explicit full-voltage locked-rotor current LRA (A). */
  readonly locked_rotor_amps?: number;
  /** Motor locked-rotor starting power factor (default 0.30 for AC motors, 0.95 for VFD). */
  readonly starting_pf?: number;
  /** Starting method (default "dol"). */
  readonly starter_type?: MotorStarterType;
  /** Soft-starter line current limit as % of FLA (default 300). */
  readonly current_limit_pct?: number;
  /** VFD starting line current multiple of FLA (1.0..1.5, default 1.25). */
  readonly vfd_current_factor?: number;
  /** Supply transformer rated kVA. */
  readonly transformer_kva: number;
  /** Supply transformer nameplate %Z (default 5.75). */
  readonly transformer_z_pct?: number;
  /** Supply transformer X/R ratio (default 6.0). */
  readonly transformer_xr_ratio?: number;
  /** Optional upstream utility three-phase short-circuit MVA (omit for infinite bus). */
  readonly utility_fault_mva?: number;
  /** Upstream utility X/R ratio when utility_fault_mva is supplied (default 15.0). */
  readonly utility_xr_ratio?: number;
  /** Pre-existing running load on the transformer secondary / MCC bus in kVA (default 0). */
  readonly pre_existing_load_kva?: number;
  /** Power factor of pre-existing running bus load (default 0.85 lagging). */
  readonly pre_existing_load_pf?: number;
  /** One-way motor feeder length from MCC bus to motor terminals in feet (default 0). */
  readonly feeder_length_ft?: number;
  /** Feeder conductor AC resistance in ohms per 1,000 ft (default 0). */
  readonly feeder_r_ohm_per_kft?: number;
  /** Feeder conductor reactance in ohms per 1,000 ft (default 0). */
  readonly feeder_x_ohm_per_kft?: number;
  /** Number of parallel conductor sets per phase (default 1). */
  readonly parallel_sets?: number;
  /** True when lighting shares the transformer secondary bus (tightens default max_bus_dip_pct to 5%). */
  readonly shared_lighting_bus?: boolean;
  /** Maximum allowable MCC / transformer bus dip (%) (default 5% if shared_lighting_bus else 10%). */
  readonly max_bus_dip_pct?: number;
  /** Maximum allowable motor terminal dip (%) (default 20%, i.e. >= 80% terminal voltage). */
  readonly max_terminal_dip_pct?: number;
  /** Optional minimum required effective starting torque ratio (T_eff / T_LRT). */
  readonly min_starting_torque_ratio?: number;
  /** Optional equipment tag or motor description. */
  readonly motor_label?: string;
}

export interface MotorStartingImpedanceSummary {
  readonly rOhm: number;
  readonly xOhm: number;
  readonly zOhm: number;
}

export interface MotorStarterComparisonRow {
  readonly starterType: MotorStarterType;
  readonly label: string;
  readonly lineCurrentFactor: number;
  readonly torqueFactor: number;
  readonly startingPf: number;
  readonly startingKvaRated: number;
  readonly startingCurrentRatedA: number;
  readonly actualStartingCurrentA: number;
  readonly startingKvaActual: number;
  readonly busVoltagePu: number;
  readonly busVoltageDipPct: number;
  readonly incrementalBusDipPct: number;
  readonly terminalVoltagePu: number;
  readonly terminalVoltagePct: number;
  readonly terminalVoltageDipPct: number;
  readonly effectiveTorqueRatio: number;
  readonly kvaBaseBusDipPct: number;
  readonly busDipPass: boolean;
  readonly terminalDipPass: boolean;
  readonly torquePass: boolean;
  readonly status: "PASS" | "FAIL";
}

export interface MotorStartingVdResult {
  readonly runKey: string;
  readonly status: "PASS" | "FAIL";
  readonly motorFlaA: number;
  readonly lockedRotorKva: number;
  readonly lockedRotorAmps: number;
  readonly lraToFlaRatio: number;
  readonly starterType: MotorStarterType;
  readonly startingKvaRated: number;
  readonly startingCurrentRatedA: number;
  readonly actualStartingCurrentA: number;
  readonly busVoltageDipPct: number;
  readonly incrementalBusDipPct: number;
  readonly terminalVoltageDipPct: number;
  readonly terminalVoltagePct: number;
  readonly effectiveTorqueRatio: number;
  readonly kvaBaseBusDipPct: number;
  readonly recommendedStarter: MotorStarterType | null;
  readonly limits: {
    readonly sharedLightingBus: boolean;
    readonly maxBusDipPct: number;
    readonly maxTerminalDipPct: number;
    readonly minTerminalVoltagePct: number;
    readonly minStartingTorqueRatio: number | null;
  };
  readonly impedances: {
    readonly utility: MotorStartingImpedanceSummary;
    readonly transformer: MotorStartingImpedanceSummary;
    readonly sourceTotal: MotorStartingImpedanceSummary;
    readonly feeder: MotorStartingImpedanceSummary;
    readonly motorStarting: MotorStartingImpedanceSummary;
    readonly transformerScKva: number;
    readonly preExistingLoadKva: number;
    readonly preStartBusVoltagePu: number;
  };
  readonly starterComparison: readonly MotorStarterComparisonRow[];
  readonly warnings: readonly string[];
  readonly assumptions: readonly string[];
}

export interface MotorStartingVdBlockSpec {
  /** Target sheet id or number (e.g. "E-709"). */
  readonly sheet: string;
  /** Top-left placement corner on the sheet. */
  readonly at: { readonly x: Measure; readonly y: Measure };
  /** IEEE Std 399 motor starting voltage dip inputs. */
  readonly inputs: MotorStartingVdSpec;
  /** Optional title heading above the live calc block. */
  readonly title?: string;
  /** Optional equipment mark appended to the block heading (e.g. "CHWP-1"). */
  readonly mark?: string;
  /** Optional drawing item id. */
  readonly id?: string;
  /** Optional text size for the placed table. */
  readonly textSize?: Measure;
}

export interface MotorStartingVdBlockResult {
  readonly itemId: string;
  readonly template: "electrical.motor_starting_vd";
  readonly options: Readonly<Record<string, string>>;
  readonly result: MotorStartingVdResult;
}

const MOTOR_STARTING_VD_OPTIONS = knownOptionKeys<MotorStartingVdSpec>({
  motor_hp: true,
  system_voltage_v: true,
  nema_code_letter: true,
  motor_fla_a: true,
  lra_multiplier: true,
  locked_rotor_amps: true,
  starting_pf: true,
  starter_type: true,
  current_limit_pct: true,
  vfd_current_factor: true,
  transformer_kva: true,
  transformer_z_pct: true,
  transformer_xr_ratio: true,
  utility_fault_mva: true,
  utility_xr_ratio: true,
  pre_existing_load_kva: true,
  pre_existing_load_pf: true,
  feeder_length_ft: true,
  feeder_r_ohm_per_kft: true,
  feeder_x_ohm_per_kft: true,
  parallel_sets: true,
  shared_lighting_bus: true,
  max_bus_dip_pct: true,
  max_terminal_dip_pct: true,
  min_starting_torque_ratio: true,
  motor_label: true,
});

const MOTOR_STARTING_VD_BLOCK_OPTIONS = knownOptionKeys<MotorStartingVdBlockSpec>({
  sheet: true,
  at: true,
  inputs: true,
  title: true,
  mark: true,
  id: true,
  textSize: true,
});

interface RawMotorStartingVdDetail {
  readonly motor: {
    readonly flaA: number;
    readonly lockedRotorKva: number;
    readonly lockedRotorAmps: number;
    readonly lraToFlaRatio: number;
  };
  readonly impedances: MotorStartingVdResult["impedances"];
  readonly limits: MotorStartingVdResult["limits"];
  readonly selected: MotorStarterComparisonRow;
  readonly recommendedStarter: MotorStarterType | null;
  readonly starterComparison: readonly MotorStarterComparisonRow[];
  readonly warnings: readonly string[];
  readonly assumptions: readonly string[];
}

/**
 * Runs the registered IEEE Std 399 / NEC Table 430.7(B) / NEMA MG 1 motor
 * starting voltage dip calculation (`electrical.motor_starting_vd`) through
 * `ctx.calc`. Refuses unknown options and invalid inputs fail-closed.
 */
export function motorStartingVd(ctx: ScriptContext, spec: MotorStartingVdSpec): MotorStartingVdResult {
  assertKnownOptions(spec, MOTOR_STARTING_VD_OPTIONS, "electrical.motorStartingVd");
  const outcome = ctx.calc({ calc: "electrical.motor_starting_vd", inputs: spec });
  if (!outcome.ok) throw new ScriptRunError(`electrical.motorStartingVd: ${outcome.reason}`);
  const errIssue = outcome.run.issues.find((i) => i.severity === "error");
  if (errIssue) throw new ScriptRunError(`electrical.motorStartingVd: ${errIssue.message}`);
  const detail = outcome.run.detail as RawMotorStartingVdDetail | null;
  if (!detail || typeof detail !== "object") {
    throw new ScriptRunError("electrical.motorStartingVd: calculation returned no structured detail.");
  }
  const s = detail.selected;
  return {
    runKey: outcome.run.runKey,
    status: s.status,
    motorFlaA: round(detail.motor.flaA, 2),
    lockedRotorKva: round(detail.motor.lockedRotorKva, 2),
    lockedRotorAmps: round(detail.motor.lockedRotorAmps, 2),
    lraToFlaRatio: round(detail.motor.lraToFlaRatio, 3),
    starterType: s.starterType,
    startingKvaRated: round(s.startingKvaRated, 2),
    startingCurrentRatedA: round(s.startingCurrentRatedA, 2),
    actualStartingCurrentA: round(s.actualStartingCurrentA, 2),
    busVoltageDipPct: round(s.busVoltageDipPct, 2),
    incrementalBusDipPct: round(s.incrementalBusDipPct, 2),
    terminalVoltageDipPct: round(s.terminalVoltageDipPct, 2),
    terminalVoltagePct: round(s.terminalVoltagePct, 2),
    effectiveTorqueRatio: round(s.effectiveTorqueRatio, 4),
    kvaBaseBusDipPct: round(s.kvaBaseBusDipPct, 2),
    recommendedStarter: detail.recommendedStarter,
    limits: detail.limits,
    impedances: detail.impedances,
    starterComparison: detail.starterComparison,
    warnings: detail.warnings,
    assumptions: detail.assumptions,
  };
}

/**
 * Validates and runs the IEEE Std 399 motor starting voltage dip calculation,
 * encodes chunked calc-block options (`ms0`, `ms1`, ...), and places the live
 * `electrical.motor_starting_vd` calc sheet block on `spec.sheet` at `spec.at`.
 */
export function motorStartingVdBlock(ctx: ScriptContext, spec: MotorStartingVdBlockSpec): MotorStartingVdBlockResult {
  assertKnownOptions(spec, MOTOR_STARTING_VD_BLOCK_OPTIONS, "electrical.motorStartingVdBlock");
  if (typeof spec.sheet !== "string" || spec.sheet.trim().length === 0) {
    throw new ScriptRunError("electrical.motorStartingVdBlock: sheet must be a non-empty sheet id or sheet number.");
  }
  if (!spec.at || typeof spec.at !== "object") {
    throw new ScriptRunError("electrical.motorStartingVdBlock: at must be a sheet coordinate { x, y }.");
  }
  assertKnownOptions(spec.inputs, MOTOR_STARTING_VD_OPTIONS, "electrical.motorStartingVdBlock inputs");

  const result = motorStartingVd(ctx, spec.inputs);
  const options: Record<string, string> = optionPieces("ms", JSON.stringify(spec.inputs));
  if (spec.mark !== undefined && spec.mark.trim().length > 0) {
    options.mark = spec.mark.trim();
  }
  const suffix = spec.mark?.trim() || spec.inputs.motor_label?.trim();
  const title =
    spec.title ??
    `IEEE STD 399 MOTOR STARTING VOLTAGE DIP${suffix ? ` - ${suffix}` : ""} (${result.status})`;
  const itemId = documents.placeCalcBlock(ctx, spec.sheet, "electrical.motor_starting_vd", spec.at, {
    title,
    caption: "IEEE Std 399 motor starting voltage dip",
    options,
    ...(spec.id !== undefined ? { id: spec.id } : {}),
    ...(spec.textSize !== undefined ? { textSize: spec.textSize } : {}),
  });
  return {
    itemId,
    template: "electrical.motor_starting_vd",
    options,
    result,
  };
}
