// SPDX-License-Identifier: Apache-2.0
import { leftOf, type PlanPt, type ValuedPt } from "./tin-clip";

type Segment = readonly [PlanPt, PlanPt];
type Orient = (p: PlanPt, a: PlanPt, b: PlanPt) => number;

/** The tolerance is a distance in millimetres, so scale each test by the
 * length of its edge, even on large survey faces. */
function sideWithin(eps: number): Orient {
  return (p, a, b) => {
    const d = leftOf(p, a, b);
    return Math.abs(d) <= eps * Math.hypot(b.x - a.x, b.y - a.y) ? 0 : Math.sign(d);
  };
}

function between(p: PlanPt, a: PlanPt, b: PlanPt, orient: Orient) {
  return orient(p, a, b) === 0 && (p.x - a.x) * (p.x - b.x) + (p.y - a.y) * (p.y - b.y) <= 0;
}

function crossing(a: PlanPt, b: PlanPt, c: PlanPt, d: PlanPt, orient: Orient) {
  return orient(c, a, b) * orient(d, a, b) < 0 && orient(a, c, d) * orient(b, c, d) < 0;
}

function contains(p: PlanPt, a: PlanPt, b: PlanPt, c: PlanPt, orient: Orient) {
  const ab = orient(p, a, b), bc = orient(p, b, c), ca = orient(p, c, a);
  return Math.min(ab, bc, ca) >= 0 || Math.max(ab, bc, ca) <= 0;
}

/**
 * Subdivide one survey triangle along the eight finite edges of the bite.
 * Extending a cut line past its endpoints would introduce extra vertices
 * that the next triangle does not share. Include point contacts as well,
 * e.g. a bucket corner on a shared edge with the whole cut to one side.
 * Points are in bucket-relative millimetres, good to `eps`.
 */
export function splitBucketFace(
  a: ValuedPt, b: ValuedPt, c: ValuedPt, cuts: readonly Segment[],
  emit: (a: ValuedPt, b: ValuedPt, c: ValuedPt) => void, eps = 1e-6,
) {
  const side = sideWithin(eps);
  const vertices = [a, b, c];
  const source = [[a, b], [b, c], [c, a]] as const;
  // Keep incidence from construction. An almost parallel diagonal across a
  // narrow face is distinct from the edge that produced its endpoint.
  const lines = [...source, ...cuts];
  const mask = new Map<PlanPt, number>();
  const onLines = (p: PlanPt) => lines.reduce((m, [u, v], i) => side(p, u, v) === 0 ? m | (1 << i) : m, 0);
  for (const p of vertices) mask.set(p, onLines(p));
  // The survey vertex a cut's end landed on. It can lie a hair past that end,
  // so measure the cut from the vertex, or its last piece goes missing.
  const landed = new Map<PlanPt, PlanPt>();
  const add = (p: ValuedPt, membership: number, end: PlanPt = p) => {
    // A rim corner may coincide with a stored survey vertex up to the
    // edge tolerance. Keep distinct crossings until the index welds them.
    const near = vertices.find((q, i) => Math.hypot(p.x - q.x, p.y - q.y) <= (i < 3 ? eps : 1e-11));
    if (near) {
      mask.set(near, (mask.get(near) ?? 0) | membership);
      landed.set(end, near);
      return;
    }
    vertices.push(p);
    mask.set(p, membership);
  };
  const det = leftOf(c, a, b);
  for (const [j, [u, v]] of cuts.entries()) {
    if (contains(u, a, b, c, side)) {
      const h = a.h + ((b.h - a.h) * leftOf(u, c, a) + (c.h - a.h) * leftOf(u, a, b)) / det;
      add({ ...u, h }, onLines(u), u);
    }
    for (const [i, [start, end]] of source.entries()) {
      // Neighbours see the same edge in reverse. Use the same arithmetic
      // from either side, including near a vertex-key rounding boundary.
      const [p, q] = start.x < end.x || (start.x === end.x && start.y < end.y) ? [start, end] : [end, start];
      if (!crossing(p, q, u, v, side)) continue;
      const dp = leftOf(p, u, v), dq = leftOf(q, u, v), t = dp / (dp - dq);
      // Each odd cut is a spoke. Include the opposite spoke on its line.
      const spoke = j % 2 ? 1 << (3 + (j + 4) % 8) : 0;
      const membership = (1 << i) | (1 << (3 + j)) | spoke;
      add({ x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t, h: p.h + (q.h - p.h) * t }, membership);
    }
  }
  if (vertices.length === 3) return emit(a, b, c);

  // Each face has only three corners, five possible bucket vertices and
  // at most two crossings per cut segment. Complete this small planar graph
  // with short, non-crossing diagonals after reserving the facet edges.
  const collinear = (p: PlanPt, q: PlanPt, r: PlanPt) =>
    ((mask.get(p) ?? 0) & (mask.get(q) ?? 0) & (mask.get(r) ?? 0)) !== 0;
  const orient = (p: PlanPt, q: PlanPt, r: PlanPt) => collinear(p, q, r) ? 0 : Math.sign(leftOf(p, q, r));
  const facets = cuts.map(([u, v]) => [landed.get(u) ?? u, landed.get(v) ?? v] as const);
  const candidates = [];
  for (const [i, p] of vertices.entries()) {
    for (const q of vertices.slice(i + 1)) {
      if (vertices.some(r => r !== p && r !== q && collinear(p, q, r) &&
          (r.x - p.x) * (r.x - q.x) + (r.y - p.y) * (r.y - q.y) < 0)) continue;
      const required = facets.some(([u, v]) => between(p, u, v, side) && between(q, u, v, side));
      candidates.push({ p, q, rank: required ? 0 : Math.hypot(p.x - q.x, p.y - q.y) });
    }
  }
  const edges: Segment[] = [];
  const adjacent = new Map(vertices.map(p => [p, new Set<ValuedPt>()]));
  for (const { p, q } of candidates.sort((e, f) => e.rank - f.rank)) {
    if (edges.some(([u, v]) => crossing(p, q, u, v, orient))) continue;
    edges.push([p, q]);
    // Each simple three-edge cycle closes once. Only empty cycles are faces.
    const neighbors = adjacent.get(p), others = adjacent.get(q);
    if (!neighbors || !others) throw new RangeError("Expected both endpoints of a bucket edge.");
    for (const r of neighbors) {
      if (!others.has(r) || vertices.some(s => s !== p && s !== q && s !== r && contains(s, p, q, r, orient))) continue;
      if (leftOf(r, p, q) * det > 0) emit(p, q, r);
      else emit(q, p, r);
    }
    neighbors.add(q);
    others.add(p);
  }
}
