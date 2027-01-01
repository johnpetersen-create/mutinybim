// SPDX-License-Identifier: Apache-2.0
import {
  HARMONIC_DISTORTION_CALC_ID,
  harmonicDistortionInputSchema,
  harmonicDistortionSheetOptions,
  type CurrentHarmonicCheckRow,
  type CurrentHarmonicEntry,
  type HarmonicBandId,
  type HarmonicDistortionResult,
  type HarmonicLoadPreset,
  type HarmonicSystemType,
  type IscIlTierId,
  type KRatingTier,
  type VoltageHarmonicCheckRow,
  type VoltageHarmonicEntry,
  type VoltageLimitTierId,
} from "@permitzip/bim-pack-electrical";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { ScriptRunError, type ScriptContext } from "./context";

export type {
  CurrentHarmonicCheckRow,
  CurrentHarmonicEntry,
  HarmonicBandId,
  HarmonicDistortionResult,
  HarmonicLoadPreset,
  HarmonicSystemType,
  IscIlTierId,
  KRatingTier,
  VoltageHarmonicCheckRow,
  VoltageHarmonicEntry,
  VoltageLimitTierId,
};

export interface HarmonicDistortionCheckSpec {
  /** Nominal line-to-line bus voltage at PCC, V (e.g. 480, 208, 13800, 138000). */
  readonly bus_voltage_v: number;
  /** Maximum demand load current I_L at PCC, A (IEEE 519-2022). */
  readonly max_demand_load_current_a: number;
  /** Maximum available short-circuit current I_SC at PCC, A. */
  readonly short_circuit_current_a: number;
  /** Optional fundamental current I_1, A. Defaults to max_demand_load_current_a. */
  readonly fundamental_current_a?: number;
  /** Optional fundamental voltage V_1, V. Defaults to bus_voltage_v. */
  readonly fundamental_voltage_v?: number;
  /** Wiring configuration (default `"3ph_4w_wye"`). */
  readonly system_type?: HarmonicSystemType;
  /** Standard nonlinear load spectrum preset. Mutually exclusive with `current_harmonics`. */
  readonly load_preset?: HarmonicLoadPreset;
  /** Explicit current harmonic spectrum (h >= 2). Mutually exclusive with `load_preset`. */
  readonly current_harmonics?: readonly CurrentHarmonicEntry[];
  /** Optional voltage harmonic spectrum at PCC (h >= 2) for IEEE 519-2022 Table 1 check. */
  readonly voltage_harmonics?: readonly VoltageHarmonicEntry[];
  /** Transformer rated eddy-current loss factor P_EC_R per IEEE C57.110-2018 (default 0.15). */
  readonly eddy_current_loss_factor?: number;
  /** Optional transformer nameplate rating (kVA) to compute derated kVA capacity. */
  readonly transformer_kva?: number;
}

export interface HarmonicDistortionCheckResult {
  readonly calc: "electrical.harmonic_distortion_ieee519";
  readonly status: "pass" | "fail";
  readonly governingLimit: string;
  readonly detail: HarmonicDistortionResult;
  readonly calculation: ReturnType<ScriptContext["calc"]>;
}

export interface HarmonicDistortionBlockSpec extends HarmonicDistortionCheckSpec {
  /** Optional mark appended to the sheet block heading (e.g. "MDP-1 VFD Feeder"). */
  readonly mark?: string;
  /** Optional explicit sheet block title; defaults to an IEEE 519-2022 / C57.110 heading. */
  readonly title?: string;
}

export interface HarmonicDistortionBlockOptions {
  readonly template: "electrical.harmonic_distortion_ieee519";
  readonly title: string;
  readonly options: Readonly<Record<string, string | number>>;
}

const CHECK_ALLOWED_OPTIONS = knownOptionKeys<HarmonicDistortionCheckSpec>({
  bus_voltage_v: true,
  max_demand_load_current_a: true,
  short_circuit_current_a: true,
  fundamental_current_a: true,
  fundamental_voltage_v: true,
  system_type: true,
  load_preset: true,
  current_harmonics: true,
  voltage_harmonics: true,
  eddy_current_loss_factor: true,
  transformer_kva: true,
});

const BLOCK_ALLOWED_OPTIONS = knownOptionKeys<HarmonicDistortionBlockSpec>({
  bus_voltage_v: true,
  max_demand_load_current_a: true,
  short_circuit_current_a: true,
  fundamental_current_a: true,
  fundamental_voltage_v: true,
  system_type: true,
  load_preset: true,
  current_harmonics: true,
  voltage_harmonics: true,
  eddy_current_loss_factor: true,
  transformer_kva: true,
  mark: true,
  title: true,
});

const CURRENT_HARMONIC_ALLOWED_OPTIONS = knownOptionKeys<CurrentHarmonicEntry>({
  order: true,
  amps: true,
  pct_of_fundamental: true,
});

const VOLTAGE_HARMONIC_ALLOWED_OPTIONS = knownOptionKeys<VoltageHarmonicEntry>({
  order: true,
  volts: true,
  pct_of_fundamental: true,
});

function assertNestedHarmonicEntries(spec: HarmonicDistortionCheckSpec, caller: string): void {
  if (spec.current_harmonics !== undefined) {
    if (!Array.isArray(spec.current_harmonics)) {
      throw new ScriptRunError(`${caller}: current_harmonics must be an array.`);
    }
    spec.current_harmonics.forEach((entry, idx) => {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
        throw new ScriptRunError(`${caller}: current_harmonics[${idx}] must be an object with { order, amps } or { order, pct_of_fundamental }.`);
      }
      assertKnownOptions(entry, CURRENT_HARMONIC_ALLOWED_OPTIONS, `${caller} current_harmonics[${idx}]`);
    });
  }
  if (spec.voltage_harmonics !== undefined) {
    if (!Array.isArray(spec.voltage_harmonics)) {
      throw new ScriptRunError(`${caller}: voltage_harmonics must be an array.`);
    }
    spec.voltage_harmonics.forEach((entry, idx) => {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
        throw new ScriptRunError(`${caller}: voltage_harmonics[${idx}] must be an object with { order, volts } or { order, pct_of_fundamental }.`);
      }
      assertKnownOptions(entry, VOLTAGE_HARMONIC_ALLOWED_OPTIONS, `${caller} voltage_harmonics[${idx}]`);
    });
  }
}

/**
 * Run `electrical.harmonic_distortion_ieee519` (IEEE Std 519-2022 Tables 1–2
 * voltage THD / current TDD & individual harmonic limits, IEEE C57.110-2018
 * K-factor, F_HL & transformer derating, and 3ph-4w wye triplen neutral
 * current). Read-only.
 */
export function harmonicDistortionCheck(ctx: ScriptContext, spec: HarmonicDistortionCheckSpec): HarmonicDistortionCheckResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new ScriptRunError("electrical.harmonicDistortionCheck: pass an input spec object.");
  }
  assertKnownOptions(spec, CHECK_ALLOWED_OPTIONS, "electrical.harmonicDistortionCheck");
  assertNestedHarmonicEntries(spec, "electrical.harmonicDistortionCheck");

  const parsed = harmonicDistortionInputSchema.safeParse(spec);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    throw new ScriptRunError(
      `electrical.harmonicDistortionCheck: ${first ? `${first.path.join(".") || "spec"}: ${first.message}` : "invalid inputs"}`,
    );
  }

  const calculation = ctx.calc({ calc: HARMONIC_DISTORTION_CALC_ID, inputs: parsed.data });
  if (!calculation.ok) {
    throw new ScriptRunError(`electrical.harmonicDistortionCheck: ${calculation.reason}`);
  }
  const detail = calculation.run.detail as HarmonicDistortionResult;
  return {
    calc: HARMONIC_DISTORTION_CALC_ID,
    status: detail.status,
    governingLimit: detail.governingLimit,
    detail,
    calculation,
  };
}

/**
 * Build flat options for placing a live `electrical.harmonic_distortion_ieee519`
 * calculation sheet block with `documents.placeCalcBlock`. Pure helper (no edits).
 */
export function harmonicDistortionBlock(spec: HarmonicDistortionBlockSpec): HarmonicDistortionBlockOptions {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new ScriptRunError("electrical.harmonicDistortionBlock: pass an input spec object.");
  }
  assertKnownOptions(spec, BLOCK_ALLOWED_OPTIONS, "electrical.harmonicDistortionBlock");
  assertNestedHarmonicEntries(spec, "electrical.harmonicDistortionBlock");

  const { mark, title, ...rawInputs } = spec;
  const parsed = harmonicDistortionInputSchema.safeParse(rawInputs);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    throw new ScriptRunError(
      `electrical.harmonicDistortionBlock: ${first ? `${first.path.join(".") || "spec"}: ${first.message}` : "invalid inputs"}`,
    );
  }

  const cleanMark = typeof mark === "string" && mark.trim() ? mark.trim() : undefined;
  const resolvedTitle =
    typeof title === "string" && title.trim()
      ? title.trim()
      : cleanMark
        ? `HARMONIC DISTORTION & K-FACTOR (IEEE 519-2022 / C57.110) — ${cleanMark.toUpperCase()}`
        : "HARMONIC DISTORTION & K-FACTOR (IEEE 519-2022 / C57.110)";

  return {
    template: HARMONIC_DISTORTION_CALC_ID,
    title: resolvedTitle,
    options: harmonicDistortionSheetOptions(parsed.data, cleanMark),
  };
}
