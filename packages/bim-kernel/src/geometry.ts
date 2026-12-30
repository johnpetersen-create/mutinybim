import type { Vec3Tuple } from "@permitzip/bim-geometry";
import type { Component, Profile, Vec2 } from "./types";

export const vec = (x: number, y: number): Vec2 => ({ x, y });
export const add = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x + b.x, y: a.y + b.y });
export const sub = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x - b.x, y: a.y - b.y });
export const scale = (a: Vec2, k: number): Vec2 => ({ x: a.x * k, y: a.y * k });
export const dot = (a: Vec2, b: Vec2): number => a.x * b.x + a.y * b.y;
export const cross = (a: Vec2, b: Vec2): number => a.x * b.y - a.y * b.x;
export const length = (a: Vec2): number => Math.hypot(a.x, a.y);
export const distance = (a: Vec2, b: Vec2): number => length(sub(a, b));

type DirectedLine = { readonly start: Vec2; readonly end: Vec2 };

/** Whether a fixed station from the start moves. Changing only the far end along the same ray leaves it in place. */
export function stationAxisMoved(from: DirectedLine, to: DirectedLine): boolean {
  if (from.start.x !== to.start.x || from.start.y !== to.start.y) return true;
  const a = sub(from.end, from.start);
  const b = sub(to.end, to.start);
  return dot(a, b) <= 0 || Math.abs(cross(unit(a), unit(b))) > 1e-12;
}

function turn(o: Vec2, a: Vec2, b: Vec2): number {
  return (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
}

/** Counter-clockwise convex hull (monotone chain); duplicates dropped. */
export function convexHullCcw(points: readonly Vec2[]): Vec2[] {
  const pts = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  if (pts.length < 3) return pts;
  const lower: Vec2[] = [];
  for (const p of pts) {
    while (lower.length >= 2 && turn(lower[lower.length - 2] as Vec2, lower[lower.length - 1] as Vec2, p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper: Vec2[] = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i] as Vec2;
    while (upper.length >= 2 && turn(upper[upper.length - 2] as Vec2, upper[upper.length - 1] as Vec2, p) <= 0) upper.pop();
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return [...lower, ...upper];
}

/** Whether two entries are at least the given distance apart in plan.
 * A first-point scan usually suffices. For clustered points, rotating calipers
 * on the convex hull bound the total work to O(n log n), independent of order. */
export function hasPointPairAtLeast(points: readonly Vec2[], minimumDistance: number): boolean {
  const first = points[0];
  if (!first || points.length < 2) return false;
  if (points.some((p) => distance(first, p) >= minimumDistance)) return true;
  const hull = convexHullCcw(points);
  const at = (i: number): Vec2 => hull[i % hull.length] as Vec2;
  let j = 1;
  for (let i = 0; i < hull.length; i++) {
    const a = at(i), b = at(i + 1);
    const area = (k: number) => turn(a, b, at(k));
    // For each edge, check both ends against the opposite vertex or parallel edge.
    while (j + 1 < i + hull.length && area(j + 1) > area(j)) j++;
    if (distance(a, at(j)) >= minimumDistance || distance(b, at(j)) >= minimumDistance) return true;
    if (area(j + 1) === area(j) && (distance(a, at(j + 1)) >= minimumDistance || distance(b, at(j + 1)) >= minimumDistance)) return true;
  }
  return false;
}

export function pointInOutline(q: Vec2, outline: readonly Vec2[]): boolean {
  let inside = false;
  for (let i = 0, j = outline.length - 1; i < outline.length; j = i++) {
    const a = outline[i];
    const b = outline[j];
    if (!a || !b) continue;
    if (a.y > q.y !== b.y > q.y && q.x < ((b.x - a.x) * (q.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

/** Squared distance from a point to the segment a–b. */
export function pointSegmentDistanceSquared3(p: Vec3Tuple, a: Vec3Tuple, b: Vec3Tuple): number {
  // Avoid allocating intermediate vectors in point-by-edge searches.
  const x = b[0] - a[0], y = b[1] - a[1], z = b[2] - a[2];
  const l2 = x * x + y * y + z * z;
  const t = l2 > 0 ? Math.min(1, Math.max(0, ((p[0] - a[0]) * x + (p[1] - a[1]) * y + (p[2] - a[2]) * z) / l2)) : 0;
  const dx = p[0] - (a[0] + x * t), dy = p[1] - (a[1] + y * t), dz = p[2] - (a[2] + z * t);
  return dx * dx + dy * dy + dz * dz;
}

/** Plan distance to the finite segment, including a segment collapsed to one point. */
export function pointSegmentDistanceMm(q: Vec2, a: Vec2, b: Vec2): number {
  const d = sub(b, a);
  const len = length(d);
  const t = len < 1e-6 ? 0 : Math.min(Math.max(dot(sub(q, a), d) / (len * len), 0), 1);
  return distance(q, { x: a.x + d.x * t, y: a.y + d.y * t });
}

/** Shortest distance from a point to a polygon's edges (0 inside is not special: the edge distance). */
export function distanceToOutline(q: Vec2, outline: readonly Vec2[]): number {
  let best = Number.POSITIVE_INFINITY;
  for (let i = 0; i < outline.length; i++) {
    const a = outline[i];
    const b = outline[(i + 1) % outline.length];
    if (!a || !b) continue;
    best = Math.min(best, pointSegmentDistanceMm(q, a, b));
  }
  return best;
}

/** A rigid plan rotation. Preserve exact quarter turns so parallel faces
 * remain parallel even when a closed contact is tested far along a rail. */
export function rotatePlanVector(v: Vec2, degrees: number): Vec2 {
  switch (degrees % 360) {
    case 0: return { x: v.x, y: v.y };
    case 90: case -270: return { x: -v.y, y: v.x };
    case 180: case -180: return { x: -v.x, y: -v.y };
    case 270: case -90: return { x: v.y, y: -v.x };
  }
  const angle = degrees * Math.PI / 180;
  const c = Math.cos(angle), s = Math.sin(angle);
  return { x: v.x * c - v.y * s, y: v.x * s + v.y * c };
}

/**
 * Signed rigid turn between corresponding plan points, independent of translation.
 * Positive is counter-clockwise. Reject scale, reflection and distortion by
 * checking every point in distance units rather than tolerating angle drift.
 * A collapsed set of points gives no evidence for a turn.
 */
export function rigidPlanTurnDeg(pairs: readonly { before: Vec2; after: Vec2 }[], toleranceMm: number): number | null {
  const origin = pairs[0];
  if (!origin || !(toleranceMm >= 0)) return null;
  let span = toleranceMm;
  let degrees: number | null = null;
  for (const pair of pairs) {
    const before = sub(pair.before, origin.before);
    const radius = length(before);
    if (radius <= span) continue;
    const after = sub(pair.after, origin.after);
    const angle = Math.atan2(cross(before, after), dot(before, after)) * 180 / Math.PI;
    degrees = angle === -180 ? 180 : angle;
    span = radius;
  }
  if (degrees === null) return null;
  for (const pair of pairs) {
    const turned = rotatePlanVector(sub(pair.before, origin.before), degrees);
    if (!(distance(turned, sub(pair.after, origin.after)) <= toleranceMm)) return null;
  }
  return degrees;
}

export function unit(a: Vec2): Vec2 {
  const len = length(a);
  if (len === 0) return { x: 0, y: 0 };
  return { x: a.x / len, y: a.y / len };
}

/** Left-hand perpendicular of a direction. */
export const perp = (a: Vec2): Vec2 => ({ x: -a.y, y: a.x });

/** A component's footprint in model coordinates, shared by plan readers and clearance checks. */
export function componentPlanOutline(c: Pick<Component, "position" | "size" | "rotationDeg">): Vec2[] {
  const angle = c.rotationDeg * Math.PI / 180;
  const axis = vec(Math.cos(angle), Math.sin(angle));
  const x = scale(axis, c.size.x / 2);
  const y = scale(perp(axis), c.size.y / 2);
  return [sub(sub(c.position, x), y), sub(add(c.position, x), y), add(add(c.position, x), y), add(sub(c.position, x), y)];
}

/**
 * The stretches of the segment a→b that lie inside a closed outline, as
 * distances along it from a. Read off the whole line through a and b and then
 * trimmed to the segment, so a segment that starts or ends inside the outline
 * keeps its stretch. A corner on the line counts once: an edge crosses when it
 * goes from on-or-below the line to above it. Include the crossings of
 * disjoint interior holes in the same parity sweep, regardless of winding.
 */
export function segmentSpansInOutline(outline: readonly Vec2[], a: Vec2, b: Vec2, holes: readonly (readonly Vec2[])[] = []): Array<[number, number]> {
  const len = distance(a, b);
  if (len < 1e-6 || outline.length < 3) return [];
  const along = scale(sub(b, a), 1 / len);
  const side = perp(along);
  const hits: number[] = [];
  const collect = (ring: readonly Vec2[]) => {
    if (ring.length < 3) return;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const c = ring[j];
      const d = ring[i];
      if (!c || !d) continue;
      const dc = dot(sub(c, a), side);
      const dd = dot(sub(d, a), side);
      if ((dc <= 0 && dd > 0) || (dd <= 0 && dc > 0)) hits.push(dot(sub(add(c, scale(sub(d, c), dc / (dc - dd))), a), along));
    }
  };
  collect(outline);
  for (const hole of holes) collect(hole);
  hits.sort((x, y) => x - y);
  const out: Array<[number, number]> = [];
  for (let i = 0; i + 1 < hits.length; i += 2) {
    const s0 = Math.max(0, hits[i] ?? 0);
    const s1 = Math.min(len, hits[i + 1] ?? 0);
    if (s1 - s0 > 1e-6) out.push([s0, s1]);
  }
  return out;
}

/**
 * True when the whole segment lies inside or no farther than toleranceMm
 * outside a simple closed outline. A concave corner can cut across a segment
 * between two inside endpoints. Cover the segment with the exact interior
 * intervals plus each edge's tolerance strip and round end caps.
 */
export function segmentWithinOutline(outline: readonly Vec2[], a: Vec2, b: Vec2, toleranceMm = 0): boolean {
  return segmentWithinOutlines([outline], a, b, toleranceMm);
}

/** Whole-segment coverage by the union of simple outlines, including tolerance along exposed edges. */
export function segmentWithinOutlines(outlines: readonly (readonly Vec2[])[], a: Vec2, b: Vec2, toleranceMm = 0): boolean {
  const len = distance(a, b);
  if (outlines.length === 0 || outlines.some((outline) => outline.length < 3) || !Number.isFinite(len) || !Number.isFinite(toleranceMm) || toleranceMm < 0) return false;
  const eps = 1e-6;
  if (len < eps) return outlines.some((outline) => pointInOutline(a, outline) || distanceToOutline(a, outline) <= toleranceMm + eps);
  const spans = outlines.flatMap((outline) => segmentSpansInOutline(outline, a, b));
  if (spans.some(([lo, hi]) => lo <= eps && hi >= len - eps)) return true;

  const along = scale(sub(b, a), 1 / len);
  for (const outline of outlines) for (let i = 0; i < outline.length; i++) {
    const c = outline[i], d = outline[(i + 1) % outline.length];
    if (!c || !d) return false;
    // Each vertex contributes one disk between its adjoining strips.
    const relative = sub(c, a);
    const offset = Math.abs(cross(relative, along));
    if (offset <= toleranceMm + eps) {
      const center = dot(relative, along);
      const half = Math.sqrt(Math.max(0, (toleranceMm - offset) * (toleranceMm + offset)));
      spans.push([center - half, center + half]);
    }
    const edge = sub(d, c), size = length(edge);
    if (size < eps) continue;
    // Clip the distance t along a→b in the edge's local axes.
    const axis = scale(edge, 1 / size);
    let lo = 0, hi = len;
    const clip = (start: number, slope: number, min: number, max: number) => {
      if (Math.abs(slope) * len < eps) return start >= min - eps && start <= max + eps;
      const t0 = (min - start) / slope, t1 = (max - start) / slope;
      lo = Math.max(lo, Math.min(t0, t1));
      hi = Math.min(hi, Math.max(t0, t1));
      return hi >= lo;
    };
    if (clip(-dot(relative, axis), dot(along, axis), 0, size)
      && clip(-cross(relative, axis), cross(along, axis), -toleranceMm, toleranceMm)) spans.push([lo, hi]);
  }
  let covered = 0;
  for (const [lo, hi] of spans.sort((x, y) => x[0] - y[0])) {
    if (lo > covered + eps) return false;
    covered = Math.max(covered, hi);
    if (covered >= len - eps) return true;
  }
  return false;
}

const ANGLE_EPS = 1e-6;

export function isParallel(direction: Vec2, axis: Vec2): boolean {
  if (length(direction) === 0) return true;
  return Math.abs(cross(unit(direction), unit(axis))) < ANGLE_EPS;
}

export function isPerpendicular(direction: Vec2, axis: Vec2): boolean {
  if (length(direction) === 0) return true;
  return Math.abs(dot(unit(direction), unit(axis))) < ANGLE_EPS;
}

/** Plan width of a duct profile (the dimension drawn in plan). */
export function planWidth(profile: Profile): number {
  return profile.shape === "rect" ? profile.width : profile.diameter;
}

export function round(value: number, decimals = 3): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

export function roundVec(a: Vec2): Vec2 {
  return { x: round(a.x), y: round(a.y) };
}

export function inchesLabel(mm: number): string {
  return `${Math.round(mm / 25.4)}"`;
}

export function profileLabel(profile: Profile): string {
  return profile.shape === "rect"
    ? `${inchesLabel(profile.width)}x${inchesLabel(profile.height)}`
    : `${inchesLabel(profile.diameter)}Ø`;
}

/** A sloped face: it passes through its block's height at `at` and rises `rise.x` mm per mm east and `rise.y` per mm north (a wall's top under a sloped roof). */
export interface Tilt {
  readonly at: Vec2;
  readonly rise: Vec2;
}

/** A face's height at a plan point: `z` at the tilt's origin, carried along its rise. No tilt: `z` everywhere. */
export function tiltedZ(z: number, tilt: Tilt | undefined, p: Vec2): number {
  return tilt ? z + tilt.rise.x * (p.x - tilt.at.x) + tilt.rise.y * (p.y - tilt.at.y) : z;
}

/**
 * Does the union of finite 3D segments cover the entire query within tolerance?
 * Each segment thickened by the tolerance is a convex capsule. Clip the query
 * against its cylinder and end balls, then union the intervals in query order.
 * This also accepts split, reversed and overlapping paths without sampling.
 */
export function segmentCovered3(
  a: Vec3Tuple, b: Vec3Tuple, segments: readonly (readonly [Vec3Tuple, Vec3Tuple])[], tolerance: number,
): boolean {
  if (!(tolerance >= 0 && Number.isFinite(tolerance))) return false;
  const radius2 = tolerance * tolerance;
  const vx = b[0] - a[0], vy = b[1] - a[1], vz = b[2] - a[2];
  if (!Number.isFinite(vx + vy + vz)) return false;
  const intervals: [number, number][] = [];
  // Solve |p + t v| <= radius about the closest point, avoiding subtraction
  // of nearly equal squared lengths on long lines.
  function clip(x: number, y: number, z: number, dx: number, dy: number, dz: number, lo: number, hi: number, limit2 = radius2) {
    if (lo > hi) return;
    const speed2 = dx * dx + dy * dy + dz * dz;
    const mid = speed2 ? -(x * dx + y * dy + z * dz) / speed2 : 0;
    const spare = limit2 - ((x + mid * dx) ** 2 + (y + mid * dy) ** 2 + (z + mid * dz) ** 2);
    if (!(spare >= 0)) return;
    const half = speed2 ? Math.sqrt(spare / speed2) : Infinity;
    const start = Math.max(lo, mid - half), end = Math.min(hi, mid + half);
    if (start <= end) intervals.push([start, end]);
  }
  outer: for (const [c, d] of segments) {
    for (const i of [0, 1, 2] as const) {
      if (Math.max(a[i], b[i]) + tolerance < Math.min(c[i], d[i]) ||
          Math.min(a[i], b[i]) - tolerance > Math.max(c[i], d[i])) continue outer;
    }
    if (pointSegmentDistanceSquared3(a, c, d) <= radius2 && pointSegmentDistanceSquared3(b, c, d) <= radius2) return true;
    const x = a[0] - c[0], y = a[1] - c[1], z = a[2] - c[2];
    clip(x, y, z, vx, vy, vz, 0, 1);
    const ux = d[0] - c[0], uy = d[1] - c[1], uz = d[2] - c[2];
    const length2 = ux * ux + uy * uy + uz * uz;
    if (!length2) continue;
    clip(a[0] - d[0], a[1] - d[1], a[2] - d[2], vx, vy, vz, 0, 1);
    // The nearest point is on the body while its parameter s + t * ds is in [0, 1].
    const s = (x * ux + y * uy + z * uz) / length2;
    const ds = (vx * ux + vy * uy + vz * uz) / length2;
    if (!ds && (s < 0 || s > 1)) continue;
    const t0 = ds ? -s / ds : 0, t1 = ds ? (1 - s) / ds : 1;
    // Use the cross product for distance to the axis. Projecting and
    // subtracting can leave a spurious gap on exactly collinear pieces.
    clip(y * uz - z * uy, z * ux - x * uz, x * uy - y * ux,
      vy * uz - vz * uy, vz * ux - vx * uz, vx * uy - vy * ux,
      Math.max(0, Math.min(t0, t1)), Math.min(1, Math.max(t0, t1)), radius2 * length2);
  }
  let end = 0;
  for (const [lo, hi] of intervals.sort((l, r) => l[0] - r[0])) {
    if (lo > end + 8 * Number.EPSILON) return false;
    end = Math.max(end, hi);
    if (end >= 1) return true;
  }
  return false;
}

export { FINISH_UV_MM, finishFace, finishU, finishV, srgbToLinear } from "./materials/finish-mapping";
