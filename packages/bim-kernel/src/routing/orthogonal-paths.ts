// SPDX-License-Identifier: Apache-2.0
/**
 * A bounded search for level, square paths between two points that keep a
 * distance from plan outlines. It proposes paths. It proves nothing about them:
 * the caller builds each one and measures the bodies that result.
 *
 * Legs run on lines through the two ends and past each outline's sides, just
 * over the distance kept and a little further out, where a wide bend no longer
 * cuts the outline's corner. The search returns the shortest path for each way round the
 * outlines, and a longer one round the same way only when it turns less. Of
 * paths as long as each other, it takes the one with the longest first and last
 * legs, so a way round something starts near it and not at the path's start.
 *
 * Finding none within the bounds doesn't show that none exists: a path off
 * those lines, at another height or with more turns isn't tried.
 */
import { segmentOutlineDistance } from "../circulation/path-of-travel";
import { polygonBounds } from "../drawing/polygon-clip";
import type { Vec2 } from "../types";

export interface OrthogonalPathObstacle {
  /** Convex, counter-clockwise. */
  readonly outline: readonly Vec2[];
  /** What the path starts or ends on: the leg that joins it may touch it, no other. */
  readonly joins?: "start" | "end";
}

export interface OrthogonalPathInput {
  readonly start: Vec2;
  readonly end: Vec2;
  /** Unit vector the path leaves the start along. Absent: any of the four. */
  readonly leave?: Vec2;
  /** Unit vector the end faces, out toward the path. Absent: any of the four. */
  readonly endFaces?: Vec2;
  /** The whole path stays in this box. */
  readonly region: { readonly min: Vec2; readonly max: Vec2 };
  readonly obstacles: readonly OrthogonalPathObstacle[];
  /** Distance kept from every outline. */
  readonly keepMm: number;
  /** Centreline radius of a 90° bend, which takes this much off each leg it joins. */
  readonly bendRadiusMm: number;
  /** Shortest leg, corner to corner. A leg is also never shorter than its bends take. */
  readonly minLegMm: number;
  /** Straight length remaining between bend tangencies, or from a tangent to an endpoint. */
  readonly minStraightMm?: number;
  readonly maxBends: number;
  readonly maxPaths: number;
  /** Legs tried before the search stops (default 300,000). */
  readonly maxTries?: number;
}

export interface OrthogonalPath {
  /** Both ends and each corner. */
  readonly points: readonly Vec2[];
  /** Along the centreline, round the bends. */
  readonly lengthMm: number;
  readonly bends: number;
}

export interface OrthogonalPaths {
  /** Shortest first, then fewest bends. */
  readonly paths: readonly OrthogonalPath[];
  /** False when the search stopped at maxPaths or maxTries, or left out lines past the nearest outlines. */
  readonly exhausted: boolean;
}

const EPS = 0.01;
const MAX_LINED_OUTLINES = 40;
/** Straight chords stand in for a bend's arc. The bodies are measured later. */
const ARC_CHORDS = 6;
/** How far a chord cuts inside its arc, for each unit of radius. */
const CHORD_CUT = 1 - Math.cos(Math.PI / (4 * ARC_CHORDS));
const DIRS = [{ x: 1, y: 0 }, { x: 0, y: 1 }, { x: -1, y: 0 }, { x: 0, y: -1 }] as const;

interface Boxed { readonly outline: readonly Vec2[]; readonly joins?: "start" | "end"; readonly x0: number; readonly y0: number; readonly x1: number; readonly y1: number }
interface Side { readonly counts: readonly number[]; readonly key: string }
interface Label { readonly i: number; readonly j: number; readonly dir: number; readonly bends: number; readonly length: number; /** No path through here is shorter than this. */ readonly atLeast: number; /** Length between the first and last bends. */ readonly middle: number; readonly side: Side; readonly from: Label | null }

const boxed = (o: OrthogonalPathObstacle): Boxed[] => {
  const bounds = polygonBounds(o.outline);
  return bounds ? [{ ...o, x0: bounds.min.x, y0: bounds.min.y, x1: bounds.max.x, y1: bounds.max.y }] : [];
};

function lines(values: readonly number[], lo: number, hi: number, exact: readonly number[]): number[] {
  const out = exact.filter((v) => v >= lo - EPS && v <= hi + EPS);
  for (const v of values) if (v >= lo - EPS && v <= hi + EPS && !out.some((o) => Math.abs(o - v) < 0.5)) out.push(v);
  return [...new Set(out)].sort((a, b) => a - b);
}

function crossesItself(p: readonly Vec2[]): boolean {
  const meets = (a: Vec2, b: Vec2, c: Vec2, d: Vec2) =>
    Math.min(a.x, b.x) <= Math.max(c.x, d.x) + EPS && Math.min(c.x, d.x) <= Math.max(a.x, b.x) + EPS &&
    Math.min(a.y, b.y) <= Math.max(c.y, d.y) + EPS && Math.min(c.y, d.y) <= Math.max(a.y, b.y) + EPS;
  for (let i = 0; i + 1 < p.length; i++) for (let j = i + 2; j + 1 < p.length; j++) if (meets(p[i] as Vec2, p[i + 1] as Vec2, p[j] as Vec2, p[j + 1] as Vec2)) return true;
  return false;
}

interface Queued { readonly label: Label; readonly n: number }

/** Labels in order of the shortest they could end up, then bends, then length off the end legs, then the order found, so the same input always gives the same paths. */
class Queue {
  private readonly heap: Queued[] = [];
  private n = 0;
  private before(a: Queued, b: Queued): boolean {
    const d = a.label.atLeast - b.label.atLeast;
    if (Math.abs(d) > 1e-6) return d < 0;
    if (a.label.bends !== b.label.bends) return a.label.bends < b.label.bends;
    const m = a.label.middle - b.label.middle;
    return Math.abs(m) > 1e-6 ? m < 0 : a.n < b.n;
  }
  push(label: Label): void {
    const h = this.heap, item = { label, n: this.n++ };
    let i = h.length;
    h.push(item);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (!this.before(item, h[p] as Queued)) break;
      h[i] = h[p] as Queued; i = p;
    }
    h[i] = item;
  }
  pop(): Label | undefined {
    const h = this.heap, top = h[0], last = h.pop();
    if (!top || !last) return undefined;
    if (h.length) {
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= h.length) break;
        if (c + 1 < h.length && this.before(h[c + 1] as Queued, h[c] as Queued)) c++;
        if (!this.before(h[c] as Queued, last)) break;
        h[i] = h[c] as Queued; i = c;
      }
      h[i] = last;
    }
    return top.label;
  }
}

export function orthogonalPaths(input: OrthogonalPathInput): OrthogonalPaths {
  const { start, end, region, keepMm: keep, bendRadiusMm: radius, minLegMm: minLeg, maxBends, maxPaths } = input;
  const maxTries = input.maxTries ?? 300_000;
  const nothing = { paths: [], exhausted: true };
  const insideRegion = (p: Vec2) => p.x >= region.min.x - EPS && p.x <= region.max.x + EPS && p.y >= region.min.y - EPS && p.y <= region.max.y + EPS;
  if (!insideRegion(start) || !insideRegion(end) || maxPaths < 1) return nothing;

  const obstacles = input.obstacles.flatMap(boxed).filter((o) => o.x1 >= region.min.x - keep && o.x0 <= region.max.x + keep && o.y1 >= region.min.y - keep && o.y0 <= region.max.y + keep);
  // Lines stand this far off an outline: the distance kept, and what a bend's chords cut inside its arc.
  const off = keep + radius * CHORD_CUT;
  // Where both legs of a bend stand `corner` off a corner, or one stands `off` it and the other `wide`, the arc keeps its distance.
  const corner = Math.max(off, (off + radius * (Math.SQRT2 - 1)) / Math.SQRT2);
  const wide = Math.max(off, radius);
  const straight = Math.max(0, input.minStraightMm ?? 0);
  const endLeg = Math.max(minLeg, radius + straight), midLeg = Math.max(minLeg, 2 * radius + straight);
  const lined = [...obstacles].map((o) => ({ o, d: segmentOutlineDistance(start, end, o.outline) })).sort((a, b) => a.d - b.d || a.o.x0 - b.o.x0 || a.o.y0 - b.o.y0);
  let exhausted = lined.length <= MAX_LINED_OUTLINES;
  const near = lined.slice(0, MAX_LINED_OUTLINES).map((l) => l.o);
  const around = (a: number, b: number) => [a, b].flatMap((v) => [v - endLeg, v + endLeg, v - midLeg, v + midLeg]);
  const past = (lo: (o: Boxed) => number, hi: (o: Boxed) => number) => near.flatMap((o) => [lo(o) - off, hi(o) + off, lo(o) - corner, hi(o) + corner, lo(o) - wide, hi(o) + wide]);
  const xs = lines([...past((o) => o.x0, (o) => o.x1), ...around(start.x, end.x)], region.min.x, region.max.x, [start.x, end.x]);
  const ys = lines([...past((o) => o.y0, (o) => o.y1), ...around(start.y, end.y)], region.min.y, region.max.y, [start.y, end.y]);
  const at = (i: number, j: number): Vec2 => ({ x: xs[i] as number, y: ys[j] as number });
  const si = xs.indexOf(start.x), sj = ys.indexOf(start.y), ei = xs.indexOf(end.x), ej = ys.indexOf(end.y);

  /** 1: something in the way. 2: only what the start joins. 4: only what the end joins. */
  const met = (a: Vec2, b: Vec2): number => {
    let bits = 0;
    const x0 = Math.min(a.x, b.x) - keep, x1 = Math.max(a.x, b.x) + keep, y0 = Math.min(a.y, b.y) - keep, y1 = Math.max(a.y, b.y) + keep;
    for (const o of obstacles) {
      if (o.x1 < x0 || o.x0 > x1 || o.y1 < y0 || o.y0 > y1) continue;
      if (segmentOutlineDistance(a, b, o.outline) < keep - EPS) bits |= o.joins === "start" ? 2 : o.joins === "end" ? 4 : 1;
    }
    return bits;
  };
  const steps = new Map<number, number>();
  const step = (i: number, j: number, vertical: boolean): number => {
    const key = (i * ys.length + j) * 2 + (vertical ? 1 : 0);
    let bits = steps.get(key);
    if (bits === undefined) steps.set(key, (bits = met(at(i, j), vertical ? at(i, j + 1) : at(i + 1, j))));
    return bits;
  };
  const bends = new Map<number, boolean>();
  const bendClear = (i: number, j: number, from: number, to: number): boolean => {
    const key = ((i * ys.length + j) * 4 + from) * 4 + to;
    let ok = bends.get(key);
    if (ok === undefined) {
      const p = at(i, j), a = DIRS[from] as Vec2, b = DIRS[to] as Vec2;
      const center = { x: p.x + (b.x - a.x) * radius, y: p.y + (b.y - a.y) * radius };
      const arc = Array.from({ length: ARC_CHORDS + 1 }, (_, n) => {
        const t = (n / ARC_CHORDS) * (Math.PI / 2);
        return { x: center.x - b.x * radius * Math.cos(t) + a.x * radius * Math.sin(t), y: center.y - b.y * radius * Math.cos(t) + a.y * radius * Math.sin(t) };
      });
      ok = arc.slice(1).every((q, n) => met(arc[n] as Vec2, q) === 0);
      bends.set(key, ok);
    }
    return ok;
  };
  /** Which side of each outline the path has passed, counted where it crosses a line drawn up from the outline's middle. */
  // A vertical step or one that crosses no centre line keeps the exact same
  // state. Share its counts and comparison key across every such candidate.
  const zeros = obstacles.map(() => 0);
  const origin: Side = { counts: zeros, key: zeros.join(",") };
  const passed = (side: Side, a: Vec2, b: Vec2): Side => {
    if (a.y !== b.y) return side;
    const lo = Math.min(a.x, b.x), hi = Math.max(a.x, b.x);
    let counts: number[] | undefined;
    for (const [n, o] of obstacles.entries()) {
      const cx = (o.x0 + o.x1) / 2;
      if (a.y <= (o.y0 + o.y1) / 2 || cx < lo || cx >= hi) continue;
      counts ??= [...side.counts];
      counts[n] = (side.counts[n] ?? 0) + (b.x > a.x ? 1 : -1);
    }
    return counts ? { counts, key: counts.join(",") } : side;
  };

  const same = (a: Vec2 | undefined, b: Vec2, sign: 1 | -1) => !a || (Math.abs(a.x - sign * b.x) < 1e-4 && Math.abs(a.y - sign * b.y) < 1e-4);
  const queue = new Queue();
  const settled = new Map<string, Label[]>();
  const found = new Map<string, number>();
  const paths: OrthogonalPath[] = [];
  let tries = 0;
  const saved = radius * (2 - Math.PI / 2);

  /** Turns a path may still make after a leg that way, for the last leg to run the way the end faces. */
  const turnsLeft = (bends: number, vertical: boolean): number => {
    const left = maxBends - bends;
    return input.endFaces && (Math.abs(input.endFaces.x) < 0.5) !== (vertical !== (left % 2 === 1)) ? left - 1 : left;
  };

  const grow = (from: Label | null, dir: number): void => {
    const d = DIRS[dir] as Vec2, vertical = d.x === 0;
    const i0 = from?.i ?? si, j0 = from?.j ?? sj, a = at(i0, j0);
    const count = from ? from.bends + 1 : 0;
    let bits = 0;
    for (let n = 1; ; n++) {
      const i = i0 + d.x * n, j = j0 + d.y * n;
      if (i < 0 || j < 0 || i >= xs.length || j >= ys.length) return;
      bits |= step(vertical ? i : Math.min(i, i - d.x), vertical ? Math.min(j, j - d.y) : j, vertical);
      if (bits & 1 || (from && bits & 2)) return;
      if (++tries > maxTries) return;
      const b = at(i, j), atEnd = i === ei && j === ej;
      const left = atEnd ? 0 : turnsLeft(count, vertical);
      if (!atEnd && (bits & 4 || left < 1 || (left === 1 && (vertical ? j !== ej : i !== ei)))) continue;
      const leg = Math.abs(b.x - a.x) + Math.abs(b.y - a.y);
      if (leg < (from && !atEnd ? midLeg : from || !atEnd ? endLeg : Math.max(minLeg, straight)) - EPS) continue;
      if (atEnd && !same(input.endFaces, d, -1)) continue;
      const length = (from?.length ?? 0) + leg - (from ? saved : 0);
      queue.push({ i, j, dir, bends: count, length, atLeast: length + Math.abs(end.x - b.x) + Math.abs(end.y - b.y) - left * saved, middle: from ? from.middle + (atEnd ? 0 : leg) : 0, side: passed(from?.side ?? origin, a, b), from });
    }
  };
  DIRS.forEach((d, dir) => { if (same(input.leave, d, 1)) grow(null, dir); });

  for (let label = queue.pop(); label; label = queue.pop()) {
    const side = label.side.key;
    if (label.i === ei && label.j === ej) {
      if ((found.get(side) ?? Infinity) <= label.bends) continue;
      const points: Vec2[] = [];
      for (let l: Label | null = label; l; l = l.from) points.unshift(at(l.i, l.j));
      points.unshift(at(si, sj));
      if (crossesItself(points)) continue;
      found.set(side, label.bends);
      if (paths.length >= maxPaths) { exhausted = false; break; }
      paths.push({ points, lengthMm: label.length, bends: label.bends });
      continue;
    }
    const state = `${label.i},${label.j},${label.dir},${side}`;
    const been = settled.get(state) ?? [];
    if (been.some((b) => b.bends <= label.bends && b.length <= label.length + 1e-6)) continue;
    settled.set(state, [...been, label]);
    if (tries > maxTries) { exhausted = false; break; }
    for (const turn of [1, 3]) {
      const dir = (label.dir + turn) % 4;
      if (bendClear(label.i, label.j, label.dir, dir)) grow(label, dir);
    }
  }
  if (tries > maxTries) exhausted = false;
  return { paths, exhausted };
}
