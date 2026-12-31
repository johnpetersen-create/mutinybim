// SPDX-License-Identifier: Apache-2.0
import { measure, type Measure } from "@permitzip/bim-units";
import { sha256HexOf } from "../authorship/canonical";
import { canonicalJson } from "../canonical";
import { elementsOfKind } from "../store";
import type { BimElement, ElementId, Vec2 } from "../types";
import { polygonOverlapAreaMm2 } from "./analytical-boundaries";
import { referenceMeasurementStatus, type ReferenceMeasurementStatus } from "./reference-measurement";
import { referenceScaleY } from "./reference-scale";
import { boxOf, isCalibrated, MM2_PER_M2, type Box } from "./space-geometry";
import type {
  DrawingUnderlay,
  ReferenceDuplicateChoice,
  ReferenceDuplicateDecision,
  ReferenceMeasurement,
  ReferenceMeasurementRef,
  UnderlayCalibration,
} from "./types";
import { model3dToUnderlayPlane, resolveUnderlayFrame, underlayPointToModel3d, type ResolvedUnderlayFrame } from "./underlay-plane";

/** Cross-sheet duplicate detection and reviewed duplicate decisions for registered reference PDFs. */
export const REFERENCE_DUPLICATES_FEATURE = "spaces:reference-duplicates";
/** Default minimum ratio `overlap / min(first, second)` required to flag an overlapping pair. */
export const REFERENCE_DUPLICATE_DEFAULT_MIN_OVERLAP_RATIO = 0.05;
/** Default maximum lateral separation (mm) between collinearly-close length segments across sheets. */
export const REFERENCE_DUPLICATE_DEFAULT_LENGTH_TOLERANCE_MM = 150;
/** Default maximum angular difference (degrees) between nearly-parallel length segments across sheets. */
export const REFERENCE_DUPLICATE_DEFAULT_ANGLE_TOLERANCE_DEG = 5;
/** Default maximum perpendicular separation (mm) for two underlays to be treated as coplanar. */
export const REFERENCE_DUPLICATE_DEFAULT_PLANE_TOLERANCE_MM = 1;
/** Maximum saved duplicate decisions per underlay element. */
export const REFERENCE_DUPLICATE_MAX_DECISIONS = 500;

export type ReferenceDuplicateStatus = "unresolved" | "resolved" | "stale";
export type UnregisteredUnderlayReason = "uncalibrated" | "missing_host_plane";
export type NotComparedMeasurementReason = "unregistered_underlay" | "inset_region" | "stale_measurement";

export interface ReferenceDuplicateOptions {
  /** Minimum overlap ratio `overlap / min(first, second)` in `[0, 1]` (default `0.05`). */
  readonly minOverlapRatio?: number;
  /** Maximum lateral offset in model millimetres for length segments to overlap (default `150`). */
  readonly lengthLateralToleranceMm?: number;
  /** Maximum angular difference in degrees for length segments to be parallel (default `5`). */
  readonly lengthAngleToleranceDeg?: number;
  /** Maximum perpendicular plane offset in millimetres for two sheets to be coplanar (default `1`). */
  readonly planeToleranceMm?: number;
  /** Optional host-observed source digests keyed by underlay id. */
  readonly observedDigests?: ReadonlyMap<string, string>;
}

export interface ReferenceDuplicateSide {
  readonly underlayId: ElementId;
  readonly underlayName: string;
  readonly page: number;
  readonly measurementId: string;
  readonly label: string;
  readonly kind: "area" | "length";
  readonly quantity: Measure;
  readonly status: ReferenceMeasurementStatus;
  /** True only when a current human decision explicitly excludes this measurement from active handoff totals. */
  readonly excluded: boolean;
}

export interface ReferenceDuplicateDecisionState {
  readonly decision: ReferenceDuplicateChoice;
  readonly primary?: ReferenceMeasurementRef;
  readonly excluded?: ReferenceMeasurementRef;
  readonly reason: string;
  readonly decidedBy?: string;
  readonly citation?: string;
  readonly basisDigest: string;
  readonly validity: "current" | "stale";
}

export interface ReferenceDuplicatePair {
  readonly pairId: string;
  readonly kind: "area" | "length";
  readonly first: ReferenceDuplicateSide;
  readonly second: ReferenceDuplicateSide;
  /** Overlapping area (`m2`) or collinearly-close overlapping length (`m`). */
  readonly overlap: Measure;
  /** `overlap / first.quantity` in `[0, 1]`. */
  readonly overlapRatioFirst: number;
  /** `overlap / second.quantity` in `[0, 1]`. */
  readonly overlapRatioSecond: number;
  /** `max(overlapRatioFirst, overlapRatioSecond)` in `[0, 1]`. */
  readonly overlapRatio: number;
  readonly status: ReferenceDuplicateStatus;
  readonly basisDigest: string;
  readonly decision?: ReferenceDuplicateDecisionState;
}

export interface UnregisteredReferenceUnderlay {
  readonly underlayId: ElementId;
  readonly name: string;
  readonly page?: number;
  readonly reason: UnregisteredUnderlayReason;
  readonly measurementCount: number;
}

export interface NotComparedReferenceMeasurement {
  readonly underlayId: ElementId;
  readonly underlayName: string;
  readonly measurementId: string;
  readonly label: string;
  readonly kind: "area" | "length";
  readonly reason: NotComparedMeasurementReason;
}

export interface ReferenceDuplicateReport {
  readonly pairs: readonly ReferenceDuplicatePair[];
  readonly unresolvedCount: number;
  readonly resolvedCount: number;
  readonly staleDecisionCount: number;
  readonly comparedUnderlayIds: readonly ElementId[];
  readonly unregisteredUnderlays: readonly UnregisteredReferenceUnderlay[];
  readonly notComparedMeasurements: readonly NotComparedReferenceMeasurement[];
  /** True only when every PDF underlay is registered and no active area or length measurement was left uncompared. */
  readonly complete: boolean;
}

export interface ReferenceDuplicateExclusionInfo {
  readonly pairId: string;
  readonly decision: ReferenceDuplicateChoice;
  readonly primary: ReferenceMeasurementRef;
  readonly reason: string;
  readonly decidedBy?: string;
  readonly citation?: string;
}

export interface ReferenceDuplicateWarningInfo {
  readonly pairId: string;
  readonly status: "unresolved" | "stale";
  readonly other: ReferenceMeasurementRef;
  readonly overlapValue: number;
  readonly overlapRatio: number;
}

type Elements = Readonly<Record<string, BimElement>>;

export function compareReferenceRefs(a: ReferenceMeasurementRef, b: ReferenceMeasurementRef): number {
  return a.underlayId.localeCompare(b.underlayId) || a.measurementId.localeCompare(b.measurementId);
}

export function sameReferenceMeasurementRef(a: ReferenceMeasurementRef | undefined, b: ReferenceMeasurementRef | undefined): boolean {
  return Boolean(a && b && a.underlayId === b.underlayId && a.measurementId === b.measurementId);
}

export function canonicalReferencePair(
  first: ReferenceMeasurementRef,
  second: ReferenceMeasurementRef,
): readonly [ReferenceMeasurementRef, ReferenceMeasurementRef] {
  return compareReferenceRefs(first, second) <= 0 ? [first, second] : [second, first];
}

export function referenceDuplicatePairId(a: ReferenceMeasurementRef, b: ReferenceMeasurementRef): string {
  const [first, second] = canonicalReferencePair(a, b);
  return `${first.underlayId}:${first.measurementId}::${second.underlayId}:${second.measurementId}`;
}

export function referenceMeasurementKey(underlayId: string, measurementId: string): string {
  return `${underlayId}\u0000${measurementId}`;
}

function roundCoord(v: number): number {
  const rounded = Math.round(v * 1e6) / 1e6;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function frameSnapshot(frame: ResolvedUnderlayFrame) {
  return {
    origin: { x: roundCoord(frame.origin.x), y: roundCoord(frame.origin.y), z: roundCoord(frame.origin.z) },
    uAxis: { x: roundCoord(frame.uAxis.x), y: roundCoord(frame.uAxis.y), z: roundCoord(frame.uAxis.z) },
    vAxis: { x: roundCoord(frame.vAxis.x), y: roundCoord(frame.vAxis.y), z: roundCoord(frame.vAxis.z) },
    normal: { x: roundCoord(frame.normal.x), y: roundCoord(frame.normal.y), z: roundCoord(frame.normal.z) },
  };
}

function sideBasisSnapshot(underlay: DrawingUnderlay, frame: ResolvedUnderlayFrame, row: ReferenceMeasurement) {
  const cal = underlay.calibration;
  return {
    underlayId: underlay.id,
    measurementId: row.id,
    kind: row.kind,
    source: {
      format: underlay.source.format,
      provider: underlay.source.provider,
      ref: underlay.source.ref,
      page: underlay.source.page ?? null,
      sourceDigest: underlay.source.sourceDigest ?? null,
    },
    calibration: cal
      ? {
          sourceOrigin: cal.sourceOrigin,
          modelOrigin: cal.modelOrigin,
          mmPerUnit: cal.mmPerUnit,
          mmPerUnitY: referenceScaleY(cal),
          rotationDeg: cal.rotationDeg,
        }
      : null,
    frame: frameSnapshot(frame),
    geometry: {
      points: row.points,
      otherOutlines: row.otherOutlines ?? null,
      deductions: row.deductions ?? null,
      region: row.region ?? null,
    },
  };
}

/**
 * Deterministic sha256 fingerprint of both sheets' current source, calibration, resolved 3D host plane,
 * and both measurements' geometry. Any move, rotation, scale change, host shift, or PDF replacement changes it.
 */
export function referenceDuplicateBasisDigest(
  elements: Elements,
  underlayA: DrawingUnderlay,
  rowA: ReferenceMeasurement,
  underlayB: DrawingUnderlay,
  rowB: ReferenceMeasurement,
): string | null {
  if (!isCalibrated(underlayA) || !isCalibrated(underlayB)) return null;
  const frameA = resolveUnderlayFrame(elements, underlayA);
  const frameB = resolveUnderlayFrame(elements, underlayB);
  if (!frameA || !frameB) return null;
  const refA: ReferenceMeasurementRef = { underlayId: underlayA.id, measurementId: rowA.id };
  const refB: ReferenceMeasurementRef = { underlayId: underlayB.id, measurementId: rowB.id };
  const ordered =
    compareReferenceRefs(refA, refB) <= 0
      ? [sideBasisSnapshot(underlayA, frameA, rowA), sideBasisSnapshot(underlayB, frameB, rowB)]
      : [sideBasisSnapshot(underlayB, frameB, rowB), sideBasisSnapshot(underlayA, frameA, rowA)];
  return `sha256:${sha256HexOf(canonicalJson({ v: 1, sides: ordered }))}`;
}

function areFramesCoplanar(a: ResolvedUnderlayFrame, b: ResolvedUnderlayFrame, planeToleranceMm: number): boolean {
  const dot = a.normal.x * b.normal.x + a.normal.y * b.normal.y + a.normal.z * b.normal.z;
  return Math.abs(Math.abs(dot) - 1) < 1e-6 && Math.abs(model3dToUnderlayPlane(a, b.origin).d) <= planeToleranceMm;
}

function projectPointToPlane(
  bucketFrame: ResolvedUnderlayFrame,
  underlayFrame: ResolvedUnderlayFrame,
  cal: UnderlayCalibration,
  p: Vec2,
): Vec2 {
  const pt3d = underlayPointToModel3d(underlayFrame, cal, p);
  const uv = model3dToUnderlayPlane(bucketFrame, pt3d);
  return { x: uv.u, y: uv.v };
}

function projectRingToPlane(
  bucketFrame: ResolvedUnderlayFrame,
  underlayFrame: ResolvedUnderlayFrame,
  cal: UnderlayCalibration,
  ring: readonly Vec2[],
): Vec2[] {
  return ring.map((p) => projectPointToPlane(bucketFrame, underlayFrame, cal, p));
}

function unionBox(boxes: readonly Box[]): Box {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const b of boxes) {
    if (b.minX < minX) minX = b.minX;
    if (b.minY < minY) minY = b.minY;
    if (b.maxX > maxX) maxX = b.maxX;
    if (b.maxY > maxY) maxY = b.maxY;
  }
  return { minX, minY, maxX, maxY };
}

interface Seg2 {
  readonly a: Vec2;
  readonly b: Vec2;
  readonly len: number;
  readonly tx: number;
  readonly ty: number;
  readonly nx: number;
  readonly ny: number;
  readonly box: Box;
}

function polylineSegments(points: readonly Vec2[]): Seg2[] {
  const out: Seg2[] = [];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    if (!a || !b) continue;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy);
    if (!(len > 1e-6)) continue;
    const tx = dx / len;
    const ty = dy / len;
    out.push({
      a,
      b,
      len,
      tx,
      ty,
      nx: -ty,
      ny: tx,
      box: {
        minX: Math.min(a.x, b.x),
        minY: Math.min(a.y, b.y),
        maxX: Math.max(a.x, b.x),
        maxY: Math.max(a.y, b.y),
      },
    });
  }
  return out;
}

/** Clip `[uLo, uHi]` to the subset where `minVal <= a0 + u * (a1 - a0) <= maxVal`. */
function clipLinearRange(
  uLo: number,
  uHi: number,
  a0: number,
  a1: number,
  minVal: number,
  maxVal: number,
): readonly [number, number] | null {
  const delta = a1 - a0;
  if (Math.abs(delta) <= 1e-12) {
    return a0 >= minVal - 1e-9 && a0 <= maxVal + 1e-9 ? [uLo, uHi] : null;
  }
  const t0 = (minVal - a0) / delta;
  const t1 = (maxVal - a0) / delta;
  const lo = Math.max(uLo, Math.min(t0, t1));
  const hi = Math.min(uHi, Math.max(t0, t1));
  return hi - lo > 1e-9 ? [lo, hi] : null;
}

function coveredPolylineLengthMm(
  primary: readonly Seg2[],
  other: readonly Seg2[],
  lateralTolMm: number,
  cosAngleTol: number,
): number {
  let totalMm = 0;
  for (const e of primary) {
    const intervals: [number, number][] = [];
    for (const f of other) {
      if (
        f.box.maxX + lateralTolMm < e.box.minX ||
        e.box.maxX + lateralTolMm < f.box.minX ||
        f.box.maxY + lateralTolMm < e.box.minY ||
        e.box.maxY + lateralTolMm < f.box.minY
      ) {
        continue;
      }
      if (Math.abs(e.tx * f.tx + e.ty * f.ty) < cosAngleTol) continue;
      const sa = (f.a.x - e.a.x) * e.tx + (f.a.y - e.a.y) * e.ty;
      const da = (f.a.x - e.a.x) * e.nx + (f.a.y - e.a.y) * e.ny;
      const sb = (f.b.x - e.a.x) * e.tx + (f.b.y - e.a.y) * e.ty;
      const db = (f.b.x - e.a.x) * e.nx + (f.b.y - e.a.y) * e.ny;
      const withinLat = clipLinearRange(0, 1, da, db, -lateralTolMm, lateralTolMm);
      if (!withinLat) continue;
      const withinSpan = clipLinearRange(withinLat[0], withinLat[1], sa, sb, 0, e.len);
      if (!withinSpan) continue;
      const s0 = sa + withinSpan[0] * (sb - sa);
      const s1 = sa + withinSpan[1] * (sb - sa);
      const lo = Math.max(0, Math.min(s0, s1));
      const hi = Math.min(e.len, Math.max(s0, s1));
      if (hi - lo > 1e-6) intervals.push([lo, hi]);
    }
    if (intervals.length === 0) continue;
    intervals.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
    const firstInterval = intervals[0];
    if (!firstInterval) continue;
    let curLo = firstInterval[0];
    let curHi = firstInterval[1];
    for (let i = 1; i < intervals.length; i++) {
      const next = intervals[i];
      if (!next) continue;
      const [lo, hi] = next;
      if (lo <= curHi + 1e-6) {
        if (hi > curHi) curHi = hi;
      } else {
        totalMm += curHi - curLo;
        curLo = lo;
        curHi = hi;
      }
    }
    totalMm += curHi - curLo;
  }
  return totalMm;
}

/**
 * Exact area overlap in mm² between two multi-outline-minus-holes areas on a shared 2D plane.
 * Uses exact inclusion-exclusion, relying on pairwise-disjoint outer outlines and pairwise-disjoint
 * interior holes (`measureReferenceArea` invariant).
 */
export function multiOutlineOverlapAreaMm2(
  outlinesA: readonly (readonly Vec2[])[],
  holesA: readonly (readonly Vec2[])[],
  outlinesB: readonly (readonly Vec2[])[],
  holesB: readonly (readonly Vec2[])[],
): number {
  let mm2 = 0;
  for (const oA of outlinesA) {
    for (const oB of outlinesB) mm2 += polygonOverlapAreaMm2(oA, oB);
    for (const hB of holesB) mm2 -= polygonOverlapAreaMm2(oA, hB);
  }
  for (const hA of holesA) {
    for (const oB of outlinesB) mm2 -= polygonOverlapAreaMm2(hA, oB);
    for (const hB of holesB) mm2 += polygonOverlapAreaMm2(hA, hB);
  }
  return Math.max(0, mm2);
}

/** Symmetric overlapping length (mm) between two 2D polylines within explicit lateral and angular tolerances. */
export function polylineOverlapLengthMm(
  pointsA: readonly Vec2[],
  pointsB: readonly Vec2[],
  lateralTolMm = REFERENCE_DUPLICATE_DEFAULT_LENGTH_TOLERANCE_MM,
  angleTolDeg = REFERENCE_DUPLICATE_DEFAULT_ANGLE_TOLERANCE_DEG,
): number {
  const segsA = polylineSegments(pointsA);
  const segsB = polylineSegments(pointsB);
  if (segsA.length === 0 || segsB.length === 0) return 0;
  const cosAngleTol = Math.cos((angleTolDeg * Math.PI) / 180);
  const covA = coveredPolylineLengthMm(segsA, segsB, lateralTolMm, cosAngleTol);
  if (!(covA > 1e-6)) return 0;
  const covB = coveredPolylineLengthMm(segsB, segsA, lateralTolMm, cosAngleTol);
  const lenA = segsA.reduce((s, e) => s + e.len, 0);
  const lenB = segsB.reduce((s, e) => s + e.len, 0);
  return Math.max(0, Math.min(covA, covB, lenA, lenB));
}

interface AreaCandidate {
  readonly kind: "area";
  readonly underlay: DrawingUnderlay & { readonly calibration: UnderlayCalibration };
  readonly frame: ResolvedUnderlayFrame;
  readonly row: ReferenceMeasurement;
  readonly status: ReferenceMeasurementStatus;
  readonly outlines: readonly (readonly Vec2[])[];
  readonly holes: readonly (readonly Vec2[])[];
  readonly box: Box;
}

interface LengthCandidate {
  readonly kind: "length";
  readonly underlay: DrawingUnderlay & { readonly calibration: UnderlayCalibration };
  readonly frame: ResolvedUnderlayFrame;
  readonly row: ReferenceMeasurement;
  readonly status: ReferenceMeasurementStatus;
  readonly segs: readonly Seg2[];
  readonly totalLenMm: number;
  readonly box: Box;
}

interface PlaneBucket {
  readonly frame: ResolvedUnderlayFrame;
  readonly areas: AreaCandidate[];
  readonly lengths: LengthCandidate[];
}

function findSavedDecision(
  underlayA: DrawingUnderlay,
  underlayB: DrawingUnderlay,
  refA: ReferenceMeasurementRef,
  refB: ReferenceMeasurementRef,
): ReferenceDuplicateDecision | undefined {
  const match = (d: ReferenceDuplicateDecision) =>
    (sameReferenceMeasurementRef(d.a, refA) && sameReferenceMeasurementRef(d.b, refB)) ||
    (sameReferenceMeasurementRef(d.a, refB) && sameReferenceMeasurementRef(d.b, refA));
  return underlayA.referenceDuplicateDecisions?.find(match) ?? underlayB.referenceDuplicateDecisions?.find(match);
}

function clampRatio(v: number): number {
  if (!Number.isFinite(v) || v <= 0) return 0;
  if (v >= 1) return 1;
  return Math.round(v * 1e6) / 1e6;
}

/**
 * Detects overlapping area and length reference measurements across different registered PDF underlays
 * sharing a model plane. Unregistered underlays and measurements taken inside inset scale regions or
 * stale records are surfaced explicitly rather than silently claimed duplicate-free.
 */
export function detectReferenceMeasurementDuplicates(
  elements: Elements,
  options: ReferenceDuplicateOptions = {},
): ReferenceDuplicateReport {
  const minOverlapRatio =
    options.minOverlapRatio !== undefined && Number.isFinite(options.minOverlapRatio) && options.minOverlapRatio >= 0 && options.minOverlapRatio <= 1
      ? options.minOverlapRatio
      : REFERENCE_DUPLICATE_DEFAULT_MIN_OVERLAP_RATIO;
  const lateralTolMm =
    options.lengthLateralToleranceMm !== undefined && Number.isFinite(options.lengthLateralToleranceMm) && options.lengthLateralToleranceMm >= 0
      ? options.lengthLateralToleranceMm
      : REFERENCE_DUPLICATE_DEFAULT_LENGTH_TOLERANCE_MM;
  const angleTolDeg =
    options.lengthAngleToleranceDeg !== undefined && Number.isFinite(options.lengthAngleToleranceDeg) && options.lengthAngleToleranceDeg >= 0 && options.lengthAngleToleranceDeg <= 45
      ? options.lengthAngleToleranceDeg
      : REFERENCE_DUPLICATE_DEFAULT_ANGLE_TOLERANCE_DEG;
  const planeTolMm =
    options.planeToleranceMm !== undefined && Number.isFinite(options.planeToleranceMm) && options.planeToleranceMm >= 0
      ? options.planeToleranceMm
      : REFERENCE_DUPLICATE_DEFAULT_PLANE_TOLERANCE_MM;

  const pdfUnderlays = elementsOfKind(elements, "drawing_underlay")
    .filter((u) => u.source.format === "pdf")
    .sort((a, b) => a.id.localeCompare(b.id));

  const comparedUnderlayIds: ElementId[] = [];
  const unregisteredUnderlays: UnregisteredReferenceUnderlay[] = [];
  const notComparedMeasurements: NotComparedReferenceMeasurement[] = [];
  const buckets: PlaneBucket[] = [];

  for (const u of pdfUnderlays) {
    const rows = u.referenceMeasurements ?? [];
    const activeComparableRows = rows.filter((r) => r.review !== "omitted" && (r.kind === "area" || r.kind === "length"));
    if (!isCalibrated(u)) {
      unregisteredUnderlays.push({
        underlayId: u.id,
        name: u.source.name,
        ...(u.source.page !== undefined ? { page: u.source.page } : {}),
        reason: "uncalibrated",
        measurementCount: rows.length,
      });
      for (const r of activeComparableRows) {
        notComparedMeasurements.push({
          underlayId: u.id,
          underlayName: u.source.name,
          measurementId: r.id,
          label: r.label,
          kind: r.kind as "area" | "length",
          reason: "unregistered_underlay",
        });
      }
      continue;
    }
    const frame = resolveUnderlayFrame(elements, u);
    if (!frame) {
      unregisteredUnderlays.push({
        underlayId: u.id,
        name: u.source.name,
        ...(u.source.page !== undefined ? { page: u.source.page } : {}),
        reason: "missing_host_plane",
        measurementCount: rows.length,
      });
      for (const r of activeComparableRows) {
        notComparedMeasurements.push({
          underlayId: u.id,
          underlayName: u.source.name,
          measurementId: r.id,
          label: r.label,
          kind: r.kind as "area" | "length",
          reason: "unregistered_underlay",
        });
      }
      continue;
    }

    comparedUnderlayIds.push(u.id);
    let bucket = buckets.find((b) => areFramesCoplanar(b.frame, frame, planeTolMm));
    if (!bucket) {
      bucket = { frame, areas: [], lengths: [] };
      buckets.push(bucket);
    }

    const observedDigest = options.observedDigests?.get(u.id);
    for (const r of activeComparableRows) {
      const status = referenceMeasurementStatus(u, r, observedDigest);
      if (status === "stale") {
        notComparedMeasurements.push({
          underlayId: u.id,
          underlayName: u.source.name,
          measurementId: r.id,
          label: r.label,
          kind: r.kind as "area" | "length",
          reason: "stale_measurement",
        });
        continue;
      }
      if (r.region !== undefined) {
        notComparedMeasurements.push({
          underlayId: u.id,
          underlayName: u.source.name,
          measurementId: r.id,
          label: r.label,
          kind: r.kind as "area" | "length",
          reason: "inset_region",
        });
        continue;
      }
      if (r.kind === "area") {
        const outlines = [r.points, ...(r.otherOutlines ?? [])].map((ring) => projectRingToPlane(bucket.frame, frame, u.calibration, ring));
        const holes = (r.deductions ?? []).map((ring) => projectRingToPlane(bucket.frame, frame, u.calibration, ring));
        const boxes = outlines.filter((o) => o.length >= 3).map(boxOf);
        if (boxes.length === 0) continue;
        bucket.areas.push({ kind: "area", underlay: u, frame, row: r, status, outlines, holes, box: unionBox(boxes) });
      } else {
        const projected = projectRingToPlane(bucket.frame, frame, u.calibration, r.points);
        const segs = polylineSegments(projected);
        if (segs.length === 0) continue;
        const totalLenMm = segs.reduce((s, e) => s + e.len, 0);
        bucket.lengths.push({ kind: "length", underlay: u, frame, row: r, status, segs, totalLenMm, box: unionBox(segs.map((s) => s.box)) });
      }
    }
  }

  const pairs: ReferenceDuplicatePair[] = [];
  const cosAngleTol = Math.cos((angleTolDeg * Math.PI) / 180);

  const pushPair = (
    cA: AreaCandidate | LengthCandidate,
    cB: AreaCandidate | LengthCandidate,
    overlapQty: Measure,
  ) => {
    const refA: ReferenceMeasurementRef = { underlayId: cA.underlay.id, measurementId: cA.row.id };
    const refB: ReferenceMeasurementRef = { underlayId: cB.underlay.id, measurementId: cB.row.id };
    const swap = compareReferenceRefs(refA, refB) > 0;
    const firstC = swap ? cB : cA;
    const secondC = swap ? cA : cB;
    const firstRef: ReferenceMeasurementRef = { underlayId: firstC.underlay.id, measurementId: firstC.row.id };
    const secondRef: ReferenceMeasurementRef = { underlayId: secondC.underlay.id, measurementId: secondC.row.id };

    const ratioFirst = firstC.row.quantity.value > 0 ? clampRatio(overlapQty.value / firstC.row.quantity.value) : 0;
    const ratioSecond = secondC.row.quantity.value > 0 ? clampRatio(overlapQty.value / secondC.row.quantity.value) : 0;
    const overlapRatio = Math.max(ratioFirst, ratioSecond);
    if (overlapRatio < minOverlapRatio) return;

    const basisDigest = referenceDuplicateBasisDigest(elements, firstC.underlay, firstC.row, secondC.underlay, secondC.row);
    if (!basisDigest) return;

    const saved = findSavedDecision(firstC.underlay, secondC.underlay, firstRef, secondRef);
    let decisionState: ReferenceDuplicateDecisionState | undefined;
    let status: ReferenceDuplicateStatus = "unresolved";
    if (saved) {
      const validity = saved.basisDigest === basisDigest ? "current" : "stale";
      status = validity === "current" ? "resolved" : "stale";
      decisionState = {
        decision: saved.decision,
        ...(saved.primary ? { primary: saved.primary } : {}),
        ...(saved.excluded ? { excluded: saved.excluded } : {}),
        reason: saved.reason,
        ...(saved.decidedBy ? { decidedBy: saved.decidedBy } : {}),
        ...(saved.citation ? { citation: saved.citation } : {}),
        basisDigest: saved.basisDigest,
        validity,
      };
    }

    const activeExcluded = decisionState?.validity === "current" ? decisionState.excluded : undefined;
    const toSide = (c: AreaCandidate | LengthCandidate, ref: ReferenceMeasurementRef): ReferenceDuplicateSide => ({
      underlayId: c.underlay.id,
      underlayName: c.underlay.source.name,
      page: c.underlay.source.page ?? 1,
      measurementId: c.row.id,
      label: c.row.label,
      kind: c.kind,
      quantity: { ...c.row.quantity },
      status: c.status,
      excluded: sameReferenceMeasurementRef(activeExcluded, ref),
    });

    pairs.push({
      pairId: referenceDuplicatePairId(firstRef, secondRef),
      kind: firstC.kind,
      first: toSide(firstC, firstRef),
      second: toSide(secondC, secondRef),
      overlap: overlapQty,
      overlapRatioFirst: ratioFirst,
      overlapRatioSecond: ratioSecond,
      overlapRatio,
      status,
      basisDigest,
      ...(decisionState ? { decision: decisionState } : {}),
    });
  };

  for (const bucket of buckets) {
    // Area sweep-line on minX
    bucket.areas.sort((a, b) => a.box.minX - b.box.minX);
    for (let i = 0; i < bucket.areas.length; i++) {
      const a = bucket.areas[i];
      if (!a) continue;
      for (let j = i + 1; j < bucket.areas.length; j++) {
        const b = bucket.areas[j];
        if (!b || b.box.minX >= a.box.maxX) break;
        if (b.box.minY >= a.box.maxY || a.box.minY >= b.box.maxY) continue;
        if (a.underlay.id === b.underlay.id) continue;
        const rawMm2 = multiOutlineOverlapAreaMm2(a.outlines, a.holes, b.outlines, b.holes);
        const maxMm2 = Math.min(a.row.quantity.value, b.row.quantity.value) * MM2_PER_M2;
        const overlapMm2 = Math.min(rawMm2, maxMm2);
        if (!(overlapMm2 > 1)) continue;
        pushPair(a, b, measure("area", overlapMm2 / MM2_PER_M2, "m2"));
      }
    }

    // Length sweep-line on minX (padded by lateral tolerance)
    bucket.lengths.sort((a, b) => a.box.minX - b.box.minX);
    for (let i = 0; i < bucket.lengths.length; i++) {
      const a = bucket.lengths[i];
      if (!a) continue;
      for (let j = i + 1; j < bucket.lengths.length; j++) {
        const b = bucket.lengths[j];
        if (!b || b.box.minX > a.box.maxX + lateralTolMm) break;
        if (b.box.minY > a.box.maxY + lateralTolMm || a.box.minY > b.box.maxY + lateralTolMm) continue;
        if (a.underlay.id === b.underlay.id) continue;
        const covA = coveredPolylineLengthMm(a.segs, b.segs, lateralTolMm, cosAngleTol);
        if (!(covA > 10)) continue;
        const covB = coveredPolylineLengthMm(b.segs, a.segs, lateralTolMm, cosAngleTol);
        const overlapMm = Math.min(covA, covB, a.totalLenMm, b.totalLenMm);
        if (!(overlapMm > 10)) continue;
        pushPair(a, b, measure("length", overlapMm / 1000, "m"));
      }
    }
  }

  pairs.sort((a, b) => a.pairId.localeCompare(b.pairId));
  notComparedMeasurements.sort(
    (a, b) => a.underlayId.localeCompare(b.underlayId) || a.measurementId.localeCompare(b.measurementId),
  );

  let unresolvedCount = 0;
  let resolvedCount = 0;
  let staleDecisionCount = 0;
  for (const p of pairs) {
    if (p.status === "unresolved") unresolvedCount++;
    else if (p.status === "resolved") resolvedCount++;
    else staleDecisionCount++;
  }

  return {
    pairs,
    unresolvedCount,
    resolvedCount,
    staleDecisionCount,
    comparedUnderlayIds,
    unregisteredUnderlays,
    notComparedMeasurements,
    complete: unregisteredUnderlays.length === 0 && notComparedMeasurements.length === 0,
  };
}

/** Builds fast per-measurement lookup maps of current duplicate exclusions and unresolved/stale duplicate warnings. */
export function indexReferenceDuplicates(report: ReferenceDuplicateReport): {
  readonly exclusions: ReadonlyMap<string, ReferenceDuplicateExclusionInfo>;
  readonly warnings: ReadonlyMap<string, readonly ReferenceDuplicateWarningInfo[]>;
} {
  const exclusions = new Map<string, ReferenceDuplicateExclusionInfo>();
  const warnings = new Map<string, ReferenceDuplicateWarningInfo[]>();

  const addWarning = (key: string, info: ReferenceDuplicateWarningInfo) => {
    const list = warnings.get(key);
    if (list) list.push(info);
    else warnings.set(key, [info]);
  };

  for (const pair of report.pairs) {
    const firstKey = referenceMeasurementKey(pair.first.underlayId, pair.first.measurementId);
    const secondKey = referenceMeasurementKey(pair.second.underlayId, pair.second.measurementId);
    if (pair.status === "resolved" && pair.decision?.validity === "current" && pair.decision.excluded && pair.decision.primary) {
      const exKey = referenceMeasurementKey(pair.decision.excluded.underlayId, pair.decision.excluded.measurementId);
      if (!exclusions.has(exKey)) {
        exclusions.set(exKey, {
          pairId: pair.pairId,
          decision: pair.decision.decision,
          primary: pair.decision.primary,
          reason: pair.decision.reason,
          ...(pair.decision.decidedBy ? { decidedBy: pair.decision.decidedBy } : {}),
          ...(pair.decision.citation ? { citation: pair.decision.citation } : {}),
        });
      }
    } else if (pair.status === "unresolved" || pair.status === "stale") {
      addWarning(firstKey, {
        pairId: pair.pairId,
        status: pair.status,
        other: { underlayId: pair.second.underlayId, measurementId: pair.second.measurementId },
        overlapValue: pair.overlap.value,
        overlapRatio: pair.overlapRatio,
      });
      addWarning(secondKey, {
        pairId: pair.pairId,
        status: pair.status,
        other: { underlayId: pair.first.underlayId, measurementId: pair.first.measurementId },
        overlapValue: pair.overlap.value,
        overlapRatio: pair.overlapRatio,
      });
    }
  }

  return { exclusions, warnings };
}
