// SPDX-License-Identifier: Apache-2.0
/**
 * A frame in one vertical plane, by the stiffness method: rafter pairs with
 * their ties, and trusses. Every bar carries axial force and bends; bars that
 * share a `joint` name at a node are continuous there, all others are pinned.
 *
 * Inches and pounds. x runs right and y up. Tension is positive; moment is
 * positive when it puts the lower face of a bar drawn left to right in
 * tension. A frame that can move without straining is refused, never solved.
 */

export interface FrameNode { readonly id: string; readonly x: number; readonly y: number }
export interface FrameSupport { readonly node: string; readonly holdsX: boolean; readonly holdsY: boolean }
export interface FrameBar {
  readonly id: string; readonly from: string; readonly to: string;
  /** lb and lb·in². */
  readonly ea: number; readonly ei: number;
  /** Bars with the same name here are one continuous piece through a node they share. */
  readonly piece?: string;
}
export type FrameLoad =
  | { readonly kind: "node"; readonly node: string; readonly xLb: number; readonly yLb: number }
  /** Down, per inch of plan or of the bar's own length, varying evenly from end to end. */
  | { readonly kind: "plumb"; readonly bar: string; readonly per: "plan" | "length"; readonly fromPli: number; readonly toPli: number }
  /** Square to the bar, positive onto its upper face. */
  | { readonly kind: "square"; readonly bar: string; readonly fromPli: number; readonly toPli: number };

/** Axial (tension +), shear and moment at a distance along a bar. */
export interface BarForces { readonly n: number; readonly v: number; readonly m: number }
export interface FrameResponse {
  /** What each support pushes on the frame: right and up positive. */
  readonly reactions: ReadonlyMap<string, { readonly xLb: number; readonly yLb: number }>;
  readonly lengths: ReadonlyMap<string, number>;
  readonly at: (bar: string, alongIn: number) => BarForces;
  readonly sway: ReadonlyMap<string, { readonly xIn: number; readonly yIn: number }>;
}

export class PlaneFrameError extends Error {}

interface Laid { readonly bar: FrameBar; readonly a: FrameNode; readonly b: FrameNode; readonly l: number; readonly c: number; readonly s: number; readonly dofs: readonly number[] }

export function solvePlaneFrame(nodes: readonly FrameNode[], bars: readonly FrameBar[], supports: readonly FrameSupport[], loadSets: readonly (readonly FrameLoad[])[]): readonly FrameResponse[] {
  const node = new Map(nodes.map((n) => [n.id, n] as const));
  if (node.size !== nodes.length) throw new PlaneFrameError("Two joints have the same name");
  const index = new Map<string, number>();
  const dof = (key: string) => { const had = index.get(key); if (had !== undefined) return had; index.set(key, index.size); return index.size - 1; };
  const laid = bars.map((bar): Laid => {
    const [a, b] = [node.get(bar.from), node.get(bar.to)];
    if (!a || !b) throw new PlaneFrameError(`${bar.id} runs to a joint that isn't there`);
    const l = Math.hypot(b.x - a.x, b.y - a.y);
    if (!(l > 1e-6)) throw new PlaneFrameError(`${bar.id} has no length`);
    if (!(bar.ea > 0) || !(bar.ei > 0)) throw new PlaneFrameError(`${bar.id} has no stiffness`);
    const piece = bar.piece ?? `${bar.id}:own`;
    return { bar, a, b, l, c: (b.x - a.x) / l, s: (b.y - a.y) / l, dofs: [dof(`${a.id}:x`), dof(`${a.id}:y`), dof(`${a.id}:r:${piece}`), dof(`${b.id}:x`), dof(`${b.id}:y`), dof(`${b.id}:r:${piece}`)] };
  });
  if (new Set(bars.map((b) => b.id)).size !== bars.length) throw new PlaneFrameError("Two bars have the same name");
  const size = index.size;
  const held = new Set<number>();
  for (const p of supports) {
    const [x, y] = [index.get(`${p.node}:x`), index.get(`${p.node}:y`)];
    if (x === undefined || y === undefined) throw new PlaneFrameError(`The support at ${p.node} holds no bar`);
    if (p.holdsX) held.add(x);
    if (p.holdsY) held.add(y);
  }
  const turn = (e: Laid): number[][] => [[e.c, e.s, 0, 0, 0, 0], [-e.s, e.c, 0, 0, 0, 0], [0, 0, 1, 0, 0, 0], [0, 0, 0, e.c, e.s, 0], [0, 0, 0, -e.s, e.c, 0], [0, 0, 0, 0, 0, 1]];
  const local = (e: Laid): number[][] => {
    const { l } = e; const ax = e.bar.ea / l; const [k12, k6, k4, k2] = [(12 * e.bar.ei) / l ** 3, (6 * e.bar.ei) / l ** 2, (4 * e.bar.ei) / l, (2 * e.bar.ei) / l];
    return [[ax, 0, 0, -ax, 0, 0], [0, k12, k6, 0, -k12, k6], [0, k6, k4, 0, -k6, k2], [-ax, 0, 0, ax, 0, 0], [0, -k12, -k6, 0, k12, -k6], [0, k6, k2, 0, -k6, k4]];
  };
  const get = (m: number[][], r: number, c: number) => (m[r] as number[])[c] as number;
  const K = Array.from({ length: size }, () => new Array<number>(size).fill(0));
  for (const e of laid) {
    const [T, k] = [turn(e), local(e)];
    for (let i = 0; i < 6; i++) for (let j = 0; j < 6; j++) {
      let sum = 0;
      for (let p = 0; p < 6; p++) for (let q = 0; q < 6; q++) sum += get(T, p, i) * get(k, p, q) * get(T, q, j);
      (K[e.dofs[i] as number] as number[])[e.dofs[j] as number] = get(K, e.dofs[i] as number, e.dofs[j] as number) + sum;
    }
  }
  const free = Array.from({ length: size }, (_, k) => k).filter((k) => !held.has(k));
  // Linear parts of each bar's load in its own axes: along (p) and square to it (q), at both ends.
  const barLoads = (loads: readonly FrameLoad[]) => {
    const by = new Map<string, { p: [number, number]; q: [number, number] }>();
    for (const w of loads) {
      if (w.kind === "node") continue;
      const e = laid.find((x) => x.bar.id === w.bar);
      if (!e) throw new PlaneFrameError(`A load is on ${w.bar}, which isn't a bar`);
      const row = by.get(w.bar) ?? { p: [0, 0], q: [0, 0] };
      const both: readonly [number, number] = [w.fromPli, w.toPli];
      both.forEach((value, k) => {
        const [fx, fy] = w.kind === "square" ? [e.c >= 0 ? value * e.s : -value * e.s, e.c >= 0 ? -value * e.c : value * e.c] : [0, -value * (w.per === "plan" ? Math.abs(e.c) : 1)];
        row.p[k as 0 | 1] += fx * e.c + fy * e.s;
        row.q[k as 0 | 1] += -fx * e.s + fy * e.c;
      });
      by.set(w.bar, row);
    }
    return by;
  };
  const fixed = (l: number, w: { p: [number, number]; q: [number, number] } | undefined): number[] => {
    if (!w) return [0, 0, 0, 0, 0, 0];
    const [[p1, p2], [q1, q2]] = [w.p, w.q];
    return [(l * (2 * p1 + p2)) / 6, (l * (7 * q1 + 3 * q2)) / 20, (l * l * (3 * q1 + 2 * q2)) / 60, (l * (p1 + 2 * p2)) / 6, (l * (3 * q1 + 7 * q2)) / 20, (-l * l * (2 * q1 + 3 * q2)) / 60];
  };
  const sets = loadSets.map((loads) => {
    const on = barLoads(loads);
    const F = new Array<number>(size).fill(0);
    for (const w of loads) {
      if (w.kind !== "node") continue;
      const [x, y] = [index.get(`${w.node}:x`), index.get(`${w.node}:y`)];
      if (x === undefined || y === undefined) throw new PlaneFrameError(`A load is at ${w.node}, which isn't a joint of the frame`);
      F[x] = (F[x] ?? 0) + w.xLb; F[y] = (F[y] ?? 0) + w.yLb;
    }
    const direct = [...F];
    for (const e of laid) {
      const [T, f] = [turn(e), fixed(e.l, on.get(e.bar.id))];
      for (let i = 0; i < 6; i++) { let sum = 0; for (let p = 0; p < 6; p++) sum += get(T, p, i) * (f[p] as number); const d = e.dofs[i] as number; F[d] = (F[d] ?? 0) + sum; }
    }
    return { on, F, direct };
  });

  // Elimination on the free movements. The matrix is symmetric and positive unless something can move freely.
  const A = free.map((r) => free.map((c) => get(K, r, c)));
  const X = sets.map((s) => free.map((r) => s.F[r] as number));
  const start = A.map((row, k) => row[k] as number);
  const m = free.length;
  for (let c = 0; c < m; c++) {
    const pivot = get(A, c, c);
    if (!(pivot > 1e-9 * (start[c] as number))) throw new PlaneFrameError("The frame isn't held: a joint can move without straining a bar. Check the supports, and triangulate every opening between bars.");
    for (let r = c + 1; r < m; r++) {
      const f = get(A, r, c) / pivot;
      if (f === 0) continue;
      const [row, from] = [A[r] as number[], A[c] as number[]];
      for (let k = c; k < m; k++) row[k] = (row[k] as number) - f * (from[k] as number);
      for (const x of X) x[r] = (x[r] as number) - f * (x[c] as number);
    }
  }
  for (const x of X) for (let r = m - 1; r >= 0; r--) { let sum = x[r] as number; for (let k = r + 1; k < m; k++) sum -= get(A, r, k) * (x[k] as number); x[r] = sum / get(A, r, r); }

  const lengths = new Map(laid.map((e) => [e.bar.id, e.l] as const));
  return sets.map((s, k): FrameResponse => {
    const u = new Array<number>(size).fill(0);
    free.forEach((d, r) => { u[d] = (X[k] as number[])[r] as number; });
    const push = new Array<number>(size).fill(0);
    const ends = new Map<string, { f: number[]; p: readonly [number, number]; q: readonly [number, number]; l: number }>();
    for (const e of laid) {
      const [T, kl] = [turn(e), local(e)];
      const ul = T.map((row) => row.reduce((t, v, j) => t + v * (u[e.dofs[j] as number] as number), 0));
      const w = s.on.get(e.bar.id);
      const fe = fixed(e.l, w);
      const f = kl.map((row, i) => row.reduce((t, v, j) => t + v * (ul[j] as number), 0) - (fe[i] as number));
      ends.set(e.bar.id, { f, p: w?.p ?? [0, 0], q: w?.q ?? [0, 0], l: e.l });
      for (let i = 0; i < 6; i++) { const d = e.dofs[i] as number; for (let p = 0; p < 6; p++) push[d] = (push[d] as number) + get(T, p, i) * (f[p] as number); }
    }
    const reactions = new Map(supports.map((p) => {
      const [x, y] = [index.get(`${p.node}:x`) as number, index.get(`${p.node}:y`) as number];
      return [p.node, { xLb: p.holdsX ? (push[x] as number) - (s.direct[x] as number) : 0, yLb: p.holdsY ? (push[y] as number) - (s.direct[y] as number) : 0 }] as const;
    }));
    const at = (bar: string, x: number): BarForces => {
      const e = ends.get(bar);
      if (!e) throw new PlaneFrameError(`${bar} isn't a bar of the frame`);
      const [f1, f2, f3] = e.f as [number, number, number];
      const [p1, dp] = [e.p[0], (e.p[1] - e.p[0]) / e.l];
      const [q1, dq] = [e.q[0], (e.q[1] - e.q[0]) / e.l];
      return { n: -f1 - p1 * x - (dp * x * x) / 2, v: f2 + q1 * x + (dq * x * x) / 2, m: -f3 + f2 * x + (q1 * x * x) / 2 + (dq * x ** 3) / 6 };
    };
    return { reactions, lengths, at, sway: new Map(nodes.flatMap((n) => { const [x, y] = [index.get(`${n.id}:x`), index.get(`${n.id}:y`)]; return x === undefined || y === undefined ? [] : [[n.id, { xIn: u[x] as number, yIn: u[y] as number }] as const]; })) };
  });
}
