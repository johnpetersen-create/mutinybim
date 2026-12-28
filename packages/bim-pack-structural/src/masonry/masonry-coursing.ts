// SPDX-License-Identifier: Apache-2.0
import { CELL_IN, COURSE_IN, HALF_COURSE_IN } from "./masonry-units";

/** Lengths along a wall, and how one course's run is split into units. Inches. */

export const EPS = 1e-4;
/** The shortest piece left in a wall. Anything shorter is taken out of the unit beside it. */
export const LEAST_PIECE_IN = 2;

export type Span = readonly [number, number];
export const cutOut = (from: readonly Span[], cuts: readonly Span[]): Span[] => cuts.reduce<Span[]>((runs, [a, b]) => runs.flatMap(([s, e]) => (b <= s + EPS || a >= e - EPS ? [[s, e] as Span] : [...(a > s + EPS ? [[s, a] as Span] : []), ...(b < e - EPS ? [[b, e] as Span] : [])])), [...from]);
export const inside = (x: number, [a, b]: Span) => x > a - EPS && x < b + EPS;
export const meets = ([a, b]: Span, [s, e]: Span, by = EPS) => s < b - by && e > a + by;
export const common = (a: readonly Span[], b: readonly Span[]): Span[] => a.flatMap(([s, e]) => b.map(([x, y]): Span => [Math.max(s, x), Math.min(e, y)]).filter(([x, y]) => y - x > EPS));

export interface RunSplit {
  /** Where the bond's marks are counted from, at or before the run. */
  readonly from: number;
  readonly jointIn: number;
  /** Units of this course start on every other mark, except inside these, where they start on each. */
  readonly each: readonly Span[];
  /** A unit has to end at these. */
  readonly edges: ReadonlySet<number>;
  /** Half a unit with its joint. */
  readonly halfIn?: number;
}

/** Where a run's units start, each one joint past the end of the one before, and one joint past the run's end. */
export function splitRun([s, e]: Span, o: RunSplit): number[] {
  const J = o.jointIn, half = o.halfIn ?? CELL_IN, whole = 2 * half;
  const marks = [s];
  const nominalEnd = e + J;
  const edges = new Set([...o.edges].filter((x) => x > s + EPS && x < nominalEnd - EPS));
  for (let x = o.from; x < nominalEnd - EPS; x += half) {
    const every = o.each.some(([a, b]) => x > a + EPS && x < b - EPS);
    if (x > s + EPS && (every || Math.round((x - o.from) / half) % 2 === 0)) marks.push(x);
  }
  marks.push(...edges, nominalEnd);
  marks.sort((a, b) => a - b);
  const pts = marks.filter((x, i) => i === 0 || x - (marks[i - 1] ?? 0) > EPS);
  const keep = (x: number) => edges.has(x);
  // A sliver goes into the unit beside it, split so neither piece is short.
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1] ?? 0, b = pts[i] ?? 0;
    if (b - a - J >= LEAST_PIECE_IN - EPS) continue;
    const lastPiece = i === pts.length - 1;
    const at = lastPiece ? i - 1 : i;
    const other = lastPiece ? pts[i - 2] : pts[i + 1];
    if (other === undefined || keep(pts[at] ?? 0)) {
      // Against a lintel's end the piece goes into the one before it instead.
      const [mark, before] = [pts[i - 1] ?? 0, pts[i - 2]];
      if (before === undefined || keep(mark)) continue;
      if (b - before <= whole + EPS) { pts.splice(i - 1, 1); i -= 2; } else pts[i - 1] = b - half;
      continue;
    }
    const [lo, hi] = lastPiece ? [other, b] : [a, other];
    pts[at] = hi - lo <= whole + EPS ? NaN : lastPiece ? hi - half : lo + half;
    if (Number.isNaN(pts[at] ?? 0)) { pts.splice(at, 1); i--; }
  }
  return pts;
}

export interface HalfHighCourses {
  /** Tops of the half-high courses over the wall's base, or "top" for the last one under the wall's top. */
  readonly at: readonly ("top" | number)[];
}
const NEAR = 0.05;

/** The bed lines of a wall from its base up: 8 in courses, and a 4 in one wherever its top is stated. */
export function courseLines(heightIn: number, halfHigh?: HalfHighCourses): { readonly lines: readonly number[]; readonly unplaced: readonly ("top" | number)[] } {
  if (!halfHigh) return { lines: Array.from({ length: Math.max(0, Math.floor(heightIn / COURSE_IN + 1e-3)) + 1 }, (_, k) => k * COURSE_IN), unplaced: [] };
  const left = [...halfHigh.at];
  const lines = [0];
  const take = (z: number) => { const i = left.findIndex((a) => a !== "top" && Math.abs(a - z) < NEAR); if (i >= 0) left.splice(i, 1); return i >= 0; };
  for (;;) {
    const z = lines[lines.length - 1] ?? 0;
    if (z + HALF_COURSE_IN <= heightIn + 0.008 && take(z + HALF_COURSE_IN)) lines.push(z + HALF_COURSE_IN);
    else if (z + COURSE_IN <= heightIn + 0.008) lines.push(z + COURSE_IN);
    else { const t = left.indexOf("top"); if (t >= 0 && z + HALF_COURSE_IN <= heightIn + 0.008) { left.splice(t, 1); lines.push(z + HALF_COURSE_IN); } break; }
  }
  return { lines, unplaced: left };
}
/** The course whose top is at a height, counted from 0, or -1. */
export const courseWithTop = (lines: readonly number[], topIn: number): number => lines.findIndex((z, i) => i > 0 && Math.abs(z - topIn) < 0.08) - 1;
/** Whether two walls' courses line up as far as both go. */
export const sameCourses = (a: readonly number[], b: readonly number[]): boolean => a.every((z, i) => b[i] === undefined || Math.abs(z - (b[i] ?? 0)) < NEAR);
