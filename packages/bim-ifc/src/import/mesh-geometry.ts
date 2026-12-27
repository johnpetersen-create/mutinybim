import { geometryAt, triangulateProfileLoops, type ImportIndexedMesh, type ImportPoint } from "@permitzip/bim-kernel";
import type { ReadEntity, StepFile, StepToken } from "../read";
import type { IndexedFaces } from "./indexed-faces";
import { frameDeterminant, type Frame } from "./frame";

/**
 * Exact triangle-mesh import for IFC 4 / IFC 4.3 tessellated and faceted BRep
 * representations (`IfcTriangulatedFaceSet`, `IfcTriangulatedIrregularNetwork`,
 * `IfcPolygonalFaceSet`, `IfcFacetedBrep`).
 *
 * Uses per-`StepFile` local-space template caching (`WeakMap`) so `IfcMappedItem`
 * instances (e.g. 9,238 sleepers or 4,020 bolts sharing one representation map)
 * parse & triangulate once in compact typed arrays, share index buffers, push only
 * 2 AABB corners to `outPoints`. Reuse never changes topology.
 */
interface CachedLocalMesh {
  readonly positionsMm: Float64Array;
  readonly indices: Uint32Array;
  readonly closed?: boolean;
  reflectedIndices?: Uint32Array;
}

/** Baking a reflection into the coordinates reverses every face. Cache the correction once per template. */
function reflectedIndices(mesh: CachedLocalMesh): Uint32Array {
  if (mesh.reflectedIndices) return mesh.reflectedIndices;
  const indices = mesh.indices.slice();
  for (let i = 0; i < indices.length; i += 3) {
    const b = geometryAt(indices, i + 1);
    indices[i + 1] = geometryAt(indices, i + 2);
    indices[i + 2] = b;
  }
  mesh.reflectedIndices = indices;
  return indices;
}

type Templates = Map<number, CachedLocalMesh | null>;
const localMeshCache = new WeakMap<StepFile, { scale: number; templates: Templates }>();

function getFileCache(file: StepFile, scale: number): Templates {
  const cached = localMeshCache.get(file);
  if (cached?.scale === scale) return cached.templates;
  const templates: Templates = new Map();
  localMeshCache.set(file, { scale, templates });
  return templates;
}

function refEntity(file: StepFile, t: StepToken | undefined): ReadEntity | null {
  return t?.kind === "ref" ? (file.entities.get(t.id) ?? null) : null;
}

function numVal(t: StepToken | undefined): number | null {
  if (!t) return null;
  if (t.kind === "number") return t.value;
  if (t.kind === "typed") return numVal(t.value);
  return null;
}

function boolVal(t: StepToken | undefined): boolean | undefined {
  if (t?.kind === "enum") {
    const u = t.value.toUpperCase();
    if (u === "T" || u === "TRUE") return true;
    if (u === "F" || u === "FALSE") return false;
  }
  return undefined;
}

// These typed arrays are allocated here and have no holes or inherited
// numeric entries. Out-of-range and non-integer reads return undefined.
function meshAt(buffer: Float64Array | Uint32Array, index: number): number {
  const value = buffer[index];
  if (value === undefined) throw new RangeError(`Missing mesh entry at index ${index}.`);
  return value;
}

function buildCachedLocalMesh(
  positionsMm: Float64Array,
  indices: Uint32Array,
  closed: boolean | undefined,
): CachedLocalMesh | null {
  if (positionsMm.length < 9 || indices.length < 3 || positionsMm.length % 3 || indices.length % 3) return null;
  // Validate each triangle, including after PnIndex remapping. Counting unique
  // vertices across the whole mesh misses a collapsed face beside a valid one.
  for (let i = 0; i < indices.length; i += 3) {
    const a = 3 * meshAt(indices, i), b = 3 * meshAt(indices, i + 1), c = 3 * meshAt(indices, i + 2);
    if (a + 2 >= positionsMm.length || b + 2 >= positionsMm.length || c + 2 >= positionsMm.length) return null;
    const x = meshAt(positionsMm, a), y = meshAt(positionsMm, a + 1), z = meshAt(positionsMm, a + 2);
    const ux = meshAt(positionsMm, b) - x, uy = meshAt(positionsMm, b + 1) - y, uz = meshAt(positionsMm, b + 2) - z;
    const vx = meshAt(positionsMm, c) - x, vy = meshAt(positionsMm, c + 1) - y, vz = meshAt(positionsMm, c + 2) - z;
    const area2 = Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
    if (!Number.isFinite(area2) || area2 === 0) return null;
  }


  // A point list can serve several face sets. Keep only this mesh's vertices
  // after resolving PnIndex, so bounds and viewer origins agree with its faces.
  // Remap once per cached template, preserving vertex order and triangle winding.
  const remap = new Uint32Array(positionsMm.length / 3);
  let used = 0;
  for (const index of indices) {
    if (!remap[index]) {
      remap[index] = 1;
      used++;
    }
  }
  const vertices = used === remap.length ? positionsMm : new Float64Array(used * 3);
  if (vertices !== positionsMm) {
    let next = 0;
    for (let i = 0; i < remap.length; i++) {
      if (!remap[i]) continue;
      remap[i] = next;
      for (let axis = 0; axis < 3; axis++) vertices[3 * next + axis] = meshAt(positionsMm, 3 * i + axis);
      next++;
    }
    for (let i = 0; i < indices.length; i++) indices[i] = meshAt(remap, meshAt(indices, i));
  }
  return { positionsMm: vertices, indices, ...(closed !== undefined ? { closed } : {}) };
}

function instantiateCachedMesh(
  cached: CachedLocalMesh,
  frame: Frame,
  outPoints: ImportPoint[],
): ImportIndexedMesh | null {
  const fx = frame.x;
  const fy = frame.y;
  const fz = frame.z;
  const fo = frame.o;
  const src = cached.positionsMm;
  const worldPos = new Float64Array(src.length);
  let wMinX = Infinity;
  let wMinY = Infinity;
  let wMinZ = Infinity;
  let wMaxX = -Infinity;
  let wMaxY = -Infinity;
  let wMaxZ = -Infinity;
  for (let i = 0; i < src.length; i += 3) {
    const lx = meshAt(src, i);
    const ly = meshAt(src, i + 1);
    const lz = meshAt(src, i + 2);
    const wx = fo.x + fx.x * lx + fy.x * ly + fz.x * lz;
    const wy = fo.y + fx.y * lx + fy.y * ly + fz.y * lz;
    const wz = fo.z + fx.z * lx + fy.z * ly + fz.z * lz;
    if (!Number.isFinite(wx) || !Number.isFinite(wy) || !Number.isFinite(wz)) return null;
    worldPos[i] = wx;
    worldPos[i + 1] = wy;
    worldPos[i + 2] = wz;
    if (wx < wMinX) wMinX = wx;
    if (wx > wMaxX) wMaxX = wx;
    if (wy < wMinY) wMinY = wy;
    if (wy > wMaxY) wMaxY = wy;
    if (wz < wMinZ) wMinZ = wz;
    if (wz > wMaxZ) wMaxZ = wz;
  }
  outPoints.push({ x: wMinX, y: wMinY, z: wMinZ }, { x: wMaxX, y: wMaxY, z: wMaxZ });
  return {
    positionsMm: worldPos,
    indices: frameDeterminant(frame) < 0 ? reflectedIndices(cached) : cached.indices,
    ...(cached.closed !== undefined ? { closed: cached.closed } : {}),
  };
}

function readLocalPointList3d(
  file: StepFile,
  token: StepToken | undefined,
  scale: number,
): Float64Array {
  const list = refEntity(file, token);
  const coords = list?.type === "IFCCARTESIANPOINTLIST3D" && list.args[0]?.kind === "list" ? list.args[0].items : [];
  const positionsMm = new Float64Array(coords.length * 3);
  // A point list can serve several products. Keep invalid slots in place so
  // they neither shift valid indices nor create a vertex at the origin.
  for (let i = 0; i < coords.length; i++) {
    const c = coords[i];
    const xyz = c?.kind === "list" && c.items.length === 3 ? c.items : undefined;
    for (let j = 0; j < 3; j++) positionsMm[3 * i + j] = (numVal(xyz?.[j]) ?? NaN) * scale;
  }
  return positionsMm;
}

/** Resolve a one-based face index through the optional PnIndex before
 * narrowing to a typed array. A malformed face invalidates its whole mesh. */
function pointIndex(positionsMm: Float64Array, map: StepToken | undefined) {
  return (item: StepToken | undefined): number => {
    const raw = numVal(item);
    if (raw === null || !Number.isInteger(raw) || raw < 1) return -1;
    const point = !map || map.kind === "null" ? raw : map.kind === "list" ? numVal(map.items[raw - 1]) : null;
    if (point === null || !Number.isInteger(point) || point < 1 || point > positionsMm.length / 3) return -1;
    const offset = 3 * (point - 1);
    return Number.isFinite(positionsMm[offset]) && Number.isFinite(positionsMm[offset + 1]) && Number.isFinite(positionsMm[offset + 2]) ? point - 1 : -1;
  };
}

/**
 * Triangulates a planar 3D polygon ring (indices into flat `positionsMm`) into
 * `outIndices`. Keeps the constant-time triangle/quad splits. Project larger
 * faces and voids onto their dominant plane for the shared profile triangulator.
 */
function triangulatePolygonRing(
  ring: readonly number[],
  positionsMm: ArrayLike<number>,
  outIndices: number[],
  holes: readonly number[][] = [],
): boolean {
  const n = ring.length;
  if (n < 3) return false;
  if (n === 3 && !holes.length) {
    outIndices.push(geometryAt(ring, 0), geometryAt(ring, 1), geometryAt(ring, 2));
    return true;
  }
  if (n === 4 && !holes.length) {
    // A planar quad's diagonal lies outside the polygon if the two triangle
    // normals oppose. Check AB × AC against AC × AD without allocating a projection.
    const a = geometryAt(ring, 0), b = geometryAt(ring, 1), c = geometryAt(ring, 2), d = geometryAt(ring, 3);
    const p = positionsMm;
    const x = geometryAt(p, 3 * a), y = geometryAt(p, 3 * a + 1), z = geometryAt(p, 3 * a + 2);
    const bx = geometryAt(p, 3 * b) - x, by = geometryAt(p, 3 * b + 1) - y, bz = geometryAt(p, 3 * b + 2) - z;
    const cx = geometryAt(p, 3 * c) - x, cy = geometryAt(p, 3 * c + 1) - y, cz = geometryAt(p, 3 * c + 2) - z;
    const dx = geometryAt(p, 3 * d) - x, dy = geometryAt(p, 3 * d + 1) - y, dz = geometryAt(p, 3 * d + 2) - z;
    const alignment = (by * cz - bz * cy) * (cy * dz - cz * dy)
      + (bz * cx - bx * cz) * (cz * dx - cx * dz)
      + (bx * cy - by * cx) * (cx * dy - cy * dx);
    if (alignment < 0) outIndices.push(a, b, d, b, c, d);
    else outIndices.push(a, b, c, a, c, d);
    return true;
  }

  // Compute the normal relative to one corner, so survey offsets do not
  // dominate the cross products. Projected vertices retain their source ids.
  const origin = 3 * geometryAt(ring, 0);
  const x = geometryAt(positionsMm, origin), y = geometryAt(positionsMm, origin + 1), z = geometryAt(positionsMm, origin + 2);
  let nx = 0, ny = 0, nz = 0;
  for (let i = 1; i + 1 < n; i++) {
    const a = 3 * geometryAt(ring, i), b = 3 * geometryAt(ring, i + 1);
    const ax = geometryAt(positionsMm, a) - x, ay = geometryAt(positionsMm, a + 1) - y, az = geometryAt(positionsMm, a + 2) - z;
    const bx = geometryAt(positionsMm, b) - x, by = geometryAt(positionsMm, b + 1) - y, bz = geometryAt(positionsMm, b + 2) - z;
    nx += ay * bz - az * by;
    ny += az * bx - ax * bz;
    nz += ax * by - ay * bx;
  }
  const anx = Math.abs(nx), any = Math.abs(ny), anz = Math.abs(nz);
  const dropAxis = anz >= anx && anz >= any ? 2 : any >= anx ? 1 : 0;
  const u = dropAxis === 0 ? 1 : 0;
  const v = dropAxis === 2 ? 1 : 2;
  const project = (loop: readonly number[]) => loop.map((id) => ({
    x: geometryAt(positionsMm, 3 * id + u), y: geometryAt(positionsMm, 3 * id + v), id,
  }));
  const triangles = triangulateProfileLoops(project(ring), holes.map(project));
  if (!triangles) return false;
  for (const id of triangles) outIndices.push(id);
  return true;
}

/** Share validated local indices with prism fitting and mesh files. The cache
 * lookup must precede decoding, especially for repeated mapped instances. */
export function readIndexedMesh(
  file: StepFile, entity: ReadEntity, scale: number, frame: Frame, outPoints: ImportPoint[],
  decode: () => IndexedFaces | string,
): ImportIndexedMesh | null {
  const polygon = entity.type === "IFCPOLYGONALFACESET";
  const cache = getFileCache(file, scale);
  const cached = cache.get(entity.id);
  if (cached !== undefined) return cached ? instantiateCachedMesh(cached, frame, outPoints) : null;
  // Terrain, open surfaces, noncanonical data and sets beyond the fit reader's
  // face budget stay on their original streaming path.
  const data = entity.type === "IFCTRIANGULATEDIRREGULARNETWORK" ? null : decode();
  if (!data || typeof data === "string" || !data.canonical) {
    const read = polygon ? readPolygonalFaceSet : readTriangulatedFaceSet;
    return read(file, entity, scale, frame, outPoints);
  }
  const indices: number[] = [];
  for (const { outer, holes } of data.faces) {
    if (!triangulatePolygonRing(outer, data.positionsMm, indices, holes)) {
      cache.set(entity.id, null);
      return null;
    }
  }
  const mesh = buildCachedLocalMesh(data.positionsMm, Uint32Array.from(indices), boolVal(entity.args[polygon ? 1 : 2]));
  cache.set(entity.id, mesh);
  return mesh ? instantiateCachedMesh(mesh, frame, outPoints) : null;
}

/** Reads `IfcTriangulatedFaceSet` or `IfcTriangulatedIrregularNetwork` into an exact `ImportIndexedMesh`. */
export function readTriangulatedFaceSet(
  file: StepFile,
  entity: ReadEntity,
  scale: number,
  frame: Frame,
  outPoints: ImportPoint[],
): ImportIndexedMesh | null {
  const cache = getFileCache(file, scale);
  let cached = cache.get(entity.id);
  if (cached === undefined) {
    const positionsMm = readLocalPointList3d(file, entity.args[0], scale);
    const vertexCount = positionsMm.length / 3;
    const coordIndex = entity.args[3];
    if (vertexCount < 3 || coordIndex?.kind !== "list") {
      cache.set(entity.id, null);
      return null;
    }
    const indexOf = pointIndex(positionsMm, entity.args[4]);
    const rawIndices: number[] = [];
    for (const tri of coordIndex.items) {
      if (tri.kind !== "list" || tri.items.length !== 3) {
        cache.set(entity.id, null);
        return null;
      }
      for (const item of tri.items) {
        const index = indexOf(item);
        if (index < 0) {
          cache.set(entity.id, null);
          return null;
        }
        rawIndices.push(index);
      }
    }
    cached = buildCachedLocalMesh(positionsMm, Uint32Array.from(rawIndices), boolVal(entity.args[2]));
    cache.set(entity.id, cached);
  }
  return cached ? instantiateCachedMesh(cached, frame, outPoints) : null;
}

/** Reads `IfcPolygonalFaceSet` into an exact triangulated `ImportIndexedMesh`. */
export function readPolygonalFaceSet(
  file: StepFile,
  entity: ReadEntity,
  scale: number,
  frame: Frame,
  outPoints: ImportPoint[],
): ImportIndexedMesh | null {
  const cache = getFileCache(file, scale);
  let cached = cache.get(entity.id);
  if (cached === undefined) {
    const positionsMm = readLocalPointList3d(file, entity.args[0], scale);
    const vertexCount = positionsMm.length / 3;
    const facesTok = entity.args[2];
    if (vertexCount < 3 || facesTok?.kind !== "list") {
      cache.set(entity.id, null);
      return null;
    }
    const indexOf = pointIndex(positionsMm, entity.args[3]);
    const rawIndices: number[] = [];
    for (const fRef of facesTok.items) {
      const face = refEntity(file, fRef);
      const loop = (items: StepToken | undefined) => {
        const ring: number[] = [];
        if (items?.kind !== "list") return ring;
        for (const item of items.items) {
          const idx = indexOf(item);
          if (idx < 0) return [];
          ring.push(idx);
        }
        return ring;
      };
      const inner = face?.args[1];
      const holes = inner?.kind === "list" ? inner.items.map(loop) : [];
      if (face?.type === "IFCINDEXEDPOLYGONALFACEWITHVOIDS" && !holes.length) return null;
      if (!triangulatePolygonRing(loop(face?.args[0]), positionsMm, rawIndices, holes)) return null;
    }
    cached = buildCachedLocalMesh(positionsMm, Uint32Array.from(rawIndices), boolVal(entity.args[1]));
    cache.set(entity.id, cached);
  }
  return cached ? instantiateCachedMesh(cached, frame, outPoints) : null;
}

/** A shell is three-dimensional. Missing coordinates must never become
 * measured zeros, whether we fit a prism or retain the indexed mesh. */
export function shellPoint(file: StepFile, token: StepToken, scale: number): ImportPoint | null {
  const point = refEntity(file, token);
  const c = point?.args[0];
  if (point?.type !== "IFCCARTESIANPOINT" || c?.kind !== "list" || c.items.length !== 3) return null;
  const x = (numVal(c.items[0]) ?? NaN) * scale;
  const y = (numVal(c.items[1]) ?? NaN) * scale;
  const z = (numVal(c.items[2]) ?? NaN) * scale;
  return Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z) ? { x, y, z } : null;
}

function shellVertices(file: StepFile, scale: number, positions: number[]) {
  const indexById = new Map<number, number>();
  return (token: StepToken): number | null => {
    if (token.kind !== "ref") return null;
    const hit = indexById.get(token.id);
    if (hit !== undefined) return hit;
    const p = shellPoint(file, token, scale);
    if (!p) return null;
    const index = positions.length / 3;
    positions.push(p.x, p.y, p.z);
    indexById.set(token.id, index);
    return index;
  };
}

function appendFace(
  file: StepFile, bounds: readonly StepToken[], vertexOf: (tok: StepToken) => number | null,
  positions: number[], indices: number[],
): boolean {
  const rings: number[][] = [];
  for (const ref of bounds) {
    const bound = refEntity(file, ref);
    if (!bound) return false;
    const points = refEntity(file, bound.args[0])?.args[0];
    if (points?.kind !== "list") return false;
    const ring: number[] = [];
    for (const pt of points.items) {
      const index = vertexOf(pt);
      if (index === null) return false;
      ring.push(index);
    }
    if (boolVal(bound.args[1]) === false) ring.reverse();
    if (bound.type === "IFCFACEOUTERBOUND") rings.unshift(ring);
    else rings.push(ring);
  }
  return !!rings[0] && triangulatePolygonRing(rings[0], positions, indices, rings.slice(1));
}

/** Reads `IfcFacetedBrep` (closed shell of planar faces) into an exact triangulated `ImportIndexedMesh`. */
export function readFacetedBrep(
  file: StepFile,
  entity: ReadEntity,
  scale: number,
  frame: Frame,
  outPoints: ImportPoint[],
): ImportIndexedMesh | null {
  const cache = getFileCache(file, scale);
  let cached = cache.get(entity.id);
  if (cached === undefined) {
    const shell = refEntity(file, entity.args[0]);
    const faces = shell?.args[0]?.kind === "list" ? shell.args[0].items : [];
    if (faces.length === 0) {
      cache.set(entity.id, null);
      return null;
    }
    const rawPos: number[] = [];
    const rawIndices: number[] = [];
    const vertexOf = shellVertices(file, scale, rawPos);

    for (const fRef of faces) {
      const face = refEntity(file, fRef);
      const bounds = face?.args[0]?.kind === "list" ? face.args[0].items : [];
      if (!appendFace(file, bounds, vertexOf, rawPos, rawIndices)) return null;
    }
    cached = buildCachedLocalMesh(Float64Array.from(rawPos), Uint32Array.from(rawIndices), true);
    cache.set(entity.id, cached);
  }
  return cached ? instantiateCachedMesh(cached, frame, outPoints) : null;
}

/** Reads `IfcShellBasedSurfaceModel` / `IfcFaceBasedSurfaceModel` (collection of open/closed face shells). */
export function readShellBasedSurfaceModel(
  file: StepFile,
  entity: ReadEntity,
  scale: number,
  frame: Frame,
  outPoints: ImportPoint[],
): ImportIndexedMesh | null {
  const cache = getFileCache(file, scale);
  let cached = cache.get(entity.id);
  if (cached === undefined) {
    const shellsTok = entity.args[0];
    const shellRefs = shellsTok?.kind === "list" ? shellsTok.items : [];
    const rawPos: number[] = [];
    const rawIndices: number[] = [];
    const vertexOf = shellVertices(file, scale, rawPos);

    for (const sRef of shellRefs) {
      const shell = refEntity(file, sRef);
      const faces = shell?.args[0]?.kind === "list" ? shell.args[0].items : [];
      if (!faces.length) return null;
      for (const fRef of faces) {
        const face = refEntity(file, fRef);
        const bounds = face?.args[0]?.kind === "list" ? face.args[0].items : [];
        if (!appendFace(file, bounds, vertexOf, rawPos, rawIndices)) return null;
      }
    }
    cached = buildCachedLocalMesh(Float64Array.from(rawPos), Uint32Array.from(rawIndices), false);
    cache.set(entity.id, cached);
  }
  return cached ? instantiateCachedMesh(cached, frame, outPoints) : null;
}
