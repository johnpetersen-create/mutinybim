// SPDX-License-Identifier: Apache-2.0
import { add, clipPolygonToConvex, dot, pointInPolygon, scale, signedPolygonArea, sub, tiltedZ, type Tilt, type Vec2 } from "@permitzip/bim-kernel";
import { convexHull2 } from "../shapes";
import { loftConvex, type Convex } from "./convex";

/** A solid between two parallel planes, with plumb sides. World millimetres. */
export interface PlanarPlate {
  readonly outline: readonly Vec2[];
  readonly z0: number;
  readonly z1: number;
  readonly tilt?: Tilt;
}

const EPS_MM = 1e-6;

/** Accept only a convex boundary in cyclic order. Never fill a notch or a crossed ring. */
export function convexBoundary(points: readonly Vec2[]): Vec2[] | null {
  if (points.length < 3 || points.some(p => !Number.isFinite(p.x) || !Number.isFinite(p.y))) return null;
  const hull = convexHull2(points);
  const n = hull.length;
  if (n !== points.length || n < 3) return null;
  const start = hull.findIndex(p => p.x === points[0]!.x && p.y === points[0]!.y);
  const follows = (step: number) => points.every((p, i) => {
    const q = hull[(start + step * i + n) % n]!;
    return q.x === p.x && q.y === p.y;
  });
  if (!follows(1) && !follows(-1)) return null;
  const area = signedPolygonArea(hull.map(p => sub(p, hull[0]!)));
  return Number.isFinite(area) && area > 1e-6 ? hull : null;
}

export function plateSolid(plate: PlanarPlate): Convex {
  const ring = (z: number) => plate.outline.map(p => ({ ...p, z: tiltedZ(z, plate.tilt, p) }));
  const loft = loftConvex(ring(plate.z0), ring(plate.z1), { preserveDirections: true });
  // Plumb sides have horizontal normals. Both caps share a known plane
  // direction even when the first three corners are nearly collinear.
  const rise = plate.tilt?.rise ?? { x: 0, y: 0 };
  const norm = Math.hypot(rise.x, rise.y, 1);
  const cap = { x: -rise.x / norm, y: -rise.y / norm, z: 1 / norm };
  return { ...loft, normals: [cap, ...loft.normals.filter(n => n.z === 0)] };
}

export interface PlanarGap {
  /** Fraction of the requested area covered by both opposing faces. */
  readonly coverage: number;
  readonly fullCoverage: boolean;
  readonly interfaceAreaM2: number;
  readonly coveredAreaM2: number;
  readonly minGapMm?: number;
  readonly maxGapMm?: number;
}

/**
 * Signed separation along A's outward normal, positive in air. The patch is
 * given in plan on A. Project B onto that same plane before checking coverage.
 * Convex containment reduces to all vertices. The gap between planes is affine,
 * so its extrema on the common polygon also occur at vertices, without sampling.
 */
export function planarGap(a: PlanarPlate, b: PlanarPlate, face: "top" | "underside", patch: readonly Vec2[]): PlanarGap | null {
  const up = face === "top";
  const az = (p: Vec2) => tiltedZ(up ? a.z1 : a.z0, a.tilt, p);
  const bz = (p: Vec2) => tiltedZ(up ? b.z0 : b.z1, b.tilt, p);
  const rise = a.tilt?.rise ?? { x: 0, y: 0 };
  const norm = Math.hypot(1, rise.x, rise.y);
  const denom = 1 + dot(rise, b.tilt?.rise ?? { x: 0, y: 0 });
  if (!(denom > 1e-9) || !Number.isFinite(denom)) return null; // No opposing face.
  const projected = b.outline.map(p => add(p, scale(rise, (bz(p) - az(p)) / (norm * norm))));
  const source = convexBoundary(a.outline);
  const target = convexBoundary(projected);
  if (!source || !target) return null;
  const fullCoverage = patch.every(p => pointInPolygon(p, source, EPS_MM) && pointInPolygon(p, target, EPS_MM));
  const common = fullCoverage ? patch : clipPolygonToConvex(clipPolygonToConvex(patch, source), target);
  const area = (poly: readonly Vec2[]) => Math.abs(signedPolygonArea(poly.map(p => sub(p, patch[0]!))));
  const interfaceAreaM2 = area(patch) * norm / 1e6;
  const coverage = fullCoverage ? 1 : Math.min(1, area(common) / area(patch));
  if (!Number.isFinite(coverage) || !Number.isFinite(interfaceAreaM2) || interfaceAreaM2 <= 0) return null;
  const areas = { fullCoverage, coverage, interfaceAreaM2, coveredAreaM2: coverage * interfaceAreaM2 };
  if (!coverage) return areas;
  let minGapMm = Infinity, maxGapMm = -Infinity;
  for (const p of common) {
    const gap = (up ? 1 : -1) * (bz(p) - az(p)) * norm / denom;
    if (!Number.isFinite(gap)) return null;
    minGapMm = Math.min(minGapMm, gap);
    maxGapMm = Math.max(maxGapMm, gap);
  }
  return { ...areas, minGapMm, maxGapMm };
}
