import type { Convex, P3 } from "@permitzip/bim-lint";

const { abs, min, max, hypot } = Math;
const INF = Number.POSITIVE_INFINITY;

/** The gap (mm) that rounding alone can open between two faces in one plane. Turning a part
 * moves each corner by a few units in the last place, so solids that touch can come out this
 * far apart. It grows with the site coordinates and stays under a nanometre at 100 km. */
export function slideRoundoff(solids: Iterable<Convex>, stroke: number): number {
  let size = abs(stroke);
  for (const s of solids) for (const p of s.points) size = max(size, abs(p.x), abs(p.y), abs(p.z));
  return 16 * Number.EPSILON * size;
}

/** Closed distance interval (mm from the start) in which translating a solid touches
 * another convex solid. Fixed orientation only: the projection on each separating
 * axis moves linearly. Intersect those intervals, including contact at either end.
 * A gap no wider than `slideRoundoff` counts as touching. All projections must touch
 * at the same travel distance, even when one drifts by less than that allowance.
 * `offMm` widens that allowance: then only a null answer proves anything.
 * The caller supplies valid convex solids and a unit translation direction. */
export function slideContactInterval(a: Convex, b: Convex, d: P3, stroke: number, offMm = 0): [number, number] | null {
  return slideContactBounds(a, b, d, stroke, offMm)?.span ?? null;
}

/** After an inexact turn, require overlap on every axis even when both bodies drift apart by the
 * rounding bound. The widened interval still limits how far we can prove clear. Compute both
 * intervals together so they use the same axes and a common travel distance. */
export function slideContactBounds(a: Convex, b: Convex, d: P3, stroke: number, offMm: number, heightOffMm?: number):
  { span: [number, number] | null; possible: [number, number] } | null {
  let lo = 0, hi = stroke;
  // The same interval with the rounding allowance. Only its absence proves the solids stay apart.
  let from = 0, to = stroke;
  const ap = a.points, bp = b.points;
  // Shift the common origin before projection (models can have large site coordinates).
  const origin = ap[0];
  if (!origin || !bp[0]) throw new RangeError("Slide contact requires two nonempty convex solids");
  const ox = origin.x, oy = origin.y, oz = origin.z;
  const rounding = slideRoundoff([a, b], stroke);
  const dx = d.x, dy = d.y, dz = d.z;
  const on = (nx: number, ny: number, nz: number): boolean => {
    const l = hypot(nx, ny, nz);
    if (l === 0) return true;
    const ax = nx / l, ay = ny / l, az = nz / l;
    // min and max as before (not <): NaN and −0 fold exactly as they always have.
    let amin = INF, amax = -INF;
    for (const p of ap) {
      const val = (p.x - ox) * ax + (p.y - oy) * ay + (p.z - oz) * az;
      amin = min(amin, val); amax = max(amax, val);
    }
    let bmin = INF, bmax = -INF;
    for (const p of bp) {
      const val = (p.x - ox) * ax + (p.y - oy) * ay + (p.z - oz) * az;
      bmin = min(bmin, val); bmax = max(bmax, val);
    }
    const v = dx * ax + dy * ay + dz * az;
    // An upright turn can shift a part sideways without changing its height. Do not hide a
    // genuine overlap with a high support behind the much larger horizontal error.
    const slack = rounding + (heightOffMm === undefined ? offMm : min(offMm, hypot(ax, ay) * offMm + abs(az) * heightOffMm));
    if (v === 0) {
      if (heightOffMm !== undefined && (amax - slack < bmin || bmax - slack < amin)) hi = -INF;
      return amax + slack >= bmin && bmax + slack >= amin;
    }
    // Measure along the direction of motion. Widen before division so even a tiny
    // nonzero speed can bound the contact interval without subtracting infinities.
    const speed = abs(v);
    const enter = v > 0 ? bmin - amax : amin - bmax;
    const leave = v > 0 ? bmax - amin : amax - bmin;
    const early = (enter - slack) / speed, late = (leave + slack) / speed;
    if (heightOffMm !== undefined) {
      lo = max(lo, (enter + slack) / speed);
      hi = min(hi, (leave - slack) / speed);
    } else {
      const widen = speed * stroke <= slack || slack / speed > 1e-6;
      lo = max(lo, widen ? early : enter / speed);
      hi = min(hi, widen ? late : leave / speed);
    }
    from = max(from, early);
    to = min(to, late);
    return from <= to;
  };
  for (const n of a.normals) if (!on(n.x, n.y, n.z)) return null;
  for (const n of b.normals) if (!on(n.x, n.y, n.z)) return null;
  for (const u of a.edges) {
    for (const v of b.edges) {
      if (!on(u.y * v.z - u.z * v.y, u.z * v.x - u.x * v.z, u.x * v.y - u.y * v.x)) return null;
    }
  }
  return { span: lo <= hi ? [lo, hi] : heightOffMm === undefined ? [from, to] : null, possible: [from, to] };
}
