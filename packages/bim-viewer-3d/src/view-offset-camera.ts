// SPDX-License-Identifier: Apache-2.0
import type * as THREE from "three";

/** A camera that can render part of a larger view: perspective and orthographic ones can, three's base camera can't. */
export interface ViewOffsetCamera {
  setViewOffset(fullWidth: number, fullHeight: number, x: number, y: number, width: number, height: number): void;
  clearViewOffset(): void;
}

export function isViewOffsetCamera(camera: THREE.Camera): camera is THREE.Camera & ViewOffsetCamera {
  return "setViewOffset" in camera && typeof camera.setViewOffset === "function"
    && "clearViewOffset" in camera && typeof camera.clearViewOffset === "function";
}
