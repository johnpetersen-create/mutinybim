import * as THREE from "three";
import type { OpenMotion } from "@permitzip/bim-kernel";
import { kernelToScene } from "./coords";

/** A rigid leaf mounted once, then driven by the room's ordinary use fraction.
 * Every frame starts from its closed origin, including a reversal in flight. */
export function leafMotion(motion: OpenMotion, along: THREE.Vector3, axes: THREE.Matrix4, box: THREE.Box3) {
  if ("shiftMm" in motion) {
    const { x, y, z } = motion.shiftMm;
    const shift = new THREE.Vector3(...kernelToScene(x, y, z));
    const origin = box.getCenter(new THREE.Vector3()).applyMatrix4(axes);
    return {
      origin, sign: 0, side: 0,
      step(pivot: THREE.Group, fraction: number) {
        pivot.position.copy(origin).addScaledVector(shift, fraction);
      },
    };
  }
  const { pivotMm, angleDeg, foldTowardMm } = motion;
  const origin = new THREE.Vector3(...kernelToScene(pivotMm.x, pivotMm.y, 0));
  origin.y = box.min.y;
  const angle = THREE.MathUtils.degToRad(angleDeg);
  const sign = origin.dot(along) < (box.min.x + box.max.x) / 2 ? 1 : -1;
  const shift = foldTowardMm && new THREE.Vector3(...kernelToScene(foldTowardMm.x - pivotMm.x, foldTowardMm.y - pivotMm.y, 0));
  return {
    origin, sign, side: sign * Math.sign(angle),
    step(pivot: THREE.Group, fraction: number) {
      pivot.rotation.y = angle * fraction;
      if (shift) pivot.position.copy(origin).addScaledVector(shift, 1 - Math.cos(pivot.rotation.y));
    },
  };
}
