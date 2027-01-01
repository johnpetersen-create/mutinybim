// SPDX-License-Identifier: Apache-2.0
import { optionPieces } from "@permitzip/bim-kernel/calc-sheets";
import { round } from "@permitzip/bim-calc";
import type { Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { documents } from "./kit-documents";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

/**
 * `plumbing.compressedAirReceiver` and `plumbing.compressedAirReceiverBlock`:
 * ASPE Vol. 3 Ch. 4 & CAGI compressed air receiver storage volume, compressor
 * duty-cycle SCFM / BHP, refrigerated/desiccant dryer sizing, and distribution
 * header velocity & Harris friction loss calculator (`plumbing.compressed_air_receiver`,
 * v1.0.0) and its live calc sheet block.
 *
 * Pack-decoupled: imports no `@permitzip/bim-pack-plumbing` code; validates
 * options upfront, runs `ctx.calc({ calc: "plumbing.compressed_air_receiver", inputs })`,
 * and places live blocks via `documents.placeCalcBlock`.
 */

export type CompressedAirDryerType = "refrigerated" | "desiccant_heatless" | "none";
export type CompressedAirControlMode = "load_unload" | "modulating" | "vsd";
export type CompressedAirStatus = "PASS" | "FAIL";

export interface CompressedAirReceiverSpec {
  readonly mark?: string;
  readonly peak_demand_scfm?: number;
  readonly average_demand_scfm?: number;
  readonly compressor_capacity_scfm?: number;
  readonly duty_cycle_fraction?: number;
  readonly max_duty_cycle_fraction?: number;
  readonly leakage_allowance_fraction?: number;
  readonly future_growth_factor?: number;
  readonly dryer_type?: CompressedAirDryerType;
  readonly dryer_purge_fraction?: number;
  readonly control_mode?: CompressedAirControlMode;
  readonly gal_per_scfm_override?: number;
  readonly receiver_pressure_psig?: number;
  readonly min_system_pressure_psig?: number;
  readonly atmospheric_pressure_psia?: number;
  readonly storage_time_min?: number;
  readonly provided_receiver_gal?: number;
  readonly distribution_pipe_id_in: number;
  readonly equivalent_length_ft: number;
  readonly air_temperature_f?: number;
  readonly max_velocity_fps?: number;
  readonly max_friction_loss_psi?: number;
}

export interface CompressedAirReceiverChecksOutput {
  readonly dutyCycleOk: boolean;
  readonly receiverVolumeOk: boolean;
  readonly headerVelocityOk: boolean;
  readonly headerFrictionOk: boolean;
}

export interface CompressedAirReceiverResult {
  readonly runKey: string;
  readonly status: CompressedAirStatus;
  readonly pass: boolean;
  readonly mark: string | null;
  readonly demandMode: "average_and_peak" | "peak_burst_with_compressor";
  readonly designAverageScfm: number | null;
  readonly designPeakScfm: number;
  readonly dryerType: CompressedAirDryerType;
  readonly dryerPurgeScfm: number;
  readonly dryerRatedScfm: number;
  readonly requiredCompressorScfm: number;
  readonly effectiveCompressorScfm: number;
  readonly netCompressorScfm: number;
  readonly actualDutyCycleFraction: number | null;
  readonly surgeDeficitScfm: number;
  readonly controlMode: CompressedAirControlMode;
  readonly galPerScfmFactor: number;
  readonly surgeReceiverCuft: number;
  readonly surgeReceiverGal: number;
  readonly controlFloorReceiverGal: number;
  readonly requiredReceiverCuft: number;
  readonly requiredReceiverGal: number;
  readonly governingReceiverBasis: "surge_storage" | "control_cycling_floor";
  readonly recommendedReceiverGal: number | null;
  readonly parallelTanksRecommended: number;
  readonly providedReceiverGal: number | null;
  readonly evaluatedReceiverGal: number;
  readonly receiverUtilization: number;
  readonly headerAcfm: number;
  readonly headerVelocityFps: number;
  readonly maxVelocityFps: number;
  readonly headerFrictionPsi: number;
  readonly maxFrictionLossPsi: number;
  readonly compressionRatio: number;
  readonly specificScfmPerBhp: number;
  readonly estimatedCompressorBhp: number;
  readonly checks: CompressedAirReceiverChecksOutput;
  readonly failedChecks: readonly string[];
  readonly warnings: readonly string[];
  readonly assumptions: readonly string[];
}

export interface CompressedAirReceiverBlockSpec {
  /** Target sheet id or number (e.g. "P-513"). */
  readonly sheet: string;
  /** Top-left placement corner on the sheet. */
  readonly at: { readonly x: Measure; readonly y: Measure };
  /** ASPE / CAGI compressed air receiver & header sizing inputs. */
  readonly inputs: CompressedAirReceiverSpec;
  /** Optional heading above the live calc block. */
  readonly title?: string;
  /** Optional equipment or system mark appended to the block heading (e.g. "CA-1"). */
  readonly mark?: string;
  /** Optional drawing item id. */
  readonly id?: string;
  /** Optional text size for the placed table. */
  readonly textSize?: Measure;
}

export interface CompressedAirReceiverBlockResult {
  readonly itemId: string;
  readonly template: "plumbing.compressed_air_receiver";
  readonly options: Readonly<Record<string, string>>;
  readonly result: CompressedAirReceiverResult;
}

const COMPRESSED_AIR_RECEIVER_OPTIONS = knownOptionKeys<CompressedAirReceiverSpec>({
  mark: true,
  peak_demand_scfm: true,
  average_demand_scfm: true,
  compressor_capacity_scfm: true,
  duty_cycle_fraction: true,
  max_duty_cycle_fraction: true,
  leakage_allowance_fraction: true,
  future_growth_factor: true,
  dryer_type: true,
  dryer_purge_fraction: true,
  control_mode: true,
  gal_per_scfm_override: true,
  receiver_pressure_psig: true,
  min_system_pressure_psig: true,
  atmospheric_pressure_psia: true,
  storage_time_min: true,
  provided_receiver_gal: true,
  distribution_pipe_id_in: true,
  equivalent_length_ft: true,
  air_temperature_f: true,
  max_velocity_fps: true,
  max_friction_loss_psi: true,
});

const COMPRESSED_AIR_BLOCK_OPTIONS = knownOptionKeys<CompressedAirReceiverBlockSpec>({
  sheet: true,
  at: true,
  inputs: true,
  title: true,
  mark: true,
  id: true,
  textSize: true,
});

interface RawCompressedAirDetail {
  readonly mark: string | null;
  readonly status: CompressedAirStatus;
  readonly overallPass: boolean;
  readonly failedChecks: readonly string[];
  readonly demandMode: "average_and_peak" | "peak_burst_with_compressor";
  readonly designAverageScfm: number | null;
  readonly designPeakScfm: number;
  readonly dryerType: CompressedAirDryerType;
  readonly dryerPurgeScfm: number;
  readonly dryerRatedScfm: number;
  readonly requiredCompressorScfm: number;
  readonly effectiveCompressorScfm: number;
  readonly netCompressorScfm: number;
  readonly actualDutyCycleFraction: number | null;
  readonly surgeDeficitScfm: number;
  readonly controlMode: CompressedAirControlMode;
  readonly galPerScfmFactor: number;
  readonly surgeReceiverCuft: number;
  readonly surgeReceiverGal: number;
  readonly controlFloorReceiverGal: number;
  readonly requiredReceiverCuft: number;
  readonly requiredReceiverGal: number;
  readonly governingReceiverBasis: "surge_storage" | "control_cycling_floor";
  readonly recommendedReceiverGal: number | null;
  readonly parallelTanksRecommended: number;
  readonly providedReceiverGal: number | null;
  readonly evaluatedReceiverGal: number;
  readonly receiverUtilization: number;
  readonly headerAcfm: number;
  readonly headerVelocityFps: number;
  readonly maxVelocityFps: number;
  readonly headerFrictionPsi: number;
  readonly maxFrictionLossPsi: number;
  readonly compressionRatio: number;
  readonly specificScfmPerBhp: number;
  readonly estimatedCompressorBhp: number;
  readonly checks: CompressedAirReceiverChecksOutput;
  readonly warnings: readonly string[];
  readonly assumptions: readonly string[];
}

/**
 * Runs the registered ASPE Vol. 3 Ch. 4 & CAGI compressed air receiver,
 * compressor, dryer, and distribution header sizing calculation
 * (`plumbing.compressed_air_receiver`, v1.0.0) through `ctx.calc`.
 */
export function compressedAirReceiver(
  ctx: ScriptContext,
  spec: CompressedAirReceiverSpec,
): CompressedAirReceiverResult {
  assertKnownOptions(spec, COMPRESSED_AIR_RECEIVER_OPTIONS, "plumbing.compressedAirReceiver");
  const outcome = ctx.calc({ calc: "plumbing.compressed_air_receiver", inputs: spec });
  if (!outcome.ok) throw new ScriptRunError(`plumbing.compressedAirReceiver: ${outcome.reason}`);
  const errIssue = outcome.run.issues.find((i) => i.severity === "error");
  if (errIssue) throw new ScriptRunError(`plumbing.compressedAirReceiver: ${errIssue.message}`);
  const detail = outcome.run.detail as RawCompressedAirDetail | null;
  if (!detail || typeof detail !== "object") {
    throw new ScriptRunError("plumbing.compressedAirReceiver: calculation returned no structured detail.");
  }
  return {
    runKey: outcome.run.runKey,
    status: detail.status,
    pass: detail.overallPass,
    mark: detail.mark,
    demandMode: detail.demandMode,
    designAverageScfm: detail.designAverageScfm === null ? null : round(detail.designAverageScfm, 3),
    designPeakScfm: round(detail.designPeakScfm, 3),
    dryerType: detail.dryerType,
    dryerPurgeScfm: round(detail.dryerPurgeScfm, 3),
    dryerRatedScfm: round(detail.dryerRatedScfm, 3),
    requiredCompressorScfm: round(detail.requiredCompressorScfm, 3),
    effectiveCompressorScfm: round(detail.effectiveCompressorScfm, 3),
    netCompressorScfm: round(detail.netCompressorScfm, 3),
    actualDutyCycleFraction:
      detail.actualDutyCycleFraction === null ? null : round(detail.actualDutyCycleFraction, 4),
    surgeDeficitScfm: round(detail.surgeDeficitScfm, 3),
    controlMode: detail.controlMode,
    galPerScfmFactor: round(detail.galPerScfmFactor, 3),
    surgeReceiverCuft: round(detail.surgeReceiverCuft, 3),
    surgeReceiverGal: round(detail.surgeReceiverGal, 2),
    controlFloorReceiverGal: round(detail.controlFloorReceiverGal, 2),
    requiredReceiverCuft: round(detail.requiredReceiverCuft, 3),
    requiredReceiverGal: round(detail.requiredReceiverGal, 2),
    governingReceiverBasis: detail.governingReceiverBasis,
    recommendedReceiverGal: detail.recommendedReceiverGal,
    parallelTanksRecommended: detail.parallelTanksRecommended,
    providedReceiverGal: detail.providedReceiverGal === null ? null : round(detail.providedReceiverGal, 2),
    evaluatedReceiverGal: round(detail.evaluatedReceiverGal, 2),
    receiverUtilization: round(detail.receiverUtilization, 4),
    headerAcfm: round(detail.headerAcfm, 3),
    headerVelocityFps: round(detail.headerVelocityFps, 3),
    maxVelocityFps: round(detail.maxVelocityFps, 2),
    headerFrictionPsi: round(detail.headerFrictionPsi, 4),
    maxFrictionLossPsi: round(detail.maxFrictionLossPsi, 3),
    compressionRatio: round(detail.compressionRatio, 4),
    specificScfmPerBhp: round(detail.specificScfmPerBhp, 3),
    estimatedCompressorBhp: round(detail.estimatedCompressorBhp, 2),
    checks: detail.checks,
    failedChecks: detail.failedChecks,
    warnings: detail.warnings,
    assumptions: detail.assumptions,
  };
}

/**
 * Validates and runs `plumbing.compressed_air_receiver`, encodes chunked flat
 * calc-block options (`car0`, `car1`, ...), and places the live calculation
 * sheet block on `spec.sheet` at `spec.at`.
 */
export function compressedAirReceiverBlock(
  ctx: ScriptContext,
  spec: CompressedAirReceiverBlockSpec,
): CompressedAirReceiverBlockResult {
  assertKnownOptions(spec, COMPRESSED_AIR_BLOCK_OPTIONS, "plumbing.compressedAirReceiverBlock");
  if (typeof spec.sheet !== "string" || spec.sheet.trim().length === 0) {
    throw new ScriptRunError("plumbing.compressedAirReceiverBlock: sheet must be a non-empty sheet id or sheet number.");
  }
  if (!spec.at || typeof spec.at !== "object") {
    throw new ScriptRunError("plumbing.compressedAirReceiverBlock: at must be a sheet coordinate { x, y }.");
  }
  if (!spec.inputs || typeof spec.inputs !== "object" || Array.isArray(spec.inputs)) {
    throw new ScriptRunError("plumbing.compressedAirReceiverBlock: inputs must be a compressed air receiver specification object.");
  }
  assertKnownOptions(spec.inputs, COMPRESSED_AIR_RECEIVER_OPTIONS, "plumbing.compressedAirReceiverBlock inputs");

  const result = compressedAirReceiver(ctx, spec.inputs);
  const options: Record<string, string> = optionPieces("car", JSON.stringify(spec.inputs));
  const mark = spec.mark ?? spec.inputs.mark;
  if (mark !== undefined && mark.trim().length > 0) {
    options.mark = mark.trim();
  }
  const title =
    spec.title ??
    `ASPE / CAGI COMPRESSED AIR RECEIVER SIZING${mark && mark.trim() ? ` - ${mark.trim()}` : ""} (${result.status})`;
  const itemId = documents.placeCalcBlock(ctx, spec.sheet, "plumbing.compressed_air_receiver", spec.at, {
    title,
    caption: "Compressed air receiver & header sizing (ASPE / CAGI)",
    options,
    ...(spec.id !== undefined ? { id: spec.id } : {}),
    ...(spec.textSize !== undefined ? { textSize: spec.textSize } : {}),
  });
  return {
    itemId,
    template: "plumbing.compressed_air_receiver",
    options,
    result,
  };
}
