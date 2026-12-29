import { solidAcross, type CutRecess, type SolidStretch } from "../hosting/wall-cuts";
import type { Vec2, Wall } from "../types";
import type { LineJoins } from "./solve";

type Segment = readonly [Vec2, Vec2];
interface Column {
  readonly a: number;
  readonly b: number;
  readonly solid: readonly SolidStretch[];
}

/** What a plan draws of a wall cut through its recesses, beside the two faces `joins/plan.ts` draws. */
export interface CutWallPlan {
  /** The poché: one ring per run of wall, so no seam prints where a recess starts. */
  readonly fills: readonly (readonly Vec2[])[];
  /** The back and sides of each recess, and the jambs of each opening. */
  readonly lines: readonly Segment[];
  readonly startCap: readonly Segment[];
  readonly endCap: readonly Segment[];
}

/**
 * The plan of a wall cut through a recess or an opening at a sloping join. The wall is read in columns along its length, each with the
 * stretches that stand across it. A line is drawn wherever one column is solid and the next isn't.
 * Points are x along the wall and y to its left until they are placed.
 */
export function cutWallPlan(wall: Wall, j: LineJoins, gaps: readonly { readonly a: number; readonly b: number }[], recesses: readonly CutRecess[]): CutWallPlan {
  const half = j.widthMm / 2;
  const { startLeft, startRight, endLeft, endRight } = j.faces;
  const [first, last] = [Math.min(startLeft, startRight), Math.max(endLeft, endRight)];
  const endAt = (left: number, right: number) => (y: number): number => right + (left - right) * ((y + half) / j.widthMm);
  const [startX, endX] = [endAt(startLeft, startRight), endAt(endLeft, endRight)];
  /** How far inside each joined end a point is. */
  const inside = [(p: Vec2): number => p.x - startX(p.y), (p: Vec2): number => endX(p.y) - p.x];
  const place = (p: Vec2): Vec2 => ({ x: j.start.x + j.u.x * p.x + j.n.x * p.y, y: j.start.y + j.u.y * p.x + j.n.y * p.y });
  const between = (p: Vec2, q: Vec2, t: number): Vec2 => ({ x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t });

  const lines: Segment[] = [];
  const line = (p: Vec2, q: Vec2): void => {
    let [t0, t1] = [0, 1];
    for (const depth of inside) {
      const [a, b] = [depth(p), depth(q)];
      if (a < 0 && b < 0) return;
      if (a < 0) t0 = Math.max(t0, a / (a - b));
      if (b < 0) t1 = Math.min(t1, a / (a - b));
    }
    if (Math.hypot(q.x - p.x, q.y - p.y) * (t1 - t0) > 0.5) lines.push([place(between(p, q, t0)), place(between(p, q, t1))]);
  };

  const stops = [...new Set([first, last, ...[...gaps, ...recesses].flatMap(({ a, b }) => [a, b]).filter((s) => s > first && s < last)])].sort((a, b) => a - b);
  const columns = stops.slice(1).map((b, i): Column => {
    const a = stops[i] as number;
    const mid = (a + b) / 2;
    return { a, b, solid: gaps.some((g) => mid > g.a && mid < g.b) ? [] : solidAcross(wall, recesses.filter((r) => mid > r.a && mid < r.b)) };
  });

  // The backs of recesses. The wall's own faces are drawn with their breaks, where other walls meet them.
  for (const { a, b, solid } of columns) for (const { from, to } of solid) for (const y of [from, to]) if (Math.abs(y) < half) line({ x: a, y }, { x: b, y });
  // The sides: across each step from one column to the next, wherever only one of the two is solid.
  columns.slice(1).forEach((next, i) => {
    const before = columns[i] as Column;
    const ys = [...new Set([...before.solid, ...next.solid].flatMap((s) => [s.from, s.to]))].sort((a, b) => a - b);
    const stands = (c: Column, y: number): boolean => c.solid.some((s) => y > s.from && y < s.to);
    let from: number | null = null;
    ys.forEach((y, k) => {
      const up = ys[k + 1];
      const drawn = up !== undefined && stands(before, (y + up) / 2) !== stands(next, (y + up) / 2);
      if (drawn) from ??= y;
      else if (from !== null) { line({ x: next.a, y: from }, { x: next.a, y }); from = null; }
    });
  });

  // One ring per run of columns with a single stretch each. Any other column's stretches are rings of their own.
  const rings: Vec2[][] = [];
  let run: Column[] = [];
  const close = (): void => {
    if (run.length > 0) rings.push([...run.flatMap(({ a, b, solid }) => [a, b].map((x) => ({ x, y: (solid[0] as SolidStretch).from }))), ...[...run].reverse().flatMap(({ a, b, solid }) => [b, a].map((x) => ({ x, y: (solid[0] as SolidStretch).to })))]);
    run = [];
  };
  for (const c of columns) {
    if (c.solid.length === 1) { run.push(c); continue; }
    close();
    for (const { from, to } of c.solid) rings.push([{ x: c.a, y: from }, { x: c.b, y: from }, { x: c.b, y: to }, { x: c.a, y: to }]);
  }
  close();
  const fills = rings.map((ring) => inside.reduce<Vec2[]>((poly, depth) => poly.flatMap((p, i) => {
    const q = poly[(i + 1) % poly.length] as Vec2;
    const [a, b] = [depth(p), depth(q)];
    return [...(a >= 0 ? [p] : []), ...(a * b < 0 ? [between(p, q, a / (a - b))] : [])];
  }), ring)).filter((ring) => ring.length >= 3).map((ring) => ring.map(place));

  const cap = (x: (y: number) => number, column: Column | undefined): Segment[] => (column?.solid ?? []).map(({ from, to }) => [place({ x: x(to), y: to }), place({ x: x(from), y: from })]);
  return { fills, lines, startCap: cap(startX, columns[0]), endCap: cap(endX, columns[columns.length - 1]) };
}
