import type { Vec2 } from "@permitzip/bim-kernel";
import type { gradingSurfaceQuery } from "./surfaces";
import { vertex, clipValuedToTri, makePlanTri, splitValuedByTri, type ValuedPt } from "./tin-clip";

// Discard numerical slivers from coincident edges in body-local millimetres.
const LENGTH_EPS_MM = 1e-7;
const AREA_EPS_MM2 = 1e-6;
function area(poly: ValuedPt[]): number {
  if (poly.length < 3) return 0;
  const a = vertex(poly, 0);
  let twiceArea = 0;
  for (let i = 2; i < poly.length; i++) {
    const b = vertex(poly, i - 1), c = vertex(poly, i);
    twiceArea += (b.x - a.x) * (c.y - a.y) - (c.x - a.x) * (b.y - a.y);
  }
  return Math.abs(twiceArea) / 2;
}

export interface OverhangProbe {
  /** Actual angle envelope and a conservative affine lower envelope in body coordinates. */
  readonly actual: (x: number, y: number) => number;
  readonly lower: (x: number, y: number) => number;
}
interface EndMargin { readonly lower: number; readonly actual: number; readonly at: Vec2 | null }
interface FootprintReport { readonly rise: number; readonly front: EndMargin; readonly rear: EndMargin }

/** Require coverage to both bumpers. Breakover between axles uses the bilinear
 * support plane. For enabled ends, check clipped faces against each angle
 * envelope and retain a real strike witness (never turn a bound into a strike). */
export function footprintCoverage(
  terrain: NonNullable<ReturnType<typeof gradingSurfaceQuery>>,
  rear: Vec2, heading: number, length: number, edge: number, rearEnd: number, frontEnd: number,
  support: (p: Vec2) => number,
  ends: { readonly front?: OverhangProbe; readonly rear?: OverhangProbe } = {},
): FootprintReport | null | "ambiguous_surface" {
  const c = Math.cos(heading), s = Math.sin(heading);
  const local = (x: number, y: number) => ({
    x: (x - rear.x) * c + (y - rear.y) * s, y: (y - rear.y) * c - (x - rear.x) * s,
  });
  const world = (x: number, y: number) => ({ x: rear.x + x * c - y * s, y: rear.y + x * s + y * c });
  const corners = [-rearEnd, length + frontEnd].flatMap(x => [world(x, -edge), world(x, edge)]);
  const xs = corners.map(p => p.x), ys = corners.map(p => p.y);
  const faces = terrain.facesIn({ minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) });
  type Face = (typeof faces)[number];
  const triangle = (t: Face) => makePlanTri(local(t.ax, t.ay), local(t.bx, t.by), local(t.cx, t.cy));
  const height = (t: Face, p: Vec2) => t.az + (p.x - t.ax) * t.riseX + (p.y - t.ay) * t.riseY;
  let peak = 0;
  let front: EndMargin = { lower: Infinity, actual: Infinity, at: null };
  let rearMargin: EndMargin = { lower: Infinity, actual: Infinity, at: null };
  let incomplete = false;
  for (const [lo, hi] of [[0, length], [-rearEnd, 0], [length, length + frontEnd]] as const) {
    if (hi <= lo) continue;
    const rectangle: ValuedPt[] = [
      { x: lo, y: -edge, h: 0 }, { x: hi, y: -edge, h: 0 },
      { x: hi, y: edge, h: 0 }, { x: lo, y: edge, h: 0 },
    ];
    let covered = 0, correction = 0;
    for (const t of faces) {
      const tri = triangle(t);
      if (tri.maxX <= lo || tri.minX >= hi || tri.maxY <= -edge || tri.minY >= edge) continue;
      const clipped = clipValuedToTri(rectangle, tri, 0, LENGTH_EPS_MM);
      if (area(clipped) <= AREA_EPS_MM2) continue;
      // Count only the part not covered by an earlier face. Local grid
      // neighbors avoid fragmenting the entire footprint in file order.
      let unique = [clipped];
      for (const other of terrain.facesIn(t)) {
        if (other.order >= t.order) break;
        if (other.maxX <= t.minX || other.minX >= t.maxX || other.maxY <= t.minY || other.minY >= t.maxY) continue;
        const prior = triangle(other);
        const shared = clipValuedToTri(clipped, prior, 0, LENGTH_EPS_MM);
        if (area(shared) <= AREA_EPS_MM2) continue;
        // On the overlap, two planes agree iff they agree at the vertices.
        // Never infer a support or clearance from arbitrary face ordering.
        for (const v of shared) {
          const p = world(v.x, v.y);
          if (Math.abs(height(t, p) - height(other, p)) > 1e-6) return "ambiguous_surface";
        }
        unique = unique.flatMap(piece => splitValuedByTri(piece, prior, 0, LENGTH_EPS_MM).outside);
        if (!unique.length) break;
      }
      // Sum the disjoint areas with compensation to retain small gaps.
      for (const piece of unique) {
        const add = area(piece) - correction;
        const total = covered + add;
        correction = (total - covered) - add;
        covered = total;
      }
      if (lo !== 0) {
        const nose = lo === length;
        const probe = nose ? ends.front : ends.rear;
        if (probe) {
          let margin = nose ? front : rearMargin;
          // A linear lower envelope minus a TIN face is affine, so vertices
          // of the clipped face bound the whole positive-area polygon.
          for (const v of clipped) {
            const at = world(v.x, v.y), z = height(t, at);
            const lower = probe.lower(v.x, v.y) - z;
            const actual = probe.actual(v.x, v.y) - z;
            if (Number.isNaN(lower) || Number.isNaN(actual)) return null;
            margin = { lower: Math.min(margin.lower, lower),
              actual: Math.min(margin.actual, actual),
              at: actual < margin.actual ? at : margin.at };
          }
          if (nose) front = margin; else rearMargin = margin;
        }
        continue;
      }
      const rise = (x: number, y: number) => {
        const p = world(x, y);
        return height(t, p) - support(p);
      };
      // Plane minus bilinear support has no strict interior maximum.
      // Each boundary edge is quadratic and may peak between its ends.
      for (let i = 0; i < clipped.length; i++) {
        const a = vertex(clipped, i), b = vertex(clipped, (i + 1) % clipped.length);
        const start = rise(a.x, a.y), end = rise(b.x, b.y);
        const mid = rise((a.x + b.x) / 2, (a.y + b.y) / 2);
        peak = Math.max(peak, start, end);
        const q = 2 * (start + end - 2 * mid), linear = end - start - q;
        if (q < 0) {
          const u = -linear / (2 * q);
          if (u > 0 && u < 1) peak = Math.max(peak, start + u * (linear + q * u));
        }
      }
    }
    // The polygon cleanup merges vertices within LENGTH_EPS_MM. Bound the
    // corresponding area uncertainty by that distance around the perimeter.
    // A constant area threshold rejects complete, rotated survey meshes.
    const perimeter = 2 * (hi - lo + 2 * edge);
    if (!Number.isFinite(covered) || Math.abs((hi - lo) * 2 * edge - covered) > perimeter * LENGTH_EPS_MM) incomplete = true;
  }
  return !incomplete && Number.isFinite(peak) ? { rise: peak, front, rear: rearMargin } : null;
}

/** Existing breakover-only proof surface. Coverage extends through both bumpers. */
export function footprintRise(
  terrain: NonNullable<ReturnType<typeof gradingSurfaceQuery>>,
  rear: Vec2, heading: number, length: number, edge: number, rearEnd: number, frontEnd: number,
  support: (p: Vec2) => number,
): number | null | "ambiguous_surface" {
  const result = footprintCoverage(terrain, rear, heading, length, edge, rearEnd, frontEnd, support);
  return result === null || result === "ambiguous_surface" ? result : result.rise;
}
