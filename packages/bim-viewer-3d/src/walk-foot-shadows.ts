import * as THREE from "three";
import type { GroundTouch } from "@permitzip/bim-kernel";

/**
 * The soft dark patch under whoever is in a walk, so they stand on the floor
 * and don't float before it. A patch is where a body keeps the even light of a
 * room or a sky off the ground. It is not the shadow of one lamp: where there
 * is little even light it is faint. Where a sole, a paw or a wheel touches the
 * floor there is a small spot besides, as dark in any light: none gets in
 * there. Everyone's are one draw.
 */

/** The patch takes at most this much of the light, right under the middle. */
const DARKEST = 0.55;
/** A spot where something touches takes this much of whatever light there is, and shows this far past it, metres. */
const TOUCH_DARK = 0.8;
const RIM_M = 0.06;
/** Feet this far off the floor touch nothing. */
const OFF_M = 0.03;
/** With the floor this far below them it is gone, and it has grown by this share. */
export const GONE_M = 1;
const GROWS = 0.8;
/** Clear of the floor it lies on, metres. */
const CLEAR_M = 0.006;
/** A body dims the ground this far past its own edge, metres. */
const SOFT_M = 0.2;
/** Even light this strong gives most of a full patch. */
const EVEN_LIGHT = 0.12;

/** The ground a body covers, metres: half of it across, half from front to back, and how far its middle is before its feet's. */
export interface Spread {
  readonly across: number;
  readonly along: number;
  readonly ahead: number;
}

/** Someone's own patch. */
export interface FootShadow {
  /** Lay it on the floor at `floorY`, under feet at `feet` that face `yaw`. A null floor: none in reach. */
  lay(feet: THREE.Vector3, floorY: number | null, yaw: number, spread: Spread, touches: readonly GroundTouch[]): void;
  hide(): void;
  dispose(): void;
}

interface Place {
  readonly index: number;
  /** How much it takes of the even light, and of any. */
  show(even: number, any: number): void;
  put(x: number, floorY: number, z: number, yaw: number, halfX: number, halfZ: number): void;
}

const at = new THREE.Vector3();
const size = new THREE.Vector3();
const turn = new THREE.Quaternion();
const UP = new THREE.Vector3(0, 1, 0);
const matrix = new THREE.Matrix4();

const VERTEX = /* glsl */ `
attribute vec2 strength;
varying vec2 vStrength;
varying vec2 vAt;
#include <fog_pars_vertex>
void main() {
  vStrength = strength;
  vAt = position.xz;
  vec4 mvPosition = modelViewMatrix * instanceMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}`;

const FRAGMENT = /* glsl */ `
uniform float light;
varying vec2 vStrength;
varying vec2 vAt;
#include <fog_pars_fragment>
void main() {
  float near = max(0.0, 1.0 - dot(vAt, vAt));
  // Of the even light, and of any.
  float shade = near * (light * vStrength.x * near + vStrength.y * (2.0 - near));
  #ifdef USE_FOG
    #ifdef FOG_EXP2
      shade *= exp(-fogDensity * fogDensity * vFogDepth * vFogDepth);
    #else
      shade *= 1.0 - smoothstep(fogNear, fogFar, vFogDepth);
    #endif
  #endif
  gl_FragColor = vec4(0.0, 0.0, 0.0, shade);
}`;

export class FootShadows {
  /** Not there until someone has a patch. */
  readonly group = new THREE.Group();
  private readonly geometry = new THREE.PlaneGeometry(2, 2).rotateX(-Math.PI / 2);
  private readonly material = new THREE.ShaderMaterial({
    vertexShader: VERTEX, fragmentShader: FRAGMENT, transparent: true, depthWrite: false, fog: true,
    uniforms: { ...THREE.UniformsUtils.clone(THREE.UniformsLib.fog), light: { value: DARKEST } },
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
  });
  private mesh: THREE.InstancedMesh<THREE.BufferGeometry, THREE.ShaderMaterial> | null = null;
  private strength = new THREE.InstancedBufferAttribute(new Float32Array(0), 2);
  /** Places nobody has now. */
  private readonly free: number[] = [];
  private used = 0;

  constructor() {
    this.group.name = "Foot shadows";
  }

  /** How bright the even light is now, as it falls on a floor: what a patch keeps off. */
  setEvenLight(brightness: number): void {
    const { light } = this.material.uniforms;
    if (light) light.value = DARKEST * (1 - Math.exp(-Math.max(0, brightness) / EVEN_LIGHT));
  }

  /** A patch for one more, and a spot for each thing they touch the floor with. */
  add(): FootShadow {
    const patch = this.take();
    const spots: Place[] = [];
    const touch = (floorY: number, feet: THREE.Vector3, yaw: number, touches: readonly GroundTouch[]) => {
      const down = TOUCH_DARK * Math.max(0, 1 - Math.max(0, feet.y - floorY) / OFF_M);
      const [sin, cos] = [Math.sin(yaw), Math.cos(yaw)];
      for (let i = down > 0 ? touches.length : 0; i < spots.length; i++) spots[i]?.show(0, 0);
      if (down === 0) return;
      for (const [i, { x, y: z, long, wide, turn: round, firm }] of touches.entries()) {
        const spot = (spots[i] ??= this.take());
        spot.show(0, down * firm);
        spot.put(feet.x + x * cos + z * sin, floorY, feet.z - x * sin + z * cos, yaw - round, long + RIM_M, wide + RIM_M);
      }
    };
    const hide = () => {
      patch.show(0, 0);
      for (const spot of spots) spot.show(0, 0);
    };
    let gone = false;
    return {
      lay: (feet, floorY, yaw, { across, along, ahead }, touches) => {
        const above = floorY === null ? GONE_M : Math.max(0, feet.y - floorY) / GONE_M;
        const strength = Math.max(0, 1 - above) ** 1.5;
        if (strength === 0 || floorY === null) return hide();
        const grown = 1 + GROWS * above;
        patch.show(strength, 0);
        patch.put(feet.x - Math.sin(yaw) * ahead, floorY, feet.z - Math.cos(yaw) * ahead, yaw, across * grown, along * grown);
        touch(floorY, feet, yaw, touches);
      },
      hide,
      dispose: () => {
        if (gone) return;
        gone = true;
        hide();
        for (const { index } of [patch, ...spots]) this.free.push(index);
      },
    };
  }

  /** A place in the one draw, with nothing in it yet. */
  private take(): Place {
    const index = this.free.pop() ?? this.used++;
    this.room(this.used);
    const show = (even: number, any: number) => {
      const { strength } = this;
      if (strength.getX(index) === even && strength.getY(index) === any) return;
      strength.setXY(index, even, any);
      strength.needsUpdate = true;
    };
    show(0, 0);
    return {
      index,
      show,
      put: (x, floorY, z, yaw, halfX, halfZ) => {
        if (!this.mesh) return;
        this.mesh.setMatrixAt(index, matrix.compose(at.set(x, floorY + CLEAR_M, z), turn.setFromAxisAngle(UP, yaw), size.set(halfX, 1, halfZ)));
        this.mesh.instanceMatrix.needsUpdate = true;
      },
    };
  }

  /** Twice the room each time it runs out, so a crowd costs no more a head than one person. */
  private room(count: number): void {
    const had = this.mesh;
    if (had && had.instanceMatrix.count >= count) {
      had.count = count;
      return;
    }
    const most = Math.max(8, count * 2);
    const mesh = new THREE.InstancedMesh(this.geometry.clone(), this.material, most);
    const strength = new THREE.InstancedBufferAttribute(new Float32Array(most * 2), 2);
    strength.set(this.strength.array);
    if (had) mesh.instanceMatrix.set(had.instanceMatrix.array);
    mesh.count = count;
    mesh.geometry.setAttribute("strength", strength);
    // Spread over the whole walk, and small: looking for who is in sight costs more than drawing them.
    mesh.frustumCulled = false;
    mesh.raycast = () => {};
    this.strength = strength;
    this.mesh = mesh;
    this.drop(had);
    this.group.add(mesh);
  }

  private drop(mesh: FootShadows["mesh"]): void {
    mesh?.removeFromParent();
    mesh?.geometry.dispose();
    mesh?.dispose();
  }

  dispose(): void {
    this.drop(this.mesh);
    this.mesh = null;
    this.geometry.dispose();
    this.material.dispose();
    this.group.removeFromParent();
  }
}

/** How far these points spread over the ground, given as x and z in the figure's own frame (it looks along -Z). A thin tail or a wing counts for little. */
export function spreadOf(points: Iterable<readonly [x: number, z: number]>): Spread {
  let [n, x1, z1, x2, z2] = [0, 0, 0, 0, 0];
  for (const [x, z] of points) {
    n++;
    x1 += x;
    z1 += z;
    x2 += x * x;
    z2 += z * z;
  }
  if (n === 0) return { across: SOFT_M, along: SOFT_M, ahead: 0 };
  const half = (sum: number, squares: number) => SOFT_M + 2 * Math.sqrt(Math.max(0, squares / n - (sum / n) ** 2));
  return { across: half(x1, x2), along: half(z1, z2), ahead: -z1 / n };
}
