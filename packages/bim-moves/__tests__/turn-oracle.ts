/**
 * A second answer to "when does a turning solid first touch a fixed one?", sharing no code with the shipped check.
 * Two separate convex solids first touch where a corner of one meets a face of the other, or where two edges cross.
 * As one solid turns, each of those events is a root of k0 + k1 cos t + k2 sin t, so every candidate angle has a
 * closed form. Keep the roots whose meeting point lies on both features and take the smallest.
 */
import type { Convex, P3 } from "@permitzip/bim-lint";

type V = readonly [number, number, number];
interface Face { readonly corners: readonly V[]; readonly normal: V }
export interface Solid { readonly corners: readonly V[]; readonly faces: readonly Face[]; readonly edges: readonly (readonly [V, V])[] }
/** Pose at travel t (radians): centre + across cos t + ahead sin t. */
interface Arc { readonly centre: V; readonly across: V; readonly ahead: V }

const add = (a: V, b: V, k = 1): V => [a[0] + k * b[0], a[1] + k * b[1], a[2] + k * b[2]];
const sub = (a: V, b: V): V => add(a, b, -1);
const dot = (a: V, b: V) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V, b: V): V => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const size = (a: V) => Math.hypot(...a);
const unit = (a: V): V => add([0, 0, 0], a, 1 / size(a));
const list = (p: P3): V => [p.x, p.y, p.z];
function nth<T>(items: readonly T[], i: number): T {
  const item = items[i];
  if (item === undefined) throw new RangeError(`no item ${i} of ${items.length}`);
  return item;
}
const onFace = (f: Face): V => nth(f.corners, 0);

/** Faces and edges of a box or prism from its two matching rings, about `origin`. */
export function solidOf(c: Convex, origin: P3): Solid {
  const n = c.points.length / 2;
  const corners = c.points.map(p => sub(list(p), list(origin)));
  const middle = corners.reduce((s, p) => add(s, p, 1 / corners.length), [0, 0, 0] as V);
  const ring = corners.slice(0, n).map((_, i) => i);
  const loops = [ring, ring.map(i => i + n), ...ring.map(i => [i, (i + 1) % n, (i + 1) % n + n, i + n])];
  const faces = loops.map((loop): Face => {
    const at = loop.map(i => nth(corners, i));
    const normal = unit(cross(sub(nth(at, 1), nth(at, 0)), sub(nth(at, 2), nth(at, 0))));
    return dot(normal, sub(nth(at, 0), middle)) > 0 ? { corners: at, normal } : { corners: at.reverse(), normal: add([0, 0, 0], normal, -1) };
  });
  const edges = ring.flatMap(i => ([[i, (i + 1) % n], [i + n, (i + 1) % n + n], [i, i + n]] as const).map(([a, b]) => [nth(corners, a), nth(corners, b)] as const));
  return { corners, faces, edges };
}

const arc = (x: V, axis: V): Arc => {
  const centre = add([0, 0, 0], axis, dot(axis, x));
  return { centre, across: sub(x, centre), ahead: cross(axis, x) };
};
const pose = (a: Arc, t: number) => add(add(a.centre, a.across, Math.cos(t)), a.ahead, Math.sin(t));
export function turned(s: Solid, axis: V, t: number): Solid {
  const spin = (x: V) => pose(arc(x, axis), t);
  return { corners: s.corners.map(spin), edges: s.edges.map(([a, b]) => [spin(a), spin(b)] as const),
    faces: s.faces.map(f => ({ corners: f.corners.map(spin), normal: spin(f.normal) })) };
}

/** How far a point of the face's plane lies inside the face's outline (negative outside). */
const insideBy = (f: Face, p: V) => Math.min(...f.corners.map((a, i) => dot(unit(cross(f.normal, sub(nth(f.corners, (i + 1) % f.corners.length), a))), sub(p, a))));
const depthIn = (s: Solid, p: V) => Math.min(...s.faces.map(f => -dot(f.normal, sub(p, onFace(f)))));

/** Do they already share a point, allowing `slack` mm either way? */
export function meet(a: Solid, b: Solid, slack: number): boolean {
  const pierces = (s: Solid, o: Solid) => s.edges.some(([p, q]) => o.faces.some(f => {
    const hp = dot(f.normal, sub(p, onFace(f))), hq = dot(f.normal, sub(q, onFace(f)));
    return Math.min(hp, hq) < -Math.max(0, -slack) && Math.max(hp, hq) > Math.max(0, -slack) && insideBy(f, add(p, sub(q, p), hp / (hp - hq))) >= -slack;
  }));
  return a.corners.some(p => depthIn(b, p) >= -slack) || b.corners.some(p => depthIn(a, p) >= -slack) || pierces(a, b) || pierces(b, a);
}

function roots(k0: number, k1: number, k2: number, slack: number, end: number): number[] {
  const r = Math.hypot(k1, k2);
  if (r < 1e-9 || Math.abs(k0) > r + slack) return [];
  const middle = Math.atan2(k2, k1), half = Math.acos(Math.max(-1, Math.min(1, -k0 / r)));
  return [middle - half, middle + half].flatMap(t => {
    const turns = Math.floor((t + 1e-12) / (2 * Math.PI));
    const first = Math.max(0, t - turns * 2 * Math.PI);
    return first <= end + 1e-12 ? [Math.min(first, end)] : [];
  });
}

/** Travel (radians) to the first touch of `a` turning about `axis` through the origin, or null if there is none up to `end`.
 * A positive `slack` also counts near misses by that many mm; a negative one drops touches that shallow. */
export function firstTouch(a: Solid, b: Solid, axis: V, end: number, slack: number): number | null {
  if (meet(a, b, slack)) return 0;
  let best = Infinity;
  const cornersOnFaces = (from: Solid, onto: Solid, spin: V) => {
    for (const p of from.corners) {
      const path = arc(p, spin);
      for (const f of onto.faces) {
        const { normal: n } = f;
        for (const t of roots(dot(n, path.centre) - dot(n, onFace(f)), dot(n, path.across), dot(n, path.ahead), slack, end))
          if (t < best && insideBy(f, pose(path, t)) >= -slack) best = t;
      }
    }
  };
  cornersOnFaces(a, b, axis);
  cornersOnFaces(b, a, add([0, 0, 0], axis, -1)); // Seen from the turning solid, the fixed one turns back.
  for (const [p, q] of a.edges) {
    const along = unit(sub(q, p)), dir = arc(along, axis), moment = arc(cross(p, along), axis), foot = arc(p, axis);
    for (const [r, s] of b.edges) {
      const e = unit(sub(s, r)), m = cross(r, e);
      // Two lines meet when each one's direction dotted with the other's moment sums to zero.
      for (const t of roots(dot(dir.centre, m) + dot(moment.centre, e), dot(dir.across, m) + dot(moment.across, e), dot(dir.ahead, m) + dot(moment.ahead, e), slack, end)) {
        if (t >= best) continue;
        const d = pose(dir, t), gap = sub(r, pose(foot, t)), c = dot(d, e), across = 1 - c * c;
        if (across < 1e-12) continue; // Parallel edges: a corner touches first or at the same time.
        const onA = (dot(gap, d) - c * dot(gap, e)) / across, onB = (c * dot(gap, d) - dot(gap, e)) / across;
        if (Math.min(onA, onB, size(sub(q, p)) - onA, size(sub(s, r)) - onB) >= -slack) best = t;
      }
    }
  }
  return best === Infinity ? null : best;
}

/** Exact gap between two solids that don't meet: every corner to every face and every edge to every edge. */
export function gapBetween(a: Solid, b: Solid): number {
  let best = Infinity;
  for (const [s, o] of [[a, b], [b, a]] as const) for (const p of s.corners) for (const f of o.faces) {
    const h = Math.abs(dot(f.normal, sub(p, onFace(f))));
    if (h < best && insideBy(f, p) >= 0) best = h;
  }
  const clamp = (x: number) => Math.max(0, Math.min(1, x));
  for (const [p, q] of a.edges) for (const [r, s] of b.edges) {
    const u = sub(q, p), v = sub(s, r), w = sub(p, r), uu = dot(u, u), uv = dot(u, v), vv = dot(v, v), uw = dot(u, w), vw = dot(v, w);
    const det = uu * vv - uv * uv;
    const i0 = det > 1e-12 * uu * vv ? clamp((uv * vw - vv * uw) / det) : 0;
    const j = clamp((uv * i0 + vw) / vv), i = clamp((uv * j - uw) / uu);
    best = Math.min(best, size(sub(add(p, u, i), add(r, v, j))));
  }
  return best;
}
