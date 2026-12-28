import type { RunPoint } from "../types";
import { geometryAt } from "./geometry-index";

/** Circular span over equally spaced samples. Indices include both endpoints.
 * On a closed path the last span can end at pointsMm.length, the first point again.
 */
export interface SweptDiskArc {
  readonly start: number;
  readonly end: number;
  /** Positive angular travel up to one turn. Point order supplies direction. */
  readonly sweepRad: number;
}

/**
 * Pure 3D swept-disk geometry (trade-neutral kernel primitive): sweeps a circular
 * disk of radius `radiusMm` along a 3D polyline with optional circular fillets at
 * interior bends, using rotation-minimizing (Bishop) frames so 3D non-planar paths
 * never twist. All lengths are millimetres.
 */
export interface SweptDiskPath {
  /** Ordered circular spans. Other edges are straight. Incompatible with polygonal fillets. */
  readonly arcs?: readonly SweptDiskArc[];
  /** Ordered 3D centerline vertices in model millimetres. */
  readonly pointsMm: readonly RunPoint[];
  /** Circular cross-section radius in millimetres (must be > 0). */
  readonly radiusMm: number;
  /** A hollow section has a strictly positive bore smaller than its outer radius. */
  readonly innerRadiusMm?: number;
  /** Optional circular bend fillet radius at interior corners in millimetres. */
  readonly filletRadiusMm?: number;
  /** True when the last vertex connects back to the first vertex. */
  readonly closed?: boolean;
}

/** Omission means solid. A supplied invalid bore must never turn a tube into a solid. */
export function validSweptDiskRadii(radiusMm: number, innerRadiusMm?: number): boolean {
  return Number.isFinite(radiusMm) && radiusMm > 0
    && (innerRadiusMm === undefined || (Number.isFinite(innerRadiusMm) && innerRadiusMm > 0 && innerRadiusMm < radiusMm));
}

export interface SweptDiskMesh {
  /** Flat world coordinates `[x0, y0, z0, ...]` in millimetres. */
  readonly positionsMm: Float64Array;
  /** Outward counter-clockwise triangle indices. */
  readonly indices: Uint32Array;
  /** World bounding box in millimetres (null when empty). */
  readonly boundsMm: { readonly min: RunPoint; readonly max: RunPoint } | null;
}

export interface SweptDiskTessellationOptions {
  /** Cross-section ring subdivisions (default 10, clamped to 4..32). */
  readonly radialSegments?: number;
  /** Arc subdivisions per 90° bend (default 4, clamped to 1..16). */
  readonly arcSegmentsPerQuarter?: number;
}

const EPS = 1e-6;
const DEDUP_MM = 1e-3;

function sub(a: RunPoint, b: RunPoint): RunPoint {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

function add(a: RunPoint, b: RunPoint): RunPoint {
  return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z };
}

function scale(a: RunPoint, k: number): RunPoint {
  return { x: a.x * k, y: a.y * k, z: a.z * k };
}

function dot(a: RunPoint, b: RunPoint): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

function cross(a: RunPoint, b: RunPoint): RunPoint {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

function len(a: RunPoint): number {
  return Math.hypot(a.x, a.y, a.z);
}

// Only for distinct, validated stations or known nonzero frame axes.
function normalized(a: RunPoint): RunPoint {
  return scale(a, 1 / len(a));
}

function finiteStation(p: RunPoint | undefined): boolean {
  return !!p && Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z);
}

function unit(a: RunPoint): RunPoint | null {
  const l = len(a);
  return l > EPS && Number.isFinite(l) ? { x: a.x / l, y: a.y / l, z: a.z / l } : null;
}

function dist(a: RunPoint, b: RunPoint): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

/**
 * Recover a circle in its own plane from a chord and the next equal chord.
 * Use interior samples where possible so a composite join cannot bias the radius.
 * The frame is derived from current coordinates, including after a rigid transform.
 */
function circularSpan(points: readonly RunPoint[], arc: SweptDiskArc) {
  const { start, end, sweepRad } = arc;
  const count = end - start;
  const step = sweepRad / count;
  const offset = count >= 5 ? 1 : 0;
  const stride = Math.floor((count - offset * 2) / 3);
  const origin = geometryAt(points, start + offset);
  const middle = geometryAt(points, start + offset + stride);
  const next = geometryAt(points, start + offset + 2 * stride);
  const u = unit(sub(middle, origin));
  if (!u) return null;
  const axis = cross(u, sub(next, middle));
  const normal = len(axis) > Number.EPSILON ? scale(axis, 1 / len(axis)) : null;
  if (!normal) return null;
  const v = cross(normal, u);
  const half = step * stride / 2;
  const radiusMm = dist(middle, origin) / (2 * Math.sin(half));
  if (!Number.isFinite(radiusMm)) return null;
  // Use a chord from the origin instead of subtracting two large radii on shallow arcs.
  const at = (angle: number) => {
    const a = (angle - offset * step) / 2;
    const d = 2 * radiusMm * Math.sin(a);
    return add(origin, add(scale(u, d * Math.cos(a - half)), scale(v, d * Math.sin(a - half))));
  };
  for (let i = 0; i <= count; i++) {
    const p = geometryAt(points, (start + i) % points.length);
    if (!(dist(p, at(i * step)) <= 0.010001)) return null;
  }
  const phase = offset * step + half;
  // Project into the circle plane. If the projection falls off this finite
  // span the closest point is one of its ends, even for a major arc.
  const distanceTo = (p: RunPoint) => {
    const d = sub(p, origin);
    const angle = Math.atan2(dot(d, u) - radiusMm * Math.sin(half), radiusMm * Math.cos(half) - dot(d, v)) + phase;
    const t = angle < 0 ? angle + 2 * Math.PI : angle;
    return t <= sweepRad ? dist(p, at(t)) : Math.min(dist(p, at(0)), dist(p, at(sweepRad)));
  };
  // The tangent has direction u cos(angle − phase) + v sin(angle − phase).
  const extrema = (include: (p: RunPoint) => void) => {
    for (const axis of ["x", "y", "z"] as const) {
      const angle = Math.atan2(-u[axis], v[axis]) + phase;
      const first = ((angle % Math.PI) + Math.PI) % Math.PI;
      for (let a = first; a < sweepRad; a += Math.PI) include(at(a));
    }
  };
  return { start, end, sweepRad, radiusMm, at, u, v, phase, distanceTo, extrema };
}

/** Ignore stale span metadata after a non-circular edit. Never infer curves from a polyline. */
export function sweptDiskArcs(path: SweptDiskPath) {
  const spans: NonNullable<ReturnType<typeof circularSpan>>[] = [];
  if (!path.arcs?.length || (path.filletRadiusMm ?? 0) > 0) return spans;
  // Iteration also visits holes in a sparse array, unlike Array.every.
  for (const p of path.pointsMm) if (!finiteStation(p)) return spans;
  let previous = 0;
  const last = path.pointsMm.length - (path.closed ? 0 : 1);
  for (const arc of path.arcs) {
    if (!arc || !Number.isInteger(arc.start) || !Number.isInteger(arc.end)
      || arc.start < previous || arc.end > last || arc.end - arc.start < 3
      || !(arc.sweepRad > 0 && arc.sweepRad <= 2 * Math.PI)) return [];
    const span = circularSpan(path.pointsMm, arc);
    if (!span) return [];
    spans.push(span);
    previous = arc.end;
  }
  return spans;
}

function cleanVertices(points: readonly RunPoint[], closed: boolean): RunPoint[] {
  const out: RunPoint[] = [];
  for (const p of points) {
    // A missing station is a broken path, never a shortcut between neighbours.
    if (!finiteStation(p)) return [];
    const prev = out[out.length - 1];
    const gap = prev ? dist(prev, p) : 0;
    if (!Number.isFinite(gap)) return [];
    if (!prev || gap > DEDUP_MM) out.push(p);
  }
  if (closed && out.length > 2) {
    const first = out[0];
    const last = out.at(-1);
    if (first && last && dist(first, last) <= DEDUP_MM) out.pop();
  }
  // Remove redundant interior collinear points so fillets only act on real bends.
  if (out.length <= 2) return closed ? [] : out;
  const simplified: RunPoint[] = [];
  const n = out.length;
  for (const [i, curr] of out.entries()) {
    if (!closed && (i === 0 || i === n - 1)) {
      simplified.push(curr);
      continue;
    }
    const prev = geometryAt(out, (i - 1 + n) % n);
    const next = geometryAt(out, (i + 1) % n);
    const u1 = unit(sub(curr, prev));
    const u2 = unit(sub(next, curr));
    if (!u1 || !u2) return [];
    // A small turn at every station can accumulate into a large offset.
    if (dot(u1, u2) > 0 && len(cross(u1, u2)) <= 1e-12) continue;
    simplified.push(curr);
  }
  return closed && simplified.length < 3 ? [] : simplified;
}

interface CornerFillet {
  readonly tIn: RunPoint;
  readonly tOut: RunPoint;
  readonly center: RunPoint;
  readonly effRadius: number;
  readonly sweepRad: number;
  readonly uVec: RunPoint;
  readonly vVec: RunPoint;
}

// cleanVertices removed coincident stations. Classify each turn once, before
// apportioning the available straight lengths between neighbouring bends.
function cornerTurn(prev: RunPoint, curr: RunPoint, next: RunPoint) {
  const dIn = normalized(sub(curr, prev));
  const dOut = normalized(sub(next, curr));
  const cosTurn = dot(dIn, dOut);
  if (Math.abs(cosTurn) > 1 - 1e-5) return null;
  return { dIn, dOut, theta: Math.acos(cosTurn) };
}

function computeCornerFillet(
  curr: RunPoint,
  { dIn, dOut, theta }: NonNullable<ReturnType<typeof cornerTurn>>,
  trim: number,
): CornerFillet | null {
  const effRadius = trim / Math.tan(theta / 2);
  if (!(effRadius > DEDUP_MM)) return null;
  const tIn = add(curr, scale(dIn, -trim));
  const tOut = add(curr, scale(dOut, trim));
  // The radial direction is perpendicular to the incoming tangent in the
  // plane of the turn. Construct it locally to avoid subtracting two large
  // world coordinates at the fillet. cornerTurn excludes parallel tangents.
  const planeNormal = normalized(cross(dIn, dOut));
  const uVec = cross(dIn, planeNormal);
  const center = add(tIn, scale(uVec, -effRadius));
  return { tIn, tOut, center, effRadius, sweepRad: theta, uVec, vVec: dIn };
}

/**
 * Normalize once before measuring, tessellating or writing a path. A duplicate end point or a
 * redundant collinear vertex must not shorten the adjacent segment used to limit a bend.
 */
export function sweptDiskBends(path: SweptDiskPath) {
  const closed = Boolean(path.closed);
  const verts = cleanVertices(path.pointsMm, closed);
  const n = verts.length;
  const radius = path.filletRadiusMm;
  const filleted = n >= 3 && radius !== undefined && Number.isFinite(radius) && radius > EPS;
  if (!filleted) return { verts, closed, filleted, filletAt: (_i: number) => null };
  // One turn may legitimately consume more than half a segment when its
  // neighbour turns less. Reserve both actual tangent lengths before clamping.
  const turns = new Array<ReturnType<typeof cornerTurn>>(n);
  const trims = new Array<number>(n).fill(0);
  for (let i = closed ? 0 : 1; i < (closed ? n : n - 1); i++) {
    const turn = cornerTurn(geometryAt(verts, (i - 1 + n) % n), geometryAt(verts, i), geometryAt(verts, (i + 1) % n));
    turns[i] = turn;
    if (turn) trims[i] = radius * Math.tan(turn.theta / 2);
  }
  const available = (vertex: RunPoint, trim: number, j: number): number => {
    const length = dist(vertex, geometryAt(verts, j));
    const other = geometryAt(trims, j);
    if (trim + other <= length + EPS) return trim;
    // Retain a small straight piece for oversized native paths.
    return length * (other ? 0.49 : 0.98);
  };
  const filletAt = (i: number): CornerFillet | null => {
    const turn = turns[i];
    if (!turn) return null;
    const prev = (i - 1 + n) % n;
    const next = (i + 1) % n;
    const vertex = geometryAt(verts, i);
    const trim = geometryAt(trims, i);
    return computeCornerFillet(vertex, turn, Math.min(trim, available(vertex, trim, prev), available(vertex, trim, next)));
  };
  return { verts, closed, filleted, filletAt };
}

/** For spatial indexing, expand a chord's bounds by sagittaMm on every axis.
 * The arc remains available to refine a close call without retessellating. */
export interface SweepChord {
  readonly a: RunPoint;
  readonly b: RunPoint;
  readonly sagittaMm: number;
  readonly arc?: { readonly at: (angle: number) => RunPoint; readonly radiusMm: number; readonly lo: number; readonly hi: number };
}

export function arcChord(at: (angle: number) => RunPoint, radiusMm: number, lo: number, hi: number): SweepChord {
  const sagittaMm = 2 * radiusMm * Math.sin((hi - lo) / 4) ** 2;
  return { a: at(lo), b: at(hi), sagittaMm, arc: { at, radiusMm, lo, hi } };
}

function* indexArc(at: (angle: number) => RunPoint, radiusMm: number, sweep: number) {
  // Short spans keep the index local. This subdivision sets no accuracy limit.
  const n = Math.ceil(sweep / (Math.PI / 8));
  for (let i = 0; i < n; i++) yield arcChord(at, radiusMm, sweep * i / n, sweep * (i + 1) / n);
}

function onFillet(fillet: CornerFillet, a: number) {
  return add(fillet.center, add(scale(fillet.uVec, Math.cos(a) * fillet.effRadius), scale(fillet.vVec, Math.sin(a) * fillet.effRadius)));
}

/** Straight spans and the actual circles for imported paths and native bends. */
export function* sweptDiskChords(path: SweptDiskPath): Generator<SweepChord> {
  const arcs = sweptDiskArcs(path);
  if (arcs.length) {
    const points = path.pointsMm;
    const edges = points.length - (path.closed ? 0 : 1);
    let index = 0;
    for (let i = 0; i < edges;) {
      const arc = arcs[index];
      if (arc && i === arc.start) {
        yield* indexArc(arc.at, arc.radiusMm, arc.sweepRad);
        i = arc.end;
        index++;
      } else {
        yield { a: geometryAt(points, i), b: geometryAt(points, (i + 1) % points.length), sagittaMm: 0 };
        i++;
      }
    }
    return;
  }
  const { verts, closed, filletAt } = sweptDiskBends(path);
  let first: RunPoint | undefined;
  let prev: RunPoint | undefined;
  for (const [i, vertex] of verts.entries()) {
    const bend = filletAt(i);
    const start = bend?.tIn ?? vertex;
    first ??= start;
    if (prev && dist(prev, start) > EPS) yield { a: prev, b: start, sagittaMm: 0 };
    if (bend) yield* indexArc(angle => onFillet(bend, angle), bend.effRadius, bend.sweepRad);
    prev = bend?.tOut ?? vertex;
  }
  if (closed && first && prev && dist(first, prev) > EPS) yield { a: prev, b: first, sagittaMm: 0 };
}

// Bound the extra rings across the entire mesh, even for many long, thin arcs.
// Sharing a split limit also makes refinement independent of path order.
function arcSplitLimit(stations: number): number {
  return Math.min(64, 1 + Math.floor(8192 / Math.max(1, stations)));
}

/**
 * Sample a 3D swept-disk centerline with safely clamped circular fillets at bends.
 * Guarantees finite, deduplicated vertices with zero NaN output even for degenerate
 * or oversized-fillet inputs.
 */
export function sampleSweptDiskCenterline(path: SweptDiskPath, arcSegmentsPerQuarter = 4): readonly RunPoint[] {
  return sampleCenterline(path, arcSegmentsPerQuarter, arcSplitLimit(path.pointsMm.length));
}

function sampleCenterline(path: SweptDiskPath, arcSegmentsPerQuarter: number, splitLimit: number, tangents?: RunPoint[]): readonly RunPoint[] {
  const arcs = sweptDiskArcs(path);
  if (arcs.length) {
    // Refine only annotated circles. Preserve the original stations (including very
    // short trims) and all straight leads without changing the analytic path.
    const points = path.pointsMm;
    const samples: RunPoint[] = [];
    const append = (p: RunPoint) => {
      const last = samples.at(-1);
      if (Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z)
        && (!last || dist(last, p) > EPS)) samples.push(p);
    };
    let i = 0;
    for (const arc of arcs) {
      while (i < arc.start) append(geometryAt(points, i++));
      const step = arc.sweepRad / (arc.end - arc.start);
      // Target a sagitta below 5% of the tube radius or 0.5 mm, subject to budget.
      // Invert h = 2R sin²(theta/4) to avoid cancellation on shallow arcs.
      const h = Math.min(0.5, path.radiusMm * 0.05);
      const angle = 4 * Math.asin(Math.sqrt(Math.min(1, h / (2 * arc.radiusMm))));
      const splits = Math.min(splitLimit, Math.ceil(step / angle));
      for (; i < arc.end; i++) {
        append(geometryAt(points, i));
        for (let j = 1; j < splits; j++) append(arc.at((i - arc.start + j / splits) * step));
      }
    }
    while (i < points.length) append(geometryAt(points, i++));
    const first = samples[0];
    if (path.closed && first && samples.length > 1) append(first);
    return samples;
  }

  const { verts, closed, filleted, filletAt } = sweptDiskBends(path);
  const first = verts[0];
  if (!first || verts.length < 2) return verts;
  if (!filleted) {
    // cleanVertices owns this buffer. Close it without copying the path.
    if (closed) verts.push(first);
    return verts;
  }
  const segPerQ = Math.max(1, Math.min(16, Math.round(arcSegmentsPerQuarter)));
  const out: RunPoint[] = [];
  const push = (p: RunPoint): void => {
    const last = out[out.length - 1];
    if (!last || dist(last, p) > DEDUP_MM) out.push(p);
  };

  for (const [i, curr] of verts.entries()) {
    const fillet = filletAt(i);
    if (!fillet) {
      push(curr);
      continue;
    }
    const steps = Math.max(2, Math.ceil((fillet.sweepRad / (Math.PI / 2)) * segPerQ));
    for (let s = 0; s <= steps; s++) {
      const a = (fillet.sweepRad * s) / steps;
      const pt = onFillet(fillet, a);
      push(pt);
      // When a bend uses the full lead or tail, the tangent of the end cap
      // is still the original straight direction, not the last sampled chord.
      if (tangents && (s === 0 || s === steps)) {
        tangents[out.length - 1] = s === 0 ? fillet.vVec
          : add(scale(fillet.uVec, -Math.sin(a)), scale(fillet.vVec, Math.cos(a)));
      }
    }
  }
  if (closed && out.length >= 2) {
    const start = out[0];
    const last = out.at(-1);
    if (start && last && dist(start, last) > DEDUP_MM) out.push(start);
  }
  return out;
}

/**
 * Exact centerline arc-length of a swept-disk path in millimetres (accounting for
 * circular bend fillets analytically rather than via chord approximation).
 */
export function sweptDiskPathLengthMm(path: SweptDiskPath): number {
  const arcs = sweptDiskArcs(path);
  if (arcs.length) {
    const points = path.pointsMm;
    const edges = points.length - (path.closed ? 0 : 1);
    let length = 0;
    let index = 0;
    for (let i = 0; i < edges;) {
      const arc = arcs[index];
      if (arc && i === arc.start) {
        length += arc.radiusMm * arc.sweepRad;
        i = arc.end;
        index++;
      } else {
        length += dist(geometryAt(points, i), geometryAt(points, (i + 1) % points.length));
        i++;
      }
    }
    return length;
  }
  const { verts, closed, filleted, filletAt } = sweptDiskBends(path);
  if (verts.length < 2) return 0;

  const n = verts.length;
  let total = 0;
  let previous: RunPoint | undefined;
  for (const vertex of verts) {
    if (previous) total += dist(previous, vertex);
    previous = vertex;
  }
  const first = verts[0];
  if (closed && previous && first) total += dist(previous, first);

  if (!filleted) return total;

  for (let i = 0; i < n; i++) {
    const fillet = filletAt(i);
    if (!fillet) continue;
    const trim = fillet.effRadius * Math.tan(fillet.sweepRad / 2);
    const arcLen = fillet.effRadius * fillet.sweepRad;
    total = total - 2 * trim + arcLen;
  }
  return Math.max(0, total);
}

/** Conservative world bounds in millimetres, independent of the tessellation density. */
export function sweptDiskBoundsMm(paths: readonly SweptDiskPath[]): { readonly min: RunPoint; readonly max: RunPoint } | null {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (const path of paths) {
    if (!validSweptDiskRadii(path.radiusMm, path.innerRadiusMm)) return null;
    const r = path.radiusMm;
    const include = (p: RunPoint): void => {
      if (p.x - r < minX) minX = p.x - r;
      if (p.y - r < minY) minY = p.y - r;
      if (p.z - r < minZ) minZ = p.z - r;
      if (p.x + r > maxX) maxX = p.x + r;
      if (p.y + r > maxY) maxY = p.y + r;
      if (p.z + r > maxZ) maxZ = p.z + r;
    };
    const arcs = sweptDiskArcs(path);
    for (const arc of arcs) arc.extrema(include);
    if (arcs.length) {
      // Polygonal cleanup can discard an endpoint or even the entire short trim.
      for (const p of path.pointsMm) {
        if (Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z)) include(p);
      }
      continue;
    }
    const { verts, filletAt } = sweptDiskBends(path);
    if (verts.length < 2) return null;
    for (const [i, vertex] of verts.entries()) {
      const bend = filletAt(i);
      if (!bend) {
        include(vertex);
        continue;
      }
      include(bend.tIn);
      include(bend.tOut);
      // Each coordinate varies as u cos(a) + v sin(a). Its extrema are π apart,
      // so at most one lies strictly inside a bend shorter than a half turn.
      const { uVec, vVec, center, effRadius, sweepRad } = bend;
      for (const axis of ["x", "y", "z"] as const) {
        const angle = Math.atan2(vVec[axis], uVec[axis]);
        const a = angle < 0 ? angle + Math.PI : angle;
        if (a > 0 && a < sweepRad) {
          include(add(center, add(scale(uVec, effRadius * Math.cos(a)), scale(vVec, effRadius * Math.sin(a)))));
        }
      }
    }
  }
  if (!Number.isFinite(minX)) return null;
  return { min: { x: minX, y: minY, z: minZ }, max: { x: maxX, y: maxY, z: maxZ } };
}

function initialNormal(tangent: RunPoint): RunPoint {
  const ref: RunPoint = Math.abs(tangent.z) < 0.9 ? { x: 0, y: 0, z: 1 } : { x: 1, y: 0, z: 0 };
  // The reference axis is chosen away from parallel.
  return normalized(cross(tangent, ref));
}

/** Parallel-transport (Bishop) normal from tangent `tPrev` to `tNext` to avoid frame twist. */
function transportNormal(normal: RunPoint, tPrev: RunPoint, tNext: RunPoint): RunPoint {
  const axis = cross(tPrev, tNext);
  const axisLen = len(axis);
  if (axisLen < 1e-7) return normal;
  const k = scale(axis, 1 / axisLen);
  const cosA = Math.max(-1, Math.min(1, dot(tPrev, tNext)));
  const sinA = Math.sqrt(Math.max(0, 1 - cosA * cosA));
  // Rodrigues rotation of `normal` around unit `k` by angle A.
  const term1 = scale(normal, cosA);
  const term2 = scale(cross(k, normal), sinA);
  const term3 = scale(k, dot(k, normal) * (1 - cosA));
  const rotated = add(add(term1, term2), term3);
  // Re-orthogonalize against tNext to eliminate drift over long chains.
  const ortho = sub(rotated, scale(tNext, dot(rotated, tNext)));
  return normalized(ortho);
}

/**
 * Tessellate one or more 3D swept-disk paths into a single watertight, outward-oriented
 * triangle mesh in world millimetres.
 */
export function tessellateSweptDisk(paths: readonly SweptDiskPath[], options: SweptDiskTessellationOptions = {}): SweptDiskMesh {
  // Withhold an invalid set as a whole so its mesh and bounds stay consistent.
  if (paths.some((p) => !validSweptDiskRadii(p.radiusMm, p.innerRadiusMm))) {
    return { positionsMm: new Float64Array(0), indices: new Uint32Array(0), boundsMm: null };
  }
  const radial = Math.max(4, Math.min(32, Math.round(options.radialSegments ?? 10)));
  const splitLimit = arcSplitLimit(paths.reduce((n, p) => n + (p.arcs?.length ? p.pointsMm.length : 0), 0));
  const arcPerQ = Math.max(1, Math.min(16, Math.round(options.arcSegmentsPerQuarter ?? 4)));
  const pos: number[] = [];
  const idx: number[] = [];
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;

  const pushVertex = (p: RunPoint): number => {
    const vIdx = pos.length / 3;
    pos.push(p.x, p.y, p.z);
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.z < minZ) minZ = p.z;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
    if (p.z > maxZ) maxZ = p.z;
    return vIdx;
  };

  for (const path of paths) {
    const tangents: RunPoint[] = [];
    const pts = sampleCenterline(path, arcPerQ, splitLimit, tangents);
    const firstPoint = pts[0], lastPoint = pts.at(-1);
    if (!firstPoint || !lastPoint || pts.length < 2) return { positionsMm: new Float64Array(), indices: new Uint32Array(), boundsMm: null };

    const bore = path.innerRadiusMm;
    const closed = Boolean(path.closed) && pts.length >= 4 && dist(firstPoint, lastPoint) <= DEDUP_MM * 2;
    const ringCount = closed ? pts.length - 1 : pts.length;
    // Every station emits a fixed number of vertices. The ring indices need no side table.
    const firstBase = pos.length / 3;
    const stride = bore === undefined ? radial : radial * 2;
    const lastBase = firstBase + (ringCount - 1) * stride;
    let prior: RunPoint | undefined;
    let normal: RunPoint | undefined;
    for (let i = 0; i < ringCount; i++) {
      const center = geometryAt(pts, i);
      let t = tangents[i];
      if (!t) {
        // Keep exact bend tangents. Else average adjacent directions, taking
        // the outgoing direction when the bisector vanishes at a reversal.
        const prev = i > 0 ? pts[i - 1] : closed ? pts[ringCount - 1] : undefined;
        const next = i + 1 < ringCount ? pts[i + 1] : closed ? firstPoint : undefined;
        if (prev && next) {
          const incoming = normalized(sub(center, prev));
          const outgoing = normalized(sub(next, center));
          t = unit(add(incoming, outgoing)) ?? outgoing;
        } else if (prev) t = normalized(sub(center, prev));
        else t = normalized(sub(geometryAt(pts, i + 1), center));
      }
      normal = prior && normal ? transportNormal(normal, prior, t) : initialNormal(t);
      prior = t;
      const binormal = normalized(cross(t, normal));
      // For a hollow section the inner ring follows its outer ring in the same frame.
      for (let shell = 0; shell < 2; shell++) {
        const r = shell === 0 ? path.radiusMm : bore;
        if (r === undefined) break;
        for (let k = 0; k < radial; k++) {
          const a = (2 * Math.PI * k) / radial;
          const offset = add(scale(normal, Math.cos(a) * r), scale(binormal, Math.sin(a) * r));
          pushVertex(add(center, offset));
        }
      }
    }

    const tubeSegments = closed ? ringCount : ringCount - 1;
    for (let i = 0; i < tubeSegments; i++) {
      const aBase = firstBase + i * stride;
      const bBase = i + 1 === ringCount ? firstBase : aBase + stride;
      for (let k = 0; k < radial; k++) {
        const kNext = (k + 1) % radial;
        const a0 = aBase + k;
        const a1 = aBase + kNext;
        const b0 = bBase + k;
        const b1 = bBase + kNext;
        // The outside faces away from the axis, the bore faces toward it.
        idx.push(a0, a1, b1, a0, b1, b0);
        if (bore !== undefined) {
          idx.push(a0 + radial, b1 + radial, a1 + radial, a0 + radial, b0 + radial, b1 + radial);
        }
      }
    }

    if (!closed && bore !== undefined) {
      // Close the material between the rings, leaving both ends of the bore open.
      for (let k = 0; k < radial; k++) {
        const next = (k + 1) % radial;
        const a = firstBase + k, b = firstBase + next;
        const c = lastBase + k, d = lastBase + next;
        idx.push(a, a + radial, b, b, a + radial, b + radial);
        idx.push(c, d, c + radial, d, d + radial, c + radial);
      }
    } else if (!closed) {
      // Start cap: normal points along -t[0] => reverse winding (center, a1, a0).
      const startCenter = pushVertex(firstPoint);
      for (let k = 0; k < radial; k++) {
        const kNext = (k + 1) % radial;
        idx.push(startCenter, firstBase + kNext, firstBase + k);
      }
      // End cap: normal points along +t[last] => forward winding (center, b0, b1).
      const endCenter = pushVertex(lastPoint);
      for (let k = 0; k < radial; k++) {
        const kNext = (k + 1) % radial;
        idx.push(endCenter, lastBase + k, lastBase + kNext);
      }
    }
  }

  return {
    positionsMm: Float64Array.from(pos),
    indices: Uint32Array.from(idx),
    boundsMm: Number.isFinite(minX) ? { min: { x: minX, y: minY, z: minZ }, max: { x: maxX, y: maxY, z: maxZ } } : null,
  };
}
