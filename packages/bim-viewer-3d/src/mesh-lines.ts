// SPDX-License-Identifier: Apache-2.0
import type * as THREE from "three";
import { holdStill } from "./scene-objects";
import type { Outlined } from "./solid-batch";

/** The lines along the edges of a mesh that is drawn on its own, which can come after it. */
export class MeshLines implements Outlined {
  private make: (() => THREE.Object3D) | null;

  constructor(private readonly mesh: THREE.Mesh, make: () => THREE.Object3D) {
    this.make = make;
  }

  get bare(): boolean {
    return this.make !== null;
  }

  away(eye: THREE.Vector3): number {
    const { geometry, matrixWorld } = this.mesh;
    if (!geometry.boundingSphere) geometry.computeBoundingSphere();
    return geometry.boundingSphere?.clone().applyMatrix4(matrixWorld).distanceToPoint(eye) ?? 0;
  }

  outline(more: () => boolean = () => true): boolean {
    if (!this.make) return true;
    if (!more()) return false;
    const lines = holdStill(this.make());
    this.make = null;
    this.mesh.add(lines);
    lines.updateWorldMatrix(false, true);
    return true;
  }
}
