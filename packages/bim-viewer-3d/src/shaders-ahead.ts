// SPDX-License-Identifier: Apache-2.0
import * as THREE from "three";
import { StandIn } from "./waiting-draws";

/** A picture never waits longer than this for its shaders. It is drawn then, and the page waits for the rest as it did before. */
const MOST_MS = 8_000;

const isDrawn = (object: THREE.Object3D): object is THREE.Mesh | THREE.LineSegments | THREE.Points | THREE.Sprite =>
  "isMesh" in object || "isLine" in object || "isPoints" in object || "isSprite" in object;

/** Everything about an object, beside its material, that three.js builds another shader for. */
function makeOf(object: THREE.Mesh | THREE.LineSegments | THREE.Points | THREE.Sprite): string {
  const { attributes, morphAttributes } = object.geometry as THREE.BufferGeometry;
  const flags = [
    object.type, object.receiveShadow, "isBatchedMesh" in object, "isInstancedMesh" in object, "isSkinnedMesh" in object,
    "instanceColor" in object && object.instanceColor !== null, "_colorsTexture" in object && object._colorsTexture !== null,
  ];
  return `${flags.join()}:${Object.keys(attributes).sort().join()}:${Object.keys(morphAttributes).join()}`;
}

/** Objects three may walk through as if they were a tree: each stays where it is in the scene. */
function listed(objects: readonly THREE.Object3D[]): THREE.Object3D {
  return Object.assign(new THREE.Object3D(), {
    traverse: (each: (object: THREE.Object3D) => void) => { objects.forEach(each); },
    traverseVisible: () => undefined,
  });
}

function compile(renderer: THREE.WebGLRenderer, target: THREE.WebGLRenderTarget | null, ...what: Parameters<THREE.WebGLRenderer["compile"]>): void {
  const before = renderer.getRenderTarget();
  // Colors come out differently for the screen, so a shader belongs to where it draws.
  renderer.setRenderTarget(target);
  try {
    renderer.compile(...what);
  } finally {
    renderer.setRenderTarget(before);
  }
}

/**
 * Have the graphics side start on the shaders for what `scene` shows, without
 * drawing it or waiting for them. One object stands for all that look alike,
 * so this costs a walk through the scene and not a look at each material's
 * settings for every object. What isn't made yet is asked for its shaders too.
 */
export function buildShaders(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, target: THREE.WebGLRenderTarget | null): void {
  const seen = new Set<string>(), few: THREE.Object3D[] = [];
  scene.traverseVisible((held) => {
    const object = held instanceof StandIn ? held.sample : held;
    if (!isDrawn(object)) return;
    const make = makeOf(object);
    const fresh = (Array.isArray(object.material) ? object.material : [object.material]).filter(({ uuid }) => !seen.has(`${uuid}:${make}`));
    for (const { uuid } of fresh) seen.add(`${uuid}:${make}`);
    if (fresh.length) few.push(object);
  });
  compile(renderer, target, listed(few), camera, scene);
}

/** As much as three's own full-screen triangle has: a shader for one with normals is another shader. */
const whole = new THREE.BufferGeometry();
whole.setAttribute("position", new THREE.Float32BufferAttribute([-1, 3, 0, -1, -1, 0, 3, -1, 0], 3));
whole.setAttribute("uv", new THREE.Float32BufferAttribute([0, 2, 0, 0, 2, 0], 2));

/** The same for `passes`, which are laid over a finished picture. */
export function buildPassShaders(renderer: THREE.WebGLRenderer, camera: THREE.Camera, target: THREE.WebGLRenderTarget | null, passes: readonly object[]): void {
  const materials = passes.flatMap((pass): unknown[] => Object.values(pass).flat()).filter((value): value is THREE.ShaderMaterial => value instanceof THREE.ShaderMaterial);
  compile(renderer, target, listed([...new Set(materials)].map((material) => new THREE.Mesh(whole, material))), camera);
}

/** What three keeps for a shader: whether the graphics side is done with it, and the first question about it, which waits until it is. */
interface Program {
  isReady(): boolean;
  getUniforms(): unknown;
}

/** The shaders `renderer` has, built or being built. three's types leave out what they can be asked. */
export function shadersOf(renderer: THREE.WebGLRenderer): readonly Program[] {
  return (renderer.info.programs ?? []).filter((program): program is THREE.WebGLProgram & Program => "isReady" in program && "getUniforms" in program);
}

/**
 * Holds a picture back until its shaders are built. Asking about a shader that
 * isn't built yet stops the whole page until it is, and a Realistic view needs
 * dozens, for seconds. While a picture is held the last one stays, and
 * everything else on the page goes on. A browser that can't say whether a
 * shader is ready is asked for one in each frame, so none waits for all.
 */
export class ShadersAhead {
  private due = false;
  private since: number | null = null;
  private building: readonly Program[] = [];
  private next: { readonly what: object; building: readonly Program[] } | null = null;
  private readonly asked = new WeakSet<Program>();

  constructor(private readonly now: () => number = () => performance.now()) {}

  /** What is drawn next may need shaders that aren't built yet. */
  expect(): void {
    this.due = true;
    this.next = null;
  }

  /** Make something that isn't drawn until `has` says its shaders are built. No picture waits for it. */
  aside<T>(make: () => T): T {
    const { due, next } = this;
    try {
      return make();
    } finally {
      this.due = due;
      this.next = next;
    }
  }

  get waiting(): boolean {
    return this.due || this.building.length > 0;
  }

  /**
   * Whether the next picture has to wait. `build` starts on its shaders; null
   * while it isn't known yet what will draw it. `more` says how long shaders
   * that are ready may take in this frame.
   */
  holds(programs: () => readonly Program[], build: (() => void) | null, more: () => boolean): boolean {
    if (!this.waiting) return false;
    // Counted from the first picture held: a large building may take longer than that to be made.
    const over = this.now() - (this.since ??= this.now()) > MOST_MS;
    if (!over && !build) return true;
    if (!over && this.due && build) {
      this.due = false;
      build();
      this.building = this.unasked(programs());
      return true;
    }
    this.building = this.ask(this.building, programs(), more);
    if (!over && this.building.length > 0) return true;
    this.stop();
    return false;
  }

  /**
   * Whether what `build` asks for is built, for something that isn't drawn yet.
   * Nothing waits for it. Ask in each frame, with the same `what`, until it is.
   */
  has(what: object, programs: () => readonly Program[], build: () => void, more: () => boolean): boolean {
    // One thing at a time, and the picture itself first.
    if (this.waiting) return false;
    if (this.next?.what !== what) {
      build();
      this.next = { what, building: this.unasked(programs()) };
    } else {
      this.next.building = this.ask(this.next.building, programs(), more);
    }
    return !this.next.building.length;
  }

  private unasked(programs: readonly Program[]): readonly Program[] {
    return programs.filter((program) => !this.asked.has(program));
  }

  /** Take the ones that are ready into use, and say which are left. */
  private ask(building: readonly Program[], programs: readonly Program[], more: () => boolean): readonly Program[] {
    return building.filter((program) => {
      // Let go of meanwhile, with the material it was for.
      if (!programs.includes(program)) return false;
      if (!program.isReady() || !more()) return true;
      program.getUniforms();
      this.asked.add(program);
      return false;
    });
  }

  /** Draw whatever there is: what was waited for isn't coming. */
  stop(): void {
    this.due = false;
    this.since = null;
    this.building = [];
  }
}
