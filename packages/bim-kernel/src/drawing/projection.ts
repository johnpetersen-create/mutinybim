import { p3 } from "../routing/geometry";
import type { RunPoint } from "../routing/types";
import { seenCut } from "../section-cut";
import type { DetailLevel } from "../documents";
import type { Vec2 } from "../types";
import { evenOddStrips, meshCutLoops, meshCutSegments, meshIsClosed, triangleSurface, vertex, worldTriNormal, type WorldMesh } from "./mesh-projection";
import { pieceEdgeStretches } from "./piece-seams";
import type { SurfacePiece } from "../materials/surface";
import type { ElementSolid, Piece } from "./solids";

/**
 * Orthographic projection of solids into a view's drawing frame, with exact
 * hidden-line removal against planar faces. A view's projector maps a world
 * point to (u, v) on the drawing and `near` (larger is closer to the viewer),
 * and keeps what lies between `nearMin` and `nearMax` (a section keeps from
 * its cut plane to its far clip; plans and 3D keep everything).
 *
 * Each piece contributes its front-facing faces (occluders) and its edges.
 * An edge is hidden where a face projects over it and is nearer at that
 * point: the face's depth is a plane over (u, v), the edge's depth is linear
 * along it, so each test is a clip of the edge to the face polygon followed by
 * one linear inequality. A piece's own front faces hide its back edges, so
 * boxes and ducts draw correctly from any angle.
 */

export interface ProjPoint {
  readonly u: number;
  readonly v: number;
  readonly near: number;
}

export interface Projector {
  /** Minimum visible length in the projection plane, in model millimetres. */
  readonly minEdgeMm?: number;
  /** Unit vector from the model toward the viewer. */
  readonly toViewer: RunPoint;
  readonly nearMin: number;
  readonly nearMax: number;
  project(p: RunPoint): ProjPoint;
}

/**
 * A plan's frame: looking straight down, or straight up for a ceiling plan.
 * With `cutZMm` (the plan's cut plane, absolute mm) it keeps only what lies on
 * the seen side of that plane: at or below it looking down, at or above it
 * looking up. Without it, everything is kept.
 */
export function planProjector(ceiling: boolean, cutZMm?: number): Projector {
  const k = ceiling ? -1 : 1;
  return { toViewer: p3(0, 0, k), nearMin: -Infinity, nearMax: cutZMm === undefined ? Infinity : k * cutZMm, project: (p) => ({ u: p.x, v: p.y, near: k * p.z }) };
}

/** Section frame: u along the cut from the end at the viewer's left (`seenCut`), v elevation, near = minus the distance beyond the cut plane. */
export function sectionProjector(from: Vec2, to: Vec2, direction: 1 | -1, depthMm: number): Projector {
  const { start, end } = seenCut({ start: from, end: to, direction, depthMm });
  const len = Math.hypot(end.x - start.x, end.y - start.y) || 1;
  const ax = { x: (end.x - start.x) / len, y: (end.y - start.y) / len };
  // The section looks along perp(axis) = (-y, x).
  const look = { x: -ax.y, y: ax.x };
  return {
    toViewer: p3(-look.x, -look.y, 0),
    nearMin: -depthMm,
    nearMax: 0,
    project: (p) => ({ u: (p.x - start.x) * ax.x + (p.y - start.y) * ax.y, v: p.z, near: -((p.x - start.x) * look.x + (p.y - start.y) * look.y) }),
  };
}

const COS30 = Math.cos(Math.PI / 6);
const ISO_NEAR = 1 / Math.sqrt(3);

/** The 3D view's isometric (same mapping as `isoProject`): looking from the south-west, above. */
export function isoProjector(): Projector {
  return {
    toViewer: p3(-ISO_NEAR, -ISO_NEAR, ISO_NEAR),
    nearMin: -Infinity,
    nearMax: Infinity,
    project: (p) => ({ u: (p.x - p.y) * COS30, v: (p.x + p.y) * 0.5 + p.z, near: (-p.x - p.y + p.z) * ISO_NEAR }),
  };
}

export interface Face {
  readonly owner: string;
  readonly piece: number;
  /** Counter-clockwise in (u, v). */
  readonly poly: readonly ProjPoint[];
  /** near = a·u + b·v + c over the face. */
  readonly a: number;
  readonly b: number;
  readonly c: number;
  readonly minU: number;
  readonly minV: number;
  readonly maxU: number;
  readonly maxV: number;
  /** Lambert term toward the viewer-side light, 0..1 (shaded styles). */
  readonly light: number;
  /** What the piece it is on says of its surface. Absent: as the whole element. */
  readonly surface?: SurfacePiece;
}

export interface ProjEdge {
  readonly a: ProjPoint;
  readonly b: ProjPoint;
  readonly owner: string;
  readonly piece: number;
  /**
   * Set by projectors that know each edge's faces (3D views). "back": both
   * faces turn away, so its own piece or mesh hides it entirely. "front": at
   * least one faces the viewer, so its own convex piece never hides it. A
   * mesh's front edge has neither: its other faces can hide it.
   */
  readonly facing?: "front" | "back";
}

export interface ProjectedSolid {
  readonly solid: ElementSolid;
  readonly faces: Face[];
  readonly edges: ProjEdge[];
  /** Where the solid crosses the near plane (the section cut), one convex polygon per cut piece. */
  readonly cuts: ProjPoint[][];
  /** The outline of `cuts` without the joints between them, for a body that draws its own lines (`ElementSolid.outline`). */
  readonly cutEdges?: readonly ProjEdge[];
  /** A mesh's cut: convex strips to fill and occlude (no outline of their own)… */
  readonly cutFills: ProjPoint[][];
  /** …and the closed outlines around them, drawn with the cut pen. */
  readonly cutOutlines: ProjPoint[][];
  /** Centreline pieces inside the kept range, and where a centreline crosses the cut. */
  readonly centerline: ProjEdge[];
  readonly centerCuts: ProjPoint[];
  /** Nearest and farthest kept point. */
  readonly nearest: number;
  readonly farthest: number;
}

const sub = (a: RunPoint, b: RunPoint) => p3(a.x - b.x, a.y - b.y, a.z - b.z);
const dot = (a: RunPoint, b: RunPoint) => a.x * b.x + a.y * b.y + a.z * b.z;
export const lerp = (a: ProjPoint, b: ProjPoint, t: number): ProjPoint => ({ u: a.u + (b.u - a.u) * t, v: a.v + (b.v - a.v) * t, near: a.near + (b.near - a.near) * t });

export function centroid(points: readonly RunPoint[]): RunPoint {
  let x = 0;
  let y = 0;
  let z = 0;
  for (const q of points) {
    x += q.x;
    y += q.y;
    z += q.z;
  }
  const n = points.length || 1;
  return p3(x / n, y / n, z / n);
}

/** Outward normal of a planar face of a convex piece (Newell's method, flipped away from the piece centre). */
export function outwardNormal(face: readonly RunPoint[], pieceCenter: RunPoint): RunPoint {
  let nx = 0;
  let ny = 0;
  let nz = 0;
  for (let i = 0; i < face.length; i++) {
    const a = face[i] as RunPoint;
    const b = face[(i + 1) % face.length] as RunPoint;
    nx += (a.y - b.y) * (a.z + b.z);
    ny += (a.z - b.z) * (a.x + b.x);
    nz += (a.x - b.x) * (a.y + b.y);
  }
  const len = Math.hypot(nx, ny, nz);
  if (len < 1e-9) return p3(0, 0, 0);
  let n = p3(nx / len, ny / len, nz / len);
  if (dot(n, sub(centroid(face), pieceCenter)) < 0) n = p3(-n.x, -n.y, -n.z);
  return n;
}

/** Clip a projected polygon to nearMin <= near <= nearMax. */
function clipPoly(poly: readonly ProjPoint[], lo: number, hi: number): ProjPoint[] {
  let out = [...poly];
  for (const [bound, keepAbove] of [[lo, true], [hi, false]] as const) {
    if (!Number.isFinite(bound) || out.length === 0) continue;
    const inside = (p: ProjPoint) => (keepAbove ? p.near >= bound - 1e-9 : p.near <= bound + 1e-9);
    const next: ProjPoint[] = [];
    for (let i = 0; i < out.length; i++) {
      const a = out[i] as ProjPoint;
      const b = out[(i + 1) % out.length] as ProjPoint;
      const ia = inside(a);
      const ib = inside(b);
      if (ia) next.push(a);
      if (ia !== ib) next.push(lerp(a, b, (bound - a.near) / (b.near - a.near)));
    }
    out = next;
  }
  return out;
}

/** Clip a projected segment to the kept depth range; null when nothing is left. */
export function clipEdge(a: ProjPoint, b: ProjPoint, lo: number, hi: number): [ProjPoint, ProjPoint] | null {
  let t0 = 0;
  let t1 = 1;
  const d = b.near - a.near;
  for (const [bound, keepAbove] of [[lo, true], [hi, false]] as const) {
    if (!Number.isFinite(bound)) continue;
    if (Math.abs(d) < 1e-12) {
      if (keepAbove ? a.near < bound - 1e-9 : a.near > bound + 1e-9) return null;
      continue;
    }
    const t = (bound - a.near) / d;
    if (keepAbove === d > 0) t0 = Math.max(t0, t);
    else t1 = Math.min(t1, t);
  }
  if (t1 - t0 < 1e-9) return null;
  return [lerp(a, b, t0), lerp(a, b, t1)];
}

export function signedArea(poly: readonly ProjPoint[]): number {
  let s = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i] as ProjPoint;
    const b = poly[(i + 1) % poly.length] as ProjPoint;
    s += a.u * b.v - b.u * a.v;
  }
  return s / 2;
}

/** Plane near = a·u + b·v + c through a projected polygon (least-squares over its first three well-spread points). */
export function planeOf(poly: readonly ProjPoint[]): { a: number; b: number; c: number } | null {
  const p0 = poly[0];
  if (!p0) return null;
  let best: { a: number; b: number; c: number } | null = null;
  let bestDet = 0;
  for (let i = 1; i + 1 < poly.length; i++) {
    const p1 = poly[i] as ProjPoint;
    const p2 = poly[i + 1] as ProjPoint;
    const du1 = p1.u - p0.u;
    const dv1 = p1.v - p0.v;
    const du2 = p2.u - p0.u;
    const dv2 = p2.v - p0.v;
    const det = du1 * dv2 - du2 * dv1;
    if (Math.abs(det) <= Math.abs(bestDet)) continue;
    const dn1 = p1.near - p0.near;
    const dn2 = p2.near - p0.near;
    const a = (dn1 * dv2 - dn2 * dv1) / det;
    const b = (du1 * dn2 - du2 * dn1) / det;
    best = { a, b, c: p0.near - a * p0.u - b * p0.v };
    bestDet = det;
  }
  return best;
}

/** Convex hull of projected points in (u, v), counter-clockwise, keeping each point's depth. */
export function hullProj(points: readonly ProjPoint[]): ProjPoint[] {
  const pts = [...points].sort((a, b) => a.u - b.u || a.v - b.v);
  if (pts.length < 3) return pts;
  const cr = (o: ProjPoint, a: ProjPoint, b: ProjPoint) => (a.u - o.u) * (b.v - o.v) - (a.v - o.v) * (b.u - o.u);
  const lower: ProjPoint[] = [];
  for (const p of pts) {
    while (lower.length >= 2 && cr(lower[lower.length - 2] as ProjPoint, lower[lower.length - 1] as ProjPoint, p) <= 1e-9) lower.pop();
    lower.push(p);
  }
  const upper: ProjPoint[] = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i] as ProjPoint;
    while (upper.length >= 2 && cr(upper[upper.length - 2] as ProjPoint, upper[upper.length - 1] as ProjPoint, p) <= 1e-9) upper.pop();
    upper.push(p);
  }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}

export function pieceFaces(piece: Piece): RunPoint[][] {
  const n = piece.r0.length;
  const faces: RunPoint[][] = [];
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    faces.push([piece.r0[i] as RunPoint, piece.r0[j] as RunPoint, piece.r1[j] as RunPoint, piece.r1[i] as RunPoint]);
  }
  faces.push([...piece.r0]);
  faces.push([...piece.r1]);
  return faces;
}

/** Projected edges shorter than this (drawing frame mm) are dropped. */
export const MIN_EDGE_MM = 3;

/**
 * Fine close-ups can resolve strokes smaller than the normal 3 mm cutoff.
 * Preserve segments as short as a 0.2 mm printed stroke, including fragments
 * exposed by hidden-line removal. Keep the usual budget at building scales.
 */
export function atDrawingScale(projector: Projector, scale: number, detail: DetailLevel): Projector {
  const minEdgeMm = 0.2 * scale;
  return detail === "fine" && minEdgeMm > 0 && minEdgeMm < MIN_EDGE_MM ? { ...projector, minEdgeMm } : projector;
}

/** A face from a projected polygon (turned counter-clockwise); null when it has no area or no plane. */
function faceOf(owner: string, piece: number, points: readonly ProjPoint[], light: number): Face | null {
  if (points.length < 3) return null;
  const area = signedArea(points);
  if (Math.abs(area) < 1e-6) return null;
  const poly = area < 0 ? [...points].reverse() : points;
  const plane = planeOf(poly);
  if (!plane) return null;
  let minU = Infinity;
  let minV = Infinity;
  let maxU = -Infinity;
  let maxV = -Infinity;
  for (const q of poly) {
    if (q.u < minU) minU = q.u;
    if (q.u > maxU) maxU = q.u;
    if (q.v < minV) minV = q.v;
    if (q.v > maxV) maxV = q.v;
  }
  return { owner, piece, poly, ...plane, minU, minV, maxU, maxV, light };
}

/** What the near plane cuts of a projected body, as faces on that plane. */
export function cutShapeFaces({ solid, cuts, cutFills }: ProjectedSolid): Face[] {
  return [...cuts, ...cutFills].flatMap((shape) => faceOf(solid.owner, -2, shape, 1) ?? []);
}

/**
 * What the near plane cuts of a mesh, each separate convex outline whole. The mesh's own cut comes in level strips, and
 * a small round one's are too thin to point at. Empty where an outline turns in or has another inside it.
 */
export function cutOutlineFaces({ solid, cutOutlines }: ProjectedSolid): Face[] {
  const whole = cutOutlines.map((loop) => {
    const hull = hullProj([...loop]);
    return Math.abs(Math.abs(signedArea(hull)) - Math.abs(signedArea(loop))) < 1e-3 * Math.abs(signedArea(hull)) ? faceOf(solid.owner, -2, hull, 1) : null;
  });
  const faces = whole.flatMap((face) => face ?? []);
  const apart = faces.every((f, i) => faces.every((g, j) => i === j || f.minU > g.maxU || g.minU > f.maxU || f.minV > g.maxV || g.minV > f.maxV));
  return apart && faces.length === cutOutlines.length ? faces : [];
}

/** A body must reach this far to both sides of the near plane to be cut by it (one that only touches it is not). */
const CUT_STRADDLE_MM = 1e-6;

/**
 * Where a convex piece crosses the near plane (`hi`), its section there as a
 * face seen square on: what is left of a cut body still hides what is behind
 * its section.
 */
function pieceCutFace(owner: string, pi: number, p0: readonly ProjPoint[], p1: readonly ProjPoint[], hi: number): Face | null {
  let nearest = -Infinity;
  let farthest = Infinity;
  for (const q of p0) {
    if (q.near > nearest) nearest = q.near;
    if (q.near < farthest) farthest = q.near;
  }
  for (const q of p1) {
    if (q.near > nearest) nearest = q.near;
    if (q.near < farthest) farthest = q.near;
  }
  if (nearest <= hi + CUT_STRADDLE_MM || farthest >= hi - CUT_STRADDLE_MM) return null;
  const n = p0.length;
  const crossings: ProjPoint[] = [];
  const meet = (a: ProjPoint, b: ProjPoint) => {
    if ((a.near - hi) * (b.near - hi) > 0 || a.near === b.near) return;
    const q = lerp(a, b, (hi - a.near) / (b.near - a.near));
    crossings.push({ u: q.u, v: q.v, near: hi });
  };
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    meet(p0[i] as ProjPoint, p0[j] as ProjPoint);
    meet(p1[i] as ProjPoint, p1[j] as ProjPoint);
    meet(p0[i] as ProjPoint, p1[i] as ProjPoint);
  }
  return faceOf(owner, pi, hullProj(crossings), 1);
}

/**
 * Front-facing faces of `solid` under `proj`, without projecting edges,
 * section cuts, centerlines, or running coplanar seam removal. Used by plan
 * occlusion and shaded-plan fills, which never read projected edges.
 *
 * A projector with a near plane (a plan's cut plane) keeps only what lies
 * behind it: a body wholly in front of the plane gives no faces, and a body
 * the plane cuts gives the faces of what is left plus its section at the
 * plane, so it hides exactly what its seen part covers.
 */
export function projectSolidFaces(solid: ElementSolid, proj: Projector): Face[] {
  const faces: Face[] = [];
  const lo = proj.nearMin;
  const hi = proj.nearMax;
  const cut = Number.isFinite(hi);
  let pi = -1;
  for (const piece of solid.pieces) {
    pi++;
    const n = piece.r0.length;
    if (n < 2 || piece.r1.length !== n) continue;
    const center = centroid([...piece.r0, ...piece.r1]);
    const p0 = piece.r0.map((q) => proj.project(q));
    const p1 = piece.r1.map((q) => proj.project(q));
    const world = pieceFaces(piece);
    let fi = -1;
    for (const wf of world) {
      fi++;
      const normal = outwardNormal(wf, center);
      const toward = dot(normal, proj.toViewer);
      if (toward <= 1e-6) continue;
      const projected = fi < n ? [p0[fi] as ProjPoint, p0[(fi + 1) % n] as ProjPoint, p1[(fi + 1) % n] as ProjPoint, p1[fi] as ProjPoint] : fi === n ? p0 : p1;
      let poly = clipPoly(projected, lo, hi);
      if (poly.length < 3) continue;
      const area = signedArea(poly);
      if (Math.abs(area) < 1e-6) continue;
      if (area < 0) poly = [...poly].reverse();
      const plane = planeOf(poly);
      if (!plane) continue;
      let minU = Infinity;
      let minV = Infinity;
      let maxU = -Infinity;
      let maxV = -Infinity;
      for (const q of poly) {
        if (q.u < minU) minU = q.u;
        if (q.u > maxU) maxU = q.u;
        if (q.v < minV) minV = q.v;
        if (q.v > maxV) maxV = q.v;
      }
      faces.push({ owner: solid.owner, piece: pi, poly, ...plane, minU, minV, maxU, maxV, light: toward, ...(piece.surface ? { surface: piece.surface } : {}) });
    }
    if (cut) {
      const cap = pieceCutFace(solid.owner, pi, p0, p1, hi);
      if (cap) faces.push(piece.surface ? { ...cap, surface: piece.surface } : cap);
    }
  }
  if (solid.mesh) projectMeshFaces(solid.owner, solid.mesh, proj, faces);
  return faces;
}

function projectMeshFaces(owner: string, mesh: WorldMesh, proj: Projector, faces: Face[]): void {
  const lo = proj.nearMin;
  const hi = proj.nearMax;
  const count = mesh.positions.length / 3;
  const projected = new Array<ProjPoint>(count);
  for (let i = 0; i < count; i++) projected[i] = proj.project(vertex(mesh, i));
  const tris = mesh.indices.length / 3;
  for (let t = 0; t < tris; t++) {
    const toward = dot(worldTriNormal(mesh, t), proj.toViewer);
    if (toward <= 1e-6) continue;
    const i0 = mesh.indices[3 * t] ?? 0;
    const i1 = mesh.indices[3 * t + 1] ?? 0;
    const i2 = mesh.indices[3 * t + 2] ?? 0;
    const c0 = projected[i0];
    const c1 = projected[i1];
    const c2 = projected[i2];
    if (!c0 || !c1 || !c2) throw new Error("A mesh triangle is missing one of its corners.");
    let poly = clipPoly([c0, c1, c2], lo, hi);
    if (poly.length < 3) continue;
    const area = signedArea(poly);
    if (Math.abs(area) < 1e-6) continue;
    if (area < 0) poly = [...poly].reverse();
    const plane = planeOf(poly);
    if (!plane) continue;
    let minU = Infinity;
    let minV = Infinity;
    let maxU = -Infinity;
    let maxV = -Infinity;
    for (const q of poly) {
      if (q.u < minU) minU = q.u;
      if (q.u > maxU) maxU = q.u;
      if (q.v < minV) minV = q.v;
      if (q.v > maxV) maxV = q.v;
    }
    const surface = triangleSurface(mesh, t);
    faces.push({ owner, piece: -2, poly, ...plane, minU, minV, maxU, maxV, light: toward, ...(surface ? { surface } : {}) });
  }
  // The section of a cut body at the near plane, as convex strips. An open sheet has no inside to fill.
  if (!Number.isFinite(hi)) return;
  let nearest = -Infinity;
  let farthest = Infinity;
  for (const q of projected) {
    if (q.near > nearest) nearest = q.near;
    if (q.near < farthest) farthest = q.near;
  }
  if (nearest <= hi + CUT_STRADDLE_MM || farthest >= hi - CUT_STRADDLE_MM || !meshIsClosed(mesh)) return;
  const loops = meshCutLoops(mesh.indices, projected, (q) => hi - q.near, lerp).filter((l) => Math.abs(signedArea(l)) > 1);
  for (const strip of evenOddStrips(loops, (u, v) => ({ u, v, near: hi }))) {
    const cap = faceOf(owner, -2, strip, 1);
    if (cap) faces.push(cap);
  }
}

/** The piece index of a body's own lines (`ElementSolid.outline`): no piece's face is spared from hiding them. */
export const OUTLINE_PIECE = -3;

/** Whether a line shows on the near side of its body: one of the faces beside it looks at the viewer. */
export const outlineFacing = (normals: readonly RunPoint[], proj: Projector): "front" | "back" =>
  normals.some((n) => dot(n, proj.toViewer) > 1e-6) ? "front" : "back";

export function projectSolid(solid: ElementSolid, proj: Projector): ProjectedSolid {
  const faces: Face[] = [];
  const edges: ProjEdge[] = [];
  const cuts: ProjPoint[][] = [];
  let nearest = -Infinity;
  let farthest = Infinity;
  const lo = proj.nearMin;
  const hi = proj.nearMax;
  const keepEdge = (a: ProjPoint, b: ProjPoint, piece: number, facing?: "front" | "back") => {
    const c = clipEdge(a, b, lo, hi);
    // A lengthwise edge seen end-on projects to a point: nothing to draw.
    if (!c || Math.hypot(c[1].u - c[0].u, c[1].v - c[0].v) < (proj.minEdgeMm ?? MIN_EDGE_MM)) return;
    edges.push({ a: c[0], b: c[1], owner: solid.owner, piece, ...(facing ? { facing } : {}) });
    nearest = Math.max(nearest, c[0].near, c[1].near);
    farthest = Math.min(farthest, c[0].near, c[1].near);
  };
  for (const e of solid.outline ?? []) keepEdge(proj.project(e.a), proj.project(e.b), OUTLINE_PIECE, outlineFacing(e.normals, proj));
  const stretches = pieceEdgeStretches(solid);
  solid.pieces.forEach((piece, pi) => {
    const n = piece.r0.length;
    if (n < 2 || piece.r1.length !== n) return;
    const center = centroid([...piece.r0, ...piece.r1]);
    const p0 = piece.r0.map((q) => proj.project(q));
    const p1 = piece.r1.map((q) => proj.project(q));
    const world = pieceFaces(piece);
    const facing: boolean[] = [];
    world.forEach((wf, fi) => {
      const normal = outwardNormal(wf, center);
      const toward = dot(normal, proj.toViewer);
      facing.push(toward > 1e-6);
      if (toward <= 1e-6) return;
      const projected = fi < n ? [p0[fi] as ProjPoint, p0[(fi + 1) % n] as ProjPoint, p1[(fi + 1) % n] as ProjPoint, p1[fi] as ProjPoint] : fi === n ? p0 : p1;
      let poly = clipPoly(projected, lo, hi);
      if (poly.length < 3) return;
      const area = signedArea(poly);
      if (Math.abs(area) < 1e-6) return;
      if (area < 0) poly = [...poly].reverse();
      const plane = planeOf(poly);
      if (!plane) return;
      let minU = Infinity;
      let minV = Infinity;
      let maxU = -Infinity;
      let maxV = -Infinity;
      for (const q of poly) {
        minU = Math.min(minU, q.u);
        maxU = Math.max(maxU, q.u);
        minV = Math.min(minV, q.v);
        maxV = Math.max(maxV, q.v);
      }
      faces.push({ owner: solid.owner, piece: pi, poly, ...plane, minU, minV, maxU, maxV, light: toward, ...(piece.surface ? { surface: piece.surface } : {}) });
    });
    const keep = (slot: number, a: ProjPoint, b: ProjPoint) => {
      for (const [t0, t1] of stretches(pi, slot)) keepEdge(lerp(a, b, t0), lerp(a, b, t1), pi);
    };
    for (let i = 0; i < n && !solid.outline; i++) {
      const j = (i + 1) % n;
      if (piece.edge0) keep(i, p0[i] as ProjPoint, p0[j] as ProjPoint);
      if (piece.edge1) keep(n + i, p1[i] as ProjPoint, p1[j] as ProjPoint);
      // A lengthwise edge of a sampled curve is only a line where the surface turns away (a silhouette).
      const silhouette = facing[i] !== facing[(i - 1 + n) % n];
      if (!piece.smooth || silhouette) keep(2 * n + i, p0[i] as ProjPoint, p1[i] as ProjPoint);
    }
    if (Number.isFinite(hi)) {
      const crossings: ProjPoint[] = [];
      const meet = (a: ProjPoint, b: ProjPoint) => {
        if ((a.near - hi) * (b.near - hi) > 0 || a.near === b.near) return;
        crossings.push(lerp(a, b, (hi - a.near) / (b.near - a.near)));
      };
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        meet(p0[i] as ProjPoint, p0[j] as ProjPoint);
        meet(p1[i] as ProjPoint, p1[j] as ProjPoint);
        meet(p0[i] as ProjPoint, p1[i] as ProjPoint);
      }
      const poly = hullProj(crossings);
      // A body that draws its own lines needs its slivers too, or the joints beside them would stay.
      if (poly.length >= 3 && Math.abs(signedArea(poly)) > (solid.outline ? 1e-6 : 1)) cuts.push(poly);
    }
  });
  const cutFills: ProjPoint[][] = [];
  const cutOutlines: ProjPoint[][] = [];
  if (solid.mesh) {
    const m = projectMesh(solid.owner, solid.mesh, proj, faces, edges, cutFills, cutOutlines);
    nearest = Math.max(nearest, m.nearest);
    farthest = Math.min(farthest, m.farthest);
  }
  const centerline: ProjEdge[] = [];
  const centerCuts: ProjPoint[] = [];
  for (const [a, b] of solid.centerline ?? []) {
    const pa = proj.project(a);
    const pb = proj.project(b);
    const c = clipEdge(pa, pb, lo, hi);
    if (c) centerline.push({ a: c[0], b: c[1], owner: solid.owner, piece: -1 });
    if (Number.isFinite(hi) && (pa.near - hi) * (pb.near - hi) <= 0 && pa.near !== pb.near) centerCuts.push(lerp(pa, pb, (hi - pa.near) / (pb.near - pa.near)));
  }
  return { solid, faces, edges, cuts, ...cutEdgesOf(solid, cuts), cutFills, cutOutlines, centerline, centerCuts, nearest, farthest };
}

/** Two edges of cut pieces this close are one joint, mm. */
const CUT_JOINT_MM = 0.05;

/**
 * Where the pieces of one body are cut, only the lines round them all: each edge, less the stretches where another
 * piece stands against it from the other side.
 */
function cutEdgesOf(solid: ElementSolid, cuts: readonly (readonly ProjPoint[])[]): Pick<ProjectedSolid, "cutEdges"> {
  if (!solid.outline || cuts.length === 0) return {};
  const edges = cuts.flatMap((poly, piece) => {
    const ring = signedArea(poly) < 0 ? [...poly].reverse() : poly;
    return ring.flatMap((a, i) => {
      const b = ring[(i + 1) % ring.length] as ProjPoint;
      const size = Math.hypot(b.u - a.u, b.v - a.v);
      return size > 1e-9 ? [{ a, b, piece, size, u: (b.u - a.u) / size, v: (b.v - a.v) / size }] : [];
    });
  });
  const cutEdges = edges.flatMap((e): ProjEdge[] => {
    const along = (p: ProjPoint): number => (p.u - e.a.u) * e.u + (p.v - e.a.v) * e.v;
    const on = (p: ProjPoint): boolean => Math.abs((p.v - e.a.v) * e.u - (p.u - e.a.u) * e.v) < CUT_JOINT_MM;
    let left: readonly (readonly [number, number])[] = [[0, e.size]];
    for (const o of edges) {
      // Rings run the same way round, so a piece on the other side has its edge running back.
      if (o.piece === e.piece || o.u * e.u + o.v * e.v >= 0 || !on(o.a) || !on(o.b)) continue;
      const [from, to] = [along(o.b), along(o.a)];
      left = left.flatMap(([s, t]) => [[s, Math.min(t, from)] as const, [Math.max(s, to), t] as const].filter(([p, q]) => q - p > CUT_JOINT_MM));
    }
    return left.map(([s, t]) => ({ a: lerp(e.a, e.b, s / e.size), b: lerp(e.a, e.b, t / e.size), owner: solid.owner, piece: e.piece }));
  });
  return { cutEdges };
}

/** A triangle mesh's front faces, sharp and silhouette edges, and section cut. */
function projectMesh(owner: string, mesh: WorldMesh, proj: Projector, faces: Face[], edges: ProjEdge[], cutFills: ProjPoint[][], cutOutlines: ProjPoint[][]): { nearest: number; farthest: number } {
  const lo = proj.nearMin;
  const hi = proj.nearMax;
  const count = mesh.positions.length / 3;
  const projected: ProjPoint[] = [];
  for (let i = 0; i < count; i++) projected.push(proj.project(vertex(mesh, i)));
  const tris = mesh.indices.length / 3;
  const facing: boolean[] = [];
  let nearest = -Infinity;
  let farthest = Infinity;
  for (let t = 0; t < tris; t++) {
    const toward = dot(worldTriNormal(mesh, t), proj.toViewer);
    facing.push(toward > 1e-6);
    if (toward <= 1e-6) continue;
    const corner = (k: number) => projected[mesh.indices[3 * t + k] ?? 0] as ProjPoint;
    let poly = clipPoly([corner(0), corner(1), corner(2)], lo, hi);
    if (poly.length < 3) continue;
    const area = signedArea(poly);
    if (Math.abs(area) < 1e-6) continue;
    if (area < 0) poly = [...poly].reverse();
    const plane = planeOf(poly);
    if (!plane) continue;
    let minU = Infinity;
    let minV = Infinity;
    let maxU = -Infinity;
    let maxV = -Infinity;
    for (const q of poly) {
      minU = Math.min(minU, q.u);
      maxU = Math.max(maxU, q.u);
      minV = Math.min(minV, q.v);
      maxV = Math.max(maxV, q.v);
    }
    const surface = triangleSurface(mesh, t);
    faces.push({ owner, piece: -2, poly, ...plane, minU, minV, maxU, maxV, light: toward, ...(surface ? { surface } : {}) });
  }
  for (const e of mesh.edges) {
    const silhouette = e.t1 >= 0 && facing[e.t0] !== facing[e.t1];
    if (!e.sharp && !silhouette) continue;
    // A crease between two faces both turned away is hidden by the mesh itself; leave it to hidden-line removal.
    const c = clipEdge(projected[e.a] as ProjPoint, projected[e.b] as ProjPoint, lo, hi);
    if (!c || Math.hypot(c[1].u - c[0].u, c[1].v - c[0].v) < (proj.minEdgeMm ?? MIN_EDGE_MM)) continue;
    edges.push({ a: c[0], b: c[1], owner, piece: -2 });
    nearest = Math.max(nearest, c[0].near, c[1].near);
    farthest = Math.min(farthest, c[0].near, c[1].near);
  }
  if (Number.isFinite(hi) && mesh.surface) {
    for (const [a, b] of meshCutSegments(mesh.indices, projected, (q) => hi - q.near, lerp)) {
      edges.push({ a, b, owner, piece: -2 });
      nearest = Math.max(nearest, hi);
      farthest = Math.min(farthest, hi);
    }
  } else if (Number.isFinite(hi)) {
    const loops = meshCutLoops(mesh.indices, projected, (q) => hi - q.near, lerp);
    for (const l of loops) if (Math.abs(signedArea(l)) > 1) cutOutlines.push(l);
    cutFills.push(...evenOddStrips(cutOutlines, (u, v) => ({ u, v, near: hi })));
  }
  return { nearest, farthest };
}

/** Most faces a leaf of the index holds. */
const LEAF_FACES = 6;
/** Numbers per node: its box (u and v), the nearest any of its faces comes, and its first child (inner) or minus its first face slot minus 1 (leaf). */
const NODE = 7;

/** What the tree reads of a face: its box, its plane and its corners. */
export type IndexedFace = Pick<Face, "minU" | "minV" | "maxU" | "maxV" | "a" | "b" | "c"> & { readonly poly: readonly { readonly u: number; readonly v: number }[] };

/**
 * Faces in a tree of boxes over (u, v), for the per-edge occluder lookup.
 * Each node also knows how near its faces come, so an edge skips everything
 * behind it without looking at one face. A drawing mixes faces a kilometre
 * wide (a site's ground) with faces a few millimetres wide (a pipe fitting);
 * a tree splits where the faces are, so the cost of a lookup follows what is
 * near the edge and not how far the drawing reaches.
 *
 * Faces are added first and looked up after; one added between lookups
 * rebuilds the tree at the next one.
 */
export class FaceIndex<F extends IndexedFace = Face> {
  private readonly faces: F[] = [];
  private nodes: Float64Array | null = null;
  private slots = new Uint32Array(0);
  // Link registrations by slot. The same face object may be added more than once.
  private behind = new Map<number, number>();

  add(face: F): void {
    // A face with no real extent covers nothing.
    if (!(Number.isFinite(face.minU) && Number.isFinite(face.maxU) && Number.isFinite(face.minV) && Number.isFinite(face.maxV))) return;
    this.faces.push(face);
    this.nodes = null;
  }

  /**
   * The faces with nothing of the same outline in front of them. A row of like
   * trusses seen from its end stacks each face behind its twin, and whatever a
   * face hides, its twin in front hides too: one lookup then reads one face of
   * each stack, not all of them.
   */
  private fronts(): number[] {
    this.behind = new Map();
    const stacks = new Map<string, number[]>();
    for (const id of sharedBoxes(this.faces)) {
      const f = this.faces[id] as F;
      let key = "";
      for (const q of f.poly) key += `${outlineStep(q.u)},${outlineStep(q.v)};`;
      const stack = stacks.get(key);
      if (stack) stack.push(id);
      else stacks.set(key, [id]);
    }
    const covered = new Set<number>();
    for (const stack of stacks.values()) {
      if (stack.length === 1) continue;
      stack.sort((x, y) => nearSum(this.faces[y] as F) - nearSum(this.faces[x] as F));
      let front: number | null = null;
      for (const f of stack) {
        if (front !== null && inFront(this.faces[front] as F, this.faces[f] as F)) {
          this.behind.set(front, f);
          covered.add(f);
        }
        front = f;
      }
    }
    const ids: number[] = [];
    for (let i = 0; i < this.faces.length; i++) if (!covered.has(i)) ids.push(i);
    return ids;
  }

  private build(): Float64Array {
    const ids = this.fronts();
    const faces = ids.map((i) => this.faces[i] as F);
    const n = faces.length;
    const slots = new Uint32Array(n);
    const midU = new Float64Array(n);
    const midV = new Float64Array(n);
    const nearest = new Float64Array(n);
    faces.forEach((f, i) => {
      slots[i] = i;
      midU[i] = (f.minU + f.maxU) / 2;
      midV[i] = (f.minV + f.maxV) / 2;
      // The nearest its plane comes over its own outline, which is what an edge is compared with.
      let near = -Infinity;
      for (const q of f.poly) {
        const d = f.a * q.u + f.b * q.v + f.c;
        if (!(d <= near)) near = d;
      }
      nearest[i] = Number.isNaN(near) ? Infinity : near;
    });
    const out: number[] = [];
    const fill = (node: number, from: number, to: number): void => {
      let minU = Infinity;
      let minV = Infinity;
      let maxU = -Infinity;
      let maxV = -Infinity;
      let near = -Infinity;
      let loU = Infinity;
      let hiU = -Infinity;
      let loV = Infinity;
      let hiV = -Infinity;
      for (let k = from; k < to; k++) {
        const id = slots[k] as number;
        const f = faces[id] as F;
        if (f.minU < minU) minU = f.minU;
        if (f.minV < minV) minV = f.minV;
        if (f.maxU > maxU) maxU = f.maxU;
        if (f.maxV > maxV) maxV = f.maxV;
        near = Math.max(near, nearest[id] as number);
        loU = Math.min(loU, midU[id] as number);
        hiU = Math.max(hiU, midU[id] as number);
        loV = Math.min(loV, midV[id] as number);
        hiV = Math.max(hiV, midV[id] as number);
      }
      const at = node * NODE;
      out[at] = minU;
      out[at + 1] = minV;
      out[at + 2] = maxU;
      out[at + 3] = maxV;
      out[at + 4] = near;
      out[at + 6] = to - from;
      if (to - from <= LEAF_FACES) {
        out[at + 5] = -from - 1;
        return;
      }
      // Halve the faces across the wider spread of their centres: always balanced, so never deep.
      const mid = (from + to) >> 1;
      selectNth(slots, hiU - loU >= hiV - loV ? midU : midV, from, to - 1, mid);
      const child = out.length / NODE;
      out[at + 5] = child;
      for (let k = 0; k < 2 * NODE; k++) out.push(0);
      fill(child, from, mid);
      fill(child + 1, mid, to);
    };
    for (let k = 0; k < NODE; k++) out.push(0);
    fill(0, 0, n);
    for (let i = 0; i < n; i++) slots[i] = ids[slots[i] as number] as number;
    this.slots = slots;
    return (this.nodes = Float64Array.from(out));
  }

  /**
   * Calls `visit` with each face whose box the segment a→b crosses and whose
   * plane comes nearer than `behind` somewhere on its outline, nearer groups
   * first. Stops when `visit` returns true.
   */
  along(a: { readonly u: number; readonly v: number }, b: { readonly u: number; readonly v: number }, behind: number, visit: (f: F) => boolean, ignore?: (f: F) => boolean): void {
    if (this.faces.length === 0) return;
    const nodes = this.nodes ?? this.build();
    const minU = Math.min(a.u, b.u);
    const maxU = Math.max(a.u, b.u);
    const minV = Math.min(a.v, b.v);
    const maxV = Math.max(a.v, b.v);
    const du = b.u - a.u;
    const dv = b.v - a.v;
    const reachU = Math.abs(du);
    const reachV = Math.abs(dv);
    const slack = 1e-6 * (reachU + reachV);
    /** The segment's line passes the box by: its corners are all on one side. */
    const passes = (u0: number, v0: number, u1: number, v1: number) =>
      Math.abs(du * ((v0 + v1) / 2 - a.v) - dv * ((u0 + u1) / 2 - a.u)) > (reachU * (v1 - v0) + reachV * (u1 - u0)) / 2 + slack;
    const misses = (at: number) =>
      (nodes[at + 4] as number) <= behind || (nodes[at + 2] as number) < minU || (nodes[at] as number) > maxU || (nodes[at + 3] as number) < minV || (nodes[at + 1] as number) > maxV ||
      passes(nodes[at] as number, nodes[at + 1] as number, nodes[at + 2] as number, nodes[at + 3] as number);
    const stack = [0];
    while (stack.length > 0) {
      const at = (stack.pop() as number) * NODE;
      if (misses(at)) continue;
      const child = nodes[at + 5] as number;
      if (child >= 0) {
        const nearerFirst = (nodes[child * NODE + 4] as number) >= (nodes[(child + 1) * NODE + 4] as number);
        stack.push(nearerFirst ? child + 1 : child, nearerFirst ? child : child + 1);
        continue;
      }
      const from = -child - 1;
      for (let k = from; k < from + (nodes[at + 6] as number); k++) {
        let id: number | undefined = this.slots[k] as number;
        const f = this.faces[id] as F;
        if (f.maxU < minU || f.minU > maxU || f.maxV < minV || f.minV > maxV || passes(f.minU, f.minV, f.maxU, f.maxV)) continue;
        while (id !== undefined && ignore?.(this.faces[id] as F)) id = this.behind.get(id);
        if (id !== undefined && visit(this.faces[id] as F)) return;
      }
    }
  }

  /** Calls `visit` with each face whose box overlaps `box` and that comes nearer than `behind`. Stops when `visit` returns true. */
  over(box: Pick<Face, "minU" | "minV" | "maxU" | "maxV">, behind: number, visit: (f: F) => boolean): void {
    if (this.faces.length === 0) return;
    const nodes = this.nodes ?? this.build();
    const stack = [0];
    while (stack.length > 0) {
      const at = (stack.pop() as number) * NODE;
      if ((nodes[at + 4] as number) <= behind || (nodes[at + 2] as number) <= box.minU || (nodes[at] as number) >= box.maxU || (nodes[at + 3] as number) <= box.minV || (nodes[at + 1] as number) >= box.maxV) continue;
      const child = nodes[at + 5] as number;
      if (child >= 0) {
        stack.push(child, child + 1);
        continue;
      }
      const from = -child - 1;
      for (let k = from; k < from + (nodes[at + 6] as number); k++) {
        const first = this.slots[k] as number;
        const front = this.faces[first] as F;
        if (front.maxU <= box.minU || front.minU >= box.maxU || front.maxV <= box.minV || front.minV >= box.maxV) continue;
        // Unlike `along`, this reads a whole stack: its caller asks what lies there, not what hides it.
        for (let id: number | undefined = first; id !== undefined; id = this.behind.get(id)) if (visit(this.faces[id] as F)) return;
      }
    }
  }
}

/** Outlines are compared to a millionth of a millimetre: turning a model leaves less noise than that. */
const outlineStep = (mm: number): number => Math.round(mm * 1e6);

/**
 * The faces whose box may be another's too: every face of a stack, and a few by chance. Most views stack nothing, so
 * this counts numbers and leaves writing outlines out to the faces it can't tell apart.
 */
function sharedBoxes(faces: readonly IndexedFace[]): number[] {
  const size = 2 ** Math.ceil(Math.log2(faces.length * 4 + 1));
  const seen = new Uint8Array(size);
  const slots = Uint32Array.from(faces, (f) => {
    let hash = 0;
    for (const edge of [f.minU, f.minV, f.maxU, f.maxV]) hash = Math.imul(hash ^ outlineStep(edge) ^ Math.floor(outlineStep(edge) / 2 ** 32), 0x9e3779b1);
    return (hash ^ (hash >>> 15)) & (size - 1);
  });
  for (const slot of slots) seen[slot] = Math.min(2, (seen[slot] as number) + 1);
  const ids: number[] = [];
  for (let i = 0; i < slots.length; i++) if (seen[slots[i] as number] === 2) ids.push(i);
  return ids;
}

const nearAtCorner = (f: IndexedFace, q: IndexedFace["poly"][number]) => f.a * q.u + f.b * q.v + f.c;
const nearSum = (f: IndexedFace) => f.poly.reduce((sum, q) => sum + nearAtCorner(f, q), 0) / f.poly.length;
/** `x` is at least as near as `y` over the whole of their shared outline (both are planes, so its corners decide). */
const inFront = (x: IndexedFace, y: IndexedFace) => y.poly.every((q) => nearAtCorner(x, q) >= nearAtCorner(y, q));

/** Reorder ids[lo..hi] so ids[n] is the one a full sort by `key` puts there, with none greater before it and none less after (Hoare's selection). */
export function selectNth(ids: Uint32Array, key: Float64Array, lo: number, hi: number, n: number): void {
  while (lo < hi) {
    const pivot = key[ids[(lo + hi) >> 1] as number] as number;
    let i = lo;
    let j = hi;
    while (i <= j) {
      while ((key[ids[i] as number] as number) < pivot) i++;
      while ((key[ids[j] as number] as number) > pivot) j--;
      if (i <= j) {
        const swap = ids[i] as number;
        ids[i] = ids[j] as number;
        ids[j] = swap;
        i++;
        j--;
      }
    }
    if (n <= j) hi = j;
    else if (n >= i) lo = i;
    else return;
  }
}

/** Edges strictly inside a face by this much (drawing frame mm) count as covered; edges on its outline do not. */
export const INSET_MM = 0.5;
/** A face must be this much nearer than the edge to hide it. */
const DEPTH_EPS_MM = 1;

// Many edges clip against the same projected face. Measure only the sides
// reached, once per immutable projection. A different pose gets a new polygon.
const sideLengths = new WeakMap<Face["poly"], number[]>();

/**
 * Split an edge into the stretches that show and the stretches nearer faces
 * hide. `edgeNear` overrides the edge's own depth (plans draw 2D linework at
 * the top of its element); it must be linear along the edge. `ignore` skips
 * faces that cannot hide this edge (its own convex piece, for a front edge).
 */
export function splitHidden(a: ProjPoint, b: ProjPoint, index: FaceIndex, edgeNear?: (t: number) => number, ignore?: (f: Face) => boolean, minEdgeMm = MIN_EDGE_MM): { visible: Array<[ProjPoint, ProjPoint]>; hidden: Array<[ProjPoint, ProjPoint]> } {
  const du = b.u - a.u;
  const dv = b.v - a.v;
  const nearAt = edgeNear ?? ((t: number) => a.near + (b.near - a.near) * t);
  const near0 = nearAt(0);
  const near1 = nearAt(1);
  // An inset keeps an object's own silhouette. Retain the true coverage as
  // well, so we can tell an inset seam from a real gap even at grazing angles.
  const intervals: Array<[start: number, end: number, insetStart: number, insetEnd: number]> = [];
  // Returns true once a face covers the whole edge: no other face can change the answer.
  index.along(a, b, Math.min(near0, near1), (f) => {
    // A face hides a stretch only where its plane is nearer than the edge by DEPTH_EPS. That margin is linear along the edge: not nearer at either end, never nearer.
    const e0 = f.a * a.u + f.b * a.v + f.c - near0 - DEPTH_EPS_MM;
    const e1 = f.a * b.u + f.b * b.v + f.c - near1 - DEPTH_EPS_MM;
    if (e0 <= 0 && e1 <= 0) return false;
    // Trim both intervals to the same depth crossing.
    let t0 = e0 > 0 ? 0 : e0 / (e0 - e1);
    let t1 = e1 > 0 ? 1 : e0 / (e0 - e1);
    let start = t0;
    let end = t1;
    let empty = false;
    const poly = f.poly;
    let lengths = sideLengths.get(poly);
    if (!lengths) sideLengths.set(poly, (lengths = []));
    for (let i = 0; i < poly.length && !empty; i++) {
      const p = poly[i] as ProjPoint;
      const q = poly[(i + 1) % poly.length] as ProjPoint;
      const eu = q.u - p.u;
      const ev = q.v - p.v;
      const elen = lengths[i] ?? (lengths[i] = Math.hypot(eu, ev));
      if (elen < 1e-9) continue;
      // Inside (left of p→q, counter-clockwise) by INSET: g(t) = g0 + t·gd >= INSET.
      const g0 = (eu * (a.v - p.v) - ev * (a.u - p.u)) / elen - INSET_MM;
      const gd = (eu * dv - ev * du) / elen;
      if (Math.abs(gd) < 1e-12) {
        if (g0 < 0) empty = true;
        continue;
      }
      const t = -g0 / gd;
      const actual = -(g0 + INSET_MM) / gd;
      if (gd > 0) {
        t0 = Math.max(t0, t);
        start = Math.max(start, actual);
      } else {
        t1 = Math.min(t1, t);
        end = Math.min(end, actual);
      }
      if (t1 - t0 < 1e-9) empty = true;
    }
    if (empty) return false;
    // A bank of sloping faces can cover the same edge many times. Join
    // consecutive hits before sorting, using the same true coverage as the
    // final sweep below. Keep the insets at the two outer ends.
    const last = intervals[intervals.length - 1];
    if (last && start <= last[1] + 1e-9 && last[0] <= end + 1e-9) {
      last[0] = Math.min(last[0], start);
      last[1] = Math.max(last[1], end);
      last[2] = Math.min(last[2], t0);
      last[3] = Math.max(last[3], t1);
      if (last[2] === 0 && last[3] === 1) return true;
    } else {
      intervals.push([start, end, t0, t1]);
    }
    return t0 <= 1e-9 && t1 >= 1 - 1e-9;
  }, ignore);
  const visible: Array<[ProjPoint, ProjPoint]> = [];
  const hidden: Array<[ProjPoint, ProjPoint]> = [];
  const at = (t: number): ProjPoint => ({ u: a.u + du * t, v: a.v + dv * t, near: a.near + (b.near - a.near) * t });
  if (intervals.length === 0) {
    visible.push([a, b]);
    return { visible, hidden };
  }
  intervals.sort((x, y) => x[0] - y[0]);
  const merged: Array<[number, number]> = [];
  let coveredTo = 0;
  for (const [start, end, s, e] of intervals) {
    const last = merged[merged.length - 1];
    // Only bridge the insets if the two nearer faces actually meet.
    if (last && start <= coveredTo + 1e-9) {
      last[0] = Math.min(last[0], s);
      last[1] = Math.max(last[1], e);
      coveredTo = Math.max(coveredTo, end);
    } else {
      merged.push([s, e]);
      coveredTo = end;
    }
  }
  const minT = minEdgeMm / (Math.hypot(du, dv) || 1);
  let cursor = 0;
  for (const [s, e] of merged) {
    if (s - cursor > minT) visible.push([at(cursor), at(s)]);
    if (e - s > minT) hidden.push([at(s), at(e)]);
    cursor = Math.max(cursor, e);
  }
  if (1 - cursor > minT) visible.push([at(cursor), at(1)]);
  return { visible, hidden };
}
