import { p3 } from "../routing/geometry";
import type { SurfacePiece } from "../materials/surface";
import type { RunPoint } from "../routing/types";

/**
 * Triangle meshes (modeled parts) in drawings. Faces are the triangles that
 * face the viewer; lines are the mesh's sharp edges plus its silhouette; a
 * section cut is the mesh crossed with the cut plane, chained into closed
 * outlines and split into convex strips for poche and occlusion.
 */

export interface WorldMesh {
  /** A watertight body can be capped at the faces of a 3D crop box. */
  readonly closed?: boolean;
  /** A height surface has a cut profile but no enclosed volume to fill. */
  readonly surface?: boolean;
  /** World millimetres, x, y, z per vertex. */
  readonly positions: Float64Array;
  readonly indices: Uint32Array;
  /** Edges with their two triangles (t1 = -1 on an open boundary) and whether the faces meet at a crease. */
  readonly edges: readonly MeshEdge[];
  /** What its triangles show, by triangle where they differ: `of[t]` is a place in `list`. Without `of`, all show the first. */
  readonly surfaces?: { readonly list: readonly SurfacePiece[]; readonly of?: Uint16Array };
}

/** What a mesh's triangle says of its surface. */
export function triangleSurface(mesh: WorldMesh, t: number): SurfacePiece | undefined {
  return mesh.surfaces?.list[mesh.surfaces.of?.[t] ?? 0];
}

export interface MeshEdge {
  readonly a: number;
  readonly b: number;
  readonly t0: number;
  readonly t1: number;
  readonly sharp: boolean;
}

/** Faces meeting at more than this are a drawn edge; flatter seams (sampled curves) are not. */
const CREASE_COS = Math.cos((25 * Math.PI) / 180);

const edgeTables = new WeakMap<Uint32Array, MeshEdge[]>();

function triNormal(positions: ArrayLike<number>, indices: Uint32Array, t: number): RunPoint {
  const i0 = (indices[3 * t] ?? 0) * 3;
  const i1 = (indices[3 * t + 1] ?? 0) * 3;
  const i2 = (indices[3 * t + 2] ?? 0) * 3;
  const ux = (positions[i1] ?? 0) - (positions[i0] ?? 0);
  const uy = (positions[i1 + 1] ?? 0) - (positions[i0 + 1] ?? 0);
  const uz = (positions[i1 + 2] ?? 0) - (positions[i0 + 2] ?? 0);
  const vx = (positions[i2] ?? 0) - (positions[i0] ?? 0);
  const vy = (positions[i2 + 1] ?? 0) - (positions[i0 + 1] ?? 0);
  const vz = (positions[i2 + 2] ?? 0) - (positions[i0 + 2] ?? 0);
  const nx = uy * vz - uz * vy;
  const ny = uz * vx - ux * vz;
  const nz = ux * vy - uy * vx;
  const len = Math.hypot(nx, ny, nz) || 1;
  return p3(nx / len, ny / len, nz / len);
}

/**
 * Edges of a mesh with adjacency, computed once per index buffer. Rotation and
 * translation don't change which edges are creases, so every placed copy of a
 * part shares the table.
 */
export function meshEdges(localPositions: ArrayLike<number>, indices: Uint32Array): MeshEdge[] {
  const hit = edgeTables.get(indices);
  if (hit) return hit;
  const byKey = new Map<number, { a: number; b: number; t0: number; t1: number }>();
  const vertexCount = Math.floor(localPositions.length / 3) + 1;
  const tris = indices.length / 3;
  for (let t = 0; t < tris; t++) {
    for (let k = 0; k < 3; k++) {
      const a = indices[3 * t + k] ?? 0;
      const b = indices[3 * t + ((k + 1) % 3)] ?? 0;
      const lo = Math.min(a, b);
      const hi = Math.max(a, b);
      const key = lo * vertexCount + hi;
      const e = byKey.get(key);
      if (e) e.t1 = t;
      else byKey.set(key, { a: lo, b: hi, t0: t, t1: -1 });
    }
  }
  const out: MeshEdge[] = [];
  for (const e of byKey.values()) {
    if (e.t1 < 0) {
      out.push({ ...e, sharp: true });
      continue;
    }
    const n0 = triNormal(localPositions, indices, e.t0);
    const n1 = triNormal(localPositions, indices, e.t1);
    out.push({ ...e, sharp: n0.x * n1.x + n0.y * n1.y + n0.z * n1.z < CREASE_COS });
  }
  edgeTables.set(indices, out);
  return out;
}

const closedMeshes = new WeakMap<Uint32Array, boolean>();

/**
 * Whether a mesh has an inside, so a cut through it can be filled: every edge of a triangle is met by an edge of
 * another. Two triangles that share an edge's corners by number meet there, whichever way each is wound: the cut is
 * filled even-odd, which doesn't read the winding, so a closed body with a triangle turned over still fills. This
 * doesn't say every face looks outward. The edges left over are matched by where they are, and have to run opposite
 * ways. So a body whose faces keep their own corners (a flat-shaded sweep and its end caps) is closed all the same,
 * and an open sheet or a tube without its ends is not. Worked out once per index buffer, as the edges are.
 */
export function meshIsClosed(mesh: WorldMesh): boolean {
  if (mesh.closed) return true;
  if (mesh.surface || mesh.edges.length === 0) return false;
  const hit = closedMeshes.get(mesh.indices);
  if (hit !== undefined) return hit;
  const closed = openEdgesMeet(mesh);
  closedMeshes.set(mesh.indices, closed);
  return closed;
}

function openEdgesMeet({ positions, indices, edges }: WorldMesh): boolean {
  const places = new Map<string, number>();
  const placeOf = (i: number): number => {
    const key = `${positions[3 * i]},${positions[3 * i + 1]},${positions[3 * i + 2]}`;
    const place = places.get(key) ?? places.size;
    places.set(key, place);
    return place;
  };
  // How many more triangles run along each pair of places one way than the other.
  const runs = new Map<string, number>();
  for (const e of edges) {
    if (e.t1 >= 0) continue;
    const a = placeOf(e.a);
    const b = placeOf(e.b);
    if (a === b) continue;
    const forward = [0, 1, 2].some((k) => indices[3 * e.t0 + k] === e.a && indices[3 * e.t0 + ((k + 1) % 3)] === e.b);
    const key = a < b ? `${a},${b}` : `${b},${a}`;
    const left = (runs.get(key) ?? 0) + (forward === a < b ? 1 : -1);
    if (left === 0) runs.delete(key);
    else runs.set(key, left);
  }
  return runs.size === 0;
}

/** A bar or rod is drawn with flats that turn less than this at each corner. */
export const FLAT_TURN_DEG = 40;

const roundedMeshes = new WeakMap<Uint32Array, readonly MeshEdge[]>();

/**
 * The mesh with only its creases sharper than `FLAT_TURN_DEG` drawn: a bar or rod made of flats reads as round, by its outline.
 * Triangles that keep their own corners meet where those corners are. Worked out once per index buffer, as the edges are.
 */
export function roundedMesh(mesh: WorldMesh): WorldMesh {
  const hit = roundedMeshes.get(mesh.indices);
  if (hit) return { ...mesh, edges: hit };
  const softCos = Math.cos((FLAT_TURN_DEG * Math.PI) / 180);
  const { positions, indices } = mesh;
  const place = (i: number) => `${positions[3 * i]},${positions[3 * i + 1]},${positions[3 * i + 2]}`;
  const soft = (t0: number, t1: number) => {
    const n0 = triNormal(positions, indices, t0);
    const n1 = triNormal(positions, indices, t1);
    return n0.x * n1.x + n0.y * n1.y + n0.z * n1.z > softCos;
  };
  const loose = new Map<string, MeshEdge[]>();
  const edges: MeshEdge[] = [];
  for (const e of mesh.edges) {
    if (e.t1 >= 0) {
      edges.push(e.sharp && soft(e.t0, e.t1) ? { ...e, sharp: false } : e);
      continue;
    }
    const key = [place(e.a), place(e.b)].sort().join(" ");
    const met = loose.get(key);
    if (met) met.push(e);
    else loose.set(key, [e]);
  }
  for (const met of loose.values()) {
    const [first, second] = met;
    if (first && second && met.length === 2) edges.push({ ...first, t1: second.t0, sharp: !soft(first.t0, second.t0) });
    else edges.push(...met);
  }
  roundedMeshes.set(indices, edges);
  return { ...mesh, edges };
}

export function worldTriNormal(mesh: WorldMesh, t: number): RunPoint {
  return triNormal(mesh.positions, mesh.indices, t);
}

export function vertex(mesh: WorldMesh, i: number): RunPoint {
  return p3(mesh.positions[3 * i] ?? 0, mesh.positions[3 * i + 1] ?? 0, mesh.positions[3 * i + 2] ?? 0);
}

interface P2 {
  readonly u: number;
  readonly v: number;
}

/**
 * A plane through a triangle mesh. Locate crossings in the caller's frame,
 * retaining open profiles as well as closed cuts and the caller's depth
 * or world coordinates for clipping. Count an on-plane vertex on one side
 * only so neighbouring triangles meet there.
 */
export function meshCutSegments<T, Q extends P2>(
  indices: Uint32Array,
  vertices: readonly T[],
  distance: (point: T) => number,
  crossing: (a: T, b: T, t: number) => Q,
): Array<[Q, Q]> {
  const corner = (at: number): T => {
    const index = indices[at];
    const point = index === undefined ? undefined : vertices[index];
    if (point === undefined) throw new Error("A mesh triangle is missing one of its corners.");
    return point;
  };
  const segments: Array<[Q, Q]> = [];
  for (let i = 0; i < indices.length; i += 3) {
    const a = corner(i);
    const b = corner(i + 1);
    const c = corner(i + 2);
    const da = distance(a);
    const db = distance(b);
    const dc = distance(c);
    const hits: Q[] = [];
    if ((da < 0) !== (db < 0)) hits.push(crossing(a, b, da / (da - db)));
    if ((db < 0) !== (dc < 0)) hits.push(crossing(b, c, db / (db - dc)));
    if ((dc < 0) !== (da < 0)) hits.push(crossing(c, a, dc / (dc - da)));
    const from = hits[0];
    const to = hits[1];
    if (hits.length === 2 && from && to && Math.hypot(from.u - to.u, from.v - to.v) > 1e-6) segments.push([from, to]);
  }
  return segments;
}

export function meshCutLoops<T, Q extends P2>(
  indices: Uint32Array,
  vertices: readonly T[],
  distance: (point: T) => number,
  crossing: (a: T, b: T, t: number) => Q,
): Q[][] {
  return chainLoops(meshCutSegments(indices, vertices, distance, crossing), 0.01);
}

/** Chain unordered segments into closed loops (endpoints matched within `tol`). Open chains are dropped. */
export function chainLoops<T extends P2>(segments: ReadonlyArray<readonly [T, T]>, tol: number): T[][] {
  const key = (p: P2) => `${Math.round(p.u / tol)},${Math.round(p.v / tol)}`;
  const byEnd = new Map<string, number[]>();
  segments.forEach(([a, b], i) => {
    for (const p of [a, b]) {
      const k = key(p);
      const list = byEnd.get(k) ?? [];
      list.push(i);
      byEnd.set(k, list);
    }
  });
  const used = new Set<number>();
  const loops: T[][] = [];
  for (let s = 0; s < segments.length; s++) {
    if (used.has(s)) continue;
    const first = segments[s];
    if (!first) continue;
    used.add(s);
    const loop: T[] = [first[0]];
    let tail = first[1];
    const startKey = key(first[0]);
    let closed = false;
    for (let guard = 0; guard < segments.length; guard++) {
      if (key(tail) === startKey) {
        closed = true;
        break;
      }
      loop.push(tail);
      const next = (byEnd.get(key(tail)) ?? []).find((i) => !used.has(i));
      if (next === undefined) break;
      used.add(next);
      const seg = segments[next];
      if (!seg) break;
      tail = key(seg[0]) === key(tail) ? seg[1] : seg[0];
    }
    if (closed && loop.length >= 3) loops.push(loop);
  }
  return loops;
}

/**
 * Even-odd region of closed loops as convex strips (trapezoids between
 * consecutive vertex heights). Holes and nesting come out right without
 * triangulating.
 */
export function evenOddStrips<T extends P2>(loops: readonly (readonly T[])[], make: (u: number, v: number) => T): T[][] {
  const edges: Array<[T, T]> = [];
  for (const l of loops) for (let i = 0; i < l.length; i++) {
    const a = l[i];
    const b = l[(i + 1) % l.length];
    if (a && b && Math.abs(a.v - b.v) > 1e-9) edges.push([a, b]);
  }
  const vs = [...new Set(loops.flatMap((l) => l.map((p) => p.v)))].sort((x, y) => x - y);
  const out: T[][] = [];
  const at = (e: [T, T], v: number) => e[0].u + ((e[1].u - e[0].u) * (v - e[0].v)) / (e[1].v - e[0].v);
  for (let i = 0; i + 1 < vs.length; i++) {
    const v0 = vs[i] ?? 0;
    const v1 = vs[i + 1] ?? 0;
    if (v1 - v0 < 1e-6) continue;
    const mid = (v0 + v1) / 2;
    const crossing = edges.filter((e) => (e[0].v - mid) * (e[1].v - mid) < 0).sort((a, b) => at(a, mid) - at(b, mid));
    for (let k = 0; k + 1 < crossing.length; k += 2) {
      const left = crossing[k];
      const right = crossing[k + 1];
      if (!left || !right) continue;
      out.push([make(at(left, v0), v0), make(at(right, v0), v0), make(at(right, v1), v1), make(at(left, v1), v1)]);
    }
  }
  return out;
}
