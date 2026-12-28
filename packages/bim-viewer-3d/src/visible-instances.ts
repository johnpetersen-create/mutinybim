// SPDX-License-Identifier: Apache-2.0
import * as THREE from "three";

// Limit both preparation memory and work per draw, even for a very large site.
// Other meshes retain Three's normal whole-mesh frustum test.
const MAX_INSTANCES = 8192;
const MIN_INSTANCES = 16;

interface Batch {
  readonly mesh: THREE.InstancedMesh;
  readonly bounds: THREE.Box3[];
  readonly visible: Float32Array;
  readonly original: THREE.InstancedBufferAttribute["array"];
}

/**
 * InstancedMesh uses one bounding sphere for every copy. For a long row of
 * detailed objects that can mean drawing the entire row through one window.
 * Keep one draw, in the original order, with just the copies that can be seen.
 * Only for static transforms and geometry with no other per-instance data.
 */
export class VisibleInstances {
  private readonly batches: Batch[] = [];
  private remaining = MAX_INSTANCES;
  private readonly projection = new THREE.Matrix4();
  private readonly frustum = new THREE.Frustum();

  add(mesh: THREE.InstancedMesh): void {
    const { count, geometry, instanceMatrix } = mesh;
    if (count < MIN_INSTANCES || count > this.remaining || mesh.instanceColor || mesh.morphTexture) return;
    if (!geometry.boundingBox) geometry.computeBoundingBox();
    const box = geometry.boundingBox;
    if (!box || box.isEmpty()) return;
    this.remaining -= count;
    const matrix = new THREE.Matrix4();
    const bounds = Array.from({ length: count }, (_, i) => {
      mesh.getMatrixAt(i, matrix);
      return box.clone().applyMatrix4(matrix);
    });
    this.batches.push({ mesh, bounds, visible: new Float32Array(count * 16), original: instanceMatrix.array });
  }

  clear(): void {
    this.batches.length = 0;
    this.remaining = MAX_INSTANCES;
  }

  /** Scope the shorter list to one camera. Picks, subsequent passes and exports see the entire site. */
  draw(camera: THREE.Camera, render: () => void): void {
    if (!this.batches.length || camera instanceof THREE.ArrayCamera) return render();
    camera.updateWorldMatrix(true, false);
    try {
      for (const { mesh, bounds, visible, original } of this.batches) {
        mesh.updateWorldMatrix(true, false);
        this.projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).multiply(mesh.matrixWorld);
        this.frustum.setFromProjectionMatrix(this.projection, camera.coordinateSystem, camera.reversedDepth);
        let count = 0;
        let offset = 0;
        for (const box of bounds) {
          if (this.frustum.intersectsBox(box)) {
            visible.set(original.subarray(offset, offset + 16), count * 16);
            count++;
          }
          offset += 16;
        }
        if (count === mesh.count) continue;
        mesh.count = count;
        mesh.instanceMatrix.array = visible;
        mesh.instanceMatrix.needsUpdate = true;
      }
      render();
    } finally {
      for (const { mesh, bounds, original } of this.batches) {
        if (mesh.count === bounds.length) continue;
        mesh.count = bounds.length;
        mesh.instanceMatrix.array = original;
        mesh.instanceMatrix.needsUpdate = true;
      }
    }
  }
}
