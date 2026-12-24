import * as THREE from "three";

const CELL_M = 4;
/** From how far off a walker sees that something can be used. */
export const NOTICE_M = 6;
const FULL_M = 3.5;
const MAX_MARKERS = 64;

/** Something in the model a walker can use. */
export interface WalkUsable {
  readonly id: string;
  /** Its middle, at a height a person looks at. */
  readonly point: THREE.Vector3;
  /** An extended control runs this far each way from the middle, on a horizontal unit axis. */
  readonly span?: { readonly along: THREE.Vector3; readonly half: number };
  /** How far its marker stands off the middle, toward the walker, so its own body doesn't hide it (m). */
  readonly standoff: number;
  readonly visible: () => boolean;
}

/** The closest usable point on a finite opening. Leave small controls exactly where they were. */
export function nearestWalkPoint(item: WalkUsable, eye: THREE.Vector3, out: THREE.Vector3): THREE.Vector3 {
  const { point, span } = item;
  if (!span) return point;
  const offset = out.subVectors(eye, point).dot(span.along);
  return out.copy(point).addScaledVector(span.along, THREE.MathUtils.clamp(offset, -span.half, span.half));
}

/** Usable things by plan cell, so looking around costs what is nearby and not what the model holds. */
export class WalkNear<T extends WalkUsable> {
  // Group by half-width so one long opening doesn't enlarge every search or fill thousands of cells.
  private readonly layers = new Map<number, Map<string, T[]>>();
  private readonly byId = new Map<string, T>();

  constructor(items: Iterable<T> = []) {
    for (const item of items) this.put(item);
  }

  private cellOf(item: T): { readonly radius: number; readonly key: string } {
    const radius = item.span ? Math.max(CELL_M, 2 ** Math.ceil(Math.log2(item.span.half))) : 0;
    const size = radius || CELL_M;
    return { radius, key: `${Math.floor(item.point.x / size)},${Math.floor(item.point.z / size)}` };
  }

  /** Add one, in place of the one it had by that id. */
  put(item: T): void {
    this.remove(item.id);
    this.byId.set(item.id, item);
    const { radius, key } = this.cellOf(item);
    let cells = this.layers.get(radius);
    if (!cells) {
      cells = new Map<string, T[]>();
      this.layers.set(radius, cells);
    }
    const cell = cells.get(key);
    if (cell) cell.push(item);
    else cells.set(key, [item]);
  }

  remove(id: string): void {
    const item = this.byId.get(id);
    if (!item) return;
    this.byId.delete(id);
    const { radius, key } = this.cellOf(item);
    const cells = this.layers.get(radius);
    const left = cells?.get(key)?.filter((other) => other !== item);
    if (left?.length) cells?.set(key, left);
    else cells?.delete(key);
  }

  get(id: string): T | undefined {
    return this.byId.get(id);
  }

  within(eye: THREE.Vector3, reach: number): T[] {
    const found: T[] = [];
    const closest = new THREE.Vector3();
    for (const [radius, cells] of this.layers) {
      const size = radius || CELL_M;
      const range = reach + radius;
      for (let x = Math.floor((eye.x - range) / size); x <= Math.floor((eye.x + range) / size); x++) {
        for (let z = Math.floor((eye.z - range) / size); z <= Math.floor((eye.z + range) / size); z++) {
          for (const item of cells.get(`${x},${z}`) ?? []) {
            if (nearestWalkPoint(item, eye, closest).distanceToSquared(eye) <= reach * reach) found.push(item);
          }
        }
      }
    }
    return found;
  }
}

/** A round mark by whether it is white and how solid it is so far out: 0 the middle, 1 the edge. White on dark reads on any finish, by day or at night. */
function roundTexture(size: number, look: (out: number) => readonly [white: boolean, solid: number]): THREE.DataTexture {
  const data = new Uint8Array(size * size * 4);
  const middle = (size - 1) / 2;
  for (let i = 0; i < size * size; i++) {
    const r = Math.hypot((i % size) - middle, Math.floor(i / size) - middle);
    const [white, solid] = look(r / middle);
    data.fill(white ? 255 : 20, i * 4, i * 4 + 3);
    data[i * 4 + 3] = 255 * THREE.MathUtils.clamp(middle - r, 0, 1) * solid;
  }
  const texture = new THREE.DataTexture(data, size, size);
  texture.magFilter = texture.minFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  return texture;
}

/**
 * Shows what can be used on the thing itself: a dot that comes up as the
 * walker gets close, and a ring once they can use it. The key to press is on the screen, once. The dots are one draw
 * call, and the scene's own depth hides the ones behind a wall.
 */
export class WalkMarkers {
  readonly root = new THREE.Group();
  private readonly dots: THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial>;
  private readonly ring: THREE.Sprite;
  private readonly position = new THREE.BufferAttribute(new Float32Array(MAX_MARKERS * 3), 3);
  private readonly color = new THREE.BufferAttribute(new Float32Array(MAX_MARKERS * 4).fill(1), 4);
  private readonly at = new THREE.Vector3();
  /** Where the ring goes on the thing itself, whatever `clearOf` did with it for this drawing. */
  private readonly ringAt = new THREE.Vector3(Infinity);
  private readonly nearest = new THREE.Vector3();
  private items: readonly WalkUsable[] = [];

  constructor(scene: THREE.Scene) {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", this.position);
    geometry.setAttribute("color", this.color);
    this.dots = new THREE.Points(geometry, new THREE.PointsMaterial({
      size: 14, sizeAttenuation: false, map: roundTexture(32, (out) => [out < 0.58, out < 0.58 ? 1 : 0.6]), vertexColors: true, transparent: true, depthWrite: false, toneMapped: false, fog: false,
    }));
    this.ring = new THREE.Sprite(new THREE.SpriteMaterial({
      map: roundTexture(96, (out) => [out < 0.3 || (out > 0.62 && out < 0.84), out < 0.3 || out > 0.62 ? 1 : 0.45]), sizeAttenuation: false, transparent: true, depthTest: false, depthWrite: false, toneMapped: false, fog: false,
    }));
    this.ring.scale.setScalar(0.05);
    this.ring.visible = false;
    this.root.name = "Walk markers";
    for (const mark of [this.dots, this.ring]) {
      mark.frustumCulled = false;
      mark.renderOrder = 10;
      mark.userData.nonPickable = true;
      mark.raycast = () => {};
      this.root.add(mark);
    }
    this.root.userData.nonPickable = true;
    scene.add(this.root);
  }

  /** What is close enough to notice now. */
  notice(items: readonly WalkUsable[], eye: THREE.Vector3): void {
    const distance = (item: WalkUsable) => nearestWalkPoint(item, eye, this.nearest).distanceToSquared(eye);
    this.items = items.length <= MAX_MARKERS ? items
      : [...items].sort((a, b) => distance(a) - distance(b)).slice(0, MAX_MARKERS);
  }

  /** Follow the walker. `ready` is the one thing the walker would use now, `readyAt` where on it. True when a marker moved, faded, came or went. */
  step(eye: THREE.Vector3, ready: string | undefined, readyAt?: THREE.Vector3): boolean {
    let count = 0;
    let inReach = false;
    let changed = false;
    for (const item of this.items) {
      const point = item.id === ready && readyAt ? readyAt : nearestWalkPoint(item, eye, this.nearest);
      const distance = this.at.subVectors(eye, point).length();
      this.at.multiplyScalar(Math.min(item.standoff / Math.max(distance, 0.01), 0.5)).add(point);
      if (item.id === ready) {
        if (!this.ringAt.equals(this.at)) changed = true;
        this.ringAt.copy(this.at);
        this.ring.position.copy(this.at);
        inReach = true;
        continue;
      }
      const { x, y, z } = this.at;
      const alpha = Math.fround(0.9 * (1 - THREE.MathUtils.smoothstep(distance, FULL_M, NOTICE_M)));
      if (this.position.getX(count) !== Math.fround(x) || this.position.getY(count) !== Math.fround(y)
        || this.position.getZ(count) !== Math.fround(z) || this.color.getW(count) !== alpha) {
        this.position.setXYZ(count, x, y, z);
        this.color.setW(count, alpha);
        this.position.needsUpdate = this.color.needsUpdate = changed = true;
      }
      count++;
    }
    if (inReach !== this.ring.visible || count !== this.dots.geometry.drawRange.count) changed = true;
    this.ring.visible = inReach;
    this.dots.geometry.setDrawRange(0, count);
    this.dots.visible = count > 0;
    return changed;
  }

  /** Show the ring here in this drawing: something in front of the thing says its value, and the ring would cover it. */
  clearOf(at: THREE.Vector3): void {
    this.ring.position.copy(at);
  }

  dispose(): void {
    this.root.removeFromParent();
    this.dots.geometry.dispose();
    for (const { material } of [this.dots, this.ring]) {
      material.map?.dispose();
      material.dispose();
    }
  }
}
