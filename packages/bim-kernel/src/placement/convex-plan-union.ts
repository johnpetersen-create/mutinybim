// SPDX-License-Identifier: Apache-2.0
import { polygonBounds } from "../drawing/polygon-clip";
import { convexHullCcw } from "../geometry";
import type { Vec2 } from "../types";
import { convexIntersection, signedPolygonArea } from "./area-pieces";

type Bounds = { min: Vec2; max: Vec2 };
type Side = { a: Vec2; b: Vec2; dx: number; dy: number; length: number };
type Piece = Bounds & { sides: Side[]; id: number };
type Tree = Bounds & ({ left: Tree; right: Tree } | Piece);
const EPS = 1e-7; // mm

function required<T>(items: readonly T[], i: number): T {
  const item = items[i];
  if (item === undefined) throw new RangeError("Incomplete footprint boundary.");
  return item;
}

// Adjacent samples tend to stay near one another. Keep this order when
// bounding ranges so a long winding route needs no global pairwise scan.
function tree(pieces: Piece[], lo: number, hi: number): Tree {
  if (hi === lo + 1) return required(pieces, lo);
  const mid = Math.floor((lo + hi) / 2);
  const left = tree(pieces, lo, mid);
  const right = tree(pieces, mid, hi);
  return {
    left, right,
    min: { x: Math.min(left.min.x, right.min.x), y: Math.min(left.min.y, right.min.y) },
    max: { x: Math.max(left.max.x, right.max.x), y: Math.max(left.max.y, right.max.y) },
  };
}

function nearby(root: Tree, p: Piece, result: Piece[]): void {
  if (p.min.x > root.max.x || p.min.y > root.max.y || p.max.x < root.min.x || p.max.y < root.min.y) return;
  if ("left" in root) {
    nearby(root.left, p, result);
    nearby(root.right, p, result);
  } else if (p !== root) result.push(root);
}

/** Part of a side covered by a convex piece. Interior is to the left of every edge. */
function subtract(s: Side, owner: number, p: Piece, visible: number[]): void {
  let from = 0;
  let to = 1;
  for (const e of p.sides) {
    const tolerance = e.length * EPS;
    const a = e.dx * (s.a.y - e.a.y) - e.dy * (s.a.x - e.a.x);
    const b = e.dx * (s.b.y - e.a.y) - e.dy * (s.b.x - e.a.x);
    if (a < -tolerance && b < -tolerance) return;
    if (Math.abs(a) <= tolerance && Math.abs(b) <= tolerance) {
      // A shared outer boundary belongs to the first piece. A seam with
      // opposing directions disappears from both pieces.
      if (owner < p.id && e.dx * s.dx + e.dy * s.dy > 0) return;
    } else if (a < -tolerance) from = Math.max(from, a / (a - b));
    else if (b < -tolerance) to = Math.min(to, a / (a - b));
    if (from >= to) return;
  }
  // Remaining parametric intervals, in order. Most samples clip a
  // side from one end only, or consume it completely.
  for (let i = visible.length - 2; i >= 0; i -= 2) {
    const lo = required(visible, i);
    const hi = required(visible, i + 1);
    if (to <= lo || from >= hi) continue;
    if (from > lo && to < hi) visible.splice(i + 1, 0, from, to);
    else if (from > lo) visible[i + 1] = from;
    else if (to < hi) visible[i] = to;
    else visible.splice(i, 2);
  }
}

type Edge = { a: Vec2; b: Vec2; used: boolean };
function exposedEdges(root: Tree, p: Piece, out: Edge[]): void {
  const neighbors: Piece[] = [];
  nearby(root, p, neighbors);
  for (const s of p.sides) {
    const visible = [0, 1];
    const left = Math.min(s.a.x, s.b.x), right = Math.max(s.a.x, s.b.x);
    const bottom = Math.min(s.a.y, s.b.y), top = Math.max(s.a.y, s.b.y);
    for (const n of neighbors) {
      if (left > n.max.x || bottom > n.max.y || right < n.min.x || top < n.min.y) continue;
      subtract(s, p.id, n, visible);
      if (visible.length === 0) break;
    }
    const at = (t: number) => t === 0 ? s.a : t === 1 ? s.b : { x: s.a.x + s.dx * t, y: s.a.y + s.dy * t };
    for (let i = 0; i < visible.length; i += 2) {
      const lo = required(visible, i), hi = required(visible, i + 1);
      if ((hi - lo) * s.length > EPS) out.push({ a: at(lo), b: at(hi), used: false });
    }
  }
}

/** Join exposed sides, keeping point contacts as separate loops. */
function rings(edges: Edge[]): Vec2[][] {
  const tolerance = 1e-5;
  const key = (x: number, y: number) => Math.round(x / tolerance) + "," + Math.round(y / tolerance);
  const starts = new Map<string, Edge[]>();
  for (const edge of edges) {
    const k = key(edge.a.x, edge.a.y);
    const list = starts.get(k);
    if (list) list.push(edge);
    else starts.set(k, [edge]);
  }
  const result: Vec2[][] = [];
  for (const start of edges) {
    if (start.used) continue;
    const loop: Vec2[] = [];
    let current = start;
    do {
      const { a, b } = current;
      current.used = true;
      loop.push(a);
      // Most endpoints are original corners, shared exactly.
      const exact = starts.get(key(b.x, b.y));
      const match = exact?.length === 1 ? exact[0] : undefined;
      if (match && !match.used && match.a === b) {
        current = match;
        continue;
      }
      let next: Edge | undefined;
      let best = -Infinity;
      for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
        const candidates = starts.get(key(b.x + i * tolerance, b.y + j * tolerance));
        if (!candidates) continue;
        for (const c of candidates) {
          if (c.used && c !== start) continue;
          if (Math.hypot(c.a.x - b.x, c.a.y - b.y) > tolerance) continue;
          const dx = c.b.x - c.a.x;
          const dy = c.b.y - c.a.y;
          const turn = Math.atan2((b.x - a.x) * dy - (b.y - a.y) * dx, (b.x - a.x) * dx + (b.y - a.y) * dy);
          if (turn > best) { best = turn; next = c; }
        }
      }
      if (!next) throw new RangeError("The footprint union has an open boundary.");
      current = next;
    } while (current !== start);
    if (loop.length >= 3) result.push(loop);
  }
  return result.sort((a, b) => signedPolygonArea(b) - signedPolygonArea(a));
}

/**
 * Plan union of convex footprints in mm, each supplied as its corner
 * points. Includes each footprint's hull, never the convex hull of all
 * footprints. Outer rings counter-clockwise, largest first, then clockwise
 * holes. The closing vertex is implicit. Submit adjacent footprints in
 * order for efficient spatial queries.
 */
export function convexPlanUnionRings(footprints: readonly (readonly Vec2[])[]): Vec2[][] {
  const pieces: Piece[] = [];
  for (const footprint of footprints) {
    if (footprint.some(p => !Number.isFinite(p.x) || !Number.isFinite(p.y))) throw new RangeError("A footprint has a nonfinite coordinate.");
    const hull = convexHullCcw(footprint);
    if (hull.length < 3) throw new RangeError("A footprint needs a nonzero area.");
    const sides: Side[] = [];
    for (let j = 0; j < hull.length; j++) {
      const a = required(hull, j);
      const b = required(hull, (j + 1) % hull.length);
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const length = Math.hypot(dx, dy);
      if (length > EPS) sides.push({ a, b, dx, dy, length });
    }
    const bounds = polygonBounds(hull);
    if (!bounds || sides.length < 3) throw new RangeError("A footprint needs a nonzero area.");
    pieces.push({ ...bounds, sides, id: pieces.length });
  }
  if (!pieces.length) return [];
  const root = tree(pieces, 0, pieces.length);
  const edges: Edge[] = [];
  for (const piece of pieces) exposedEdges(root, piece, edges);
  return rings(edges);
}

/**
 * Sampled motion of one or more rigid convex parts. Each track lists
 * footprints in order, with corresponding corners in the same slots.
 * Preserve all occupied poses. Across a re-entrant step between successive
 * positions of one corner, draw its linear path. Where samples do not
 * overlap, bridge only that pair, never the full bend or separate parts.
 * The resulting rings describe a sampled envelope, not continuous motion.
 */
export function sweptPlanRings(tracks: readonly (readonly (readonly Vec2[])[])[]): Vec2[][] {
  const shapes: (readonly Vec2[])[] = [];
  for (const track of tracks) {
    let previous: readonly Vec2[] | undefined;
    for (const footprint of track) {
      if (previous) {
        if (previous.length !== footprint.length) throw new RangeError("Swept footprints need corresponding corners.");
        const overlap = convexIntersection(previous, footprint);
        if (signedPolygonArea(overlap) === 0) shapes.push([...previous, ...footprint]);
        else addBridges(previous, footprint, overlap, shapes);
      }
      shapes.push(footprint);
      previous = footprint;
    }
  }
  return convexPlanUnionRings(shapes);
}

// Find steps on one pair in isolation. Another track can cover a corner,
// cross the bridge or sit entirely inside it. Clip all of them together
// once the triangles are known. A full hull here would widen a turning
// part by connecting unrelated corners across a long side.
function addBridges(from: readonly Vec2[], to: readonly Vec2[], overlap: readonly Vec2[], shapes: (readonly Vec2[])[]): void {
  for (const loop of convexPlanUnionRings([from, to])) {
    for (let i = 0; i < loop.length; i++) {
      const a = required(loop, (i + loop.length - 1) % loop.length);
      const b = required(loop, i);
      const c = required(loop, (i + 1) % loop.length);
      if ((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x) >= 0) continue;
      if (to[from.indexOf(a)] !== c && to[from.indexOf(c)] !== a) continue;
      // Overlap the boundary slightly instead of relying on cancelling
      // nearly coincident seams. These extra points are inside both poses.
      const inset = overlap.map(p => ({ x: b.x + (p.x - b.x) * 0.0001, y: b.y + (p.y - b.y) * 0.0001 }));
      shapes.push([a, b, c, ...inset]);
    }
  }
}
