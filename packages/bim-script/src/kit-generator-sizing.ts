// SPDX-License-Identifier: Apache-2.0
import {
  GENERATOR_SIZING_CALC_ID,
  generatorSizingInputSchema,
  generatorSizingSheetOptions,
  type GeneratorAspiration,
  type GeneratorDuty,
  type GeneratorFuel,
  type GeneratorFuelLoadBasis,
  type GeneratorFuelResult,
  type GeneratorGoverningCriterion,
  type GeneratorLoadResult,
  type GeneratorSizingResult,
  type GeneratorStepResult,
  type MotorStartingMethod,
  type NemaCodeLetter,
} from "@permitzip/bim-pack-electrical";
import type { RunResult } from "@permitzip/bim-calc";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { ScriptRunError, type ScriptContext } from "./context";

export type {
  GeneratorAspiration,
  GeneratorDuty,
  GeneratorFuel,
  GeneratorFuelLoadBasis,
  GeneratorFuelResult,
  GeneratorGoverningCriterion,
  GeneratorLoadResult,
  GeneratorSizingResult,
  GeneratorStepResult,
  MotorStartingMethod,
  NemaCodeLetter,
};

export interface GeneratorXdSourcedInput {
  readonly value: number;
  readonly source: string;
}

export interface GeneratorResistiveLoadSpec {
  readonly id: string;
  readonly label: string;
  readonly load_kind: "resistive_lighting";
  readonly running_kw: number;
  readonly running_pf?: number;
}

export interface GeneratorGeneralLoadSpec {
  readonly id: string;
  readonly label: string;
  readonly load_kind: "general_kva";
  readonly running_kw: number;
  readonly running_pf?: number;
}

export interface GeneratorUpsLoadSpec {
  readonly id: string;
  readonly label: string;
  readonly load_kind: "ups_nonlinear";
  readonly running_kw: number;
  readonly running_pf?: number;
  readonly harmonic_oversize_factor?: number;
}

export interface GeneratorMotorLoadSpec {
  readonly id: string;
  readonly label: string;
  readonly load_kind: "motor";
  readonly hp?: number;
  readonly running_kw?: number;
  readonly motor_efficiency?: number;
  readonly running_pf?: number;
  readonly nema_code_letter?: NemaCodeLetter;
  readonly lra_kva_per_hp?: number;
  readonly starting_method?: MotorStartingMethod;
  readonly starting_kva_multiplier?: number;
  readonly starting_pf?: number;
  readonly harmonic_oversize_factor?: number;
}

export type GeneratorLoadSpec =
  | GeneratorResistiveLoadSpec
  | GeneratorGeneralLoadSpec
  | GeneratorUpsLoadSpec
  | GeneratorMotorLoadSpec;

export interface GeneratorStepSpec {
  readonly label?: string;
  readonly loads: readonly GeneratorLoadSpec[];
}

export interface GeneratorSizingSpec {
  readonly voltage_v: number;
  readonly phases?: 1 | 3;
  readonly duty?: GeneratorDuty;
  readonly fuel?: GeneratorFuel;
  readonly aspiration?: GeneratorAspiration;
  readonly rated_pf?: number;
  readonly max_voltage_dip_pct?: number;
  readonly max_freq_dip_pct?: number;
  readonly xd_double_prime_pu?: number | GeneratorXdSourcedInput;
  readonly altitude_ft?: number;
  readonly ambient_temp_f?: number;
  readonly spare_capacity_pct?: number;
  readonly selected_gen_kw?: number;
  readonly selected_gen_skva?: number;
  readonly runtime_hours?: number;
  readonly fuel_load_basis?: GeneratorFuelLoadBasis;
  readonly tank_unusable_margin_pct?: number;
  readonly selected_tank_gal?: number;
  readonly steps: readonly GeneratorStepSpec[];
}

export interface GeneratorSizingCheckResult {
  readonly calc: "electrical.generator_sizing";
  readonly passes: boolean | null;
  readonly governingCriterion: GeneratorGoverningCriterion;
  readonly detail: GeneratorSizingResult;
  readonly calculation: RunResult;
}

export interface GeneratorSizingBlockSpec extends GeneratorSizingSpec {
  readonly mark?: string;
  readonly title?: string;
}

export interface GeneratorSizingBlockOptions {
  readonly template: "electrical.generator_sizing";
  readonly title: string;
  readonly options: Readonly<Record<string, string | number>>;
}

const SIZING_KEYS = knownOptionKeys<GeneratorSizingSpec>({
  voltage_v: true,
  phases: true,
  duty: true,
  fuel: true,
  aspiration: true,
  rated_pf: true,
  max_voltage_dip_pct: true,
  max_freq_dip_pct: true,
  xd_double_prime_pu: true,
  altitude_ft: true,
  ambient_temp_f: true,
  spare_capacity_pct: true,
  selected_gen_kw: true,
  selected_gen_skva: true,
  runtime_hours: true,
  fuel_load_basis: true,
  tank_unusable_margin_pct: true,
  selected_tank_gal: true,
  steps: true,
});

const BLOCK_KEYS = knownOptionKeys<GeneratorSizingBlockSpec>({
  voltage_v: true,
  phases: true,
  duty: true,
  fuel: true,
  aspiration: true,
  rated_pf: true,
  max_voltage_dip_pct: true,
  max_freq_dip_pct: true,
  xd_double_prime_pu: true,
  altitude_ft: true,
  ambient_temp_f: true,
  spare_capacity_pct: true,
  selected_gen_kw: true,
  selected_gen_skva: true,
  runtime_hours: true,
  fuel_load_basis: true,
  tank_unusable_margin_pct: true,
  selected_tank_gal: true,
  steps: true,
  mark: true,
  title: true,
});

const XD_KEYS = knownOptionKeys<GeneratorXdSourcedInput>({ value: true, source: true });
const STEP_KEYS = knownOptionKeys<GeneratorStepSpec>({ label: true, loads: true });

function assertNestedGeneratorSpec(spec: GeneratorSizingSpec, who: string): void {
  if (spec.xd_double_prime_pu !== undefined && typeof spec.xd_double_prime_pu === "object" && spec.xd_double_prime_pu !== null) {
    assertKnownOptions(spec.xd_double_prime_pu, XD_KEYS, `${who} xd_double_prime_pu`);
  }
  if (Array.isArray(spec.steps)) {
    spec.steps.forEach((step, idx) => {
      if (step && typeof step === "object") {
        assertKnownOptions(step, STEP_KEYS, `${who} steps[${idx}]`);
      }
    });
  }
}

/**
 * Run NFPA 110 / NEC Articles 700-702 / IEEE Std 446 / ISO 8528 standby &
 * emergency generator sizing (`electrical.generator_sizing`) via `ctx.calc`:
 * site altitude/ambient derating, ordered multi-step load sequencing with
 * NEMA MG 1 motor locked-rotor starting & alternator voltage dip, nonlinear
 * UPS harmonic oversizing, and NFPA 110 diesel tank / natural gas runtime.
 * Read only.
 */
export function generatorSizing(ctx: ScriptContext, spec: GeneratorSizingSpec): GeneratorSizingCheckResult {
  assertKnownOptions(spec, SIZING_KEYS, "electrical.generatorSizing");
  assertNestedGeneratorSpec(spec, "electrical.generatorSizing");
  const calculation = ctx.calc({ calc: GENERATOR_SIZING_CALC_ID, inputs: spec });
  if (!calculation.ok) throw new ScriptRunError(`${GENERATOR_SIZING_CALC_ID} did not run: ${calculation.reason}`);
  const detail = calculation.run.detail as GeneratorSizingResult;
  return {
    calc: GENERATOR_SIZING_CALC_ID,
    passes: detail.passes,
    governingCriterion: detail.governingCriterion,
    detail,
    calculation,
  };
}

/**
 * Build flat live calculation sheet block options (`template`, `title`,
 * `options`) for `electrical.generator_sizing`, chunking `steps_json` when
 * longer than 400 characters. Pass directly to `documents.placeCalcBlock`.
 */
export function generatorSizingBlock(spec: GeneratorSizingBlockSpec): GeneratorSizingBlockOptions {
  assertKnownOptions(spec, BLOCK_KEYS, "electrical.generatorSizingBlock");
  assertNestedGeneratorSpec(spec, "electrical.generatorSizingBlock");
  const { mark, title, ...rawInputs } = spec;
  const parsed = generatorSizingInputSchema.safeParse(rawInputs);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    throw new ScriptRunError(`electrical.generatorSizingBlock: ${first ? `${first.path.join(".") || "spec"}: ${first.message}` : "invalid inputs"}`);
  }
  const cleanMark = typeof mark === "string" && mark.trim() ? mark.trim() : undefined;
  const resolvedTitle =
    typeof title === "string" && title.trim()
      ? title.trim()
      : cleanMark
        ? `STANDBY & EMERGENCY GENERATOR SIZING (NFPA 110 / IEEE 446) - ${cleanMark.toUpperCase()}`
        : "STANDBY & EMERGENCY GENERATOR SIZING (NFPA 110 / IEEE 446)";
  return {
    template: GENERATOR_SIZING_CALC_ID,
    title: resolvedTitle,
    options: generatorSizingSheetOptions(parsed.data, cleanMark),
  };
}
