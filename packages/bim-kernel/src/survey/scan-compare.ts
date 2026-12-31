// SPDX-License-Identifier: Apache-2.0
/**
 * Scan-to-model comparison (issue #2272, later step 2): pure geometric comparison of a linked point cloud sample
 * against modeled vertical linear elements (walls) and horizontal surfaces (slabs and ceilings), plus detection of
 * strong unmodeled scan planes.
 *
 * Trade-neutral, deterministic, strictly read-only on model millimetres. Reuses existing path projection, wall profile,
 * tilted-plane elevation, and plane-fitting primitives from `scan-fit.ts` and `placement/`.
 *
 * Honesty invariant: an element with fewer than `minPoints` associated scan points is classified `"unverified"`, never
 * `"missing"` or `"demolished"`.
 */

import { tiltedZ, type Tilt } from "../geometry";
import type { PathPlacement } from "../placement/geometric";
import { pathLength, pointAtStation, stationOfPoint } from "../placement/geometric-math";
import { wallProfileAt } from "../placement/wall-span";
import { pointInOutline } from "../propose/perimeter";
import type { Vec2, WallBodyPoint } from "../types";
import {
  fitHorizontalPlaneCandidates,
  fitWallCandidates,
  scanCut,
  type HorizontalPlaneRole,
} from "./scan-fit";

export type ScanCompareElementKind = "wall" | "slab" | "ceiling";
export type ScanCompareStatus = "matches" | "out_of_tolerance" | "unverified";

/** Modeled vertical linear element (wall) compared against a point cloud sample, model mm. */
export interface ScanCompareWallInput {
  readonly id: string;
  readonly label?: string;
  readonly levelId?: string | null;
  readonly start: { readonly x: number; readonly y: number };
  readonly end: { readonly x: number; readonly y: number };
  readonly thicknessMm: number;
  readonly baseMm: number;
  readonly topMm: number;
  /** Follow a placed path along its actual length. Omitting it means a straight line from start to end. */
  readonly path?: PathPlacement;
  /** World elevations at stations measured from the start. */
  readonly profile?: readonly WallBodyPoint[];
}

/** Modeled horizontal surface (slab top face or ceiling underside) compared against a point cloud sample, model mm. */
export interface ScanCompareSurfaceInput {
  readonly id: string;
  readonly kind: "slab" | "ceiling";
  readonly label?: string;
  readonly levelId?: string | null;
  /** Plan outline corners, model mm. */
  readonly outline: readonly Vec2[];
  /** Openings cut out of the outline, model mm. */
  readonly holes?: readonly (readonly Vec2[])[];
  /** Modeled surface elevation at `tilt?.at ?? outline[0]`, model mm. */
  readonly elevationMm: number;
  /** Optional planar tilt (rise per unit run in x and y, anchored at `at`). */
  readonly tilt?: Tilt;
  /** Optional thickness, mm. */
  readonly thicknessMm?: number;
}

/** Options for `compareScanToSurfaces`, all lengths in model mm. */
export interface ScanCompareOptions {
  /** Allowed face/surface deviation, mm (default 15). */
  readonly toleranceMm?: number;
  /** Optional hard cap on max single-point deviation for `"matches"`, mm. */
  readonly maxToleranceMm?: number;
  /** Distance from modeled face/surface within which scan points are associated, mm (default 250, must be >= toleranceMm). */
  readonly searchBandMm?: number;
  /** Minimum scan points required to classify as `"matches"` or `"out_of_tolerance"` instead of `"unverified"` (default 10). */
  readonly minPoints?: number;
  /** Vertical margin excluded at wall base and top so floor/ceiling points don't count on walls, mm (default 100). */
  readonly edgeMarginMm?: number;
  /** Longitudinal gap longer than this along a wall counts as uncovered in `coverage`, mm (default 250). */
  readonly gapMm?: number;
  /** Detect strong fitted scan planes that do not match any modeled element (default true). */
  readonly includeUnmodeled?: boolean;
  /** Search for unmodeled vertical planes (default true when walls are checked). */
  readonly detectUnmodeledVertical?: boolean;
  /** Search for unmodeled horizontal planes (default true when surfaces are checked). */
  readonly detectUnmodeledHorizontal?: boolean;
  /** Optional explicit cut heights (model mm) for unmodeled vertical plane detection. */
  readonly unmodeledCutHeightsMm?: readonly number[];
}

/** Geometric comparison result for one modeled wall, slab, or ceiling, model mm. */
export interface ScanCompareElementResult {
  readonly elementId: string;
  readonly kind: ScanCompareElementKind;
  readonly label: string;
  readonly levelId: string | null;
  readonly status: ScanCompareStatus;
  readonly pointCount: number;
  /** Fraction of wall length or surface plan area covered by associated scan points (0 to 1). */
  readonly coverage: number;
  /** Signed normal offset (walls: positive toward left normal `(-uy, ux)`) or vertical offset (slabs/ceilings: positive above modeled face), mm. Null when unverified. */
  readonly signedOffsetMm: number | null;
  /** Root mean square deviation from the modeled face(s), mm. Null when unverified. */
  readonly rmsDeviationMm: number | null;
  /** Largest single-point deviation from the modeled face(s), mm. Null when unverified. */
  readonly maxDeviationMm: number | null;
  /** Walls only: top-minus-bottom normal shift over the modeled wall height (out-of-plumb), mm. Null for horizontal surfaces or insufficient vertical span. */
  readonly outOfPlumbMm: number | null;
  /** Walls only: distance between scanned opposite faces when both faces were observed, mm. Null otherwise. */
  readonly measuredThicknessMm: number | null;
  /** Walls only: `measuredThicknessMm - modeledThicknessMm` when both faces were observed, mm. Null otherwise. */
  readonly thicknessDeltaMm: number | null;
  /** Walls only: 0, 1, or 2 faces observed in scan. Null for horizontal surfaces. */
  readonly facesSeen: 0 | 1 | 2 | null;
  /** Slabs/ceilings only: signed vertical elevation offset (`scan - modeled`), mm. Null for walls or when unverified. */
  readonly elevationOffsetMm: number | null;
}

export interface UnmodeledVerticalScanPlane {
  readonly orientation: "vertical";
  readonly cutElevationMm: number;
  readonly start: { readonly x: number; readonly y: number };
  readonly end: { readonly x: number; readonly y: number };
  readonly lengthMm: number;
  readonly thicknessMm: number | null;
  readonly faces: 1 | 2;
  readonly residualMm: number;
  readonly confidence: number;
  readonly pointCount: number;
}

export interface UnmodeledHorizontalScanPlane {
  readonly orientation: "horizontal";
  readonly role: HorizontalPlaneRole;
  readonly elevationMm: number;
  readonly residualMm: number;
  readonly pointCount: number;
  readonly boundsMm: {
    readonly min: { readonly x: number; readonly y: number };
    readonly max: { readonly x: number; readonly y: number };
  };
  readonly outlineMm: readonly { readonly x: number; readonly y: number }[];
  readonly areaMm2: number;
  readonly confidence: number;
}

export type UnmodeledScanPlane = UnmodeledVerticalScanPlane | UnmodeledHorizontalScanPlane;

export interface ScanCompareResult {
  readonly toleranceMm: number;
  readonly maxToleranceMm: number | null;
  readonly searchBandMm: number;
  readonly minPoints: number;
  readonly elements: readonly ScanCompareElementResult[];
  readonly unmodeledPlanes: readonly UnmodeledScanPlane[];
}

function round(n: number, digits = 0): number {
  const f = 10 ** digits;
  const r = Math.round(n * f) / f;
  return Object.is(r, -0) ? 0 : r;
}

function medianSorted(sorted: readonly number[]): number {
  const n = sorted.length;
  if (n === 0) return 0;
  const mid = Math.floor(n / 2);
  return n % 2 === 1 ? (sorted[mid] ?? 0) : ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
}

function unmeasuredTotalLength(stations: readonly number[], lengthMm: number, gapMm: number): number {
  if (stations.length === 0) return lengthMm;
  const sorted = [...stations].sort((a, b) => a - b);
  let total = 0;
  let from = 0;
  for (const at of sorted) {
    if (at - from > gapMm) total += at - from;
    from = at;
  }
  if (lengthMm - from > gapMm) total += lengthMm - from;
  return total;
}

function polygonAreaMm2(outline: readonly Vec2[]): number {
  let sum = 0;
  for (let i = 0; i < outline.length; i++) {
    const a = outline[i];
    const b = outline[(i + 1) % outline.length];
    if (a && b) sum += a.x * b.y - b.x * a.y;
  }
  return Math.abs(sum) / 2;
}

function bboxOf(outline: readonly Vec2[]): { minX: number; maxX: number; minY: number; maxY: number } {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of outline) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, maxX, minY, maxY };
}

function surfaceContains(s: ScanCompareSurfaceInput, pt: Vec2): boolean {
  if (s.outline.length < 3 || !pointInOutline(pt, s.outline)) return false;
  if (s.holes) {
    for (const hole of s.holes) {
      if (hole.length >= 3 && pointInOutline(pt, hole)) return false;
    }
  }
  return true;
}

interface WallHit {
  readonly t: number;
  readonly across: number;
  readonly z: number;
}

/** Ordinary least-squares slope dr/dz over points with vertical span >= 300 mm, or null when span/count is insufficient. */
function linearSlope(pairs: readonly { readonly z: number; readonly r: number }[]): number | null {
  if (pairs.length < 4) return null;
  let minZ = Infinity;
  let maxZ = -Infinity;
  let sumZ = 0;
  let sumR = 0;
  for (const p of pairs) {
    if (p.z < minZ) minZ = p.z;
    if (p.z > maxZ) maxZ = p.z;
    sumZ += p.z;
    sumR += p.r;
  }
  if (maxZ - minZ < 300) return null;
  const meanZ = sumZ / pairs.length;
  const meanR = sumR / pairs.length;
  let sxx = 0;
  let sxy = 0;
  for (const p of pairs) {
    const dz = p.z - meanZ;
    sxx += dz * dz;
    sxy += dz * (p.r - meanR);
  }
  if (sxx < 1e-6) return null;
  return sxy / sxx;
}

/**
 * Separates a wall's scanned normal offsets into two opposite face clusters when both faces were observed,
 * or returns null when only one face was observed. Uses 1D 2-means with a midpoint gap check so a tilted single
 * face is never mistaken for two parallel faces.
 */
function splitTwoFaces(
  hits: readonly WallHit[],
  modeledThicknessMm: number,
): { readonly lower: WallHit[]; readonly upper: WallHit[]; readonly lowerMean: number; readonly upperMean: number } | null {
  if (modeledThicknessMm <= 0 || hits.length < 6) return null;
  let minA = Infinity;
  let maxA = -Infinity;
  for (const h of hits) {
    if (h.across < minA) minA = h.across;
    if (h.across > maxA) maxA = h.across;
  }
  const minSep = Math.max(30, 0.4 * modeledThicknessMm);
  const maxSep = Math.max(450, 2.5 * modeledThicknessMm);
  if (maxA - minA < minSep) return null;

  let c1 = minA;
  let c2 = maxA;
  let lower: WallHit[] = [];
  let upper: WallHit[] = [];
  for (let iter = 0; iter < 6; iter++) {
    const mid = (c1 + c2) / 2;
    lower = [];
    upper = [];
    let s1 = 0;
    let s2 = 0;
    for (const h of hits) {
      if (h.across < mid) {
        lower.push(h);
        s1 += h.across;
      } else {
        upper.push(h);
        s2 += h.across;
      }
    }
    if (lower.length === 0 || upper.length === 0) return null;
    const next1 = s1 / lower.length;
    const next2 = s2 / upper.length;
    if (Math.abs(next1 - c1) < 1e-4 && Math.abs(next2 - c2) < 1e-4) {
      c1 = next1;
      c2 = next2;
      break;
    }
    c1 = next1;
    c2 = next2;
  }

  const minSideCount = Math.max(3, Math.ceil(hits.length * 0.1));
  if (lower.length < minSideCount || upper.length < minSideCount) return null;
  const sep = c2 - c1;
  if (sep < minSep || sep > maxSep) return null;

  // Verify a genuine low-density gap around the midpoint between the two clusters.
  const mid = (c1 + c2) / 2;
  const halfGap = 0.2 * sep;
  let midHits = 0;
  for (const h of hits) {
    if (Math.abs(h.across - mid) < halfGap) midHits++;
  }
  if (midHits / hits.length >= 0.15) return null;

  return { lower, upper, lowerMean: c1, upperMean: c2 };
}

interface WallFrame {
  readonly wall: ScanCompareWallInput;
  readonly ux: number;
  readonly uy: number;
  readonly len: number;
  readonly halfT: number;
  readonly edgeMm: number;
}

function buildWallFrames(walls: readonly ScanCompareWallInput[], edgeMarginMm: number): WallFrame[] {
  return walls.map((wall) => {
    const dx = wall.end.x - wall.start.x;
    const dy = wall.end.y - wall.start.y;
    const len = wall.path ? pathLength(wall.path) : Math.hypot(dx, dy);
    const height = Math.max(0, wall.topMm - wall.baseMm);
    const edgeMm = Math.min(edgeMarginMm, height * 0.1);
    return {
      wall,
      ux: len > 1e-6 ? dx / len : 1,
      uy: len > 1e-6 ? dy / len : 0,
      len,
      halfT: Math.max(0, wall.thicknessMm) / 2,
      edgeMm,
    };
  });
}

function wallMatchesVerticalCandidate(
  cand: { readonly start: { readonly x: number; readonly y: number }; readonly end: { readonly x: number; readonly y: number }; readonly lengthMm: number },
  cutZ: number,
  frames: readonly WallFrame[],
  searchBandMm: number,
): boolean {
  const cdx = cand.end.x - cand.start.x;
  const cdy = cand.end.y - cand.start.y;
  const clen = Math.hypot(cdx, cdy);
  if (clen <= 1e-6) return true;
  const cux = cdx / clen;
  const cuy = cdy / clen;
  const midX = (cand.start.x + cand.end.x) / 2;
  const midY = (cand.start.y + cand.end.y) / 2;
  const angleLimit = Math.sin((10 * Math.PI) / 180);

  for (const f of frames) {
    if (f.len <= 1e-6) continue;
    if (cutZ < f.wall.baseMm - searchBandMm || cutZ > f.wall.topMm + searchBandMm) continue;
    const maxDist = searchBandMm + f.halfT;
    if (f.wall.path) {
      const pMid = stationOfPoint(f.wall.path, { x: midX, y: midY });
      const pStart = stationOfPoint(f.wall.path, cand.start);
      const pEnd = stationOfPoint(f.wall.path, cand.end);
      if (Math.abs(pMid.offsetMm) <= maxDist && Math.abs(pStart.offsetMm) <= maxDist && Math.abs(pEnd.offsetMm) <= maxDist) {
        return true;
      }
      continue;
    }
    const cross = Math.abs(cux * f.uy - cuy * f.ux);
    if (cross > angleLimit) continue;
    const px = midX - f.wall.start.x;
    const py = midY - f.wall.start.y;
    const perp = Math.abs(px * -f.uy + py * f.ux);
    if (perp > maxDist) continue;
    const s0 = (cand.start.x - f.wall.start.x) * f.ux + (cand.start.y - f.wall.start.y) * f.uy;
    const s1 = (cand.end.x - f.wall.start.x) * f.ux + (cand.end.y - f.wall.start.y) * f.uy;
    const lo = Math.min(s0, s1);
    const hi = Math.max(s0, s1);
    const overlap = Math.min(f.len, hi) - Math.max(0, lo);
    if (overlap >= 0.4 * clen) return true;
  }
  return false;
}

function surfaceElevationRange(s: ScanCompareSurfaceInput): { readonly minZ: number; readonly maxZ: number } {
  if (!s.tilt || s.outline.length === 0) return { minZ: s.elevationMm, maxZ: s.elevationMm };
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const p of s.outline) {
    const z = tiltedZ(s.elevationMm, s.tilt, p);
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  return { minZ, maxZ };
}

function surfaceMatchesHorizontalCandidate(
  cand: {
    readonly elevationMm: number;
    readonly boundsMm: { readonly min: { readonly x: number; readonly y: number }; readonly max: { readonly x: number; readonly y: number } };
  },
  surfaces: readonly {
    readonly surface: ScanCompareSurfaceInput;
    readonly bbox: { minX: number; maxX: number; minY: number; maxY: number };
    readonly zRange: { readonly minZ: number; readonly maxZ: number };
  }[],
  searchBandMm: number,
): boolean {
  const cArea = Math.max(1, (cand.boundsMm.max.x - cand.boundsMm.min.x) * (cand.boundsMm.max.y - cand.boundsMm.min.y));
  for (const entry of surfaces) {
    if (cand.elevationMm < entry.zRange.minZ - searchBandMm || cand.elevationMm > entry.zRange.maxZ + searchBandMm) {
      continue;
    }
    const ox = Math.min(cand.boundsMm.max.x, entry.bbox.maxX) - Math.max(cand.boundsMm.min.x, entry.bbox.minX);
    const oy = Math.min(cand.boundsMm.max.y, entry.bbox.maxY) - Math.max(cand.boundsMm.min.y, entry.bbox.minY);
    if (ox <= 0 || oy <= 0) continue;
    const sArea = Math.max(1, (entry.bbox.maxX - entry.bbox.minX) * (entry.bbox.maxY - entry.bbox.minY));
    if ((ox * oy) / Math.min(cArea, sArea) >= 0.2) return true;
  }
  return false;
}

function deriveVerticalCutHeights(points: readonly number[], frames: readonly WallFrame[]): number[] {
  const rawHeights: number[] = [];
  for (const f of frames) {
    if (f.wall.topMm - f.wall.baseMm >= 200) rawHeights.push((f.wall.baseMm + f.wall.topMm) / 2);
  }
  if (rawHeights.length === 0) {
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (let i = 2; i < points.length; i += 3) {
      const z = points[i] ?? 0;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
    if (Number.isFinite(minZ) && Number.isFinite(maxZ) && maxZ - minZ >= 400) {
      return [round((minZ + maxZ) / 2)];
    }
    return [];
  }
  // Cluster wall mid-heights into 1500 mm storey bands and take the median of each band.
  rawHeights.sort((a, b) => a - b);
  const clusters: number[][] = [];
  for (const z of rawHeights) {
    const last = clusters[clusters.length - 1];
    if (!last || z - (last[0] ?? 0) > 1500) clusters.push([z]);
    else last.push(z);
  }
  return clusters.map((c) => round(medianSorted(c)));
}

/**
 * Pure geometric comparison of a linked point cloud sample against modeled walls and horizontal surfaces
 * (slabs/ceilings), with optional detection of strong unmodeled scan planes.
 */
export function compareScanToSurfaces(
  points: readonly number[],
  walls: readonly ScanCompareWallInput[],
  surfaces: readonly ScanCompareSurfaceInput[],
  options: ScanCompareOptions = {},
): ScanCompareResult {
  const toleranceMm = options.toleranceMm ?? 15;
  const maxToleranceMm = options.maxToleranceMm;
  const searchBandMm = options.searchBandMm ?? 250;
  const minPoints = options.minPoints ?? 10;
  const edgeMarginMm = options.edgeMarginMm ?? 100;
  const gapMm = options.gapMm ?? 250;
  const includeUnmodeled = options.includeUnmodeled ?? true;
  const detectVertical = includeUnmodeled && (options.detectUnmodeledVertical ?? walls.length > 0);
  const detectHorizontal = includeUnmodeled && (options.detectUnmodeledHorizontal ?? surfaces.length > 0);

  const totalPts = Math.floor(points.length / 3);
  const frames = buildWallFrames(walls, edgeMarginMm);
  const surfaceEntries = surfaces.map((surface) => {
    const bbox = bboxOf(surface.outline);
    const holeArea = (surface.holes ?? []).reduce((sum, h) => sum + polygonAreaMm2(h), 0);
    const areaMm2 = Math.max(0, polygonAreaMm2(surface.outline) - holeArea);
    return { surface, bbox, areaMm2, zRange: surfaceElevationRange(surface) };
  });

  // 1. Associate scan points with modeled walls (nearest wall face within searchBandMm).
  const wallHits: WallHit[][] = frames.map(() => []);
  const claimedByWallTight = surfaces.length > 0 ? new Uint8Array(totalPts) : null;
  const wallTightBand = Math.min(searchBandMm, 80);

  if (frames.length > 0) {
    for (let i = 0; i < totalPts; i++) {
      const x = points[3 * i] ?? 0;
      const y = points[3 * i + 1] ?? 0;
      const z = points[3 * i + 2] ?? 0;
      let bestWall = -1;
      let bestD = Infinity;
      let bestT = 0;
      let bestAcross = 0;

      for (let k = 0; k < frames.length; k++) {
        const f = frames[k];
        if (!f || f.len <= 1e-6) continue;
        if (z < f.wall.baseMm + f.edgeMm || z > f.wall.topMm - f.edgeMm) continue;
        const px = x - f.wall.start.x;
        const py = y - f.wall.start.y;
        const path = f.wall.path;
        const projection = path ? stationOfPoint(path, { x, y }) : null;
        const t = projection ? projection.stationMm - (path?.startStationMm ?? 0) : px * f.ux + py * f.uy;
        if (t < 0 || t > f.len) continue;
        if (path && projection && (t === 0 || t === f.len)) {
          const end = pointAtStation(path, projection.stationMm);
          if (!end) continue;
          const a = (end.directionDeg * Math.PI) / 180;
          const along = (x - end.point.x) * Math.cos(a) + (y - end.point.y) * Math.sin(a);
          if (Math.abs(along) > 1e-6) continue;
        }
        if (f.wall.profile?.length) {
          const span = wallProfileAt(f.wall.profile, t);
          const spanEdge = Math.min(edgeMarginMm, Math.max(0, (span.topMm - span.baseMm) * 0.1));
          if (z < span.baseMm + spanEdge || z > span.topMm - spanEdge) continue;
        }
        const across = projection?.offsetMm ?? (px * -f.uy + py * f.ux);
        const d = Math.abs(Math.abs(across) - f.halfT);
        if (d > searchBandMm) continue;
        if (d < bestD) {
          bestD = d;
          bestWall = k;
          bestT = t;
          bestAcross = across;
        }
      }

      if (bestWall >= 0) {
        wallHits[bestWall]?.push({ t: bestT, across: bestAcross, z });
        if (claimedByWallTight && bestD <= wallTightBand) claimedByWallTight[i] = 1;
      }
    }
  }

  // Evaluate each wall.
  const wallResults: ScanCompareElementResult[] = frames.map((f, k) => {
    const hits = wallHits[k] ?? [];
    const w = f.wall;
    const label = w.label ?? w.id;
    const levelId = w.levelId ?? null;
    const unmeasured = f.len > 1e-6 ? unmeasuredTotalLength(hits.map((h) => h.t), f.len, gapMm) : 0;
    const coverage = f.len > 1e-6 ? round(Math.max(0, Math.min(1, (f.len - unmeasured) / f.len)), 3) : 0;

    if (hits.length < minPoints) {
      return {
        elementId: w.id,
        kind: "wall",
        label,
        levelId,
        status: "unverified",
        pointCount: hits.length,
        coverage,
        signedOffsetMm: null,
        rmsDeviationMm: null,
        maxDeviationMm: null,
        outOfPlumbMm: null,
        measuredThicknessMm: null,
        thicknessDeltaMm: null,
        facesSeen: hits.length === 0 ? 0 : 1,
        elevationOffsetMm: null,
      };
    }

    const split = splitTwoFaces(hits, w.thicknessMm);
    const heightMm = Math.max(0, w.topMm - w.baseMm);
    let signedOffsetMm: number;
    let rmsDeviationMm: number;
    let maxDeviationMm: number;
    let outOfPlumbMm: number | null = null;
    let measuredThicknessMm: number | null = null;
    let thicknessDeltaMm: number | null = null;
    let facesSeen: 1 | 2 = 1;

    if (split) {
      facesSeen = 2;
      const measured = split.upperMean - split.lowerMean;
      measuredThicknessMm = round(measured, 1);
      thicknessDeltaMm = round(measured - w.thicknessMm, 1);
      signedOffsetMm = round((split.upperMean + split.lowerMean) / 2, 1);

      let sqSum = 0;
      let maxAbs = 0;
      const upperPairs: { z: number; r: number }[] = [];
      const lowerPairs: { z: number; r: number }[] = [];
      for (const h of split.upper) {
        const r = h.across - f.halfT;
        sqSum += r * r;
        const absR = Math.abs(r);
        if (absR > maxAbs) maxAbs = absR;
        upperPairs.push({ z: h.z, r });
      }
      for (const h of split.lower) {
        const r = h.across + f.halfT;
        sqSum += r * r;
        const absR = Math.abs(r);
        if (absR > maxAbs) maxAbs = absR;
        lowerPairs.push({ z: h.z, r });
      }
      rmsDeviationMm = round(Math.sqrt(sqSum / hits.length), 1);
      maxDeviationMm = round(maxAbs, 1);

      const slopeU = linearSlope(upperPairs);
      const slopeL = linearSlope(lowerPairs);
      if (heightMm > 0) {
        if (slopeU !== null && slopeL !== null) {
          const avgSlope = (slopeU * upperPairs.length + slopeL * lowerPairs.length) / (upperPairs.length + lowerPairs.length);
          outOfPlumbMm = round(avgSlope * heightMm, 1);
        } else if (slopeU !== null) {
          outOfPlumbMm = round(slopeU * heightMm, 1);
        } else if (slopeL !== null) {
          outOfPlumbMm = round(slopeL * heightMm, 1);
        }
      }
    } else {
      let sumAcross = 0;
      for (const h of hits) sumAcross += h.across;
      const meanAcross = sumAcross / hits.length;
      const targetFace = meanAcross >= 0 ? f.halfT : -f.halfT;
      let sumR = 0;
      let sqSum = 0;
      let maxAbs = 0;
      const pairs: { z: number; r: number }[] = [];
      for (const h of hits) {
        const r = h.across - targetFace;
        sumR += r;
        sqSum += r * r;
        const absR = Math.abs(r);
        if (absR > maxAbs) maxAbs = absR;
        pairs.push({ z: h.z, r });
      }
      signedOffsetMm = round(sumR / hits.length, 1);
      rmsDeviationMm = round(Math.sqrt(sqSum / hits.length), 1);
      maxDeviationMm = round(maxAbs, 1);
      const slope = hits.length >= 6 ? linearSlope(pairs) : null;
      if (slope !== null && heightMm > 0) outOfPlumbMm = round(slope * heightMm, 1);
    }

    const matches =
      Math.abs(signedOffsetMm) <= toleranceMm &&
      rmsDeviationMm <= toleranceMm &&
      (maxToleranceMm === undefined || maxDeviationMm <= maxToleranceMm);

    return {
      elementId: w.id,
      kind: "wall",
      label,
      levelId,
      status: matches ? "matches" : "out_of_tolerance",
      pointCount: hits.length,
      coverage,
      signedOffsetMm,
      rmsDeviationMm,
      maxDeviationMm,
      outOfPlumbMm,
      measuredThicknessMm,
      thicknessDeltaMm,
      facesSeen,
      elevationOffsetMm: null,
    };
  });

  // 2. Associate scan points with modeled horizontal surfaces (slabs and ceilings).
  const surfaceResults: ScanCompareElementResult[] = [];
  if (surfaceEntries.length > 0) {
    // Lightweight 2D column index to reject vertical wall scanlines standing on a floor or below a ceiling.
    const colCellMm = 100;
    const zBinMm = 80;
    const cellZBins = new Map<string, Set<number>>();
    for (let i = 0; i < totalPts; i++) {
      const gx = Math.floor((points[3 * i] ?? 0) / colCellMm);
      const gy = Math.floor((points[3 * i + 1] ?? 0) / colCellMm);
      const zb = Math.floor((points[3 * i + 2] ?? 0) / zBinMm);
      const key = `${gx},${gy}`;
      let set = cellZBins.get(key);
      if (!set) {
        set = new Set<number>();
        cellZBins.set(key, set);
      }
      set.add(zb);
    }

    interface SurfaceHit {
      readonly x: number;
      readonly y: number;
      readonly dz: number;
      readonly isColumn: boolean;
    }
    const rawSurfaceHits: SurfaceHit[][] = surfaceEntries.map(() => []);

    for (let i = 0; i < totalPts; i++) {
      if (claimedByWallTight?.[i]) continue;
      const x = points[3 * i] ?? 0;
      const y = points[3 * i + 1] ?? 0;
      const z = points[3 * i + 2] ?? 0;

      let bestIdx = -1;
      let bestAbsDz = Infinity;
      let bestDz = 0;

      for (let k = 0; k < surfaceEntries.length; k++) {
        const entry = surfaceEntries[k];
        if (!entry) continue;
        if (x < entry.bbox.minX || x > entry.bbox.maxX || y < entry.bbox.minY || y > entry.bbox.maxY) continue;
        if (z < entry.zRange.minZ - searchBandMm || z > entry.zRange.maxZ + searchBandMm) continue;
        if (!surfaceContains(entry.surface, { x, y })) continue;
        const expectedZ = tiltedZ(entry.surface.elevationMm, entry.surface.tilt, { x, y });
        const dz = z - expectedZ;
        const absDz = Math.abs(dz);
        if (absDz > searchBandMm) continue;
        if (absDz < bestAbsDz) {
          bestAbsDz = absDz;
          bestDz = dz;
          bestIdx = k;
        }
      }

      if (bestIdx >= 0) {
        const gx = Math.floor(x / colCellMm);
        const gy = Math.floor(y / colCellMm);
        const zBins = cellZBins.get(`${gx},${gy}`);
        let otherBins = 0;
        if (zBins && zBins.size > 1) {
          for (const zb of zBins) {
            const zCenter = (zb + 0.5) * zBinMm;
            const sep = Math.abs(zCenter - z);
            if (sep >= zBinMm && sep <= 1500) otherBins++;
          }
        }
        rawSurfaceHits[bestIdx]?.push({ x, y, dz: bestDz, isColumn: otherBins >= 2 });
      }
    }

    const covCellMm = 250;
    const covCellArea = covCellMm * covCellMm;
    for (let k = 0; k < surfaceEntries.length; k++) {
      const entry = surfaceEntries[k];
      if (!entry) continue;
      const raw = rawSurfaceHits[k] ?? [];
      const nonCol = raw.filter((h) => !h.isColumn);
      let kept: SurfaceHit[];
      if (nonCol.length >= Math.max(3, Math.floor(minPoints / 2))) {
        const domDz = medianSorted(nonCol.map((h) => h.dz).sort((a, b) => a - b));
        const colKeepBand = Math.max(30, toleranceMm);
        kept = raw.filter((h) => !h.isColumn || Math.abs(h.dz - domDz) <= colKeepBand);
      } else {
        kept = raw;
      }

      const cells = new Set<string>();
      for (const h of kept) cells.add(`${Math.floor(h.x / covCellMm)},${Math.floor(h.y / covCellMm)}`);
      const coverage = entry.areaMm2 > 0 ? round(Math.min(1, (cells.size * covCellArea) / entry.areaMm2), 3) : 0;
      const s = entry.surface;
      const label = s.label ?? s.id;
      const levelId = s.levelId ?? null;

      if (kept.length < minPoints) {
        surfaceResults.push({
          elementId: s.id,
          kind: s.kind,
          label,
          levelId,
          status: "unverified",
          pointCount: kept.length,
          coverage,
          signedOffsetMm: null,
          rmsDeviationMm: null,
          maxDeviationMm: null,
          outOfPlumbMm: null,
          measuredThicknessMm: null,
          thicknessDeltaMm: null,
          facesSeen: null,
          elevationOffsetMm: null,
        });
        continue;
      }

      let sumDz = 0;
      let sqSum = 0;
      let maxAbs = 0;
      for (const h of kept) {
        sumDz += h.dz;
        sqSum += h.dz * h.dz;
        const abs = Math.abs(h.dz);
        if (abs > maxAbs) maxAbs = abs;
      }
      const elevationOffsetMm = round(sumDz / kept.length, 1);
      const rmsDeviationMm = round(Math.sqrt(sqSum / kept.length), 1);
      const maxDeviationMm = round(maxAbs, 1);
      const matches =
        Math.abs(elevationOffsetMm) <= toleranceMm &&
        rmsDeviationMm <= toleranceMm &&
        (maxToleranceMm === undefined || maxDeviationMm <= maxToleranceMm);

      surfaceResults.push({
        elementId: s.id,
        kind: s.kind,
        label,
        levelId,
        status: matches ? "matches" : "out_of_tolerance",
        pointCount: kept.length,
        coverage,
        signedOffsetMm: elevationOffsetMm,
        rmsDeviationMm,
        maxDeviationMm,
        outOfPlumbMm: null,
        measuredThicknessMm: null,
        thicknessDeltaMm: null,
        facesSeen: null,
        elevationOffsetMm,
      });
    }
  }

  // 3. Optionally detect strong unmodeled scan planes that match no modeled element.
  const unmodeledPlanes: UnmodeledScanPlane[] = [];

  if (detectVertical && totalPts >= minPoints) {
    const cutHeights = options.unmodeledCutHeightsMm?.length
      ? [...options.unmodeledCutHeightsMm]
      : deriveVerticalCutHeights(points, frames);
    const seenVertical: UnmodeledVerticalScanPlane[] = [];

    for (const cutZ of cutHeights) {
      const cut = scanCut(points, cutZ, 100);
      if (cut.xy.length / 2 < minPoints) continue;
      const candidates = fitWallCandidates(cut, { minLengthMm: 600 });
      for (const c of candidates) {
        if (c.pointCount < minPoints || c.confidence < 0.35 || c.lengthMm < 600) continue;
        if (wallMatchesVerticalCandidate(c, cutZ, frames, searchBandMm)) continue;
        // Deduplicate against already-found unmodeled vertical planes at other cut heights.
        const duplicate = seenVertical.some((prev) => {
          const dx1 = prev.end.x - prev.start.x;
          const dy1 = prev.end.y - prev.start.y;
          const len1 = Math.hypot(dx1, dy1);
          const dx2 = c.end.x - c.start.x;
          const dy2 = c.end.y - c.start.y;
          const len2 = Math.hypot(dx2, dy2);
          if (len1 <= 1e-6 || len2 <= 1e-6) return false;
          const ux1 = dx1 / len1;
          const uy1 = dy1 / len1;
          const ux2 = dx2 / len2;
          const uy2 = dy2 / len2;
          if (Math.abs(ux1 * uy2 - uy1 * ux2) > Math.sin((10 * Math.PI) / 180)) return false;
          const mx = (c.start.x + c.end.x) / 2 - prev.start.x;
          const my = (c.start.y + c.end.y) / 2 - prev.start.y;
          if (Math.abs(mx * -uy1 + my * ux1) > searchBandMm) return false;
          const s0 = (c.start.x - prev.start.x) * ux1 + (c.start.y - prev.start.y) * uy1;
          const s1 = (c.end.x - prev.start.x) * ux1 + (c.end.y - prev.start.y) * uy1;
          const overlap = Math.min(len1, Math.max(s0, s1)) - Math.max(0, Math.min(s0, s1));
          return overlap >= 0.5 * Math.min(len1, len2);
        });
        if (duplicate) continue;
        const plane: UnmodeledVerticalScanPlane = {
          orientation: "vertical",
          cutElevationMm: cutZ,
          start: c.start,
          end: c.end,
          lengthMm: c.lengthMm,
          thicknessMm: c.thicknessMm,
          faces: c.faces,
          residualMm: c.residualMm,
          confidence: c.confidence,
          pointCount: c.pointCount,
        };
        seenVertical.push(plane);
        unmodeledPlanes.push(plane);
      }
    }
  }

  if (detectHorizontal && totalPts >= Math.max(minPoints, 20)) {
    const hPlanes = fitHorizontalPlaneCandidates(points, { minPoints: Math.max(minPoints, 20) });
    for (const hp of hPlanes) {
      if (hp.confidence < 0.35) continue;
      if (surfaceMatchesHorizontalCandidate(hp, surfaceEntries, searchBandMm)) continue;
      unmodeledPlanes.push({
        orientation: "horizontal",
        role: hp.role,
        elevationMm: hp.elevationMm,
        residualMm: hp.residualMm,
        pointCount: hp.pointCount,
        boundsMm: hp.boundsMm,
        outlineMm: hp.outlineMm,
        areaMm2: hp.areaMm2,
        confidence: hp.confidence,
      });
    }
  }

  const elements = [...wallResults, ...surfaceResults].sort(
    (a, b) => a.elementId.localeCompare(b.elementId),
  );

  return {
    toleranceMm,
    maxToleranceMm: maxToleranceMm ?? null,
    searchBandMm,
    minPoints,
    elements,
    unmodeledPlanes,
  };
}
