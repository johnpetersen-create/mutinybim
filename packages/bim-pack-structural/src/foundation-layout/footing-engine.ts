// SPDX-License-Identifier: Apache-2.0
import { planePressure, rectangle } from "./soil-plane";

/**
 * Statics and strength of a footing, in pounds, inches and psi: soil pressure
 * under a rigid footing with a moment, plain concrete strength, punching with
 * a moment, a strip on soil springs, a pad under a line of columns, and the
 * compression of stated soil layers. Pure: no model, no default soil value.
 */

/** Pressure under a rigid rectangle, linear and compression only, bent about one axis. */
export interface SoilPressure { readonly max: number; readonly min: number; /** Of the length bent over. */ readonly contact: number; /** Null: it can't stand, the load is off the footing. */ readonly stands: boolean }
export function rigidPressure(load: number, moment: number, length: number, width: number): SoilPressure {
  const m = Math.abs(moment), area = length * width;
  if (load <= 0) return { max: 0, min: 0, contact: 0, stands: false };
  const e = m / load;
  if (e <= length / 6 + 1e-12) return { max: (load / area) * (1 + (6 * e) / length), min: (load / area) * (1 - (6 * e) / length), contact: 1, stands: true };
  const from = length / 2 - e;
  if (from <= length * 1e-6) return { max: Infinity, min: 0, contact: 0, stands: false };
  return { max: (2 * load) / (3 * width * from), min: 0, contact: (3 * from) / length, stands: true };
}
/** Bent both ways. In full contact by the closed form; with a corner lifted, by balancing the pressed part (planePressure). Null when that can't be balanced. */
export function rigidPressureTwoWay(load: number, mx: number, my: number, lx: number, ly: number): SoilPressure | null {
  if (load <= 0) return { max: 0, min: 0, contact: 0, stands: false };
  const kx = (6 * Math.abs(mx)) / (load * lx), ky = (6 * Math.abs(my)) / (load * ly);
  if (kx + ky > 1 + 1e-9) return kx < 1e-9 ? rigidPressure(load, my, ly, lx) : ky < 1e-9 ? rigidPressure(load, mx, lx, ly) : planePressure(rectangle(lx, ly), load, Math.abs(mx), Math.abs(my));
  const q = load / (lx * ly);
  return { max: q * (1 + kx + ky), min: q * (1 - kx - ky), contact: 1, stands: true };
}

/**
 * The same, bent both ways with part of it lifted. The pressure is a plane
 * cut off at nothing, u0 + u1·x + u2·y. Over the part it presses, the load and
 * its two moments are that part's area, first and second moments times u, so
 * u is solved, the part cut again, and so on until it holds still. Null only
 * when it does not settle.
 */
export function rigidPressureLifted(load: number, mx: number, my: number, lx: number, ly: number): SoilPressure | null {
  const simple = rigidPressureTwoWay(load, mx, my, lx, ly);
  if (simple) return simple;
  // Worked in shares of its sides and of load over area. The load's place: 0.5 is the edge.
  const ex = Math.abs(mx) / (load * lx), ey = Math.abs(my) / (load * ly);
  if (ex >= 0.5 - 1e-6 || ey >= 0.5 - 1e-6) return { max: Infinity, min: 0, contact: 0, stands: false };
  const full = [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]] as const;
  let u: readonly [number, number, number] = [1, 12 * ex, 12 * ey];
  const at = (p: readonly [number, number]) => u[0] + u[1] * p[0] + u[2] * p[1];
  for (let turn = 0; turn < 200; turn++) {
    const part: (readonly [number, number])[] = [];
    for (let i = 0; i < 4; i++) {
      const p = full[i] ?? full[0], q = full[(i + 1) % 4] ?? full[0], a = at(p), b = at(q);
      if (a >= 0) part.push(p);
      if (a >= 0 !== b >= 0) part.push([p[0] + ((q[0] - p[0]) * a) / (a - b), p[1] + ((q[1] - p[1]) * a) / (a - b)]);
    }
    let [area, sx, sy, xx, xy, yy] = [0, 0, 0, 0, 0, 0];
    for (let i = 1; i + 1 < part.length; i++) {
      const [a, b, c] = [part[0] ?? full[0], part[i] ?? full[0], part[i + 1] ?? full[0]];
      const s = ((b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])) / 2, X = a[0] + b[0] + c[0], Y = a[1] + b[1] + c[1];
      area += s; sx += (s * X) / 3; sy += (s * Y) / 3;
      xx += (s / 12) * (a[0] ** 2 + b[0] ** 2 + c[0] ** 2 + X * X); yy += (s / 12) * (a[1] ** 2 + b[1] ** 2 + c[1] ** 2 + Y * Y); xy += (s / 12) * (a[0] * a[1] + b[0] * b[1] + c[0] * c[1] + X * Y);
    }
    const [c0, c1, c2] = [xx * yy - xy * xy, sy * xy - sx * yy, sx * xy - sy * xx], det = area * c0 + sx * c1 + sy * c2;
    if (!(Math.abs(det) > 1e-18)) return null;
    const next = [(c0 + c1 * ex + c2 * ey) / det, (c1 + (area * yy - sy * sy) * ex + (sx * sy - area * xy) * ey) / det, (c2 + (sx * sy - area * xy) * ex + (area * xx - sx * sx) * ey) / det] as const;
    const moved = Math.max(...next.map((v, i) => Math.abs(v - (u[i] ?? 0))));
    u = [(u[0] + next[0]) / 2, (u[1] + next[1]) / 2, (u[2] + next[2]) / 2];
    if (moved < 1e-9 * Math.max(1, Math.abs(u[1]), Math.abs(u[2]))) return { max: (load / (lx * ly)) * Math.max(...full.map(at)), min: 0, contact: area, stands: true };
  }
  return null;
}

/* ---------- plain concrete, ACI 318-19 Chapter 14 ---------- */
export const PLAIN_PHI = 0.6;
const root = (fc: number) => Math.sqrt(fc);
/** Cast against soil, 2 in less than the thickness specified (14.5.1.7). */
export const plainDepth = (thicknessIn: number): number => thicknessIn - 2;
/** 14.5.2.1, in lb-in over a width of `b`. */
export const plainMoment = (b: number, h: number, fc: number, lambda = 1): number => PLAIN_PHI * Math.min(5 * lambda * root(fc), 0.85 * fc) * ((b * h * h) / 6);
/** 14.5.5.1 (a). */
export const plainShear = (b: number, h: number, fc: number, lambda = 1): number => PLAIN_PHI * (4 / 3) * lambda * root(fc) * b * h;
/** 14.5.5.1 (b) and (c), as a stress. */
export const plainPunching = (beta: number, fc: number, lambda = 1): number => PLAIN_PHI * Math.min(1 + 2 / beta, 2) * (4 / 3) * lambda * root(fc);

/* ---------- punching with a moment, ACI 318-19 22.6 and 8.4.4.2 ---------- */
/** The greatest shear stress d/2 (or h/2) from a column inside a pad: direct shear, and the share of the moment carried by shear. */
export function punchingStress(shear: number, moment: number, c1: number, c2: number, d: number): number {
  const [b1, b2] = [c1 + d, c2 + d], bo = 2 * (b1 + b2);
  const gammaV = 1 - 1 / (1 + (2 / 3) * Math.sqrt(b1 / b2));
  const jc = (d * b1 ** 3) / 6 + (b1 * d ** 3) / 6 + (d * b2 * b1 ** 2) / 2;
  return shear / (bo * d) + (gammaV * Math.abs(moment) * (b1 / 2)) / jc;
}
/** Two-way strength without shear steel, 22.6.5.2, as a stress before the factor. */
export const punchingStrength = (beta: number, bo: number, d: number, fc: number, lambda = 1): number => Math.min(4, 2 + 4 / beta, 2 + (40 * d) / bo) * lambda * Math.min(root(fc), 100);
/** Bearing on concrete, 22.8.3.2, factored: `spread` is the square root of the supporting over the loaded area, at most 2. */
export const bearingStrength = (loadedIn2: number, fc: number, spread: number, phi: number): number => phi * 0.85 * fc * loadedIn2 * Math.min(2, Math.max(1, spread));

/* ---------- a strip on soil springs ---------- */
export interface BeamPoint { /** Inches from the start. */ readonly at: number; readonly load: number; /** Turning the strip down toward its far end, lb-in. */ readonly moment?: number }
/** Shear and moment along it at a point; sagging is positive. */
export interface StripOnSprings { readonly at: (x: number) => { readonly shear: number; readonly moment: number }; readonly maxPressure: number; readonly maxPressureAt: number; readonly minPressure: number; readonly sag: { readonly moment: number; readonly at: number }; readonly hog: { readonly moment: number; readonly at: number }; readonly maxShear: number }
/**
 * A free-ended beam of width `b` on springs that push in proportion to how far it settles (Winkler), by beam elements
 * with a consistent spring stiffness. `ks` in lb/in3. Where the least pressure is negative the springs pull, which soil can't.
 */
export function stripOnSprings(length: number, b: number, ei: number, ks: number, uniform: number, points: readonly BeamPoint[]): StripOnSprings {
  const char = (4 * ei / (ks * b)) ** 0.25;
  // Loads sit on nodes; elements are at most a twentieth of the characteristic length.
  const stops = [...new Set([0, length, ...points.map((p) => Math.min(length, Math.max(0, p.at)))])].sort((x, y) => x - y);
  const size = Math.max(length / 400, Math.min(char / 20, length / 20));
  const x: number[] = [0];
  stops.forEach((to, i) => { const from = stops[i - 1]; if (from === undefined || to - from < 1e-9) return; const n = Math.max(1, Math.ceil((to - from) / size)); for (let j = 1; j <= n; j++) x.push(from + ((to - from) * j) / n); });
  const dof = 2 * x.length, half = 4;
  const k = Array.from({ length: dof }, () => new Float64Array(half)), f = new Float64Array(dof);
  const put = (i: number, j: number, v: number) => { const row = k[Math.max(i, j)], c = Math.abs(i - j); if (row && c < half) row[c] = (row[c] ?? 0) + v; };
  const kf = ks * b;
  for (let e = 0; e + 1 < x.length; e++) {
    const h = (x[e + 1] ?? 0) - (x[e] ?? 0), s = ei / h ** 3, w = (kf * h) / 420, n = 2 * e;
    const m = [[12 * s + 156 * w], [6 * h * s + 22 * h * w, 4 * h * h * s + 4 * h * h * w], [-12 * s + 54 * w, -6 * h * s + 13 * h * w, 12 * s + 156 * w], [6 * h * s - 13 * h * w, 2 * h * h * s - 3 * h * h * w, -6 * h * s - 22 * h * w, 4 * h * h * s + 4 * h * h * w]];
    m.forEach((row, i) => row.forEach((v, j) => put(n + i, n + j, v)));
    [uniform * h / 2, uniform * h * h / 12, uniform * h / 2, -uniform * h * h / 12].forEach((v, i) => { f[n + i] = (f[n + i] ?? 0) + v; });
  }
  for (const p of points) { const at = Math.min(length, Math.max(0, p.at)); let i = 0; x.forEach((q, j) => { if (Math.abs(q - at) < Math.abs((x[i] ?? 0) - at)) i = j; }); f[2 * i] = (f[2 * i] ?? 0) + p.load; f[2 * i + 1] = (f[2 * i + 1] ?? 0) + (p.moment ?? 0); }
  // Cholesky on the band.
  const L = (i: number, c: number) => k[i]?.[c] ?? 0;
  for (let i = 0; i < dof; i++) for (let j = Math.max(0, i - half + 1); j <= i; j++) {
    let v = L(i, i - j);
    for (let q = Math.max(0, i - half + 1, j - half + 1); q < j; q++) v -= L(i, i - q) * L(j, j - q);
    const row = k[i];
    if (row) row[i - j] = i === j ? Math.sqrt(v) : v / L(j, 0);
  }
  for (let i = 0; i < dof; i++) { let v = f[i] ?? 0; for (let q = Math.max(0, i - half + 1); q < i; q++) v -= L(i, i - q) * (f[q] ?? 0); f[i] = v / L(i, 0); }
  for (let i = dof - 1; i >= 0; i--) { let v = f[i] ?? 0; for (let q = i + 1; q < Math.min(dof, i + half); q++) v -= L(q, q - i) * (f[q] ?? 0); f[i] = v / L(i, 0); }
  const line: { x: number; shear: number; moment: number }[] = [];
  let out = { maxPressure: -Infinity, maxPressureAt: 0, minPressure: Infinity, sag: { moment: 0, at: 0 }, hog: { moment: 0, at: 0 }, maxShear: 0 };
  x.forEach((at, i) => { const q = ks * (f[2 * i] ?? 0); if (q > out.maxPressure) out = { ...out, maxPressure: q, maxPressureAt: at }; if (q < out.minPressure) out = { ...out, minPressure: q }; });
  // Shear and moment from the free end by statics: springs up, loads down. Settlement is positive down.
  let shear = 0, moment = 0;
  const loadAt = new Map<number, number>(), turnAt = new Map<number, number>();
  for (const p of points) { const at = Math.min(length, Math.max(0, p.at)); let i = 0; x.forEach((q, j) => { if (Math.abs(q - at) < Math.abs((x[i] ?? 0) - at)) i = j; }); loadAt.set(i, (loadAt.get(i) ?? 0) + p.load); turnAt.set(i, (turnAt.get(i) ?? 0) + (p.moment ?? 0)); }
  x.forEach((at, i) => {
    if (i > 0) {
      const h = at - (x[i - 1] ?? 0), [y0, t0, y1, t1] = [f[2 * i - 2] ?? 0, f[2 * i - 1] ?? 0, f[2 * i] ?? 0, f[2 * i + 1] ?? 0];
      const push = kf * (h * (y0 + y1) / 2 + (h * h * (t0 - t1)) / 12) - uniform * h;
      const turn = kf * (h * h * (7 * y0 + 3 * y1) / 20 + h ** 3 * (t0 / 20 - t1 / 30)) - (uniform * h * h) / 2;
      moment += shear * h + turn; shear += push;
      out.maxShear = Math.max(out.maxShear, Math.abs(shear));
      if (moment > out.sag.moment) out = { ...out, sag: { moment, at } };
      if (moment < out.hog.moment) out = { ...out, hog: { moment, at } };
    }
    line.push({ x: at, shear, moment });
    shear -= loadAt.get(i) ?? 0; moment += turnAt.get(i) ?? 0;
    line.push({ x: at, shear, moment });
    if (moment > out.sag.moment) out = { ...out, sag: { moment, at } };
    if (moment < out.hog.moment) out = { ...out, hog: { moment, at } };
    out.maxShear = Math.max(out.maxShear, Math.abs(shear));
  });
  const at = (to: number) => {
    const i = line.findIndex((q) => q.x >= to), [a, b] = [line[Math.max(0, i - 1)], line[i]];
    if (!a || !b) return { shear: 0, moment: 0 };
    const t = b.x - a.x < 1e-12 ? 0 : (to - a.x) / (b.x - a.x);
    return { shear: a.shear + (b.shear - a.shear) * t, moment: a.moment + (b.moment - a.moment) * t };
  };
  return { ...out, at };
}

/* ---------- when a footing may be taken as rigid ---------- */
/**
 * Hetenyi, Beams on Elastic Foundation (1946), section 17: a beam shorter than a quarter turn of its own wave, lambda L under
 * pi/4, may be taken as rigid. `ei` in lb-in2 over the width `b`, `ks` in lb/in3, lengths in inches.
 */
export const RIGID_LAMBDA_L = Math.PI / 4;
export const lambdaL = (length: number, b: number, ei: number, ks: number): number => length * ((ks * b) / (4 * ei)) ** 0.25;
/** The stiffest soil a footing of that length and stiffness is still rigid on, lb/in3. */
export const stiffestRigid = (length: number, b: number, ei: number): number => ((4 * ei) / b) * (RIGID_LAMBDA_L / length) ** 4;
/** Cracked, as ACI 318-19 Table 6.6.3.1.1(a) takes a flat plate: a quarter of the whole section. */
export const crackedEi = (b: number, h: number, fc: number): number => 0.25 * grossEi(b, h, fc);
export const grossEi = (b: number, h: number, fc: number): number => 57_000 * root(fc) * ((b * h ** 3) / 12);

/* ---------- a rigid pad under a line of columns ---------- */
export interface LineOfColumns { readonly pressure: SoilPressure; /** Shear and moment along the pad, sagging positive (steel at the bottom). */ readonly at: (x: number) => { readonly shear: number; readonly moment: number }; readonly sag: { readonly moment: number; readonly at: number }; readonly hog: { readonly moment: number; readonly at: number } }
/** Loads on a rigid pad `length` long: linear pressure from their sum and moment, then statics from one end. */
export function lineOfColumns(length: number, width: number, columns: readonly (BeamPoint & { readonly moment?: number })[]): LineOfColumns {
  const total = columns.reduce((n, c) => n + c.load, 0), turn = columns.reduce((n, c) => n + c.load * (c.at - length / 2) + (c.moment ?? 0), 0);
  const pressure = rigidPressure(total, turn, length, width), s = Math.sign(turn) || 1;
  const reach = pressure.contact * length;
  /** Pressure at x, psi. */
  const q = (x: number) => { const from = s > 0 ? length - x : x; if (pressure.contact < 1) return from >= reach ? 0 : pressure.max * (1 - from / reach); return pressure.max + ((pressure.min - pressure.max) * from) / length; };
  const at = (x: number) => {
    // Pressure is linear in pieces, so Simpson is exact on each.
    const corner = s > 0 ? length - reach : reach, cuts = [0, ...(pressure.contact < 1 && corner > 0 && corner < x ? [corner] : []), x];
    let shear = 0, moment = 0;
    cuts.forEach((b, i) => { const a = cuts[i - 1]; if (a === undefined) return; const m = (a + b) / 2, h = b - a, near = a + 1e-9 * h, far = b - 1e-9 * h; shear += (h / 6) * (q(near) + 4 * q(m) + q(far)) * width; moment += (h / 6) * (q(near) * (x - a) + 4 * q(m) * (x - m) + q(far) * (x - b)) * width; });
    for (const c of columns) if (c.at < x) { shear -= c.load; moment -= c.load * (x - c.at) - (c.moment ?? 0); }
    return { shear, moment };
  };
  let sag = { moment: 0, at: 0 }, hog = { moment: 0, at: 0 };
  const xs = [...Array.from({ length: 401 }, (_, i) => (length * i) / 400), ...columns.map((c) => c.at)];
  for (const x of xs) { const { moment } = at(x); if (moment > sag.moment) sag = { moment, at: x }; if (moment < hog.moment) hog = { moment, at: x }; }
  return { pressure, at, sag, hog };
}

/* ---------- settlement of stated layers ---------- */
export interface SoilLayer {
  /** Feet below the footing's bottom, top and bottom of the layer. */
  readonly fromFt: number; readonly toFt: number;
  readonly how:
    | { readonly kind: "modulus"; /** Constrained (one-dimensional) modulus, ksf. */ readonly ksf: number }
    | { readonly kind: "consolidation"; readonly cc: number; readonly cr?: number; readonly e0: number; /** Effective stress at the layer's middle before building, psf. */ readonly initialPsf: number; readonly pastPsf?: number };
}
/** One-dimensional compression, in inches, of each layer under the pressure added at its middle, spread 2 down to 1 across. */
export const settlement = (netPsf: number, widthFt: number, lengthFt: number, layers: readonly SoilLayer[]) => compression(layers, (z) => (netPsf * widthFt * lengthFt) / ((widthFt + z) * (lengthFt + z)));
/** The same compression under any added pressure, psf, by feet below the footing. */
export function compression(layers: readonly SoilLayer[], added: (depthFt: number) => number): { readonly totalIn: number; readonly byLayer: readonly { readonly addedPsf: number; readonly inches: number }[] } {
  const byLayer = layers.map((l) => {
    const z = (l.fromFt + l.toFt) / 2, h = l.toFt - l.fromFt, addedPsf = Math.max(0, added(z));
    if (l.how.kind === "modulus") return { addedPsf, inches: (addedPsf / (l.how.ksf * 1000)) * h * 12 };
    const { cc, e0, initialPsf: s0 } = l.how, cr = l.how.cr ?? cc, past = Math.max(s0, l.how.pastPsf ?? s0), end = s0 + addedPsf;
    const strain = (cr * Math.log10(Math.min(end, past) / s0) + (end > past ? cc * Math.log10(end / past) : 0)) / (1 + e0);
    return { addedPsf, inches: strain * h * 12 };
  });
  return { totalIn: byLayer.reduce((n, l) => n + l.inches, 0), byLayer };
}
