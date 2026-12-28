// SPDX-License-Identifier: Apache-2.0
/**
 * `@permitzip/bim-kernel/mesh-outline`: the plan outline of a solid given as
 * triangles, for hosts that index a linked model from its faces (a room's
 * body has no profile left once it is a mesh). Imports nothing, so a host's
 * reader process loads this file alone.
 *
 * A room's solid stands on its floor: seen from above, the faces that look
 * down tile its footprint once (so do the faces that look up). The outline is
 * the edges those faces do not share. A solid whose down faces overlap in plan
 * (an overhang under an overhang) has no such tiling, and the answer is null
 * rather than a guess; the caller keeps its box.
 */

export interface OutlinePoint {
  readonly x: number;
  readonly y: number;
}

export interface MeshPlanOutline {
  /** Counter-clockwise ring in whole mm, simplified to `toleranceMm`. */
  readonly outline: readonly OutlinePoint[];
  /** Clockwise rings cut out of the outline (a core inside a ring of floor). */
  readonly holes: readonly (readonly OutlinePoint[])[];
  /** Outline less holes, mm². */
  readonly areaMm2: number;
  /** The tolerance the rings were simplified to (raised when a ring had too many corners). */
  readonly toleranceMm: number;
}

export interface MeshPlanOutlineOptions {
  /** A corner closer than this to the line between its neighbours is dropped. Default 5 mm. */
  readonly toleranceMm?: number;
  /** Most corners a ring may keep; the tolerance doubles (to 32 times) until it fits. Default 64. */
  readonly maxPoints?: number;
  /** Most holes kept; a solid with more gives null. Default 8. */
  readonly maxHoles?: number;
}

export const MESH_OUTLINE_MAX_TRIANGLES = 2048;
const DEFAULT_TOLERANCE_MM = 5;
const DEFAULT_MAX_POINTS = 64;
const DEFAULT_MAX_HOLES = 8;
/** Faces steeper than this (projected area under 2% of true area) are walls of the solid, not its floor. */
const MIN_PLAN_SHARE = 0.02;

type Ring = OutlinePoint[];

/** The caller's own bounds put every entry in its list. A missing one is a fault here, not in the mesh. */
function missing(i: number): never {
  throw new RangeError(`The mesh outline has no entry ${i} in one of its lists.`);
}

function at<T>(list: readonly T[], i: number): T {
  const entry = list[i];
  if (entry === undefined) missing(i);
  return entry;
}

function signedArea(ring: readonly OutlinePoint[]): number {
  let sum = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = at(ring, i), b = at(ring, (i + 1) % ring.length);
    sum += a.x * b.y - b.x * a.y;
  }
  return sum / 2;
}

function distanceToChord(p: OutlinePoint, a: OutlinePoint, b: OutlinePoint): number {
  const dx = b.x - a.x, dy = b.y - a.y;
  const length = Math.hypot(dx, dy);
  if (length < 1e-9) return Math.hypot(p.x - a.x, p.y - a.y);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (length * length)));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/** Douglas-Peucker on an open run; keeps both ends. */
function simplifyRun(points: readonly OutlinePoint[], tolerance: number): OutlinePoint[] {
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;
  const stack: [number, number][] = [[0, points.length - 1]];
  for (let run = stack.pop(); run; run = stack.pop()) {
    const [from, to] = run;
    const start = at(points, from), end = at(points, to);
    let worst = -1, far = tolerance;
    for (let i = from + 1; i < to; i++) {
      const d = distanceToChord(at(points, i), start, end);
      if (d > far) { far = d; worst = i; }
    }
    if (worst < 0) continue;
    keep[worst] = 1;
    stack.push([from, worst], [worst, to]);
  }
  return points.filter((_, i) => keep[i] === 1);
}

/** A closed ring, simplified between its two most distant corners so neither anchor is arbitrary. */
function simplifyRing(ring: readonly OutlinePoint[], tolerance: number): Ring {
  if (ring.length <= 3) return [...ring];
  let first = 0, second = 0, span = -1;
  // The corner farthest from corner 0, then the corner farthest from that one.
  for (let pass = 0; pass < 2; pass++) {
    const from = at(ring, pass === 0 ? 0 : first);
    let best = 0;
    span = -1;
    for (let i = 0; i < ring.length; i++) {
      const p = at(ring, i);
      const d = Math.hypot(p.x - from.x, p.y - from.y);
      if (d > span) { span = d; best = i; }
    }
    if (pass === 0) first = best;
    else second = best;
  }
  if (first === second) return [...ring];
  const lo = Math.min(first, second), hi = Math.max(first, second);
  const a = simplifyRun(ring.slice(lo, hi + 1), tolerance);
  const b = simplifyRun([...ring.slice(hi), ...ring.slice(0, lo + 1)], tolerance);
  return [...a.slice(0, -1), ...b.slice(0, -1)];
}

function inside(p: OutlinePoint, ring: readonly OutlinePoint[]): boolean {
  let within = false;
  for (let i = 0; i < ring.length; i++) {
    const a = at(ring, i), b = at(ring, (i + 1) % ring.length);
    if ((a.y > p.y) !== (b.y > p.y) && p.x < a.x + ((p.y - a.y) * (b.x - a.x)) / (b.y - a.y)) within = !within;
  }
  return within;
}

/** The unshared edges of one side's faces, chained into rings. Null when they do not close into simple chains. */
function ringsOf(flat: readonly number[]): Ring[] | null {
  // Corners in whole mm: two faces that meet share a corner exactly after rounding.
  const xs: number[] = [], ys: number[] = [];
  const index = new Map<string, number>();
  const corner = (x: number, y: number): number => {
    const rx = Math.round(x), ry = Math.round(y);
    const key = `${rx},${ry}`;
    let i = index.get(key);
    if (i === undefined) {
      i = xs.length;
      xs.push(rx);
      ys.push(ry);
      index.set(key, i);
    }
    return i;
  };
  const edges: [number, number][] = [];
  for (let i = 0; i + 5 < flat.length; i += 6) {
    const a = corner(at(flat, i), at(flat, i + 1)), b = corner(at(flat, i + 2), at(flat, i + 3)), c = corner(at(flat, i + 4), at(flat, i + 5));
    if (a === b || b === c || a === c) continue;
    edges.push([a, b], [b, c], [c, a]);
  }
  if (!edges.length) return null;

  // A face edge that another face's corner sits on is split there, so the two sides cancel piece by piece.
  const count = xs.length;
  const parity = new Map<number, boolean>();
  const toggle = (a: number, b: number): void => {
    const key = a < b ? a * count + b : b * count + a;
    if (parity.get(key)) parity.delete(key);
    else parity.set(key, true);
  };
  for (const [a, b] of edges) {
    const ax = at(xs, a), ay = at(ys, a), dx = at(xs, b) - ax, dy = at(ys, b) - ay;
    const length2 = dx * dx + dy * dy;
    const on: { t: number; i: number }[] = [];
    const minX = Math.min(ax, ax + dx), maxX = Math.max(ax, ax + dx), minY = Math.min(ay, ay + dy), maxY = Math.max(ay, ay + dy);
    for (let i = 0; i < count; i++) {
      if (i === a || i === b) continue;
      const px = xs[i], py = ys[i];
      if (px === undefined || py === undefined) missing(i);
      if (px < minX || px > maxX || py < minY || py > maxY) continue;
      const cross = dx * (py - ay) - dy * (px - ax);
      // Within half a millimetre of the edge, and strictly between its ends.
      if (cross * cross > 0.25 * length2) continue;
      const t = ((px - ax) * dx + (py - ay) * dy) / length2;
      if (t > 0 && t < 1) on.push({ t, i });
    }
    if (!on.length) { toggle(a, b); continue; }
    on.sort((p, q) => p.t - q.t);
    let from = a;
    for (const { i } of on) { toggle(from, i); from = i; }
    toggle(from, b);
  }

  const next = new Map<number, number[]>();
  const link = (from: number, to: number): void => {
    const list = next.get(from);
    if (list) list.push(to);
    else next.set(from, [to]);
  };
  for (const key of parity.keys()) {
    const a = Math.floor(key / count), b = key % count;
    link(a, b);
    link(b, a);
  }
  // Two rings meeting at one corner cannot be told apart by walking; leave that solid to its box.
  for (const list of next.values()) if (list.length !== 2) return null;

  const rings: Ring[] = [];
  const seen = new Set<number>();
  for (const start of next.keys()) {
    if (seen.has(start)) continue;
    const ring: Ring = [];
    let previous = -1, here = start;
    while (!seen.has(here)) {
      seen.add(here);
      ring.push({ x: at(xs, here), y: at(ys, here) });
      const [p, q] = next.get(here) ?? [];
      const to = p === previous ? q : p;
      if (to === undefined) return null;
      previous = here;
      here = to;
    }
    if (here !== start || ring.length < 3) return null;
    rings.push(ring);
  }
  return rings;
}

function outlineOfSide(flat: readonly number[], faceAreaMm2: number, tolerance: number, maxPoints: number, maxHoles: number): MeshPlanOutline | null {
  const raw = ringsOf(flat);
  if (!raw) return null;
  // What the faces cover must be what the rings enclose, or the faces overlap in plan.
  const enclosed = (rings: readonly Ring[]): { outer: Ring; holes: Ring[]; areaMm2: number } | null => {
    let largest: Ring | null = null, outerArea = 0;
    for (const ring of rings) {
      const area = Math.abs(signedArea(ring));
      if (area > outerArea) { largest = ring; outerArea = area; }
    }
    const outer = largest;
    if (!outer || outerArea <= 0) return null;
    const holes: Ring[] = [];
    let areaMm2 = outerArea;
    for (const ring of rings) {
      if (ring === outer) continue;
      // A second piece beside the first is not a hole in it; one outline cannot say both.
      if (!ring.every((p) => inside(p, outer))) return null;
      holes.push(ring);
      areaMm2 -= Math.abs(signedArea(ring));
    }
    return { outer, holes, areaMm2 };
  };
  const exact = enclosed(raw);
  if (!exact || exact.holes.length > maxHoles) return null;
  if (Math.abs(exact.areaMm2 - faceAreaMm2) > Math.max(faceAreaMm2 * 0.01, 100)) return null;

  for (let step = 0, t = tolerance; step < 6; step++, t *= 2) {
    const rings = raw.map((ring) => simplifyRing(ring, t));
    if (rings.some((ring) => ring.length < 3)) return null;
    if (rings.some((ring) => ring.length > maxPoints)) continue;
    const simple = enclosed(rings);
    if (!simple) return null;
    const ccw = (ring: Ring, want: boolean): Ring => ((signedArea(ring) > 0) === want ? ring : [...ring].reverse());
    return { outline: ccw(simple.outer, true), holes: simple.holes.map((h) => ccw(h, false)), areaMm2: simple.areaMm2, toleranceMm: t };
  }
  return null;
}

/**
 * The plan outline of a solid from its triangles (`trianglesMm`: nine numbers
 * a triangle, host mm, Z up). Reads the faces that look down, then the faces
 * that look up when those do not close (a mirrored placement turns a mesh
 * inside out). Null when there are no faces, too many
 * (`MESH_OUTLINE_MAX_TRIANGLES`), or neither side tiles one area.
 */
export function meshPlanOutline(trianglesMm: ArrayLike<number>, options: MeshPlanOutlineOptions = {}): MeshPlanOutline | null {
  const n = trianglesMm.length;
  if (!n || n % 9 || n / 9 > MESH_OUTLINE_MAX_TRIANGLES) return null;
  const tolerance = options.toleranceMm ?? DEFAULT_TOLERANCE_MM;
  const maxPoints = Math.max(3, options.maxPoints ?? DEFAULT_MAX_POINTS);
  const maxHoles = Math.max(0, options.maxHoles ?? DEFAULT_MAX_HOLES);
  if (!(tolerance >= 0) || !Number.isFinite(tolerance)) return null;
  const down: number[] = [], up: number[] = [];
  let downArea = 0, upArea = 0;
  for (let i = 0; i < n; i += 9) {
    const ax = trianglesMm[i], ay = trianglesMm[i + 1], az = trianglesMm[i + 2];
    const bx = trianglesMm[i + 3], by = trianglesMm[i + 4], bz = trianglesMm[i + 5];
    const cx = trianglesMm[i + 6], cy = trianglesMm[i + 7], cz = trianglesMm[i + 8];
    if (ax === undefined || ay === undefined || az === undefined || bx === undefined || by === undefined || bz === undefined
      || cx === undefined || cy === undefined || cz === undefined) return null;
    const ux = bx - ax, uy = by - ay, uz = bz - az;
    const vx = cx - ax, vy = cy - ay, vz = cz - az;
    const nz = ux * vy - uy * vx;
    const length = Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, nz);
    if (!Number.isFinite(length)) return null;
    if (length < 1e-9 || Math.abs(nz) < length * MIN_PLAN_SHARE) continue;
    const side = nz < 0 ? down : up;
    side.push(ax, ay, ax + ux, ay + uy, ax + vx, ay + vy);
    if (nz < 0) downArea += -nz / 2;
    else upArea += nz / 2;
  }
  return (down.length ? outlineOfSide(down, downArea, tolerance, maxPoints, maxHoles) : null)
    ?? (up.length ? outlineOfSide(up, upArea, tolerance, maxPoints, maxHoles) : null);
}
