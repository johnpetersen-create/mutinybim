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
    for (const item of items) {
      this.byId.set(item.id, item);
      const radius = item.span ? Math.max(CELL_M, 2 ** Math.ceil(Math.log2(item.span.half))) : 0;
      const size = radius || CELL_M;
      let cells = this.layers.get(radius);
      if (!cells) {
        cells = new Map<string, T[]>();
        this.layers.set(radius, cells);
      }
      const key = `${Math.floor(item.point.x / size)},${Math.floor(item.point.z / size)}`;
      const cell = cells.get(key);
      if (cell) cell.push(item);
      else cells.set(key, [item]);
    }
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

/** A white dot with a dark rim, which reads on any finish in daylight or at night. */
function dotTexture(): THREE.DataTexture {
  const size = 32;
  const data = new Uint8Array(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    const r = Math.hypot((i % size) - 15.5, Math.floor(i / size) - 15.5);
    data.fill(r < 9 ? 255 : 20, i * 4, i * 4 + 3);
    data[i * 4 + 3] = 255 * THREE.MathUtils.clamp(15.5 - r, 0, 1) * (r < 9 ? 1 : 0.6);
  }
  const texture = new THREE.DataTexture(data, size, size);
  texture.magFilter = texture.minFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  return texture;
}

/** The key to press, drawn as a key cap. */
function keyTexture(key: string): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 96;
  const pen = canvas.getContext("2d");
  if (pen) {
    pen.fillStyle = "rgba(0,0,0,0.75)";
    pen.beginPath();
    pen.roundRect(4, 4, 88, 88, 20);
    pen.fill();
    pen.fillStyle = "#fff";
    pen.beginPath();
    pen.roundRect(14, 14, 68, 68, 12);
    pen.fill();
    pen.fillStyle = "#000";
    pen.font = "bold 50px sans-serif";
    pen.textAlign = "center";
    pen.textBaseline = "middle";
    pen.fillText(key, 48, 51);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

/**
 * Shows what can be used on the thing itself: a dot that comes up as the
 * walker gets close, and the key once they can use it. The dots are one draw
 * call, and the scene's own depth hides the ones behind a wall.
 */
export class WalkMarkers {
  readonly root = new THREE.Group();
  private readonly dots: THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial>;
  private readonly key: THREE.Sprite;
  private readonly position = new THREE.BufferAttribute(new Float32Array(MAX_MARKERS * 3), 3);
  private readonly color = new THREE.BufferAttribute(new Float32Array(MAX_MARKERS * 4).fill(1), 4);
  private readonly at = new THREE.Vector3();
  /** Where the key goes on the thing itself, whatever `clearOf` did with it for this drawing. */
  private readonly keyAt = new THREE.Vector3(Infinity);
  private readonly nearest = new THREE.Vector3();
  private items: readonly WalkUsable[] = [];

  constructor(scene: THREE.Scene, key = "E") {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", this.position);
    geometry.setAttribute("color", this.color);
    this.dots = new THREE.Points(geometry, new THREE.PointsMaterial({
      size: 14, sizeAttenuation: false, map: dotTexture(), vertexColors: true, transparent: true, depthWrite: false, toneMapped: false, fog: false,
    }));
    this.key = new THREE.Sprite(new THREE.SpriteMaterial({
      map: keyTexture(key), sizeAttenuation: false, transparent: true, depthTest: false, depthWrite: false, toneMapped: false, fog: false,
    }));
    this.key.scale.setScalar(0.05);
    this.key.visible = false;
    this.root.name = "Walk markers";
    for (const mark of [this.dots, this.key]) {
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

  /** Follow the walker. `ready` is the one thing the key would use now, `readyAt` where on it. True when a marker moved, faded, came or went. */
  step(eye: THREE.Vector3, ready: string | undefined, readyAt?: THREE.Vector3): boolean {
    let count = 0;
    let key = false;
    let changed = false;
    for (const item of this.items) {
      const point = item.id === ready && readyAt ? readyAt : nearestWalkPoint(item, eye, this.nearest);
      const distance = this.at.subVectors(eye, point).length();
      this.at.multiplyScalar(Math.min(item.standoff / Math.max(distance, 0.01), 0.5)).add(point);
      if (item.id === ready) {
        if (!this.keyAt.equals(this.at)) changed = true;
        this.keyAt.copy(this.at);
        this.key.position.copy(this.at);
        key = true;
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
    if (key !== this.key.visible || count !== this.dots.geometry.drawRange.count) changed = true;
    this.key.visible = key;
    this.dots.geometry.setDrawRange(0, count);
    this.dots.visible = count > 0;
    return changed;
  }

  /** Show the key here in this drawing: something in front of the thing says its value, and the key would cover it. */
  clearOf(at: THREE.Vector3): void {
    this.key.position.copy(at);
  }

  dispose(): void {
    this.root.removeFromParent();
    this.dots.geometry.dispose();
    for (const { material } of [this.dots, this.key]) {
      material.map?.dispose();
      material.dispose();
    }
  }
}
