// SPDX-License-Identifier: Apache-2.0

import type { Vec2 } from "../types";

/** Coordinates are read to a thousandth of a millimetre, so a turned plan meets itself exactly. */
const GRID_MM = 1e-3;
/** Two spans carry on as one piece when their side bends by less than this (mm). */
const STRAIGHT_MM = 1;

interface Edge {
  readonly low: Vec2;
  readonly high: Vec2;
  /** 0 is the outline itself; every other number is one cover. */
  readonly ring: number;
}

/** A trapezoid between two plan heights, its sides given at the bottom and top. */
interface Band {
  readonly y0: number;
  readonly left0: number;
  readonly right0: number;
  y1: number;
  left1: number;
  right1: number;
}

const xAt = (e: Edge, y: number): number => e.low.x + ((e.high.x - e.low.x) * (y - e.low.y)) / (e.high.y - e.low.y);

/** The turn, within 45°, that lays the outline's longest edge along an axis. */
function squaringTurn(outline: readonly Vec2[]): number {
  let longest = 0;
  let angle = 0;
  outline.forEach((a, i) => {
    const b = outline[(i + 1) % outline.length] ?? a;
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    if (length <= longest + GRID_MM) return;
    longest = length;
    angle = Math.atan2(b.y - a.y, b.x - a.x);
  });
  const quarter = Math.PI / 2;
  const turn = angle - Math.round(angle / quarter) * quarter;
  return Math.abs(turn) < 1e-9 ? 0 : turn;
}

/**
 * The parts of `outline` that no cover lies over, as counter-clockwise
 * trapezoids that do not overlap. Unlike `uncoveredPolygonPieces`, covers may
 * overlap one another and reach past the outline, as rooms on several storeys
 * do. Pieces run along the outline's longest edge, so a turned building gives
 * the same few pieces as a square one.
 */
export function planPiecesOutside(outline: readonly Vec2[], covers: readonly (readonly Vec2[])[]): Vec2[][] {
  const turn = squaringTurn(outline);
  const cos = Math.cos(turn);
  const sin = Math.sin(turn);
  const snap = (v: number) => Math.round(v * 1000) / 1000;
  const inward = (p: Vec2): Vec2 => ({ x: snap(p.x * cos + p.y * sin), y: snap(p.y * cos - p.x * sin) });
  const outward = (p: Vec2): Vec2 => (turn === 0 ? p : { x: p.x * cos - p.y * sin, y: p.x * sin + p.y * cos });

  const rim = outline.map(inward);
  const rimMinX = rim.reduce((m, p) => Math.min(m, p.x), Infinity);
  const rimMaxX = rim.reduce((m, p) => Math.max(m, p.x), -Infinity);
  const rimMinY = rim.reduce((m, p) => Math.min(m, p.y), Infinity);
  const rimMaxY = rim.reduce((m, p) => Math.max(m, p.y), -Infinity);

  const edges: Edge[] = [];
  const stops = new Set<number>();
  const addRing = (ring: readonly Vec2[], id: number): void => {
    ring.forEach((a, i) => {
      const b = ring[(i + 1) % ring.length] ?? a;
      if (a.y >= rimMinY && a.y <= rimMaxY) stops.add(a.y);
      if (a.y === b.y || Math.max(a.y, b.y) <= rimMinY || Math.min(a.y, b.y) >= rimMaxY) return;
      edges.push(a.y < b.y ? { low: a, high: b, ring: id } : { low: b, high: a, ring: id });
    });
  };
  addRing(rim, 0);
  covers.forEach((cover, i) => {
    const ring = cover.map(inward);
    if (ring.every((p) => p.x <= rimMinX) || ring.every((p) => p.x >= rimMaxX)) return;
    if (ring.every((p) => p.y <= rimMinY) || ring.every((p) => p.y >= rimMaxY)) return;
    addRing(ring, i + 1);
  });

  // Where two sides cross, the order from left to right changes, so stop there too.
  edges.sort((a, b) => a.low.y - b.low.y);
  for (let i = 0; i < edges.length; i++) {
    const a = edges[i];
    if (!a) continue;
    for (let j = i + 1; j < edges.length; j++) {
      const b = edges[j];
      if (!b || b.low.y >= a.high.y) break;
      if (a.low.x === a.high.x && b.low.x === b.high.x) continue;
      const from = b.low.y;
      const to = Math.min(a.high.y, b.high.y);
      const gap0 = xAt(a, from) - xAt(b, from);
      const gap1 = xAt(a, to) - xAt(b, to);
      if (gap0 * gap1 >= 0) continue;
      const y = from + ((to - from) * gap0) / (gap0 - gap1);
      if (y > rimMinY && y < rimMaxY) stops.add(y);
    }
  }

  const done: Band[] = [];
  let open: Band[] = [];
  let active: Edge[] = [];
  let next = 0;
  let y0: number | undefined;
  for (const y1 of [...stops].sort((a, b) => a - b)) {
    if (y0 === undefined) {
      y0 = y1;
      continue;
    }
    if (y1 - y0 < GRID_MM / 2) continue;
    const bottom = y0;
    const middle = (bottom + y1) / 2;
    active = active.filter((e) => e.high.y > middle);
    for (let e = edges[next]; e && e.low.y < middle; e = edges[++next]) if (e.high.y > middle) active.push(e);
    const sides = active.map((edge) => ({ edge, x: xAt(edge, middle) })).sort((a, b) => a.x - b.x);

    const spans: Band[] = [];
    const inside = new Set<number>();
    sides.forEach(({ edge, x }, i) => {
      if (!inside.delete(edge.ring)) inside.add(edge.ring);
      const right = sides[i + 1];
      if (!right || right.x - x < GRID_MM || !inside.has(0) || inside.size > 1) return;
      spans.push({ y0: bottom, y1, left0: xAt(edge, bottom), left1: xAt(edge, y1), right0: xAt(right.edge, bottom), right1: xAt(right.edge, y1) });
    });

    const carried: Band[] = [];
    for (const span of spans) {
      const straight = (start: number, end: number, x0: number, x1: number, from: number): boolean =>
        Math.abs(end - x0) < GRID_MM * 2 &&
        Math.abs(start + ((x1 - start) * (bottom - from)) / (y1 - from) - end) < STRAIGHT_MM;
      const below = open.find((b) => b.y1 === bottom &&
        straight(b.left0, b.left1, span.left0, span.left1, b.y0) && straight(b.right0, b.right1, span.right0, span.right1, b.y0));
      if (!below) {
        carried.push(span);
        continue;
      }
      open.splice(open.indexOf(below), 1);
      below.y1 = y1;
      below.left1 = span.left1;
      below.right1 = span.right1;
      carried.push(below);
    }
    done.push(...open);
    open = carried;
    y0 = y1;
  }
  done.push(...open);
  return done
    .sort((a, b) => a.y0 - b.y0 || a.left0 - b.left0)
    .map((b) => {
      const ring = [{ x: b.left0, y: b.y0 }];
      if (b.right0 - b.left0 >= GRID_MM) ring.push({ x: b.right0, y: b.y0 });
      ring.push({ x: b.right1, y: b.y1 });
      if (b.right1 - b.left1 >= GRID_MM) ring.push({ x: b.left1, y: b.y1 });
      return ring.map(outward);
    });
}
