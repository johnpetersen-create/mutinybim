/**
 * Mesh solids merged into one draw per key (walls per level and category), so
 * a storey of joined walls is one mesh and one outline, not one per wall. Each
 * batch keeps which element every triangle belongs to, so a click on the
 * batch still picks one wall. Pure, no three.js: scene metres in and out.
 */
import type { ElementId } from "@permitzip/bim-kernel";
import type { Vec3Tuple } from "./coords";
import type { RenderGroup, Solid } from "./native-geometry";

export interface MeshBatch {
  readonly key: string;
  /** Source ranges let the crop box section only the walls it intersects. */
  readonly solids: readonly Solid[];
  readonly group: RenderGroup;
  readonly materialId?: string;
  /** World scene metres (shifted by `-originM` when floating-origin rebasing is enabled). */
  readonly positions: Float32Array;
  readonly indices: Uint32Array;
  /** Optional floating-origin anchor in scene metres subtracted in float64 before writing `positions`. */
  readonly originM?: readonly [number, number, number];
  /** The elements in this batch, in the order they were added. */
  readonly owners: readonly ElementId[];
  /** Per triangle, its owner's index in `owners`. */
  readonly triangleOwner: Uint32Array;
}

/** Whether a solid can join a batch as it is: a mesh with no turn or tilt to apply (prism solids are built in world axes). */
export function batchable(s: Solid): boolean {
  return s.shape === "mesh" && s.mesh !== undefined && s.mesh.positions.length % 3 === 0 && s.mesh.indices.length % 3 === 0 && s.yaw === 0 && (s.pitch ?? 0) === 0 && !s.vertical;
}

// Keep centres within 384 m of their anchor (Float32 spacing <= 0.031 mm).
// Each shift spans whole 1.5 m box-UV tiles, preserving texture alignment.
const CELL_M = 768;
const cellOrigin = (m: number) => Math.round(m / CELL_M) * CELL_M;

/** At least one. */
type Some = readonly [Solid, ...Solid[]];

/**
 * The solids `keyOf` names a key for, per key; the rest come back untouched.
 * Solids of one element stay together under one key.
 */
export function groupMeshSolids(
  solids: readonly Solid[],
  keyOf: (s: Solid) => string | null,
  originM?: Vec3Tuple | "auto",
): { readonly groups: ReadonlyMap<string, Some>; readonly origins: ReadonlyMap<string, Vec3Tuple>; readonly rest: readonly Solid[] } {
  const origins = new Map<string, Vec3Tuple>();
  // Ordinary sites need no per-element map. The viewer splits distant sites
  // into local frames while retaining the main redraw cache for unchanged groups.
  const cells = originM === "auto" && solids.some(({ center: [x, y, z] }) =>
    Math.max(Math.abs(x), Math.abs(y), Math.abs(z)) > CELL_M / 2,
  ) ? new Map<ElementId, Vec3Tuple>() : null;
  const groups = new Map<string, [Solid, ...Solid[]]>();
  const rest: Solid[] = [];
  for (const s of solids) {
    let key = batchable(s) ? keyOf(s) : null;
    if (key === null) {
      rest.push(s);
      continue;
    }
    let origin = originM === "auto" ? undefined : originM;
    if (cells) {
      let cell = cells.get(s.elementId);
      if (!cell) {
        const [x, y, z] = s.center;
        cell = [cellOrigin(x), cellOrigin(y), cellOrigin(z)];
        cells.set(s.elementId, cell);
      }
      key = `${cell[0]},${cell[1]},${cell[2]}:${key}`;
      if (cell[0] || cell[1] || cell[2]) origin = cell;
    }
    const list = groups.get(key);
    if (list) list.push(s);
    else {
      groups.set(key, [s]);
      if (origin) origins.set(key, origin);
    }
  }
  return { groups, origins, rest };
}

/** One batch per key of `groupMeshSolids`. */
export function batchMeshSolids(
  solids: readonly Solid[],
  keyOf: (s: Solid) => string | null,
  originM?: Vec3Tuple | "auto",
): { readonly batches: readonly MeshBatch[]; readonly rest: readonly Solid[] } {
  const { groups, origins, rest } = groupMeshSolids(solids, keyOf, originM);
  return { batches: [...groups].map(([key, list]) => joinMeshSolids(key, list, origins.get(key))), rest };
}

/** Merge solids of one key (`groupMeshSolids`) into one batch. */
export function joinMeshSolids(key: string, list: Some, origin?: Vec3Tuple): MeshBatch {
  const [first] = list;
  let vertexCount = 0;
  let indexCount = 0;
  for (const s of list) {
    vertexCount += (s.mesh?.positions.length ?? 0) / 3;
    indexCount += s.mesh?.indices.length ?? 0;
  }
  const positions = new Float32Array(vertexCount * 3);
  const indices = new Uint32Array(indexCount);
  const triangleOwner = new Uint32Array(indexCount / 3);
  const [ox, oy, oz] = origin ?? [0, 0, 0] as const;
  const owners: ElementId[] = [];
  const ownerIndex = new Map<ElementId, number>();
  let v = 0;
  let t = 0;
  for (const s of list) {
    const mesh = s.mesh;
    if (!mesh) continue;
    let owner = ownerIndex.get(s.elementId);
    if (owner === undefined) {
      owner = owners.length;
      owners.push(s.elementId);
      ownerIndex.set(s.elementId, owner);
    }
    const [cx, cy, cz] = s.center;
    const dx = cx - ox;
    const dy = cy - oy;
    const dz = cz - oz;
    const p = mesh.positions;
    for (let i = 0; i < p.length; i += 3) {
      const x = p[i], y = p[i + 1], z = p[i + 2];
      if (x === undefined || y === undefined || z === undefined) throw new RangeError("Incomplete mesh vertex");
      positions[v * 3 + i] = x + dx;
      positions[v * 3 + i + 1] = y + dy;
      positions[v * 3 + i + 2] = z + dz;
    }
    const idx = mesh.indices;
    for (let i = 0; i < idx.length; i++) {
      const index = idx[i];
      if (index === undefined) throw new RangeError("Incomplete mesh triangle");
      indices[t * 3 + i] = index + v;
    }
    for (let k = 0; k < idx.length / 3; k++) triangleOwner[t + k] = owner;
    v += p.length / 3;
    t += idx.length / 3;
  }
  return { key, solids: list, group: first.group, ...(first.materialId ? { materialId: first.materialId } : {}), ...(origin ? { originM: origin } : {}), positions, indices, owners, triangleOwner };
}

/** The element a hit on a batch's triangle `faceIndex` belongs to, or null. */
export function batchOwnerAt(batch: Pick<MeshBatch, "owners" | "triangleOwner">, faceIndex: number | null | undefined): ElementId | null {
  if (faceIndex === null || faceIndex === undefined) return null;
  const owner = batch.triangleOwner[faceIndex];
  return owner === undefined ? null : (batch.owners[owner] ?? null);
}
