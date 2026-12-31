import { cameraPoseHeightMm } from "../camera-path";
import type { View3dCamera, WalkPhotoPose } from "../view3d";

/** The walker's eyes for a saved 3D view. In Walk the rear camera follows these eyes around obstacles. */
export function walkPhotoCamera({ feetMm, eyeHeightMm, yawRad, pitchRad, fovDeg }: WalkPhotoPose): View3dCamera {
  const eye = { ...feetMm, z: feetMm.z + eyeHeightMm };
  // Match the walk's teleport target four metres ahead. Yaw turns left from north.
  const reachMm = 4000;
  const along = reachMm * Math.cos(pitchRad);
  const target = {
    x: eye.x - along * Math.sin(yawRad),
    y: eye.y + along * Math.cos(yawRad),
    z: eye.z + reachMm * Math.sin(pitchRad),
  };
  return { eye, target, up: { x: 0, y: 0, z: 1 }, fovDeg, orthoHeightMm: cameraPoseHeightMm({ eyeMm: eye, targetMm: target, fovDeg }) };
}
