import { fineLengthText, lengthText, unitSystemOf, type UnitSystem } from "../display-units";
import { geometryAt } from "../math/geometry-index";
import type { RunPoint } from "../routing/types";
import { isLiveElement } from "../store";
import type { ElementId, ModelState, Vec2 } from "../types";
import { REFERENCE_MAX_STRETCH_RATIO, REFERENCE_MEASUREMENT_MAX_POINTS } from "./reference-measurement";
import { referenceScaleY } from "./reference-scale";
import { isCalibrated, underlayHostLevelId } from "./space-geometry";
import type { DrawingUnderlay, ReferenceMeasurement } from "./types";
import { model3dToUnderlayPlane, resolveUnderlayFrame, underlayPointToModel3d, type ResolvedUnderlayFrame } from "./underlay-plane";
import { underlayVectorsOf } from "./underlay-vectors";

/**
 * Pure, read-only correspondence primitives for linked reference sheets:
 * 1. Revision-to-revision landmark alignment (`alignReferenceRevision`) with
 *    rigid, similarity, or affine transforms, per-landmark residuals, scale
 *    drift and stretch diagnostics, and non-mutating point/measurement mapping.
 * 2. Adjacent-sheet match-line verification (`checkReferenceMatchLine`) in
 *    common world plane coordinates with gap/overlap band, longitudinal shift,
 *    angular discrepancy, tie-point residuals, and explicit incomplete reports
 *    when either sheet is uncalibrated or sits on a different host plane.
 */

export const REFERENCE_CORRESPONDENCE_MAX_POINTS = REFERENCE_MEASUREMENT_MAX_POINTS;

const MIN_POINT_SEPARATION = 1e-6;
const MIN_SCALE_FACTOR = 1e-6;
const MAX_SCALE_FACTOR = 1e6;
const COLLINEAR_REL_TOL = 1e-10;
const PLANE_NORMAL_DOT_TOL = 1e-6;

/** 2D affine matrix `x' = a*x + b*y + tx`, `y' = c*x + d*y + ty`. */
export interface ReferenceTransform2D {
  readonly a: number;
  readonly b: number;
  readonly c: number;
  readonly d: number;
  readonly tx: number;
  readonly ty: number;
}

export type RevisionAlignmentMode = "rigid" | "similarity" | "affine";
export type RevisionAlignmentCoordinateUnit = "page" | "mm";
export type RevisionAlignmentStatus = "pass" | "warn" | "fail";
export type RevisionMappingDirection = "base_to_revised" | "revised_to_base";

/** One pair of corresponding landmark coordinates on the base and revised sheets. */
export interface RevisionLandmarkPair {
  readonly base: Vec2;
  readonly revised: Vec2;
  readonly label?: string;
}

/** A point to project from one revision's coordinate space onto the other. */
export interface RevisionMapPointInput {
  readonly x: number;
  readonly y: number;
  readonly label?: string;
}

export interface AlignReferenceRevisionOptions {
  /** Transform family: `"rigid"` (rotation + translation), `"similarity"` (default, isotropic scale + rotation + translation), or `"affine"` (independent X/Y scale + shear + rotation + translation, requires >= 3 non-collinear landmarks). */
  readonly mode?: RevisionAlignmentMode;
  /** Units of supplied landmark coordinates: `"page"` (source/page units, default) or `"mm"` (millimetres). */
  readonly coordinateUnit?: RevisionAlignmentCoordinateUnit;
  /** Maximum acceptable landmark residual in millimetres (default 25 mm). */
  readonly toleranceMm?: number;
  /** Scale drift percentage above which a warning is emitted (default 0.5%). */
  readonly scaleDriftWarningPct?: number;
  /** Optional scale drift percentage ceiling above which status becomes `"fail"`. */
  readonly maxScaleDriftPct?: number;
  /** Anisotropic X/Y stretch percentage above which a stretch warning is emitted (default 0.5%). */
  readonly stretchWarningPct?: number;
  /** Angular shear deviation (deg) above which a warning is emitted (default 0.5 deg). */
  readonly shearWarningDeg?: number;
  /** Optional angular shear ceiling (deg) above which status becomes `"fail"`. */
  readonly maxShearDeg?: number;
  /** Optional points to project through the solved alignment without mutating any record. */
  readonly mapPoints?: readonly RevisionMapPointInput[];
  /** Direction for `mapPoints` and `measurementIds` / `includeMeasurements` (default `"base_to_revised"`). */
  readonly mapDirection?: RevisionMappingDirection;
  /** Optional reference measurement IDs on the source sheet to project onto the target sheet without modifying them. */
  readonly measurementIds?: readonly string[];
  /** When true, project every reference measurement stored on the source sheet without modifying them. */
  readonly includeMeasurements?: boolean;
}

export interface RevisionLandmarkResidual {
  readonly index: number;
  readonly label: string;
  readonly base: Vec2;
  readonly revised: Vec2;
  readonly predicted: Vec2;
  /** Residual vector in target coordinate units (`predicted - revised`). */
  readonly dx: number;
  readonly dy: number;
  /** Residual components in millimetres. */
  readonly dxMm: number;
  readonly dyMm: number;
  /** Euclidean residual magnitude in millimetres. */
  readonly residualMm: number;
  readonly withinTolerance: boolean;
}

export interface MappedReferencePoint {
  readonly label?: string;
  readonly source: Vec2;
  readonly mapped: Vec2;
  readonly shift: Vec2;
  readonly shiftMm: number;
}

export interface MappedReferenceMeasurement {
  readonly id: string;
  readonly label: string;
  readonly kind: ReferenceMeasurement["kind"];
  readonly direction: RevisionMappingDirection;
  readonly points: readonly Vec2[];
  readonly otherOutlines?: readonly (readonly Vec2[])[];
  readonly deductions?: readonly (readonly Vec2[])[];
  readonly maxVertexShiftMm: number;
  readonly meanVertexShiftMm: number;
  readonly preservedSourceReview: ReferenceMeasurement["review"];
}

export interface ReferenceRevisionAlignment {
  readonly modelId: string;
  readonly modelRevision: number;
  readonly baseUnderlayId: ElementId;
  readonly baseUnderlayName: string;
  readonly revisedUnderlayId: ElementId;
  readonly revisedUnderlayName: string;
  readonly mode: RevisionAlignmentMode;
  readonly coordinateUnit: RevisionAlignmentCoordinateUnit;
  readonly mmPerUnitSource: "revised" | "base" | "direct_mm";
  readonly status: RevisionAlignmentStatus;
  /** Forward transform mapping base coordinates into revised coordinates. */
  readonly transform: ReferenceTransform2D;
  /** Inverse transform mapping revised coordinates back into base coordinates. */
  readonly inverseTransform: ReferenceTransform2D;
  readonly scaleX: number;
  readonly scaleY: number;
  readonly isotropicScale: number;
  /** Signed percentage scale drift relative to 1.0 (`(isotropicScale - 1) * 100`). */
  readonly scaleDriftPct: number;
  /** Ratio `max(scaleX / scaleY, scaleY / scaleX)` (or auxiliary affine stretch ratio when >= 3 non-collinear landmarks exist in rigid/similarity mode). */
  readonly stretchRatio: number;
  readonly stretchPct: number;
  readonly anisotropicStretch: boolean;
  readonly rotationDeg: number;
  readonly shearDeg: number;
  readonly translation: Vec2;
  readonly toleranceMm: number;
  readonly rmsResidualMm: number;
  readonly maxResidualMm: number;
  /** Redundant scalar constraints (`2 * landmarks.length - transformDof`). */
  readonly degreesOfFreedom: number;
  readonly landmarks: readonly RevisionLandmarkResidual[];
  readonly mappedPoints: readonly MappedReferencePoint[];
  readonly mappedMeasurements: readonly MappedReferenceMeasurement[];
  readonly warnings: readonly string[];
  readonly summary: string;
  readonly readOnly: true;
}

function roundTo(value: number, places: number): number {
  const factor = 10 ** places;
  const rounded = Math.round(value * factor) / factor;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function isFiniteVec2(p: Vec2 | undefined): p is Vec2 {
  return !!p && Number.isFinite(p.x) && Number.isFinite(p.y);
}

function requireNonNegativeFinite(value: number, label: string): number {
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(`${label} must be zero or a positive finite number.`);
  }
  return value;
}

/** Apply a 2D affine transform to a single point. */
export function applyReferenceTransform(transform: ReferenceTransform2D, point: Vec2): Vec2 {
  return {
    x: transform.a * point.x + transform.b * point.y + transform.tx,
    y: transform.c * point.x + transform.d * point.y + transform.ty,
  };
}

/** Invert a non-singular 2D affine transform. */
export function invertReferenceTransform(transform: ReferenceTransform2D): ReferenceTransform2D {
  const det = transform.a * transform.d - transform.b * transform.c;
  if (!Number.isFinite(det) || Math.abs(det) <= 1e-18) {
    throw new Error("The alignment transform is singular and cannot be inverted.");
  }
  const invA = transform.d / det;
  const invB = -transform.b / det;
  const invC = -transform.c / det;
  const invD = transform.a / det;
  return {
    a: invA,
    b: invB,
    c: invC,
    d: invD,
    tx: -(invA * transform.tx + invB * transform.ty),
    ty: -(invC * transform.tx + invD * transform.ty),
  };
}

/** Project a list of 2D points through a solved alignment transform. */
export function mapReferencePoints(transform: ReferenceTransform2D, points: readonly Vec2[]): readonly Vec2[] {
  return points.map((p) => applyReferenceTransform(transform, p));
}

interface CenteredStats {
  readonly meanP: Vec2;
  readonly meanQ: Vec2;
  readonly dp: number;
  readonly dq: number;
  readonly sxx: number;
  readonly syy: number;
  readonly sxy: number;
  readonly qxx: number;
  readonly qyy: number;
  readonly qxy: number;
  readonly detP: number;
  readonly detQ: number;
  readonly crossC: number;
  readonly crossS: number;
  readonly pxqx: number;
  readonly pyqx: number;
  readonly pxqy: number;
  readonly pyqy: number;
}

function computeCenteredStats(landmarks: readonly RevisionLandmarkPair[]): CenteredStats {
  const n = landmarks.length;
  let meanPx = 0;
  let meanPy = 0;
  let meanQx = 0;
  let meanQy = 0;
  for (const lm of landmarks) {
    meanPx += lm.base.x;
    meanPy += lm.base.y;
    meanQx += lm.revised.x;
    meanQy += lm.revised.y;
  }
  meanPx /= n;
  meanPy /= n;
  meanQx /= n;
  meanQy /= n;

  let sxx = 0;
  let syy = 0;
  let sxy = 0;
  let qxx = 0;
  let qyy = 0;
  let qxy = 0;
  let crossC = 0;
  let crossS = 0;
  let pxqx = 0;
  let pyqx = 0;
  let pxqy = 0;
  let pyqy = 0;

  for (const lm of landmarks) {
    const px = lm.base.x - meanPx;
    const py = lm.base.y - meanPy;
    const qx = lm.revised.x - meanQx;
    const qy = lm.revised.y - meanQy;
    sxx += px * px;
    syy += py * py;
    sxy += px * py;
    qxx += qx * qx;
    qyy += qy * qy;
    qxy += qx * qy;
    crossC += px * qx + py * qy;
    crossS += px * qy - py * qx;
    pxqx += px * qx;
    pyqx += py * qx;
    pxqy += px * qy;
    pyqy += py * qy;
  }

  return {
    meanP: { x: meanPx, y: meanPy },
    meanQ: { x: meanQx, y: meanQy },
    dp: sxx + syy,
    dq: qxx + qyy,
    sxx,
    syy,
    sxy,
    qxx,
    qyy,
    qxy,
    detP: sxx * syy - sxy * sxy,
    detQ: qxx * qyy - qxy * qxy,
    crossC,
    crossS,
    pxqx,
    pyqx,
    pxqy,
    pyqy,
  };
}

function isCollinear(det: number, trace: number): boolean {
  return !Number.isFinite(det) || det <= COLLINEAR_REL_TOL * Math.max(1, trace * trace);
}

interface DecomposedLinear {
  readonly scaleX: number;
  readonly scaleY: number;
  readonly isotropicScale: number;
  readonly stretchRatio: number;
  readonly rotationDeg: number;
  readonly shearDeg: number;
  readonly det: number;
}

function decomposeLinear(a: number, b: number, c: number, d: number): DecomposedLinear {
  const scaleX = Math.hypot(a, c);
  const scaleY = Math.hypot(b, d);
  const det = a * d - b * c;
  const isotropicScale = Math.sqrt(Math.max(0, Math.abs(det)));
  const stretchRatio = scaleX > 0 && scaleY > 0 ? Math.max(scaleX / scaleY, scaleY / scaleX) : Infinity;
  const rotationDeg = (Math.atan2(c, a) * 180) / Math.PI;
  const cosShear = scaleX > 0 && scaleY > 0 ? Math.max(-1, Math.min(1, (a * b + c * d) / (scaleX * scaleY))) : 0;
  const shearDeg = (Math.asin(cosShear) * 180) / Math.PI;
  return { scaleX, scaleY, isotropicScale, stretchRatio, rotationDeg, shearDeg, det };
}

function solveAffineLinear(stats: CenteredStats): { readonly a: number; readonly b: number; readonly c: number; readonly d: number } | null {
  if (isCollinear(stats.detP, stats.dp)) return null;
  const a = (stats.syy * stats.pxqx - stats.sxy * stats.pyqx) / stats.detP;
  const b = (-stats.sxy * stats.pxqx + stats.sxx * stats.pyqx) / stats.detP;
  const c = (stats.syy * stats.pxqy - stats.sxy * stats.pyqy) / stats.detP;
  const d = (-stats.sxy * stats.pxqy + stats.sxx * stats.pyqy) / stats.detP;
  if (![a, b, c, d].every(Number.isFinite)) return null;
  return { a, b, c, d };
}

function readLiveUnderlay(model: Pick<ModelState, "elements">, id: ElementId, role: string): DrawingUnderlay {
  const el = model.elements[id];
  if (!isLiveElement(el) || el.kind !== "drawing_underlay") {
    throw new Error(`${role} underlay "${id}" was not found as a live linked drawing in the model.`);
  }
  return el;
}

function validateLandmarks(landmarks: readonly RevisionLandmarkPair[]): void {
  if (!Array.isArray(landmarks as unknown) || landmarks.length < 2) {
    throw new Error("At least 2 corresponding landmark pairs are required to align two revisions.");
  }
  if (landmarks.length > REFERENCE_CORRESPONDENCE_MAX_POINTS) {
    throw new Error(`At most ${REFERENCE_CORRESPONDENCE_MAX_POINTS} landmark pairs can be aligned in one check.`);
  }
  for (let i = 0; i < landmarks.length; i++) {
    const lm = geometryAt(landmarks, i);
    if (!isFiniteVec2(lm.base) || !isFiniteVec2(lm.revised)) {
      throw new Error(`Landmark ${i + 1} must have finite x and y coordinates on both the base and revised sheets.`);
    }
  }
  for (let i = 0; i < landmarks.length; i++) {
    const a = geometryAt(landmarks, i);
    for (let j = i + 1; j < landmarks.length; j++) {
      const b = geometryAt(landmarks, j);
      if (Math.hypot(a.base.x - b.base.x, a.base.y - b.base.y) <= MIN_POINT_SEPARATION) {
        throw new Error(`Landmarks ${i + 1} and ${j + 1} coincide on the base sheet. Pick distinct landmarks with a non-zero baseline.`);
      }
      if (Math.hypot(a.revised.x - b.revised.x, a.revised.y - b.revised.y) <= MIN_POINT_SEPARATION) {
        throw new Error(`Landmarks ${i + 1} and ${j + 1} coincide on the revised sheet. Pick distinct landmarks with a non-zero baseline.`);
      }
    }
  }
}

/**
 * Project one stored `ReferenceMeasurement` across a solved revision alignment
 * without mutating the source record.
 */
export function mapReferenceMeasurementToRevision(
  alignment: Pick<ReferenceRevisionAlignment, "transform" | "inverseTransform">,
  measurement: ReferenceMeasurement,
  direction: RevisionMappingDirection = "base_to_revised",
  mmScale: { readonly x: number; readonly y: number } = {
    x: measurement.calibration.mmPerUnit,
    y: referenceScaleY(measurement.calibration),
  },
): MappedReferenceMeasurement {
  const xform = direction === "base_to_revised" ? alignment.transform : alignment.inverseTransform;
  let maxVertexShiftMm = 0;
  let sumVertexShiftMm = 0;
  let vertexCount = 0;

  const mapRing = (ring: readonly Vec2[]): readonly Vec2[] =>
    ring.map((p) => {
      const mapped = applyReferenceTransform(xform, p);
      const shiftMm = Math.hypot((mapped.x - p.x) * mmScale.x, (mapped.y - p.y) * mmScale.y);
      if (shiftMm > maxVertexShiftMm) maxVertexShiftMm = shiftMm;
      sumVertexShiftMm += shiftMm;
      vertexCount++;
      return mapped;
    });

  const points = mapRing(measurement.points);
  const otherOutlines = measurement.otherOutlines?.map(mapRing);
  const deductions = measurement.deductions?.map(mapRing);

  return {
    id: measurement.id,
    label: measurement.label,
    kind: measurement.kind,
    direction,
    points,
    ...(otherOutlines ? { otherOutlines } : {}),
    ...(deductions ? { deductions } : {}),
    maxVertexShiftMm: roundTo(maxVertexShiftMm, 3),
    meanVertexShiftMm: vertexCount > 0 ? roundTo(sumVertexShiftMm / vertexCount, 3) : 0,
    preservedSourceReview: measurement.review,
  };
}

/**
 * Compute a deterministic rigid, similarity, or affine alignment between two
 * linked reference sheet revisions from corresponding landmark pairs.
 * Strictly read-only: never mutates underlays or existing reference measurements.
 */
export function alignReferenceRevision(
  model: Pick<ModelState, "modelId" | "revision" | "elements"> & { readonly settings?: ModelState["settings"] },
  baseUnderlayId: ElementId,
  revisedUnderlayId: ElementId,
  landmarks: readonly RevisionLandmarkPair[],
  opts: AlignReferenceRevisionOptions = {},
): ReferenceRevisionAlignment {
  if (baseUnderlayId === revisedUnderlayId) {
    throw new Error("Choose two different linked reference sheets for the base and revised revisions.");
  }
  const baseUnderlay = readLiveUnderlay(model, baseUnderlayId, "Base");
  const revisedUnderlay = readLiveUnderlay(model, revisedUnderlayId, "Revised");

  const mode: RevisionAlignmentMode = opts.mode ?? "similarity";
  if (mode !== "rigid" && mode !== "similarity" && mode !== "affine") {
    throw new Error(`Unsupported alignment mode "${String(mode)}". Use "rigid", "similarity", or "affine".`);
  }
  const coordinateUnit: RevisionAlignmentCoordinateUnit = opts.coordinateUnit ?? "page";
  if (coordinateUnit !== "page" && coordinateUnit !== "mm") {
    throw new Error(`Unsupported coordinateUnit "${String(coordinateUnit)}". Use "page" or "mm".`);
  }
  const mapDirection: RevisionMappingDirection = opts.mapDirection ?? "base_to_revised";
  if (mapDirection !== "base_to_revised" && mapDirection !== "revised_to_base") {
    throw new Error(`Unsupported mapDirection "${String(mapDirection)}". Use "base_to_revised" or "revised_to_base".`);
  }

  const toleranceMm = requireNonNegativeFinite(opts.toleranceMm ?? 25, "Alignment tolerance");
  const scaleDriftWarningPct = requireNonNegativeFinite(opts.scaleDriftWarningPct ?? 0.5, "Scale drift warning threshold");
  const maxScaleDriftPct = opts.maxScaleDriftPct === undefined ? undefined : requireNonNegativeFinite(opts.maxScaleDriftPct, "Max scale drift");
  const stretchWarningPct = requireNonNegativeFinite(opts.stretchWarningPct ?? 0.5, "Anisotropic stretch warning threshold");
  const shearWarningDeg = requireNonNegativeFinite(opts.shearWarningDeg ?? 0.5, "Shear warning threshold");
  const maxShearDeg = opts.maxShearDeg === undefined ? undefined : requireNonNegativeFinite(opts.maxShearDeg, "Max shear");

  validateLandmarks(landmarks);

  if (mode === "affine" && landmarks.length < 3) {
    throw new Error(`Affine alignment requires at least 3 non-collinear landmark pairs (got ${landmarks.length}). Add a third landmark or use mode "similarity".`);
  }

  if (coordinateUnit === "page" && !isCalibrated(revisedUnderlay) && !isCalibrated(baseUnderlay)) {
    throw new Error("Neither reference sheet is calibrated yet. Calibrate at least one sheet first, or supply landmark coordinates in millimetres with coordinateUnit \"mm\".");
  }

  const stats = computeCenteredStats(landmarks);
  if (!(stats.dp > 1e-12) || !(stats.dq > 1e-12)) {
    throw new Error("Landmark baseline length is zero. Pick spread-out landmarks across the sheet.");
  }

  const baseCollinear = landmarks.length >= 3 && isCollinear(stats.detP, stats.dp);
  const revisedCollinear = landmarks.length >= 3 && isCollinear(stats.detQ, stats.dq);

  let a: number;
  let b: number;
  let c: number;
  let d: number;
  let transformDof: number;

  if (mode === "affine") {
    if (baseCollinear || revisedCollinear) {
      throw new Error("Landmarks are collinear and cannot determine a 2D affine alignment. Pick at least 3 landmarks that do not lie on a single line.");
    }
    const solved = solveAffineLinear(stats);
    if (!solved) {
      throw new Error("Landmarks are degenerate and cannot determine a 2D affine alignment.");
    }
    ({ a, b, c, d } = solved);
    const det = a * d - b * c;
    if (!Number.isFinite(det) || det <= 1e-12) {
      throw new Error("Landmarks imply a mirrored or collapsed sheet transform. Check landmark pairing order between the base and revised sheets.");
    }
    transformDof = 6;
  } else {
    const csNorm = Math.hypot(stats.crossC, stats.crossS);
    if (!(csNorm > 1e-12)) {
      throw new Error("Landmarks have a degenerate or mirrored correspondence that cannot be aligned with a rigid or similarity transform.");
    }
    if (mode === "rigid") {
      const cos = stats.crossC / csNorm;
      const sin = stats.crossS / csNorm;
      a = cos;
      b = -sin;
      c = sin;
      d = cos;
      transformDof = 3;
    } else {
      a = stats.crossC / stats.dp;
      b = -stats.crossS / stats.dp;
      c = stats.crossS / stats.dp;
      d = stats.crossC / stats.dp;
      transformDof = 4;
    }
  }

  const decomp = decomposeLinear(a, b, c, d);
  if (
    !Number.isFinite(decomp.scaleX) ||
    !Number.isFinite(decomp.scaleY) ||
    decomp.scaleX < MIN_SCALE_FACTOR ||
    decomp.scaleX > MAX_SCALE_FACTOR ||
    decomp.scaleY < MIN_SCALE_FACTOR ||
    decomp.scaleY > MAX_SCALE_FACTOR
  ) {
    throw new Error("Solved alignment scale is out of valid bounds. Check landmark coordinates and units.");
  }
  if (mode === "affine" && (!Number.isFinite(decomp.stretchRatio) || decomp.stretchRatio > REFERENCE_MAX_STRETCH_RATIO)) {
    throw new Error(
      `Solved affine alignment implies an X/Y stretch ratio of ${decomp.stretchRatio.toFixed(2)}:1 (limit ${REFERENCE_MAX_STRETCH_RATIO}:1). Check landmark pairing and units.`,
    );
  }

  const tx = stats.meanQ.x - (a * stats.meanP.x + b * stats.meanP.y);
  const ty = stats.meanQ.y - (c * stats.meanP.x + d * stats.meanP.y);
  const transform: ReferenceTransform2D = { a, b, c, d, tx, ty };
  const inverseTransform = invertReferenceTransform(transform);

  // Determine mm-per-unit conversion in revised coordinate space for residual reporting.
  let mmPerUnitSource: "revised" | "base" | "direct_mm";
  let targetMmPerUnitX: number;
  let targetMmPerUnitY: number;
  if (coordinateUnit === "mm") {
    mmPerUnitSource = "direct_mm";
    targetMmPerUnitX = 1;
    targetMmPerUnitY = 1;
  } else if (isCalibrated(revisedUnderlay)) {
    mmPerUnitSource = "revised";
    targetMmPerUnitX = revisedUnderlay.calibration.mmPerUnit;
    targetMmPerUnitY = referenceScaleY(revisedUnderlay.calibration);
  } else if (isCalibrated(baseUnderlay)) {
    mmPerUnitSource = "base";
    targetMmPerUnitX = baseUnderlay.calibration.mmPerUnit / decomp.scaleX;
    targetMmPerUnitY = referenceScaleY(baseUnderlay.calibration) / decomp.scaleY;
  } else {
    throw new Error("Neither reference sheet is calibrated yet.");
  }

  const landmarkResiduals: RevisionLandmarkResidual[] = [];
  let sumSqResidualMm = 0;
  let maxResidualMm = 0;

  for (let i = 0; i < landmarks.length; i++) {
    const lm = geometryAt(landmarks, i);
    const predicted = applyReferenceTransform(transform, lm.base);
    const dx = predicted.x - lm.revised.x;
    const dy = predicted.y - lm.revised.y;
    const dxMm = dx * targetMmPerUnitX;
    const dyMm = dy * targetMmPerUnitY;
    const residualMm = Math.hypot(dxMm, dyMm);
    sumSqResidualMm += residualMm * residualMm;
    if (residualMm > maxResidualMm) maxResidualMm = residualMm;
    landmarkResiduals.push({
      index: i,
      label: lm.label?.trim() || `Landmark ${i + 1}`,
      base: { x: lm.base.x, y: lm.base.y },
      revised: { x: lm.revised.x, y: lm.revised.y },
      predicted: { x: roundTo(predicted.x, 6), y: roundTo(predicted.y, 6) },
      dx: roundTo(dx, 6),
      dy: roundTo(dy, 6),
      dxMm: roundTo(dxMm, 3),
      dyMm: roundTo(dyMm, 3),
      residualMm: roundTo(residualMm, 3),
      withinTolerance: residualMm <= toleranceMm,
    });
  }

  const rmsResidualMm = Math.sqrt(sumSqResidualMm / landmarks.length);
  const scaleDriftPct = (decomp.isotropicScale - 1) * 100;

  // Detect anisotropic stretch either directly (affine) or via an auxiliary affine check when >= 3 non-collinear landmarks exist.
  let effectiveStretchRatio = decomp.stretchRatio;
  let mirroredHint = false;
  if (mode !== "affine" && landmarks.length >= 3 && !baseCollinear && !revisedCollinear) {
    const auxAffine = solveAffineLinear(stats);
    if (auxAffine) {
      const auxDecomp = decomposeLinear(auxAffine.a, auxAffine.b, auxAffine.c, auxAffine.d);
      if (auxDecomp.det <= 0) {
        mirroredHint = true;
      } else if (Number.isFinite(auxDecomp.stretchRatio)) {
        effectiveStretchRatio = auxDecomp.stretchRatio;
      }
    }
  }
  const stretchPct = (effectiveStretchRatio - 1) * 100;
  const anisotropicStretch = stretchPct > stretchWarningPct;

  const warnings: string[] = [];
  if (mirroredHint) {
    warnings.push("Landmark orientation appears mirrored between the base and revised sheets. Verify landmark pairing order.");
  }
  if (mode !== "affine" && (baseCollinear || revisedCollinear)) {
    warnings.push("All landmarks lie along a single line; add an off-line landmark to verify perpendicular alignment and sheet stretch.");
  }
  if (anisotropicStretch) {
    warnings.push(
      mode === "affine"
        ? `Anisotropic stretch detected (${decomp.scaleX.toFixed(4)} X vs ${decomp.scaleY.toFixed(4)} Y, ${roundTo(stretchPct, 2)}% difference).`
        : `Anisotropic stretch detected (${roundTo(stretchPct, 2)}% X/Y scale difference). Use mode "affine" if the revised sheet is a stretched scan.`,
    );
  }
  if (Math.abs(scaleDriftPct) > scaleDriftWarningPct) {
    const sign = scaleDriftPct >= 0 ? "+" : "";
    warnings.push(`Scale drift of ${sign}${roundTo(scaleDriftPct, 2)}% detected between base and revised sheets (isotropic scale ${decomp.isotropicScale.toFixed(4)}).`);
  }
  if (Math.abs(decomp.shearDeg) > shearWarningDeg) {
    warnings.push(`Sheet shear of ${roundTo(Math.abs(decomp.shearDeg), 3)} deg detected between X and Y axes.`);
  }

  const failedResidual = maxResidualMm > toleranceMm;
  const failedScaleDrift = maxScaleDriftPct !== undefined && Math.abs(scaleDriftPct) > maxScaleDriftPct;
  const failedShear = maxShearDeg !== undefined && Math.abs(decomp.shearDeg) > maxShearDeg;
  const status: RevisionAlignmentStatus =
    failedResidual || failedScaleDrift || failedShear ? "fail" : warnings.length > 0 ? "warn" : "pass";

  // Optional non-mutating point projection.
  const mapXform = mapDirection === "base_to_revised" ? transform : inverseTransform;
  const mapScaleX =
    mapDirection === "base_to_revised"
      ? targetMmPerUnitX
      : coordinateUnit === "mm"
        ? 1
        : isCalibrated(baseUnderlay)
          ? baseUnderlay.calibration.mmPerUnit
          : targetMmPerUnitX * decomp.scaleX;
  const mapScaleY =
    mapDirection === "base_to_revised"
      ? targetMmPerUnitY
      : coordinateUnit === "mm"
        ? 1
        : isCalibrated(baseUnderlay)
          ? referenceScaleY(baseUnderlay.calibration)
          : targetMmPerUnitY * decomp.scaleY;

  const mappedPoints: MappedReferencePoint[] = [];
  if (opts.mapPoints) {
    if (opts.mapPoints.length > REFERENCE_CORRESPONDENCE_MAX_POINTS) {
      throw new Error(`At most ${REFERENCE_CORRESPONDENCE_MAX_POINTS} points can be projected in one alignment call.`);
    }
    for (let i = 0; i < opts.mapPoints.length; i++) {
      const pt = geometryAt(opts.mapPoints, i);
      if (!isFiniteVec2(pt)) {
        throw new Error(`mapPoints[${i}] must have finite x and y coordinates.`);
      }
      const mapped = applyReferenceTransform(mapXform, pt);
      const shift = { x: mapped.x - pt.x, y: mapped.y - pt.y };
      const shiftMm = Math.hypot(shift.x * mapScaleX, shift.y * mapScaleY);
      mappedPoints.push({
        ...(pt.label?.trim() ? { label: pt.label.trim() } : {}),
        source: { x: pt.x, y: pt.y },
        mapped: { x: roundTo(mapped.x, 6), y: roundTo(mapped.y, 6) },
        shift: { x: roundTo(shift.x, 6), y: roundTo(shift.y, 6) },
        shiftMm: roundTo(shiftMm, 3),
      });
    }
  }

  // Optional non-mutating reference measurement outline projection.
  const mappedMeasurements: MappedReferenceMeasurement[] = [];
  const sourceUnderlay = mapDirection === "base_to_revised" ? baseUnderlay : revisedUnderlay;
  const sourceRows = sourceUnderlay.referenceMeasurements ?? [];
  let selectedRows: readonly ReferenceMeasurement[] = [];
  if (opts.measurementIds && opts.measurementIds.length > 0) {
    const byId = new Map(sourceRows.map((row) => [row.id, row]));
    const resolved: ReferenceMeasurement[] = [];
    for (const id of opts.measurementIds) {
      const row = byId.get(id);
      if (!row) {
        throw new Error(`Reference measurement "${id}" was not found on "${sourceUnderlay.source.name}".`);
      }
      resolved.push(row);
    }
    selectedRows = resolved;
  } else if (opts.includeMeasurements) {
    selectedRows = sourceRows;
  }
  for (const row of selectedRows) {
    mappedMeasurements.push(
      mapReferenceMeasurementToRevision({ transform, inverseTransform }, row, mapDirection, { x: mapScaleX, y: mapScaleY }),
    );
  }

  const uSys: UnitSystem = unitSystemOf(model);
  const summary =
    status === "pass"
      ? `${baseUnderlay.source.name} aligns with ${revisedUnderlay.source.name} (${mode}): max residual ${fineLengthText(maxResidualMm, uSys)}, RMS ${fineLengthText(rmsResidualMm, uSys)} (tolerance ${fineLengthText(toleranceMm, uSys)}).`
      : status === "warn"
        ? `${baseUnderlay.source.name} aligns with ${revisedUnderlay.source.name} (${mode}) with warnings: max residual ${fineLengthText(maxResidualMm, uSys)}, RMS ${fineLengthText(rmsResidualMm, uSys)} — ${warnings.join(" ")}`
        : `${baseUnderlay.source.name} failed alignment with ${revisedUnderlay.source.name} (${mode}): max residual ${fineLengthText(maxResidualMm, uSys)}, RMS ${fineLengthText(rmsResidualMm, uSys)} (tolerance ${fineLengthText(toleranceMm, uSys)}).`;

  return {
    modelId: model.modelId,
    modelRevision: model.revision,
    baseUnderlayId: baseUnderlay.id,
    baseUnderlayName: baseUnderlay.source.name,
    revisedUnderlayId: revisedUnderlay.id,
    revisedUnderlayName: revisedUnderlay.source.name,
    mode,
    coordinateUnit,
    mmPerUnitSource,
    status,
    transform,
    inverseTransform,
    scaleX: roundTo(decomp.scaleX, 6),
    scaleY: roundTo(decomp.scaleY, 6),
    isotropicScale: roundTo(decomp.isotropicScale, 6),
    scaleDriftPct: roundTo(scaleDriftPct, 4),
    stretchRatio: roundTo(effectiveStretchRatio, 6),
    stretchPct: roundTo(stretchPct, 4),
    anisotropicStretch,
    rotationDeg: roundTo(decomp.rotationDeg, 4),
    shearDeg: roundTo(decomp.shearDeg, 4),
    translation: { x: roundTo(tx, 6), y: roundTo(ty, 6) },
    toleranceMm,
    rmsResidualMm: roundTo(rmsResidualMm, 3),
    maxResidualMm: roundTo(maxResidualMm, 3),
    degreesOfFreedom: Math.max(0, 2 * landmarks.length - transformDof),
    landmarks: landmarkResiduals,
    mappedPoints,
    mappedMeasurements,
    warnings,
    summary,
    readOnly: true,
  };
}

// ---------------------------------------------------------------- adjacent-sheet match-line check

export interface MatchLineSegment {
  readonly start: Vec2;
  readonly end: Vec2;
}

export interface MatchLineTiePoint {
  readonly sheetA: Vec2;
  readonly sheetB: Vec2;
  readonly label?: string;
}

export type MatchLineStatus = "pass" | "warn" | "fail" | "incomplete";
export type MatchLineSeamKind = "flush" | "gap" | "overlap" | "crossed" | "offset_unknown_side";

export interface CheckReferenceMatchLineOptions {
  /** Optional point in sheet A's page coordinates on the drawn interior side of matchLineA (used to distinguish gap vs overlap). */
  readonly sheetAInterior?: Vec2;
  /** Optional point in sheet B's page coordinates on the drawn interior side of matchLineB (used to verify opposite-side orientation). */
  readonly sheetBInterior?: Vec2;
  /** Optional sheet A page size (source units) used to infer interior centroid when `sheetAInterior` and vector bounds are absent. */
  readonly pageSizeA?: Vec2;
  /** Optional sheet B page size (source units) used to infer interior centroid when `sheetBInterior` and vector bounds are absent. */
  readonly pageSizeB?: Vec2;
  /** Optional corresponding tie points along the match line on sheet A and sheet B (page coordinates). */
  readonly tiePoints?: readonly MatchLineTiePoint[];
  /** Maximum allowed gap/overlap perpendicular band in millimetres (default 25 mm). */
  readonly gapOverlapToleranceMm?: number;
  /** Maximum allowed longitudinal shift along the match line in millimetres (default `gapOverlapToleranceMm`). */
  readonly longitudinalToleranceMm?: number;
  /** Maximum allowed angular discrepancy between the two match lines in degrees (default 0.5 deg). */
  readonly angleToleranceDeg?: number;
  /** Maximum allowed world-space distance between corresponding tie points in millimetres (default `gapOverlapToleranceMm`). */
  readonly tiePointToleranceMm?: number;
  /** Maximum allowed normal separation between the two sheets' host planes in millimetres (default 1 mm). */
  readonly planeToleranceMm?: number;
}

export interface MatchLineTiePointResidual {
  readonly index: number;
  readonly label: string;
  readonly sheetA: Vec2;
  readonly sheetB: Vec2;
  readonly worldA: RunPoint;
  readonly worldB: RunPoint;
  readonly offsetMm: number;
  readonly lateralOffsetMm: number;
  readonly longitudinalOffsetMm: number;
  readonly withinTolerance: boolean;
}

export interface MatchLineCheckDetail {
  readonly passed: boolean;
  readonly measured: number;
  readonly tolerance: number;
}

export interface MatchLineMetrics {
  readonly worldLineA: { readonly start: RunPoint; readonly end: RunPoint; readonly lengthMm: number };
  readonly worldLineB: { readonly start: RunPoint; readonly end: RunPoint; readonly lengthMm: number };
  /** Perpendicular distance between the match-line midpoints (mm). */
  readonly lateralOffsetMm: number;
  /** Maximum perpendicular distance of sheet B's match-line endpoints from sheet A's match line (mm). */
  readonly maxLateralOffsetMm: number;
  /** Signed midpoint offset along sheet A's outward seam normal (+ gap, - overlap), or null if interior side is unknown. */
  readonly signedLateralOffsetMm: number | null;
  /** Signed midpoint shift of sheet B's match line along sheet A's match-line direction (mm). */
  readonly longitudinalShiftMm: number;
  /** Maximum absolute longitudinal shift across the declared start/end endpoints (mm). */
  readonly maxEndpointLongitudinalShiftMm: number;
  /** Absolute length difference between sheet A and sheet B match lines in world space (mm). */
  readonly lengthDiffMm: number;
  /** Angular discrepancy between the directed world-space match lines (deg, 0..180). */
  readonly angularDiscrepancyDeg: number;
  readonly seamKind: MatchLineSeamKind;
  /** Maximum gap width along the match line (mm), or null when interior side is unknown. */
  readonly gapMm: number | null;
  /** Maximum overlap width along the match line (mm), or null when interior side is unknown. */
  readonly overlapMm: number | null;
  /** Worst-case perpendicular mismatch band width across the match line (mm). */
  readonly bandMm: number;
  readonly rmsTiePointOffsetMm: number | null;
  readonly maxTiePointOffsetMm: number | null;
  readonly checks: {
    readonly lateral: MatchLineCheckDetail;
    readonly longitudinal: MatchLineCheckDetail;
    readonly angle: MatchLineCheckDetail;
    readonly tiePoints: MatchLineCheckDetail | null;
  };
}

export interface ReferenceMatchLineReport {
  readonly modelId: string;
  readonly modelRevision: number;
  readonly sheetAId: ElementId;
  readonly sheetAName: string;
  readonly sheetBId: ElementId;
  readonly sheetBName: string;
  readonly status: MatchLineStatus;
  readonly complete: boolean;
  readonly sheetACalibrated: boolean;
  readonly sheetBCalibrated: boolean;
  readonly planeCompatible: boolean | null;
  readonly hostLabelA: string | null;
  readonly hostLabelB: string | null;
  readonly planeSeparationMm: number | null;
  readonly planeNormalAngleDeg: number | null;
  readonly tolerances: {
    readonly gapOverlapToleranceMm: number;
    readonly longitudinalToleranceMm: number;
    readonly angleToleranceDeg: number;
    readonly tiePointToleranceMm: number;
    readonly planeToleranceMm: number;
  };
  readonly metrics: MatchLineMetrics | null;
  readonly tiePoints: readonly MatchLineTiePointResidual[];
  readonly incompleteReasons: readonly string[];
  readonly warnings: readonly string[];
  readonly summary: string;
  readonly readOnly: true;
}

function validateMatchLine(line: MatchLineSegment, label: string): void {
  if (!line || !isFiniteVec2(line.start) || !isFiniteVec2(line.end)) {
    throw new Error(`${label} must have finite start and end coordinates.`);
  }
  if (!(Math.hypot(line.end.x - line.start.x, line.end.y - line.start.y) > MIN_POINT_SEPARATION)) {
    throw new Error(`${label} has zero length. Pick two distinct endpoints along the match line.`);
  }
}

function inferSheetInterior(
  model: Pick<ModelState, "elements">,
  underlay: DrawingUnderlay,
  explicitInterior?: Vec2,
  pageSize?: Vec2,
): Vec2 | null {
  if (explicitInterior) {
    if (!isFiniteVec2(explicitInterior)) throw new Error("Interior point must have finite x and y coordinates.");
    return explicitInterior;
  }
  const vectors = underlayVectorsOf(model.elements, underlay);
  if (vectors) {
    const b = vectors.bounds;
    if ([b.minX, b.maxX, b.minY, b.maxY].every(Number.isFinite) && b.maxX > b.minX && b.maxY > b.minY) {
      return { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 };
    }
  }
  if (pageSize) {
    if (!isFiniteVec2(pageSize) || !(pageSize.x > 0) || !(pageSize.y > 0)) {
      throw new Error("Page size must have positive finite width and height.");
    }
    return { x: pageSize.x / 2, y: pageSize.y / 2 };
  }
  return null;
}

function dot3(a: RunPoint, b: RunPoint): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

function roundPoint3(p: RunPoint): RunPoint {
  return { x: roundTo(p.x, 3), y: roundTo(p.y, 3), z: roundTo(p.z, 3) };
}

function toPlaneVec2(frame: ResolvedUnderlayFrame, p: RunPoint): Vec2 {
  const proj = model3dToUnderlayPlane(frame, p);
  return { x: proj.u, y: proj.v };
}

/**
 * Verify world-space match-line alignment between two adjacent registered
 * reference sheets (`sheetA` and `sheetB`). Reports exact lateral offset,
 * longitudinal shift, angular discrepancy, gap/overlap band, and per-tie-point
 * residuals, or an explicit `"incomplete"` report when either sheet is
 * uncalibrated or lies on a different host plane. Strictly read-only.
 */
export function checkReferenceMatchLine(
  model: Pick<ModelState, "modelId" | "revision" | "elements"> & { readonly settings?: ModelState["settings"] },
  sheetAId: ElementId,
  sheetBId: ElementId,
  matchLineA: MatchLineSegment,
  matchLineB: MatchLineSegment,
  opts: CheckReferenceMatchLineOptions = {},
): ReferenceMatchLineReport {
  if (sheetAId === sheetBId) {
    throw new Error("Choose two different adjacent reference sheets to check a match line.");
  }
  const sheetA = readLiveUnderlay(model, sheetAId, "Sheet A");
  const sheetB = readLiveUnderlay(model, sheetBId, "Sheet B");

  validateMatchLine(matchLineA, "Sheet A match line");
  validateMatchLine(matchLineB, "Sheet B match line");

  const gapOverlapToleranceMm = requireNonNegativeFinite(opts.gapOverlapToleranceMm ?? 25, "Gap/overlap tolerance");
  const longitudinalToleranceMm = requireNonNegativeFinite(opts.longitudinalToleranceMm ?? gapOverlapToleranceMm, "Longitudinal shift tolerance");
  const angleToleranceDeg = requireNonNegativeFinite(opts.angleToleranceDeg ?? 0.5, "Angular tolerance");
  const tiePointToleranceMm = requireNonNegativeFinite(opts.tiePointToleranceMm ?? gapOverlapToleranceMm, "Tie-point tolerance");
  const planeToleranceMm = requireNonNegativeFinite(opts.planeToleranceMm ?? 1, "Host plane tolerance");

  const tiePointInputs = opts.tiePoints ?? [];
  if (tiePointInputs.length > REFERENCE_CORRESPONDENCE_MAX_POINTS) {
    throw new Error(`At most ${REFERENCE_CORRESPONDENCE_MAX_POINTS} match-line tie points can be checked in one call.`);
  }
  for (let i = 0; i < tiePointInputs.length; i++) {
    const tp = geometryAt(tiePointInputs, i);
    if (!isFiniteVec2(tp.sheetA) || !isFiniteVec2(tp.sheetB)) {
      throw new Error(`Tie point ${i + 1} must have finite coordinates on both sheets.`);
    }
  }

  // Validate explicit interior/page-size inputs up front even when a sheet is uncalibrated.
  const interiorASource = inferSheetInterior(model, sheetA, opts.sheetAInterior, opts.pageSizeA);
  const interiorBSource = inferSheetInterior(model, sheetB, opts.sheetBInterior, opts.pageSizeB);

  const tolerances = {
    gapOverlapToleranceMm,
    longitudinalToleranceMm,
    angleToleranceDeg,
    tiePointToleranceMm,
    planeToleranceMm,
  };

  const sheetACalibrated = isCalibrated(sheetA);
  const sheetBCalibrated = isCalibrated(sheetB);
  const frameA = resolveUnderlayFrame(model.elements, sheetA);
  const frameB = resolveUnderlayFrame(model.elements, sheetB);
  const uSys: UnitSystem = unitSystemOf(model);

  const incompleteReasons: string[] = [];
  if (!sheetACalibrated) {
    incompleteReasons.push(`${sheetA.source.name} is not calibrated yet. Calibrate both sheets before checking their match line.`);
  }
  if (!sheetBCalibrated) {
    incompleteReasons.push(`${sheetB.source.name} is not calibrated yet. Calibrate both sheets before checking their match line.`);
  }
  if (!frameA) {
    incompleteReasons.push(`${sheetA.source.name}'s host plane could not be resolved.`);
  }
  if (!frameB) {
    incompleteReasons.push(`${sheetB.source.name}'s host plane could not be resolved.`);
  }

  let planeCompatible: boolean | null = null;
  let planeSeparationMm: number | null = null;
  let planeNormalAngleDeg: number | null = null;

  if (frameA && frameB) {
    const normalDot = Math.min(1, Math.abs(dot3(frameA.normal, frameB.normal)));
    planeNormalAngleDeg = roundTo((Math.acos(normalDot) * 180) / Math.PI, 4);
    const sep = Math.abs(model3dToUnderlayPlane(frameA, frameB.origin).d);
    planeSeparationMm = roundTo(sep, 3);
    const hostLevelA = underlayHostLevelId(sheetA);
    const hostLevelB = underlayHostLevelId(sheetB);
    const distinctHostLevels =
      frameA.hostKind === "level" && frameB.hostKind === "level" && hostLevelA !== undefined && hostLevelB !== undefined && hostLevelA !== hostLevelB;
    const normalsParallel = Math.abs(normalDot - 1) <= PLANE_NORMAL_DOT_TOL;
    const coplanar = normalsParallel && sep <= planeToleranceMm;
    planeCompatible = coplanar && !distinctHostLevels;
    if (!planeCompatible) {
      if (!normalsParallel) {
        incompleteReasons.push(
          `${sheetA.source.name} (${frameA.hostLabel}) and ${sheetB.source.name} (${frameB.hostLabel}) lie on non-parallel planes (${planeNormalAngleDeg} deg apart). Place both sheets on the same host plane before checking the match line.`,
        );
      } else if (distinctHostLevels) {
        incompleteReasons.push(
          `${sheetA.source.name} (${frameA.hostLabel}) and ${sheetB.source.name} (${frameB.hostLabel}) are hosted on different levels (separation ${lengthText(sep, uSys)}). Place adjacent sheets on the same host plane before checking the match line.`,
        );
      } else {
        incompleteReasons.push(
          `${sheetA.source.name} (${frameA.hostLabel}) and ${sheetB.source.name} (${frameB.hostLabel}) sit on offset planes (${lengthText(sep, uSys)} apart, tolerance ${fineLengthText(planeToleranceMm, uSys)}).`,
        );
      }
    }
  }

  if (incompleteReasons.length > 0 || !sheetACalibrated || !sheetBCalibrated || !frameA || !frameB) {
    return {
      modelId: model.modelId,
      modelRevision: model.revision,
      sheetAId: sheetA.id,
      sheetAName: sheetA.source.name,
      sheetBId: sheetB.id,
      sheetBName: sheetB.source.name,
      status: "incomplete",
      complete: false,
      sheetACalibrated,
      sheetBCalibrated,
      planeCompatible,
      hostLabelA: frameA?.hostLabel ?? null,
      hostLabelB: frameB?.hostLabel ?? null,
      planeSeparationMm,
      planeNormalAngleDeg,
      tolerances,
      metrics: null,
      tiePoints: [],
      incompleteReasons,
      warnings: [...incompleteReasons],
      summary: `Match-line check between ${sheetA.source.name} and ${sheetB.source.name} is incomplete: ${incompleteReasons.join(" ")}`,
      readOnly: true,
    };
  }

  // Map match-line endpoints into 3D world space, then project onto common plane frameA.
  const worldAStart = underlayPointToModel3d(frameA, sheetA.calibration, matchLineA.start);
  const worldAEnd = underlayPointToModel3d(frameA, sheetA.calibration, matchLineA.end);
  const worldBStart = underlayPointToModel3d(frameB, sheetB.calibration, matchLineB.start);
  const worldBEnd = underlayPointToModel3d(frameB, sheetB.calibration, matchLineB.end);

  const pA0 = toPlaneVec2(frameA, worldAStart);
  const pA1 = toPlaneVec2(frameA, worldAEnd);
  const pB0 = toPlaneVec2(frameA, worldBStart);
  const pB1 = toPlaneVec2(frameA, worldBEnd);

  const lenA = Math.hypot(pA1.x - pA0.x, pA1.y - pA0.y);
  const lenB = Math.hypot(pB1.x - pB0.x, pB1.y - pB0.y);
  if (!(lenA > MIN_POINT_SEPARATION) || !(lenB > MIN_POINT_SEPARATION)) {
    throw new Error("Calibrated match line collapsed to zero world length. Check sheet scale calibration.");
  }

  const uA: Vec2 = { x: (pA1.x - pA0.x) / lenA, y: (pA1.y - pA0.y) / lenA };
  const uB: Vec2 = { x: (pB1.x - pB0.x) / lenB, y: (pB1.y - pB0.y) / lenB };
  const dirDot = Math.max(-1, Math.min(1, uA.x * uB.x + uA.y * uB.y));
  const angularDiscrepancyDeg = (Math.acos(dirDot) * 180) / Math.PI;

  const midA: Vec2 = { x: (pA0.x + pA1.x) / 2, y: (pA0.y + pA1.y) / 2 };
  const midB: Vec2 = { x: (pB0.x + pB1.x) / 2, y: (pB0.y + pB1.y) / 2 };

  // Build perpendicular unit normal to matchLineA. Orient it outward from sheet A when an interior point is known.
  let normal: Vec2 = { x: -uA.y, y: uA.x };
  let sideKnown = false;
  const warnings: string[] = [];

  if (interiorASource) {
    const interiorAPlane = toPlaneVec2(frameA, underlayPointToModel3d(frameA, sheetA.calibration, interiorASource));
    const sideDotA = (interiorAPlane.x - midA.x) * normal.x + (interiorAPlane.y - midA.y) * normal.y;
    if (Math.abs(sideDotA) > 1e-3) {
      if (sideDotA > 0) {
        normal = { x: -normal.x, y: -normal.y };
      }
      sideKnown = true;
    }
  }

  if (sideKnown && interiorBSource) {
    const interiorBPlane = toPlaneVec2(frameA, underlayPointToModel3d(frameB, sheetB.calibration, interiorBSource));
    const sideDotB = (interiorBPlane.x - midB.x) * normal.x + (interiorBPlane.y - midB.y) * normal.y;
    if (sideDotB < -1e-3) {
      warnings.push(
        `Both ${sheetA.source.name} and ${sheetB.source.name} appear to lie on the same side of the match line. Verify sheet placement or interior side orientation.`,
      );
    }
  }

  if (dirDot < -0.5) {
    warnings.push("Sheet B's match-line direction points opposite to Sheet A's; check whether Sheet B is rotated 180 deg or the endpoints were reversed.");
  }

  const signedB0 = (pB0.x - pA0.x) * normal.x + (pB0.y - pA0.y) * normal.y;
  const signedB1 = (pB1.x - pA0.x) * normal.x + (pB1.y - pA0.y) * normal.y;
  const signedMid = (signedB0 + signedB1) / 2;
  const lateralOffsetMm = Math.abs(signedMid);
  const maxLateralOffsetMm = Math.max(Math.abs(signedB0), Math.abs(signedB1));

  const longitudinalShiftMm = (midB.x - midA.x) * uA.x + (midB.y - midA.y) * uA.y;
  const shiftStartMm = (pB0.x - pA0.x) * uA.x + (pB0.y - pA0.y) * uA.y;
  const shiftEndMm = (pB1.x - pA1.x) * uA.x + (pB1.y - pA1.y) * uA.y;
  const maxEndpointLongitudinalShiftMm = Math.max(Math.abs(shiftStartMm), Math.abs(shiftEndMm));
  const lengthDiffMm = Math.abs(lenB - lenA);

  let seamKind: MatchLineSeamKind;
  let gapMm: number | null;
  let overlapMm: number | null;
  const bandMm = maxLateralOffsetMm;

  if (!sideKnown) {
    seamKind = bandMm <= 1e-6 ? "flush" : "offset_unknown_side";
    gapMm = null;
    overlapMm = null;
  } else {
    const rawGap = Math.max(0, signedB0, signedB1);
    const rawOverlap = Math.max(0, -signedB0, -signedB1);
    gapMm = roundTo(rawGap, 3);
    overlapMm = roundTo(rawOverlap, 3);
    if (rawGap <= 1e-6 && rawOverlap <= 1e-6) seamKind = "flush";
    else if (rawGap > 1e-6 && rawOverlap > 1e-6) seamKind = "crossed";
    else if (rawGap > 1e-6) seamKind = "gap";
    else seamKind = "overlap";
  }

  // Evaluate optional tie points along the match line.
  const tiePoints: MatchLineTiePointResidual[] = [];
  let sumSqTieMm = 0;
  let maxTieMm = 0;
  for (let i = 0; i < tiePointInputs.length; i++) {
    const tp = geometryAt(tiePointInputs, i);
    const worldA = underlayPointToModel3d(frameA, sheetA.calibration, tp.sheetA);
    const worldB = underlayPointToModel3d(frameB, sheetB.calibration, tp.sheetB);
    const tpA = toPlaneVec2(frameA, worldA);
    const tpB = toPlaneVec2(frameA, worldB);
    const dx = worldB.x - worldA.x;
    const dy = worldB.y - worldA.y;
    const dz = worldB.z - worldA.z;
    const offsetMm = Math.hypot(dx, dy, dz);
    const tpLateral = (tpB.x - tpA.x) * normal.x + (tpB.y - tpA.y) * normal.y;
    const tpLongitudinal = (tpB.x - tpA.x) * uA.x + (tpB.y - tpA.y) * uA.y;
    sumSqTieMm += offsetMm * offsetMm;
    if (offsetMm > maxTieMm) maxTieMm = offsetMm;
    tiePoints.push({
      index: i,
      label: tp.label?.trim() || `Tie point ${i + 1}`,
      sheetA: { x: tp.sheetA.x, y: tp.sheetA.y },
      sheetB: { x: tp.sheetB.x, y: tp.sheetB.y },
      worldA: roundPoint3(worldA),
      worldB: roundPoint3(worldB),
      offsetMm: roundTo(offsetMm, 3),
      lateralOffsetMm: roundTo(Math.abs(tpLateral), 3),
      longitudinalOffsetMm: roundTo(tpLongitudinal, 3),
      withinTolerance: offsetMm <= tiePointToleranceMm,
    });
  }

  const rmsTiePointOffsetMm = tiePoints.length > 0 ? roundTo(Math.sqrt(sumSqTieMm / tiePoints.length), 3) : null;
  const maxTiePointOffsetMm = tiePoints.length > 0 ? roundTo(maxTieMm, 3) : null;

  const lateralCheck: MatchLineCheckDetail = {
    passed: maxLateralOffsetMm <= gapOverlapToleranceMm,
    measured: roundTo(maxLateralOffsetMm, 3),
    tolerance: gapOverlapToleranceMm,
  };
  const longitudinalCheck: MatchLineCheckDetail = {
    passed: Math.abs(longitudinalShiftMm) <= longitudinalToleranceMm && maxEndpointLongitudinalShiftMm <= longitudinalToleranceMm,
    measured: roundTo(Math.max(Math.abs(longitudinalShiftMm), maxEndpointLongitudinalShiftMm), 3),
    tolerance: longitudinalToleranceMm,
  };
  const angleCheck: MatchLineCheckDetail = {
    passed: angularDiscrepancyDeg <= angleToleranceDeg,
    measured: roundTo(angularDiscrepancyDeg, 4),
    tolerance: angleToleranceDeg,
  };
  const tiePointsCheck: MatchLineCheckDetail | null =
    maxTiePointOffsetMm === null
      ? null
      : {
          passed: maxTiePointOffsetMm <= tiePointToleranceMm,
          measured: maxTiePointOffsetMm,
          tolerance: tiePointToleranceMm,
        };

  const anyFailed =
    !lateralCheck.passed || !longitudinalCheck.passed || !angleCheck.passed || (tiePointsCheck !== null && !tiePointsCheck.passed);
  const status: MatchLineStatus = anyFailed ? "fail" : warnings.length > 0 ? "warn" : "pass";

  const seamText =
    seamKind === "flush"
      ? "flush seam"
      : seamKind === "gap"
        ? `gap of ${fineLengthText(gapMm ?? bandMm, uSys)}`
        : seamKind === "overlap"
          ? `overlap of ${fineLengthText(overlapMm ?? bandMm, uSys)}`
          : seamKind === "crossed"
            ? `crossed seam (gap ${fineLengthText(gapMm ?? 0, uSys)}, overlap ${fineLengthText(overlapMm ?? 0, uSys)})`
            : `lateral offset ${fineLengthText(bandMm, uSys)}`;

  const summary =
    status === "pass"
      ? `Match line between ${sheetA.source.name} and ${sheetB.source.name} passed: ${seamText}, longitudinal shift ${fineLengthText(Math.abs(longitudinalShiftMm), uSys)}, angle ${roundTo(angularDiscrepancyDeg, 3)} deg.`
      : status === "warn"
        ? `Match line between ${sheetA.source.name} and ${sheetB.source.name} passed tolerances with warnings (${seamText}): ${warnings.join(" ")}`
        : `Match line between ${sheetA.source.name} and ${sheetB.source.name} failed: ${seamText} (tolerance ${fineLengthText(gapOverlapToleranceMm, uSys)}), longitudinal shift ${fineLengthText(Math.max(Math.abs(longitudinalShiftMm), maxEndpointLongitudinalShiftMm), uSys)} (tolerance ${fineLengthText(longitudinalToleranceMm, uSys)}), angle ${roundTo(angularDiscrepancyDeg, 3)} deg (tolerance ${angleToleranceDeg} deg).`;

  return {
    modelId: model.modelId,
    modelRevision: model.revision,
    sheetAId: sheetA.id,
    sheetAName: sheetA.source.name,
    sheetBId: sheetB.id,
    sheetBName: sheetB.source.name,
    status,
    complete: true,
    sheetACalibrated: true,
    sheetBCalibrated: true,
    planeCompatible: true,
    hostLabelA: frameA.hostLabel,
    hostLabelB: frameB.hostLabel,
    planeSeparationMm,
    planeNormalAngleDeg,
    tolerances,
    metrics: {
      worldLineA: { start: roundPoint3(worldAStart), end: roundPoint3(worldAEnd), lengthMm: roundTo(lenA, 3) },
      worldLineB: { start: roundPoint3(worldBStart), end: roundPoint3(worldBEnd), lengthMm: roundTo(lenB, 3) },
      lateralOffsetMm: roundTo(lateralOffsetMm, 3),
      maxLateralOffsetMm: roundTo(maxLateralOffsetMm, 3),
      signedLateralOffsetMm: sideKnown ? roundTo(signedMid, 3) : null,
      longitudinalShiftMm: roundTo(longitudinalShiftMm, 3),
      maxEndpointLongitudinalShiftMm: roundTo(maxEndpointLongitudinalShiftMm, 3),
      lengthDiffMm: roundTo(lengthDiffMm, 3),
      angularDiscrepancyDeg: roundTo(angularDiscrepancyDeg, 4),
      seamKind,
      gapMm,
      overlapMm,
      bandMm: roundTo(bandMm, 3),
      rmsTiePointOffsetMm,
      maxTiePointOffsetMm,
      checks: {
        lateral: lateralCheck,
        longitudinal: longitudinalCheck,
        angle: angleCheck,
        tiePoints: tiePointsCheck,
      },
    },
    tiePoints,
    incompleteReasons: [],
    warnings,
    summary,
    readOnly: true,
  };
}
