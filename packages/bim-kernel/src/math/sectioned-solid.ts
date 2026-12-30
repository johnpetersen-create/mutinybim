import { geometryAt } from "./geometry-index";
import { areaRingsProblem } from "../placement/area-holes";
import type { Vec2 } from "../types";
import { evaluateAlignmentFrame, type Alignment3dSpec, type CantReferenceMode, type Vec3Mm } from "./alignment-3d";

/**
 * Pure, deterministic multi-loop (hollow) variable-section loft and alignment
 * sweep tessellator for bridge superstructures (box girders, haunched decks,
 * precast segments, parapets, ballast prisms) and `IfcSectionedSolidHorizontal`.
 *
 * Units: millimetres (`float64`). Produces closed, outward-oriented triangle
 * meshes compatible with `KindSolidShape { form: "mesh" }` and exact signed
 * volume integration for concrete/asphalt QTO.
 */

export interface SectionFrame3d {
  readonly origin: Vec3Mm;
  /** Profile local X axis (lateral across deck/girder). */
  readonly uAxis: Vec3Mm;
  /** Profile local Y axis (vertical through section depth). */
  readonly vAxis: Vec3Mm;
  /** Section plane normal (along alignment tangent). */
  readonly normal: Vec3Mm;
}

export interface SectionedStation {
  readonly frame: SectionFrame3d;
  /** Outer closed loop in profile `(u, v)` mm coordinates (CCW preferred; normalized internally). */
  readonly outer: readonly Vec2[];
  /** Optional inner void loops in profile `(u, v)` mm coordinates (hollow box girder cells). */
  readonly holes?: readonly (readonly Vec2[])[];
}

export interface SectionedSolidMesh {
  readonly positionsMm: readonly number[];
  readonly indices: readonly number[];
  readonly volumeM3: number;
}

export interface AlignmentProfileStation {
  readonly distanceAlongMm: number;
  readonly outer: readonly Vec2[];
  readonly holes?: readonly (readonly Vec2[])[];
  readonly lateralOffsetMm?: number;
  readonly verticalOffsetMm?: number;
}

function cross(a: Vec2, b: Vec2, c: Vec2): number {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

function signedArea2d(loop: readonly Vec2[]): number {
  // Use differences before multiplying, especially at large survey coordinates.
  const first = loop[0];
  if (!first) return 0;
  let area2 = 0;
  for (let i = 1; i + 1 < loop.length; i++) area2 += cross(first, geometryAt(loop, i), geometryAt(loop, i + 1));
  return area2 * 0.5;
}

function cleanLoop<T extends Vec2>(loop: readonly T[]): T[] {
  const out: T[] = [];
  for (const p of loop) {
    const prev = out[out.length - 1];
    // When an exporter repeats a corner, keep the last ID at that exact
    // coordinate, as in the original coordinate lookup.
    if (prev && p.x === prev.x && p.y === prev.y) out[out.length - 1] = p;
    else if (!prev || Math.hypot(p.x - prev.x, p.y - prev.y) > 1e-6) out.push(p);
  }
  if (out.length > 1) {
    const first = geometryAt(out, 0);
    const last = geometryAt(out, out.length - 1);
    if (first.x === last.x && first.y === last.y) out[0] = last;
    if (Math.hypot(first.x - last.x, first.y - last.y) <= 1e-6) out.pop();
  }
  return out;
}

function orientLoop<T extends Vec2>(loop: readonly T[], ccw: boolean): T[] {
  const cleaned = cleanLoop(loop);
  if (cleaned.length < 3) return cleaned;
  const area = signedArea2d(cleaned);
  if ((ccw && area < 0) || (!ccw && area > 0)) {
    cleaned.reverse();
  }
  return cleaned;
}

function nearest(points: Vec2[], to: Vec2): number {
  let index = 0, best = Infinity;
  for (let i = 0; i < points.length; i++) {
    const p = geometryAt(points, i);
    const d = Math.hypot(p.x - to.x, p.y - to.y);
    if (d < best) { index = i; best = d; }
  }
  return index;
}

/** A bevel can terminate at one corner. Match both ends of that edge to
 * the same point instead of inserting a vertex on an unrelated side.
 * Traverse the smaller ring exactly once, visiting every corner. */
function correspondingRings(loops: Vec2[][]): Vec2[][] | null {
  if (!loops.length) return [];
  const reference = loops.reduce((a, b) => a.length >= b.length ? a : b);
  const rings: Vec2[][] = [];
  for (const loop of loops) {
    if (loop.length === reference.length) {
      const first = nearest(loop, geometryAt(reference, 0));
      rings.push(loop.slice(first).concat(loop.slice(0, first)));
      continue;
    }
    const match = reference.map(p => nearest(loop, p));
    let steps = 0;
    for (let i = 0; i < match.length; i++) {
      const a = geometryAt(match, i), b = geometryAt(match, (i + 1) % match.length);
      if (a === b) continue;
      if ((a + 1) % loop.length !== b) return null;
      steps++;
    }
    if (steps !== loop.length) return null;
    rings.push(match.map(i => geometryAt(loop, i)));
  }
  return rings;
}

type SectionProfile = Pick<SectionedStation, "outer" | "holes">;

/** Blend corresponding vertices only after matching rings across all sections. */
export function interpolateSectionProfile(a: SectionProfile, b: SectionProfile, t: number): { outer: Vec2[]; holes: Vec2[][] } | null {
  if (!Number.isFinite(t) || t < 0 || t > 1) return null;
  const blend = (u: readonly Vec2[], v: readonly Vec2[]): Vec2[] | null => {
    if (u.length !== v.length) return null;
    const ring: Vec2[] = [];
    for (let i = 0; i < u.length; i++) {
      const p = u[i], q = v[i];
      if (!p || !q) return null;
      ring.push({ x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t });
    }
    return ring;
  };
  const outer = blend(a.outer, b.outer);
  const left = a.holes ?? [], right = b.holes ?? [];
  if (!outer || left.length !== right.length) return null;
  const holes: Vec2[][] = [];
  for (let i = 0; i < left.length; i++) {
    const u = left[i], v = right[i];
    if (!u || !v) return null;
    const ring = blend(u, v);
    if (!ring) return null;
    holes.push(ring);
  }
  return { outer, holes };
}

/** Establish one correspondence before interpolating or lofting. A disappearing
 * void needs an explicit transition, never silently fill it with material. */
export function correspondingSectionProfiles(profiles: readonly SectionProfile[]): { outer: Vec2[]; holes: Vec2[][] }[] | null {
  const cells = profiles[0]?.holes?.length ?? 0;
  if (profiles.some(p => (p.holes?.length ?? 0) !== cells || areaRingsProblem(p.outer, p.holes))) return null;
  const compare = (a: Vec2, b: Vec2) => a.x - b.x || a.y - b.y;
  const normalize = (loop: readonly Vec2[], ccw: boolean) => {
    const ring = orientLoop(loop, ccw);
    const corners = ring.filter((p, i) => cross(geometryAt(ring, (i + ring.length - 1) % ring.length), p, geometryAt(ring, (i + 1) % ring.length)) !== 0);
    const first = corners.reduce((best, p, i) => compare(p, geometryAt(corners, best)) < 0 ? i : best, 0);
    return corners.slice(first).concat(corners.slice(0, first)).map(p => ({ x: p.x, y: p.y }));
  };
  const boundaries = profiles.map(p => normalize(p.outer, true));
  if (boundaries.some(r => r.length < 3)) return null;
  const outer = correspondingRings(boundaries);
  if (!outer) return null;
  const voids = profiles.map(p => (p.holes ?? []).map(h => normalize(h, false)));
  if (voids.some(row => row.some(h => h.length < 3))) return null;
  // Cell order in the file is arbitrary. Follow centres between stations,
  // since sorting by an edge can interchange two cells as their widths vary.
  if (cells > 1) {
    const centre = (ring: Vec2[]) => {
      let x = 0, y = 0;
      for (const p of ring) { x += p.x; y += p.y; }
      return { x: x / ring.length, y: y / ring.length };
    };
    geometryAt(voids, 0).sort((a, b) => compare(geometryAt(a, 0), geometryAt(b, 0)));
    for (let i = 1; i < voids.length; i++) {
      const row = geometryAt(voids, i);
      const centres = row.map(centre);
      const order = geometryAt(voids, i - 1).map(h => nearest(centres, centre(h)));
      if (new Set(order).size !== cells) return null;
      voids[i] = order.map(j => geometryAt(row, j));
    }
  }
  const holes: Vec2[][][] = [];
  for (let c = 0; c < cells; c++) {
    const cell = correspondingRings(voids.map(row => geometryAt(row, c)));
    if (!cell) return null;
    holes.push(cell);
  }
  return outer.map((ring, i) => ({ outer: ring, holes: holes.map(cell => geometryAt(cell, i)) }));
}

/**
 * Merges a CCW outer loop and CW hole loops into one simple polygon via minimum-distance
 * bridge edges (Eberly's hole-bridging algorithm) so ear clipping triangulates holed bridge
 * box-girder end caps cleanly.
 */
function bridgeHolesIntoPolygon<T extends Vec2>(outerCcw: T[], holesCw: readonly (readonly T[])[]): T[] {
  let poly = outerCcw;
  if (holesCw.length === 0) return poly;

  // Sort holes by descending max-X vertex so bridges never cross unprocessed holes.
  const sortedHoles = holesCw
    .map((h) => {
      let maxIdx = 0;
      for (let i = 1; i < h.length; i++) {
        if (geometryAt(h, i).x > geometryAt(h, maxIdx).x) maxIdx = i;
      }
      return { hole: h, maxIdx, maxX: geometryAt(h, maxIdx).x };
    })
    .sort((a, b) => b.maxX - a.maxX);

  for (const { hole, maxIdx } of sortedHoles) {
    if (hole.length < 3) return [];
    const m = geometryAt(hole, maxIdx);
    // Find nearest outer vertex to `m` (preferring vertices with x >= m.x).
    let bestIdx = 0;
    let bestScore = Infinity;
    for (let i = 0; i < poly.length; i++) {
      const v = geometryAt(poly, i);
      // A prior bridge duplicates its endpoints. Only join the occurrence
      // whose interior angle contains the new edge, or clipping can stall.
      const prev = geometryAt(poly, (i + poly.length - 1) % poly.length), next = geometryAt(poly, (i + 1) % poly.length);
      const incoming = cross(prev, v, m), outgoing = cross(v, next, m);
      if (cross(prev, v, next) >= 0 ? Math.min(incoming, outgoing) < 0 : Math.max(incoming, outgoing) <= 0) continue;
      const dist = Math.hypot(v.x - m.x, v.y - m.y);
      const penalty = v.x < m.x - 1e-6 ? 1e6 : 0;
      const score = dist + penalty;
      if (score < bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    }
    if (!Number.isFinite(bestScore)) return [];
    const orderedHole: T[] = [];
    for (let k = 0; k < hole.length; k++) {
      orderedHole.push(geometryAt(hole, (maxIdx + k) % hole.length));
    }
    // Splice: poly[0..bestIdx], m..hole..m, poly[bestIdx..end]
    poly = [
      ...poly.slice(0, bestIdx + 1),
      ...orderedHole,
      geometryAt(orderedHole, 0),
      geometryAt(poly, bestIdx),
      ...poly.slice(bestIdx + 1),
    ];
  }
  return poly;
}

/** At the leftmost corner all rays lie in one half-plane. Increasing angles
 * prove a fan covers the face once. A hidden notch or doubled hole bridge
 * still needs ear clipping. */
function visibleFan(poly: readonly Vec2[]): number[] | null {
  const n = poly.length;
  let pivot = 0;
  for (let i = 1; i < n; i++) {
    const p = geometryAt(poly, i), q = geometryAt(poly, pivot);
    if (p.x < q.x || (p.x === q.x && p.y < q.y)) pivot = i;
  }
  const index = (i: number) => (pivot + i) % n;
  const point = (i: number) => geometryAt(poly, index(i));
  const origin = point(0);
  const wedge = (i: number) => cross(origin, point(i), point(i + 1));

  // An exporter can sample the two edges meeting the pivot many times.
  // Split the first and last visible triangles from their opposite corners
  // so every boundary segment survives, without a zero-area triangle.
  // Compare directions to the original ray, not successive samples.
  // An absolute area tolerance would also flatten small but real notches.
  const sameRay = (a: Vec2, b: Vec2) => {
    const dot = (a.x - origin.x) * (b.x - origin.x) + (a.y - origin.y) * (b.y - origin.y);
    return dot > 0 && Math.abs(cross(origin, a, b)) <= 1e-10 * dot;
  };
  let first = 1, last = n - 2;
  while (first < last && sameRay(point(1), point(first + 1))) first++;
  while (last > first && sameRay(point(n - 1), point(last))) last--;
  const fan: number[] = [];
  const split = (apex: number, from: number, to: number) => {
    for (let i = from; i < to; i++) {
      if (cross(point(apex), point(i), point(i + 1)) <= 0) return false;
      fan.push(index(apex), index(i), index(i + 1));
    }
    return true;
  };
  if (first === last) {
    // Both runs share a single triangle. Join the first sample to the
    // opposite edge, then cover the rest of the outgoing run.
    if (wedge(first) <= 0 || !split(1, last + 1, n) || !split(first + 1, 1, first)) return null;
  } else {
    if (first > 1) {
      if (wedge(first) <= 0 || !split(first + 1, 0, first)) return null;
      first++;
    }
    if (last < n - 2) {
      if (wedge(last) <= 0 || !split(last, last + 1, n)) return null;
      last--;
    }
    if (!split(0, first, last + 1)) return null;
  }
  return fan;
}

/** Ear-clipping triangulation of a simple 2D CCW polygon; returns local vertex index triples. */
function earClip2d(poly: readonly Vec2[]): number[] {
  const n = poly.length;
  if (n < 3) return [];
  if (n === 3) return [0, 1, 2];

  const fan = visibleFan(poly);
  if (fan) return fan;

  const left: number[] = [];
  for (let i = 0; i < n; i++) left.push(i);
  const out: number[] = [];

  let guard = n * n;
  while (left.length > 3 && guard-- > 0) {
    let clipped = false;
    for (let k = 0; k < left.length; k++) {
      const ia = geometryAt(left, (k + left.length - 1) % left.length);
      const ib = geometryAt(left, k);
      const ic = geometryAt(left, (k + 1) % left.length);
      const a = geometryAt(poly, ia);
      const b = geometryAt(poly, ib);
      const c = geometryAt(poly, ic);
      if (cross(a, b, c) <= 1e-9) continue;
      const xmin = Math.min(a.x, b.x, c.x), xmax = Math.max(a.x, b.x, c.x);
      const ymin = Math.min(a.y, b.y, c.y), ymax = Math.max(a.y, b.y, c.y);
      let inside = false;
      for (let m = 0; m < left.length; m++) {
        const ip = geometryAt(left, m);
        if (ip === ia || ip === ib || ip === ic) continue;
        const p = geometryAt(poly, ip);
        if (p.x < xmin || p.x > xmax || p.y < ymin || p.y > ymax) continue;
        // Skip duplicate bridge vertices coinciding with triangle corners.
        if (
          Math.hypot(p.x - a.x, p.y - a.y) < 1e-7 ||
          Math.hypot(p.x - b.x, p.y - b.y) < 1e-7 ||
          Math.hypot(p.x - c.x, p.y - c.y) < 1e-7
        ) {
          continue;
        }
        if (cross(a, b, p) >= -1e-9 && cross(b, c, p) >= -1e-9 && cross(c, a, p) >= -1e-9) {
          inside = true;
          break;
        }
      }
      if (inside) continue;
      out.push(ia, ib, ic);
      left.splice(k, 1);
      clipped = true;
      break;
    }
    if (!clipped) break;
  }
  if (left.length === 3) out.push(geometryAt(left, 0), geometryAt(left, 1), geometryAt(left, 2));
  return out;
}

/** Triangulate a projected face using the section cap algorithm and preserve the original vertex ids and winding. */
export function triangulateProfileLoops(
  outer: readonly (Vec2 & { id: number })[], holes: readonly (readonly (Vec2 & { id: number })[])[],
): number[] | null {
  if (outer.length < 3 || holes.some(h => h.length < 3)) return null;
  const area = signedArea2d(outer);
  const target = Math.abs(area) - holes.reduce((sum, h) => sum + Math.abs(signedArea2d(h)), 0);
  if (!Number.isFinite(target) || target <= 0) return null;
  const poly = bridgeHolesIntoPolygon(orientLoop(outer, true), holes.map((h) => orientLoop(h, false)));
  const triangles = earClip2d(poly);
  let covered = 0;
  for (let i = 0; i < triangles.length; i += 3) {
    // Keep source IDs through orientation and hole bridging. Remap each triangle
    // while its vertices are already in hand for the area check.
    const a = geometryAt(poly, geometryAt(triangles, i));
    const b = geometryAt(poly, geometryAt(triangles, i + 1));
    const c = geometryAt(poly, geometryAt(triangles, i + 2));
    if (a.id === undefined || b.id === undefined || c.id === undefined) return null;
    covered += Math.abs(cross(a, b, c)) / 2;
    triangles[i] = a.id;
    triangles[i + 1] = b.id;
    triangles[i + 2] = c.id;
  }
  if (!Number.isFinite(covered) || Math.abs(covered - target) > 1e-8 * target) return null;
  if (area < 0) triangles.reverse();
  return triangles;
}

function toWorld(frame: SectionFrame3d, p: Vec2, shift?: Vec3Mm): Vec3Mm {
  const sx = shift?.x ?? 0;
  const sy = shift?.y ?? 0;
  const sz = shift?.z ?? 0;
  return {
    x: frame.origin.x + frame.uAxis.x * p.x + frame.vAxis.x * p.y - sx,
    y: frame.origin.y + frame.uAxis.y * p.x + frame.vAxis.y * p.y - sy,
    z: frame.origin.z + frame.uAxis.z * p.x + frame.vAxis.z * p.y - sz,
  };
}

/**
 * Validate untrusted surface topology before measuring it. Some exporters duplicate
 * cap vertices. Join exact coordinates only, then require exactly two opposite uses
 * of every edge. An open shell has no volume, even when the file claims it is closed.
 * This linear pass does not detect self-intersections.
 */
export function closedTriangleMeshVolumeM3(positionsMm: ArrayLike<number>, indices: ArrayLike<number>): number | undefined {
  const signed = signedClosedTriangleMeshVolumeM3(positionsMm, indices);
  return signed === undefined ? undefined : Math.abs(signed);
}

/** A closed shell's signed volume, so importers can distinguish inward winding.
 * Optionally accept a seam where opposing faces subdivide a straight edge differently.
 * Never trust a file's closed flag or bridge a gap between nearby endpoints. */
export function signedClosedTriangleMeshVolumeM3(
  positionsMm: ArrayLike<number>, indices: ArrayLike<number>, splitSeams = false,
): number | undefined {
  if (positionsMm.length % 3 || indices.length < 12 || indices.length % 3) return undefined;
  const points = new Map<string, number>();
  const ids: number[] = [];
  for (let i = 0; i < positionsMm.length; i += 3) {
    const x = positionsMm[i], y = positionsMm[i + 1], z = positionsMm[i + 2];
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return undefined;
    const key = `${x},${y},${z}`;
    const id = points.get(key) ?? points.size;
    points.set(key, id);
    ids.push(id);
  }
  const edges = new Map<string, number>();
  const addEdge = (a: number, b: number): boolean => {
    if (a === b) return false;
    const key = a < b ? `${a}:${b}` : `${b}:${a}`;
    const direction = a < b ? 1 : -1;
    const prior = edges.get(key);
    if (prior !== undefined && prior !== -direction) return false;
    edges.set(key, prior === undefined ? direction : 0);
    return true;
  };
  for (let i = 0; i < indices.length; i += 3) {
    const ia = indices[i], ib = indices[i + 1], ic = indices[i + 2];
    if (ia === undefined || ib === undefined || ic === undefined ||
        !Number.isInteger(ia) || !Number.isInteger(ib) || !Number.isInteger(ic)) return undefined;
    const a = ids[ia], b = ids[ib], c = ids[ic];
    if (a === undefined || b === undefined || c === undefined) return undefined;
    if (!addEdge(a, b) || !addEdge(b, c) || !addEdge(c, a)) return undefined;
  }
  const seams: [number, number][] = [];
  for (const [key, direction] of edges) {
    if (!direction) continue;
    // Bound the optional repair pass on malformed, highly fragmented surfaces.
    if (!splitSeams || seams.length >= 1024) return undefined;
    const mid = key.indexOf(":");
    const a = Number(key.slice(0, mid)), b = Number(key.slice(mid + 1));
    seams.push(direction === 1 ? [a, b] : [b, a]);
    edges.delete(key);
  }
  if (seams.length) {
    const corners = new Map<number, number>();
    for (const [a, b] of seams) {
      corners.set(a, -1);
      corners.set(b, -1);
    }
    ids.forEach((id, i) => { if (corners.has(id)) corners.set(id, 3 * i); });
    const at = (i: number) => geometryAt(positionsMm, i);
    for (const [a, b] of seams) {
      const i = corners.get(a), j = corners.get(b);
      if (i === undefined || j === undefined || i < 0 || j < 0) return undefined;
      const x = at(i), y = at(i + 1), z = at(i + 2);
      const dx = at(j) - x, dy = at(j + 1) - y, dz = at(j + 2) - z;
      const length2 = dx * dx + dy * dy + dz * dz;
      const splits: { id: number; t: number }[] = [];
      for (const [id, p] of corners) {
        if (id === a || id === b) continue;
        const px = at(p) - x, py = at(p + 1) - y, pz = at(p + 2) - z;
        const t = (dx * px + dy * py + dz * pz) / length2;
        if (t > 0 && t < 1 && Math.hypot(px - dx * t, py - dy * t, pz - dz * t) <= 1e-6) splits.push({ id, t });
      }
      let prev = a;
      for (const { id } of splits.sort((u, v) => u.t - v.t)) {
        if (!addEdge(prev, id)) return undefined;
        prev = id;
      }
      if (!addEdge(prev, b)) return undefined;
    }
    for (const balance of edges.values()) if (balance !== 0) return undefined;
  }
  const volume = signedVolumeOfCheckedTriangles(positionsMm, indices);
  return Number.isFinite(volume) && volume !== 0 ? volume : undefined;
}

/** Absolute volume in cubic metres for an already closed triangle mesh (world mm). */
export function computeTriangleMeshVolumeM3(positionsMm: ArrayLike<number>, indices: ArrayLike<number>): number {
  return Math.abs(signedTriangleMeshVolumeM3(positionsMm, indices));
}

/** Signed cubic metres for closed triangle meshes in world mm. Outward winding is positive. */
export function signedTriangleMeshVolumeM3(positionsMm: ArrayLike<number>, indices: ArrayLike<number>): number {
  if (positionsMm.length % 3 || indices.length % 3) throw new RangeError("Expected complete XYZ and triangle triples");
  for (let i = 0; i < positionsMm.length; i++) {
    if (!Number.isFinite(positionsMm[i])) throw new RangeError("Triangle coordinates must be finite");
  }
  for (let i = 0; i < indices.length; i++) {
    const index = indices[i];
    if (index === undefined || !Number.isInteger(index) || index < 0 || index >= positionsMm.length / 3) throw new RangeError("Invalid triangle vertex index");
  }
  return indices.length ? signedVolumeOfCheckedTriangles(positionsMm, indices) : 0;
}

function signedVolumeOfCheckedTriangles(positionsMm: ArrayLike<number>, indices: ArrayLike<number>): number {
  // Subtract a local origin before taking triple products at survey coordinates.
  const origin = geometryAt(indices, 0) * 3;
  const ox = geometryAt(positionsMm, origin);
  const oy = geometryAt(positionsMm, origin + 1);
  const oz = geometryAt(positionsMm, origin + 2);
  let vol6Mm3 = 0;
  for (let i = 0; i < indices.length; i += 3) {
    const i0 = geometryAt(indices, i) * 3;
    const i1 = geometryAt(indices, i + 1) * 3;
    const i2 = geometryAt(indices, i + 2) * 3;
    const ax = geometryAt(positionsMm, i0) - ox;
    const ay = geometryAt(positionsMm, i0 + 1) - oy;
    const az = geometryAt(positionsMm, i0 + 2) - oz;
    const bx = geometryAt(positionsMm, i1) - ox;
    const by = geometryAt(positionsMm, i1 + 1) - oy;
    const bz = geometryAt(positionsMm, i1 + 2) - oz;
    const cx = geometryAt(positionsMm, i2) - ox;
    const cy = geometryAt(positionsMm, i2 + 1) - oy;
    const cz = geometryAt(positionsMm, i2 + 2) - oz;
    vol6Mm3 += ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
  }
  return vol6Mm3 / 6e9;
}

/**
 * Tessellates a lofted solid through 2+ `SectionedStation`s (supporting varying
 * outer profiles and multi-loop hollow cells) into an outward-oriented closed
 * triangle mesh and exact volume.
 */
export function tessellateSectionedSolid(
  stations: readonly SectionedStation[],
  options: { readonly capEnds?: boolean; readonly originShiftMm?: Vec3Mm } = {},
): SectionedSolidMesh | null {
  if (stations.length < 2) return null;
  const capEnds = options.capEnds ?? true;
  const shift = options.originShiftMm;

  const profiles = correspondingSectionProfiles(stations);
  if (!profiles) return null;
  const outerRings = profiles.map(p => p.outer);
  const holeRingsByCell = geometryAt(profiles, 0).holes.map((_, c) => profiles.map(p => geometryAt(p.holes, c)));

  const positionsMm: number[] = [];
  const indices: number[] = [];

  const pushPt = (w: Vec3Mm): number => {
    const idx = positionsMm.length / 3;
    positionsMm.push(w.x, w.y, w.z);
    return idx;
  };

  // A terminating chamfer shares its vertex and contributes only one
  // triangle on the final span. Never emit a zero-area second triangle.
  const skin = (rings: Vec2[][]) => {
    const ids = rings.map((ring, s) => {
      const index = new Map<Vec2, number>();
      return ring.map(p => {
        let id = index.get(p);
        if (id === undefined) {
          id = pushPt(toWorld(geometryAt(stations, s).frame, p, shift));
          index.set(p, id);
        }
        return id;
      });
    });
    for (let s = 1; s < ids.length; s++) {
      const a = geometryAt(ids, s - 1), b = geometryAt(ids, s);
      for (let i = 0; i < a.length; i++) {
        const j = (i + 1) % a.length;
        if (a[i] !== a[j]) indices.push(geometryAt(a, i), geometryAt(a, j), geometryAt(b, j));
        if (b[i] !== b[j]) indices.push(geometryAt(a, i), geometryAt(b, j), geometryAt(b, i));
      }
    }
    return ids;
  };
  const outerIdx = skin(outerRings);
  const holesIdx = holeRingsByCell.map(skin);

  // End caps affect display only. Measure and validate the same closed
  // volume before dropping the temporary cap triangles for an open view.
  const skinLength = indices.length;
  for (const s of [0, stations.length - 1]) {
    const indexed = (loop: Vec2[], ids: number[]) => loop.map((p, i) => ({ ...p, id: geometryAt(ids, i) }));
    const tris = triangulateProfileLoops(indexed(geometryAt(outerRings, s), geometryAt(outerIdx, s)),
      holeRingsByCell.map((cell, c) => indexed(geometryAt(cell, s), geometryAt(geometryAt(holesIdx, c), s))));
    if (!tris) return null;
    if (s === 0) tris.reverse();
    for (const id of tris) indices.push(id);
  }

  if (indices.length < 3 || !positionsMm.every(Number.isFinite)) return null;
  const volumeM3 = closedTriangleMeshVolumeM3(positionsMm, indices);
  if (!capEnds) indices.length = skinLength;
  if (volumeM3 === undefined) return null;
  return { positionsMm, indices, volumeM3 };
}

/**
 * Sweeps constant or linearly varying multi-loop bridge profiles along a 3D alignment
 * (automatically subdividing curved spans at `stepMm` so curved viaduct decks remain smooth).
 */
export function sweepSectionAlongAlignment(
  alignment: Alignment3dSpec,
  profileStations: readonly AlignmentProfileStation[],
  options: {
    readonly stepMm?: number;
    readonly cantMode?: CantReferenceMode;
    readonly capEnds?: boolean;
    readonly originShiftMm?: Vec3Mm;
  } = {},
): SectionedSolidMesh | null {
  if (profileStations.length < 2) return null;
  const sorted = [...profileStations].sort((a, b) => a.distanceAlongMm - b.distanceAlongMm);
  const profiles = correspondingSectionProfiles(sorted);
  if (!profiles) return null;
  const stepMm = Math.max(250, options.stepMm ?? 2500);
  const cantMode = options.cantMode ?? "follow";

  const stations: SectionedStation[] = [];
  for (let i = 0; i < sorted.length - 1; i++) {
    const a = geometryAt(sorted, i);
    const b = geometryAt(sorted, i + 1);
    const span = b.distanceAlongMm - a.distanceAlongMm;
    if (!Number.isFinite(span) || span <= 1e-6 || !Number.isFinite(stepMm)) return null;
    const left = geometryAt(profiles, i), right = geometryAt(profiles, i + 1);
    const subSteps = Math.max(1, Math.ceil(span / stepMm));
    if (stations.length + subSteps > 100_000) return null;
    const startK = i === 0 ? 0 : 1;
    for (let k = startK; k <= subSteps; k++) {
      const t = k / subSteps;
      const dist = a.distanceAlongMm + span * t;
      const latOff = (a.lateralOffsetMm ?? 0) + ((b.lateralOffsetMm ?? 0) - (a.lateralOffsetMm ?? 0)) * t;
      const verOff = (a.verticalOffsetMm ?? 0) + ((b.verticalOffsetMm ?? 0) - (a.verticalOffsetMm ?? 0)) * t;
      const f = evaluateAlignmentFrame(alignment, dist, {
        lateralOffsetMm: latOff,
        verticalOffsetMm: verOff,
        cantMode,
      });
      const original = k === 0 ? a : k === subSteps ? b : undefined;
      const profile = original ?? interpolateSectionProfile(left, right, t);
      if (!profile) return null;
      const { outer, holes } = profile;
      stations.push({
        frame: {
          origin: f.origin,
          uAxis: f.lateral,
          vAxis: f.up,
          normal: f.tangent,
        },
        outer,
        ...(holes ? { holes } : {}),
      });
    }
  }
  return tessellateSectionedSolid(stations, { capEnds: options.capEnds, originShiftMm: options.originShiftMm });
}
