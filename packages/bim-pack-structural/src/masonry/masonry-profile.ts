// SPDX-License-Identifier: Apache-2.0
import { EPS, type Span } from "./masonry-coursing";
import { CELL_IN } from "./masonry-units";

/**
 * The shape of a wall whose base steps or whose top steps or slopes, in inches
 * along it from its start point and up from its lowest base. A base only steps:
 * masonry beds on level footings.
 */
export interface MasonryShape {
  /** Lengths of level base, side by side from end to end. */
  readonly base: readonly { readonly from: number; readonly to: number; readonly zIn: number }[];
  /** The top as a line from end to end. Two points at one place are a step. */
  readonly top: readonly Span[];
}
/** The least height of a cut course, as for the least length of a cut unit. */
export const LEAST_CUT_HIGH_IN = 2;

/** The top's height at a place. At a step, the lower side. Past the ends it carries on level. */
export function topAt(top: readonly Span[], u: number): number {
  let low = Infinity;
  for (let i = 1; i < top.length; i++) {
    const [a, za] = top[i - 1] ?? [0, 0], [b, zb] = top[i] ?? [0, 0];
    if (u < a - EPS || u > b + EPS) continue;
    low = Math.min(low, b - a < EPS ? Math.min(za, zb) : za + ((zb - za) * Math.min(1, Math.max(0, (u - a) / (b - a)))));
  }
  if (Number.isFinite(low)) return low;
  const [first, last] = [top[0], top[top.length - 1]];
  return first && u < first[0] ? first[1] : last?.[1] ?? 0;
}
/** The line of the top over a length, clipped at a height. A step inside the length is not expected: pieces end there. */
export function topOver(top: readonly Span[], [s, e]: Span, most: number): Span[] {
  const mid = (a: number, b: number) => topAt(top, (a + b) / 2);
  // At an end on a step, the side the length is on.
  const near = (u: number, into: number) => { const x = u + into * 1e-3; return topAt(top, x) + (topAt(top, x) - topAt(top, x + into * 1e-3)); };
  const at = new Set([s, e]);
  for (const [u] of top) if (u > s + EPS && u < e - EPS) at.add(u);
  const us = [...at].sort((a, b) => a - b);
  const raw = us.map((u, i): Span => [u, i === 0 ? near(u, 1) : i === us.length - 1 ? near(u, -1) : topAt(top, u)]);
  const out: Span[] = [];
  for (const [i, [u, z]] of raw.entries()) {
    const before = raw[i - 1];
    // Where it crosses the course's own top.
    if (before && (before[1] - most) * (z - most) < -EPS) out.push([before[0] + ((u - before[0]) * (most - before[1])) / (z - before[1]), most]);
    out.push([u, Math.min(z, most)]);
  }
  return mid(s, e) >= most && out.every(([, z]) => z > most - EPS) ? [[s, most], [e, most]] : out;
}
export const lowest = (line: readonly Span[]): number => Math.min(...line.map(([, z]) => z));
/** Its middle height over a length, by its own area. */
export function meanTop(line: readonly Span[]): number {
  const [a, b] = [line[0]?.[0] ?? 0, line[line.length - 1]?.[0] ?? 0];
  if (b - a < EPS) return lowest(line);
  return line.slice(1).reduce((n, [u, z], i) => { const [w, y] = line[i] ?? [u, z]; return n + ((z + y) / 2) * (u - w); }, 0) / (b - a);
}
/** Where the top is at or over a height. */
export function overHeight(top: readonly Span[], z: number): Span[] {
  const out: [number, number][] = [];
  for (let i = 1; i < top.length; i++) {
    const [a, za] = top[i - 1] ?? [0, 0], [b, zb] = top[i] ?? [0, 0];
    if (b - a < EPS || (za < z - EPS && zb < z - EPS)) continue;
    const cross = Math.abs(zb - za) < EPS ? a : a + ((b - a) * (z - za)) / (zb - za);
    const run: [number, number] = za >= z - EPS && zb >= z - EPS ? [a, b] : za >= z - EPS ? [a, cross] : [cross, b];
    const tail = out[out.length - 1];
    if (tail && run[0] - tail[1] < EPS) tail[1] = run[1]; else out.push(run);
  }
  return out;
}
/** Places where the top steps, and which side is the higher. */
export const topSteps = (top: readonly Span[]): { readonly at: number; readonly upAfter: boolean }[] => top.slice(1).flatMap(([b, zb], i) => { const [a, za] = top[i] ?? [b, zb]; return b - a < EPS && Math.abs(zb - za) > EPS ? [{ at: b, upAfter: zb > za }] : []; });
export const topSlopes = (top: readonly Span[]): boolean => top.slice(1).some(([b, zb], i) => { const [a, za] = top[i] ?? [b, zb]; return b - a > EPS && Math.abs(zb - za) > 0.02; });
/** The base's height under a length: null where it steps inside it. */
export function baseUnder(s: MasonryShape, [a, b]: Span): number | null {
  const on = s.base.filter((x) => x.from < b - EPS && x.to > a + EPS);
  const z = on[0]?.zIn ?? 0;
  return on.every((x) => Math.abs(x.zIn - z) < EPS) ? z : null;
}

export interface BodyPoint { readonly atMm: number; readonly baseMm: number; readonly topMm: number }
/**
 * A wall's shape from its body in the model and the steps stated for its
 * masonry. Points this close together are a step.
 */
const STEP_MM = 30;
export function shapeOf(o: { readonly body: readonly BodyPoint[]; readonly steps: readonly { readonly atIn: number; readonly riseIn: number }[] }): { readonly shape: MasonryShape; readonly lowMm: number; readonly highMm: number } | { readonly refused: string } {
  const IN = 25.4;
  const last = o.body[o.body.length - 1];
  if (!last || o.body.length < 2) return { refused: "its outline has no length" };
  const lowMm = Math.min(...o.body.map((p) => p.baseMm)), highMm = Math.max(...o.body.map((p) => p.topMm));
  const pts = o.body.map((p) => ({ u: p.atMm / IN, base: (p.baseMm - lowMm) / IN, top: (p.topMm - lowMm) / IN }));
  const base: { from: number; to: number; zIn: number }[] = [{ from: -Infinity, to: Infinity, zIn: pts[0]?.base ?? 0 }];
  const top: Span[] = [];
  const step = (at: number, z: number) => { const tail = base[base.length - 1]; if (tail) tail.to = at; base.push({ from: at, to: Infinity, zIn: z }); };
  for (const [i, p] of pts.entries()) {
    const q = pts[i - 1];
    if (!q) { top.push([p.u, p.top]); continue; }
    const jump = p.u - q.u <= STEP_MM / IN, mid = (p.u + q.u) / 2;
    if (Math.abs(p.base - q.base) > 0.02) { if (!jump) return { refused: "its base slopes. Masonry beds on level footings: step it" }; step(mid, p.base); }
    if (jump && Math.abs(p.top - q.top) > 0.02) { top.pop(); top.push([mid, q.top], [mid, p.top]); } else top.push([p.u, p.top]);
  }
  if (o.steps.length) {
    const drawn = base.length > 1;
    const stated: typeof base = [{ from: -Infinity, to: Infinity, zIn: 0 }];
    for (const s of [...o.steps].sort((a, b) => a.atIn - b.atIn)) {
      const tail = stated[stated.length - 1];
      if (tail) tail.to = s.atIn;
      stated.push({ from: s.atIn, to: Infinity, zIn: s.riseIn });
    }
    const used = stated.filter((x) => x.to > x.from);
    if (drawn && (used.length !== base.length || used.some((x, i) => Math.abs(x.zIn - (base[i]?.zIn ?? 0)) > 0.1 || (i > 0 && Math.abs(x.from - (base[i]?.from ?? 0)) > 0.6)))) return { refused: "the steps stated are not the steps its base is drawn with" };
    return { shape: { base: used, top }, lowMm, highMm };
  }
  return { shape: { base, top }, lowMm, highMm };
}

export interface TopBeamRun { readonly k: number; readonly on: Span }
/**
 * A bond beam that follows a top that steps or slopes: in the highest whole
 * course under each cell. Where it steps by one course its lower length runs on
 * under the higher one by the lap stated.
 */
export function topBeamRuns(o: { readonly top: readonly Span[]; readonly lines: readonly number[]; readonly first: number; readonly last: number; readonly jointIn: number; readonly lapIn?: number | undefined }): { readonly runs: readonly TopBeamRun[]; readonly lapped: boolean; readonly untied: number } {
  const J = o.jointIn, n = Math.max(1, Math.round((o.last - o.first + J) / CELL_IN));
  const runs: { k: number; on: [number, number] }[] = [];
  for (let c = 0; c < n; c++) {
    const on: [number, number] = [o.first + c * CELL_IN, c === n - 1 ? o.last : o.first + (c + 1) * CELL_IN - J];
    const z = lowest(topOver(o.top, on, Infinity));
    let k = -1;
    while (k + 2 < o.lines.length && (o.lines[k + 2] ?? Infinity) <= z + 0.05) k++;
    const tail = runs[runs.length - 1];
    if (tail && tail.k === k) tail.on[1] = on[1]; else runs.push({ k, on });
  }
  let [lapped, untied] = [false, 0];
  const lap = o.lapIn, own = runs.map((r): Span => [r.on[0], r.on[1]]);
  for (let i = 1; i < runs.length; i++) {
    const [a, b] = [runs[i - 1], runs[i]];
    if (!a || !b) continue;
    const up = b.k > a.k, high = own[up ? i : i - 1] ?? [0, 0];
    if (lap === undefined || Math.abs(a.k - b.k) !== 1 || high[1] - high[0] < lap) { untied++; continue; }
    const cells = Math.ceil((lap + J) / CELL_IN) * CELL_IN;
    if (up) a.on[1] = Math.min(high[1], a.on[1] + cells); else b.on[0] = Math.max(high[0], b.on[0] - cells);
    lapped = true;
  }
  return { runs: runs.filter((r) => r.k >= 0), lapped, untied };
}

/** Where a wall steps, base or top, inside a length. */
export const stepsIn = (s: MasonryShape, [a, b]: Span): number[] => [...new Set([...s.base.slice(1).map((x) => x.from), ...topSteps(s.top).map((x) => x.at)])].filter((u) => u > a + EPS && u < b - EPS).sort((x, y) => x - y);
/**
 * Heights to check a length of wall at: its tallest, its lowest, and some
 * between where its top slopes. A tall strip bends more and a low one is
 * lighter, so neither end of the range is taken to cover the other.
 */
export function heightsOver(s: MasonryShape, [a, b]: Span): number[] {
  const near = 0.01, at = [a + near, b - near, ...[...stepsIn(s, [a, b]), ...s.top.map(([u]) => u).filter((u) => u > a && u < b)].flatMap((u) => [u - near, u + near]), ...[1, 2, 3].map((i) => a + ((b - a) * i) / 4)].filter((u) => u > a && u < b);
  const z = at.map((u) => topAt(s.top, u) - (baseUnder(s, [u - near / 2, u + near / 2]) ?? 0)).sort((x, y) => y - x);
  return z.filter((h, i) => i === 0 || (z[i - 1] ?? 0) - h > 0.1);
}
