// SPDX-License-Identifier: Apache-2.0
import * as THREE from "three";
import { isMesh } from "./scene-objects";

type View = Pick<THREE.WebGLRenderer, "getSize" | "getPixelRatio" | "getScissor" | "setScissor" | "setScissorTest" | "render">;

const picture = new THREE.Box3(new THREE.Vector3(-1, -1, -1), new THREE.Vector3(1, 1, 1));

/** A static scene with only the default walkers and their name plates moving.
 * Keep the full viewport, depth test and draw order. Scissoring the clear AND
 * the draw repaints the scenery behind departing people, even through glass.
 * Only use with a preserved drawing buffer, no moving lights or cast shadows. */
export class WalkRedraw {
  private readonly last = new THREE.Box3();
  private readonly next = new THREE.Box3();
  private readonly part = new THREE.Box3();
  private readonly transform = new THREE.Matrix4();
  private readonly size = new THREE.Vector2();
  private readonly centre = new THREE.Vector3();
  private readonly scale = new THREE.Vector3();
  private readonly scissor = new THREE.Vector4();
  private readonly view = new THREE.Matrix4();
  private readonly projection = new THREE.Matrix4();
  private ready = false;

  /** Project the actual joints, including hands and the separate face mesh.
   * Work is proportional to the walkers, independent of the building. */
  private bounds(group: THREE.Group, camera: THREE.PerspectiveCamera): void {
    const { next, part, transform, centre, scale } = this;
    next.makeEmpty();
    group.updateWorldMatrix(true, true);
    group.traverseVisible((obj) => {
      transform.multiplyMatrices(camera.matrixWorldInverse, obj.matrixWorld);
      if (isMesh(obj)) {
        const g = obj.geometry;
        if (!g.boundingBox) g.computeBoundingBox();
        if (!g.boundingBox) return;
        part.copy(g.boundingBox).applyMatrix4(transform);
      } else if (obj instanceof THREE.Sprite) {
        // Name plates face the camera regardless of the direction of the head.
        centre.setFromMatrixPosition(transform);
        scale.setFromMatrixScale(obj.matrixWorld).setZ(0);
        part.setFromCenterAndSize(centre, scale);
      } else return;
      if (part.min.z > -camera.near) return;
      // Clip in eye space before dividing by depth, including when inside a box.
      part.max.z = Math.min(part.max.z, -camera.near);
      next.union(part.applyMatrix4(camera.projectionMatrix).intersect(picture));
    });
  }

  /** Use the whole canvas on scene or size changes. Check the actual camera
   * too, since navigation can accumulate steps smaller than its motion threshold. */
  render(renderer: View, scene: THREE.Scene, camera: THREE.PerspectiveCamera, group: THREE.Group, onlyWalkers: boolean): void {
    camera.updateWorldMatrix(true, false);
    this.bounds(group, camera);
    const clip = onlyWalkers && this.ready && this.view.equals(camera.matrixWorldInverse) && this.projection.equals(camera.projectionMatrix);
    this.ready = false;
    if (clip) {
      const area = this.last.union(this.next);
      if (area.isEmpty()) {
        this.ready = true;
        return;
      }
      const { x: w, y: h } = renderer.getSize(this.size);
      // Leave room for edge samples and independent rounding of origin and span.
      const pad = 2 / renderer.getPixelRatio();
      const x = Math.max(0, (area.min.x + 1) * w / 2 - pad);
      const y = Math.max(0, (area.min.y + 1) * h / 2 - pad);
      const right = Math.min(w, (area.max.x + 1) * w / 2 + pad);
      const top = Math.min(h, (area.max.y + 1) * h / 2 + pad);
      renderer.getScissor(this.scissor);
      renderer.setScissor(x, y, right - x, top - y);
      renderer.setScissorTest(true);
    }
    try {
      renderer.render(scene, camera);
      this.view.copy(camera.matrixWorldInverse);
      this.projection.copy(camera.projectionMatrix);
      this.last.copy(this.next);
      this.ready = true;
    } finally {
      if (clip) {
        renderer.setScissorTest(false);
        renderer.setScissor(this.scissor);
      }
    }
  }
}
