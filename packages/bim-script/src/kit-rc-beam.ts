// SPDX-License-Identifier: Apache-2.0
import {
  RC_BEAM_CALC_ID,
  RC_BEAM_SHEET_ID,
  rcBeamSheetOptions,
  type BarSize,
  type RcBeamAsMinStatus,
  type RcBeamDuctilityClass,
  type RcBeamMinShearSteelStatus,
  type RcBeamOutputItem,
  type RcBeamResult,
  type RcBeamSectionBehavior,
  type RcBeamStatus,
} from "@permitzip/bim-pack-structural";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

export type {
  RcBeamAsMinStatus,
  RcBeamDuctilityClass,
  RcBeamMinShearSteelStatus,
  RcBeamOutputItem,
  RcBeamResult,
  RcBeamSectionBehavior,
  RcBeamStatus,
};

export type RcBeamBarSize = BarSize;

export interface RcBeamSourcedValue {
  readonly value: number;
  readonly source: string;
}

export interface RcBeamTensionBarsSpec {
  readonly count: number;
  readonly bar_size: RcBeamBarSize;
}

export interface RcBeamStirrupsSpec {
  readonly legs: number;
  readonly bar_size: RcBeamBarSize;
  readonly spacing_in: number;
  readonly fyt_psi?: RcBeamSourcedValue;
}

export interface RcBeamCheckSpec {
  readonly mark?: string;
  readonly bw_in: number;
  readonly h_in: number;
  readonly d_in: number;
  readonly dt_in?: number;
  readonly b_eff_in?: number;
  readonly hf_in?: number;
  readonly fc_psi: RcBeamSourcedValue;
  readonly fy_psi: RcBeamSourcedValue;
  readonly lambda?: number;
  readonly as_in2?: number;
  readonly tension_bars?: RcBeamTensionBarsSpec;
  readonly as_prime_in2?: number;
  readonly d_prime_in?: number;
  readonly stirrups?: RcBeamStirrupsSpec;
  readonly mu_kip_ft: number;
  readonly vu_kip: number;
}

export interface RcBeamCheckResult {
  readonly calc: "struct.rc_beam";
  readonly status: RcBeamStatus;
  readonly detail: RcBeamResult;
  readonly calculation: ReturnType<ScriptContext["calc"]>;
}

export interface RcBeamBlockResult {
  readonly template: "struct.rc_beam";
  readonly options: Readonly<Record<string, string | number>>;
}

const RC_BEAM_SPEC_KEYS = knownOptionKeys<RcBeamCheckSpec>({
  mark: true,
  bw_in: true,
  h_in: true,
  d_in: true,
  dt_in: true,
  b_eff_in: true,
  hf_in: true,
  fc_psi: true,
  fy_psi: true,
  lambda: true,
  as_in2: true,
  tension_bars: true,
  as_prime_in2: true,
  d_prime_in: true,
  stirrups: true,
  mu_kip_ft: true,
  vu_kip: true,
});

const SOURCED_KEYS = knownOptionKeys<RcBeamSourcedValue>({ value: true, source: true });
const TENSION_BARS_KEYS = knownOptionKeys<RcBeamTensionBarsSpec>({ count: true, bar_size: true });
const STIRRUPS_KEYS = knownOptionKeys<RcBeamStirrupsSpec>({ legs: true, bar_size: true, spacing_in: true, fyt_psi: true });

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertRcBeamSpec(spec: RcBeamCheckSpec, label: string): void {
  if (!isRecord(spec)) throw new ScriptRunError(`${label} requires a specification object.`);
  assertKnownOptions(spec, RC_BEAM_SPEC_KEYS, label);
  if (isRecord(spec.fc_psi)) assertKnownOptions(spec.fc_psi, SOURCED_KEYS, `${label} fc_psi`);
  if (isRecord(spec.fy_psi)) assertKnownOptions(spec.fy_psi, SOURCED_KEYS, `${label} fy_psi`);
  if (isRecord(spec.tension_bars)) assertKnownOptions(spec.tension_bars, TENSION_BARS_KEYS, `${label} tension_bars`);
  if (isRecord(spec.stirrups)) {
    assertKnownOptions(spec.stirrups, STIRRUPS_KEYS, `${label} stirrups`);
    if (isRecord(spec.stirrups.fyt_psi)) {
      assertKnownOptions(spec.stirrups.fyt_psi, SOURCED_KEYS, `${label} stirrups.fyt_psi`);
    }
  }
}

/**
 * Check a reinforced concrete rectangular or flanged (T-beam) section per ACI 318-19
 * (`struct.rc_beam`): flexure, ductility (§9.3.3.1), minimum flexural reinforcement
 * (§9.6.1.2 / §9.6.1.3), one-way shear (Table 22.5.5.1 with λs size effect), Vs,max,
 * minimum stirrups (§9.6.3.1) and stirrup spacing (Table 9.7.6.2.2). Read-only.
 */
function rcBeamCheck(ctx: ScriptContext, spec: RcBeamCheckSpec): RcBeamCheckResult {
  assertRcBeamSpec(spec, "structural.rcBeamCheck");
  const calculation = ctx.calc({ calc: RC_BEAM_CALC_ID, inputs: spec });
  if (!calculation.ok) throw new ScriptRunError(`struct.rc_beam did not run: ${calculation.reason}`);
  const detail = calculation.run.detail as RcBeamResult;
  return { calc: RC_BEAM_CALC_ID, status: detail.status, detail, calculation };
}

/**
 * Build a live `struct.rc_beam` calculation sheet block spec (`{ template, options }`)
 * to pass directly into `documents.placeCalcBlock(ctx, sheet, block.template, at, { options: block.options })`.
 */
function rcBeamBlock(spec: RcBeamCheckSpec): RcBeamBlockResult {
  assertRcBeamSpec(spec, "structural.rcBeamBlock");
  const built = rcBeamSheetOptions(spec);
  if ("refused" in built) throw new ScriptRunError(`structural.rcBeamBlock: ${built.refused}`);
  return { template: RC_BEAM_SHEET_ID, options: built.options };
}

export const rcBeam = Object.freeze({ rcBeamCheck, rcBeamBlock });
