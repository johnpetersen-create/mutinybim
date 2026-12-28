// SPDX-License-Identifier: Apache-2.0
import type { LinkedStraightBody } from "@permitzip/bim-kernel";

/**
 * One straight prism fitted to an occurrence's own vertices: its axis, and a
 * round or rectangular outside size. A pipe, a duct or a conduit in a linked
 * file is usually exactly that, and a few numbers carry it where its faces
 * would not fit. Anything else (a bend, a flange on the end, a cut end, an
 * oval) gives null, so its bounds stay all that is known of it.
 */
type V = readonly [number, number, number];
const dot = (a: V, b: V) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V, b: V): V => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: V): V => { const l = Math.hypot(...a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
/** How far a vertex may stand off the prism, mm. */
const FIT_MM = 0.5;
/** More corners than this, each counted on two faces, and it is no plain run. */
export const MAX_STRAIGHT_VERTICES = 4096;

/** The three square axes the points spread along (Jacobi on their covariance). */
function axesOf(points: readonly V[], mean: V): readonly V[] {
  const m = [[0, 0, 0], [0, 0, 0], [0, 0, 0]] as number[][], v = [[1, 0, 0], [0, 1, 0], [0, 0, 1]] as number[][];
  const at = (a: number[][], i: number, j: number) => a[i]?.[j] ?? 0;
  const put = (a: number[][], i: number, j: number, x: number) => { const row = a[i]; if (row) row[j] = x; };
  for (const p of points) for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) put(m, i, j, at(m, i, j) + ((p[i] ?? 0) - (mean[i] ?? 0)) * ((p[j] ?? 0) - (mean[j] ?? 0)) / points.length);
  for (let sweep = 0; sweep < 24; sweep++) for (const [p, q] of [[0, 1], [0, 2], [1, 2]] as const) {
    const off = at(m, p, q);
    if (Math.abs(off) < 1e-12) continue;
    const theta = (at(m, q, q) - at(m, p, p)) / (2 * off), t = (theta >= 0 ? 1 : -1) / (Math.abs(theta) + Math.hypot(theta, 1)), c = 1 / Math.hypot(t, 1), s = t * c;
    for (let k = 0; k < 3; k++) { const a = at(m, k, p), b = at(m, k, q); put(m, k, p, c * a - s * b); put(m, k, q, s * a + c * b); }
    for (let k = 0; k < 3; k++) { const a = at(m, p, k), b = at(m, q, k); put(m, p, k, c * a - s * b); put(m, q, k, s * a + c * b); }
    for (let k = 0; k < 3; k++) { const a = at(v, k, p), b = at(v, k, q); put(v, k, p, c * a - s * b); put(v, k, q, s * a + c * b); }
  }
  return [0, 1, 2].map((j) => unit([at(v, 0, j), at(v, 1, j), at(v, 2, j)]));
}

export function fitStraightBody(flat: ArrayLike<number>): LinkedStraightBody | null {
  if (flat.length < 24 || flat.length > MAX_STRAIGHT_VERTICES * 6) return null;
  // A mesh repeats a corner for each face it is on.
  const seen = new Map<string, V[]>(), points: V[] = [];
  for (let i = 0; i + 2 < flat.length; i += 3) {
    const p: V = [flat[i] ?? NaN, flat[i + 1] ?? NaN, flat[i + 2] ?? NaN];
    if (!p.every(Number.isFinite)) return null;
    const [x, y, z] = p.map((v) => Math.floor(v / FIT_MM)) as V & number[];
    let known = false;
    for (let a = -1; a <= 1 && !known; a++) for (let b = -1; b <= 1 && !known; b++) for (let c = -1; c <= 1 && !known; c++) known = seen.get(`${x + a},${y + b},${z + c}`)?.some((q) => Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]) < FIT_MM / 2) ?? false;
    if (known) continue;
    points.push(p);
    const key = `${x},${y},${z}`;
    seen.set(key, [...(seen.get(key) ?? []), p]);
  }
  if (points.length < 8) return null;
  const mean: V = [0, 1, 2].map((k) => points.reduce((s, p) => s + (p[k] ?? 0), 0) / points.length) as V & number[];
  const fits = axesOf(points, mean).flatMap((axis) => { const f = along(points, mean, axis); return f ? [f] : []; }).sort((a, b) => b.length - a.length);
  return fits[0]?.body ?? null;
}

/** Match projected vertices one to one. IFC does not guarantee either ring's
 * winding or starting corner. A taper, offset or twist must retain its bounds. */
function sameProfile(a: readonly Pt[], b: readonly Pt[]): boolean {
  if (a.length !== b.length) return false;
  const bins = new Map<string, Pt[]>();
  const cell = (v: number) => Math.floor(v / FIT_MM);
  for (const p of b) {
    const key = `${cell(p.x)},${cell(p.y)}`;
    const bin = bins.get(key) ?? [];
    bin.push(p);
    bins.set(key, bin);
  }
  for (const p of a) {
    let best = FIT_MM, match: Pt[] | undefined, index = -1;
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      const bin = bins.get(`${cell(p.x) + dx},${cell(p.y) + dy}`);
      if (!bin) continue;
      bin.forEach((q, i) => {
        const distance = Math.hypot(p.x - q.x, p.y - q.y);
        if (distance <= best) { best = distance; match = bin; index = i; }
      });
    }
    if (!match) return false;
    match.splice(index, 1);
  }
  return true;
}

function along(points: readonly V[], mean: V, axis: V): { readonly length: number; readonly body: LinkedStraightBody } | null {
  const rel = points.map((p): V => [p[0] - mean[0], p[1] - mean[1], p[2] - mean[2]]);
  const at = rel.map((p) => dot(p, axis)), low = Math.min(...at), high = Math.max(...at), length = high - low;
  // Square ends, each with the same corners: a prism.
  if (length < 1 || at.some((t) => t - low > FIT_MM && high - t > FIT_MM) || at.filter((t) => t - low <= FIT_MM).length * 2 !== at.length) return null;
  const e1 = unit(cross(axis, Math.abs(axis[2]) > 0.9 ? [1, 0, 0] : [0, 0, 1])), e2 = cross(axis, e1);
  const ring: Pt[] = [], opposite: Pt[] = [];
  rel.forEach((p, i) => ((at[i] ?? 0) - low <= FIT_MM ? ring : opposite).push({ x: dot(p, e1), y: dot(p, e2) }));
  if (!sameProfile(ring, opposite)) return null;
  const round = (v: number) => Math.round(v * 100) / 100;
  const place = (t: number, x: number, y: number): [number, number, number] => [0, 1, 2].map((k) => round((mean[k] ?? 0) + (axis[k] ?? 0) * t + (e1[k] ?? 0) * x + (e2[k] ?? 0) * y)) as [number, number, number];
  // Round: the outer corners all stand on one circle about the middle, close enough together to be one. A pipe's bore is a smaller ring inside it.
  const far = ring.map((p) => Math.hypot(p.x, p.y)), r = Math.max(...far);
  const outer = ring.filter((_, i) => r - (far[i] ?? 0) <= FIT_MM);
  const angles = outer.map((p) => Math.atan2(p.y, p.x)).sort((a, b) => a - b);
  const widest = angles.reduce((m, a, i) => Math.max(m, i === 0 ? a + 2 * Math.PI - (angles[angles.length - 1] ?? a) : a - (angles[i - 1] ?? a)), 0);
  if (outer.length >= 8 && widest <= Math.PI / 3.9) return { length, body: { from: place(low, 0, 0), to: place(high, 0, 0), shape: "round", widthMm: round(2 * r), heightMm: round(2 * r) } };
  // Rectangular: four outer corners, square to each other, longer than it is wide so its direction is plain.
  if (outer.length !== 4) return null;
  const corners = [...outer].sort((a, b) => Math.atan2(a.y, a.x) - Math.atan2(b.y, b.x)) as [Pt, Pt, Pt, Pt];
  const [a, b, c, d] = corners, u = { x: b.x - a.x, y: b.y - a.y }, w = { x: d.x - a.x, y: d.y - a.y }, W = Math.hypot(u.x, u.y), H = Math.hypot(w.x, w.y);
  if (W < 1 || H < 1 || Math.abs(u.x * w.x + u.y * w.y) > FIT_MM * Math.max(W, H) || Math.hypot(a.x + u.x + w.x - c.x, a.y + u.y + w.y - c.y) > FIT_MM || length < Math.max(W, H)) return null;
  const inside = ring.every((p) => { const x = ((p.x - a.x) * u.x + (p.y - a.y) * u.y) / W, y = ((p.x - a.x) * w.x + (p.y - a.y) * w.y) / H; return x > -FIT_MM && x < W + FIT_MM && y > -FIT_MM && y < H + FIT_MM; });
  if (!inside) return null;
  const side = [0, 1, 2].map((k) => Math.round(((e1[k] ?? 0) * u.x + (e2[k] ?? 0) * u.y) / W * 1e6) / 1e6) as [number, number, number];
  return { length, body: { from: place(low, (a.x + c.x) / 2, (a.y + c.y) / 2), to: place(high, (a.x + c.x) / 2, (a.y + c.y) / 2), shape: "rect", widthMm: round(W), heightMm: round(H), side } };
}
interface Pt { readonly x: number; readonly y: number }
