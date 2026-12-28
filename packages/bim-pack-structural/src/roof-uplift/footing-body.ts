// SPDX-License-Identifier: Apache-2.0
import { clipPolygonToConvex, type Vec2 } from "@permitzip/bim-kernel";

/**
 * A footing of any outline, or several joined into one, as a rigid body on
 * soil that can push and not pull. Pure: pounds and feet, plan coordinates.
 *
 * The soil's pressure is a plane, q = u0 + u1·x + u2·y, cut off at nothing.
 * Over the part it presses, the load and its two moments are that part's
 * area, first and second moments times u. u is solved, the part cut again,
 * until it holds still. Where two outlines overlap the shared part is taken
 * off once, so neither its area nor its weight counts twice.
 */
export interface BodyPart {
  readonly id: string;
  /** World, ft. */
  readonly outline: readonly Vec2[];
  /** Concrete and the soil on it, lb/ft2. */
  readonly psf: number;
}
interface Piece { readonly part: string; readonly poly: readonly Vec2[]; readonly sign: 1 | -1; readonly psf: number }
export interface Body { readonly pieces: readonly Piece[]; readonly area: number; readonly centre: Vec2; readonly hull: readonly Vec2[]; /** Its weight and where that acts. */ readonly weight: number; readonly weightAt: Vec2; /** One part's own weight with its first moments. */ readonly weightOf: (part: string) => { readonly lb: number; readonly x: number; readonly y: number } }
/** Moments of an area: A, Sx = ∫x, Sy = ∫y, ∫xx, ∫xy, ∫yy. */
type Sums = readonly [number, number, number, number, number, number];

function sums(poly: readonly Vec2[]): Sums {
  const [o] = poly;
  let [a, sx, sy, xx, xy, yy] = [0, 0, 0, 0, 0, 0];
  if (o) for (let i = 1; i + 1 < poly.length; i++) {
    const b = poly[i] ?? o, c = poly[i + 1] ?? o, s = ((b.x - o.x) * (c.y - o.y) - (c.x - o.x) * (b.y - o.y)) / 2, X = o.x + b.x + c.x, Y = o.y + b.y + c.y;
    a += s; sx += (s * X) / 3; sy += (s * Y) / 3;
    xx += (s / 12) * (o.x ** 2 + b.x ** 2 + c.x ** 2 + X * X); yy += (s / 12) * (o.y ** 2 + b.y ** 2 + c.y ** 2 + Y * Y); xy += (s / 12) * (o.x * o.y + b.x * b.y + c.x * c.y + X * Y);
  }
  return [a, sx, sy, xx, xy, yy];
}
const total = (pieces: readonly { readonly poly: readonly Vec2[]; readonly sign: number }[]): Sums => pieces.reduce<Sums>((t, p) => { const s = sums(p.poly); return [t[0] + p.sign * s[0], t[1] + p.sign * s[1], t[2] + p.sign * s[2], t[3] + p.sign * s[3], t[4] + p.sign * s[4], t[5] + p.sign * s[5]]; }, [0, 0, 0, 0, 0, 0]);
const turned = (p: readonly Vec2[]): readonly Vec2[] => (sums(p)[0] < 0 ? [...p].reverse() : p);
const cross = (o: Vec2, a: Vec2, b: Vec2) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
const convex = (p: readonly Vec2[]) => p.every((v, i) => cross(v, p[(i + 1) % p.length] ?? v, p[(i + 2) % p.length] ?? v) >= -1e-9);
/** The part of a polygon where a + b·x + c·y is not under nothing. */
function cut(poly: readonly Vec2[], a: number, b: number, c: number): Vec2[] {
  const at = (p: Vec2) => a + b * p.x + c * p.y, out: Vec2[] = [];
  poly.forEach((p, i) => { const q = poly[(i + 1) % poly.length] ?? p, u = at(p), v = at(q); if (u >= 0) out.push(p); if (u >= 0 !== v >= 0) out.push({ x: p.x + ((q.x - p.x) * u) / (u - v), y: p.y + ((q.y - p.y) * u) / (u - v) }); });
  return out;
}
function hullOf(points: readonly Vec2[]): Vec2[] {
  const p = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  const half = (l: readonly Vec2[]) => { const h: Vec2[] = []; for (const v of l) { while (h.length > 1 && cross(h[h.length - 2] ?? v, h[h.length - 1] ?? v, v) <= 1e-12) h.pop(); h.push(v); } return h.slice(0, -1); };
  return [...half(p), ...half([...p].reverse())];
}

export function footingBody(parts: readonly BodyPart[]): Body | { readonly refused: string } {
  const list = parts.map((p) => ({ ...p, outline: turned(p.outline) })), pieces: Piece[] = list.map((p) => ({ part: p.id, poly: p.outline, sign: 1, psf: p.psf })), shared: (readonly Vec2[])[] = [];
  for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
    const a = list[i], b = list[j];
    if (!a || !b) continue;
    const [clip, other] = convex(a.outline) ? [a, b] : [b, a];
    // Two outlines with inside corners: their shared part is not cut here, so it must be nothing.
    if (!convex(clip.outline)) { const box = (p: readonly Vec2[]) => [Math.min(...p.map((v) => v.x)), Math.max(...p.map((v) => v.x)), Math.min(...p.map((v) => v.y)), Math.max(...p.map((v) => v.y))] as const, [m, n] = [box(a.outline), box(b.outline)]; if (m[0] < n[1] && n[0] < m[1] && m[2] < n[3] && n[2] < m[3]) return { refused: `${a.id} and ${b.id} both have inside corners, and what they share is not worked out` }; continue; }
    const both = clipPolygonToConvex(other.outline, clip.outline);
    if (both.length < 3 || Math.abs(sums(both)[0]) < 1e-6) continue;
    if (shared.some((s) => { const three = convex(s) ? clipPolygonToConvex(both, turned(s)) : both; return three.length > 2 && Math.abs(sums(three)[0]) > 1e-6; })) return { refused: "three footings share one place, and that is not worked out" };
    shared.push(both);
    pieces.push({ part: b.id, poly: turned(both), sign: -1, psf: Math.max(a.psf, b.psf) });
  }
  const [area, sx, sy] = total(pieces);
  if (!(area > 0)) return { refused: "it has no area" };
  const w = pieces.map((p) => { const s = sums(p.poly); return { part: p.part, s: s.map((v) => v * p.sign * p.psf) }; }), sum = (i: number, part?: string) => w.reduce((t, x) => t + (part === undefined || x.part === part ? x.s[i] ?? 0 : 0), 0), weight = sum(0);
  return { pieces, area, centre: { x: sx / area, y: sy / area }, hull: hullOf(list.flatMap((p) => p.outline)), weight, weightAt: weight > 0 ? { x: sum(1) / weight, y: sum(2) / weight } : { x: sx / area, y: sy / area }, weightOf: (part) => ({ lb: sum(0, part), x: sum(1, part), y: sum(2, part) }) };
}

export interface BodySoil {
  readonly max: number;
  /** Share of its plan the soil still presses. */
  readonly contact: number;
  /** How far the load is from the middle on the way to the edge it is nearest: 1 is on it, and past 1 it tips. */
  readonly out: number;
  readonly stands: boolean;
  /** The soil's push on one part (or all), lb, with its first moments, and over only the side of a line where a + b·x + c·y is not under nothing. */
  readonly under: (part?: string, side?: readonly [number, number, number]) => { readonly lb: number; readonly x: number; readonly y: number };
}
/** `load` down at `at`. Null when the cut part doesn't settle. */
export function bodySoil(body: Body, load: number, at: Vec2): BodySoil | null {
  const c = body.centre, out = Math.max(...body.hull.map((p, i) => { const q = body.hull[(i + 1) % body.hull.length] ?? p, l = Math.hypot(q.x - p.x, q.y - p.y) || 1, n = { x: (q.y - p.y) / l, y: -(q.x - p.x) / l }, far = n.x * (p.x - c.x) + n.y * (p.y - c.y); return far > 0 ? (n.x * (at.x - c.x) + n.y * (at.y - c.y)) / far : 0; }));
  const none: BodySoil = { max: Infinity, contact: 0, out, stands: false, under: () => ({ lb: 0, x: 0, y: 0 }) };
  if (!(load > 0) || out >= 1 - 2e-6) return none;
  let u: readonly [number, number, number] = [1, 0, 0];
  const parts = () => body.pieces.map((p) => ({ ...p, poly: cut(p.poly, u[0], u[1], u[2]) }));
  for (let turn = 0; turn < 400; turn++) {
    const [a, sx, sy, xx, xy, yy] = total(turn ? parts() : body.pieces), [fx, fy] = [load * at.x, load * at.y];
    const det = a * (xx * yy - xy * xy) - sx * (sx * yy - xy * sy) + sy * (sx * xy - xx * sy);
    if (!(Math.abs(det) > 1e-12)) return null;
    const next = [
      (load * (xx * yy - xy * xy) - sx * (fx * yy - xy * fy) + sy * (fx * xy - xx * fy)) / det,
      (a * (fx * yy - xy * fy) - load * (sx * yy - xy * sy) + sy * (sx * fy - fx * sy)) / det,
      (a * (xx * fy - fx * xy) - sx * (sx * fy - fx * sy) + load * (sx * xy - xx * sy)) / det,
    ] as const;
    const size = Math.abs(next[0]) + (Math.abs(next[1]) + Math.abs(next[2])) * (Math.abs(c.x) + Math.abs(c.y) + 1), moved = Math.max(...next.map((v, i) => Math.abs(v - (u[i] ?? 0))));
    const full = !turn && body.hull.every((p) => next[0] + next[1] * p.x + next[2] * p.y >= -1e-9 * size);
    u = turn && !full ? [(u[0] + next[0]) / 2, (u[1] + next[1]) / 2, (u[2] + next[2]) / 2] : next;
    if (!full && (!turn || moved > 1e-11 * size)) continue;
    const pressed = parts();
    return {
      max: Math.max(...body.hull.map((p) => u[0] + u[1] * p.x + u[2] * p.y)), contact: total(pressed)[0] / body.area, out, stands: true,
      under: (part, side) => {
        const [n, x, y, x2, x1y1, y2] = total(pressed.filter((p) => part === undefined || p.part === part).map((p) => (side ? { ...p, poly: cut(p.poly, side[0], side[1], side[2]) } : p)));
        return { lb: u[0] * n + u[1] * x + u[2] * y, x: u[0] * x + u[1] * x2 + u[2] * x1y1, y: u[0] * y + u[1] * x1y1 + u[2] * y2 };
      },
    };
  }
  return null;
}

/** A force on a body: lb, up positive, where it acts. */
export interface BodyForce { readonly x: number; readonly y: number; readonly up: number }
export interface SectionForces { /** Most that puts the top in tension, the bottom in tension (lb-ft over the whole cut), and the most shear, lb. */ readonly hog: number; readonly sag: number; readonly shear: number }
/** Every cut square to `dir`, taken across the whole body, by statics from one side of it. `couple` moves the load along `dir` (shear above its base), and is put on evenly along the body. */
export function bodySections(body: Body, soil: BodySoil, forces: readonly BodyForce[], dir: Vec2, weightFactor: number, couple = 0): SectionForces {
  const t = (p: Vec2) => p.x * dir.x + p.y * dir.y, [lo, hi] = [Math.min(...body.hull.map(t)), Math.max(...body.hull.map(t))], at = forces.map(t);
  const cuts = [...Array.from({ length: 199 }, (_, i) => lo + ((hi - lo) * (i + 1)) / 200), ...at.flatMap((x) => [x - 1e-6, x + 1e-6])].filter((s) => s > lo && s < hi);
  let [hog, sag, shear] = [0, 0, 0];
  for (const s of cuts) {
    const side = [s, -dir.x, -dir.y] as const, q = soil.under(undefined, side);
    let v = q.lb, m = q.lb * s - (q.x * dir.x + q.y * dir.y) + (couple * (s - lo)) / (hi - lo);
    for (const p of body.pieces) { const [a, x, y] = sums(cut(p.poly, ...side)), w = a * p.sign * p.psf * weightFactor; v -= w; m -= (a * s - (x * dir.x + y * dir.y)) * p.sign * p.psf * weightFactor; }
    forces.forEach((f, i) => { const x = at[i] ?? 0; if (x <= s) { v += f.up; m += f.up * (s - x); } });
    hog = Math.max(hog, -m); sag = Math.max(sag, m); shear = Math.max(shear, Math.abs(v));
  }
  return { hog, sag, shear };
}
/**
 * What the joint at `here` carries, whichever way it is bent: the parts on one `side` of it as a free body, with their
 * forces, weight and soil, and the horizontal push on each at its `lever` over the base. The soil's friction is shared
 * as its pressure is (`down` in all); the rest of the push crosses the joint at `half` the depth.
 */
export function jointForces(body: Body, soil: BodySoil, side: ReadonlySet<string>, forces: readonly (BodyForce & { readonly part: string })[], push: readonly { readonly part: string; readonly x: number; readonly y: number; readonly lever: number }[], here: Vec2, down: number, weightFactor: number, half: number): { readonly moment: number; readonly shear: number } {
  let [v, mx, my, hx, hy, felt] = [0, 0, 0, 0, 0, 0];
  const add = (lb: number, x: number, y: number) => { v += lb; mx += x - lb * here.x; my += y - lb * here.y; };
  for (const part of side) { const q = soil.under(part), w = body.weightOf(part); felt += q.lb; add(q.lb, q.x, q.y); add(-weightFactor * w.lb, -weightFactor * w.x, -weightFactor * w.y); }
  for (const f of forces) if (side.has(f.part)) add(f.up, f.up * f.x, f.up * f.y);
  for (const p of push) if (side.has(p.part)) { hx += p.x; hy += p.y; mx -= p.x * p.lever; my -= p.y * p.lever; }
  const all = push.reduce((t, p) => ({ x: t.x + p.x, y: t.y + p.y }), { x: 0, y: 0 }), across = Math.hypot(hx - (all.x * felt) / down, hy - (all.y * felt) / down);
  return { moment: Math.hypot(mx, my) + across * half, shear: Math.hypot(v, across) };
}
/** Where two outlines meet: the middle of what they share, or of the edge they touch along (within 1/2 in.); null when they don't. */
export function meetingPoint(a: readonly Vec2[], b: readonly Vec2[]): Vec2 | null {
  const [p, q] = [turned(a), turned(b)], [clip, other] = convex(p) ? [p, q] : [q, p], both = convex(clip) ? clipPolygonToConvex(other, clip) : [], [n, x, y] = sums(both);
  if (Math.abs(n) > 1e-6) return { x: x / n, y: y / n };
  let best: { readonly at: Vec2; readonly length: number } | null = null;
  p.forEach((s, i) => { const e = p[(i + 1) % p.length] ?? s, l = Math.hypot(e.x - s.x, e.y - s.y), d = { x: (e.x - s.x) / (l || 1), y: (e.y - s.y) / (l || 1) }; if (l < 1e-9) return;
    q.forEach((u, j) => { const v = q[(j + 1) % q.length] ?? u, off = (k: Vec2) => Math.abs((k.x - s.x) * d.y - (k.y - s.y) * d.x), on = (k: Vec2) => (k.x - s.x) * d.x + (k.y - s.y) * d.y; if (off(u) > 1 / 24 || off(v) > 1 / 24) return;
      const from = Math.max(0, Math.min(on(u), on(v))), to = Math.min(l, Math.max(on(u), on(v))); if (to - from > 1 / 12 && to - from > (best?.length ?? 0)) best = { length: to - from, at: { x: s.x + (d.x * (from + to)) / 2, y: s.y + (d.y * (from + to)) / 2 } }; }); });
  return (best as { readonly at: Vec2 } | null)?.at ?? null;
}
