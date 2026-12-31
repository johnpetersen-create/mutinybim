// SPDX-License-Identifier: Apache-2.0
import type { RunResult } from "@permitzip/bim-calc";
import type { Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { lengthOptionIn } from "./length-option";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

/**
 * `civil.gravitySewer` and `civil.gravitySewerBlock`:
 * Ten States Standards (Ch. 30 & §11.243) and ASCE MOP 60 / WEF FD-5 sanitary
 * gravity sewer pipe sizing, Harmon peaking factor, exact circular partial-flow
 * Manning hydraulics (d/D, V_peak, Froude number), self-cleansing velocity,
 * boundary shear / tractive force, minimum slope, cover, and drop manhole
 * calculator and live calculation sheet block helper.
 *
 * Strictly pack-decoupled: invokes registered calc `civil.gravity_sewer` via
 * `ctx.calc` and emits flat `CalcBlockSpec` options compatible with
 * `CALC_SHEET_POINT` (`civil.gravity_sewer`).
 */

export const GRAVITY_SEWER_CALC_ID = "civil.gravity_sewer" as const;

/** Inputs for `civil.gravitySewer` (Ten States Standards Ch. 30 / ASCE MOP 60). */
export interface CivilGravitySewerSpec {
  /** Equivalent contributing population (persons) for Harmon peaking & optional 100 gpcd ADF. */
  readonly designPopulation?: number;
  /** Average daily per-capita wastewater flow (gpcd, default `100` per Ten States §11.243). */
  readonly perCapitaFlowGpcd?: number;
  /** Average daily sanitary flow (gpd). */
  readonly averageDailyFlowGpd?: number;
  /** Peak infiltration & inflow allowance added to peak dry-weather flow (gpd, default `0`). */
  readonly infiltrationInflowGpd?: number;
  /** Optional explicit peaking factor overriding Harmon `PF = 1 + 14 / (4 + sqrt(P))`. */
  readonly peakingFactor?: number;
  /** Direct peak design flow (cfs); mutually exclusive with gpm/mgd and ADF/population inputs. */
  readonly peakDesignFlowCfs?: number;
  /** Direct peak design flow (gpm); mutually exclusive with cfs/mgd and ADF/population inputs. */
  readonly peakDesignFlowGpm?: number;
  /** Direct peak design flow (MGD); mutually exclusive with cfs/gpm and ADF/population inputs. */
  readonly peakDesignFlowMgd?: number;
  /** Nominal circular gravity sewer diameter: a length `Measure` (e.g. `units.in(8)`) or number in inches. */
  readonly pipeDiameter: Measure | number;
  /** Pipe longitudinal slope (ft/ft, e.g. `0.0045` for 0.45%). Optional when upstreamInvert, downstreamInvert, and runLength are all given. */
  readonly slopeFtPerFt?: number;
  /** Manning roughness coefficient n (default `0.013` per Ten States §33.41). */
  readonly manningN?: number;
  /** Maximum allowable peak flow depth ratio d/D (default `0.75` for <= 15 in, `0.80` for > 15 in). */
  readonly maxDepthRatio?: number;
  /** Minimum self-cleansing velocity (ft/s, default `2.0` per Ten States §33.41). */
  readonly minVelocityFps?: number;
  /** Maximum allowable velocity (ft/s, default `15.0` per Ten States §33.42 / ASCE MOP 60). */
  readonly maxVelocityFps?: number;
  /** Minimum self-cleansing boundary shear / tractive force (psf, default `0.04` per ASCE MOP 60). */
  readonly minTractiveForcePsf?: number;
  /** Optional upstream pipe invert elevation: a length `Measure` or number in ft. */
  readonly upstreamInvert?: Measure | number;
  /** Optional downstream pipe invert elevation: a length `Measure` or number in ft. */
  readonly downstreamInvert?: Measure | number;
  /** Optional sewer reach length between manholes: a length `Measure` or number in ft. */
  readonly runLength?: Measure | number;
  /** Optional minimum soil cover depth above pipe crown: a length `Measure` or number in ft. */
  readonly coverDepth?: Measure | number;
  /** Minimum required soil cover above pipe crown (default `3.0` ft per Ten States §33.5): a length `Measure` or number in ft. */
  readonly minCover?: Measure | number;
  /** Optional invert drop at receiving manhole (>= 2.0 ft triggers Ten States §34.2 drop pipe): a length `Measure` or number in ft. */
  readonly dropHeight?: Measure | number;
  /** Optional reach mark/designation for reporting (e.g. `"SS-1"`). */
  readonly mark?: string;
  /** Optional project or design basis note. */
  readonly basis?: string;
}

/** Inputs for `civil.gravitySewerBlock`: same as `CivilGravitySewerSpec`. */
export type CivilGravitySewerBlockSpec = CivilGravitySewerSpec;

/** Live calculation sheet block payload ready for `documents.placeCalcBlock`. */
export interface CivilGravitySewerBlock {
  readonly template: "civil.gravity_sewer";
  readonly options: Readonly<Record<string, string | number>>;
}

const SPEC_OPTIONS = knownOptionKeys<CivilGravitySewerSpec>({
  designPopulation: true,
  perCapitaFlowGpcd: true,
  averageDailyFlowGpd: true,
  infiltrationInflowGpd: true,
  peakingFactor: true,
  peakDesignFlowCfs: true,
  peakDesignFlowGpm: true,
  peakDesignFlowMgd: true,
  pipeDiameter: true,
  slopeFtPerFt: true,
  manningN: true,
  maxDepthRatio: true,
  minVelocityFps: true,
  maxVelocityFps: true,
  minTractiveForcePsf: true,
  upstreamInvert: true,
  downstreamInvert: true,
  runLength: true,
  coverDepth: true,
  minCover: true,
  dropHeight: true,
  mark: true,
  basis: true,
});

function lengthIn(value: Measure | number, what: string, helper: string): number {
  const inches = lengthOptionIn(value, "in", `${helper}: ${what}`);
  return Math.round(inches * 1e6) / 1e6;
}

function lengthFt(value: Measure | number, what: string, helper: string): number {
  const ft = lengthOptionIn(value, "ft", `${helper}: ${what}`);
  return Math.round(ft * 1e6) / 1e6;
}

function normalizeWireInputs(spec: CivilGravitySewerSpec, helper: string): Record<string, string | number> {
  const out: Record<string, string | number> = {
    pipe_diameter_in: lengthIn(spec.pipeDiameter, "pipeDiameter", helper),
  };
  if (spec.designPopulation !== undefined) out.design_population = spec.designPopulation;
  if (spec.perCapitaFlowGpcd !== undefined) out.per_capita_flow_gpcd = spec.perCapitaFlowGpcd;
  if (spec.averageDailyFlowGpd !== undefined) out.average_daily_flow_gpd = spec.averageDailyFlowGpd;
  if (spec.infiltrationInflowGpd !== undefined) out.infiltration_inflow_gpd = spec.infiltrationInflowGpd;
  if (spec.peakingFactor !== undefined) out.peaking_factor = spec.peakingFactor;
  if (spec.peakDesignFlowCfs !== undefined) out.peak_design_flow_cfs = spec.peakDesignFlowCfs;
  if (spec.peakDesignFlowGpm !== undefined) out.peak_design_flow_gpm = spec.peakDesignFlowGpm;
  if (spec.peakDesignFlowMgd !== undefined) out.peak_design_flow_mgd = spec.peakDesignFlowMgd;
  if (spec.slopeFtPerFt !== undefined) out.slope_ft_per_ft = spec.slopeFtPerFt;
  if (spec.manningN !== undefined) out.manning_n = spec.manningN;
  if (spec.maxDepthRatio !== undefined) out.max_depth_ratio = spec.maxDepthRatio;
  if (spec.minVelocityFps !== undefined) out.min_velocity_fps = spec.minVelocityFps;
  if (spec.maxVelocityFps !== undefined) out.max_velocity_fps = spec.maxVelocityFps;
  if (spec.minTractiveForcePsf !== undefined) out.min_tractive_force_psf = spec.minTractiveForcePsf;
  if (spec.upstreamInvert !== undefined) out.upstream_invert_ft = lengthFt(spec.upstreamInvert, "upstreamInvert", helper);
  if (spec.downstreamInvert !== undefined) out.downstream_invert_ft = lengthFt(spec.downstreamInvert, "downstreamInvert", helper);
  if (spec.runLength !== undefined) out.run_length_ft = lengthFt(spec.runLength, "runLength", helper);
  if (spec.coverDepth !== undefined) out.cover_depth_ft = lengthFt(spec.coverDepth, "coverDepth", helper);
  if (spec.minCover !== undefined) out.min_cover_ft = lengthFt(spec.minCover, "minCover", helper);
  if (spec.dropHeight !== undefined) out.drop_height_ft = lengthFt(spec.dropHeight, "dropHeight", helper);
  if (spec.mark !== undefined) out.mark = spec.mark;
  if (spec.basis !== undefined) out.basis = spec.basis;
  return out;
}

function validateBlockWireInputs(wire: Record<string, string | number>, helper: string): void {
  const d = Number(wire.pipe_diameter_in);
  if (!Number.isFinite(d) || d <= 0 || d > 144) {
    throw new ScriptRunError(`${helper}: pipeDiameter must be between 0 and 144 in.`);
  }

  const directCount =
    (wire.peak_design_flow_cfs !== undefined ? 1 : 0) +
    (wire.peak_design_flow_gpm !== undefined ? 1 : 0) +
    (wire.peak_design_flow_mgd !== undefined ? 1 : 0);
  const hasAdfMode =
    wire.design_population !== undefined ||
    wire.average_daily_flow_gpd !== undefined ||
    wire.infiltration_inflow_gpd !== undefined ||
    wire.peaking_factor !== undefined ||
    wire.per_capita_flow_gpcd !== undefined;

  if (directCount > 1) {
    throw new ScriptRunError(
      `${helper}: provide at most one of peakDesignFlowCfs, peakDesignFlowGpm, or peakDesignFlowMgd.`,
    );
  }
  if (directCount > 0 && hasAdfMode) {
    throw new ScriptRunError(
      `${helper}: direct peakDesignFlow* options cannot be combined with averageDailyFlowGpd, designPopulation, peakingFactor, perCapitaFlowGpcd, or infiltrationInflowGpd.`,
    );
  }
  if (directCount === 0 && wire.design_population === undefined && wire.average_daily_flow_gpd === undefined) {
    throw new ScriptRunError(
      `${helper}: provide either peakDesignFlowCfs / _Gpm / _Mgd or averageDailyFlowGpd / designPopulation.`,
    );
  }

  const hasAllInverts =
    wire.upstream_invert_ft !== undefined &&
    wire.downstream_invert_ft !== undefined &&
    wire.run_length_ft !== undefined;
  if (wire.slope_ft_per_ft === undefined && !hasAllInverts) {
    throw new ScriptRunError(
      `${helper}: provide slopeFtPerFt, or provide upstreamInvert, downstreamInvert, and runLength together.`,
    );
  }
  if (wire.slope_ft_per_ft !== undefined) {
    const s = Number(wire.slope_ft_per_ft);
    if (!Number.isFinite(s) || s <= 0 || s > 1) {
      throw new ScriptRunError(`${helper}: slopeFtPerFt must be strictly positive and <= 1.0.`);
    }
  }
  if (
    wire.upstream_invert_ft !== undefined &&
    wire.downstream_invert_ft !== undefined &&
    Number(wire.upstream_invert_ft) <= Number(wire.downstream_invert_ft)
  ) {
    throw new ScriptRunError(`${helper}: upstreamInvert must be strictly greater than downstreamInvert.`);
  }
}

/**
 * `civil.gravitySewer`: runs `civil.gravity_sewer` (Ten States Standards Ch. 30
 * & ASCE MOP 60 / WEF FD-5 sanitary gravity sewer sizing, Harmon peaking factor,
 * exact circular partial-flow Manning hydraulics, self-cleansing velocity,
 * tractive force, minimum slope, cover, and drop manhole check). Read-only.
 */
export function gravitySewer(ctx: ScriptContext, spec: CivilGravitySewerSpec): RunResult {
  assertKnownOptions(spec, SPEC_OPTIONS, "civil.gravitySewer");
  const inputs = normalizeWireInputs(spec, "civil.gravitySewer");
  return ctx.calc({
    calc: GRAVITY_SEWER_CALC_ID,
    inputs,
  });
}

/**
 * `civil.gravitySewerBlock`: builds a live calculation sheet block payload
 * (`{ template: "civil.gravity_sewer", options }`) for `documents.placeCalcBlock`.
 */
export function gravitySewerBlock(spec: CivilGravitySewerBlockSpec): CivilGravitySewerBlock {
  assertKnownOptions(spec, SPEC_OPTIONS, "civil.gravitySewerBlock");
  const options = normalizeWireInputs(spec, "civil.gravitySewerBlock");
  validateBlockWireInputs(options, "civil.gravitySewerBlock");
  return { template: GRAVITY_SEWER_CALC_ID, options };
}
