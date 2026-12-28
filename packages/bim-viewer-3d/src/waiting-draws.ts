// SPDX-License-Identifier: Apache-2.0
/**
 * What of a drawing isn't made yet. A large building takes seconds to make, so
 * what is far away waits, and comes in a little each frame, nearest first.
 * Meanwhile its place in the scene is held by a `StandIn` that knows its
 * bounds. Whoever looks for something there, or stands on it, has it made
 * first, so nothing is ever found missing.
 */
import * as THREE from "three";
import type { ElementId } from "@permitzip/bim-kernel";
import type { Solid } from "./native-geometry";
import { solidRotation } from "./solid-pose";

/** Three reads bounds only from what has a geometry. */
const NOTHING = new THREE.BufferGeometry();
const point = new THREE.Vector3();
const place = new THREE.Matrix4();
const turn = new THREE.Quaternion();
const euler = new THREE.Euler();
const ONE = new THREE.Vector3(1, 1, 1);

/** Holds the place of one draw. Not a mesh: a picture leaves it out. */
export class StandIn extends THREE.Object3D {
  readonly geometry = NOTHING;
  private made: THREE.Object3D | null = null;

  /** `boundingBox` is in scene metres and holds all of it. `sample` needs the same shaders. */
  constructor(readonly boundingBox: THREE.Box3, readonly sample: THREE.Object3D, private readonly make: () => THREE.Object3D) {
    super();
    this.matrixAutoUpdate = false;
  }

  /** The draw itself, made now if it wasn't yet. */
  arrive(): THREE.Object3D {
    return (this.made ??= this.make());
  }

  override raycast(raycaster: THREE.Raycaster, hits: THREE.Intersection[]): void {
    const { ray, far } = raycaster;
    if (this.boundingBox.distanceToPoint(ray.origin) > far || !ray.intersectsBox(this.boundingBox)) return;
    raycaster.intersectObject(this.arrive(), true, hits);
  }
}

/** The bounds of what `solids` draw, in scene metres. Grows with their corners. */
export function boundsOf(solids: readonly Solid[]): THREE.Box3 {
  const all = new THREE.Box3(), one = new THREE.Box3();
  for (const solid of solids) {
    const { size: [x, y, z], center } = solid;
    if (solid.shape === "mesh" && solid.mesh) {
      const { positions } = solid.mesh;
      one.makeEmpty();
      for (let i = 0; i + 2 < positions.length; i += 3) one.expandByPoint(point.set(positions[i] ?? NaN, positions[i + 1] ?? NaN, positions[i + 2] ?? NaN));
    } else {
      // A cylinder lies along its own y until it is turned, and is as thick both ways.
      if (solid.shape === "cylinder") point.set(y, x, y);
      else point.set(x, y, z);
      one.max.copy(point.multiplyScalar(0.5));
      one.min.copy(point.negate());
    }
    if (one.isEmpty()) continue;
    const [rx, ry, rz] = solidRotation(solid);
    all.union(one.applyMatrix4(place.compose(point.set(...center), turn.setFromEuler(euler.set(rx, ry, rz, "YXZ")), ONE)));
  }
  // Drawn in single precision, a corner can come out a hair further.
  return all.isEmpty() ? all : all.expandByScalar(1e-3);
}

/** About how many triangles `solids` draw. */
export function trianglesOf(solids: readonly Solid[]): number {
  let sum = 0;
  for (const { shape, mesh } of solids) sum += mesh ? mesh.indices.length / 3 : shape === "box" ? 12 : 48;
  return sum;
}

/** The order is worked out again once whoever looks has moved this far, in metres. */
const MOVED_M = 2;

/** The stand-ins of one drawing. */
export class WaitingDraws {
  private readonly all = new Set<StandIn>();
  private readonly byElement = new Map<ElementId, StandIn[]>();
  /** Nearest last. */
  private order: StandIn[] | null = null;
  private readonly from = new THREE.Vector3();

  get size(): number {
    return this.all.size;
  }

  clear(): void {
    this.all.clear();
    this.byElement.clear();
    this.order = null;
  }

  add(standIn: StandIn, solids: readonly Solid[]): void {
    this.all.add(standIn);
    this.order = null;
    for (const id of new Set(solids.map(({ elementId }) => elementId))) {
      const list = this.byElement.get(id);
      if (list) list.push(standIn);
      else this.byElement.set(id, [standIn]);
    }
  }

  /** It has been made. */
  arrived(standIn: StandIn): void {
    this.all.delete(standIn);
    if (!this.all.size) this.clear();
  }

  /** Whether some of what this element draws isn't made yet. */
  has(id: ElementId): boolean {
    return this.byElement.get(id)?.some((standIn) => this.all.has(standIn)) ?? false;
  }

  /** Make all that this element draws. */
  need(id: ElementId): void {
    for (const standIn of this.byElement.get(id) ?? []) standIn.arrive();
  }

  /** Have `come` try again what couldn't be drawn. */
  retry(): void {
    this.order = null;
  }

  /** Make them, nearest to `eye` first, while `more` gives time. */
  come(eye: THREE.Vector3, more: () => boolean): void {
    if (!this.order || this.from.distanceToSquared(eye) > MOVED_M ** 2) {
      this.from.copy(eye);
      this.order = [...this.all].map((standIn) => ({ standIn, away: standIn.boundingBox.distanceToPoint(eye) })).sort((a, b) => b.away - a.away).map(({ standIn }) => standIn);
    }
    const { order } = this;
    for (let next = order.at(-1); next && more(); next = order.at(-1)) {
      // Out of the row first: one that can't be drawn mustn't stop every frame after it.
      order.pop();
      // Some were needed sooner.
      if (this.all.has(next)) next.arrive();
    }
  }
}

const TINY = new THREE.BufferGeometry();
TINY.setAttribute("position", new THREE.Float32BufferAttribute([0, 0, 0, 0, 0, 0, 0, 0, 0], 3));
TINY.setAttribute("normal", new THREE.Float32BufferAttribute([0, 1, 0, 0, 1, 0, 0, 1, 0], 3));
TINY.setAttribute("uv", new THREE.Float32BufferAttribute([0, 0, 0, 0, 0, 0], 2));
TINY.setIndex([0, 1, 2]);

const samples = new WeakMap<THREE.Material, Map<string, THREE.Mesh>>();

/** The least that needs the same shaders as a draw in this material: many in one (`grouped`) or one mesh. */
export function sampleOf(material: THREE.Material, grouped: boolean, receiveShadow: boolean): THREE.Mesh {
  let known = samples.get(material);
  if (!known) samples.set(material, (known = new Map<string, THREE.Mesh>()));
  const key = `${grouped}:${receiveShadow}`;
  let sample = known.get(key);
  if (!sample) {
    if (grouped) {
      const batch = new THREE.BatchedMesh(1, 3, 3, material);
      batch.addInstance(batch.addGeometry(TINY));
      sample = batch;
    } else sample = new THREE.Mesh(TINY, material);
    sample.receiveShadow = receiveShadow;
    known.set(key, sample);
  }
  return sample;
}
