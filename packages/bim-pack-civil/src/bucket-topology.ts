// SPDX-License-Identifier: Apache-2.0
import type { TinFace } from "./surfaces";
import { degenerateFace, leftOf, type PlanPt } from "./tin-clip";

interface BucketInterior {
  readonly halfWidth: number;
  readonly halfLength: number;
}

/** Bucket-relative coordinates. Test the two rectangle axes and the edge normal.
 * Touching the rim is fine, but a boundary through the open bite means the
 * number of layers of ground changes there, even if a gap and overlap cancel. */
function crossesInterior(a: PlanPt, b: PlanPt, { halfWidth: w, halfLength: l }: BucketInterior) {
  if (Math.min(a.x, b.x) >= w || Math.max(a.x, b.x) <= -w ||
      Math.min(a.y, b.y) >= l || Math.max(a.y, b.y) <= -l) return false;
  return Math.abs(leftOf({ x: 0, y: 0 }, a, b)) < w * Math.abs(b.y - a.y) + l * Math.abs(b.x - a.x);
}

// The area and volume totals alone cannot detect a missing sliver. Check
// incidence in index space and verify the stored coordinates retain winding.
export function intactBucketMesh(before: readonly TinFace[], after: readonly TinFace[], points: readonly PlanPt[], interior?: BucketInterior) {
  const n = points.length;
  function perimeter(faces: readonly TinFace[]) {
    const seen = new Map<number, number>();
    function edge(a: number, b: number) {
      const key = Math.min(a, b) * n + Math.max(a, b);
      const prior = seen.get(key), direction = a < b ? 1 : -1;
      if (prior !== undefined && prior !== -direction) return false;
      seen.set(key, prior === undefined ? direction : 0);
      return true;
    }
    for (const { a, b, c } of faces) {
      const u = points[a], v = points[b], w = points[c];
      if (!u || !v || !w) return null;
      const d = leftOf(w, u, v);
      if (!Number.isFinite(d) || degenerateFace(u, v, w, d)) return null;
      const [j, k] = d < 0 ? [c, b] : [b, c];
      if (!edge(a, j) || !edge(j, k) || !edge(k, a)) return null;
    }
    const open = new Set<number>();
    for (const [key, count] of seen) if (count) open.add(key);
    return open;
  }
  const original = perimeter(before), result = perimeter(after);
  if (!original || !result) return false;
  for (const key of original) {
    const a = Math.floor(key / n), b = key % n;
    const start = points[a], end = points[b];
    if (!start || !end || (interior && crossesInterior(start, end, interior))) return false;
    if (result.delete(key)) continue;
    // A footprint flush with a survey boundary may divide that edge.
    // Require a continuous chain between its old endpoints on that segment.
    const length = Math.hypot(end.x - start.x, end.y - start.y);
    let current = a, distance = 0;
    while (current !== b) {
      const previous = current;
      for (const next of result) {
        const i = Math.floor(next / n), j = next % n;
        if (i !== current && j !== current) continue;
        const index = i === current ? j : i, p = points[index];
        if (!p || Math.abs(leftOf(p, start, end)) > length * 1e-5) continue;
        const t = ((p.x - start.x) * (end.x - start.x) + (p.y - start.y) * (end.y - start.y)) / length;
        if (t <= distance || t > length + 1e-5) continue;
        distance = t;
        current = index;
        result.delete(next);
        break;
      }
      if (current === previous) return false;
    }
  }
  return result.size === 0;
}
