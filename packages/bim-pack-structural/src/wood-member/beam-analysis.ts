// SPDX-License-Identifier: Apache-2.0
/**
 * A straight beam of constant EI on any number of supports, with overhangs:
 * reactions, shear, moment and deflection by the stiffness method. Bending
 * always counts; shear deformation counts when a shear stiffness is given.
 * Supports are rigid or springs, and may hold the beam's rotation. Within an element the diagrams are the exact polynomials,
 * so nothing between nodes is approximated.
 *
 * Inches and pounds. Loads and deflections are positive down, reactions up;
 * moment is positive when it puts the bottom face in tension.
 */

export interface BeamSupport {
  readonly atIn: number;
  /** Spring stiffness in lb/in. Absent: rigid. */
  readonly stiffness?: number;
  /** Rotation held (a built-in end). */
  readonly fixed?: boolean;
}

export type BeamLoad =
  | { readonly kind: "point"; readonly atIn: number; readonly lb: number }
  | { readonly kind: "line"; readonly fromIn: number; readonly toIn: number; readonly startPli: number; readonly endPli: number }
  /** A moment applied at a point, clockwise positive. */
  | { readonly kind: "moment"; readonly atIn: number; readonly lbIn: number };

export interface BeamGeometry {
  readonly lengthIn: number;
  /** lb·in². */
  readonly ei: number;
  /** Shear stiffness in lb, so a shear V slopes the beam V/ga. Absent: bending only. */
  readonly ga?: number;
  readonly supports: readonly BeamSupport[];
}

/** Forces at a section. */
export interface BeamAt { readonly v: number; readonly m: number; readonly y: number }

export interface BeamResponse {
  /** Up is positive, one per support in order. */
  readonly reactions: readonly number[];
  /** Moment on the beam at each support that holds rotation, 0 elsewhere. */
  readonly fixedMoments: readonly number[];
  /** `side` picks which side of a jump in shear or moment: -1 just before x, 1 just after. */
  readonly at: (xIn: number, side?: -1 | 1) => BeamAt;
}

export class BeamAnalysisError extends Error {}

const EPS = 1e-7;

/** The positions where a diagram can break: ends, supports, and where loads start, stop or sit. */
export function beamNodes(g: BeamGeometry, loads: readonly BeamLoad[]): number[] {
  const xs = [0, g.lengthIn, ...g.supports.map((s) => s.atIn), ...loads.flatMap((l) => (l.kind === "line" ? [l.fromIn, l.toIn] : [l.atIn]))];
  const out: number[] = [];
  for (const x of xs.sort((a, b) => a - b)) if (out.length === 0 || x - (out[out.length - 1] ?? 0) > EPS) out.push(x);
  return out;
}

/** Solve A·x = b for several b by Gaussian elimination with partial pivoting; A is changed. */
function solveMany(a: number[][], bs: number[][]): number[][] {
  const n = a.length;
  const row = (k: number) => a[k] as number[];
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(row(r)[c] as number) > Math.abs(row(p)[c] as number)) p = r;
    const pivot = row(p)[c] as number;
    if (!(Math.abs(pivot) > 1e-300)) throw new BeamAnalysisError("The beam is not held: it can move without bending");
    if (p !== c) { [a[c], a[p]] = [row(p), row(c)]; for (const b of bs) [b[c], b[p]] = [b[p] as number, b[c] as number]; }
    for (let r = c + 1; r < n; r++) {
      const f = (row(r)[c] as number) / pivot;
      if (f === 0) continue;
      for (let k = c; k < n; k++) (row(r)[k] as number) -= f * (row(c)[k] as number);
      for (const b of bs) (b[r] as number) -= f * (b[c] as number);
    }
  }
  for (const b of bs) {
    for (let r = n - 1; r >= 0; r--) {
      let s = b[r] as number;
      for (let k = r + 1; k < n; k++) s -= (row(r)[k] as number) * (b[k] as number);
      b[r] = s / (row(r)[r] as number);
    }
  }
  return bs;
}

function checkGeometry(g: BeamGeometry): void {
  if (!(g.lengthIn > 0) || !(g.ei > 0) || (g.ga !== undefined && !(g.ga > 0))) throw new BeamAnalysisError("A beam needs a length and a stiffness over zero");
  g.supports.forEach((s, k) => {
    if (s.atIn < -EPS || s.atIn > g.lengthIn + EPS) throw new BeamAnalysisError(`Support ${k + 1} is off the beam`);
    if (k > 0 && !(s.atIn - (g.supports[k - 1]?.atIn ?? 0) > EPS)) throw new BeamAnalysisError("Give the supports in order along the beam, each at its own place");
    if (s.stiffness !== undefined && !(s.stiffness > 0)) throw new BeamAnalysisError(`Support ${k + 1} needs a stiffness over zero`);
  });
  if (g.supports.length < 2 && !g.supports.some((s) => s.fixed)) throw new BeamAnalysisError("A beam needs two supports, or one that holds its rotation");
}

/**
 * The response to each set of loads on one beam. They share one stiffness
 * matrix, so many sets cost little more than one, and their responses can be
 * added: {@link sumResponses}.
 */
export function analyseBeam(g: BeamGeometry, loadSets: readonly (readonly BeamLoad[])[]): readonly BeamResponse[] {
  checkGeometry(g);
  for (const l of loadSets.flat()) {
    const [from, to] = l.kind === "line" ? [l.fromIn, l.toIn] : [l.atIn, l.atIn];
    if (from < -EPS || to > g.lengthIn + EPS || from > to) throw new BeamAnalysisError("A load is off the beam");
  }
  const xs = beamNodes(g, loadSets.flat());
  const n = xs.length;
  const nodeAt = (x: number) => { let best = 0; xs.forEach((v, k) => { if (Math.abs(v - x) < Math.abs((xs[best] as number) - x)) best = k; }); return best; };
  const len = (e: number) => (xs[e + 1] as number) - (xs[e] as number);
  const EI = g.ei;
  /** EI over GA: 0 leaves shear deformation out. */
  const soft = g.ga === undefined ? 0 : EI / g.ga;

  // Freedoms: deflection down and rotation at each node. The matrix is scaled by EI so its terms stay near one.
  const size = 2 * n;
  const K = Array.from({ length: size }, () => new Array<number>(size).fill(0));
  const add = (r: number, c: number, v: number) => { (K[r] as number[])[c] = ((K[r] as number[])[c] as number) + v; };
  for (let e = 0; e < n - 1; e++) {
    const L = len(e);
    const phi = (12 * soft) / L ** 2;
    const [p, q, r1, r2] = [12 / L ** 3, 6 / L ** 2, (4 + phi) / L, (2 - phi) / L].map((t) => t / (1 + phi)) as [number, number, number, number];
    const k = [[p, q, -p, q], [q, r1, -q, r2], [-p, -q, p, -q], [q, r2, -q, r1]];
    for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) add(2 * e + r, 2 * e + c, (k[r] as number[])[c] as number);
  }
  const springs = g.supports.map((s) => ({ node: nodeAt(s.atIn), s }));
  const held = new Set<number>();
  for (const { node, s } of springs) {
    if (s.stiffness === undefined) held.add(2 * node); else add(2 * node, 2 * node, s.stiffness / EI);
    if (s.fixed) held.add(2 * node + 1);
  }

  /** Line load at both ends of an element, summed over the set. */
  const elementLoads = (loads: readonly BeamLoad[]) => Array.from({ length: n - 1 }, (_, e) => {
    const [a, b] = [xs[e] as number, xs[e + 1] as number];
    let w1 = 0;
    let w2 = 0;
    for (const l of loads) {
      if (l.kind !== "line" || l.toIn - l.fromIn <= EPS || l.fromIn > a + EPS || l.toIn < b - EPS) continue;
      const slope = (l.endPli - l.startPli) / (l.toIn - l.fromIn);
      w1 += l.startPli + slope * (a - l.fromIn);
      w2 += l.startPli + slope * (b - l.fromIn);
    }
    return [w1, w2] as const;
  });
  const line = loadSets.map(elementLoads);
  const vectors = loadSets.map((loads, k) => {
    const F = new Array<number>(size).fill(0);
    const put = (r: number, v: number) => { F[r] = (F[r] as number) + v; };
    line[k]?.forEach(([w1, w2], e) => {
      if (w1 === 0 && w2 === 0) return;
      const L = len(e);
      const dw = (w2 - w1) / L;
      // End shear and moment of the element held at both ends: no rotation, and no deflection, gained along it.
      const turn = (w1 * L ** 2) / 6 + (dw * L ** 3) / 24;
      const bend = (w1 * L ** 4) / 24 + (dw * L ** 5) / 120;
      const slip = soft * ((w1 * L ** 2) / 2 + (dw * L ** 3) / 6);
      const v0 = ((turn * L ** 2) / 2 - bend + slip) / (L ** 3 / 12 + soft * L);
      const m0 = turn - (v0 * L) / 2;
      put(2 * e, v0);
      put(2 * e + 1, -m0);
      put(2 * e + 2, ((w1 + w2) * L) / 2 - v0);
      put(2 * e + 3, m0 + v0 * L - (w1 * L ** 2) / 2 - (dw * L ** 3) / 6);
    });
    for (const l of loads) {
      if (l.kind === "point") put(2 * nodeAt(l.atIn), l.lb);
      if (l.kind === "moment") put(2 * nodeAt(l.atIn) + 1, l.lbIn);
    }
    return F;
  });
  const free = Array.from({ length: size }, (_, k) => k).filter((k) => !held.has(k));
  const A = free.map((r) => free.map((c) => (K[r] as number[])[c] as number));
  const solved = solveMany(A, vectors.map((F) => free.map((r) => (F[r] as number) / EI)));

  return loadSets.map((loads, k) => {
    const u = new Array<number>(size).fill(0);
    free.forEach((r, q) => { u[r] = (solved[k] as number[])[q] as number; });
    const F = vectors[k] as number[];
    const residual = (r: number) => (F[r] as number) - EI * (K[r] as number[]).reduce((s, v, c) => s + v * (u[c] as number), 0);
    const reactions = springs.map(({ node, s }) => (s.stiffness === undefined ? residual(2 * node) : s.stiffness * (u[2 * node] as number)));
    const fixedMoments = springs.map(({ node, s }) => (s.fixed ? -residual(2 * node + 1) : 0));
    // Shear and moment just right of each node, from statics going along the beam.
    const start: { v: number; m: number }[] = [];
    let v = 0;
    let m = 0;
    for (let e = 0; e < n; e++) {
      springs.forEach(({ node }, q) => { if (node === e) { v += reactions[q] as number; m += fixedMoments[q] as number; } });
      for (const l of loads) {
        if (l.kind === "point" && nodeAt(l.atIn) === e) v -= l.lb;
        if (l.kind === "moment" && nodeAt(l.atIn) === e) m += l.lbIn;
      }
      start.push({ v, m });
      if (e === n - 1) break;
      const L = len(e);
      const [w1, w2] = line[k]?.[e] ?? [0, 0];
      m += v * L - (w1 * L ** 2) / 2 - ((w2 - w1) * L ** 2) / 6;
      v -= ((w1 + w2) * L) / 2;
    }
    const at = (xIn: number, side: -1 | 1 = 1): BeamAt => {
      let e = 0;
      while (e < n - 2 && (side === 1 ? xIn >= (xs[e + 1] as number) - EPS : xIn > (xs[e + 1] as number) + EPS)) e++;
      const L = len(e);
      const x = Math.min(L, Math.max(0, xIn - (xs[e] as number)));
      const [w1, w2] = line[k]?.[e] ?? [0, 0];
      const dw = (w2 - w1) / L;
      const s = start[e] as { v: number; m: number };
      return {
        v: s.v - w1 * x - (dw * x ** 2) / 2,
        m: s.m + s.v * x - (w1 * x ** 2) / 2 - (dw * x ** 3) / 6,
        y: (u[2 * e] as number) + (u[2 * e + 1] as number) * x - ((s.m * x ** 2) / 2 + (s.v * x ** 3) / 6 - (w1 * x ** 4) / 24 - (dw * x ** 5) / 120 - soft * (s.v * x - (w1 * x ** 2) / 2 - (dw * x ** 3) / 6)) / EI,
      };
    };
    return { reactions, fixedMoments, at };
  });
}

/** Responses added together, each times its factor. */
export function sumResponses(parts: readonly (readonly [number, BeamResponse])[]): BeamResponse {
  const used = parts.filter(([f]) => f !== 0);
  const count = parts[0]?.[1].reactions.length ?? 0;
  const over = (pick: (r: BeamResponse) => readonly number[]) => Array.from({ length: count }, (_, k) => used.reduce((s, [f, r]) => s + f * (pick(r)[k] ?? 0), 0));
  return {
    reactions: over((r) => r.reactions),
    fixedMoments: over((r) => r.fixedMoments),
    at: (x, side) => {
      let [v, m, y] = [0, 0, 0];
      for (const [f, r] of used) { const a = r.at(x, side); v += f * a.v; m += f * a.m; y += f * a.y; }
      return { v, m, y };
    },
  };
}

/** Where `value` is largest between `from` and `to`, looking on a grid and then closing in. */
export function largestBetween(value: (x: number) => number, from: number, to: number, grid = 24): { readonly x: number; readonly value: number } {
  const h = (to - from) / grid;
  let best = from;
  for (let k = 1; k <= grid; k++) if (value(from + k * h) > value(best)) best = from + k * h;
  let a = Math.max(from, best - h);
  let b = Math.min(to, best + h);
  for (let k = 0; k < 40; k++) {
    const [p, q] = [a + (b - a) / 3, b - (b - a) / 3];
    if (value(p) < value(q)) a = p; else b = q;
  }
  const mid = (a + b) / 2;
  const x = value(mid) > value(best) ? mid : best;
  return { x, value: value(x) };
}
