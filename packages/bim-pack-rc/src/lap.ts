import { formatter, PROFILE_METRIC_MM, PROFILE_US_FEET_INCHES } from "@permitzip/bim-units";
import type { RunPoint, UnitSystem } from "@permitzip/bim-kernel";

/** Share the existing RC calculation and its numerical tolerance with both model checks. */
export const DEFAULT_LAP_MULTIPLIER = 40;

export function requiredLapMm(diameterMm: number, multiplierD = DEFAULT_LAP_MULTIPLIER): number {
  return Math.max(diameterMm * multiplierD, 300);
}

/** Numerical precision only. Do not silently waive detailing shortfalls. */
export const DETAIL_EPS_MM = 1e-6;

export function meetsLapLength(providedMm: number, requiredMm: number): boolean {
  return providedMm - requiredMm >= -DETAIL_EPS_MM;
}

// Preserve the shared 1e-6 mm decision tolerance in the displayed shortfall.
const detailLength = {
  metric: formatter("length", PROFILE_METRIC_MM, { precision: { kind: "decimals", digits: 6 }, trimZeros: true }),
  imperial: formatter("length", PROFILE_US_FEET_INCHES, { unit: "in", format: "inches_fraction", precision: { kind: "decimals", digits: 8 }, trimZeros: true }),
};

export function detailLengthText(mm: number, units: UnitSystem): string {
  return detailLength[units](mm / 1000);
}

/** A continuous straight leg after trimming bends to their tangents. */
export interface LapRun {
  readonly start: RunPoint;
  readonly end: RunPoint;
  readonly unit: RunPoint;
  readonly lengthMm: number;
}

const MAX_SEPARATION_MM = 150;

/** Project only the part of a that stays within the finite cylinder around b. */
function projectedLapMm(a: LapRun, b: LapRun): number {
  const dx = a.end.x - a.start.x, dy = a.end.y - a.start.y, dz = a.end.z - a.start.z;
  const x = a.start.x - b.start.x, y = a.start.y - b.start.y, z = a.start.z - b.start.z;
  const start = x * b.unit.x + y * b.unit.y + z * b.unit.z;
  const span = dx * b.unit.x + dy * b.unit.y + dz * b.unit.z;
  const lo = Math.max(0, Math.min(start, start + span));
  const hi = Math.min(b.lengthMm, Math.max(start, start + span));
  if (hi <= lo) return 0;

  // At fraction t of a, squared distance to the axis of b is
  // |(offset + t * direction) × b|² / |b|². Keep b unnormalised here
  // so a parallel pair at exactly the limit does not pick up a slope.
  const bx = b.end.x - b.start.x, by = b.end.y - b.start.y, bz = b.end.z - b.start.z;
  const ox = y * bz - z * by, oy = z * bx - x * bz, oz = x * by - y * bx;
  const vx = dy * bz - dz * by, vy = dz * bx - dx * bz, vz = dx * by - dy * bx;
  const limit = MAX_SEPARATION_MM ** 2 * (bx * bx + by * by + bz * bz);
  const c = ox * ox + oy * oy + oz * oz - limit;
  const speed2 = vx * vx + vy * vy + vz * vz;
  const rounding = 8 * Number.EPSILON * limit;
  if (speed2 === 0 && c <= rounding) return hi - lo;
  // Parallel diagonals can acquire a tiny transverse drift when the four
  // endpoints round independently. Only consider drift below the lap tolerance.
  const cap = DETAIL_EPS_MM * b.lengthMm;
  if (speed2 <= cap * cap) {
    // Both factors in each cross product are differences of rounded coordinates.
    // With unequal lengths, a large axial offset magnifies even a tiny error
    // in the short bar's direction. Include subtraction and product rounding.
    const error = (p: number, q: number) =>
      (Math.abs(p) + Math.abs(q) + 2 * Math.abs(p - q)) * (Number.EPSILON / 2);
    const transverseError = (p: RunPoint, q: RunPoint) => {
      const ex = error(p.x, q.x), ey = error(p.y, q.y), ez = error(p.z, q.z);
      return Math.hypot(
        ey * Math.abs(bz) + ez * Math.abs(by),
        ez * Math.abs(bx) + ex * Math.abs(bz),
        ex * Math.abs(by) + ey * Math.abs(bx),
      );
    };
    // Only the transverse uncertainty rotates the reference axis. An error
    // in the length of an axis-aligned bar cannot widen its cylinder.
    const axisError = transverseError(b.start, b.end) / b.lengthMm;
    const crossError = (p: RunPoint, q: RunPoint) => {
      const along = (p.x - q.x) * b.unit.x + (p.y - q.y) * b.unit.y + (p.z - q.z) * b.unit.z;
      return transverseError(p, q) + Math.abs(along) * axisError;
    };
    // Measure against the same paired endpoints used for the error bounds.
    // Subtracting the far end of a reversed bar first can lose the entire
    // tolerance to cancellation in the cross product.
    const near = span >= 0 ? b.start : b.end;
    const far = span >= 0 ? b.end : b.start;
    const first = crossError(a.start, near);
    const last = crossError(a.end, far);
    if (speed2 <= (first + last) ** 2) {
      const withinLimit = (p: RunPoint, q: RunPoint, errorBound: number) => {
        const u = p.x - q.x, v = p.y - q.y, w = p.z - q.z;
        const distance2 = (v * bz - w * by) ** 2 + (w * bx - u * bz) ** 2 + (u * by - v * bx) ** 2;
        const delta = Math.min(cap, errorBound);
        return distance2 - limit <= rounding + delta * (2 * Math.sqrt(limit) + delta);
      };
      if (withinLimit(a.start, near, first) && withinLimit(a.end, far, last)) return hi - lo;
    }
    if (speed2 === 0) return 0;
  }

  // Solve speed² t² + 2 dot t + c <= 0. A tangent point has zero length.
  const dot = ox * vx + oy * vy + oz * vz;
  const discriminant = dot * dot - speed2 * c;
  if (discriminant <= 0) return 0;
  // Obtain the second root from the product, avoiding subtraction of near-equals.
  const q = -dot - (dot < 0 ? -1 : 1) * Math.sqrt(discriminant);
  const p = start + span * (q / speed2);
  const r = start + span * (c / q);
  return Math.max(0, Math.min(hi, Math.max(p, r)) - Math.max(lo, Math.min(p, r)));
}

/** Either bar can declare the splice. Credit only what both projections support. */
export function straightLapMm(a: LapRun, b: LapRun): number {
  const cosine = a.unit.x * b.unit.x + a.unit.y * b.unit.y + a.unit.z * b.unit.z;
  if (Math.abs(cosine) < 0.9) return 0;
  const forward = projectedLapMm(a, b);
  return forward > 0 ? Math.min(forward, projectedLapMm(b, a)) : 0;
}
