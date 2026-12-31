// SPDX-License-Identifier: Apache-2.0
import { canonicalBytes, payloadDigest } from "../authorship/canonical";
import { isReadonlyArray } from "../is-readonly-array";
import { SITE_ID, modelToShared, siteOf, type SharedCoordinates, type SiteBenchmark } from "../site";
import { resolveUnderlayFrame, underlayPointToModel3d } from "../spaces/underlay-plane";
import { resolveUnderlayVectors } from "../spaces/underlay-vectors";
import type { UnderlayVectorData } from "../spaces/types";
import type { ModelState } from "../types";

/**
 * Verify a calibrated level-hosted underlay against saved site benchmarks,
 * using calibration control points and optional independent held-out check
 * points.
 *
 * Reuses the native underlay transform (`resolveUnderlayFrame` +
 * `underlayPointToModel3d`) and the native 1:1 shared site frame
 * (`modelToShared`). Never fits a second transform and never modifies the
 * underlay's saved calibration.
 */

export interface UnderlayControlPointInput {
  readonly benchmarkId: string;
  /** Source coordinates in CAD drawing units, vector PDF page points, or image pixels. */
  readonly source: { readonly x: number; readonly y: number; readonly z?: number };
}

export interface UnderlayControlReviewInput {
  readonly underlayId: string;
  readonly crsCode: string;
  readonly horizontalDatum: string;
  readonly verticalDatum: string;
  /** Positive tolerance in mm for calibration control points. */
  readonly toleranceMm: number;
  /** Calibration / registration control points (2 to 32 distinct points). */
  readonly controls: readonly UnderlayControlPointInput[];
  /**
   * Independent held-out check points NOT used to calibrate/register the
   * underlay (1 to 32 distinct points, disjoint from `controls` by benchmarkId
   * and by source coordinates).
   */
  readonly heldOut?: readonly UnderlayControlPointInput[];
  /** Optional explicit tolerance in mm for held-out check points. Defaults to `toleranceMm`. */
  readonly heldOutToleranceMm?: number;
  /** Digest returned by an earlier review. Unrelated model revisions do not invalidate it. */
  readonly expectedBasisDigest?: string;
}

export interface UnderlayControlResidual {
  /** Actual minus expected easting, mm. */
  readonly dxMm: number;
  /** Actual minus expected northing, mm. */
  readonly dyMm: number;
  /** Actual minus expected elevation, mm. */
  readonly dzMm: number;
  /** Plan (2D horizontal) radial error `hypot(dxMm, dyMm)`, mm. */
  readonly radialMm: number;
  /** Full 3D Euclidean error `hypot(dxMm, dyMm, dzMm)`, mm. */
  readonly distance3dMm: number;
}

export type UnderlayControlPointStatus =
  | "within_tolerance"
  | "outside_tolerance"
  | "missing_source_point"
  | "missing_benchmark";

export interface UnderlayControlPointResult {
  readonly benchmarkId: string;
  readonly status: UnderlayControlPointStatus;
  readonly actualSharedMm?: SharedCoordinates;
  readonly expectedSharedMm?: SharedCoordinates;
  readonly residualMm?: number;
  readonly deltaMm?: UnderlayControlResidual;
}

export interface UnderlayHeldOutSummary {
  /**
   * "passed": every held-out point was evaluated and fell within tolerance.
   * "failed": at least one held-out point exceeded tolerance.
   * "incomplete": no point exceeded tolerance, but at least one benchmark or source point was missing.
   */
  readonly status: "passed" | "failed" | "incomplete";
  readonly toleranceMm: number;
  readonly count: number;
  readonly evaluatedCount: number;
  readonly withinToleranceCount: number;
  readonly outsideToleranceCount: number;
  readonly missingCount: number;
  /** Root-mean-square 2D radial error across evaluated held-out points, mm (`null` when 0 evaluated). */
  readonly rmsRadialMm: number | null;
  /** Root-mean-square 3D residual error across evaluated held-out points, mm (`null` when 0 evaluated). */
  readonly rms3dMm: number | null;
  /** Maximum 2D radial error across evaluated held-out points, mm (`null` when 0 evaluated). */
  readonly maxRadialMm: number | null;
  /** Maximum 3D residual error across evaluated held-out points, mm (`null` when 0 evaluated). */
  readonly max3dMm: number | null;
  readonly points: readonly UnderlayControlPointResult[];
}

export interface UnderlayControlReview {
  readonly modelRevision: number;
  readonly underlayId: string;
  readonly basisDigest: string;
  readonly status: "aligned" | "mismatch" | "insufficient_controls" | "stale_basis";
  readonly sourceEvidence: "stored_underlay_vectors" | "caller_image_pixels";
  readonly sourceUnit: string;
  readonly toleranceMm: number;
  readonly controls: readonly UnderlayControlPointResult[];
  /** Present when independent held-out check points were supplied. */
  readonly heldOut?: UnderlayHeldOutSummary;
}

export class UnderlayControlReviewError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnderlayControlReviewError";
  }
}

function fail(message: string): never {
  throw new UnderlayControlReviewError(message);
}

const pointKey = (x: number, y: number, z: number) => JSON.stringify([x, y, z]);
const order = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const cleanZero = (v: number) => (v === 0 ? 0 : v);

interface NormalizedPoint {
  readonly benchmarkId: string;
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

function normalizePoints(
  points: readonly UnderlayControlPointInput[],
  min: number,
  max: number,
  label: string,
  requireFlatZ: boolean,
  flatMessage: string,
): readonly NormalizedPoint[] {
  if (!isReadonlyArray(points) || points.length < min || points.length > max) {
    fail(label === "controls"
      ? "Choose two to thirty-two distinct control points."
      : "Choose one to thirty-two distinct held-out check points, or omit heldOut.");
  }
  const normalized = points
    .map(({ benchmarkId, source }): NormalizedPoint => ({
      benchmarkId: typeof benchmarkId === "string" ? benchmarkId : "",
      x: source?.x,
      y: source?.y,
      z: source?.z ?? 0,
    }))
    .sort((a, b) => order(a.benchmarkId, b.benchmarkId));
  if (
    new Set(normalized.map((c) => c.benchmarkId)).size !== normalized.length
    || new Set(normalized.map((c) => pointKey(c.x, c.y, c.z))).size !== normalized.length
    || normalized.some((c) => !c.benchmarkId.trim() || ![c.x, c.y, c.z].every((v) => typeof v === "number" && Number.isFinite(v)) || (requireFlatZ && c.z !== 0))
  ) {
    fail(flatMessage);
  }
  return normalized;
}

function evaluatePoints(
  points: readonly NormalizedPoint[],
  toleranceMm: number,
  sitesById: ReadonlyMap<string, SiteBenchmark>,
  endpoints: ReadonlySet<string> | null,
  toShared: (c: NormalizedPoint) => SharedCoordinates,
): readonly UnderlayControlPointResult[] {
  const results: UnderlayControlPointResult[] = [];
  for (const c of points) {
    const benchmark = sitesById.get(c.benchmarkId);
    if (!benchmark || benchmark.eastingMm === undefined || benchmark.northingMm === undefined) {
      results.push({ benchmarkId: c.benchmarkId, status: "missing_benchmark" });
      continue;
    }
    if (endpoints !== null && !endpoints.has(pointKey(c.x, c.y, c.z))) {
      results.push({ benchmarkId: c.benchmarkId, status: "missing_source_point" });
      continue;
    }
    const expectedSharedMm: SharedCoordinates = {
      eastWest: benchmark.eastingMm,
      northSouth: benchmark.northingMm,
      elevation: benchmark.elevationMm,
    };
    const actualSharedMm = toShared(c);
    const dxMm = cleanZero(actualSharedMm.eastWest - expectedSharedMm.eastWest);
    const dyMm = cleanZero(actualSharedMm.northSouth - expectedSharedMm.northSouth);
    const dzMm = cleanZero(actualSharedMm.elevation - expectedSharedMm.elevation);
    const radialMm = cleanZero(Math.hypot(dxMm, dyMm));
    const distance3dMm = cleanZero(Math.hypot(dxMm, dyMm, dzMm));
    results.push({
      benchmarkId: c.benchmarkId,
      status: distance3dMm <= toleranceMm ? "within_tolerance" : "outside_tolerance",
      expectedSharedMm,
      actualSharedMm,
      residualMm: distance3dMm,
      deltaMm: { dxMm, dyMm, dzMm, radialMm, distance3dMm },
    });
  }
  return results;
}

function summarizeHeldOut(points: readonly UnderlayControlPointResult[], toleranceMm: number): UnderlayHeldOutSummary {
  let withinToleranceCount = 0;
  let outsideToleranceCount = 0;
  let missingCount = 0;
  let sumRadialSq = 0;
  let sum3dSq = 0;
  let maxRadialMm = 0;
  let max3dMm = 0;

  for (const p of points) {
    if (p.status === "within_tolerance") withinToleranceCount++;
    else if (p.status === "outside_tolerance") outsideToleranceCount++;
    else missingCount++;
    if (p.deltaMm) {
      sumRadialSq += p.deltaMm.radialMm * p.deltaMm.radialMm;
      sum3dSq += p.deltaMm.distance3dMm * p.deltaMm.distance3dMm;
      if (p.deltaMm.radialMm > maxRadialMm) maxRadialMm = p.deltaMm.radialMm;
      if (p.deltaMm.distance3dMm > max3dMm) max3dMm = p.deltaMm.distance3dMm;
    }
  }
  const evaluatedCount = withinToleranceCount + outsideToleranceCount;
  const status: UnderlayHeldOutSummary["status"] = outsideToleranceCount > 0
    ? "failed"
    : missingCount > 0
      ? "incomplete"
      : "passed";
  return {
    status,
    toleranceMm,
    count: points.length,
    evaluatedCount,
    withinToleranceCount,
    outsideToleranceCount,
    missingCount,
    rmsRadialMm: evaluatedCount > 0 ? cleanZero(Math.sqrt(sumRadialSq / evaluatedCount)) : null,
    rms3dMm: evaluatedCount > 0 ? cleanZero(Math.sqrt(sum3dSq / evaluatedCount)) : null,
    maxRadialMm: evaluatedCount > 0 ? cleanZero(maxRadialMm) : null,
    max3dMm: evaluatedCount > 0 ? cleanZero(max3dMm) : null,
    points,
  };
}

/** Reuse the native underlay transform and site frame, never a second survey/calibration solver. */
export function underlayControlReview(model: ModelState, spec: UnderlayControlReviewInput): UnderlayControlReview {
  const toleranceMm = spec.toleranceMm;
  if (typeof toleranceMm !== "number" || !Number.isFinite(toleranceMm) || toleranceMm <= 0) {
    fail("Choose a positive control tolerance.");
  }
  const heldOutToleranceMm = spec.heldOutToleranceMm ?? toleranceMm;
  if (typeof heldOutToleranceMm !== "number" || !Number.isFinite(heldOutToleranceMm) || heldOutToleranceMm <= 0) {
    fail("Choose a positive held-out control tolerance.");
  }
  if (spec.expectedBasisDigest !== undefined && !/^sha256:[a-f0-9]{64}$/.test(spec.expectedBasisDigest)) {
    fail("Use the earlier control review’s exact basis digest.");
  }
  const site = siteOf(model);
  const crs = site.crs;
  if (
    model.elements[SITE_ID]?.kind !== "site"
    || !crs?.crsCode
    || !crs.horizontalDatum
    || !crs.verticalDatum
    || crs.crsCode !== spec.crsCode
    || crs.horizontalDatum !== spec.horizontalDatum
    || crs.verticalDatum !== spec.verticalDatum
  ) {
    fail("Read the saved site and use its exact CRS, horizontal datum and vertical datum.");
  }
  if (crs.gridScaleFactor !== undefined && crs.gridScaleFactor !== 1) {
    fail("This review needs the native 1:1 shared frame. Grid-scale conversion is not checked.");
  }
  const u = model.elements[spec.underlayId];
  if (u?.kind !== "drawing_underlay" || !u.calibration || (u.placement && u.placement.kind !== "level")) {
    fail("Choose a calibrated CAD, vector PDF or image drawing on a level.");
  }
  const isImage = u.source.format === "image";
  let vectors: UnderlayVectorData | null = null;
  let sourceUnit: string;
  let sourceEvidence: UnderlayControlReview["sourceEvidence"];
  if (isImage) {
    sourceUnit = "pixel";
    sourceEvidence = "caller_image_pixels";
  } else {
    const resolved = resolveUnderlayVectors(model.elements, u);
    if (resolved.status === "missing") fail(resolved.reason);
    if (resolved.status === "none") fail("Choose a calibrated CAD or vector PDF drawing on a level.");
    vectors = resolved.vectors;
    const detectedUnit = u.source.format === "pdf" ? "pdf-point" : vectors.cadUnit;
    if (!detectedUnit) fail("Confirm the CAD drawing’s source unit before reviewing controls.");
    sourceUnit = detectedUnit;
    sourceEvidence = "stored_underlay_vectors";
  }
  const levelId = u.placement?.levelId ?? u.levelId;
  if (model.elements[levelId]?.kind !== "level") fail("Read the drawing’s host level before reviewing controls.");
  const frame = resolveUnderlayFrame(model.elements, u);
  if (!frame) fail("The drawing’s saved placement is not available.");

  const requireFlatZ = sourceUnit === "pdf-point" || isImage;
  const flatMsg = isImage
    ? "Give each control a distinct benchmark and finite image pixel coordinates (z must be 0)."
    : "Give each control a distinct benchmark and finite drawing endpoint. PDF controls sit on the page.";
  const controls = normalizePoints(spec.controls, 2, 32, "controls", requireFlatZ, flatMsg);
  const heldOutInputs = spec.heldOut !== undefined
    ? normalizePoints(
      spec.heldOut,
      1,
      32,
      "heldOut",
      requireFlatZ,
      isImage
        ? "Give each held-out check a distinct benchmark and finite image pixel coordinates (z must be 0)."
        : "Give each held-out check a distinct benchmark and finite drawing endpoint. PDF controls sit on the page.",
    )
    : undefined;

  if (heldOutInputs) {
    const controlBenchmarks = new Set(controls.map((c) => c.benchmarkId));
    const controlPoints = new Set(controls.map((c) => pointKey(c.x, c.y, c.z)));
    for (const h of heldOutInputs) {
      if (controlBenchmarks.has(h.benchmarkId)) {
        fail(`Held-out check point "${h.benchmarkId}" is already listed in controls. Held-out checks must be independent of calibration controls.`);
      }
      if (controlPoints.has(pointKey(h.x, h.y, h.z))) {
        fail(`Held-out check point "${h.benchmarkId}" reuses a source coordinate from controls. Held-out checks must be independent of calibration controls.`);
      }
    }
  }

  const sitesById = new Map((crs.benchmarks ?? []).map((b) => [b.id, b]));
  const basisDigest = payloadDigest(canonicalBytes({
    kind: "underlay-control-review/v1",
    modelId: model.modelId,
    underlayId: u.id,
    source: u.source,
    ...(vectors !== null ? { vectors } : {}),
    frame,
    calibration: u.calibration,
    site: {
      basePoint: site.basePoint,
      basePointShared: site.basePointShared,
      trueNorthDeg: site.trueNorthDeg,
      crs: crs.crsCode,
      horizontalDatum: crs.horizontalDatum,
      verticalDatum: crs.verticalDatum,
    },
    controls: controls.map((c) => ({ ...c, benchmark: sitesById.get(c.benchmarkId) ?? null })),
    toleranceMm,
    ...(heldOutInputs
      ? {
        heldOut: heldOutInputs.map((c) => ({ ...c, benchmark: sitesById.get(c.benchmarkId) ?? null })),
        ...(spec.heldOutToleranceMm !== undefined ? { heldOutToleranceMm } : {}),
      }
      : {}),
  }));

  let endpoints: Set<string> | null = null;
  if (vectors !== null) {
    endpoints = new Set<string>();
    for (const [ax, ay, bx, by] of vectors.segments) {
      endpoints.add(pointKey(ax, ay, 0));
      endpoints.add(pointKey(bx, by, 0));
    }
    for (const [ax, ay, az, bx, by, bz] of vectors.segments3d ?? []) {
      endpoints.add(pointKey(ax, ay, az));
      endpoints.add(pointKey(bx, by, bz));
    }
  }

  const calibration = u.calibration;
  const toShared = (c: NormalizedPoint) => modelToShared(site, underlayPointToModel3d(frame, calibration, c, c.z));
  const results = evaluatePoints(controls, toleranceMm, sitesById, endpoints, toShared);
  const heldOut = heldOutInputs
    ? summarizeHeldOut(evaluatePoints(heldOutInputs, heldOutToleranceMm, sitesById, endpoints, toShared), heldOutToleranceMm)
    : undefined;

  const baseline = results.some((a) => results.some((b) => a.actualSharedMm && b.actualSharedMm
    && Math.hypot(a.actualSharedMm.eastWest - b.actualSharedMm.eastWest, a.actualSharedMm.northSouth - b.actualSharedMm.northSouth) > 2 * toleranceMm));
  const status: UnderlayControlReview["status"] = spec.expectedBasisDigest !== undefined && spec.expectedBasisDigest !== basisDigest
    ? "stale_basis"
    : results.some((c) => c.status === "outside_tolerance") || heldOut?.status === "failed"
      ? "mismatch"
      : !baseline || results.some((c) => c.status !== "within_tolerance") || heldOut?.status === "incomplete"
        ? "insufficient_controls"
        : "aligned";

  return {
    modelRevision: model.revision,
    underlayId: spec.underlayId,
    basisDigest,
    status,
    sourceEvidence,
    sourceUnit,
    toleranceMm,
    controls: results,
    ...(heldOut ? { heldOut } : {}),
  };
}
