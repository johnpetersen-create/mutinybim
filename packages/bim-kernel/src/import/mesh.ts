import { geometryAt } from "../math/geometry-index";
import { tessellateSectionedSolid } from "../math/sectioned-solid";
import type { Vec2 } from "../types";
import { MESH_GEOMETRY, type ImportIndexedMesh, type ImportPoint, type ImportProduct } from "./types";

/** False when even a valid mesh would account for only part of the product.
 * Callers showing a partial surface can still use mergeImportMeshes for display. */
export function isMeshOnlyBody({ geometry, openings }: Pick<ImportProduct, "geometry" | "openings">): boolean {
  return !!geometry.meshes?.length && !openings && !geometry.sweptDisks?.length && !geometry.extrusions.length
    && (geometry.unread === null || geometry.unread === MESH_GEOMETRY);
}

/** Combine triangle buffers in world mm. Validate each index in its original
 * buffer before rebasing, so a missing vertex cannot point into the next item.
 * A concatenation does not prove closure, volume or complete source coverage.
 * Use record storage before adding the mesh to a model. Typed arrays turn
 * into objects without a length when a snapshot crosses a JSON boundary. */
export function mergeImportMeshes(meshes: readonly ImportIndexedMesh[] | undefined, storage: "buffer" | "record" = "buffer"): ImportIndexedMesh | undefined {
  if (!meshes?.length) return undefined;
  let coordinates = 0;
  let indices = 0;
  for (const m of meshes) {
    const n = m.positionsMm.length;
    const count = m.indices.length;
    if (n < 9 || n % 3 !== 0 || count < 3 || count % 3 !== 0) return undefined;
    // Reject oversized array-like buffers before walking or allocating them.
    coordinates += n;
    indices += count;
    if (coordinates >= 2 ** 32 || indices >= 2 ** 32) return undefined;
    for (let i = 0; i < n; i++) if (!Number.isFinite(m.positionsMm[i])) return undefined;
    for (let i = 0; i < count; i++) {
      const index = m.indices[i];
      if (index === undefined || !Number.isInteger(index) || index < 0 || index >= n / 3) return undefined;
    }
  }
  if (meshes.length === 1) {
    const only = meshes[0];
    if (!only) return undefined;
    const { positionsMm, indices } = only;
    return storage === "record"
      ? { positionsMm: Array.from(positionsMm), indices: Array.from(indices) }
      : { positionsMm, indices };
  }
  const positionsMm = storage === "record" ? new Array<number>(coordinates) : new Float64Array(coordinates);
  const triangles = storage === "record" ? new Array<number>(indices) : new Uint32Array(indices);
  let position = 0;
  let next = 0;
  for (const mesh of meshes) {
    if (positionsMm instanceof Float64Array) positionsMm.set(mesh.positionsMm, position);
    else for (let i = 0; i < mesh.positionsMm.length; i++) positionsMm[position + i] = geometryAt(mesh.positionsMm, i);
    const offset = position / 3;
    for (let i = 0; i < mesh.indices.length; i++) triangles[next++] = geometryAt(mesh.indices, i) + offset;
    position += mesh.positionsMm.length;
  }
  return { positionsMm, indices: triangles };
}

/** Mapped members can lie on tilted planes far from the origin. Construct
 * the section in its own plane and retain the world-space extrusion vector.
 * Oblique, cut, hollow and approximate profiles must stay linked. */
export function singlePrismMesh({ geometry, openings }: ImportProduct): ImportIndexedMesh | undefined {
  if (openings || geometry.unread !== null || geometry.meshes?.length || geometry.sweptDisks?.length || geometry.extrusions.length !== 1) return;
  const e = geometry.extrusions[0];
  if (!e || e.circle || e.outerBound || e.holes?.length || e.topCuts?.length || e.footCuts?.length || e.base.length < 3) return;
  const [origin, second] = e.base;
  if (!origin || !second) return;
  const local = (p: ImportPoint) => ({ x: p.x - origin.x, y: p.y - origin.y, z: p.z - origin.z });
  const unit = ({ x, y, z }: ImportPoint) => {
    const length = Math.hypot(x, y, z);
    return Number.isFinite(length) && length > 1e-6 ? { x: x / length, y: y / length, z: z / length } : undefined;
  };
  const n = unit(e.along);
  const u = unit(local(second));
  if (!n || !u) return;
  const v = unit({ x: n.y * u.z - n.z * u.y, y: n.z * u.x - n.x * u.z, z: n.x * u.y - n.y * u.x });
  if (!v) return;
  const dot = (a: ImportPoint, b: ImportPoint) => a.x * b.x + a.y * b.y + a.z * b.z;
  const outer: Vec2[] = [];
  for (const point of e.base) {
    const d = local(point);
    if (!(Math.abs(dot(d, n)) <= 1e-4)) return;
    outer.push({ x: dot(d, u), y: dot(d, v) });
  }
  const end = { x: origin.x + e.along.x, y: origin.y + e.along.y, z: origin.z + e.along.z };
  const mesh = tessellateSectionedSolid([origin, end].map(o => ({ frame: { origin: o, normal: n, uAxis: u, vAxis: v }, outer })));
  return mesh ? { positionsMm: mesh.positionsMm, indices: mesh.indices } : undefined;
}
