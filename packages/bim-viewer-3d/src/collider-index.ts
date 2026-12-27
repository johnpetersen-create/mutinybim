import * as THREE from "three";
import { isInstancedMesh, isMesh } from "./scene-objects";
import { SolidBatch } from "./solid-batch";

export const CELL_M = 4;
/** A collider over more cells than this is tested by its bounds on every query instead of being listed in each cell. */
const MAX_CELLS = 4096;
/** Meshes with more triangles than this are split, so a ray near one wall never reads the rest of its storey. */
const SPLIT_TRIANGLES = 96;
/** Cell and chunk keys are whole numbers: 21 bits for each axis, 5 for a chunk's size. */
const AXIS = 2 ** 21;
const MAX_CHUNK_LEVEL = 20;

export const cellKey = (cx: number, cz: number) => (cx + AXIS / 2) * AXIS + (cz + AXIS / 2);

// Only interaction picks need the mesh and triangle that were drawn. Keep the stand-in and its
// world transform intact for motion sweeps, which use its local face normals.
const instanceOwners = new WeakMap<THREE.Object3D, { object: THREE.InstancedMesh | SolidBatch; piece: number }>();
/** The mesh a piece was cut from, and that mesh's number for each of the piece's triangles. */
const pieceOwners = new WeakMap<THREE.Object3D, { object: THREE.Mesh; faces: readonly number[] }>();

export function interactionHit(hit: THREE.Intersection | undefined): THREE.Intersection | undefined {
  if (!hit) return;
  const cut = pieceOwners.get(hit.object);
  const whole = cut ? { ...hit, object: cut.object, faceIndex: cut.faces[hit.faceIndex ?? -1] ?? null } : hit;
  const owner = instanceOwners.get(whole.object);
  if (!owner) return whole;
  const { object, piece } = owner;
  return { ...whole, object, ...(object instanceof SolidBatch ? { batchId: piece } : { instanceId: piece }) };
}

/** What a target from `ColliderSpatialIndex.query` was drawn as: one of many in a draw and its place there, or the mesh itself. */
export function colliderSource(target: THREE.Object3D): { readonly object: THREE.Object3D; readonly piece?: number } {
  return instanceOwners.get(pieceOwners.get(target)?.object ?? target) ?? { object: target };
}

/** One collider's plan bounds. Its raycast target is only made when a walker comes near it. */
class Entry {
  minX = Infinity;
  maxX = -Infinity;
  minZ = Infinity;
  maxZ = -Infinity;
  stamp = 0;
  private targets: readonly THREE.Object3D[] | null = null;

  constructor(
    private readonly source: THREE.Mesh,
    private readonly instance = -1,
    /** Vertex indices of the triangles this chunk holds. Null: the whole mesh. */
    readonly corners: number[] | null = null,
    private readonly material: THREE.Material | THREE.Material[] = source.material,
    /** The mesh's own number for each triangle in `corners`. */
    readonly faces: number[] = [],
  ) {}

  include(x: number, z: number): void {
    if (x < this.minX) this.minX = x;
    if (x > this.maxX) this.maxX = x;
    if (z < this.minZ) this.minZ = z;
    if (z > this.maxZ) this.maxZ = z;
  }

  near(minX: number, maxX: number, minZ: number, maxZ: number): boolean {
    return this.maxX >= minX && this.minX <= maxX && this.maxZ >= minZ && this.minZ <= maxZ;
  }

  /** False once the drawing it stands for is hidden, as a part's still drawing is while the part moves. */
  shown(): boolean {
    const { source, instance } = this;
    if (!source.visible) return false;
    const owner = instanceOwners.get(source);
    if (owner?.object instanceof SolidBatch) return owner.object.visible && owner.object.getVisibleAt(owner.piece);
    if (source instanceof SolidBatch) return source.getVisibleAt(instance);
    if (instance < 0 || !isInstancedMesh(source)) return true;
    // One instance is hidden by shrinking it to nothing.
    const { array } = source.instanceMatrix;
    const at = instance * 16;
    return array[at] !== 0 || array[at + 1] !== 0 || array[at + 2] !== 0;
  }

  colliders(): readonly THREE.Object3D[] {
    return (this.targets ??= this.build());
  }

  private build(): readonly THREE.Object3D[] {
    const { source, instance, corners, faces } = this;
    if (corners) return pieces(source, this.material, corners, faces);
    if (source instanceof SolidBatch) return [standInFor(source, instance)];
    if (instance >= 0 && isInstancedMesh(source)) {
      const world = new THREE.Matrix4();
      source.getMatrixAt(instance, world);
      const collider = standIn(source, source.geometry, source.material, world.premultiply(source.matrixWorld));
      instanceOwners.set(collider, { object: source, piece: instance });
      return [collider];
    }
    return [source];
  }
}

function standIn(source: THREE.Mesh, geometry: THREE.BufferGeometry, material: THREE.Material | THREE.Material[], world: THREE.Matrix4): THREE.Mesh {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.matrixAutoUpdate = false;
  mesh.matrixWorldAutoUpdate = false;
  mesh.matrixWorld.copy(world);
  mesh.layers.mask = source.layers.mask;
  mesh.userData = source.userData;
  return mesh;
}

/** Ranges a mesh raycast checks. A single material covers the draw range.
 * With an array, only the assigned groups inside that range contribute. */
export function forEachColliderRange(mesh: THREE.Mesh, count: number, visit: (first: number, last: number, material: THREE.Material) => void): void {
  const { geometry, material } = mesh;
  const first = Math.max(0, geometry.drawRange.start);
  const last = Math.min(count, first + geometry.drawRange.count);
  if (!Array.isArray(material)) {
    if (material) visit(first, last, material);
    return;
  }
  for (const group of geometry.groups) {
    const assigned = material[group.materialIndex ?? 0];
    const from = Math.max(first, group.start), to = Math.min(last, group.start + group.count);
    if (assigned && from < to) visit(from, to, assigned);
  }
}

/** One piece of a batch as a mesh of its own. */
function standInFor(batch: SolidBatch, piece: number): THREE.Mesh {
  const mesh = standIn(batch, batch.shapeOf(piece), batch.material, batch.worldOf(piece, new THREE.Matrix4()));
  instanceOwners.set(mesh, { object: batch, piece });
  return mesh;
}

/**
 * These triangles in lots of `SPLIT_TRIANGLES` at most, each with bounds of its own, or three would test the whole
 * mesh's. A machine has thousands of them in one plan cell, and a ray at knee height needs few. They read the mesh's own vertices.
 * `faces` is the mesh's own number for each triangle.
 */
function pieces(source: THREE.Mesh, material: THREE.Material | THREE.Material[], corners: readonly number[], faces: readonly number[]): THREE.Mesh[] {
  const position = source.geometry.getAttribute("position");
  const out: THREE.Mesh[] = [];
  const point = new THREE.Vector3(), size = new THREE.Vector3();
  /** `lot` holds places in `faces`. */
  const halve = (lot: readonly number[]) => {
    const own = lot.flatMap((at) => corners.slice(3 * at, 3 * at + 3));
    const box = new THREE.Box3();
    for (const corner of own) box.expandByPoint(point.fromBufferAttribute(position, corner));
    if (lot.length > SPLIT_TRIANGLES) {
      box.getSize(size);
      const axis = size.x >= size.y && size.x >= size.z ? 0 : size.y >= size.z ? 1 : 2;
      const middle = (at: number) => [0, 1, 2].reduce((sum, i) => sum + position.getComponent(corners[3 * at + i] ?? 0, axis), 0);
      const order = lot.map((at) => ({ at, middle: middle(at) })).sort((a, b) => a.middle - b.middle).map(({ at }) => at);
      halve(order.slice(0, order.length >> 1));
      halve(order.slice(order.length >> 1));
      return;
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", position);
    geometry.setIndex(own);
    geometry.boundingBox = box;
    geometry.boundingSphere = box.getBoundingSphere(new THREE.Sphere());
    const piece = standIn(source, geometry, material, source.matrixWorld);
    pieceOwners.set(piece, { object: source, faces: lot.map((at) => faces[at] ?? -1) });
    out.push(piece);
  };
  halve(faces.map((_, at) => at));
  return out;
}

/** Triangles of one mesh grouped by plan cell. A bigger triangle goes in a bigger cell, so every chunk stays near its triangles. */
function split(mesh: THREE.Mesh): Entry[] {
  const { geometry, matrixWorld } = mesh;
  const position = geometry.getAttribute("position");
  const index = geometry.getIndex();
  const x = new Float64Array(position.count);
  const z = new Float64Array(position.count);
  // Plan coordinates only: a storey can hold a million vertices, and this runs again after each edit.
  const [m0 = 1, , m2 = 0, , m4 = 0, , m6 = 0, , m8 = 0, , m10 = 1, , m12 = 0, , m14 = 0] = matrixWorld.elements;
  for (let i = 0; i < position.count; i++) {
    const px = position.getX(i);
    const py = position.getY(i);
    const pz = position.getZ(i);
    x[i] = m0 * px + m4 * py + m8 * pz + m12;
    z[i] = m2 * px + m6 * py + m10 * pz + m14;
  }
  const out: Entry[] = [];
  forEachColliderRange(mesh, index?.count ?? position.count, (from, to, material) => {
    const chunks = new Map<number, Entry>();
    for (let i = from; i + 2 < to; i += 3) {
      const a = index ? index.getX(i) : i;
      const b = index ? index.getX(i + 1) : i + 1;
      const c = index ? index.getX(i + 2) : i + 2;
      const ax = x[a] ?? NaN, bx = x[b] ?? NaN, cx = x[c] ?? NaN;
      const az = z[a] ?? NaN, bz = z[b] ?? NaN, cz = z[c] ?? NaN;
      const minX = Math.min(ax, bx, cx), maxX = Math.max(ax, bx, cx);
      const minZ = Math.min(az, bz, cz), maxZ = Math.max(az, bz, cz);
      const extent = Math.max(maxX - minX, maxZ - minZ);
      if (!Number.isFinite(extent) || !Number.isFinite(minX + minZ)) continue;
      const level = extent <= CELL_M ? 0 : Math.min(MAX_CHUNK_LEVEL, Math.ceil(Math.log2(extent / CELL_M)));
      const size = CELL_M * 2 ** level;
      const key = cellKey(Math.floor((minX + maxX) / 2 / size), Math.floor((minZ + maxZ) / 2 / size)) * 32 + level;
      let chunk = chunks.get(key);
      if (!chunk) {
        chunk = new Entry(mesh, -1, [], material);
        chunks.set(key, chunk);
        out.push(chunk);
      }
      chunk.corners?.push(a, b, c);
      chunk.faces.push(Math.floor(i / 3));
      chunk.include(minX, minZ);
      chunk.include(maxX, maxZ);
    }
  });
  return out;
}

function splits(mesh: THREE.Mesh): boolean {
  const { geometry } = mesh;
  const position = geometry.getAttribute("position");
  if (!position || (geometry.getIndex()?.count ?? position.count) <= SPLIT_TRIANGLES * 3) return false;
  // Deformed or specially picked meshes know their own shape. Leave them whole.
  return mesh.raycast === THREE.Mesh.prototype.raycast && !(mesh instanceof THREE.SkinnedMesh) && !geometry.morphAttributes.position?.length;
}

interface MoverPieces {
  readonly of: THREE.BufferGeometry;
  readonly position: THREE.BufferAttribute | THREE.InterleavedBufferAttribute;
  readonly positionVersion: number;
  readonly index: THREE.BufferAttribute | null;
  readonly indexVersion: number | undefined;
  readonly start: number;
  readonly count: number;
  readonly pieces: readonly THREE.Mesh[];
}

/**
 * Plan (XZ) hash of what a walker can touch: walls, slabs, stairs and site.
 * Built when a walk starts or the drawn model changes, so each frame reads
 * only the triangles around the walker, whatever the building's size. The
 * viewer merges a storey's walls into one mesh and repeats boxes as
 * instances, so the unit here is a chunk of a mesh or one instance.
 */
export class ColliderSpatialIndex {
  private readonly cells = new Map<number, Entry[]>();
  private wide: Entry[] = [];
  private stamp = 0;
  private meshCount = 0;
  /** How many times this index has been built. */
  builds = 0;
  /** Meshes that move between rebuilds. Few: the parts someone has used in this walk. */
  private movers: readonly THREE.Mesh[] = [];
  /** What stands in for a mover of many triangles. It goes wherever the mover goes. */
  private readonly moverPieces = new WeakMap<THREE.Mesh, MoverPieces>();
  private readonly sphere = new THREE.Sphere();

  /** Test these where they are now, on every query. Keep their `matrixWorld` current. They outlive `rebuild`. */
  setMovers(movers: readonly THREE.Mesh[]): void {
    this.movers = movers;
  }

  clear(): void {
    this.cells.clear();
    this.wide = [];
    this.meshCount = 0;
  }

  /** Meshes and instances indexed, and movers. */
  size(): number {
    return this.meshCount + this.movers.length;
  }

  private moverPiecesOf(mover: THREE.Mesh): readonly THREE.Object3D[] {
    const { geometry, material } = mover;
    // A mesh of several materials draws by its groups. Few machines have one, so it is read whole.
    if (Array.isArray(material) || !splits(mover)) return [mover];
    // Movers outlive a rebuild. The same geometry can draw a different range or have new vertices or indices.
    const { start, count } = geometry.drawRange;
    const position = geometry.getAttribute("position");
    const positionVersion = "data" in position ? position.data.version : position.version;
    const index = geometry.getIndex();
    const indexVersion = index?.version;
    let held = this.moverPieces.get(mover);
    if (held?.of !== geometry || held.start !== start || held.count !== count ||
        held.position !== position || held.positionVersion !== positionVersion || held.index !== index || held.indexVersion !== indexVersion) {
      const from = Math.max(0, start), to = Math.min(index?.count ?? position.count, from + count);
      const corners = Array.from({ length: 3 * Math.floor((to - from) / 3) }, (_, i) => index?.getX(from + i) ?? from + i);
      const faces = Array.from({ length: corners.length / 3 }, (_, i) => Math.floor(from / 3) + i);
      const targets = corners.length ? pieces(mover, material, corners, faces) : [];
      held = { of: geometry, position, positionVersion, index, indexVersion, start, count, pieces: targets };
      this.moverPieces.set(mover, held);
    }
    // All pieces share these properties. Switching sides or layers doesn't require sorting the triangles again.
    const first = held.pieces[0];
    if (first && (first.matrixWorld !== mover.matrixWorld || first.material !== material || first.layers.mask !== mover.layers.mask || first.userData !== mover.userData)) {
      for (const mesh of held.pieces) {
        mesh.matrixWorld = mover.matrixWorld;
        mesh.material = material;
        mesh.layers.mask = mover.layers.mask;
        mesh.userData = mover.userData;
      }
    }
    return held.pieces;
  }

  private insert(entry: Entry): boolean {
    const { minX, maxX, minZ, maxZ } = entry;
    if (!Number.isFinite(minX) || !Number.isFinite(maxX) || !Number.isFinite(minZ) || !Number.isFinite(maxZ)) return false;
    if (maxX - minX < 1e-4 && maxZ - minZ < 1e-4) return false;
    const cx0 = Math.floor(minX / CELL_M);
    const cx1 = Math.floor(maxX / CELL_M);
    const cz0 = Math.floor(minZ / CELL_M);
    const cz1 = Math.floor(maxZ / CELL_M);
    if ((cx1 - cx0 + 1) * (cz1 - cz0 + 1) > MAX_CELLS) {
      this.wide.push(entry);
      return true;
    }
    for (let cx = cx0; cx <= cx1; cx++) {
      for (let cz = cz0; cz <= cz1; cz++) {
        const key = cellKey(cx, cz);
        const bucket = this.cells.get(key);
        if (bucket) bucket.push(entry);
        else this.cells.set(key, [entry]);
      }
    }
    return true;
  }

  rebuild(roots: readonly THREE.Object3D[]): void {
    this.clear();
    this.builds++;
    const box = new THREE.Box3();
    const pieceBox = new THREE.Box3();
    const instance = new THREE.Matrix4();
    const whole = (mesh: THREE.Mesh, at: number, bounds: THREE.Box3, world: THREE.Matrix4) => {
      box.copy(bounds).applyMatrix4(world);
      const entry = new Entry(mesh, at);
      entry.include(box.min.x, box.min.z);
      entry.include(box.max.x, box.max.z);
      if (this.insert(entry)) this.meshCount++;
    };
    const visit = (obj: THREE.Object3D) => {
      if (!obj.visible || obj.userData?.nonPickable === true) return;
      if (isMesh(obj) && obj.geometry) {
        if (obj instanceof SolidBatch) {
          obj.solids.forEach((_, piece) => {
            const id = obj.getGeometryIdAt(piece);
            const long = obj.getGeometryRangeAt(id).count > SPLIT_TRIANGLES * 3;
            if (!long) {
              const bounds = obj.getBoundingBoxAt(id, pieceBox);
              if (bounds) whole(obj, piece, bounds, obj.worldOf(piece, instance));
              return;
            }
            let added = false;
            for (const chunk of split(standInFor(obj, piece))) added = this.insert(chunk) || added;
            if (added) this.meshCount++;
          });
          return;
        }
        if (!obj.geometry.boundingBox) obj.geometry.computeBoundingBox();
        const bounds = obj.geometry.boundingBox;
        if (!bounds) return;
        if (isInstancedMesh(obj)) {
          for (let i = 0; i < obj.count; i++) {
            obj.getMatrixAt(i, instance);
            whole(obj, i, bounds, instance.premultiply(obj.matrixWorld));
          }
        } else if (splits(obj)) {
          let added = false;
          for (const chunk of split(obj)) added = this.insert(chunk) || added;
          if (added) this.meshCount++;
        } else {
          whole(obj, -1, bounds, obj.matrixWorld);
        }
      }
      for (const child of obj.children) visit(child);
    };
    for (const root of roots) {
      root.updateMatrixWorld(true);
      visit(root);
    }
  }

  /** Raycast targets whose plan bounds come within `radius` of a point, each once. A target can stand in for part of a mesh, so read `userData`, never identity. */
  query(x: number, z: number, radius: number, out: THREE.Object3D[] = []): THREE.Object3D[] {
    return this.collect(x, z, radius, out, false);
  }

  /** `query` for a ray that reads only what it hits: a mover of many triangles comes in pieces too, where `query` gives the mover itself. */
  forRays(x: number, z: number, radius: number): THREE.Object3D[] {
    return this.collect(x, z, radius, [], true);
  }

  private collect(x: number, z: number, radius: number, out: THREE.Object3D[], inPieces: boolean): THREE.Object3D[] {
    out.length = 0;
    for (const mover of this.movers) {
      if (!mover.geometry.boundingSphere) mover.geometry.computeBoundingSphere();
      const bounds = mover.geometry.boundingSphere;
      if (!bounds) continue;
      const { center, radius: r } = this.sphere.copy(bounds).applyMatrix4(mover.matrixWorld);
      if (Math.abs(center.x - x) <= radius + r && Math.abs(center.z - z) <= radius + r) out.push(...(inPieces ? this.moverPiecesOf(mover) : [mover]));
    }
    if (this.meshCount === 0) return out;
    const minX = x - radius;
    const maxX = x + radius;
    const minZ = z - radius;
    const maxZ = z + radius;
    const mark = ++this.stamp;
    for (const entry of this.wide) if (entry.shown() && entry.near(minX, maxX, minZ, maxZ)) out.push(...entry.colliders());
    for (let cx = Math.floor(minX / CELL_M); cx <= Math.floor(maxX / CELL_M); cx++) {
      for (let cz = Math.floor(minZ / CELL_M); cz <= Math.floor(maxZ / CELL_M); cz++) {
        for (const entry of this.cells.get(cellKey(cx, cz)) ?? []) {
          if (entry.stamp === mark) continue;
          entry.stamp = mark;
          if (entry.shown() && entry.near(minX, maxX, minZ, maxZ)) out.push(...entry.colliders());
        }
      }
    }
    return out;
  }
}
