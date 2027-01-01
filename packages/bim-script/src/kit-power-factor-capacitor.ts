// SPDX-License-Identifier: Apache-2.0
import type { RunResult } from "@permitzip/bim-calc";
import {
  POWER_FACTOR_CAPACITOR_CALC_ID,
  POWER_FACTOR_CAPACITOR_SHEET_ID,
  powerFactorCapacitorSheetOptions,
  type PowerFactorCapacitorDetail,
  type PowerFactorCapacitorInput,
  type PowerFactorCapacitorStatus,
  type PowerFactorDirection,
  type ShortCircuitSource,
} from "@permitzip/bim-pack-electrical";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

export type {
  PowerFactorCapacitorDetail,
  PowerFactorCapacitorStatus,
  PowerFactorDirection,
  ShortCircuitSource,
};

/** Inputs for `electrical.powerFactorCapacitor` and `electrical.powerFactorCapacitorBlock`. */
export interface PowerFactorCapacitorSpec {
  /** Optional capacitor bank mark or bus identifier (e.g. `"CAP-1"`). */
  readonly mark?: string;
  /** Optional design basis note describing metered load and utility tariff target. */
  readonly basis?: string;
  /** Real power load P in kW. */
  readonly realPowerKw: number;
  /** Existing lagging power factor (0.40 to 0.99). */
  readonly existingPf: number;
  /** Target lagging power factor (0.80 to 0.995; must exceed `existingPf`). */
  readonly targetPf: number;
  /** Nominal three-phase line-to-line system voltage in V (e.g. 208, 240, 480, 600, 4160, 13800, or custom). */
  readonly systemVoltageV: number;
  /** Nominal system frequency in Hz (`60` default, or `50`). */
  readonly frequencyHz?: 50 | 60;
  /** Optional supply transformer kVA rating (used with `transformerZPct` for `MVA_sc` and bus voltage rise). */
  readonly transformerKva?: number;
  /** Supply transformer percent impedance %Z (default `5.75`). */
  readonly transformerZPct?: number;
  /** Optional explicit three-phase short-circuit MVA at the capacitor bus (overrides `availableFaultKa` and `transformerKva`). */
  readonly shortCircuitMva?: number;
  /** Optional explicit available three-phase symmetrical fault current in kA at the capacitor bus. */
  readonly availableFaultKa?: number;
  /** Percentage of bus load that is nonlinear / harmonic-producing (VFDs, rectifiers, UPS; default `0`). */
  readonly nonlinearLoadPct?: number;
  /** Series detuning reactor impedance percentage (`0` = none, `5.67` = ~4.20h, `7.0` = ~3.78h, `14.0` = ~2.67h). */
  readonly detuningReactorPct?: number;
  /** Optional explicit three-phase net effective bank rating override in kvar at nominal system voltage. */
  readonly providedKvar?: number;
}

/** Result returned by `electrical.powerFactorCapacitor`. */
export interface PowerFactorCapacitorResult {
  readonly calc: "electrical.power_factor_capacitor";
  readonly status: PowerFactorCapacitorStatus;
  readonly detail: PowerFactorCapacitorDetail;
  readonly calculation: RunResult;
}

/** Live calculation sheet block payload ready for `documents.placeCalcBlock`. */
export interface PowerFactorCapacitorBlock {
  readonly template: "electrical.power_factor_capacitor";
  readonly options: Readonly<Record<string, string | number>>;
}

const SPEC_KEYS = knownOptionKeys<PowerFactorCapacitorSpec>({
  mark: true,
  basis: true,
  realPowerKw: true,
  existingPf: true,
  targetPf: true,
  systemVoltageV: true,
  frequencyHz: true,
  transformerKva: true,
  transformerZPct: true,
  shortCircuitMva: true,
  availableFaultKa: true,
  nonlinearLoadPct: true,
  detuningReactorPct: true,
  providedKvar: true,
});

function toWireInputs(spec: PowerFactorCapacitorSpec): PowerFactorCapacitorInput {
  return {
    ...(spec.mark !== undefined ? { mark: spec.mark } : {}),
    ...(spec.basis !== undefined ? { basis: spec.basis } : {}),
    real_power_kw: spec.realPowerKw,
    existing_pf: spec.existingPf,
    target_pf: spec.targetPf,
    system_voltage_v: spec.systemVoltageV,
    ...(spec.frequencyHz !== undefined ? { frequency_hz: spec.frequencyHz } : {}),
    ...(spec.transformerKva !== undefined ? { transformer_kva: spec.transformerKva } : {}),
    ...(spec.transformerZPct !== undefined ? { transformer_z_pct: spec.transformerZPct } : {}),
    ...(spec.shortCircuitMva !== undefined ? { short_circuit_mva: spec.shortCircuitMva } : {}),
    ...(spec.availableFaultKa !== undefined ? { available_fault_ka: spec.availableFaultKa } : {}),
    ...(spec.nonlinearLoadPct !== undefined ? { nonlinear_load_pct: spec.nonlinearLoadPct } : {}),
    ...(spec.detuningReactorPct !== undefined ? { detuning_reactor_pct: spec.detuningReactorPct } : {}),
    ...(spec.providedKvar !== undefined ? { provided_kvar: spec.providedKvar } : {}),
  };
}

/**
 * `electrical.powerFactorCapacitor`: sizes a three-phase shunt capacitor bank
 * per IEEE Std 1036-2020 and NEC 2023 Article 460 (`electrical.power_factor_capacitor`),
 * screens parallel harmonic resonance against characteristic harmonics (3, 5, 7, 11, 13),
 * computes detuning reactor tuning order and capacitor voltage rise, evaluates steady-state
 * bus voltage rise, and sizes NEC §460.8 conductors, OCPD, disconnect, and §460.6/§460.28
 * discharge timing. Read-only.
 */
export function powerFactorCapacitor(
  ctx: ScriptContext,
  spec: PowerFactorCapacitorSpec,
): PowerFactorCapacitorResult {
  assertKnownOptions(spec, SPEC_KEYS, "electrical.powerFactorCapacitor");
  const calculation = ctx.calc({
    calc: POWER_FACTOR_CAPACITOR_CALC_ID,
    inputs: toWireInputs(spec),
  });
  if (!calculation.ok) {
    throw new ScriptRunError(`electrical.power_factor_capacitor did not run: ${calculation.reason}`);
  }
  const detail = calculation.run.detail as PowerFactorCapacitorDetail;
  return {
    calc: POWER_FACTOR_CAPACITOR_CALC_ID,
    status: detail.status,
    detail,
    calculation,
  };
}

/**
 * `electrical.powerFactorCapacitorBlock`: builds a live `electrical.power_factor_capacitor`
 * calculation sheet block payload (`{ template, options }`) for `documents.placeCalcBlock`.
 */
export function powerFactorCapacitorBlock(
  spec: PowerFactorCapacitorSpec,
): PowerFactorCapacitorBlock {
  assertKnownOptions(spec, SPEC_KEYS, "electrical.powerFactorCapacitorBlock");
  const built = powerFactorCapacitorSheetOptions(toWireInputs(spec));
  if ("refused" in built) {
    throw new ScriptRunError(`electrical.powerFactorCapacitorBlock: ${built.refused}`);
  }
  return { template: POWER_FACTOR_CAPACITOR_SHEET_ID, options: built.options };
}
