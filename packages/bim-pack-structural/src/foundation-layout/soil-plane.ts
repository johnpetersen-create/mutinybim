// SPDX-License-Identifier: Apache-2.0
import type { SoilPressure } from "./footing-engine";

/**
 * Pressure under a rigid footing of any plain outline bent both ways, and the
 * settlement of stated layers under such pressures. Compression only: the
 * soil never pulls. Pure, in whatever length and force units the caller keeps.
 */

export interface PlanePoint { readonly x: number; readonly y: number }
/** Pressure `a + b x + c y` where that is positive, zero elsewhere. */
export interface SoilPlane extends SoilPressure { readonly a: number; readonly b: number; readonly c: number }

/** Area and its first and second moments about the origin. Signed, so a clip that folds back on itself still adds up. */
export interface AreaMoments { readonly a: number; readonly x: number; readonly y: number; readonly xx: number; readonly xy: number; readonly yy: number }
export function areaMoments(p: readonly PlanePoint[]): AreaMoments {
  let [a, x, y, xx, xy, yy] = [0, 0, 0, 0, 0, 0];
  p.forEach((q, i) => {
    const r = p[(i + 1) % p.length] ?? q, c = q.x * r.y - r.x * q.y;
    a += c / 2; x += (c * (q.x + r.x)) / 6; y += (c * (q.y + r.y)) / 6;
    xx += (c * (q.x * q.x + q.x * r.x + r.x * r.x)) / 12; yy += (c * (q.y * q.y + q.y * r.y + r.y * r.y)) / 12;
    xy += (c * (q.x * r.y + 2 * q.x * q.y + 2 * r.x * r.y + r.x * q.y)) / 24;
  });
  return a < 0 ? { a: -a, x: -x, y: -y, xx: -xx, xy: -xy, yy: -yy } : { a, x, y, xx, xy, yy };
}
/** The part of an outline where `a + b x + c y` is positive. */
export function positivePart(p: readonly PlanePoint[], a: number, b: number, c: number): PlanePoint[] {
  const out: PlanePoint[] = [], at = (q: PlanePoint) => a + b * q.x + c * q.y;
  p.forEach((q, i) => {
    const r = p[(i + 1) % p.length] ?? q, [f, g] = [at(q), at(r)];
    if (f >= 0) out.push(q);
    if ((f > 0 && g < 0) || (f < 0 && g > 0)) { const t = f / (f - g); out.push({ x: q.x + (r.x - q.x) * t, y: q.y + (r.y - q.y) * t }); }
  });
  return out;
}
/** The smallest convex shape round an outline, counter-clockwise. */
function hullOf(p: readonly PlanePoint[]): PlanePoint[] {
  const pts = [...p].sort((u, v) => u.x - v.x || u.y - v.y), turn = (o: PlanePoint, u: PlanePoint, v: PlanePoint) => (u.x - o.x) * (v.y - o.y) - (u.y - o.y) * (v.x - o.x);
  const half = (list: readonly PlanePoint[]) => { const h: PlanePoint[] = []; for (const v of list) { for (;;) { const [o, u] = [h[h.length - 2], h[h.length - 1]]; if (!o || !u || turn(o, u, v) > 0) break; h.pop(); } h.push(v); } return h.slice(0, -1); };
  return [...half(pts), ...half([...pts].reverse())];
}
/** How far inside each side of that shape a point is, and which way the side faces in; negative outside. */
const sidesOf = (p: readonly PlanePoint[]) => { const hull = hullOf(p); return hull.map((u, i) => { const v = hull[(i + 1) % hull.length] ?? u, l = Math.max(1e-300, Math.hypot(v.x - u.x, v.y - u.y)); return { u, nx: -(v.y - u.y) / l, ny: (v.x - u.x) / l }; }); };
const insideHull = (p: readonly PlanePoint[], q: PlanePoint): number => Math.min(...sidesOf(p).map((s) => (q.x - s.u.x) * s.nx + (q.y - s.u.y) * s.ny));
/** How many times over the moments could grow before the footing tips about an edge: the load rests at `at`, and the moments carry it off by `by`. */
export const tipFactor = (p: readonly PlanePoint[], at: PlanePoint, by: PlanePoint): number => Math.min(...sidesOf(p).map((s) => { const room = (at.x - s.u.x) * s.nx + (at.y - s.u.y) * s.ny, toward = -(by.x * s.nx + by.y * s.ny); return room <= 0 ? 0 : toward > 1e-12 ? room / toward : Infinity; }));
function solve3(m: readonly (readonly [number, number, number])[], r: readonly [number, number, number]): [number, number, number] | null {
  const [p, q, s] = m;
  if (!p || !q || !s) return null;
  const det = (a: readonly number[], b: readonly number[], c: readonly number[]) => (a[0] ?? 0) * ((b[1] ?? 0) * (c[2] ?? 0) - (b[2] ?? 0) * (c[1] ?? 0)) - (a[1] ?? 0) * ((b[0] ?? 0) * (c[2] ?? 0) - (b[2] ?? 0) * (c[0] ?? 0)) + (a[2] ?? 0) * ((b[0] ?? 0) * (c[1] ?? 0) - (b[1] ?? 0) * (c[0] ?? 0));
  const d = det(p, q, s);
  if (!(Math.abs(d) > 1e-14)) return null;
  const put = (i: number) => [p, q, s].map((row, k) => row.map((v, j) => (j === i ? r[k] ?? 0 : v)));
  const of = (i: number) => { const [u, v, w] = put(i); return u && v && w ? det(u, v, w) / d : 0; };
  return [of(0), of(1), of(2)];
}

/**
 * The plane under `load` with the moments `mx` (along x) and `my` (along y) about the origin. The pressures that balance
 * them are the least of a convex function, found by Newton's method with the step cut back until it gets lower; the balance
 * is then checked. Null when it can't be balanced to one part in a million. `stands` is false when the load is outside the
 * footing, where no push from the soil can hold it.
 */
export function planePressure(outline: readonly PlanePoint[], load: number, mx: number, my: number): SoilPlane | null {
  const falls: SoilPlane = { max: Infinity, min: 0, contact: 0, stands: false, a: 0, b: 0, c: 0 };
  if (!(load > 0)) return { ...falls, max: 0 };
  // About the middle and to a size of one, so the numbers are near one whatever the units.
  const whole = areaMoments(outline), [cx, cy] = [whole.x / whole.a, whole.y / whole.a], size = Math.sqrt(whole.a);
  if (!(size > 0)) return null;
  const p = outline.map((q) => ({ x: (q.x - cx) / size, y: (q.y - cy) / size })), want: [number, number, number] = [1, (mx / load - cx) / size, (my / load - cy) / size];
  if (insideHull(p, { x: want[1], y: want[2] }) < 1e-6) return falls;
  const rows = (m: AreaMoments) => [[m.a, m.x, m.y], [m.x, m.xx, m.xy], [m.y, m.xy, m.yy]] as const;
  const held = (v: readonly [number, number, number]) => {
    const m = areaMoments(positivePart(p, ...v)), r = rows(m), f = r.map((row) => row[0] * v[0] + row[1] * v[1] + row[2] * v[2]) as [number, number, number];
    // Half the pressure squared over the contact, less the work of the loads.
    return { r, f, area: m.a, energy: (f[0] * v[0] + f[1] * v[1] + f[2] * v[2]) / 2 - want[0] * v[0] - want[1] * v[1] - want[2] * v[2] };
  };
  let v = solve3(rows(areaMoments(p)), want);
  if (!v) return null;
  for (let i = 0; i < 200; i++) {
    const now = held(v), miss = want.map((w, k) => w - (now.f[k] ?? 0)) as [number, number, number];
    if (Math.max(...miss.map(Math.abs)) < 1e-9) break;
    const step = solve3(now.r, miss);
    if (!step) break;
    let k = 1;
    const to = (n: number): [number, number, number] => [(v?.[0] ?? 0) + n * step[0], (v?.[1] ?? 0) + n * step[1], (v?.[2] ?? 0) + n * step[2]];
    while (k > 1e-12 && !(held(to(k)).energy < now.energy)) k /= 2;
    if (k <= 1e-12) break;
    v = to(k);
  }
  const end = held(v);
  if (want.some((w, k) => Math.abs(w - (end.f[k] ?? 0)) > 1e-6)) return null;
  const q = load / whole.a, [b, c] = [(v[1] * q) / size, (v[2] * q) / size], a = v[0] * q - b * cx - c * cy;
  const at = outline.map((o) => a + b * o.x + c * o.y);
  return { max: Math.max(...at), min: Math.max(0, Math.min(...at)), contact: Math.min(1, end.area), stands: true, a, b, c };
}
export const rectangle = (lx: number, ly: number): PlanePoint[] => [{ x: -lx / 2, y: -ly / 2 }, { x: lx / 2, y: -ly / 2 }, { x: lx / 2, y: ly / 2 }, { x: -lx / 2, y: ly / 2 }];

/** The part of a footing past a section line through `on`, outward along `out` (a unit vector): what bends and shears it there. */
export function beyond(outline: readonly PlanePoint[], on: PlanePoint, out: PlanePoint): { readonly area: number; /** Its area times how far past the line its middle is. */ readonly turn: number; /** The section's length: where the line crosses the outline. */ readonly length: number; readonly part: readonly PlanePoint[] } {
  const part = positivePart(outline, -(on.x * out.x + on.y * out.y), out.x, out.y), m = areaMoments(part), far = m.x * out.x + m.y * out.y - m.a * (on.x * out.x + on.y * out.y);
  return { area: m.a, turn: far, length: chord(outline, on, { x: -out.y, y: out.x }).reduce((n, [a, b]) => n + b - a, 0), part };
}
/** Where a line runs inside an outline, as distances along it. */
export function chord(outline: readonly PlanePoint[], on: PlanePoint, along: PlanePoint): readonly (readonly [number, number])[] {
  const side = (q: PlanePoint) => (q.x - on.x) * -along.y + (q.y - on.y) * along.x, at = (q: PlanePoint) => (q.x - on.x) * along.x + (q.y - on.y) * along.y, hits: number[] = [];
  outline.forEach((q, i) => { const r = outline[(i + 1) % outline.length] ?? q, [f, g] = [side(q), side(r)]; if (f >= 0 !== g >= 0) hits.push(at(q) + ((at(r) - at(q)) * f) / (f - g)); });
  hits.sort((x, y) => x - y);
  return hits.flatMap((x, i) => { const y = hits[i + 1]; return i % 2 === 0 && y !== undefined ? [[x, y] as const] : []; });
}
export const within = (outline: readonly PlanePoint[], q: PlanePoint): boolean => chord(outline, q, { x: 1, y: 0 }).some(([a, b]) => a <= 0 && b >= 0);

/* ---------- stress down in the soil ---------- */
/** A footing's pressure on the soil, in feet and psf, its outline and the plane in the same plan coordinates. */
export interface PressedArea { readonly outline: readonly PlanePoint[]; readonly plane: { readonly a: number; readonly b: number; readonly c: number }; /** Elevation of its underside, ft. */ readonly bottomFt: number }
/**
 * Vertical stress at a point `downFt` elevation, by Boussinesq's point load (3 Q z^3 / 2 pi R^5) added up over the pressed
 * area in cells no more than a third of the distance to the point. An elastic half-space: layers of very different
 * stiffness spread load otherwise.
 */
export function stressAt(areas: readonly PressedArea[], at: PlanePoint, elevationFt: number): number {
  let sum = 0;
  for (const s of areas) {
    const z = s.bottomFt - elevationFt;
    if (!(z > 0)) continue;
    const add = (x0: number, y0: number, w: number, h: number, depth: number) => {
      const [cx, cy] = [x0 + w / 2, y0 + h / 2], r = Math.hypot(cx - at.x, cy - at.y, z);
      if (depth < 9 && Math.max(w, h) > r / 3) {
        if (w > 2 * h) { add(x0, y0, w / 2, h, depth + 1); add(x0 + w / 2, y0, w / 2, h, depth + 1); return; }
        if (h > 2 * w) { add(x0, y0, w, h / 2, depth + 1); add(x0, y0 + h / 2, w, h / 2, depth + 1); return; }
        for (const i of [0, 1]) for (const j of [0, 1]) add(x0 + (i * w) / 2, y0 + (j * h) / 2, w / 2, h / 2, depth + 1);
        return;
      }
      // The load in the cell, and where it is centered, exactly: the outline and the edge of contact both cut it.
      const cell = [{ x: x0, y: y0 }, { x: x0 + w, y: y0 }, { x: x0 + w, y: y0 + h }, { x: x0, y: y0 + h }];
      const sides: readonly (readonly [number, number, number])[] = [[-x0, 1, 0], [x0 + w, -1, 0], [-y0, 0, 1], [y0 + h, 0, -1]];
      const cut = positivePart(sides.reduce<readonly PlanePoint[]>((p, k) => positivePart(p, ...k), s.outline.length ? s.outline : cell), s.plane.a, s.plane.b, s.plane.c);
      if (cut.length < 3) return;
      const m = areaMoments(cut), { a, b, c } = s.plane, q = a * m.a + b * m.x + c * m.y;
      if (!(q > 0)) return;
      const [px, py] = [(a * m.x + b * m.xx + c * m.xy) / q, (a * m.y + b * m.xy + c * m.yy) / q];
      sum += (3 * q * z ** 3) / (2 * Math.PI * Math.hypot(px - at.x, py - at.y, z) ** 5);
    };
    const xs = s.outline.map((q) => q.x), ys = s.outline.map((q) => q.y), [x0, y0] = [Math.min(...xs), Math.min(...ys)];
    add(x0, y0, Math.max(...xs) - x0, Math.max(...ys) - y0, 0);
  }
  return sum;
}
