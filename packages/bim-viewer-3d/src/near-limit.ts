/**
 * How close the perspective camera starts to draw. A depth buffer spends most of its steps
 * just past the near limit: at 0.15 m, one step is over 1 mm of depth at 60 m, so a roof's thin
 * layers flicker. Moving the limit out toward the nearest thing in view makes the steps finer
 * in proportion.
 */
import * as THREE from "three";
import { isInstancedMesh, isLine, isMesh, isPoints } from "./scene-objects";
import type { ViewCamera } from "./projection";

/** The limit when something is, or may be, right in front of the camera, metres. */
export const CLOSEST_NEAR_M = 0.15;

/** The limit's share of the way to the nearest thing: small, because marks and lines are drawn a little nearer than what they lie on. */
const NEAR_SHARE = 1 / 8;

const toView = new THREE.Matrix4();
const frustum = new THREE.Frustum();
const eye = new THREE.Vector3();
const forward = new THREE.Vector3();
const centre = new THREE.Vector3();
const half = new THREE.Vector3();
const bounds = new THREE.Box3();

/** The box around what `object` itself draws, in its own coordinates. Null when it draws nothing. */
function ownBox(object: THREE.Object3D): THREE.Box3 | null {
  if (!isMesh(object) && !isLine(object) && !isPoints(object)) return null;
  // A batch, like an instanced mesh, places its pieces with separate transforms.
  // Its geometry alone bounds the source shapes before they were placed.
  const shape = isInstancedMesh(object) || object instanceof THREE.BatchedMesh ? object : object.geometry;
  if (!shape.boundingBox) shape.computeBoundingBox();
  const box = shape.boundingBox;
  return box && !box.isEmpty() ? box : null;
}

/** Puts the middle and half the size of `box`, moved by `matrix`, into `centre` and `half`. */
function placeBox({ min, max }: THREE.Box3, matrix: THREE.Matrix4): void {
  const e = matrix.elements;
  centre.addVectors(min, max).multiplyScalar(0.5).applyMatrix4(matrix);
  const x = (max.x - min.x) / 2, y = (max.y - min.y) / 2, z = (max.z - min.z) / 2;
  half.set(
    Math.abs(e[0]) * x + Math.abs(e[4]) * y + Math.abs(e[8]) * z,
    Math.abs(e[1]) * x + Math.abs(e[5]) * y + Math.abs(e[9]) * z,
    Math.abs(e[2]) * x + Math.abs(e[6]) * y + Math.abs(e[10]) * z,
  );
}

/**
 * The farthest near limit that surely cuts nothing off, for a camera whose own limit is
 * `CLOSEST_NEAR_M`. It reads each drawn object's box, as three.js does to skip what is out of
 * view, and stops at the first one too close to gain anything. Matrices must be up to date.
 */
export function nearLimit(root: THREE.Object3D, camera: THREE.PerspectiveCamera): number {
  frustum.setFromProjectionMatrix(toView.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
  eye.setFromMatrixPosition(camera.matrixWorld);
  forward.setFromMatrixColumn(camera.matrixWorld, 2).negate().normalize();
  // Something at a distance is at least this much of it deep, out in the corner of the view.
  const e = camera.projectionMatrix.elements;
  const corner = 1 / Math.hypot(1, 1 / e[0], 1 / e[5]);
  const tooClose = CLOSEST_NEAR_M / NEAR_SHARE;
  let nearest = Infinity;

  const measure = (object: THREE.Object3D): void => {
    // The sky is always drawn behind everything.
    if (object.userData.isPhysicalSky === true) return;
    const sprite = object instanceof THREE.Sprite;
    if (sprite) {
      centre.setFromMatrixPosition(object.matrixWorld);
    } else {
      const box = ownBox(object);
      if (!box) return;
      placeBox(box, object.matrixWorld);
    }
    const middle = (centre.x - eye.x) * forward.x + (centre.y - eye.y) * forward.y + (centre.z - eye.z) * forward.z;
    if (sprite) {
      // A marker can overlap the view even when its centre is offscreen. Its whole face is at one depth.
      if (middle > 0 && middle <= camera.far) nearest = Math.min(nearest, middle);
      return;
    }
    const reach = Math.abs(forward.x) * half.x + Math.abs(forward.y) * half.y + Math.abs(forward.z) * half.z;
    if (middle - reach >= nearest || middle + reach <= 0) return;
    bounds.min.subVectors(centre, half);
    bounds.max.addVectors(centre, half);
    const depth = Math.max(middle - reach, bounds.distanceToPoint(eye) * corner);
    if (depth < nearest && frustum.intersectsBox(bounds)) nearest = depth;
  };
  const visit = (object: THREE.Object3D): void => {
    if (!object.visible || nearest <= tooClose) return;
    measure(object);
    for (const child of object.children) visit(child);
  };
  visit(root);
  return Number.isFinite(nearest) ? Math.max(CLOSEST_NEAR_M, nearest * NEAR_SHARE) : CLOSEST_NEAR_M;
}

/**
 * Draws one frame with the limit moved out as far as the scene allows, then puts the limit
 * back. Picking, streaming of linked models and saved views always see the camera's own limit.
 * World matrices are brought up to date once, here, and not again by each render inside `draw`.
 */
export function drawWithNearLimit<T>(scene: THREE.Scene, camera: ViewCamera, draw: () => T): T {
  if (!(camera instanceof THREE.PerspectiveCamera)) return draw();
  const own = camera.near;
  const auto = scene.matrixWorldAutoUpdate;
  if (auto) scene.updateMatrixWorld();
  camera.updateMatrixWorld();
  camera.near = nearLimit(scene, camera);
  camera.updateProjectionMatrix();
  scene.matrixWorldAutoUpdate = false;
  try {
    return draw();
  } finally {
    scene.matrixWorldAutoUpdate = auto;
    camera.near = own;
    camera.updateProjectionMatrix();
  }
}
