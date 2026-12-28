// SPDX-License-Identifier: Apache-2.0
import { arcChord, type SweepChord } from "./math/swept-disk";
import { mix, segmentInterval3 } from "./polygon-clip3";
import { dot3, sub3 } from "./routing/geometry";
import type { RunPoint } from "./routing/types";

const clamp = (x: number) => Math.max(0, Math.min(1, x));
const cross = (a: RunPoint, b: RunPoint) => ({
  x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x,
});

/** Minimise the distance on two closed segments, including point and parallel cases. */
export function closestSegmentPair3(a: RunPoint, b: RunPoint, c: RunPoint, d: RunPoint) {
  const u = sub3(b, a), v = sub3(d, c), w = sub3(a, c);
  const uu = dot3(u, u), vv = dot3(v, v), uv = dot3(u, v), uw = dot3(u, w), vw = dot3(v, w);
  const n = cross(u, v), det = dot3(n, n);
  // Solve on infinite lines, clamp to A, then project onto B. When B clamps
  // to an endpoint the optimum on A is that endpoint's projection.
  let s = det > 0 ? clamp(dot3(cross(v, w), n) / det) : 0;
  const t = vv > 0 ? clamp((uv * s + vw) / vv) : 0;
  if (uu > 0 && (t === 0 || t === 1)) s = clamp((uv * t - uw) / uu);
  const first = mix(a, b, s), second = mix(c, d, t);
  const delta = sub3(first, second);
  return { first, second, s, t, distanceSquared: dot3(delta, delta) };
}

/** Find a pair of true centerline points closer than limitMm. A chord can
 * miss an outside overlap or invent an inside one. Its entire circular span
 * lies within one sagitta, so only ambiguous pairs need subdivision. */
export function sweepContact3(a: SweepChord, b: SweepChord, limitMm: number): { first: RunPoint; second: RunPoint; distanceSquared: number } | null {
  if (!(limitMm > 0)) return null;
  const hit = closestSegmentPair3(a.a, a.b, b.a, b.b);
  const error = a.sagittaMm + b.sagittaMm;
  if (hit.distanceSquared >= (limitMm + error) ** 2) return null;
  if (!a.arc && !b.arc) return hit;
  // Evaluate the candidate on the original arcs, never on a display chord.
  const first = a.arc ? a.arc.at(a.arc.lo + (a.arc.hi - a.arc.lo) * hit.s) : hit.first;
  const second = b.arc ? b.arc.at(b.arc.lo + (b.arc.hi - b.arc.lo) * hit.t) : hit.second;
  const delta = sub3(first, second);
  const distanceSquared = dot3(delta, delta);
  // Tighten the bound after a confirmed hit to report its local minimum
  // within a micrometre. Never round the original contact threshold.
  const candidate = distanceSquared < limitMm ** 2 ? { first, second, distanceSquared } : null;
  const betterThan = candidate ? Math.sqrt(distanceSquared) - 0.001 : limitMm;
  if (betterThan <= 0 || error < 1e-9) return candidate;

  // A bend only bows to one side. Project its maximum deviation onto the
  // separating axis to reject parallel layers without refining every span.
  if (hit.distanceSquared > 0) {
    const axis = sub3(hit.second, hit.first);
    const bulge = (chord: SweepChord, direction: number) => {
      const arc = chord.arc;
      if (!arc) return 0;
      const mid = arc.at((arc.lo + arc.hi) / 2);
      return Math.max(0, direction * dot3(axis, sub3(mid, mix(chord.a, chord.b, 0.5))));
    };
    if (hit.distanceSquared - bulge(a, 1) - bulge(b, -1) >= betterThan * Math.sqrt(hit.distanceSquared)) return candidate;
  }
  const splitA = a.sagittaMm >= b.sagittaMm;
  const arc = splitA ? a.arc : b.arc;
  if (!arc) return candidate;
  const mid = (arc.lo + arc.hi) / 2;
  if (mid === arc.lo || mid === arc.hi) return candidate;
  const test = (child: SweepChord, limit: number) => splitA ? sweepContact3(child, b, limit) : sweepContact3(a, child, limit);
  const left = test(arcChord(arc.at, arc.radiusMm, arc.lo, mid), betterThan);
  const right = test(arcChord(arc.at, arc.radiusMm, mid, arc.hi), left ? Math.sqrt(left.distanceSquared) - 0.001 : betterThan);
  return right ?? left ?? candidate;
}

/** Prepare a convex polygon for repeated segment queries. Corners wind
 * counterclockwise about the outward unit normal. The minimum lies over
 * the face interior, on an edge, or at a vertex. */
export function convexFaceDistance3(corners: readonly RunPoint[], normal: RunPoint) {
  const origin = corners[0];
  if (!origin || corners.length < 3) throw new RangeError("A face needs at least three corners");
  const edges = corners.map((p, i) => {
    const q = corners[(i + 1) % corners.length] ?? origin;
    const inward = cross(normal, sub3(q, p));
    return { p, q, normal: inward, constant: -dot3(inward, p) };
  });
  return (a: RunPoint, b: RunPoint, limitSquared = Infinity) => {
    const da = dot3(normal, sub3(a, origin)), db = dot3(normal, sub3(b, origin));
    const t = da === db ? 0.5 : clamp(da / (da - db));
    const lower = da * db <= 0 ? 0 : Math.min(da * da, db * db);
    if (lower >= limitSquared) return null;
    // If the nearest point on the infinite plane lies on the face, no
    // boundary can improve it. For parallel lines prefer the span midpoint.
    const span = segmentInterval3(a, b, edges);
    if (span && (da === db || (span[0] <= t && t <= span[1]))) {
      return { point: mix(a, b, da === db ? (span[0] + span[1]) / 2 : t), distanceSquared: lower };
    }
    let best: RunPoint | undefined;
    for (const { p, q } of edges) {
      const hit = closestSegmentPair3(a, b, p, q);
      if (hit.distanceSquared < limitSquared) {
        best = hit.first;
        limitSquared = hit.distanceSquared;
      }
    }
    return best ? { point: best, distanceSquared: limitSquared } : null;
  };
}
