// SPDX-License-Identifier: Apache-2.0
import { aabbOfPoints, aabbOverlap, distance, growAabb, planarHull, type Convex, type P3 } from "./convex";

export interface Plane {
  readonly n: P3;
  readonly at: number;
}

export const dot = (a: P3, b: P3) => a.x * b.x + a.y * b.y + a.z * b.z;

/** Below this a piece cut off is only rounding, mm. */
const EPS_MM = 1e-6;

/** The faces of a convex piece, each moved out by `growMm`. A piece keeps one normal for two opposite faces. */
function planesOf(piece: Convex, growMm: number): Plane[] {
  return piece.normals.flatMap((n) => {
    let lo = Infinity, hi = -Infinity;
    for (const p of piece.points) {
      const d = dot(n, p);
      if (d < lo) lo = d;
      if (d > hi) hi = d;
    }
    return [{ n, at: hi + growMm }, { n: { x: -n.x, y: -n.y, z: -n.z }, at: growMm - lo }];
  });
}

/** The corners of a convex piece on each side of a plane. Null: nothing there. */
export function splitAt(points: readonly P3[], { n, at }: Plane): { readonly out: readonly P3[] | null; readonly kept: readonly P3[] | null } {
  const past = points.map((p) => dot(n, p) - at);
  if (past.every((d) => d <= EPS_MM)) return { out: null, kept: points };
  if (past.every((d) => d >= -EPS_MM)) return { out: points, kept: null };
  const [ax, ay, az] = [Math.abs(n.x), Math.abs(n.y), Math.abs(n.z)];
  const u = ax >= ay && ax >= az ? "y" : "x";
  const v = az > ax && az > ay ? "y" : "z";
  const cut: { x: number; y: number; point: P3 }[] = [];
  for (const [i, p] of points.entries()) {
    const dp = past[i] ?? 0;
    if (dp <= 0) continue;
    for (const [j, q] of points.entries()) {
      const dq = past[j] ?? 0;
      if (dq > 0) continue;
      const t = dp / (dp - dq);
      const point = { x: p.x + t * (q.x - p.x), y: p.y + t * (q.y - p.y), z: p.z + t * (q.z - p.z) };
      cut.push({ x: point[u], y: point[v], point });
    }
  }
  const rim = planarHull(cut).map(({ point }) => point);
  return { out: [...points.filter((_, i) => (past[i] ?? 0) > 0), ...rim], kept: [...points.filter((_, i) => (past[i] ?? 0) < 0), ...rim] };
}

/** How far a cast-in part stands out of its host, and where. */
export interface PastHost {
  /** The farthest any of it is from the host's solid, mm. */
  readonly mm: number;
  readonly at: P3;
  /** None of it is in the host. */
  readonly whollyOut: boolean;
}

/**
 * What of `part` stands more than `toleranceMm` outside `host`. The host is
 * all its pieces together, so a bar crossing from one lift or footing step to
 * the next is inside, and one in a hole or notch in it is not. Null: it all
 * stands in the host.
 */
export function pastHost(part: readonly Convex[], host: readonly Convex[], toleranceMm: number): PastHost | null {
  // A round host is drawn by corners on its curve, so its real side stands this much past them.
  // An unrelated curved piece must never expand a flat face elsewhere.
  const solids = host.map((piece) => {
    const grow = toleranceMm + (piece.facetMm ?? 0);
    return { box: growAabb(aabbOfPoints(piece.points), grow), planes: planesOf(piece, grow) };
  });
  let worst: { mm: number; at: P3 } | null = null;
  let inside = false;
  for (const { points } of part) {
    let left: (readonly P3[])[] = [points];
    for (const solid of solids) {
      if (!left.length) break;
      const next: (readonly P3[])[] = [];
      for (const bit of left) {
        if (!aabbOverlap(aabbOfPoints(bit), solid.box)) {
          next.push(bit);
          continue;
        }
        const outs: (readonly P3[])[] = [];
        let kept: readonly P3[] | null = bit;
        for (const plane of solid.planes) {
          if (!kept) break;
          const split = splitAt(kept, plane);
          if (split.out) outs.push(split.out);
          kept = split.kept;
        }
        // Nothing of it in this solid: keep it whole, not in the pieces the planes cut.
        if (!kept) next.push(bit);
        else {
          inside = true;
          next.push(...outs);
        }
      }
      left = next;
    }
    for (const bit of left) for (const at of bit) {
      const point = { points: [at], normals: [], edges: [] };
      let mm = Infinity;
      for (const piece of host) {
        if (worst && mm <= worst.mm) break;
        mm = Math.min(mm, distance(point, piece));
      }
      if (!worst || mm > worst.mm) worst = { mm, at };
    }
  }
  return worst && { ...worst, whollyOut: !inside };
}

/** A stretch of a line inside a host, from and to, mm along it. */
type Stretch = readonly [from: number, to: number];

/** Where the endless line through `a` and `b` is inside a host's solid, in order, touching pieces joined. */
export function stretchesIn(a: P3, b: P3, host: readonly Convex[]): Stretch[] {
  const length = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
  if (length <= EPS_MM) return [];
  const u = { x: (b.x - a.x) / length, y: (b.y - a.y) / length, z: (b.z - a.z) / length };
  const found: Stretch[] = [];
  for (const piece of host) {
    let from = -Infinity, to = Infinity;
    for (const { n, at } of planesOf(piece, 0)) {
      const rate = dot(n, u), room = at - dot(n, a);
      if (Math.abs(rate) < 1e-9) {
        if (room < 0) to = -Infinity;
      } else if (rate > 0) to = Math.min(to, room / rate);
      else from = Math.max(from, room / rate);
    }
    if (to - from > EPS_MM) found.push([from, to]);
  }
  const joined: Stretch[] = [];
  for (const next of found.sort((p, q) => p[0] - q[0])) {
    const last = joined.at(-1);
    if (last && next[0] <= last[1] + EPS_MM) joined[joined.length - 1] = [last[0], Math.max(last[1], next[1])];
    else joined.push(next);
  }
  return joined;
}
