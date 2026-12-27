// SPDX-License-Identifier: Apache-2.0
import { OutlineGrid } from "../outline-grid";

export interface FlatLineworkSegment {
  readonly ax: number;
  readonly ay: number;
  readonly bx: number;
  readonly by: number;
}

/** The item at `i`, which the caller has already bounded; a slip throws instead of reading undefined. */
function itemAt<T>(list: readonly T[], i: number): T {
  const item = list[i];
  if (item === undefined) throw new RangeError(`No item at ${i} of ${list.length}.`);
  return item;
}

const segLen = (s: FlatLineworkSegment) => Math.hypot(s.bx - s.ax, s.by - s.ay);

/** Restore junction spans and closed rectangles in calibrated plan linework, in mm.
 * Rectangle sides index the returned lines, including merged or split spans. */
export function rectangleLinework(segments: readonly FlatLineworkSegment[], options: {
  readonly toleranceMm: number;
  readonly minSideMm: number;
  readonly maxSideMm: number;
}): { lines: readonly FlatLineworkSegment[]; rectangles: readonly LineworkRectangle[] } {
  const { toleranceMm: tol, minSideMm: minSide, maxSideMm: maxSide } = options;
  const lines = withJunctionSpans(mergeCollinear(segments.filter((line) => segLen(line) > 0), tol), tol, maxSide);
  return { lines, rectangles: rectangles(lines, tol, minSide, maxSide) };
}

function nearbyLines(lines: readonly FlatLineworkSegment[], tol: number) {
  const grid = new OutlineGrid(250, () => false, lines.map(({ ax, ay, bx, by }, index) => ({
    outline: [{ x: ax, y: ay }, { x: bx, y: by }], index,
  })));
  return (ax: number, ay: number, bx: number, by: number) => grid.nearBox(
    { x: Math.min(ax, bx) - 2 * tol, y: Math.min(ay, by) - 2 * tol },
    { x: Math.max(ax, bx) + 2 * tol, y: Math.max(ay, by) + 2 * tol },
  );
}

/** Merge collinear lines that touch or overlap into one. */
function mergeCollinear(lines: readonly FlatLineworkSegment[], tol: number): FlatLineworkSegment[] {
  const out: FlatLineworkSegment[] = [];
  const nearby = nearbyLines(lines, tol);
  const used = new Array<boolean>(lines.length).fill(false);
  for (let i = 0; i < lines.length; i++) {
    if (used[i]) continue;
    used[i] = true;
    const l0 = itemAt(lines, i);
    const d0 = segLen(l0) || 1;
    let ux = (l0.bx - l0.ax) / d0;
    let uy = (l0.by - l0.ay) / d0;
    if (ux < -1e-9 || (Math.abs(ux) <= 1e-9 && uy < 0)) {
      ux = -ux;
      uy = -uy;
    }
    const along = (x: number, y: number) => (x - l0.ax) * ux + (y - l0.ay) * uy;
    const off = (x: number, y: number) => -(x - l0.ax) * uy + (y - l0.ay) * ux;
    let lo = Math.min(along(l0.ax, l0.ay), along(l0.bx, l0.by));
    let hi = Math.max(along(l0.ax, l0.ay), along(l0.bx, l0.by));
    let grew = true;
    while (grew) {
      grew = false;
      for (const { index: j } of nearby(l0.ax + ux * lo, l0.ay + uy * lo, l0.ax + ux * hi, l0.ay + uy * hi)) {
        if (used[j]) continue;
        const l = itemAt(lines, j);
        if (Math.abs(off(l.ax, l.ay)) > tol || Math.abs(off(l.bx, l.by)) > tol) continue;
        const a = along(l.ax, l.ay);
        const b = along(l.bx, l.by);
        if (Math.min(a, b) > hi + tol || Math.max(a, b) < lo - tol) continue;
        lo = Math.min(lo, a, b);
        hi = Math.max(hi, a, b);
        used[j] = true;
        grew = true;
      }
    }
    out.push({ ax: l0.ax + lo * ux, ay: l0.ay + lo * uy, bx: l0.ax + hi * ux, by: l0.ay + hi * uy });
  }
  return out;
}

/**
 * The lines, plus each line's spans between the ends of other lines that meet it. A symbol drawn against a longer
 * wall line on the same layer keeps its own back edge: the span between its two corners. Spans longer than
 * `maxSpan` are left out, as no outline read uses them.
 */
function withJunctionSpans(lines: readonly FlatLineworkSegment[], tol: number, maxSpan: number): FlatLineworkSegment[] {
  const nearby = nearbyLines(lines, tol);
  const out: FlatLineworkSegment[] = [...lines];
  lines.forEach((l, k) => {
    const len = segLen(l);
    if (len <= tol) return;
    const ux = (l.bx - l.ax) / len;
    const uy = (l.by - l.ay) / len;
    const stops = new Set<number>();
    // Only endpoints on the interior of this line can make a junction.
    for (const { index: c } of nearby(l.ax, l.ay, l.bx, l.by)) {
      if (c === k) continue;
      const o = itemAt(lines, c);
      for (const [x, y] of [[o.ax, o.ay], [o.bx, o.by]] as const) {
        const along = (x - l.ax) * ux + (y - l.ay) * uy;
        const off = -(x - l.ax) * uy + (y - l.ay) * ux;
        if (Math.abs(off) <= tol && along > tol && along < len - tol) stops.add(Math.round(along * 1000) / 1000);
      }
    }
    if (stops.size === 0) return;
    const at = [0, ...[...stops].sort((a, b) => a - b), len];
    for (let p = 0; p < at.length; p++) {
      for (let q = p + 1; q < at.length; q++) {
        const from = itemAt(at, p);
        const to = itemAt(at, q);
        if ((p === 0 && q === at.length - 1) || to - from <= tol) continue;
        if (to - from > maxSpan + tol) break;
        out.push({ ax: l.ax + ux * from, ay: l.ay + uy * from, bx: l.ax + ux * to, by: l.ay + uy * to });
      }
    }
  });
  return out;
}

export interface LineworkRectangle {
  readonly cx: number;
  readonly cy: number;
  /** Unit vector along the long side. */
  readonly ux: number;
  readonly uy: number;
  readonly long: number;
  readonly short: number;
  readonly sides: readonly number[];
}

/** Line ends bucketed on a grid, so the lines meeting a point are found without scanning every line. */
function endIndex(lines: readonly FlatLineworkSegment[], cellSize: number): (x: number, y: number) => readonly number[] {
  const cell = Math.max(cellSize, 1e-6);
  const key = (gx: number, gy: number) => `${gx},${gy}`;
  const grid = new Map<string, number[]>();
  lines.forEach((l, k) => {
    for (const [x, y] of [[l.ax, l.ay], [l.bx, l.by]] as const) {
      const id = key(Math.floor(x / cell), Math.floor(y / cell));
      const list = grid.get(id);
      if (list) list.push(k);
      else grid.set(id, [k]);
    }
  });
  return (x, y) => {
    const gx = Math.floor(x / cell);
    const gy = Math.floor(y / cell);
    const out = new Set<number>();
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (const k of grid.get(key(gx + dx, gy + dy)) ?? []) out.add(k);
    return [...out];
  };
}

/**
 * Rectangles: two parallel lines with the same extent, joined at both ends by lines across. Only sides from
 * `minSide` to `maxSide` are tried, each line is paired only with lines of about its own length, and the lines
 * across are looked up by their ends rather than by scanning every line.
 */
function rectangles(lines: readonly FlatLineworkSegment[], tol: number, minSide: number, maxSide: number): LineworkRectangle[] {
  const found: LineworkRectangle[] = [];
  const near = (x: number, y: number, px: number, py: number) => Math.hypot(x - px, y - py) <= tol;
  const joins = (k: number, p: readonly [number, number], q: readonly [number, number]) => {
    const l = itemAt(lines, k);
    return (near(l.ax, l.ay, p[0], p[1]) && near(l.bx, l.by, q[0], q[1])) || (near(l.ax, l.ay, q[0], q[1]) && near(l.bx, l.by, p[0], p[1]));
  };
  const endsNear = endIndex(lines, tol);
  const joining = (i: number, j: number, p: readonly [number, number], q: readonly [number, number]) =>
    endsNear(p[0], p[1]).filter((k) => k !== i && k !== j && joins(k, p, q)).sort((x, y) => x - y)[0] ?? -1;
  const byLength = lines
    .map((l, k) => ({ k, len: segLen(l) }))
    .filter((e) => e.len > tol && e.len >= minSide - tol && e.len <= maxSide + tol)
    .sort((x, y) => x.len - y.len || x.k - y.k);
  const rank = new Map(byLength.map(({ k }, n) => [k, n]));
  const seen = new Set<string>();
  for (let m = 0; m < byLength.length; m++) {
    const { k: i, len: la } = itemAt(byLength, m);
    const a = itemAt(lines, i);
    const ux = (a.bx - a.ax) / la;
    const uy = (a.by - a.ay) / la;
    // Follow a joining edge to the opposite side. Equal-length hatch lines
    // with no join never need to be paired against one another.
    const opposite = new Set<number>();
    for (const side of endsNear(a.ax, a.ay)) {
      if (side === i) continue;
      const l = itemAt(lines, side);
      const atStart = near(l.ax, l.ay, a.ax, a.ay);
      if (!atStart && !near(l.bx, l.by, a.ax, a.ay)) continue;
      for (const index of endsNear(atStart ? l.bx : l.ax, atStart ? l.by : l.ay)) {
        const n = rank.get(index);
        if (n !== undefined && n > m && itemAt(byLength, n).len - la <= tol) opposite.add(n);
      }
    }
    for (const n of [...opposite].sort((x, y) => x - y)) {
      const { k: j, len: lb } = itemAt(byLength, n);
      const b = itemAt(lines, j);
      if (Math.abs(((b.bx - b.ax) / lb) * uy - ((b.by - b.ay) / lb) * ux) > 0.01) continue;
      // b's ends, matched to a's start and end by which lies across from which.
      const across = (x: number, y: number) => (x - a.ax) * ux + (y - a.ay) * uy;
      const [bs, be]: [readonly [number, number], readonly [number, number]] =
        Math.abs(across(b.ax, b.ay)) <= tol ? [[b.ax, b.ay], [b.bx, b.by]] : [[b.bx, b.by], [b.ax, b.ay]];
      if (Math.abs(across(bs[0], bs[1])) > tol || Math.abs(across(be[0], be[1]) - la) > tol) continue;
      const gap = Math.abs(-(bs[0] - a.ax) * uy + (bs[1] - a.ay) * ux);
      if (gap <= tol || gap < minSide - tol || gap > maxSide + tol) continue;
      const start = joining(i, j, [a.ax, a.ay], bs);
      if (start < 0) continue;
      const end = joining(i, j, [a.bx, a.by], be);
      if (end < 0) continue;
      const key = [i, j, start, end].sort((x, y) => x - y).join(",");
      if (seen.has(key)) continue;
      seen.add(key);
      const cx = (a.ax + a.bx + bs[0] + be[0]) / 4;
      const cy = (a.ay + a.by + bs[1] + be[1]) / 4;
      const sides = [i, j, start, end];
      if (la >= gap) found.push({ cx, cy, ux, uy, long: la, short: gap, sides });
      else {
        const nx = (bs[0] - a.ax) / gap;
        const ny = (bs[1] - a.ay) / gap;
        found.push({ cx, cy, ux: nx, uy: ny, long: gap, short: la, sides });
      }
    }
  }
  return found;
}
