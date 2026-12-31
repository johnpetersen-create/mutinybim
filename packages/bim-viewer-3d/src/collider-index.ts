import * as THREE from "three";
import { readWhole } from "./hide-triangles";
import { geometryRevision, isInstancedMesh, isMesh, type GeometryRevision } from "./scene-objects";
import { SolidBatch } from "./solid-batch";
import { StandIn } from "./waiting-draws";

export const CELL_M = 4;
/** A collider over more cells than this is tested by its bounds on every query instead of being listed in each cell. */
const MAX_CELLS = 4096;
/** The same for one that is still closed. Fewer: it is listed only until a query or spare time opens it. */
const MAX_CLOSED_CELLS = 64;
/** Meshes with more triangles than this are split, so a ray near one wall never reads the rest of its storey. */
const SPLIT_TRIANGLES = 96;
/** A large mesh is opened this many triangles at a time, which takes about a millisecond. */
const BUNDLE_TRIANGLES = 2048;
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

/** The plan bounds of something that can be touched. */
abstract class Bounds {
  minX = Infinity;
  maxX = -Infinity;
  minZ = Infinity;
  maxZ = -Infinity;
  stamp = 0;

  include(x: number, z: number): void {
    if (x < this.minX) this.minX = x;
    if (x > this.maxX) this.maxX = x;
    if (z < this.minZ) this.minZ = z;
    if (z > this.maxZ) this.maxZ = z;
  }

  near(minX: number, maxX: number, minZ: number, maxZ: number): boolean {
    return this.maxX >= minX && this.minX <= maxX && this.maxZ >= minZ && this.minZ <= maxZ;
  }

  away(x: number, z: number): number {
    return Math.max(this.minX - x, x - this.maxX, 0) + Math.max(this.minZ - z, z - this.maxZ, 0);
  }

  /** False once the drawing it stands for is hidden, as a part's still drawing is while the part moves. */
  abstract shown(): boolean;
}

/** One collider. Its raycast target is only made when a walker comes near it. */
class Entry extends Bounds {
  private targets: readonly THREE.Object3D[] | null = null;

  constructor(
    private readonly source: THREE.Mesh,
    private readonly instance = -1,
    /** Vertex indices of the triangles this chunk holds. Null: the whole mesh. */
    readonly corners: number[] | null = null,
    private readonly material: THREE.Material | THREE.Material[] = source.material,
    /** The mesh's own number for each triangle in `corners`. */
    readonly faces: number[] = [],
  ) {
    super();
  }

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

  /** What it was drawn as, without making a target. */
  drawnAs(): ReturnType<typeof colliderSource> {
    return this.source instanceof SolidBatch || this.instance >= 0 ? { object: this.source, piece: this.instance } : colliderSource(this.source);
  }

  colliders(): readonly THREE.Object3D[] {
    return (this.targets ??= this.build());
  }

  /** Read its mesh with nothing out of it. */
  whole<T>(read: () => T): T {
    return readWhole(this.source.geometry.getIndex(), read);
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
      return wholeTargets(collider);
    }
    return wholeTargets(source);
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
    const assigned = group.materialIndex === undefined ? undefined : material[group.materialIndex];
    const from = Math.max(first, group.start), to = Math.min(last, group.start + group.count);
    if (assigned && from < to) visit(from, to, assigned);
  }
}

/** Three draws only groups with a material, but Mesh.raycast reads every group's
 * material.side. A linked tile can have an unassigned group. Keep intact meshes
 * whole and use the same drawn ranges as a split storey for incomplete ones. */
function wholeTargets(mesh: THREE.Mesh): THREE.Mesh[] {
  const { geometry, material } = mesh;
  if (!Array.isArray(material) || mesh.raycast !== THREE.Mesh.prototype.raycast ||
      geometry.morphAttributes.position?.length ||
      !geometry.groups.some(({ materialIndex }) => materialIndex === undefined || !material[materialIndex])) return [mesh];
  const index = geometry.getIndex();
  const targets: THREE.Mesh[] = [];
  forEachColliderRange(mesh, index?.count ?? geometry.getAttribute("position").count, (first, last, assigned) => {
    const count = Math.floor((last - first) / 3);
    if (!count) return;
    const corners = Array.from({ length: count * 3 }, (_, i) => index?.getX(first + i) ?? first + i);
    const faces = Array.from({ length: count }, (_, i) => Math.floor(first / 3) + i);
    for (const piece of pieces(mesh, assigned, corners, faces)) targets.push(piece);
  });
  return targets;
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
  // Read once: a lot is halved again and again. Each triangle's least and greatest x, y and z, and three times its middle.
  const least = new Float64Array(3 * faces.length).fill(Infinity), most = new Float64Array(3 * faces.length).fill(-Infinity), middle = new Float64Array(3 * faces.length);
  for (let i = 0; i < corners.length; i++) {
    point.fromBufferAttribute(position, corners[i] ?? 0);
    for (let axis = 0; axis < 3; axis++) {
      const to = 3 * Math.floor(i / 3) + axis, value = point.getComponent(axis);
      if (value < (least[to] ?? 0)) least[to] = value;
      if (value > (most[to] ?? 0)) most[to] = value;
      middle[to] = (middle[to] ?? 0) + value;
    }
  }
  /** `lot` holds places in `faces`. */
  const halve = (lot: Uint32Array) => {
    const box = new THREE.Box3();
    const { min, max } = box;
    for (const at of lot) {
      min.set(Math.min(min.x, least[3 * at] ?? 0), Math.min(min.y, least[3 * at + 1] ?? 0), Math.min(min.z, least[3 * at + 2] ?? 0));
      max.set(Math.max(max.x, most[3 * at] ?? 0), Math.max(max.y, most[3 * at + 1] ?? 0), Math.max(max.z, most[3 * at + 2] ?? 0));
    }
    if (lot.length > SPLIT_TRIANGLES) {
      box.getSize(size);
      const axis = size.x >= size.y && size.x >= size.z ? 0 : size.y >= size.z ? 1 : 2;
      lot.sort((a, b) => (middle[3 * a + axis] ?? 0) - (middle[3 * b + axis] ?? 0));
      halve(lot.subarray(0, lot.length >> 1));
      halve(lot.subarray(lot.length >> 1));
      return;
    }
    const own = new Uint32Array(3 * lot.length);
    lot.forEach((at, i) => { for (let k = 0; k < 3; k++) own[3 * i + k] = corners[3 * at + k] ?? 0; });
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", position);
    geometry.setIndex(new THREE.BufferAttribute(own, 1));
    geometry.boundingBox = box;
    geometry.boundingSphere = box.getBoundingSphere(new THREE.Sphere());
    const piece = standIn(source, geometry, material, source.matrixWorld);
    pieceOwners.set(piece, { object: source, faces: Array.from(lot, (at) => faces[at] ?? -1) });
    out.push(piece);
  };
  halve(Uint32Array.from(faces, (_, at) => at));
  return out;
}

/** What is in a `Bundle`: smaller bundles, chunks, or a drawing that wasn't made before. */
type Inside = { readonly bundles: readonly Bundle[] } | { readonly chunks: readonly Entry[] } | { readonly drawn: THREE.Object3D };

/**
 * Triangles nobody has been near yet: a drawing that isn't made, a whole mesh,
 * or a run of it. Its bounds hold all of them, so a query knows when it must
 * look inside. It is read whole: what is out of the picture for a while is back
 * long before the next rebuild.
 */
class Bundle extends Bounds {
  private inside: (() => Inside) | null;

  /** `drawn` is how it was drawn, null for what isn't yet. */
  constructor(private readonly drawn: Entry | null, inside: () => Inside) {
    super();
    this.inside = drawn ? () => drawn.whole(inside) : inside;
  }

  shown(): boolean {
    return this.drawn?.shown() ?? true;
  }

  get opened(): boolean {
    return this.inside === null;
  }

  /** What is in it, the first time. It then lets go of the work to open it. */
  open(): Inside | null {
    const { inside } = this;
    this.inside = null;
    return inside?.() ?? null;
  }
}

/** Colliders listed by plan cell, so a query reads those around it and not the building's. */
class PlanCells<T extends Bounds> {
  private readonly cells = new Map<number, T[]>();
  private wide: T[] = [];

  /** One over more than `most` cells is looked at by every query. */
  constructor(private readonly most: number) {}

  clear(): void {
    this.cells.clear();
    this.wide = [];
  }

  insert(entry: T): void {
    const cx0 = Math.floor(entry.minX / CELL_M), cx1 = Math.floor(entry.maxX / CELL_M);
    const cz0 = Math.floor(entry.minZ / CELL_M), cz1 = Math.floor(entry.maxZ / CELL_M);
    if ((cx1 - cx0 + 1) * (cz1 - cz0 + 1) > this.most) {
      this.wide.push(entry);
      return;
    }
    for (let cx = cx0; cx <= cx1; cx++) for (let cz = cz0; cz <= cz1; cz++) {
      const key = cellKey(cx, cz);
      const bucket = this.cells.get(key);
      if (bucket) bucket.push(entry);
      else this.cells.set(key, [entry]);
    }
  }

  /** Every one that shows and reaches into these bounds, once for each `mark`. `found` inserts nothing here. */
  within(minX: number, maxX: number, minZ: number, maxZ: number, mark: number, found: (entry: T) => void): void {
    const look = (entry: T) => {
      if (entry.stamp === mark) return;
      entry.stamp = mark;
      if (entry.shown() && entry.near(minX, maxX, minZ, maxZ)) found(entry);
    };
    this.wide.forEach(look);
    for (let cx = Math.floor(minX / CELL_M); cx <= Math.floor(maxX / CELL_M); cx++) {
      for (let cz = Math.floor(minZ / CELL_M); cz <= Math.floor(maxZ / CELL_M); cz++) this.cells.get(cellKey(cx, cz))?.forEach(look);
    }
  }

  /** Drop the wide ones that `gone` names. Those in cells cost only who comes by. */
  forgetWide(gone: (entry: T) => boolean): void {
    this.wide = this.wide.filter((entry) => !gone(entry));
  }
}

/** Closed bundles, nearest to a point first (a binary heap). Taking or adding one of n costs log n. */
class NearestFirst {
  private heap: { readonly bundle: Bundle; readonly away: number }[] = [];
  private x = 0;
  private z = 0;

  clear(): void {
    this.heap = [];
  }

  /** Count from this point. The order is made again only when it is some way from the last one. */
  from(x: number, z: number): void {
    if (Math.abs(x - this.x) + Math.abs(z - this.z) <= CELL_M) return;
    this.x = x;
    this.z = z;
    this.heap = this.heap.flatMap(({ bundle }) => (bundle.opened ? [] : [{ bundle, away: bundle.away(x, z) }]));
    for (let i = (this.heap.length >> 1) - 1; i >= 0; i--) this.sink(i);
  }

  add(bundle: Bundle): void {
    let at = this.heap.push({ bundle, away: bundle.away(this.x, this.z) }) - 1;
    while (at > 0 && this.away(at) < this.away((at - 1) >> 1)) at = this.swap(at, (at - 1) >> 1);
  }

  /** The nearest that is still closed, if any. It stays until it is opened. */
  first(): Bundle | null {
    for (;;) {
      const first = this.heap[0];
      if (!first || !first.bundle.opened) return first?.bundle ?? null;
      const last = this.heap.pop();
      if (!last || last === first) continue;
      this.heap[0] = last;
      this.sink(0);
    }
  }

  private away(at: number): number {
    return this.heap[at]?.away ?? Infinity;
  }

  private swap(from: number, to: number): number {
    const a = this.heap[from], b = this.heap[to];
    if (a && b) [this.heap[from], this.heap[to]] = [b, a];
    return to;
  }

  private sink(from: number): void {
    for (let at = from; ;) {
      const left = 2 * at + 1;
      const next = this.away(left + 1) < this.away(left) ? left + 1 : left;
      if (this.away(next) >= this.away(at)) return;
      at = this.swap(at, next);
    }
  }
}

interface RunBounds {
  readonly from: number;
  readonly to: number;
  readonly minX: number;
  readonly minZ: number;
  readonly maxX: number;
  readonly maxZ: number;
}

// Three keeps a geometry's box and sphere across position edits. Refresh them
// before the outer query can reject a moved floor, even when switching between
// the camera's floor probe and Walk's own index. Index-only edits keep both.
const boundedAt = new WeakMap<THREE.BufferGeometry, GeometryRevision>();

function collisionBounds(geometry: THREE.BufferGeometry): THREE.Box3 | null {
  if (!geometry.hasAttribute("position")) return null;
  const revision = geometryRevision(geometry);
  const previous = boundedAt.get(geometry);
  if (previous !== revision) {
    // Three doesn't tag precomputed bounds with the position version. Even
    // before the first Walk, a buffer marked for upload may have moved.
    const { position, positionVersion } = revision;
    const moved = previous
      ? previous.position !== position || previous.positionVersion !== positionVersion
      : positionVersion > 0;
    if (moved) {
      geometry.boundingSphere = null;
      // Scan packed xyz once without opening any triangle runs. Delegate
      // transformed attribute formats and morph targets to Three.
      if (geometry.boundingBox && position instanceof THREE.BufferAttribute &&
          position.itemSize === 3 && !position.normalized && position.array instanceof Float32Array &&
          !geometry.morphAttributes.position?.length) {
        geometry.boundingBox.setFromArray(position.array);
      } else {
        geometry.computeBoundingBox();
      }
    }
    boundedAt.set(geometry, revision);
  }
  if (!geometry.boundingBox) geometry.computeBoundingBox();
  return geometry.boundingBox;
}

/** Only the last placement and one plan rectangle per run. No vertices, materials or targets. */
type RunCache = WeakMap<GeometryRevision, { world: THREE.Matrix4; bounds: RunBounds[] }>;

/** A mesh of many triangles in runs of `BUNDLE_TRIANGLES`. */
function runsOf(mesh: THREE.Mesh, drawn: Entry, cache: RunCache): Bundle[] {
  const { geometry, matrixWorld } = mesh;
  const position = geometry.getAttribute("position");
  const index = geometry.getIndex();
  const revision = geometryRevision(geometry);
  const previous = cache.get(revision);
  const reuse = previous?.world.equals(matrixWorld);
  const held = reuse ? previous : revision.count > 3 * BUNDLE_TRIANGLES ? { world: matrixWorld.clone(), bounds: new Array<RunBounds>() } : null;
  if (held && !reuse) cache.set(revision, held);
  // Project just the corners needed now. A first read of an indexed storey
  // can see the same vertex many times. Transform it once on that pass.
  // The index releases these arrays after opening the runs or on stop.
  const all = !reuse && index && position.count < revision.count
    ? { x: new Float64Array(position.count), z: new Float64Array(position.count) }
    : null;
  const point = { x: 0, z: 0 };
  const [m0 = 1, , m2 = 0, , m4 = 0, , m6 = 0, , m8 = 0, , m10 = 1, , m12 = 0, , m14 = 0] = matrixWorld.elements;
  const project = (i: number) => {
    const px = position.getX(i);
    const py = position.getY(i);
    const pz = position.getZ(i);
    point.x = m0 * px + m4 * py + m8 * pz + m12;
    point.z = m2 * px + m6 * py + m10 * pz + m14;
    return point;
  };
  if (all) {
    for (let i = 0; i < position.count; i++) {
      const { x, z } = project(i);
      all.x[i] = x;
      all.z[i] = z;
    }
  }
  const at = all ? (i: number) => {
    point.x = all.x[i] ?? NaN;
    point.z = all.z[i] ?? NaN;
    return point;
  } : project;
  const corner = (i: number) => (index ? index.getX(i) : i);
  const out: Bundle[] = [];
  let slot = 0;
  forEachColliderRange(mesh, index?.count ?? position.count, (first, last, material) => {
    for (let from = first; from + 2 < last; from += 3 * BUNDLE_TRIANGLES) {
      const to = Math.min(last, from + 3 * BUNDLE_TRIANGLES);
      const run: Bundle = new Bundle(drawn, () => ({ chunks: chunksOf(mesh, material, at, corner, from, to, run) }));
      // Groups can change without a vertex or index edit. Use the actual drawn range and current material.
      const saved = held?.bounds[slot];
      if (saved && saved.from === from && saved.to === to) {
        run.minX = saved.minX;
        run.minZ = saved.minZ;
        run.maxX = saved.maxX;
        run.maxZ = saved.maxZ;
      } else {
        for (let i = from; i < to; i++) {
          const j = corner(i);
          if (all) run.include(all.x[j] ?? NaN, all.z[j] ?? NaN);
          else {
            const { x, z } = project(j);
            run.include(x, z);
          }
        }
        if (held) held.bounds[slot] = { from, to, minX: run.minX, minZ: run.minZ, maxX: run.maxX, maxZ: run.maxZ };
      }
      slot++;
      // Without one place that is a number, nothing in it can be touched.
      if (run.minX <= run.maxX && run.minZ <= run.maxZ) out.push(run);
    }
  });
  if (held) held.bounds.length = slot;
  return out;
}

/** Some triangles of one mesh grouped by plan cell. A bigger triangle goes in a bigger cell, so every chunk stays near its triangles. */
function chunksOf(mesh: THREE.Mesh, material: THREE.Material, project: (i: number) => { x: number; z: number }, corner: (i: number) => number, from: number, to: number, bounds: Bounds): Entry[] {
  // For dense detail, using a whole four-metre cell makes the first footstep
  // sort and build ray targets for nearly the whole mesh. Use smaller buckets
  // within a run, keeping the original broad-phase grid and exact bounds.
  const span = Math.max(bounds.maxX - bounds.minX, bounds.maxZ - bounds.minZ);
  const cell = span <= 2 * CELL_M && to - from >= SPLIT_TRIANGLES * 3 ? Math.max(0.5, span / 8) : CELL_M;
  const chunks = new Map<number, Entry>();
  for (let i = from; i + 2 < to; i += 3) {
    const a = corner(i), b = corner(i + 1), c = corner(i + 2);
    const { x: ax, z: az } = project(a);
    const { x: bx, z: bz } = project(b);
    const { x: cx, z: cz } = project(c);
    const minX = Math.min(ax, bx, cx), maxX = Math.max(ax, bx, cx);
    const minZ = Math.min(az, bz, cz), maxZ = Math.max(az, bz, cz);
    const extent = Math.max(maxX - minX, maxZ - minZ);
    if (!Number.isFinite(extent) || !Number.isFinite(minX + minZ)) continue;
    const level = extent <= cell ? 0 : Math.min(MAX_CHUNK_LEVEL, Math.ceil(Math.log2(extent / cell)));
    const size = cell * 2 ** level;
    const key = cellKey(Math.floor((minX + maxX) / 2 / size), Math.floor((minZ + maxZ) / 2 / size)) * 32 + level;
    let chunk = chunks.get(key);
    if (!chunk) chunks.set(key, (chunk = new Entry(mesh, -1, [], material)));
    chunk.corners?.push(a, b, c);
    chunk.faces.push(Math.floor(i / 3));
    chunk.include(minX, minZ);
    chunk.include(maxX, maxZ);
  }
  return [...chunks.values()];
}

function splits(mesh: THREE.Mesh): boolean {
  const { geometry } = mesh;
  const position = geometry.getAttribute("position");
  if (!position || (geometry.getIndex()?.count ?? position.count) <= SPLIT_TRIANGLES * 3) return false;
  // Deformed or specially picked meshes know their own shape. Leave them whole.
  return mesh.raycast === THREE.Mesh.prototype.raycast && !(mesh instanceof THREE.SkinnedMesh) && !geometry.morphAttributes.position?.length;
}

interface MoverPieces {
  readonly revision: GeometryRevision;
  readonly pieces: readonly THREE.Mesh[];
}

/**
 * Plan (XZ) hash of what a walker can touch: walls, slabs, stairs and site.
 * Built when a walk starts or the drawn model changes, so each frame reads
 * only the triangles around the walker, whatever the building's size. The
 * viewer merges a storey's walls into one mesh and repeats boxes as
 * instances, so the unit here is a chunk of a mesh or one instance.
 *
 * Meshes of many triangles go in closed (`Bundle`). A query opens the ones it
 * reaches before it answers, so an answer is always complete, and `openNearest`
 * opens the rest in spare time.
 */
export class ColliderSpatialIndex {
  private readonly cells = new PlanCells<Entry>(MAX_CELLS);
  /** What no query has reached yet, by place and in the order to read it ahead. */
  private readonly closed = new PlanCells<Bundle>(MAX_CLOSED_CELLS);
  private readonly ahead = new NearestFirst();
  private stamp = 0;
  private meshCount = 0;
  private lowestY = Infinity;
  private readonly moverBox = new THREE.Box3();
  /** How many times this index has been built. */
  builds = 0;
  /** Meshes that move between rebuilds. Few: the parts someone has used in this walk. */
  private movers: readonly THREE.Mesh[] = [];
  /** What stands in for a mover of many triangles. It goes wherever the mover goes. */
  private readonly moverPieces = new WeakMap<THREE.Mesh, MoverPieces>();
  private readonly runCache: RunCache = new WeakMap();
  private readonly sphere = new THREE.Sphere();

  /** Test these where they are now, on every query. Keep their `matrixWorld` current. They outlive `rebuild`. */
  setMovers(movers: readonly THREE.Mesh[]): void {
    this.movers = movers;
  }

  clear(): void {
    this.cells.clear();
    this.closed.clear();
    this.ahead.clear();
    this.meshCount = 0;
    this.lowestY = Infinity;
  }

  /** True only once gravity has taken the feet below every possible landing. */
  belowModel(y: number): boolean {
    if (!(y < this.lowestY)) return false;
    // Moving platforms can be lower than anything in the static index.
    for (const mover of this.movers) {
      const bounds = collisionBounds(mover.geometry);
      if (!bounds || !(y < this.moverBox.copy(bounds).applyMatrix4(mover.matrixWorld).min.y)) return false;
    }
    return true;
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
    const revision = geometryRevision(geometry);
    let held = this.moverPieces.get(mover);
    if (held?.revision !== revision) {
      const { start: from, count, index } = revision;
      const corners = Array.from({ length: 3 * Math.floor(count / 3) }, (_, i) => index?.getX(from + i) ?? from + i);
      const faces = Array.from({ length: corners.length / 3 }, (_, i) => Math.floor(from / 3) + i);
      const targets = corners.length ? pieces(mover, material, corners, faces) : [];
      held = { revision, pieces: targets };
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
    this.cells.insert(entry);
    return true;
  }

  private close(bundle: Bundle): void {
    this.closed.insert(bundle);
    this.ahead.add(bundle);
  }

  rebuild(roots: readonly THREE.Object3D[]): void {
    this.clear();
    this.builds++;
    for (const root of roots) {
      root.updateMatrixWorld(true);
      this.list(root, (bundle) => this.close(bundle));
    }
  }

  /** List all of a drawing. Its `matrixWorld` is current. `take` gets what has too many triangles to list one by one. */
  private list(root: THREE.Object3D, take: (bundle: Bundle) => void, opening = false): void {
    const box = new THREE.Box3();
    const pieceBox = new THREE.Box3();
    const instance = new THREE.Matrix4();
    const lookInside = (bundle: Bundle, bounds: THREE.Box3) => {
      this.lowestY = Math.min(this.lowestY, bounds.min.y);
      // Bounds that aren't numbers can't say who is near, so every query looks inside.
      const known = [bounds.min.x, bounds.min.z, bounds.max.x, bounds.max.z].every(Number.isFinite);
      bundle.include(known ? bounds.min.x : -Infinity, known ? bounds.min.z : -Infinity);
      bundle.include(known ? bounds.max.x : Infinity, known ? bounds.max.z : Infinity);
      take(bundle);
      this.meshCount++;
    };
    const whole = (mesh: THREE.Mesh, at: number, bounds: THREE.Box3, world: THREE.Matrix4) => {
      box.copy(bounds).applyMatrix4(world);
      this.lowestY = Math.min(this.lowestY, box.min.y);
      const entry = new Entry(mesh, at);
      entry.include(box.min.x, box.min.z);
      entry.include(box.max.x, box.max.z);
      if (this.insert(entry)) this.meshCount++;
    };
    const close = (source: THREE.Mesh, at: number, bounds: THREE.Box3, world: THREE.Matrix4, mesh: () => THREE.Mesh) => {
      const drawn = new Entry(source, at);
      lookInside(new Bundle(drawn, () => ({ bundles: runsOf(mesh(), drawn, this.runCache) })), box.copy(bounds).applyMatrix4(world));
    };
    const visit = (obj: THREE.Object3D) => {
      if (!obj.visible || obj.userData?.nonPickable === true) return;
      if (obj instanceof StandIn) return lookInside(new Bundle(null, () => ({ drawn: obj.arrive() })), obj.boundingBox);
      if (isMesh(obj) && obj.geometry) {
        if (obj instanceof SolidBatch) {
          // Batches already have bounds for the square of the plan they occupy. Leave a distant
          // square closed until spare time or the first query that reaches it, just like a storey.
          if (!opening && obj.boundingBox && obj.solids.length) {
            const count = obj.solids.length;
            this.meshCount += count - 1;
            lookInside(new Bundle(null, () => {
              this.meshCount -= count; // list will count the individual pieces
              return { drawn: obj };
            }), box.copy(obj.boundingBox).applyMatrix4(obj.matrixWorld));
            return;
          }
          obj.solids.forEach((_, piece) => {
            const id = obj.getGeometryIdAt(piece);
            const bounds = obj.getBoundingBoxAt(id, pieceBox);
            if (!bounds) return;
            const world = obj.worldOf(piece, instance);
            if (obj.getGeometryRangeAt(id).count > SPLIT_TRIANGLES * 3) close(obj, piece, bounds, world, () => standInFor(obj, piece));
            else whole(obj, piece, bounds, world);
          });
          return;
        }
        const bounds = collisionBounds(obj.geometry);
        if (!bounds) return;
        if (isInstancedMesh(obj)) {
          for (let i = 0; i < obj.count; i++) {
            obj.getMatrixAt(i, instance);
            whole(obj, i, bounds, instance.premultiply(obj.matrixWorld));
          }
        } else if (splits(obj)) {
          close(obj, -1, bounds, obj.matrixWorld, () => obj);
        } else {
          whole(obj, -1, bounds, obj.matrixWorld);
        }
      }
      for (const child of obj.children) visit(child);
    };
    visit(root);
  }

  /** Open a bundle. What is in it stays closed unless `reached`. */
  private unpack(bundle: Bundle, reached: (inner: Bundle) => boolean): void {
    const inside = bundle.open();
    if (!inside) return;
    if ("chunks" in inside) {
      for (const chunk of inside.chunks) this.insert(chunk);
      return;
    }
    const take = (inner: Bundle) => {
      if (reached(inner)) this.unpack(inner, reached);
      else this.close(inner);
    };
    if ("bundles" in inside) inside.bundles.forEach(take);
    else this.list(inside.drawn, take, true);
  }

  /** Open what is still closed, nearest to a point first, while there is time. True once nothing is left. */
  openNearest(x: number, z: number, more: () => boolean): boolean {
    this.ahead.from(x, z);
    let next = this.ahead.first();
    for (; next && more(); next = this.ahead.first()) this.unpack(next, () => false);
    this.closed.forgetWide((bundle) => bundle.opened);
    return next === null;
  }

  /** Raycast targets whose plan bounds come within `radius` of a point, each once. A target can stand in for part of a mesh, so read `userData`, never identity. */
  query(x: number, z: number, radius: number, out: THREE.Object3D[] = []): THREE.Object3D[] {
    return this.collect(x, z, radius, out, false);
  }

  /** What `query`'s targets were drawn as (`colliderSource`), without making any. One drawing can come more than once. */
  drawnNear(x: number, z: number, radius: number): ReturnType<typeof colliderSource>[] {
    const out = this.moversNear(x, z, radius).map((mover) => colliderSource(mover));
    this.entriesNear(x, z, radius, (entry) => out.push(entry.drawnAs()));
    return out;
  }

  /** `query` for a ray that reads only what it hits: a mover of many triangles comes in pieces too, where `query` gives the mover itself. */
  forRays(x: number, z: number, radius: number): THREE.Object3D[] {
    return this.collect(x, z, radius, [], true);
  }

  private moversNear(x: number, z: number, radius: number): THREE.Mesh[] {
    return this.movers.filter((mover) => {
      if (!mover.geometry.boundingSphere) mover.geometry.computeBoundingSphere();
      const bounds = mover.geometry.boundingSphere;
      if (!bounds) return false;
      const { center, radius: r } = this.sphere.copy(bounds).applyMatrix4(mover.matrixWorld);
      return Math.abs(center.x - x) <= radius + r && Math.abs(center.z - z) <= radius + r;
    });
  }

  private collect(x: number, z: number, radius: number, out: THREE.Object3D[], inPieces: boolean): THREE.Object3D[] {
    out.length = 0;
    for (const mover of this.moversNear(x, z, radius)) out.push(...(inPieces ? this.moverPiecesOf(mover) : [mover]));
    this.entriesNear(x, z, radius, (entry) => out.push(...entry.colliders()));
    return out;
  }

  /** Every entry that shows and whose plan bounds come within `radius`, once. */
  private entriesNear(x: number, z: number, radius: number, found: (entry: Entry) => void): void {
    if (this.meshCount === 0) return;
    const minX = x - radius;
    const maxX = x + radius;
    const minZ = z - radius;
    const maxZ = z + radius;
    const mark = ++this.stamp;
    const reached: Bundle[] = [];
    this.closed.within(minX, maxX, minZ, maxZ, mark, (bundle) => { if (!bundle.opened) reached.push(bundle); });
    for (const bundle of reached) this.unpack(bundle, (inner) => inner.near(minX, maxX, minZ, maxZ));
    if (reached.length) this.closed.forgetWide((bundle) => bundle.opened);
    this.cells.within(minX, maxX, minZ, maxZ, mark, found);
  }
}
