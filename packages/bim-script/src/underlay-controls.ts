// SPDX-License-Identifier: Apache-2.0
import {
  underlayControlReview as kernelUnderlayControlReview,
  type ModelState,
  type UnderlayControlPointInput,
  type UnderlayControlReview,
} from "@permitzip/bim-kernel";
import type { Measure } from "@permitzip/bim-units";
import { ScriptRunError } from "./context";
import { lengthOptionIn } from "./length-option";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

export type {
  UnderlayControlPointInput,
  UnderlayControlPointResult,
  UnderlayControlPointStatus,
  UnderlayControlResidual,
  UnderlayControlReview,
  UnderlayHeldOutSummary,
} from "@permitzip/bim-kernel";

export interface UnderlayControlReviewSpec {
  readonly underlayId: string;
  readonly crsCode: string;
  readonly horizontalDatum: string;
  readonly verticalDatum: string;
  readonly tolerance: Measure;
  /** Calibration control coordinates in CAD drawing units, vector PDF page points, or image pixels (2 to 32 points). */
  readonly controls: readonly UnderlayControlPointInput[];
  /** Independent held-out check points NOT used to calibrate the underlay (1 to 32 distinct points, disjoint from `controls`). */
  readonly heldOut?: readonly UnderlayControlPointInput[];
  /** Optional explicit tolerance for held-out check points (defaults to `tolerance` when omitted). */
  readonly heldOutTolerance?: Measure;
  /** Digest returned by an earlier review. Unrelated model revisions do not invalidate it. */
  readonly expectedBasisDigest?: string;
}

const SPEC_OPTIONS = knownOptionKeys<UnderlayControlReviewSpec>({
  underlayId: true,
  crsCode: true,
  horizontalDatum: true,
  verticalDatum: true,
  tolerance: true,
  controls: true,
  heldOut: true,
  heldOutTolerance: true,
  expectedBasisDigest: true,
});
const POINT_OPTIONS = knownOptionKeys<UnderlayControlPointInput>({ benchmarkId: true, source: true });
const SOURCE_OPTIONS = knownOptionKeys<UnderlayControlPointInput["source"]>({ x: true, y: true, z: true });

function validatePointList(points: unknown, label: string): void {
  if (!Array.isArray(points)) return;
  for (const [idx, item] of points.entries()) {
    if (item && typeof item === "object") {
      assertKnownOptions(item, POINT_OPTIONS, `${label}[${idx}]`);
      const src = (item as { source?: unknown }).source;
      if (src && typeof src === "object") assertKnownOptions(src, SOURCE_OPTIONS, `${label}[${idx}].source`);
    }
  }
}

/** Validate `documents.reviewUnderlayControls` options before reading the slice. */
export function validateUnderlayControlReviewSpec(spec: UnderlayControlReviewSpec): void {
  const helper = "documents.reviewUnderlayControls";
  if (!spec || typeof spec !== "object") throw new ScriptRunError(`${helper} needs { underlayId, crsCode, horizontalDatum, verticalDatum, tolerance, controls }.`);
  assertKnownOptions(spec, SPEC_OPTIONS, helper);
  validatePointList(spec.controls, `${helper}.controls`);
  if (spec.heldOut !== undefined) validatePointList(spec.heldOut, `${helper}.heldOut`);
}

function lengthMm(value: Measure | undefined, what: string): number {
  if (typeof value !== "object" || value === null || value.kind !== "length") {
    throw new ScriptRunError(`documents.reviewUnderlayControls: ${what} must be a length, like units.mm(2).`);
  }
  return lengthOptionIn(value, "mm", `documents.reviewUnderlayControls: ${what}`);
}

/** Reuse the kernel underlay control verification primitive without modifying calibration. */
export function underlayControlReview(model: ModelState, spec: UnderlayControlReviewSpec): UnderlayControlReview {
  validateUnderlayControlReviewSpec(spec);
  const toleranceMm = lengthMm(spec.tolerance, "tolerance");
  const heldOutToleranceMm = spec.heldOutTolerance !== undefined ? lengthMm(spec.heldOutTolerance, "heldOutTolerance") : undefined;
  return kernelUnderlayControlReview(model, {
    underlayId: spec.underlayId,
    crsCode: spec.crsCode,
    horizontalDatum: spec.horizontalDatum,
    verticalDatum: spec.verticalDatum,
    toleranceMm,
    controls: spec.controls,
    ...(spec.heldOut !== undefined ? { heldOut: spec.heldOut } : {}),
    ...(heldOutToleranceMm !== undefined ? { heldOutToleranceMm } : {}),
    ...(spec.expectedBasisDigest !== undefined ? { expectedBasisDigest: spec.expectedBasisDigest } : {}),
  });
}
