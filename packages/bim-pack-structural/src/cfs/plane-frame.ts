// SPDX-License-Identifier: Apache-2.0
/**
 * A plane frame by the stiffness method: straight members with axial and
 * bending stiffness, pinned or rigid ends, uniform transverse load, nodal
 * loads and spring supports. First order, small movements, no shear
 * deformation. One consistent set of units in, the same out.
 */

export interface FrameNode { readonly x: number; readonly y: number; /** Held against movement along x, along y, and rotation. */ readonly fixed?: readonly [boolean, boolean, boolean]; /** Stiffness to ground in the same three. */ readonly spring?: readonly [number, number, number] }
export interface FrameMember {
  readonly from: number; readonly to: number; readonly ea: number; readonly ei: number;
  readonly pinFrom?: boolean; readonly pinTo?: boolean;
  /** Load per length along the member's own left-hand normal (its local y). */
  readonly w?: number;
}
export interface FrameLoad { readonly node: number; readonly fx?: number; readonly fy?: number; readonly m?: number }
/** What each end puts on the member, in its own axes: along it, across it, and turning. */
export interface FrameEnds { readonly n1: number; readonly v1: number; readonly m1: number; readonly n2: number; readonly v2: number; readonly m2: number }
export interface FrameResult { readonly moves: readonly (readonly [number, number, number])[]; readonly ends: readonly FrameEnds[]; readonly reactions: readonly (readonly [number, number, number])[] }

/** An entry that has to be there. */
export function pick<T>(list: ArrayLike<T>, i: number): T {
  const v = list[i];
  if (v === undefined) throw new RangeError(`No entry ${i} of ${list.length}.`);
  return v;
}
const cell = (a: readonly (readonly number[])[], r: number, c: number): number => pick(pick(a, r), c);
const add = (row: number[], i: number, v: number): void => { row[i] = pick(row, i) + v; };
const swap = <T>(list: T[], i: number, j: number): void => { const [x, y] = [pick(list, i), pick(list, j)]; list[i] = y; list[j] = x; };

/** Gauss elimination with partial pivoting. Null when the matrix is singular. */
function solve(a: number[][], b: number[]): number[] | null {
  const n = b.length;
  const scale = Math.max(1e-300, ...a.map((row, i) => Math.abs(row[i] ?? 0)));
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(cell(a, r, c)) > Math.abs(cell(a, p, c))) p = r;
    if (Math.abs(cell(a, p, c)) < scale * 1e-13) return null;
    swap(a, c, p);
    swap(b, c, p);
    const top = pick(a, c);
    for (let r = c + 1; r < n; r++) {
      const row = pick(a, r);
      const k = pick(row, c) / pick(top, c);
      if (k === 0) continue;
      for (let j = c; j < n; j++) add(row, j, -k * pick(top, j));
      add(b, r, -k * pick(b, c));
    }
  }
  const x = new Array<number>(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let sum = pick(b, r);
    for (let j = r + 1; j < n; j++) sum -= cell(a, r, j) * pick(x, j);
    x[r] = sum / cell(a, r, r);
  }
  return x;
}

/** Local stiffness and fixed-end forces, with pinned ends condensed out. */
function localOf(m: FrameMember, L: number): { k: number[][]; fixed: number[] } {
  const [a, b] = [m.ea / L, m.ei / L ** 3];
  const k = [
    [a, 0, 0, -a, 0, 0], [0, 12 * b, 6 * b * L, 0, -12 * b, 6 * b * L], [0, 6 * b * L, 4 * b * L * L, 0, -6 * b * L, 2 * b * L * L],
    [-a, 0, 0, a, 0, 0], [0, -12 * b, -6 * b * L, 0, 12 * b, -6 * b * L], [0, 6 * b * L, 2 * b * L * L, 0, -6 * b * L, 4 * b * L * L],
  ];
  const w = m.w ?? 0;
  // What the ends must supply to hold the load with neither end moving.
  const fixed = [0, (-w * L) / 2, (-w * L * L) / 12, 0, (-w * L) / 2, (w * L * L) / 12];
  for (const p of [...(m.pinFrom ? [2] : []), ...(m.pinTo ? [5] : [])]) {
    const own = cell(k, p, p);
    if (Math.abs(own) < 1e-300) continue;
    const row = [...pick(k, p)];
    const f = pick(fixed, p);
    k.forEach((line, i) => {
      const q = pick(line, p) / own;
      row.forEach((v, j) => add(line, j, -q * v));
      add(fixed, i, -q * f);
    });
  }
  return { k, fixed };
}

/** Moves, member end forces and reactions, or null for a frame that can move freely. */
export function solveFrame(nodes: readonly FrameNode[], members: readonly FrameMember[], loads: readonly FrameLoad[]): FrameResult | null {
  const size = nodes.length * 3;
  const K = Array.from({ length: size }, () => new Array<number>(size).fill(0));
  const F = new Array<number>(size).fill(0);
  const parts = members.map((m) => {
    const [p, q] = [pick(nodes, m.from), pick(nodes, m.to)];
    const L = Math.hypot(q.x - p.x, q.y - p.y);
    const [c, s] = [(q.x - p.x) / L, (q.y - p.y) / L];
    const { k, fixed } = localOf(m, L);
    const T = [[c, s, 0, 0, 0, 0], [-s, c, 0, 0, 0, 0], [0, 0, 1, 0, 0, 0], [0, 0, 0, c, s, 0], [0, 0, 0, -s, c, 0], [0, 0, 0, 0, 0, 1]];
    const at = [0, 1, 2].map((d) => m.from * 3 + d).concat([0, 1, 2].map((d) => m.to * 3 + d));
    for (let i = 0; i < 6; i++) for (let j = 0; j < 6; j++) {
      let sum = 0;
      for (let a = 0; a < 6; a++) for (let b = 0; b < 6; b++) sum += cell(T, a, i) * cell(k, a, b) * cell(T, b, j);
      add(pick(K, pick(at, i)), pick(at, j), sum);
    }
    for (let i = 0; i < 6; i++) for (let a = 0; a < 6; a++) add(F, pick(at, i), -cell(T, a, i) * pick(fixed, a));
    return { k, fixed, T, at };
  });
  for (const l of loads) { [l.fx, l.fy, l.m].forEach((v, d) => add(F, l.node * 3 + d, v ?? 0)); }
  nodes.forEach((n, i) => n.spring?.forEach((k, d) => add(pick(K, i * 3 + d), i * 3 + d, k)));
  // A joint every member is pinned to has nothing to turn, so its rotation is left at zero.
  const node = (i: number) => pick(nodes, Math.floor(i / 3));
  const free = Array.from({ length: size }, (_, i) => i).filter((i) => !node(i).fixed?.[i % 3] && !(i % 3 === 2 && Math.abs(cell(K, i, i)) < 1e-9));
  const x = solve(free.map((i) => free.map((j) => cell(K, i, j))), free.map((i) => pick(F, i)));
  if (!x) return null;
  const U = new Array<number>(size).fill(0);
  free.forEach((i, n) => { U[i] = pick(x, n); });
  const ends = parts.map(({ k, fixed, T, at }): FrameEnds => {
    const u = T.map((row) => row.reduce((sum, v, j) => sum + v * pick(U, pick(at, j)), 0));
    const f = k.map((row, i) => row.reduce((sum, v, j) => sum + v * pick(u, j), 0) + pick(fixed, i));
    return { n1: pick(f, 0), v1: pick(f, 1), m1: pick(f, 2), n2: pick(f, 3), v2: pick(f, 4), m2: pick(f, 5) };
  });
  const three = (v: (i: number) => number) => nodes.map((_, n): readonly [number, number, number] => [v(n * 3), v(n * 3 + 1), v(n * 3 + 2)]);
  return {
    moves: three((i) => pick(U, i)), ends,
    reactions: three((i) => (node(i).fixed?.[i % 3] ? pick(K, i).reduce((sum, v, j) => sum + v * pick(U, j), 0) - pick(F, i) : -(node(i).spring?.[i % 3] ?? 0) * pick(U, i))),
  };
}

/** The largest of something over a long list, or zero. */
export const most = <T>(list: readonly T[], of: (x: T) => number): number => list.reduce((big, x) => Math.max(big, of(x)), 0);

export interface BeamPoint { readonly at: number; readonly load: number }
export interface BeamStation { readonly x: number; readonly moment: number; readonly shear: number; readonly sag: number }
export interface BeamResult { readonly stations: readonly BeamStation[]; /** Upward at each support, in order. */ readonly reactions: readonly number[]; /** Moment and the larger shear beside each support. */ readonly atSupports: readonly { readonly moment: number; readonly shear: number }[] }

export interface BeamCase { /** The load on the length between breakpoints i and i+1. */ readonly w: readonly number[]; readonly points: readonly BeamPoint[] }

/**
 * A straight beam of one stiffness on simple supports, with overhangs where
 * the supports stop short of an end. Loads are downward, sagging moment is
 * positive. Every case is solved on the same stations and the stiffness is
 * reduced once, so results of cases may be added place by place. Null when
 * the beam can move freely. `per` is how many steps each length is read in;
 * none gives the reactions alone.
 */
export function solveBeams(breaks: readonly number[], supports: readonly number[], cases: readonly BeamCase[], ei: number, per = 40): BeamResult[] | null {
  const xs = [...new Set([...breaks, ...supports, ...cases.flatMap((c) => c.points.map((p) => p.at))])].sort((a, b) => a - b);
  const [n, spans] = [xs.length, xs.length - 1];
  const held = xs.map((x) => supports.includes(x));
  const seg = Array.from({ length: spans }, (_, i) => { const mid = (pick(xs, i) + pick(xs, i + 1)) / 2; return breaks.findIndex((b, k) => k < breaks.length - 1 && mid > b && mid < pick(breaks, k + 1)); });
  // Two unknowns at each node, its movement and its turn. A row reaches three places past its own: row r, place d is entry (r, r + d).
  const size = n * 2;
  const K = new Float64Array(size * 4);
  const F = cases.map(() => new Float64Array(size));
  const put = (r: number, c: number, v: number): void => { if (c >= r) K[r * 4 + c - r] = pick(K, r * 4 + c - r) + v; };
  const load = (c: number, r: number, v: number): void => { const f = pick(F, c); f[r] = pick(f, r) + v; };
  const lengthOf = (i: number): number => pick(xs, i + 1) - pick(xs, i);
  const loadOn = (c: BeamCase, i: number): number => -(c.w[pick(seg, i)] ?? 0);
  for (let i = 0; i < spans; i++) {
    const L = lengthOf(i);
    const b = ei / L ** 3;
    const k = [[12 * b, 6 * b * L, -12 * b, 6 * b * L], [0, 4 * b * L * L, -6 * b * L, 2 * b * L * L], [0, 0, 12 * b, -6 * b * L], [0, 0, 0, 4 * b * L * L]];
    k.forEach((row, r) => row.forEach((v, c) => put(i * 2 + r, i * 2 + c, v)));
    cases.forEach((one, c) => { const w = loadOn(one, i); [(w * L) / 2, (w * L * L) / 12, (w * L) / 2, (-w * L * L) / 12].forEach((v, r) => load(c, i * 2 + r, v)); });
  }
  cases.forEach((one, c) => one.points.forEach((p) => load(c, xs.indexOf(p.at) * 2, -p.load)));
  // A held movement is zero: its row and column go, and the pivot left behind is one.
  const out = (r: number): boolean => r % 2 === 0 && pick(held, r / 2);
  for (let r = 0; r < size; r++) for (let d = 0; d < 4 && r + d < size; d++) if (out(r) || out(r + d)) K[r * 4 + d] = d === 0 ? 1 : 0;
  for (let r = 0; r < size; r += 2) if (out(r)) F.forEach((f) => { f[r] = 0; });
  const whole = Array.from({ length: size }, (_, r) => pick(K, r * 4));
  for (let r = 0; r < size; r++) {
    const top = pick(K, r * 4);
    if (!(top > pick(whole, r) * 1e-12)) return null;
    for (let d = 1; d < 4 && r + d < size; d++) {
      const q = pick(K, r * 4 + d) / top;
      if (q === 0) continue;
      for (let j = d; j < 4 && r + j < size; j++) { const at = (r + d) * 4 + j - d; K[at] = pick(K, at) - q * pick(K, r * 4 + j); }
      for (const f of F) f[r + d] = pick(f, r + d) - q * pick(f, r);
    }
  }
  return cases.map((one, c): BeamResult => {
    const f = pick(F, c);
    const u = new Float64Array(size);
    for (let r = size - 1; r >= 0; r--) { let sum = pick(f, r); for (let d = 1; d < 4 && r + d < size; d++) sum -= pick(K, r * 4 + d) * pick(u, r + d); u[r] = sum / pick(K, r * 4); }
    const stations: BeamStation[] = [];
    const push = new Float64Array(n);
    for (let i = 0; i < spans; i++) {
      const L = lengthOf(i);
      const b = ei / L ** 3;
      const w = loadOn(one, i);
      const [y0, t0, y1, t1] = [pick(u, i * 2), pick(u, i * 2 + 1), pick(u, i * 2 + 2), pick(u, i * 2 + 3)];
      const v = 12 * b * (y0 - y1) + 6 * b * L * (t0 + t1);
      const v1 = v - (w * L) / 2;
      const m1 = 6 * b * L * (y0 - y1) + b * L * L * (4 * t0 + 2 * t1) - (w * L * L) / 12;
      push[i] = pick(push, i) + v1;
      push[i + 1] = pick(push, i + 1) - v - (w * L) / 2;
      for (let k = 0; per > 0 && k <= per; k++) {
        const x = (k / per) * L;
        stations.push({ x: pick(xs, i) + x, moment: -m1 + v1 * x + (w * x * x) / 2, shear: v1 + w * x, sag: -(y0 + t0 * x + (-m1 * x * x / 2 + (v1 * x ** 3) / 6 + (w * x ** 4) / 24) / ei) });
      }
    }
    for (const p of one.points) { const at = xs.indexOf(p.at); push[at] = pick(push, at) + p.load; }
    return { stations, reactions: supports.map((x) => pick(push, xs.indexOf(x))), atSupports: besideSupports(stations, supports) };
  });
}

const besideSupports = (stations: readonly BeamStation[], supports: readonly number[]): BeamResult["atSupports"] =>
  supports.map((x) => { const near = stations.filter((s) => Math.abs(s.x - x) < 1e-9); return { moment: near[0]?.moment ?? 0, shear: Math.max(0, ...near.map((s) => Math.abs(s.shear))) }; });

/** One case of {@link solveBeams}. */
export const solveBeam = (breaks: readonly number[], supports: readonly number[], w: readonly number[], points: readonly BeamPoint[], ei: number): BeamResult | null => solveBeams(breaks, supports, [{ w, points }], ei)?.[0] ?? null;

/** Several cases acting at once. They must come from one {@link solveBeams} call, whose stations are the same places. */
export function addBeams(parts: readonly BeamResult[], supports: readonly number[]): BeamResult {
  const first = pick(parts, 0);
  if (parts.length === 1) return first;
  const total = (of: (r: BeamResult) => number): number => { let sum = 0; for (const p of parts) sum += of(p); return sum; };
  const stations = first.stations.map((s, i): BeamStation => {
    let [moment, shear, sag] = [0, 0, 0];
    for (const p of parts) { const at = pick(p.stations, i); moment += at.moment; shear += at.shear; sag += at.sag; }
    return { x: s.x, moment, shear, sag };
  });
  return { stations, reactions: supports.map((_, n) => total((r) => pick(r.reactions, n))), atSupports: besideSupports(stations, supports) };
}
