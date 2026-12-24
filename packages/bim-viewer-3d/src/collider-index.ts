import * as THREE from "three";
import { isInstancedMesh, isMesh } from "./scene-objects";

const CELL_M = 4;
/** A collider over more cells than this is tested by its bounds on every query instead of being listed in each cell. */
const MAX_CELLS = 4096;
/** Meshes with more triangles than this are split, so a ray near one wall never reads the rest of its storey. */
const SPLIT_TRIANGLES = 96;
/** Cell and chunk keys are whole numbers: 21 bits for each axis, 5 for a chunk's size. */
const AXIS = 2 ** 21;
const MAX_CHUNK_LEVEL = 20;

const cellKey = (cx: number, cz: number) => (cx + AXIS / 2) * AXIS + (cz + AXIS / 2);

// Only interaction picks need an instance's owner. Keep the stand-in and its
// world transform intact for motion sweeps, which use its local face normals.
const instanceOwners = new WeakMap<THREE.Object3D, { object: THREE.InstancedMesh; instanceId: number }>();

export function interactionHit(hit: THREE.Intersection | undefined): THREE.Intersection | undefined {
  if (!hit) return;
  const owner = instanceOwners.get(hit.object);
  return owner ? { ...hit, ...owner } : hit;
}

/** What a target from `ColliderSpatialIndex.query` was drawn as: the instanced mesh and its slot, or the mesh itself. */
export function colliderSource(target: THREE.Object3D): { readonly object: THREE.Object3D; readonly instanceId?: number } {
  return instanceOwners.get(target) ?? { object: target };
}

/** One collider's plan bounds. Its raycast target is only made when a walker comes near it. */
class Entry {
  minX = Infinity;
  maxX = -Infinity;
  minZ = Infinity;
  maxZ = -Infinity;
  stamp = 0;
  private target: THREE.Object3D | null = null;

  constructor(
    private readonly source: THREE.Mesh,
    private readonly instance = -1,
    /** Vertex indices of the triangles this chunk holds. Null: the whole mesh. */
    readonly corners: number[] | null = null,
    private readonly material: THREE.Material | THREE.Material[] = source.material,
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
    if (instance < 0 || !isInstancedMesh(source)) return true;
    // One instance is hidden by shrinking it to nothing.
    const { array } = source.instanceMatrix;
    const at = instance * 16;
    return array[at] !== 0 || array[at + 1] !== 0 || array[at + 2] !== 0;
  }

  collider(): THREE.Object3D {
    return (this.target ??= this.build());
  }

  private build(): THREE.Object3D {
    const { source, instance, corners } = this;
    if (corners) {
      // The chunk reads the mesh's own vertices. Its bounds must be its own, or three would test the whole storey's.
      const position = source.geometry.getAttribute("position");
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", position);
      geometry.setIndex(corners);
      const box = new THREE.Box3();
      const point = new THREE.Vector3();
      for (const corner of corners) box.expandByPoint(point.fromBufferAttribute(position, corner));
      geometry.boundingBox = box;
      geometry.boundingSphere = box.getBoundingSphere(new THREE.Sphere());
      return standIn(source, geometry, this.material, source.matrixWorld);
    }
    if (instance >= 0 && isInstancedMesh(source)) {
      const world = new THREE.Matrix4();
      source.getMatrixAt(instance, world);
      const collider = standIn(source, source.geometry, source.material, world.premultiply(source.matrixWorld));
      instanceOwners.set(collider, { object: source, instanceId: instance });
      return collider;
    }
    return source;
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

/** Triangles of one mesh grouped by plan cell. A bigger triangle goes in a bigger cell, so every chunk stays near its triangles. */
function split(mesh: THREE.Mesh): Entry[] {
  const { geometry, matrixWorld } = mesh;
  const position = geometry.getAttribute("position");
  const index = geometry.getIndex();
  const count = index?.count ?? position.count;
  const first = Math.max(0, geometry.drawRange.start);
  const last = Math.min(count, first + geometry.drawRange.count);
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
  const materials = mesh.material;
  // As three draws it: with several materials, only the triangles in a group exist.
  const groups = Array.isArray(materials)
    ? geometry.groups.map((g) => ({ from: Math.max(first, g.start), to: Math.min(last, g.start + g.count), material: materials[g.materialIndex ?? 0] }))
    : [{ from: first, to: last, material: materials }];
  for (const { from, to, material } of groups) {
    if (!material) continue;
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
      chunk.include(minX, minZ);
      chunk.include(maxX, maxZ);
    }
  }
  return out;
}

function splits(mesh: THREE.Mesh): boolean {
  const { geometry } = mesh;
  const position = geometry.getAttribute("position");
  if (!position || (geometry.getIndex()?.count ?? position.count) <= SPLIT_TRIANGLES * 3) return false;
  // Deformed or specially picked meshes know their own shape. Leave them whole.
  return mesh.raycast === THREE.Mesh.prototype.raycast && !(mesh instanceof THREE.SkinnedMesh) && !geometry.morphAttributes.position?.length;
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
    out.length = 0;
    for (const mover of this.movers) {
      if (!mover.geometry.boundingSphere) mover.geometry.computeBoundingSphere();
      const bounds = mover.geometry.boundingSphere;
      if (!bounds) continue;
      const { center, radius: r } = this.sphere.copy(bounds).applyMatrix4(mover.matrixWorld);
      if (Math.abs(center.x - x) <= radius + r && Math.abs(center.z - z) <= radius + r) out.push(mover);
    }
    if (this.meshCount === 0) return out;
    const minX = x - radius;
    const maxX = x + radius;
    const minZ = z - radius;
    const maxZ = z + radius;
    const mark = ++this.stamp;
    for (const entry of this.wide) if (entry.shown() && entry.near(minX, maxX, minZ, maxZ)) out.push(entry.collider());
    for (let cx = Math.floor(minX / CELL_M); cx <= Math.floor(maxX / CELL_M); cx++) {
      for (let cz = Math.floor(minZ / CELL_M); cz <= Math.floor(maxZ / CELL_M); cz++) {
        for (const entry of this.cells.get(cellKey(cx, cz)) ?? []) {
          if (entry.stamp === mark) continue;
          entry.stamp = mark;
          if (entry.shown() && entry.near(minX, maxX, minZ, maxZ)) out.push(entry.collider());
        }
      }
    }
    return out;
  }
}
