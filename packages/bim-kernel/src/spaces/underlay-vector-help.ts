// SPDX-License-Identifier: Apache-2.0
import { fromSI, type Measure } from "@permitzip/bim-units";
import { fineLengthText, lengthText, type UnitSystem } from "../display-units";
import { OutlineGrid } from "../outline-grid";
import type { ModelState, Vec2 } from "../types";
import { measureReferencePoints, referenceRegionFor, referenceRegionScaleText } from "./reference-measurement";
import { referenceScaleY } from "./reference-scale";
import { isCalibrated } from "./space-geometry";
import type { DrawingUnderlay, PageRect, ReferenceRegion, UnderlayVectorData } from "./types";
import { resolveUnderlayFrame, underlayPointToModel3d, visibleUnderlayLayerSet } from "./underlay-plane";
import { resolveUnderlayVectors, underlayTruncationOf } from "./underlay-vectors";

/**
 * Read-only vector helpers on linked vector underlays (#2344):
 * - `traceUnderlayPolyline`: snap a seed point onto stored vector segments and trace a straight stroke
 *   or open polyline, stopping at junctions, turns beyond tolerance, loops, or segment caps, and
 *   computing calibrated length through `measureReferencePoints` and `referenceRegionFor`.
 * - `searchUnderlayText`: search stored vector text runs by substring, word, or exact match with
 *   deterministic reading-order output and optional bounds/region filtering.
 *
 * Neither function mutates model state; a person confirms any trace candidate before recording it.
 */

export const UNDERLAY_TRACE_MAX_SEGMENTS = 500;
export const UNDERLAY_TRACE_DEFAULT_MAX_SEGMENTS = 200;
export const UNDERLAY_TRACE_MAX_SNAP_TOLERANCE_MM = 10_000;
export const UNDERLAY_TRACE_MAX_GAP_TOLERANCE_MM = 2_000;

export const UNDERLAY_TEXT_SEARCH_MAX_LIMIT = 200;
export const UNDERLAY_TEXT_SEARCH_DEFAULT_LIMIT = 100;
export const UNDERLAY_TEXT_SEARCH_MAX_QUERY_LENGTH = 200;

/** A PDF point in millimetres on paper, used for tolerances when an underlay is not calibrated yet. */
const PDF_POINT_MM = 25.4 / 72;
const DEFAULT_SNAP_TOLERANCE_PT = 5;
const DEFAULT_GAP_TOLERANCE_PT = 1;
const DEFAULT_STRAIGHT_MAX_TURN_DEG = 5;
const DEFAULT_POLYLINE_MAX_TURN_DEG = 175;
const COLLINEAR_MERGE_DEG = 0.5;
const COLLINEAR_CHORD_TOL_PT = 0.05;
const EPS = 1e-9;

export type UnderlayTraceMode = "straight" | "polyline";
export type UnderlayTraceStopReason = "endpoint" | "junction" | "angle" | "cap" | "loop";
export type UnderlayTraceToleranceSpace = "model_mm" | "paper_mm";

export interface UnderlayPolylineTraceSpec {
  readonly underlayId: string;
  /** Seed point in source/page units (PDF points, y up). Provide either `seed` or `from`. */
  readonly seed?: Vec2;
  /** Alias for `seed`, typically paired with an optional `to` direction hint. */
  readonly from?: Vec2;
  /** Optional direction hint in source/page units used to break ties and orient the traced polyline. */
  readonly to?: Vec2;
  /** `"straight"` merges collinear strokes (default maxTurnDeg 5°); `"polyline"` follows open corners (default maxTurnDeg 175°). */
  readonly mode?: UnderlayTraceMode;
  /** Snap search radius in calibrated model mm (or paper mm when uncalibrated). Bounded to (0, 10_000]. */
  readonly snapToleranceMm?: number;
  /** Maximum gap between chained endpoints in calibrated model mm (or paper mm when uncalibrated). Bounded to [0, 2_000]. */
  readonly gapToleranceMm?: number;
  /** Maximum deflection turn angle in degrees at each vertex, in [0, 180]. */
  readonly maxTurnDeg?: number;
  /** Maximum raw vector segments to chain (1..500, default 200). */
  readonly maxSegments?: number;
  /** Optional layer name filter (case-insensitive). */
  readonly layer?: string;
  /** Optional named reference region id restricting tracing and governing scale. */
  readonly regionId?: string;
  /** Optional page size in source units forwarded to `measureReferencePoints`. */
  readonly pageSize?: Vec2;
}

export type UnderlayTraceMeasurement =
  | {
      readonly status: "calibrated";
      readonly quantity: Measure;
      readonly lengthMm: number;
      readonly lengthText: string;
      readonly mmPerUnit: number;
      readonly mmPerUnitY: number;
      readonly stretched: boolean;
      readonly scaleText: string;
      readonly region?: { readonly id: string; readonly name: string };
    }
  | { readonly status: "uncalibrated"; readonly reason: string }
  | { readonly status: "crosses_region"; readonly reason: string }
  | { readonly status: "unmeasurable"; readonly reason: string };

export type UnderlayPolylineTrace =
  | {
      readonly status: "traced";
      readonly found: true;
      readonly mode: UnderlayTraceMode;
      readonly layer: string;
      /** Ordered vertices of the traced open polyline in source/page units (after collinear merge). */
      readonly points: readonly Vec2[];
      /** Segment indexes into `vectors.segments` in walking order. */
      readonly segments: readonly number[];
      /** Count of raw vector segments chained before collinear vertex merging. */
      readonly segmentCount: number;
      readonly stoppedAt: {
        readonly start: UnderlayTraceStopReason;
        readonly end: UnderlayTraceStopReason;
      };
      /** True when a closed loop was encountered and kept open before repeating a vertex. */
      readonly closedLoopDetected: boolean;
      /** Distance from the seed point to the snapped segment in `toleranceSpace`. */
      readonly snapDistanceMm: number;
      readonly toleranceSpace: UnderlayTraceToleranceSpace;
      readonly measurement: UnderlayTraceMeasurement;
      /** World 3D coordinates (model mm) when calibrated on the page frame and host is read. */
      readonly modelPoints?: readonly { readonly x: number; readonly y: number; readonly z: number }[];
      readonly sourceTruncated?: boolean;
      readonly reason: string;
    }
  | {
      readonly status: "not_found";
      readonly found: false;
      readonly reason: string;
    }
  | {
      readonly status: "unavailable";
      readonly found: false;
      readonly reason: string;
    };

export type UnderlayTextMatchMode = "substring" | "word" | "exact";

export interface UnderlayTextBounds {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

export interface UnderlayTextSearchSpec {
  readonly underlayId: string;
  /** Non-empty search string (trimmed, 1..200 characters). */
  readonly query: string;
  /** Match strategy: `"substring"` (default), `"word"`, or `"exact"`. */
  readonly match?: UnderlayTextMatchMode;
  /** Case-sensitive comparison (default false). */
  readonly caseSensitive?: boolean;
  /** Optional layer name filter (case-insensitive). */
  readonly layer?: string;
  /** Optional bounding box filter in source/page units. */
  readonly bounds?: UnderlayTextBounds;
  /** Optional named reference region id filter. */
  readonly regionId?: string;
  /** Maximum matches returned (1..200, default 100). */
  readonly limit?: number;
}

export interface UnderlayTextMatch {
  readonly text: string;
  readonly origin: Vec2;
  readonly bounds: UnderlayTextBounds;
  readonly height: number;
  readonly rotationDeg: number;
  readonly layer: string;
  /** Zero-based index into `vectors.texts`. */
  readonly textIndex: number;
  /** Zero-based character offset of the match within `text`. */
  readonly matchIndex: number;
  readonly regionId?: string;
  readonly regionName?: string;
  readonly modelAt?: { readonly x: number; readonly y: number; readonly z: number };
}

export type UnderlayTextSearch =
  | {
      readonly status: "searched";
      readonly hasTextLayer: boolean;
      readonly query: string;
      readonly match: UnderlayTextMatchMode;
      readonly caseSensitive: boolean;
      readonly matches: readonly UnderlayTextMatch[];
      readonly totalMatches: number;
      readonly truncated: boolean;
      readonly sourceTruncated?: boolean;
      readonly reason: string;
    }
  | {
      readonly status: "unavailable";
      readonly hasTextLayer: false;
      readonly reason: string;
    };

interface IndexedSegment {
  readonly index: number;
  readonly a: Vec2;
  readonly b: Vec2;
  readonly layerIndex: number;
  readonly outline: readonly [Vec2, Vec2];
}

function isFinitePoint(p: unknown): p is Vec2 {
  if (typeof p !== "object" || p === null) return false;
  const x: unknown = Reflect.get(p, "x");
  const y: unknown = Reflect.get(p, "y");
  return typeof x === "number" && typeof y === "number" && Number.isFinite(x) && Number.isFinite(y);
}

function inRect(p: Vec2, rect: PageRect): boolean {
  return p.x >= rect.min.x && p.x <= rect.max.x && p.y >= rect.min.y && p.y <= rect.max.y;
}

function inBounds(p: Vec2, b: UnderlayTextBounds): boolean {
  return p.x >= b.minX && p.x <= b.maxX && p.y >= b.minY && p.y <= b.maxY;
}

function round4(n: number): number {
  return Math.round(n * 10_000) / 10_000;
}

function validateBounds(b: UnderlayTextBounds | undefined): string | null {
  if (!b) return null;
  if (typeof b !== "object" || b === null) return "bounds must be an object with finite minX, minY, maxX and maxY.";
  const vals = [b.minX, b.minY, b.maxX, b.maxY];
  if (!vals.every((v) => typeof v === "number" && Number.isFinite(v))) {
    return "bounds requires finite minX, minY, maxX and maxY coordinates.";
  }
  if (!(b.maxX > b.minX && b.maxY > b.minY)) {
    return "bounds is empty: maxX and maxY must be greater than minX and minY.";
  }
  return null;
}

function modelPointMapper(
  model: Pick<ModelState, "elements">,
  underlay: DrawingUnderlay,
): ((p: Vec2) => { readonly x: number; readonly y: number; readonly z: number }) | undefined {
  const cal = underlay.calibration;
  if (!cal) return undefined;
  const placement = underlay.placement ?? { kind: "level" as const, levelId: underlay.levelId };
  const levelSeen = (id: string | undefined) => !id || model.elements[id]?.kind === "level";
  const plane = placement.kind === "reference_plane" ? model.elements[placement.referencePlaneId] : undefined;
  const hostSeen =
    placement.kind === "level"
      ? model.elements[placement.levelId]?.kind === "level"
      : placement.kind === "reference_plane"
        ? plane?.kind === "reference_plane" && (placement.baseElevationMm !== undefined || levelSeen(plane.levelId))
        : true;
  const frame = hostSeen ? resolveUnderlayFrame(model.elements, underlay) : null;
  if (!frame) return undefined;
  return (p: Vec2) => underlayPointToModel3d(frame, cal, p);
}

function resolveLayerFilter(vectors: UnderlayVectorData, layerName: string): ReadonlySet<number> | null {
  const wanted = layerName.trim().toLowerCase();
  if (!wanted) return null;
  const matched = new Set<number>();
  for (const [idx, layer] of vectors.layers.entries()) {
    if (layer.name.trim().toLowerCase() === wanted) matched.add(idx);
  }
  return matched;
}

function scaledDistance(a: Vec2, b: Vec2, sx: number, sy: number): number {
  return Math.hypot((b.x - a.x) * sx, (b.y - a.y) * sy);
}

function scaledUnitVector(a: Vec2, b: Vec2, sx: number, sy: number): Vec2 | null {
  const dx = (b.x - a.x) * sx;
  const dy = (b.y - a.y) * sy;
  const len = Math.hypot(dx, dy);
  if (!(len > EPS)) return null;
  return { x: dx / len, y: dy / len };
}

function deflectionDeg(u: Vec2, v: Vec2): number {
  const dot = Math.max(-1, Math.min(1, u.x * v.x + u.y * v.y));
  return (Math.acos(dot) * 180) / Math.PI;
}

/** Distance from point `p` to segment `a-b` in scaled millimetres, plus projection parameter `t` in `[0, 1]`. */
function pointToSegmentMm(p: Vec2, a: Vec2, b: Vec2, sx: number, sy: number): { readonly distMm: number; readonly t: number } {
  const ax = a.x * sx, ay = a.y * sy;
  const bx = b.x * sx, by = b.y * sy;
  const px = p.x * sx, py = p.y * sy;
  const dx = bx - ax, dy = by - ay;
  const len2 = dx * dx + dy * dy;
  if (!(len2 > EPS * EPS)) return { distMm: Math.hypot(px - ax, py - ay), t: 0 };
  const rawT = ((px - ax) * dx + (py - ay) * dy) / len2;
  const t = Math.max(0, Math.min(1, rawT));
  return { distMm: Math.hypot(px - (ax + t * dx), py - (ay + t * dy)), t };
}

function comparePointsLex(a: Vec2, b: Vec2): number {
  if (a.x !== b.x) return a.x - b.x;
  return a.y - b.y;
}

/** Remove interior vertices along collinear consecutive edges without distorting corners. */
function mergeCollinearVertices(points: readonly Vec2[], sx: number, sy: number): readonly Vec2[] {
  const first = points[0];
  const last = points[points.length - 1];
  if (points.length <= 2 || !first || !last) return points;
  const out: Vec2[] = [first];
  for (let i = 1; i < points.length - 1; i++) {
    const prev = out[out.length - 1];
    const curr = points[i];
    const next = points[i + 1];
    if (!prev || !curr || !next) continue;
    const u = scaledUnitVector(prev, curr, sx, sy);
    const v = scaledUnitVector(curr, next, sx, sy);
    if (!u || !v) continue;
    const angle = deflectionDeg(u, v);
    if (angle <= COLLINEAR_MERGE_DEG) {
      // Also guard against cumulative drift on long gentle arcs.
      const chordDx = next.x - prev.x;
      const chordDy = next.y - prev.y;
      const chordLen = Math.hypot(chordDx, chordDy);
      const perpPt = chordLen > EPS ? Math.abs((curr.x - prev.x) * chordDy - (curr.y - prev.y) * chordDx) / chordLen : 0;
      if (perpPt <= COLLINEAR_CHORD_TOL_PT) continue;
    }
    out.push(curr);
  }
  const tail = out[out.length - 1];
  if (!tail || tail.x !== last.x || tail.y !== last.y) {
    out.push(last);
  }
  return out;
}

function sameUndirectedPair(a1: Vec2, b1: Vec2, a2: Vec2, b2: Vec2, gapTolMm: number, sx: number, sy: number): boolean {
  const forward = scaledDistance(a1, a2, sx, sy) <= gapTolMm + EPS && scaledDistance(b1, b2, sx, sy) <= gapTolMm + EPS;
  if (forward) return true;
  return scaledDistance(a1, b2, sx, sy) <= gapTolMm + EPS && scaledDistance(b1, a2, sx, sy) <= gapTolMm + EPS;
}

function computeMeasurement(
  underlay: DrawingUnderlay,
  vectors: UnderlayVectorData,
  points: readonly Vec2[],
  explicitRegion: ReferenceRegion | null,
  pageSize: Vec2 | undefined,
  unitSystem: UnitSystem | undefined,
): UnderlayTraceMeasurement {
  const regions = underlay.referenceRegions ?? [];
  const regionCheck = referenceRegionFor(regions, points, "length");
  if (typeof regionCheck === "string") {
    return { status: "crosses_region", reason: regionCheck };
  }
  const activeRegion = explicitRegion ?? regionCheck;
  const scale = activeRegion ?? (isCalibrated(underlay) ? underlay.calibration : null);
  if (!scale) {
    return {
      status: "uncalibrated",
      reason: "This underlay is not calibrated yet. Calibrate the page scale before recording a length measurement.",
    };
  }
  const mmPerUnit = scale.mmPerUnit;
  const mmPerUnitY = referenceScaleY(scale);

  let measurePts: readonly Vec2[] = points;
  let effectivePageSize: Vec2;
  if (pageSize) {
    effectivePageSize = pageSize;
  } else {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of points) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
    const shiftX = minX < 0 ? -minX : 0;
    const shiftY = minY < 0 ? -minY : 0;
    if (shiftX > 0 || shiftY > 0) {
      measurePts = points.map((p) => ({ x: p.x + shiftX, y: p.y + shiftY }));
    }
    effectivePageSize = {
      x: Math.max(vectors.bounds.maxX + shiftX, maxX + shiftX, 1),
      y: Math.max(vectors.bounds.maxY + shiftY, maxY + shiftY, 1),
    };
  }

  const measured = measureReferencePoints("length", measurePts, effectivePageSize, mmPerUnit, mmPerUnitY);
  if (typeof measured === "string") {
    return { status: "unmeasurable", reason: measured };
  }
  const lengthMm = fromSI(measured.value, "mm");
  return {
    status: "calibrated",
    quantity: measured,
    lengthMm,
    lengthText: lengthText(lengthMm, unitSystem),
    mmPerUnit,
    mmPerUnitY,
    stretched: mmPerUnitY !== mmPerUnit,
    scaleText: referenceRegionScaleText(mmPerUnit, mmPerUnitY !== mmPerUnit ? mmPerUnitY : undefined),
    ...(activeRegion ? { region: { id: activeRegion.id, name: activeRegion.name } } : {}),
  };
}

/**
 * Trace a straight segment or open polyline from a linked vector underlay starting at `seed` (or `from`,
 * optionally guided by `to`). Read-only: stages and records nothing.
 */
export function traceUnderlayPolyline(
  model: Pick<ModelState, "elements">,
  spec: UnderlayPolylineTraceSpec,
  unitSystem?: UnitSystem,
): UnderlayPolylineTrace {
  const unavailable = (reason: string): UnderlayPolylineTrace => ({ status: "unavailable", found: false, reason });
  const notFound = (reason: string): UnderlayPolylineTrace => ({ status: "not_found", found: false, reason });

  const el = model.elements[spec.underlayId];
  if (!el || el.kind !== "drawing_underlay") return unavailable(`"${spec.underlayId}" is not a linked drawing.`);
  if (el.source.format === "image") return unavailable("The linked drawing is an image. Raster content has no vector linework to trace.");

  const resolved = resolveUnderlayVectors(model.elements, el);
  if (resolved.status === "missing") return unavailable(resolved.reason);
  if (resolved.status === "none" || resolved.vectors.segments.length === 0) {
    const noun = el.source.format === "pdf" ? "This PDF page has no stored vector linework. It may be a scan." : "This linked drawing has no stored vector linework.";
    return unavailable(noun);
  }
  const vectors = resolved.vectors;

  if (spec.seed !== undefined && spec.from !== undefined) {
    return unavailable("Provide either seed or from, not both.");
  }
  const seedPoint = spec.seed ?? spec.from;
  if (!isFinitePoint(seedPoint)) {
    return unavailable("Provide a finite seed (or from) point in page units.");
  }
  if (spec.to !== undefined) {
    if (!isFinitePoint(spec.to)) return unavailable("The optional to hint must have finite x and y coordinates.");
    if (Math.hypot(spec.to.x - seedPoint.x, spec.to.y - seedPoint.y) <= EPS) {
      return unavailable("The to direction hint must be distinct from the seed point.");
    }
  }

  const mode: UnderlayTraceMode = spec.mode ?? "polyline";
  if (mode !== "straight" && mode !== "polyline") {
    return unavailable(`Unknown trace mode "${String(mode)}". Use "straight" or "polyline".`);
  }

  const maxTurnDeg = spec.maxTurnDeg ?? (mode === "straight" ? DEFAULT_STRAIGHT_MAX_TURN_DEG : DEFAULT_POLYLINE_MAX_TURN_DEG);
  if (typeof maxTurnDeg !== "number" || !Number.isFinite(maxTurnDeg) || maxTurnDeg < 0 || maxTurnDeg > 180) {
    return unavailable("maxTurnDeg must be a finite angle between 0 and 180 degrees.");
  }

  const maxSegments = spec.maxSegments ?? UNDERLAY_TRACE_DEFAULT_MAX_SEGMENTS;
  if (typeof maxSegments !== "number" || !Number.isInteger(maxSegments) || maxSegments < 1 || maxSegments > UNDERLAY_TRACE_MAX_SEGMENTS) {
    return unavailable(`maxSegments must be an integer between 1 and ${UNDERLAY_TRACE_MAX_SEGMENTS}.`);
  }

  if (spec.snapToleranceMm !== undefined) {
    if (typeof spec.snapToleranceMm !== "number" || !Number.isFinite(spec.snapToleranceMm) || spec.snapToleranceMm <= 0 || spec.snapToleranceMm > UNDERLAY_TRACE_MAX_SNAP_TOLERANCE_MM) {
      return unavailable(`snapToleranceMm must be greater than 0 and at most ${fineLengthText(UNDERLAY_TRACE_MAX_SNAP_TOLERANCE_MM, unitSystem)}.`);
    }
  }
  if (spec.gapToleranceMm !== undefined) {
    if (typeof spec.gapToleranceMm !== "number" || !Number.isFinite(spec.gapToleranceMm) || spec.gapToleranceMm < 0 || spec.gapToleranceMm > UNDERLAY_TRACE_MAX_GAP_TOLERANCE_MM) {
      return unavailable(`gapToleranceMm must be between 0 and ${fineLengthText(UNDERLAY_TRACE_MAX_GAP_TOLERANCE_MM, unitSystem)}.`);
    }
  }

  if (spec.pageSize !== undefined) {
    if (!isFinitePoint(spec.pageSize) || !(spec.pageSize.x > 0) || !(spec.pageSize.y > 0)) {
      return unavailable("pageSize must have positive finite x and y dimensions.");
    }
  }

  let explicitRegion: ReferenceRegion | null = null;
  if (spec.regionId !== undefined) {
    if (typeof spec.regionId !== "string" || !spec.regionId.trim()) {
      return unavailable("regionId must be a non-empty string.");
    }
    const foundRegion = (el.referenceRegions ?? []).find((r) => r.id === spec.regionId);
    if (!foundRegion) {
      return unavailable(`Reference region "${spec.regionId}" was not found on this underlay.`);
    }
    explicitRegion = foundRegion;
  }

  // Determine the scale governing tolerances (region > page calibration > paper mm).
  const seedRegion = explicitRegion ?? (el.referenceRegions ?? []).find((r) => inRect(seedPoint, r.rect)) ?? null;
  const tolScale = seedRegion ?? (isCalibrated(el) ? el.calibration : null);
  const toleranceSpace: UnderlayTraceToleranceSpace = tolScale ? "model_mm" : "paper_mm";
  const sx = tolScale ? tolScale.mmPerUnit : PDF_POINT_MM;
  const sy = tolScale ? referenceScaleY(tolScale) : PDF_POINT_MM;

  const snapTolMm = spec.snapToleranceMm ?? Math.min(UNDERLAY_TRACE_MAX_SNAP_TOLERANCE_MM, DEFAULT_SNAP_TOLERANCE_PT * Math.max(sx, sy));
  const gapTolMm = spec.gapToleranceMm ?? Math.min(UNDERLAY_TRACE_MAX_GAP_TOLERANCE_MM, DEFAULT_GAP_TOLERANCE_PT * Math.max(sx, sy));

  let allowedLayers: ReadonlySet<number> | null = null;
  if (spec.layer !== undefined) {
    if (typeof spec.layer !== "string" || !spec.layer.trim()) {
      return unavailable("layer must be a non-empty layer name.");
    }
    allowedLayers = resolveLayerFilter(vectors, spec.layer);
    if (!allowedLayers || allowedLayers.size === 0) {
      return notFound(`Layer "${spec.layer}" does not exist on this underlay.`);
    }
  } else if (vectors.layers.length > 0) {
    allowedLayers = visibleUnderlayLayerSet(el, model.elements);
  }

  // Collect candidate segments once and index them spatially for O(1) chaining lookups.
  const candidates: IndexedSegment[] = [];
  for (let i = 0; i < vectors.segments.length; i++) {
    const seg = vectors.segments[i];
    if (!seg) continue;
    const [x1, y1, x2, y2, layerIndex] = seg;
    if (!Number.isFinite(x1) || !Number.isFinite(y1) || !Number.isFinite(x2) || !Number.isFinite(y2)) continue;
    if (Math.hypot(x2 - x1, y2 - y1) <= EPS) continue;
    if (allowedLayers !== null && !allowedLayers.has(layerIndex)) continue;
    const a: Vec2 = { x: x1, y: y1 };
    const b: Vec2 = { x: x2, y: y2 };
    if (explicitRegion && (!inRect(a, explicitRegion.rect) || !inRect(b, explicitRegion.rect))) continue;
    candidates.push({ index: i, a, b, layerIndex, outline: [a, b] });
  }

  if (candidates.length === 0) {
    return notFound(explicitRegion ? `No vector segments lie inside region "${explicitRegion.name}".` : "No visible vector segments match the filter.");
  }

  // Find the nearest seed segment within snapToleranceMm.
  const hintDir = spec.to ? scaledUnitVector(seedPoint, spec.to, sx, sy) : null;
  let bestSeed: { readonly seg: IndexedSegment; readonly distMm: number; readonly alignScore: number } | null = null;
  for (const seg of candidates) {
    const { distMm } = pointToSegmentMm(seedPoint, seg.a, seg.b, sx, sy);
    if (distMm > snapTolMm + EPS) continue;
    let alignScore = 0;
    if (hintDir) {
      const segDir = scaledUnitVector(seg.a, seg.b, sx, sy);
      alignScore = segDir ? Math.abs(segDir.x * hintDir.x + segDir.y * hintDir.y) : 0;
    }
    if (!bestSeed) {
      bestSeed = { seg, distMm, alignScore };
      continue;
    }
    if (hintDir) {
      // Among segments similarly close to the seed, prefer alignment with the `to` hint.
      const distGap = distMm - bestSeed.distMm;
      const clearlyCloser = distGap < -1e-3 * Math.max(1, snapTolMm);
      const comparableDist = Math.abs(distGap) <= Math.max(0.25 * snapTolMm, 1e-3);
      if (clearlyCloser || (comparableDist && alignScore > bestSeed.alignScore + 1e-4)) {
        bestSeed = { seg, distMm, alignScore };
      }
    } else if (distMm < bestSeed.distMm - EPS || (Math.abs(distMm - bestSeed.distMm) <= EPS && seg.index < bestSeed.seg.index)) {
      bestSeed = { seg, distMm, alignScore };
    }
  }

  if (!bestSeed) {
    return notFound(`No vector stroke was found within ${fineLengthText(snapTolMm, unitSystem)} of the seed point.`);
  }

  const seedSeg = bestSeed.seg;
  const targetLayer = seedSeg.layerIndex;
  const gapTolPt = Math.max(gapTolMm / Math.min(sx, sy), 1e-3);
  const grid = new OutlineGrid<IndexedSegment>(Math.max(gapTolPt * 4, 16), () => false);
  for (const seg of candidates) {
    if (seg.layerIndex === targetLayer) grid.add(seg);
  }

  // Orient seed segment: toward `to` if given, otherwise natural stored order (normalized at the end).
  let p0 = seedSeg.a;
  let p1 = seedSeg.b;
  if (hintDir) {
    const dir = scaledUnitVector(p0, p1, sx, sy);
    if (dir && dir.x * hintDir.x + dir.y * hintDir.y < 0) {
      p0 = seedSeg.b;
      p1 = seedSeg.a;
    }
  }

  const seedDir = scaledUnitVector(p0, p1, sx, sy);
  if (!seedDir) return notFound("The nearest vector stroke has zero measurable length.");
  const visited = new Set<number>([seedSeg.index]);
  const visitedSegs: IndexedSegment[] = [seedSeg];
  const chain: Vec2[] = [p0, p1];
  const tracedIndices: number[] = [seedSeg.index];
  let closedLoopDetected = false;

  const isDuplicateOfVisited = (seg: IndexedSegment): boolean =>
    visitedSegs.some((v) => sameUndirectedPair(seg.a, seg.b, v.a, v.b, gapTolMm, sx, sy));

  const touchesExistingVertex = (pt: Vec2, skipIndex: number): boolean => {
    for (let i = 0; i < chain.length; i++) {
      if (i === skipIndex) continue;
      const existing = chain[i];
      if (existing && scaledDistance(pt, existing, sx, sy) <= gapTolMm + EPS) return true;
    }
    return false;
  };

  interface NextChoice {
    readonly seg: IndexedSegment;
    readonly nearEnd: Vec2;
    readonly farEnd: Vec2;
    readonly outDir: Vec2;
    readonly turnDeg: number;
    readonly axisAngleDeg: number;
  }

  const inspectTip = (tip: Vec2, incomingDir: Vec2, axisDir: Vec2): { readonly choices: NextChoice[]; readonly midJunction: boolean } => {
    const nearby = grid.candidates([tip], gapTolPt + 1e-3);
    const choices: NextChoice[] = [];
    let midJunction = false;
    for (const seg of nearby) {
      if (visited.has(seg.index)) continue;
      if (isDuplicateOfVisited(seg)) continue;
      const dA = scaledDistance(tip, seg.a, sx, sy);
      const dB = scaledDistance(tip, seg.b, sx, sy);
      const nearA = dA <= gapTolMm + EPS;
      const nearB = dB <= gapTolMm + EPS;
      if (nearA && nearB) continue; // micro-segment shorter than gap tolerance
      if (nearA || nearB) {
        const nearEnd = nearA && (!nearB || dA <= dB) ? seg.a : seg.b;
        const farEnd = nearEnd === seg.a ? seg.b : seg.a;
        const outDir = scaledUnitVector(nearEnd, farEnd, sx, sy);
        if (!outDir) continue;
        choices.push({
          seg,
          nearEnd,
          farEnd,
          outDir,
          turnDeg: deflectionDeg(incomingDir, outDir),
          axisAngleDeg: deflectionDeg(axisDir, outDir),
        });
      } else {
        // Check mid-segment T-junction where another stroke runs directly past this tip.
        const { distMm, t } = pointToSegmentMm(tip, seg.a, seg.b, sx, sy);
        if (distMm <= gapTolMm + EPS && t > 1e-4 && t < 1 - 1e-4) {
          midJunction = true;
        }
      }
    }
    return { choices, midJunction };
  };

  const extend = (forward: boolean): UnderlayTraceStopReason => {
    let incomingDir: Vec2 = forward ? seedDir : { x: -seedDir.x, y: -seedDir.y };
    const axisDir: Vec2 = incomingDir;

    for (;;) {
      const tipIndex = forward ? chain.length - 1 : 0;
      const tip = chain[tipIndex];
      if (!tip) return "endpoint";
      const { choices, midJunction } = inspectTip(tip, incomingDir, axisDir);

      if (midJunction || choices.length >= 2) {
        return "junction";
      }
      const choice = choices[0];
      if (!choice) {
        // Check if this tip already meets an earlier vertex of the traced chain.
        if (chain.length >= 3 && touchesExistingVertex(tip, tipIndex)) {
          closedLoopDetected = true;
          return "loop";
        }
        return "endpoint";
      }

      if (choice.turnDeg > maxTurnDeg + 1e-6 || (mode === "straight" && choice.axisAngleDeg > maxTurnDeg + 1e-6)) {
        return "angle";
      }
      if (tracedIndices.length >= maxSegments) {
        return "cap";
      }
      // Keep open polylines simple: stop cleanly before closing a loop back onto a visited vertex.
      if (touchesExistingVertex(choice.farEnd, tipIndex)) {
        closedLoopDetected = true;
        return "loop";
      }

      visited.add(choice.seg.index);
      visitedSegs.push(choice.seg);
      // Smooth tiny gaps by averaging the junction point when endpoints don't coincide exactly.
      if (scaledDistance(tip, choice.nearEnd, sx, sy) > EPS) {
        chain[tipIndex] = { x: (tip.x + choice.nearEnd.x) / 2, y: (tip.y + choice.nearEnd.y) / 2 };
      }
      if (forward) {
        tracedIndices.push(choice.seg.index);
        chain.push(choice.farEnd);
      } else {
        tracedIndices.unshift(choice.seg.index);
        chain.unshift(choice.farEnd);
      }
      incomingDir = choice.outDir;
    }
  };

  let endStop = extend(true);
  let startStop = extend(false);

  let orderedPoints: Vec2[] = chain;
  let orderedSegments: number[] = tracedIndices;
  const firstPt = orderedPoints[0];
  const lastPt = orderedPoints[orderedPoints.length - 1];
  if (!hintDir && firstPt && lastPt && comparePointsLex(firstPt, lastPt) > 0) {
    orderedPoints = [...orderedPoints].reverse();
    orderedSegments = [...orderedSegments].reverse();
    const tmp = startStop;
    startStop = endStop;
    endStop = tmp;
  }

  const points = mergeCollinearVertices(orderedPoints, sx, sy);
  const measurement = computeMeasurement(el, vectors, points, explicitRegion, spec.pageSize, unitSystem);
  const toModel = measurement.status === "calibrated" && !measurement.region ? modelPointMapper(model, el) : undefined;
  const modelPoints = toModel ? points.map(toModel) : undefined;
  const truncation = underlayTruncationOf(vectors);
  const layerName = vectors.layers[targetLayer]?.name ?? String(targetLayer);

  const lengthSummary = measurement.status === "calibrated" ? `, calibrated length ${measurement.lengthText}` : `, ${measurement.status}`;
  return {
    status: "traced",
    found: true,
    mode,
    layer: layerName,
    points,
    segments: orderedSegments,
    segmentCount: orderedSegments.length,
    stoppedAt: { start: startStop, end: endStop },
    closedLoopDetected,
    snapDistanceMm: round4(bestSeed.distMm),
    toleranceSpace,
    measurement,
    ...(modelPoints ? { modelPoints } : {}),
    ...(truncation.truncated ? { sourceTruncated: true } : {}),
    reason: `Traced ${mode === "straight" ? "straight segment" : "open polyline"} across ${orderedSegments.length} ${orderedSegments.length === 1 ? "segment" : "segments"} (${points.length} vertices) on layer "${layerName}"${lengthSummary}.`,
  };
}

function isWordChar(ch: string | undefined): boolean {
  return ch !== undefined && /[A-Za-z0-9_]/.test(ch);
}

function findTextMatchIndex(haystack: string, needle: string, mode: UnderlayTextMatchMode, caseSensitive: boolean): number {
  const src = caseSensitive ? haystack : haystack.toLowerCase();
  const q = caseSensitive ? needle : needle.toLowerCase();
  if (mode === "exact") {
    const trimmed = src.trim();
    if (trimmed !== q) return -1;
    return src.indexOf(trimmed);
  }
  if (mode === "substring") {
    return src.indexOf(q);
  }
  // Word-boundary scan via plain indexOf (linear, zero regex risk).
  let from = 0;
  while (from <= src.length - q.length) {
    const idx = src.indexOf(q, from);
    if (idx < 0) return -1;
    const leftOk = idx === 0 || !isWordChar(src[idx - 1]);
    const rightOk = idx + q.length === src.length || !isWordChar(src[idx + q.length]);
    if (leftOk && rightOk) return idx;
    from = idx + 1;
  }
  return -1;
}

function textBoundsOf(x: number, y: number, text: string, height: number, rotationDeg: number): UnderlayTextBounds {
  const h = Number.isFinite(height) && height > 0 ? height : 0;
  const w = h > 0 ? Math.max(h * 0.6 * text.length, h * 0.5) : 0;
  if (rotationDeg === 0 || w === 0) {
    return { minX: round4(x), minY: round4(y), maxX: round4(x + w), maxY: round4(y + h) };
  }
  const rad = (rotationDeg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const corners: readonly (readonly [number, number])[] = [
    [0, 0],
    [w, 0],
    [w, h],
    [0, h],
  ];
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [lx, ly] of corners) {
    const gx = x + lx * c - ly * s;
    const gy = y + lx * s + ly * c;
    if (gx < minX) minX = gx;
    if (gy < minY) minY = gy;
    if (gx > maxX) maxX = gx;
    if (gy > maxY) maxY = gy;
  }
  return { minX: round4(minX), minY: round4(minY), maxX: round4(maxX), maxY: round4(maxY) };
}

/**
 * Search stored vector text runs on a linked underlay by substring, word, or exact match.
 * Read-only: stages and records nothing.
 */
export function searchUnderlayText(
  model: Pick<ModelState, "elements">,
  spec: UnderlayTextSearchSpec,
): UnderlayTextSearch {
  const unavailable = (reason: string): UnderlayTextSearch => ({ status: "unavailable", hasTextLayer: false, reason });

  const el = model.elements[spec.underlayId];
  if (!el || el.kind !== "drawing_underlay") return unavailable(`"${spec.underlayId}" is not a linked drawing.`);
  if (el.source.format === "image") return unavailable("The linked drawing is an image. Raster content has no searchable text layer.");

  const resolved = resolveUnderlayVectors(model.elements, el);
  if (resolved.status === "missing") return unavailable(resolved.reason);
  if (resolved.status === "none") {
    const noun = el.source.format === "pdf" ? "This PDF page has no stored vector data. It may be a scan." : "This linked drawing has no stored vector data.";
    return unavailable(noun);
  }
  const vectors = resolved.vectors;

  if (typeof spec.query !== "string") return unavailable("query must be a non-empty string.");
  const query = spec.query.trim();
  if (query.length === 0) return unavailable("query must not be empty.");
  if (query.length > UNDERLAY_TEXT_SEARCH_MAX_QUERY_LENGTH) {
    return unavailable(`query is too long (maximum ${UNDERLAY_TEXT_SEARCH_MAX_QUERY_LENGTH} characters).`);
  }

  const match: UnderlayTextMatchMode = spec.match ?? "substring";
  if (match !== "substring" && match !== "word" && match !== "exact") {
    return unavailable(`Unknown match mode "${String(match)}". Use "substring", "word", or "exact".`);
  }

  const caseSensitive = spec.caseSensitive ?? false;
  if (typeof caseSensitive !== "boolean") return unavailable("caseSensitive must be true or false.");

  const limit = spec.limit ?? UNDERLAY_TEXT_SEARCH_DEFAULT_LIMIT;
  if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > UNDERLAY_TEXT_SEARCH_MAX_LIMIT) {
    return unavailable(`limit must be an integer between 1 and ${UNDERLAY_TEXT_SEARCH_MAX_LIMIT}.`);
  }

  const boundsErr = validateBounds(spec.bounds);
  if (boundsErr) return unavailable(boundsErr);

  let regionFilter: ReferenceRegion | null = null;
  if (spec.regionId !== undefined) {
    if (typeof spec.regionId !== "string" || !spec.regionId.trim()) {
      return unavailable("regionId must be a non-empty string.");
    }
    const foundRegion = (el.referenceRegions ?? []).find((r) => r.id === spec.regionId);
    if (!foundRegion) {
      return unavailable(`Reference region "${spec.regionId}" was not found on this underlay.`);
    }
    regionFilter = foundRegion;
  }

  let allowedLayers: ReadonlySet<number> | null = null;
  if (spec.layer !== undefined) {
    if (typeof spec.layer !== "string" || !spec.layer.trim()) {
      return unavailable("layer must be a non-empty layer name.");
    }
    allowedLayers = resolveLayerFilter(vectors, spec.layer);
  } else if (vectors.layers.length > 0) {
    allowedLayers = visibleUnderlayLayerSet(el, model.elements);
  }

  const texts = vectors.texts;
  const truncation = underlayTruncationOf(vectors);
  if (!texts || texts.length === 0) {
    return {
      status: "searched",
      hasTextLayer: false,
      query,
      match,
      caseSensitive,
      matches: [],
      totalMatches: 0,
      truncated: false,
      ...(truncation.droppedTexts > 0 ? { sourceTruncated: true } : {}),
      reason: "This underlay has no stored vector text runs.",
    };
  }

  const regions = el.referenceRegions ?? [];
  const toModel = modelPointMapper(model, el);
  const allMatches: UnderlayTextMatch[] = [];

  for (let i = 0; i < texts.length; i++) {
    const item = texts[i];
    if (!item || typeof item.text !== "string") continue;
    if (!Number.isFinite(item.x) || !Number.isFinite(item.y)) continue;
    if (allowedLayers !== null && !allowedLayers.has(item.layerIndex)) continue;
    const origin: Vec2 = { x: item.x, y: item.y };
    if (spec.bounds && !inBounds(origin, spec.bounds)) continue;
    if (regionFilter && !inRect(origin, regionFilter.rect)) continue;

    const matchIndex = findTextMatchIndex(item.text, query, match, caseSensitive);
    if (matchIndex < 0) continue;

    const rotationDeg = typeof item.rotationDeg === "number" && Number.isFinite(item.rotationDeg) ? item.rotationDeg : 0;
    const height = typeof item.height === "number" && Number.isFinite(item.height) ? item.height : 0;
    const layer = vectors.layers[item.layerIndex]?.name ?? String(item.layerIndex);
    const containingRegion = regionFilter ?? regions.find((r) => inRect(origin, r.rect));
    const modelAt = toModel ? toModel(origin) : undefined;

    allMatches.push({
      text: item.text,
      origin,
      bounds: textBoundsOf(item.x, item.y, item.text, height, rotationDeg),
      height,
      rotationDeg,
      layer,
      textIndex: i,
      matchIndex,
      ...(containingRegion ? { regionId: containingRegion.id, regionName: containingRegion.name } : {}),
      ...(modelAt ? { modelAt } : {}),
    });
  }

  // Deterministic reading order: top of page first (higher y), then left to right, then stored index.
  allMatches.sort((a, b) => b.origin.y - a.origin.y || a.origin.x - b.origin.x || a.textIndex - b.textIndex);

  const totalMatches = allMatches.length;
  const truncated = totalMatches > limit;
  const matches = truncated ? allMatches.slice(0, limit) : allMatches;
  const suffix = truncated ? ` (showing first ${limit})` : "";

  return {
    status: "searched",
    hasTextLayer: true,
    query,
    match,
    caseSensitive,
    matches,
    totalMatches,
    truncated,
    ...(truncation.droppedTexts > 0 ? { sourceTruncated: true } : {}),
    reason: `Found ${totalMatches} ${totalMatches === 1 ? "match" : "matches"} for "${query}"${suffix}.`,
  };
}
