// SPDX-License-Identifier: Apache-2.0
import { asElementId, refuse } from "@permitzip/bim-kernel";
import { qty, to } from "@permitzip/bim-units";
import { MAX_TIN_FACES } from "./landxml";
import type { GradingSurface, StoredTinPoint, TinFace } from "./surfaces";
import { leftOf, vertex, type PlanPt, type ValuedPt } from "./tin-clip";
import { intactBucketMesh } from "./bucket-topology";
import type { BucketPlacement } from "./bucket-receipts";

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

/**
 * A rectangular footprint tapering linearly to a single deepest point.
 * Intersect its four planar facets with each original triangle. Carry the
 * original elevation through each split, so even an entire bite inside one
 * survey triangle changes the surface. Work relative to the bucket in mm.
 */
export function excavate(s: GradingSurface, b: BucketPlacement) {
  const w = b.widthMm / 2, l = b.lengthMm / 2;
  const corners = [{ x: -w, y: -l }, { x: w, y: -l }, { x: w, y: l }, { x: -w, y: l }] as const;
  const center = { x: 0, y: 0 };
  const cuts = corners.flatMap((p, i) => [[p, corners[i + 1] ?? corners[0]], [center, p]] as const);
  const depth = (p: ValuedPt) => b.depthMm * Math.max(0, 1 - Math.max(Math.abs(p.x) / w, Math.abs(p.y) / l));
  const unit = s.linearUnit;
  const convert = (mm: number) => to(qty("length", mm, "mm"), unit);
  const original = s.points.map(p => ({
    x: to(p.easting, "mm") - b.eastMm, y: to(p.northing, "mm") - b.northMm, h: to(p.elevation, "mm"),
  }));
  if (original.some(p => !Number.isFinite(p.x) || !Number.isFinite(p.y) || !Number.isFinite(p.h))) {
    refuse("invalid_value", "A survey point is too far from the bucket to measure in millimetres. Check the surface coordinates and units.");
  }
  const points: StoredTinPoint[] = [], faces: TinFace[] = [];
  const keys = new Map<string, number>(), names = new Set(s.points.map(p => p.id));
  // Store every original survey vertex. New intersections closer than
  // 20 nm share a vertex when their cut heights agree to 0.0001 mm. Cache
  // the choice for both sides of an edge even as nearby cells fill up.
  const snap = 2e-5, cells = new Map<string, number[]>(), saved: { x: number; y: number }[] = [];
  // A point welded to a rim or the apex must take that endpoint's depth.
  // A tiny residual at the rim would tilt a whole exterior survey triangle.
  function storedDepth(p: ValuedPt) {
    if (Math.abs(p.x) >= w - snap || Math.abs(p.y) >= l - snap) return 0;
    return Math.hypot(p.x, p.y) < snap ? b.depthMm : depth(p);
  }
  function nearby(p: ValuedPt, x: number, y: number) {
    for (const i of [x - 1, x, x + 1]) {
      for (const j of [y - 1, y, y + 1]) {
        for (const id of cells.get(i + "," + j) ?? []) {
          const q = saved[id];
          if (q && Math.hypot(q.x - p.x, q.y - p.y) < snap) return id;
        }
      }
    }
    return undefined;
  }
  let next = 0;
  function index(p: ValuedPt, id?: string) {
    const key = p.x + "," + p.y, x = Math.round(p.x / snap), y = Math.round(p.y / snap);
    const known = keys.get(key) ?? (id ? undefined : nearby(p, x, y));
    if (known !== undefined) {
      if (id || Math.abs((points[known]?.elevation ?? Infinity) - convert(p.h - storedDepth(p))) > convert(0.0001)) {
        refuse("invalid_value", "The ground has duplicate or conflicting points. Check the survey.");
      }
      keys.set(key, known);
      return known;
    }
    if (!id) {
      do { id = "cut-" + (++next); } while (names.has(id));
    }
    keys.set(key, points.length);
    const cell = x + "," + y, ids = cells.get(cell) ?? [];
    ids.push(points.length);
    cells.set(cell, ids);
    const easting = convert(p.x + b.eastMm), northing = convert(p.y + b.northMm);
    saved.push({ x: to(qty("length", easting, unit), "mm") - b.eastMm, y: to(qty("length", northing, unit), "mm") - b.northMm });
    return points.push({ id, easting, northing, elevation: convert(p.h - storedDepth(p)) }) - 1;
  }
  original.forEach((p, i) => index(p, s.points[i]?.id));
  // Survey coordinates run to thousands of kilometres, where a number holds a
  // millimetre value to about 2 nm. Treat nothing finer than that as a gap.
  const eps = Math.max(1e-6, 3 * Number.EPSILON * Math.max(Math.abs(b.eastMm), Math.abs(b.northMm)));
  let volume = 0, covered = 0;
  function emit(a: ValuedPt, b: ValuedPt, c: ValuedPt) {
    const area = Math.abs(leftOf(c, a, b)) / 2;
    if (Math.abs(a.x + b.x + c.x) < 3 * w && Math.abs(a.y + b.y + c.y) < 3 * l) covered += area;
    // As stored: a trace of depth left at the rim adds up over a wide triangle.
    volume += area * (storedDepth(a) + storedDepth(b) + storedDepth(c)) / 3;
    const i = index(a), j = index(b), k = index(c);
    if (i !== j && j !== k && i !== k) faces.push({ a: i, b: j, c: k });
  }
  for (const f of s.faces) {
    const tri = [vertex(original, f.a), vertex(original, f.b), vertex(original, f.c)] as const;
    // An edge a few ulps outside the plan box may still contain a corner.
    // Both neighbouring faces must see it, including the exterior one.
    if (tri.every(p => p.x > w + snap) || tri.every(p => p.x < -w - snap) ||
        tri.every(p => p.y > l + snap) || tri.every(p => p.y < -l - snap)) {
      faces.push(f);
      continue;
    }
    splitBucketFace(...tri, cuts, emit, eps);
  }
  const expected = 4 * w * l;
  // The rim is as loose as the points on it. The mesh check finds any opening.
  const slack = expected * 1e-8 + 4 * (w + l) * eps;
  if (Math.abs(covered - expected) > slack || Math.abs(volume * 3 - expected * b.depthMm) > slack * b.depthMm) {
    refuse("outside_host", "Place the entire bucket on continuous ground without holes or overlapping triangles.");
  }
  const interior = { halfWidth: w - eps, halfLength: l - eps };
  if (!intactBucketMesh(s.faces, faces, saved, interior)) {
    refuse("invalid_value", intactBucketMesh(s.faces, s.faces, saved, interior)
      ? "The cut would break the ground mesh. Move the bucket and preview again."
      : "This ground already has triangles that overlap or have no area. Rebuild the surface before digging.");
  }
  if (faces.length > MAX_TIN_FACES) {
    refuse("invalid_value", `This bite would leave ${faces.length} triangles in ${s.name}. Keep each surface to ${MAX_TIN_FACES}.`, [asElementId(s.id)]);
  }
  return { points, faces };
}
