// SPDX-License-Identifier: Apache-2.0
import type { RunResult } from "@permitzip/bim-calc";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

/**
 * Geotechnical slope stability helpers (`civil.slopeStability`,
 * `civil.slopeStabilityBlock`) invoking the registered `civil.slope_stability`
 * calculation and live calculation sheet template without direct pack imports.
 */

export const SLOPE_STABILITY_CALC_ID = "civil.slope_stability" as const;

export type CivilSlopeStabilityMode = "infinite_slope" | "circular_bishop";
export type CivilSlopeStabilityStatus = "pass" | "fail";

export interface CivilSlopeStabilitySlipCircleSpec {
  readonly center_x_ft: number;
  readonly center_y_ft: number;
  readonly radius_ft: number;
}

export interface CivilSlopeStabilitySpec {
  readonly mode: CivilSlopeStabilityMode;
  readonly slope_height_ft: number;
  readonly slope_angle_deg?: number;
  readonly horizontal_to_vertical?: number;
  readonly surcharge_psf?: number;
  readonly c_psf: number;
  readonly phi_deg: number;
  readonly gamma_pcf: number;
  readonly ru?: number;
  readonly kh?: number;
  readonly slip_depth_ft?: number;
  readonly seepage_depth_ratio?: number;
  readonly n_slices?: number;
  readonly slip_circle?: CivilSlopeStabilitySlipCircleSpec;
  readonly required_fs_static?: number;
  readonly required_fs_seismic?: number;
  readonly mark?: string;
}

export interface CivilSlopeStabilitySlice {
  readonly index: number;
  readonly xLeftFt: number;
  readonly xMidFt: number;
  readonly xRightFt: number;
  readonly widthFt: number;
  readonly midHeightFt: number;
  readonly baseElevFt: number;
  readonly topElevFt: number;
  readonly alphaDeg: number;
  readonly baseArcLengthFt: number;
  readonly weightLbPerFt: number;
  readonly surchargeLbPerFt: number;
  readonly porePressurePsf: number;
  readonly poreForceLbPerFt: number;
  readonly leverRatio: number;
  readonly mAlpha: number;
}

export interface CivilSlopeStabilityCircularSolve {
  readonly centerXFt: number;
  readonly centerYFt: number;
  readonly radiusFt: number;
  readonly entryXFt: number;
  readonly exitXFt: number;
  readonly sliceCount: number;
  readonly fsBishop: number;
  readonly fsFellenius: number;
  readonly bishopIterations: number;
  readonly bishopConverged: boolean;
  readonly minMAlpha: number;
  readonly mAlphaGuardPassed: boolean;
  readonly drivingMomentKipFtPerFt: number;
  readonly resistingMomentBishopKipFtPerFt: number;
  readonly resistingMomentFelleniusKipFtPerFt: number;
  readonly totalWeightKipPerFt: number;
  readonly slices: readonly CivilSlopeStabilitySlice[];
}

export interface CivilSlopeStabilityInfiniteDetail {
  readonly slipDepthFt: number;
  readonly seepageDepthRatio: number | null;
  readonly effectiveRu: number;
  readonly porePressurePsf: number;
  readonly overburdenPsf: number;
  readonly normalStressStaticPsf: number;
  readonly effectiveNormalStaticPsf: number;
  readonly drivingShearStaticPsf: number;
  readonly resistingShearStaticPsf: number;
  readonly fsStatic: number;
  readonly normalStressSeismicPsf: number | null;
  readonly effectiveNormalSeismicPsf: number | null;
  readonly drivingShearSeismicPsf: number | null;
  readonly resistingShearSeismicPsf: number | null;
  readonly fsSeismic: number | null;
}

export interface CivilSlopeStabilityCircularDetail {
  readonly searchMode: "explicit" | "grid_search";
  readonly nSlicesRequested: number;
  readonly trialsEvaluated: number;
  readonly staticResult: CivilSlopeStabilityCircularSolve;
  readonly seismicResult: CivilSlopeStabilityCircularSolve | null;
  readonly governingResult: CivilSlopeStabilityCircularSolve;
}

export interface CivilSlopeStabilityDetail {
  readonly mode: CivilSlopeStabilityMode;
  readonly mark: string | null;
  readonly status: CivilSlopeStabilityStatus;
  readonly staticPass: boolean;
  readonly seismicPass: boolean | null;
  readonly slopeHeightFt: number;
  readonly slopeAngleDeg: number;
  readonly horizontalToVertical: number;
  readonly slopeLengthFt: number;
  readonly surchargePsf: number;
  readonly cPsf: number;
  readonly phiDeg: number;
  readonly gammaPcf: number;
  readonly ru: number;
  readonly kh: number;
  readonly requiredFsStatic: number;
  readonly requiredFsSeismic: number;
  readonly fsStatic: number;
  readonly fsSeismic: number | null;
  readonly governingFs: number;
  readonly infinite: CivilSlopeStabilityInfiniteDetail | null;
  readonly circular: CivilSlopeStabilityCircularDetail | null;
}

export interface CivilSlopeStabilityResult {
  readonly calc: "civil.slope_stability";
  readonly status: CivilSlopeStabilityStatus;
  readonly fsStatic: number;
  readonly fsSeismic: number | null;
  readonly detail: CivilSlopeStabilityDetail;
  readonly calculation: RunResult;
}

export interface CivilSlopeStabilityBlockSpec extends CivilSlopeStabilitySpec {
  readonly title?: string;
}

export interface CivilSlopeStabilityBlockResult {
  readonly template: "civil.slope_stability";
  readonly title: string;
  readonly options: Readonly<Record<string, string | number>>;
}

const ALLOWED_OPTIONS = knownOptionKeys<CivilSlopeStabilitySpec>({
  mode: true,
  slope_height_ft: true,
  slope_angle_deg: true,
  horizontal_to_vertical: true,
  surcharge_psf: true,
  c_psf: true,
  phi_deg: true,
  gamma_pcf: true,
  ru: true,
  kh: true,
  slip_depth_ft: true,
  seepage_depth_ratio: true,
  n_slices: true,
  slip_circle: true,
  required_fs_static: true,
  required_fs_seismic: true,
  mark: true,
});

const BLOCK_ALLOWED_OPTIONS = knownOptionKeys<CivilSlopeStabilityBlockSpec>({
  mode: true,
  slope_height_ft: true,
  slope_angle_deg: true,
  horizontal_to_vertical: true,
  surcharge_psf: true,
  c_psf: true,
  phi_deg: true,
  gamma_pcf: true,
  ru: true,
  kh: true,
  slip_depth_ft: true,
  seepage_depth_ratio: true,
  n_slices: true,
  slip_circle: true,
  required_fs_static: true,
  required_fs_seismic: true,
  mark: true,
  title: true,
});

const SLIP_CIRCLE_OPTIONS = knownOptionKeys<CivilSlopeStabilitySlipCircleSpec>({
  center_x_ft: true,
  center_y_ft: true,
  radius_ft: true,
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Run deterministic USACE EM 1110-2-1902 / FHWA GEC-11 geotechnical slope
 * stability analysis (`civil.slope_stability`): closed-form infinite slope or
 * circular slip Ordinary Method of Slices (Fellenius) plus Simplified Bishop
 * iterative solver with pore-water pressure (`ru` or parallel seepage) and
 * pseudostatic seismic loading (`kh`). Read-only.
 */
function slopeStability(ctx: ScriptContext, spec: CivilSlopeStabilitySpec): CivilSlopeStabilityResult {
  assertKnownOptions(spec, ALLOWED_OPTIONS, "civil.slopeStability");
  if (!isRecord(spec)) throw new ScriptRunError("civil.slopeStability requires a specification object.");
  if (isRecord(spec.slip_circle)) {
    assertKnownOptions(spec.slip_circle, SLIP_CIRCLE_OPTIONS, "civil.slopeStability slip_circle");
  }
  const calculation = ctx.calc({ calc: SLOPE_STABILITY_CALC_ID, inputs: spec });
  if (!calculation.ok) throw new ScriptRunError(`civil.slope_stability did not run: ${calculation.reason}`);
  const detail = calculation.run.detail as CivilSlopeStabilityDetail;
  return {
    calc: SLOPE_STABILITY_CALC_ID,
    status: detail.status,
    fsStatic: detail.fsStatic,
    fsSeismic: detail.fsSeismic,
    detail,
    calculation,
  };
}

/**
 * Build a live `civil.slope_stability` calculation sheet block spec
 * (`{ template, title, options }`) ready to pass directly into
 * `documents.placeCalcBlock(ctx, sheet, block.template, at, { title: block.title, options: block.options })`.
 */
function slopeStabilityBlock(spec: CivilSlopeStabilityBlockSpec): CivilSlopeStabilityBlockResult {
  assertKnownOptions(spec, BLOCK_ALLOWED_OPTIONS, "civil.slopeStabilityBlock");
  if (!isRecord(spec)) throw new ScriptRunError("civil.slopeStabilityBlock requires a specification object.");
  if (isRecord(spec.slip_circle)) {
    assertKnownOptions(spec.slip_circle, SLIP_CIRCLE_OPTIONS, "civil.slopeStabilityBlock slip_circle");
  }
  if (spec.mode !== "infinite_slope" && spec.mode !== "circular_bishop") {
    throw new ScriptRunError('civil.slopeStabilityBlock: mode must be "infinite_slope" or "circular_bishop".');
  }
  const hasAngle = spec.slope_angle_deg !== undefined;
  const hasRatio = spec.horizontal_to_vertical !== undefined;
  if (!hasAngle && !hasRatio) {
    throw new ScriptRunError("civil.slopeStabilityBlock: provide either slope_angle_deg or horizontal_to_vertical.");
  }
  if (hasAngle && hasRatio) {
    throw new ScriptRunError("civil.slopeStabilityBlock: provide either slope_angle_deg or horizontal_to_vertical, not both.");
  }
  if (spec.mode === "infinite_slope" && spec.slip_depth_ft === undefined) {
    throw new ScriptRunError("civil.slopeStabilityBlock: infinite_slope mode requires slip_depth_ft.");
  }

  const options: Record<string, string | number> = {
    mode: spec.mode,
    slope_height_ft: spec.slope_height_ft,
    c_psf: spec.c_psf,
    phi_deg: spec.phi_deg,
    gamma_pcf: spec.gamma_pcf,
  };
  if (spec.slope_angle_deg !== undefined) options.slope_angle_deg = spec.slope_angle_deg;
  if (spec.horizontal_to_vertical !== undefined) options.horizontal_to_vertical = spec.horizontal_to_vertical;
  if (spec.surcharge_psf !== undefined) options.surcharge_psf = spec.surcharge_psf;
  if (spec.ru !== undefined) options.ru = spec.ru;
  if (spec.kh !== undefined) options.kh = spec.kh;
  if (spec.slip_depth_ft !== undefined) options.slip_depth_ft = spec.slip_depth_ft;
  if (spec.seepage_depth_ratio !== undefined) options.seepage_depth_ratio = spec.seepage_depth_ratio;
  if (spec.n_slices !== undefined) options.n_slices = spec.n_slices;
  if (spec.slip_circle !== undefined) {
    options.slip_center_x_ft = spec.slip_circle.center_x_ft;
    options.slip_center_y_ft = spec.slip_circle.center_y_ft;
    options.slip_radius_ft = spec.slip_circle.radius_ft;
  }
  if (spec.required_fs_static !== undefined) options.required_fs_static = spec.required_fs_static;
  if (spec.required_fs_seismic !== undefined) options.required_fs_seismic = spec.required_fs_seismic;
  if (spec.mark !== undefined) options.mark = spec.mark;

  const cleanMark = typeof spec.mark === "string" && spec.mark.trim() ? spec.mark.trim() : undefined;
  const cleanTitle =
    typeof spec.title === "string" && spec.title.trim()
      ? spec.title.trim()
      : `GEOTECHNICAL SLOPE STABILITY${cleanMark ? ` - ${cleanMark.toUpperCase()}` : ""}`;

  return {
    template: SLOPE_STABILITY_CALC_ID,
    title: cleanTitle,
    options,
  };
}

export const slopeStabilityKit = Object.freeze({ slopeStability, slopeStabilityBlock });
