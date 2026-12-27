import { convexIntersectionArea, type Vec2 } from "@permitzip/bim-kernel";

interface PlanPoint {
  readonly easting: number;
  readonly northing: number;
}

interface FaceCorners {
  readonly a: number;
  readonly b: number;
  readonly c: number;
}

/**
 * Refuse repeated positive-area footprints, independent of elevation, point
 * IDs, and winding. Both callers have validated point references. Exact XY
 * equality is deliberate: nearby triangles or shared edges are not duplicates.
 */
export function duplicateTinFootprint(
  points: readonly PlanPoint[],
  faces: readonly FaceCorners[],
  sourceFaceNumbers?: readonly number[],
): string | null {
  const firstByFootprint = new Map<string, number>();
  for (const [index, face] of faces.entries()) {
    const pa = points[face.a];
    const pb = points[face.b];
    const pc = points[face.c];
    if (!pa || !pb || !pc) continue;
    const corners: [PlanPoint, PlanPoint, PlanPoint] = [pa, pb, pc];
    corners.sort((a, b) => a.easting - b.easting || a.northing - b.northing);
    const [a, b, c] = corners;
    const twiceArea = (b.easting - a.easting) * (c.northing - a.northing)
      - (c.easting - a.easting) * (b.northing - a.northing);
    if (!(Math.abs(twiceArea) > 0)) continue;
    const key = corners.map((p) => `${p.easting},${p.northing}`).join(";");
    const first = firstByFootprint.get(key);
    if (first !== undefined) {
      const firstNumber = sourceFaceNumbers?.[first] ?? first + 1;
      const duplicateNumber = sourceFaceNumbers?.[index] ?? index + 1;
      return `faces ${firstNumber} and ${duplicateNumber} cover the same triangle in plan. Check the source TIN and keep one correct face.`;
    }
    firstByFootprint.set(key, index);
  }
  return null;
}

/**
 * Two triangles overlap here when a circle of this radius, in metres, fits in both.
 * Rounding a point to 0.1 m moves it by 71 mm at most, so rounding alone can't
 * make triangles that only touch overlap by this much.
 */
const OVERLAP_RADIUS_M = 0.075;

/**
 * Reject coverage twice in plan, even when a surface is shifted so no edges
 * coincide. Points are in metres. Keep source indices for the import diagnostic.
 */
export function overlappingTinFaces(
  points: readonly PlanPoint[],
  faces: readonly FaceCorners[],
  sourceFaceNumbers?: readonly number[],
): string | null {
  // The possible centres of a circle inside a triangle form a smaller
  // triangle. Its sides move inward by the radius, about the incenter.
  // Sweep their boxes so disjoint faces never need a polygon intersection.
  const candidates: Array<{ index: number; ring: readonly Vec2[]; left: number; right: number; bottom: number; top: number }> = [];
  for (const [index, face] of faces.entries()) {
    const a = points[face.a], b = points[face.b], c = points[face.c];
    if (!a || !b || !c) continue;
    const ab = distance(a, b), bc = distance(b, c), ca = distance(c, a);
    const perimeter = ab + bc + ca;
    const twiceArea = Math.abs((b.easting - a.easting) * (c.northing - a.northing)
      - (c.easting - a.easting) * (b.northing - a.northing));
    if (!(twiceArea > OVERLAP_RADIUS_M * perimeter)) continue;
    const amount = OVERLAP_RADIUS_M * perimeter / twiceArea;
    // Calculate from one corner to preserve detail at survey coordinates.
    const cx = a.easting + ((b.easting - a.easting) * ca + (c.easting - a.easting) * ab) / perimeter;
    const cy = a.northing + ((b.northing - a.northing) * ca + (c.northing - a.northing) * ab) / perimeter;
    const ring = [a, b, c].map(p => ({
      x: p.easting + amount * (cx - p.easting),
      y: p.northing + amount * (cy - p.northing),
    }));
    const xs = ring.map(p => p.x), ys = ring.map(p => p.y);
    candidates.push({ index, ring, left: Math.min(...xs), right: Math.max(...xs), bottom: Math.min(...ys), top: Math.max(...ys) });
  }
  if (candidates.length < 2) return null;
  // Count projected neighbours before choosing the sweep. A narrow survey
  // strip can be thousands of faces long along either coordinate axis.
  function sweep(start: "left" | "bottom", end: "right" | "top") {
    const sorted = candidates.slice().sort((a, b) => a[start] - b[start]);
    let pairs = 0;
    for (const [i, face] of sorted.entries()) {
      let lo = i + 1, hi = sorted.length;
      while (lo < hi) {
        const mid = Math.floor((lo + hi) / 2);
        if ((sorted[mid]?.[start] ?? Infinity) < face[end]) lo = mid + 1;
        else hi = mid;
      }
      pairs += lo - i - 1;
    }
    return { sorted, pairs, start, end };
  }
  const x = sweep("left", "right"), y = sweep("bottom", "top");
  const { sorted, start, end } = x.pairs <= y.pairs ? x : y;
  const active = new Set<(typeof candidates)[number]>();
  for (const face of sorted) {
    for (const other of active) {
      if (other[end] <= face[start]) {
        active.delete(other);
        continue;
      }
      if (other.top <= face.bottom || face.top <= other.bottom || other.right <= face.left || face.right <= other.left) continue;
      if (convexIntersectionArea(face.ring, other.ring) <= 1e-12) continue;
      const first = Math.min(face.index, other.index), second = Math.max(face.index, other.index);
      const firstNumber = sourceFaceNumbers?.[first] ?? first + 1;
      const secondNumber = sourceFaceNumbers?.[second] ?? second + 1;
      return `faces ${firstNumber} and ${secondNumber} cover some of the same ground. This surface already has triangles that overlap. Check the source TIN and keep one set of triangles there.`;
    }
    active.add(face);
  }
  return null;
}

function distance(a: PlanPoint, b: PlanPoint): number {
  return Math.hypot(b.easting - a.easting, b.northing - a.northing);
}
