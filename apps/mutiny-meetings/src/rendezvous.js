import { Box3, Ray, Triangle, Vector3 } from "three";
import { BUILTIN_VIEW_M, readPose } from "../pose.ts";
import { DEFAULT_GAME_WALK_CONFIG, resolveGroundHeight } from "@permitzip/bim-viewer-3d/game-runtime";

const { eyeHeightM, crouchEyeHeightM, collisionRadiusM: radius } = DEFAULT_GAME_WALK_CONFIG;
const distance = 1.6;
const offsets = [0, 1, -1, 2, -2, 3, -3, 4];
const footprint = [
  [radius, radius],
  [-radius, radius],
  [-radius, -radius],
  [radius, -radius],
];

// A jump has no movement sweep. Test the entire standing volume, including
// low furniture, and the view to the other avatar even for one-sided faces.
function clearLanding(foot, target, colliders) {
  const eye = new Vector3(foot.x, foot.y + eyeHeightM, foot.z);
  const body = new Box3(
    new Vector3(foot.x - radius, foot.y + 0.03, foot.z - radius),
    new Vector3(foot.x + radius, eye.y + 0.2, foot.z + radius),
  );
  const sight = new Ray(eye, target.clone().sub(eye).normalize());
  const end = eye.distanceToSquared(target);
  const triangle = new Triangle();
  const hit = new Vector3();
  for (const { geometry, matrixWorld } of colliders) {
    const positions = geometry.attributes.position;
    const index = geometry.index;
    const count = index?.count ?? positions.count;
    for (let i = 0; i < count; i += 3) {
      if (index)
        triangle.setFromAttributeAndIndices(positions, index.getX(i), index.getX(i + 1), index.getX(i + 2));
      else triangle.setFromAttributeAndIndices(positions, i, i + 1, i + 2);
      const { a, b, c } = triangle;
      a.applyMatrix4(matrixWorld);
      b.applyMatrix4(matrixWorld);
      c.applyMatrix4(matrixWorld);
      if (
        body.intersectsTriangle(triangle) ||
        (sight.intersectTriangle(a, b, c, false, hit) && eye.distanceToSquared(hit) <= end)
      )
        return false;
    }
  }
  return true;
}

// Only a local user gesture calls this. A pose is a hint about which part of
// the active collider index to search, never an instruction to set the camera.
export function goToPeer(walk, camera, value, reach = BUILTIN_VIEW_M) {
  const pose = readPose(value, reach);
  if (!walk.isActive() || !pose || pose.eyeHeight < crouchEyeHeightM || pose.eyeHeight > eyeHeightM)
    return false;

  // One local query, at most eight candidates. Decline unusually dense areas
  // before doing repeated ray tests against potentially untrusted geometry.
  const nearby = walk.collidersNear(pose.x, pose.z, distance + radius);
  let triangles = 0;
  for (const { geometry } of nearby) {
    triangles += (geometry.index?.count ?? geometry.attributes.position.count) / 3;
    if (triangles > 24000) return false;
  }
  const target = new Vector3(pose.x, pose.y, pose.z);
  const ground = resolveGroundHeight(target, pose.y, nearby);
  if (ground === null || Math.abs(ground - pose.y) > 0.1) return false;
  target.y += pose.eyeHeight;
  for (const offset of offsets) {
    const angle = pose.yaw + (offset * Math.PI) / 4;
    const foot = new Vector3(
      pose.x - Math.sin(angle) * distance,
      ground,
      pose.z - Math.cos(angle) * distance,
    );
    const y = resolveGroundHeight(foot, ground, nearby);
    if (y === null || Math.abs(y - ground) > 0.1) continue;
    foot.y = y;
    const supported = footprint.every(([dx, dz]) => {
      const level = resolveGroundHeight(new Vector3(foot.x + dx, y, foot.z + dz), y, nearby);
      return level !== null && Math.abs(level - y) < 0.03;
    });
    if (!supported || !clearLanding(foot, target, nearby)) continue;

    camera.position.set(foot.x, y + eyeHeightM, foot.z);
    camera.lookAt(target);
    walk.resetFromCamera();
    return true;
  }
  return false;
}
