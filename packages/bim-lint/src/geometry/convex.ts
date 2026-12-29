/**
 * Convex solids and the two exact tests the clash rules need.
 *
 * Every body the lint reads is a union of convex pieces: a straight run is
 * one oriented box (or a sampled round), a fitting is one piece per port, a
 * part is one piece per feature box, and a linked element is an upright
 * prism over its plan hull. A piece keeps its points, its face normals and
 * its edge directions, which is everything both tests use:
 *
 * - `penetration` is the separating-axis test. For two convex polyhedra the
 *   face normals of both and the cross products of their edge directions
 *   give the axes to test. A positive gap on any axis means they don't touch.
 * - `distance` is GJK on the same points, the exact gap between two
 *   separated pieces (the separating-axis gap is only a lower bound at
 *   corners).
 *
 * Millimetres, world frame (plan x/y, z above project zero).
 */

import { clearingMove, depthAfter, PairLimits } from "./clearing-move";

export interface P3 {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

interface Cylinder {
  readonly from: P3;
  readonly to: P3;
  readonly radiusMm: number;
}

export interface Convex {
  /** Exact round section when this loft represents a straight cylinder. */
  readonly cylinder?: Cylinder;
  readonly points: readonly P3[];
  /** Unit face normals (one per distinct face direction is enough). */
  readonly normals: readonly P3[];
  /** Unit edge directions. */
  readonly edges: readonly P3[];
  /** For sectioning: two matching rings, or the original triangle indices. */
  readonly topology?: "loft" | ArrayLike<number>;
  /**
   * The block this was cut from, holes and notches filled (itself when
   * nothing was cut): what an overlap that crosses this piece is measured on.
   */
  readonly uncut?: Convex;
  /**
   * How far the real surface can stand outside these points (mm): a round or
   * oval section is drawn by corners on its curve, so its flat sides fall
   * short of it. Absent: the points are the surface.
   */
  readonly facetMm?: number;
  /** With `facetMm`: a piece that surely holds the real surface, when one is known. A gap measured on it is the least the real gap can be. */
  readonly outer?: Convex;
}

/** The most any piece of a body falls short of its real surface (`Convex.facetMm`). */
export function facetDepthMm(pieces: readonly Convex[]): number {
  let most = 0;
  for (const p of pieces) if (p.facetMm !== undefined && p.facetMm > most) most = p.facetMm;
  return most;
}

/**
 * Two bodies' gap read against a clearance. The pieces of a round or oval
 * section sit inside its real surface, so a measured gap is only the most it
 * can be: the real gap is between `leastMm` and `gapMm`. Gaps are measured
 * out past the clearance by both bodies' facet depth, so a pair just clear on
 * its corners still gets a least gap.
 */
export type ClearanceGap = { readonly kind: "overlap" } | { readonly kind: "gap"; readonly gapMm: number; readonly leastMm: number };

export function clearanceGap(a: readonly Convex[], b: readonly Convex[], clearanceMm: number): ClearanceGap {
  // The sampled flats can be apart even when the actual barrels meet.
  const hit = straightRunOverlap(a, b);
  if (hit?.kind === "overlap") return hit.depthMm > 0 ? { kind: "overlap" } : { kind: "gap", gapMm: 0, leastMm: 0 };
  const slack = facetDepthMm(a) + facetDepthMm(b);
  const m = measurePair(a, b, clearanceMm + slack + 1, "intersection", 0);
  if (m.kind === "overlap") return { kind: "overlap" };
  return { kind: "gap", gapMm: m.gapMm, leastMm: leastGapMm(a, b, m.gapMm, clearanceMm, slack) };
}

/** The pieces that surely hold the real surfaces: each piece's `outer`, or the piece itself when it is exact. Null when a curved piece has no `outer`. */
export function outerPieces(pieces: readonly Convex[]): readonly Convex[] | null {
  if (pieces.some((p) => (p.facetMm ?? 0) > 0 && !p.outer)) return null;
  return pieces.some((p) => p.outer) ? pieces.map((p) => p.outer ?? p) : pieces;
}

/**
 * The least the real gap can be, given `gapMm` measured on sampled corners
 * and the bodies' total facet depth `slack`. It only needs to be read
 * closely where it decides the clearance: there it is measured again on the
 * pieces that surely hold the real surfaces. `measure` reads such a pair (a
 * slab with cutouts needs its own reading); it defaults to `measurePair`.
 */
export function leastGapMm(a: readonly Convex[], b: readonly Convex[], gapMm: number, clearanceMm: number, slack: number,
  measure: (a: readonly Convex[], b: readonly Convex[], farMm: number) => PairMeasure = (x, y, far) => measurePair(x, y, far, "intersection", 0)): number {
  const rough = Math.max(0, gapMm - slack);
  // A gap a few nanometres short of the clearance is read as at it: callers allow that much for round-off.
  if (slack <= 0 || rough >= clearanceMm || gapMm < clearanceMm - 1e-6) return rough;
  const oa = outerPieces(a), ob = outerPieces(b);
  if (!oa || !ob) return rough;
  const held = measure(oa, ob, clearanceMm + 1);
  return held.kind === "overlap" ? rough : Math.max(rough, Math.min(gapMm, held.gapMm));
}

/** All that clipping a convex piece reads: its corners, and how they join. */
export type ConvexCorners = Pick<Convex, "points" | "topology">;

export interface Aabb {
  readonly min: P3;
  readonly max: P3;
}

export const p3 = (x: number, y: number, z: number): P3 => ({ x, y, z });
const sub = (a: P3, b: P3): P3 => p3(a.x - b.x, a.y - b.y, a.z - b.z);
const add = (a: P3, b: P3): P3 => p3(a.x + b.x, a.y + b.y, a.z + b.z);
const scale = (a: P3, k: number): P3 => p3(a.x * k, a.y * k, a.z * k);
const dot = (a: P3, b: P3): number => a.x * b.x + a.y * b.y + a.z * b.z;
const cross = (a: P3, b: P3): P3 => p3(a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x);
const len = (a: P3): number => Math.hypot(a.x, a.y, a.z);

function unit(a: P3): P3 | null {
  const l = len(a);
  return l > 1e-9 ? scale(a, 1 / l) : null;
}

/** Oriented unit normal, or null for a numerically degenerate triangle. */
export function triangleNormal(a: P3, b: P3, c: P3): P3 | null {
  return unit(cross(sub(b, a), sub(c, a)));
}

/** Adds a direction unless it (or its opposite) is already there. */
function addDirection(list: P3[], d: P3 | null): void {
  if (!d) return;
  for (const e of list) if (Math.abs(Math.abs(dot(e, d)) - 1) < 1e-9) return;
  list.push(d);
}

/**
 * A loft between two rings with the same number of points (a box is two
 * four-point rings, a round sixteen): the caps, the side quads, the ring
 * edges and the lengthwise edges. For long, slightly tapered plates even
 * nearly parallel sides may separate the solids. Keep all their directions
 * when requested, without changing the clash engine's usual deduplication.
 */
export function loftConvex(r0: readonly P3[], r1: readonly P3[], options?: { preserveDirections: boolean }): Convex {
  const include = options?.preserveDirections ? (list: P3[], d: P3 | null) => { if (d) list.push(d); } : addDirection;
  const n = r0.length;
  const normals: P3[] = [];
  const edges: P3[] = [];
  if (n >= 3) {
    include(normals, unit(cross(sub(r0[1] as P3, r0[0] as P3), sub(r0[2] as P3, r0[0] as P3))));
    include(normals, unit(cross(sub(r1[1] as P3, r1[0] as P3), sub(r1[2] as P3, r1[0] as P3))));
  }
  for (let i = 0; i < n; i++) {
    const a0 = r0[i] as P3;
    const b0 = r0[(i + 1) % n] as P3;
    const a1 = r1[i] as P3;
    const b1 = r1[(i + 1) % n] as P3;
    const e0 = sub(b0, a0);
    const along = sub(a1, a0);
    include(normals, unit(cross(e0, along)) ?? unit(cross(sub(b1, a1), sub(b1, b0))));
    include(edges, unit(e0));
    include(edges, unit(sub(b1, a1)));
    include(edges, unit(along));
  }
  return { points: [...r0, ...r1], normals, edges, topology: "loft" };
}

/**
 * A convex hull given as triangles (a modeled part's convex piece, already
 * placed): its corners, its face directions, and the directions of its real
 * edges (an edge between two triangles of one flat face is not an edge).
 */
export function hullConvex(points: readonly P3[], indices: ArrayLike<number>): Convex {
  const normals: P3[] = [];
  const edges: P3[] = [];
  const near = (list: P3[], d: P3 | null) => {
    if (!d) return;
    for (const e of list) if (Math.abs(Math.abs(dot(e, d)) - 1) < 1e-6) return;
    list.push(d);
  };
  const triNormal: Array<P3 | null> = [];
  const byEdge = new Map<string, number[]>();
  for (let t = 0; t + 2 < indices.length; t += 3) {
    const ia = indices[t] ?? 0;
    const ib = indices[t + 1] ?? 0;
    const ic = indices[t + 2] ?? 0;
    const a = points[ia];
    const b = points[ib];
    const c = points[ic];
    if (!a || !b || !c) continue;
    const n = triangleNormal(a, b, c);
    const ti = triNormal.length;
    triNormal.push(n);
    near(normals, n);
    for (const [p, q] of [[ia, ib], [ib, ic], [ic, ia]] as const) {
      const key = p < q ? `${p},${q}` : `${q},${p}`;
      const list = byEdge.get(key) ?? [];
      list.push(ti);
      byEdge.set(key, list);
    }
  }
  for (const [key, tris] of byEdge) {
    const [na, nb] = [triNormal[tris[0] ?? -1], triNormal[tris[1] ?? -1]];
    if (na && nb && dot(na, nb) > 1 - 1e-6) continue;
    const [p, q] = key.split(",").map(Number) as [number, number];
    const a = points[p];
    const b = points[q];
    if (a && b) near(edges, unit(sub(b, a)));
  }
  return { points, normals, edges, topology: indices };
}

/** Walk the two rims and sides of a loft or the edges of a mesh, including
 * triangle diagonals. False means the topology is missing or incomplete.
 * Callers must discard partial results in that case. */
export function visitConvexEdges(piece: ConvexCorners, visit: (i: number, j: number) => void): boolean {
  const { points, topology } = piece;
  if (!topology || points.length === 0) return false;
  if (topology === "loft" ? points.length % 2 !== 0 : !topology.length || topology.length % 3 !== 0) return false;
  if (topology === "loft") {
    const n = points.length / 2;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      visit(i, j);
      visit(i + n, j + n);
      visit(i, i + n);
    }
  } else {
    for (let i = 0; i + 2 < topology.length; i += 3) {
      const a = topology[i], b = topology[i + 1], c = topology[i + 2];
      if (a === undefined || b === undefined || c === undefined || !points[a] || !points[b] || !points[c]) return false;
      visit(a, b);
      visit(b, c);
      visit(c, a);
    }
  }
  return true;
}

/**
 * Visit the ends of each edge of a convex body after clipping it to another solid's supporting planes.
 * Visit in both directions to include a solid entering a face without crossing an edge of the other body.
 * A positive margin moves each clipping plane outwards in millimetres.
 */
export function visitClippedEdges(body: Convex, clip: Convex, margin: number, visit: (point: P3) => void): boolean {
  if (!clip.normals.length || !clip.points.length) return false;
  const bounds = clip.normals.map((normal) => {
    let lo = Infinity, hi = -Infinity;
    for (const p of clip.points) {
      const x = dot(normal, p);
      if (x < lo) lo = x;
      if (x > hi) hi = x;
    }
    return { normal, lo: lo - margin, hi: hi + margin };
  });
  return visitConvexEdges(body, (i, j) => {
    const p = body.points[i] ?? missingVertex(), q = body.points[j] ?? missingVertex();
    const direction = sub(q, p);
    let t0 = 0, t1 = 1;
    for (const { normal, lo, hi } of bounds) {
      const start = dot(normal, p), delta = dot(normal, direction);
      if (Math.abs(delta) < 1e-9) {
        if (start < lo - 1e-6 || start > hi + 1e-6) return;
        continue;
      }
      const a = (lo - start) / delta, b = (hi - start) / delta;
      t0 = Math.max(t0, Math.min(a, b));
      t1 = Math.min(t1, Math.max(a, b));
      if (t0 > t1) return;
    }
    visit(add(p, scale(direction, t0)));
    visit(add(p, scale(direction, t1)));
  });
}

/**
 * Support points of a convex solid between two parallel planes. The clipped
 * hull consists of original vertices inside the band and intersections of
 * its edges with each plane. Walk the topology once, including triangle
 * diagonals (their cuts are redundant but harmless). Without topology keep
 * the full piece so a containment test errs on the side of reporting it.
 * Contact tolerance ignores a flush piece but never shrinks a crossing.
 */
export function pointsInBand(piece: ConvexCorners, depth: (p: P3) => number, half: number, contactMm: number): readonly P3[] {
  const { points, topology } = piece;
  let lo = Infinity, hi = -Infinity;
  const depths = points.map((p) => {
    const d = depth(p);
    lo = Math.min(lo, d);
    hi = Math.max(hi, d);
    return d;
  });
  if (hi <= -half + contactMm || lo >= half - contactMm) return [];
  if (!topology || (lo >= -half && hi <= half)) return points;
  const out = points.filter((_, i) => {
    const d = depths[i];
    return d !== undefined && Math.abs(d) <= half;
  });
  const cut = (i: number, j: number) => {
    const a = depths[i], b = depths[j];
    if (a === undefined || b === undefined) missingVertex();
    const at = (d: number) => {
      const from = points[i] ?? missingVertex();
      return add(from, scale(sub(points[j] ?? missingVertex(), from), (d - a) / (b - a)));
    };
    if (Math.min(a, b) < -half && Math.max(a, b) > -half) out.push(at(-half));
    if (Math.min(a, b) < half && Math.max(a, b) > half) out.push(at(half));
  };
  if (!visitConvexEdges(piece, cut)) return points;
  return out;
}

/** Counter-clockwise hull, retaining the source point at each projected corner. */
export function planarHull<T extends { readonly x: number; readonly y: number }>(points: readonly T[]): T[] {
  const pts = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  if (pts.length < 3) return pts;
  const cross = (o: T, a: T, b: T) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  function chain(sorted: readonly T[]): T[] {
    const side: T[] = [];
    for (const q of sorted) {
      while (side.length >= 2) {
        const a = side.at(-2), b = side.at(-1);
        if (!a || !b || cross(a, b, q) > 0) break;
        side.pop();
      }
      side.push(q);
    }
    side.pop(); // The other chain starts at this end.
    return side;
  }
  const lower = chain(pts);
  return [...lower, ...chain(pts.reverse())];
}

/** The corners of each face of a loft, every face once: its two ends, then its sides. */
function loftFaces({ points, topology }: ConvexCorners): readonly (readonly P3[])[] {
  const n = points.length / 2;
  if (topology !== "loft" || n < 3) return [];
  const corner = (i: number) => points[i] ?? missingVertex();
  return [points.slice(0, n), points.slice(n), ...points.slice(0, n).map((p, i) => [p, corner((i + 1) % n), corner(n + ((i + 1) % n)), corner(n + i)])];
}

/**
 * The plane of one face, facing away from `middle`, a point inside the solid.
 * Where the corners aren't quite flat, no corner is short of the plane. Null
 * for a face with no area, or in a solid with no thickness there.
 */
function facePlane(corners: readonly P3[], middle: P3): { readonly normal: P3; readonly at: number } | null {
  const first = corners[0] ?? missingVertex();
  const normal = unit(corners.reduce((sum, p, i) => add(sum, cross(sub(corners[i - 1] ?? first, first), sub(p, first))), p3(0, 0, 0)));
  if (!normal) return null;
  const out = dot(normal, sub(first, middle)) < 0 ? scale(normal, -1) : normal;
  const at = Math.min(...corners.map((p) => dot(out, p)));
  return at - dot(out, middle) > 1e-6 ? { normal: out, at } : null;
}

/**
 * What is left of a convex piece when a convex cut is taken out of it, where
 * that is one convex piece: a mitred end, or nothing. The piece is left whole
 * where the cut would leave more than one, such as a hole through its middle,
 * and where a face of the cut can't be read, so the answer is never less than
 * what is really there. Null for nothing left.
 */
export function lessCut(piece: ConvexCorners, cut: ConvexCorners): ConvexCorners | null {
  const faces = loftFaces(cut);
  if (!faces.length) return piece;
  const middle = scale(cut.points.reduce(add), 1 / cut.points.length);
  // What is left is what stands past each face of the cut. Past two faces, that is two pieces. A face missed here would
  // lose what stands past it, so each is read from its own corners: `normals` keeps one direction for two sides that are nearly parallel.
  let past: { readonly normal: P3; readonly at: number } | null = null;
  for (const face of faces) {
    const plane = facePlane(face, middle);
    if (!plane) return piece;
    if (piece.points.every((p) => dot(plane.normal, p) <= plane.at + 1e-6)) continue;
    if (past) return piece;
    past = plane;
  }
  if (!past) return null;
  const { normal, at } = past;
  const beyond = (p: P3) => dot(normal, p) - at;
  const points = piece.points.filter((p) => beyond(p) >= 0);
  if (points.length === piece.points.length) return piece;
  // Joining every corner kept to every corner lost crosses the plane inside the piece, and at each of its own edges.
  // Only the rim of this section is needed. Passing interior crossings to the next cut would
  // multiply the number of points at every trim. Project along the largest normal component.
  const [nx, ny, nz] = [Math.abs(normal.x), Math.abs(normal.y), Math.abs(normal.z)];
  const u = nx >= ny && nx >= nz ? "y" : "x";
  const v = nz > nx && nz > ny ? "y" : "z";
  const section: { x: number; y: number; point: P3 }[] = [];
  const lost = piece.points.filter((q) => beyond(q) < 0);
  for (const p of points) {
    for (const q of lost) {
      const point = add(p, scale(sub(q, p), beyond(p) / (beyond(p) - beyond(q))));
      section.push({ x: point[u], y: point[v], point });
    }
  }
  return { points: [...points.filter((p) => beyond(p) > 0), ...planarHull(section).map(({ point }) => point)] };
}

/** Support points above a floor and up to and including the clear height.
 * The floor itself is support. A horizontal face touching the upper plane
 * still occupies that height, unlike the open bands used for penetration. */
export function pointsInHeightBand(piece: Convex, floorMm: number, heightMm: number): readonly P3[] {
  const top = floorMm + heightMm;
  if (!(heightMm > 0) || !Number.isFinite(top)) return [];
  if (piece.points.every(p => p.z >= top)) return piece.points.filter(p => p.z === top);
  const half = heightMm / 2;
  return pointsInBand(piece, p => p.z - floorMm - half, half, 0);
}

/** An upright prism over a convex plan outline (counter-clockwise or not), from z0 to z1. */
export function prismConvex(outline: ReadonlyArray<{ readonly x: number; readonly y: number }>, z0: number, z1: number): Convex {
  return loftConvex(
    outline.map((q) => p3(q.x, q.y, z0)),
    outline.map((q) => p3(q.x, q.y, z1)),
  );
}

export function boxConvex(b: Aabb): Convex {
  const { min, max } = b;
  // Opposite edges of an axis-aligned box repeat the same three directions.
  // Use the first occurrences in loft order, including its normalization.
  const x = max.x - min.x, y = max.y - min.y, z = max.z - min.z;
  // Leave degenerate dimensions and overflowing face products to the general loft.
  if (x > 0 && y > 0 && z > 0 && Number.isFinite(x * y + x * z + y * z)) {
    const ring = (h: number) => [
      p3(min.x, min.y, h), p3(max.x, min.y, h), p3(max.x, max.y, h), p3(min.x, max.y, h),
    ] as const;
    const points = [...ring(min.z), ...ring(max.z)] as const;
    const dx = sub(points[1], points[0]);
    const dy = sub(points[2], points[1]);
    const dz = sub(points[4], points[0]);
    const cap = unit(cross(dx, sub(points[2], points[0])));
    const front = unit(cross(dx, dz));
    const side = unit(cross(dy, dz));
    const ex = unit(dx), ez = unit(dz), ey = unit(dy);
    if (cap && front && side && ex && ez && ey) {
      return { points, topology: "loft", normals: [cap, front, side], edges: [ex, ez, ey] };
    }
  }
  return prismConvex(
    [
      { x: min.x, y: min.y },
      { x: max.x, y: min.y },
      { x: max.x, y: max.y },
      { x: min.x, y: max.y },
    ],
    min.z,
    max.z,
  );
}

export function aabbOfPoints(points: readonly P3[]): Aabb {
  let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
  for (const p of points) {
    if (p.x < x0) x0 = p.x;
    if (p.y < y0) y0 = p.y;
    if (p.z < z0) z0 = p.z;
    if (p.x > x1) x1 = p.x;
    if (p.y > y1) y1 = p.y;
    if (p.z > z1) z1 = p.z;
  }
  return { min: p3(x0, y0, z0), max: p3(x1, y1, z1) };
}

/**
 * Where the vertical line through plan point (x, y) passes through a convex
 * piece: the lowest and highest z inside it, or null when the line misses.
 * A convex piece is the intersection of the slabs between its two support
 * planes along each face direction, so its face normals are all it takes
 * (pieces built by `loftConvex`, `prismConvex`, `boxConvex` and `hullConvex`
 * keep every face direction). Used to read a deck's top, a beam's underside
 * or a guard's top at a point without building a mesh. With a positive radius,
 * return only the heights where a whole horizontal disk fits. Each face's
 * usable interval shrinks by the disk's projected radius along its normal.
 */
export function verticalSpan(piece: Convex, x: number, y: number, eps = 1e-6, radius = 0): { readonly lo: number; readonly hi: number } | null {
  if (piece.points.length === 0) return null;
  let lo = -Infinity;
  let hi = Infinity;
  for (const n of piece.normals) {
    let min = Infinity;
    let max = -Infinity;
    for (const p of piece.points) {
      const d = n.x * p.x + n.y * p.y + n.z * p.z;
      if (d < min) min = d;
      if (d > max) max = d;
    }
    if (radius > 0) {
      const inset = radius * Math.hypot(n.x, n.y);
      min += inset;
      max -= inset;
      if (min > max + eps) return null;
    }
    const c = n.x * x + n.y * y;
    if (Math.abs(n.z) < 1e-9) {
      if (c < min - eps || c > max + eps) return null;
      continue;
    }
    const a = (min - c) / n.z;
    const b = (max - c) / n.z;
    lo = Math.max(lo, Math.min(a, b));
    hi = Math.min(hi, Math.max(a, b));
    if (lo > hi + eps) return null;
  }
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) {
    if (radius > 0) return null;
    // No face leans out of the vertical: the piece is flat in plan. Read its height from its points.
    lo = Infinity;
    hi = -Infinity;
    for (const p of piece.points) {
      if (p.z < lo) lo = p.z;
      if (p.z > hi) hi = p.z;
    }
  }
  return { lo, hi: Math.max(lo, hi) };
}

export function unionAabb(a: Aabb, b: Aabb): Aabb {
  return { min: p3(Math.min(a.min.x, b.min.x), Math.min(a.min.y, b.min.y), Math.min(a.min.z, b.min.z)), max: p3(Math.max(a.max.x, b.max.x), Math.max(a.max.y, b.max.y), Math.max(a.max.z, b.max.z)) };
}

export function growAabb(a: Aabb, by: number): Aabb {
  return { min: p3(a.min.x - by, a.min.y - by, a.min.z - by), max: p3(a.max.x + by, a.max.y + by, a.max.z + by) };
}

export function aabbOverlap(a: Aabb, b: Aabb): boolean {
  return a.min.x <= b.max.x && a.max.x >= b.min.x && a.min.y <= b.max.y && a.max.y >= b.min.y && a.min.z <= b.max.z && a.max.z >= b.min.z;
}

/** Centre of the box two boxes share (or the midpoint between them when they don't). */
export function sharedCentre(a: Aabb, b: Aabb): P3 {
  const mid = (lo0: number, hi0: number, lo1: number, hi1: number) => (Math.max(lo0, lo1) + Math.min(hi0, hi1)) / 2;
  return p3(mid(a.min.x, a.max.x, b.min.x, b.max.x), mid(a.min.y, a.max.y, b.min.y, b.max.y), mid(a.min.z, a.max.z, b.min.z, b.max.z));
}

type DepthMode = "intersection" | "separation";

/**
 * Separating-axis test. Positive: the least projected intersection width,
 * or the shortest separating translation in separation mode. Zero or negative: they
 * don't overlap; the magnitude is a lower bound on the gap.
 *
 * With `enough`, the test stops at the first axis that shows the overlap is
 * no more than that, and answers with what it found there.
 */
export function penetration(a: Convex, b: Convex, mode: DepthMode = "intersection", enough = 0): number {
  // Same arithmetic as projecting with `dot` and normalising with `unit(cross(…))`, without allocating per axis.
  const ap = a.points;
  const bp = b.points;
  let least = Infinity;
  for (let i = 0; i < a.normals.length; i++) {
    const n = a.normals[i];
    if (n === undefined) missingDirection();
    const overlap = axisOverlap(ap, bp, n.x, n.y, n.z, mode);
    if (overlap < least) least = overlap;
    if (!(overlap > enough)) return least;
  }
  for (let i = 0; i < b.normals.length; i++) {
    const n = b.normals[i];
    if (n === undefined) missingDirection();
    const overlap = axisOverlap(ap, bp, n.x, n.y, n.z, mode);
    if (overlap < least) least = overlap;
    if (!(overlap > enough)) return least;
  }
  for (let i = 0; i < a.edges.length; i++) {
    const ea = a.edges[i];
    if (ea === undefined) missingDirection();
    for (let j = 0; j < b.edges.length; j++) {
      const eb = b.edges[j];
      if (eb === undefined) missingDirection();
      let cx = ea.y * eb.z - ea.z * eb.y;
      let cy = ea.z * eb.x - ea.x * eb.z;
      let cz = ea.x * eb.y - ea.y * eb.x;
      if (cx === 0 && cy === 0 && cz === 0) continue;
      let l = Math.hypot(cx, cy, cz);
      // Near parallel or antiparallel, direct products nearly cancel.
      // (a + b) × (b - a) = 2(a × b) uses a small vector instead, so
      // normalizing keeps the axis perpendicular even along long edges.
      if (l > 0 && l < 1e-4) {
        const sx = ea.x + eb.x, sy = ea.y + eb.y, sz = ea.z + eb.z;
        const dx = eb.x - ea.x, dy = eb.y - ea.y, dz = eb.z - ea.z;
        cx = sy * dz - sz * dy;
        cy = sz * dx - sx * dz;
        cz = sx * dy - sy * dx;
        l = Math.hypot(cx, cy, cz);
      }
      if (!(l > 2 * Number.EPSILON)) continue;
      const k = 1 / l;
      const overlap = axisOverlap(ap, bp, cx * k, cy * k, cz * k, mode);
      if (overlap < least) least = overlap;
      if (!(overlap > enough)) return least;
    }
  }
  return least;
}

/** Projected overlap on this axis (negative for a gap). */
function axisOverlap(ap: readonly P3[], bp: readonly P3[], x: number, y: number, z: number, mode: DepthMode): number {
  let a0 = Infinity;
  let a1 = -Infinity;
  // The innermost loops of every clash check. The missing-corner checks add 15 to 20% to this test alone,
  // and a few percent at most, within the noise, to a whole clash check. `!p` and `for...of` were no faster.
  for (let i = 0, n = ap.length; i < n; i++) {
    const p = ap[i];
    if (p === undefined) missingVertex();
    const d = p.x * x + p.y * y + p.z * z;
    if (d < a0) a0 = d;
    if (d > a1) a1 = d;
  }
  let b0 = Infinity;
  let b1 = -Infinity;
  for (let i = 0, n = bp.length; i < n; i++) {
    const p = bp[i];
    if (p === undefined) missingVertex();
    const d = p.x * x + p.y * y + p.z * z;
    if (d < b0) b0 = d;
    if (d > b1) b1 = d;
  }
  // A projection wholly inside the other must travel to an outer face.
  // The length of the intersection alone would only measure its own width.
  return mode === "separation" ? Math.min(a1 - b0, b1 - a0) : Math.min(a1, b1) - Math.max(a0, b0);
}

// ---------------------------------------------------------------------------
// GJK distance (Ericson, Real-Time Collision Detection §9.5, closest point on
// the simplex by its Voronoi regions).

function missingVertex(): never {
  throw new Error("A convex piece has a missing vertex.");
}

function missingDirection(): never {
  throw new Error("A convex piece has a missing face or edge direction.");
}

function support(c: Convex, d: P3): P3 {
  let best = c.points[0] ?? missingVertex();
  let bestDot = dot(best, d);
  for (let i = 1; i < c.points.length; i++) {
    const p = c.points[i] ?? missingVertex();
    const v = dot(p, d);
    if (v > bestDot) {
      bestDot = v;
      best = p;
    }
  }
  return best;
}

interface Closest {
  readonly point: P3;
  readonly keep: readonly [P3] | readonly [P3, P3] | readonly [P3, P3, P3];
}

function closestOnSegment(a: P3, b: P3): Closest {
  const ab = sub(b, a);
  const t = -dot(a, ab) / Math.max(dot(ab, ab), 1e-18);
  if (t <= 0) return { point: a, keep: [a] };
  if (t >= 1) return { point: b, keep: [b] };
  return { point: add(a, scale(ab, t)), keep: [a, b] };
}

function closestOnTriangle(a: P3, b: P3, c: P3): Closest {
  const ab = sub(b, a);
  const ac = sub(c, a);
  const ap = scale(a, -1);
  const d1 = dot(ab, ap);
  const d2 = dot(ac, ap);
  if (d1 <= 0 && d2 <= 0) return { point: a, keep: [a] };
  const bp = scale(b, -1);
  const d3 = dot(ab, bp);
  const d4 = dot(ac, bp);
  if (d3 >= 0 && d4 <= d3) return { point: b, keep: [b] };
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    return { point: add(a, scale(ab, v)), keep: [a, b] };
  }
  const cp = scale(c, -1);
  const d5 = dot(ab, cp);
  const d6 = dot(ac, cp);
  if (d6 >= 0 && d5 <= d6) return { point: c, keep: [c] };
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    return { point: add(a, scale(ac, w)), keep: [a, c] };
  }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
    return { point: add(b, scale(sub(c, b), w)), keep: [b, c] };
  }
  const denom = 1 / (va + vb + vc);
  const v = vb * denom;
  const w = vc * denom;
  return { point: add(a, add(scale(ab, v), scale(ac, w))), keep: [a, b, c] };
}

function closestOnTetra(a: P3, b: P3, c: P3, d: P3): Closest | null {
  // Origin outside the face (opposite the fourth point)?
  const outside = (p: P3, q: P3, r: P3, s: P3): boolean => {
    const n = cross(sub(q, p), sub(r, p));
    const sp = dot(scale(p, -1), n);
    const edge = sub(s, p);
    const ss = dot(edge, n);
    // Four coplanar supports enclose no volume. Compare their nondegenerate
    // triangles instead of treating the origin as inside a solid.
    // A rotated face can leave roundoff in the triple product. Compare
    // height to the edge scale, independent of model units or position.
    const normal2 = dot(n, n);
    if (ss * ss <= (32 * Number.EPSILON) ** 2 * normal2 * dot(edge, edge)) return normal2 > 0;
    return sp * ss < 0;
  };
  let best: Closest | null = null;
  let bestD = Infinity;
  const check = (p: P3, q: P3, r: P3, s: P3): void => {
    if (!outside(p, q, r, s)) return;
    const cl = closestOnTriangle(p, q, r);
    const dd = dot(cl.point, cl.point);
    if (dd < bestD) {
      bestD = dd;
      best = cl;
    }
  };
  check(a, b, c, d);
  check(a, c, d, b);
  check(a, d, b, c);
  check(b, d, c, a);
  return best; // null: the origin is inside
}

/** Closest point of A minus B to the origin: a candidate separating direction, zero when they touch or overlap.
 * Zero alone doesn't prove contact: two flat faces a small gap apart can read zero too. */
export function closestVector(a: Convex, b: Convex): P3 {
  const minkowski = (d: P3): P3 => sub(support(a, d), support(b, scale(d, -1)));
  let v = minkowski(p3(1, 0, 0));
  let simplex: Closest["keep"] = [v];
  for (let iter = 0; iter < 64; iter++) {
    const vv = dot(v, v);
    if (vv < 1e-12) return p3(0, 0, 0);
    const w = minkowski(scale(v, -1));
    if (vv - dot(v, w) <= 1e-9 * vv + 1e-9) return v;
    // The retained vertices come first. Pass the new support point last
    // without copying the simplex to append it and again to reduce it.
    let cl: Closest | null;
    if (simplex.length === 1) cl = closestOnSegment(simplex[0], w);
    else if (simplex.length === 2) cl = closestOnTriangle(simplex[0], simplex[1], w);
    else cl = closestOnTetra(simplex[0], simplex[1], simplex[2], w);
    if (!cl) return p3(0, 0, 0);
    const next = cl.point;
    if (dot(next, next) >= vv - 1e-12) return dot(next, next) < vv ? next : v;
    v = next;
    simplex = cl.keep;
  }
  return v;
}

/** Exact distance between two convex pieces; 0 when they touch or overlap. */
export function distance(a: Convex, b: Convex): number {
  const v = closestVector(a, b);
  return Math.sqrt(dot(v, v));
}

/**
 * Whether two bodies meet: some piece of one overlaps a piece of the other or is less than `toleranceMm` from it. Every
 * separating direction is tried before the distance is trusted, since `closestVector` can read zero across a small gap.
 */
export function piecesTouch(a: readonly Convex[], b: readonly Convex[], toleranceMm: number): boolean {
  const boxesA = boxesOf(a), boxesB = boxesOf(b);
  return a.some((pa, i) => {
    const boxA = boxesA[i];
    return b.some((pb, j) => {
      const boxB = boxesB[j];
      if (!boxA || !boxB || widestGap(boxA, boxB) > toleranceMm) return false;
      const overlap = penetration(pa, pb, "intersection", -toleranceMm);
      return overlap >= 0 || (overlap > -toleranceMm && distance(pa, pb) < toleranceMm);
    });
  });
}

/** `atLeast`: the bodies are proved to be this deep, and may be deeper. */
export type PairMeasure = { readonly kind: "overlap"; readonly depthMm: number; readonly atLeast?: true } | { readonly kind: "gap"; readonly gapMm: number };

/** Shared by clash inspection and clearance readings. A single cylinder must describe each whole body. */
export function straightRunOverlap(a: readonly Convex[], b: readonly Convex[]): PairMeasure | undefined {
  if (a.length === 1 && b.length === 1 && a[0]?.cylinder && b[0]?.cylinder) {
    return cylinderOverlap(a[0].cylinder, b[0].cylinder);
  }
  return undefined;
}

/** Two finite straight cylinders, after any end cuts. Keep using the sampled
 * pieces for positive clearances, skew axes and crossings near both ends. */
export function cylinderOverlap(a: Cylinder, b: Cylinder): PairMeasure | undefined {
  const u = sub(a.to, a.from), v = sub(b.to, b.from), offset = sub(b.from, a.from);
  const x = unit(u), y = unit(v);
  if (!x || !y) return;
  const alongA = dot(offset, x);
  let depth: number;
  // Subtracting translated endpoints can perturb a right angle. Only accept
  // roundoff when the resulting displacement stays below a nanometre.
  const angularNoise = Math.min(64 * Number.EPSILON, 1e-6 / Math.max(len(u), len(v)));
  if (len(cross(x, y)) <= angularNoise) {
    // Intersect the *finite* ranges even when the two axes run opposite ways.
    const end = alongA + dot(v, x);
    const axial = Math.min(len(u), Math.max(alongA, end)) - Math.max(0, Math.min(alongA, end));
    const radial = a.radiusMm + b.radiusMm - len(cross(offset, x));
    depth = Math.min(axial, radial, 2 * a.radiusMm, 2 * b.radiusMm);
  } else if (Math.abs(dot(x, y)) <= angularNoise) {
    // Looking down a cylinder spanning the other one's diameter, we see a
    // disk and a rectangle. The rectangle reaches its full width at the
    // centre plane. Its ends are square, so count the distance past each end.
    const alongB = -dot(offset, y);
    const apart = Math.abs(dot(offset, cross(x, y)));
    const atSide = (disk: Cylinder, side: Cylinder, at: number, station: number) => {
      if (at < side.radiusMm || at > len(sub(disk.to, disk.from)) - side.radiusMm) return;
      const length = len(sub(side.to, side.from));
      const offEnd = Math.max(0, -station, station - length);
      const distance = Math.hypot(offEnd, Math.max(0, apart - side.radiusMm));
      return distance > 0 ? Math.min(disk.radiusMm - distance, 2 * side.radiusMm, length) : undefined;
    };
    const through = atSide(a, b, alongA, alongB) ?? atSide(b, a, alongB, alongA);
    if (through === undefined) return;
    depth = through;
  } else return;
  return depth >= 0 ? { kind: "overlap", depthMm: depth } : undefined;
}

/** The largest ball round the middle of a piece that stays inside it: the piece is at least twice as thick. */
function innerRadius(piece: Convex): number {
  const n = Math.max(piece.points.length, 1);
  const middle = scale(piece.points.reduce(add, p3(0, 0, 0)), 1 / n);
  let least = Infinity;
  for (const axis of piece.normals) {
    const at = dot(middle, axis);
    let lo = Infinity, hi = -Infinity;
    for (const point of piece.points) {
      const d = dot(point, axis);
      if (d < lo) lo = d;
      if (d > hi) hi = d;
    }
    least = Math.min(least, at - lo, hi - at);
  }
  return least;
}

/**
 * Whether what is left of a cut body passes right through `piece` along this
 * way out: none of it reaches the faces of `piece` that would come out last.
 */
function goesThrough(cells: readonly Convex[], piece: Convex, out: P3): boolean {
  for (const n of piece.normals) {
    const lean = dot(n, out);
    if (Math.abs(lean) < 1e-6) continue;
    const back = lean > 0 ? scale(n, -1) : n;
    let reach = -Infinity;
    for (const p of piece.points) reach = Math.max(reach, dot(p, back));
    let face: Convex | undefined;
    for (const cell of cells) {
      if (!cell.points.some((p) => dot(p, back) > reach + 1e-6)) continue;
      face ??= { points: piece.points.filter((p) => dot(p, back) > reach - 1e-6), normals: [back], edges: piece.edges };
      if (penetration(cell, face, "separation") > 1e-6) return false;
    }
  }
  return true;
}

/**
 * Whether contacts hold a body from all sides: no one direction moves it
 * away from every one of them. The directions that ease each contact then
 * surround the origin.
 */
function allRound(ways: readonly P3[]): boolean {
  const none: readonly P3[] = [];
  return distance({ points: ways, normals: none, edges: none }, { points: [p3(0, 0, 0)], normals: none, edges: none }) < 1e-6;
}

/**
 * How deep two overlapping bodies are when cuts have split one into cells.
 *
 * What only reaches in from one side is as deep as the shortest move that
 * clears every cell. Two cases differ:
 *
 * - What touches all round, as a pipe does in a hole of its own size, can't
 *   back out: any move makes some contact deeper. While the middle of what it
 *   touches stays clear, it is as deep as its deepest contact.
 * - What goes right through a narrow web is measured on the block before it
 *   was cut. The web alone would make it a few millimetres deep.
 *
 * No case is less deep than the deepest single pair, measured either way:
 * `proved` is the caller's. For two single pieces that is the depth. So once that, or the search for the move, is past
 * `enoughMm`, the depth is given as "at least".
 */
function cutDepth(a: readonly Convex[], b: readonly Convex[], touching: readonly (readonly [Convex, Convex])[], proved: number, enoughMm: number): PairMeasure {
  const atLeast = (depthMm: number): PairMeasure => ({ kind: "overlap", depthMm, atLeast: true });
  const [only] = touching;
  if (only && a.length === 1 && b.length === 1) return { kind: "overlap", depthMm: penetration(only[0], only[1], "separation") };
  if (proved > enoughMm) return atLeast(proved);
  const known = new PairLimits(enoughMm);
  const pairs = touching.map(([pa, pb]) => {
    const limits = known.of(pa, pb);
    return { pa, pb, limits, depth: limits[0]?.at ?? known.furthest };
  });
  // Two cut parts can have more touching pairs than a function can take as arguments.
  const contact = pairs.reduce((deepest, pair) => Math.max(deepest, pair.depth), 0);
  if (contact > enoughMm) return atLeast(contact);
  // Only a body in several cells can hide more depth in the next one.
  const splitA = a.length > 1 && pairs.some(({ pa }) => pa.uncut), splitB = b.length > 1 && pairs.some(({ pb }) => pb.uncut);
  const radii = new Map<Convex, number>();
  const radiusOf = (piece: Convex): number => {
    let r = radii.get(piece);
    if (r === undefined) radii.set(piece, r = innerRadius(piece));
    return r;
  };
  const middleClear = pairs.every(({ pa, pb, depth }) => depth < Math.min(splitA ? radiusOf(pb) : Infinity, splitB ? radiusOf(pa) : Infinity) - 1e-6);
  if (middleClear && allRound(pairs.flatMap(({ limits }) => limits.slice(0, 1)))) return { kind: "overlap", depthMm: contact };
  const { move, length } = clearingMove(a, b, boxesOf(a), boxesOf(b), known);
  if (middleClear) {
    // The cutoff can hide a way out that eases every contact, as in a
    // widening slot. Only then retry without the distance cutoff. The step
    // cap still applies, and the infinite cutoff cannot trigger another retry.
    if (!move && length > enoughMm) {
      const full = cutDepth(a, b, touching, proved, Infinity);
      return full.kind === "overlap" && full.depthMm > enoughMm ? atLeast(Math.min(length, full.depthMm)) : full;
    }
    const start = move && scale(move, 1e-3);
    if (!start || !pairs.every(({ limits, depth }) => depthAfter(limits, start) < depth - 1e-9)) return { kind: "overlap", depthMm: contact };
  }
  if (!move && length > enoughMm) return atLeast(Math.max(contact, length));
  if (move) {
    const back = scale(move, -1);
    const answers = new Map<Convex, boolean>();
    // Only what touches a piece can reach its faces.
    const through = (piece: Convex, out: P3): boolean => {
      let answer = answers.get(piece);
      if (answer === undefined) answers.set(piece, answer = goesThrough(pairs.flatMap(({ pa, pb }) => (pa === piece ? [pb] : pb === piece ? [pa] : [])), piece, out));
      return answer;
    };
    if (!pairs.some(({ pa, pb }) => (pa.uncut && through(pb, move)) || (pb.uncut && through(pa, back)))) return { kind: "overlap", depthMm: length };
  }
  const depthMm = pairs.reduce((deepest, { pa, pb }) => Math.max(deepest, penetration(pa.uncut ?? pa, pb.uncut ?? pb, "separation")), length);
  return { kind: "overlap", depthMm };
}

/** Up to this many pairs of pieces, measuring them is as quick as boxing them first. */
const FEW_PAIRS = 8;

/** The pieces' boxes, kept for the next body this one is measured against. A body's pieces are never changed in place. */
const boxesByPieces = new WeakMap<readonly Convex[], readonly Aabb[]>();
function boxesOf(pieces: readonly Convex[]): readonly Aabb[] {
  let boxes = boxesByPieces.get(pieces);
  if (!boxes) boxesByPieces.set(pieces, boxes = pieces.map((piece) => aabbOfPoints(piece.points)));
  return boxes;
}

/** The widest of the gaps between two boxes along the axes (negative: they overlap): never more than the gap between what they hold. */
function widestGap(a: Aabb, b: Aabb): number {
  return Math.max(a.min.x - b.max.x, b.min.x - a.max.x, a.min.y - b.max.y, b.min.y - a.max.y, a.min.z - b.max.z, b.min.z - a.max.z);
}

/**
 * The closest two bodies (each a union of convex pieces) come: the deepest
 * overlap of any two pieces, else the smallest gap. Gaps wider than
 * `farMm` are not measured exactly (only "farther than that"). Nor are cut
 * bodies deeper than `enoughMm`: they are "at least" as deep as is proved by
 * then. With 0, the answer is only whether they overlap.
 */
export function measurePair(a: readonly Convex[], b: readonly Convex[], farMm: number, mode: DepthMode = "intersection", enoughMm = Infinity): PairMeasure {
  let deepest = 0;
  let nearest = Infinity;
  const touching: (readonly [Convex, Convex])[] = [];
  const cut = a.some((p) => p.uncut) || b.some((p) => p.uncut);
  // A part cut full of holes has hundreds of pieces, few of them near the other body. Their boxes rule out the rest.
  const boxed = a.length * b.length > FEW_PAIRS;
  const boxesA = boxed ? boxesOf(a) : [], boxesB = boxed ? boxesOf(b) : [];
  let i = 0;
  for (const pa of a) {
    const boxA = boxesA[i++];
    let j = 0;
    for (const pb of b) {
      const boxB = boxesB[j++];
      if (boxA && boxB) {
        const apart = widestGap(boxA, boxB);
        if (apart > 0 && (deepest > 0 || apart >= farMm || apart >= nearest)) continue;
      }
      // Once two pieces overlap, only a deeper pair changes the answer. A cut body needs every pair that touches.
      const s = penetration(pa, pb, mode, cut ? 0 : deepest);
      if (s > 0) {
        if (s > deepest) deepest = s;
        if (enoughMm <= 0) return { kind: "overlap", depthMm: 0, atLeast: true };
        if (!cut) continue;
        touching.push([pa, pb]);
        continue;
      }
      if (deepest > 0 || -s >= farMm || -s >= nearest) continue;
      const d = distance(pa, pb);
      if (d < nearest) nearest = d;
    }
  }
  if (deepest > 0) return cut ? cutDepth(a, b, touching, deepest, enoughMm) : { kind: "overlap", depthMm: deepest };
  return { kind: "gap", gapMm: nearest };
}
