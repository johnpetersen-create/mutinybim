// SPDX-License-Identifier: Apache-2.0
import { areaConvexPieces, clipPolygonToConvex, signedPolygonArea, type Vec2 } from "@permitzip/bim-kernel";

/** Plan shapes a strip footing takes where it isn't a plain rectangle: ends cut to another footing's edge, and curved strips. */

export const sub = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x - b.x, y: a.y - b.y });
export const dot = (a: Vec2, b: Vec2): number => a.x * b.x + a.y * b.y;
export const cross = (a: Vec2, b: Vec2): number => a.x * b.y - a.y * b.x;
export const along = (p: Vec2, d: Vec2, t: number): Vec2 => ({ x: p.x + d.x * t, y: p.y + d.y * t });
export const areaOf = (p: readonly Vec2[]): number => Math.abs(signedPolygonArea(p));
/** Counter-clockwise, as the clip needs: right side out, left side back. */
export const band = (a: Vec2, d: Vec2, t0: number, t1: number, half: number): Vec2[] => {
  const n = { x: -d.y, y: d.x };
  return [along(along(a, d, t0), n, -half), along(along(a, d, t1), n, -half), along(along(a, d, t1), n, half), along(along(a, d, t0), n, half)];
};
export const rect = (c: Vec2, w: number, h: number, deg: number): Vec2[] => { const r = (deg * Math.PI) / 180; const d = { x: Math.cos(r), y: Math.sin(r) }; return band(c, d, -w / 2, w / 2, h / 2); };

/** The plan area two outlines share, either of them concave. */
export function sharedArea(a: readonly Vec2[], b: readonly Vec2[], less: readonly (readonly Vec2[])[] = []): number {
  const box = (p: readonly Vec2[]) => [Math.min(...p.map((q) => q.x)), Math.max(...p.map((q) => q.x)), Math.min(...p.map((q) => q.y)), Math.max(...p.map((q) => q.y))] as const;
  const [ax0, ax1, ay0, ay1] = box(a), [bx0, bx1, by0, by1] = box(b);
  if (ax0 >= bx1 || bx0 >= ax1 || ay0 >= by1 || by0 >= ay1) return 0;
  let sum = 0;
  for (const p of areaConvexPieces(a)) for (const q of areaConvexPieces(b)) {
    const both = clipPolygonToConvex(p, q);
    if (both.length < 3 || areaOf(both) < 1e-3) continue;
    sum += less.length ? areaConvexPieces(both, less).reduce((n, x) => n + areaOf(x), 0) : areaOf(both);
  }
  return sum;
}

/** Where a strip's two sides first meet another footing's edge, seen from the strip's middle, with the edge's own corners between them. Right side first at its end, left side first at its start, so the pieces chain into a counter-clockwise ring. Null when a side misses the edge. */
export function endAgainst(a: Vec2, d: Vec2, len: number, half: number, end: 0 | 1, edge: readonly Vec2[]): { readonly points: readonly Vec2[]; readonly t: number } | null {
  const n = { x: -d.y, y: d.x };
  const meet = (lat: number): { readonly t: number; readonly at: number } | null => {
    const o = along(a, n, lat);
    let best: { t: number; at: number } | null = null;
    edge.forEach((p, i) => {
      const q = edge[i + 1];
      if (!q) return;
      const e = sub(q, p), c = cross(d, e);
      if (Math.abs(c) < 1e-9) return;
      const t = cross(sub(p, o), e) / c, s = cross(sub(p, o), d) / c;
      if (s < -1e-9 || s > 1 + 1e-9 || (end === 1 ? t < len / 2 : t > len / 2)) return;
      if (!best || (end === 1 ? t < best.t : t > best.t)) best = { t, at: i + s };
    });
    return best;
  };
  const right = meet(-half), left = meet(half), mid = meet(0);
  if (!right || !left || !mid) return null;
  const [from, to] = end === 1 ? [right, left] : [left, right];
  const [p0, p1] = end === 1 ? [along(along(a, d, right.t), n, -half), along(along(a, d, left.t), n, half)] : [along(along(a, d, left.t), n, half), along(along(a, d, right.t), n, -half)];
  const far = (p: Vec2) => Math.hypot(p.x - p0.x, p.y - p0.y) > 0.5 && Math.hypot(p.x - p1.x, p.y - p1.y) > 0.5;
  const between = edge.filter((p, i) => i > Math.min(from.at, to.at) && i < Math.max(from.at, to.at) && far(p));
  return { points: [p0, ...(from.at <= to.at ? between : between.reverse()), p1], t: mid.t };
}

/** A circular arc as a wall is drawn: from `a0`, turning `sweep` radians (positive counter-clockwise). */
export interface WallArc { readonly center: Vec2; readonly radiusMm: number; readonly a0: number; readonly sweep: number }
export const arcPoint = (arc: WallArc, u: number, radius = arc.radiusMm): Vec2 => { const a = arc.a0 + arc.sweep * u; return { x: arc.center.x + radius * Math.cos(a), y: arc.center.y + radius * Math.sin(a) }; };
/** Its direction of travel at `u`. */
export const arcHeading = (arc: WallArc, u: number): Vec2 => { const a = arc.a0 + arc.sweep * u, s = Math.sign(arc.sweep); return { x: -Math.sin(a) * s, y: Math.cos(a) * s }; };
/** The arc's length on its center line. */
export const arcLength = (arc: WallArc): number => arc.radiusMm * Math.abs(arc.sweep);
/** An edge of a curved strip in straight pieces, each at most 1 mm off the true curve (coarser only past 80 pieces). */
export function arcEdge(arc: WallArc, u0: number, u1: number, radius: number): Vec2[] {
  const n = Math.min(80, Math.max(2, Math.ceil((Math.abs(arc.sweep) * (u1 - u0)) / (2 * Math.acos(Math.max(0, 1 - 1 / arc.radiusMm))))));
  return Array.from({ length: n + 1 }, (_, i) => arcPoint(arc, u0 + ((u1 - u0) * i) / n, radius));
}
/** Part of an open run of points on the kept side of a line: dot(p - on, keep) >= 0. */
export function keepSide(points: readonly Vec2[], on: Vec2, keep: Vec2): Vec2[] {
  const out: Vec2[] = [];
  points.forEach((p, i) => {
    const f = dot(sub(p, on), keep), q = points[i + 1];
    if (f >= 0) out.push(p);
    if (!q) return;
    const g = dot(sub(q, on), keep);
    if ((f >= 0) !== (g >= 0)) out.push(along(p, sub(q, p), f / (f - g)));
  });
  return out.filter((p, i) => { const b = out[i - 1]; return !b || Math.hypot(p.x - b.x, p.y - b.y) > 0.5; });
}
