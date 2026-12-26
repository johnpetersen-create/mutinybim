// SPDX-License-Identifier: Apache-2.0
/**
 * Shadows of solids drawn many at a time. One such group can run through a
 * whole building, so it is never out of a shadow map's sight as a whole. The
 * solids too thin to show in a map are left out of it instead.
 */
import * as THREE from "three";
import type { Solid } from "./native-geometry";

/** Scene metres. The last takes in everything. */
const BREADTHS = [0.4, 0.15, 0.05, 0] as const;
/** A shadow narrower than this many dots of its map is lost in the soft edge. */
const DOTS = 2;

/** How wide a solid's shadow can be: a long thin pipe throws a thin line. */
function breadthOf({ shape, size: [x, y, z] }: Pick<Solid, "shape" | "size">): number {
  const [a, b, c] = shape === "box" ? [x, y, z] : [x, y, y];
  return Math.max(Math.min(a, b), Math.min(Math.max(a, b), c));
}

export interface BroadFirst<T> {
  readonly solids: readonly T[];
  /** How many of `solids`, from the first, are at least as broad as each of `BREADTHS`. */
  readonly counts: readonly number[];
}

/** The same solids, the broad ones first, otherwise in the order they came. Grows with the solids. */
export function broadFirst<T extends Pick<Solid, "shape" | "size">>(solids: readonly T[]): BroadFirst<T> {
  const tiers: T[][] = BREADTHS.map(() => []);
  for (const solid of solids) {
    const breadth = breadthOf(solid);
    tiers[Math.max(0, BREADTHS.findIndex((least) => breadth >= least))]?.push(solid);
  }
  let count = 0;
  return { solids: tiers.flat(), counts: tiers.map((tier) => (count += tier.length)) };
}

/** Whether a group takes shadows, and throws them: into each map, only from the solids broad enough to show in it. */
export function shadeInstances(mesh: THREE.InstancedMesh, counts: readonly number[], casts: boolean, takes: boolean): void {
  mesh.castShadow = casts;
  mesh.receiveShadow = takes;
  let all = mesh.count;
  mesh.onBeforeShadow = (renderer, _object, _camera, shadowCamera) => {
    if (!(shadowCamera instanceof THREE.OrthographicCamera)) return;
    const across = renderer.getRenderTarget()?.width;
    if (!across) return;
    const least = ((shadowCamera.right - shadowCamera.left) / shadowCamera.zoom / across) * DOTS;
    all = mesh.count;
    // The fewest that surely hold every solid as broad as that.
    mesh.count = counts[BREADTHS.findIndex((breadth) => breadth <= least)] ?? all;
  };
  mesh.onAfterShadow = (_renderer, _object, _camera, shadowCamera) => {
    if (shadowCamera instanceof THREE.OrthographicCamera) mesh.count = all;
  };
}
