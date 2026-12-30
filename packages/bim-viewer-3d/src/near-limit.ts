/**
 * How close and how far the perspective camera draws, plus the site-scale depth profile.
 *
 * A 24-bit depth buffer spends most of its steps just past the near limit: at 0.15 m, one step
 * is over 1 mm of depth at 60 m, so a roof's thin layers flicker. Moving the near limit out
 * toward the nearest thing in view makes the steps finer in proportion.
 *
 * For kilometre-scale sites (scene or site-context radius > 1.5 km, or visible geometry beyond
 * 3 km), a fixed 3,000 m far plane clips distant context and 24-bit depth z-fights across the
 * site. The site-scale profile extends the far plane with safe headroom and activates hardware
 * reversed-Z (`EXT_clip_control` + float depth texture in WebGL2 post-processing) while keeping
 * Early-Z, MSAA, and byte-identical rendering for ordinary building models.
 */
import * as THREE from "three";
import type { SiteVisualContext } from "@permitzip/bim-kernel";
import { MM } from "./coords";
import { isInstancedMesh, isLine, isMesh, isPoints } from "./scene-objects";
import type { ViewCamera } from "./projection";

/** The limit when something is, or may be, right in front of the camera, metres. */
export const CLOSEST_NEAR_M = 0.15;

/** Default perspective far plane for ordinary building models, metres. */
export const DEFAULT_FAR_M = 3_000;

/** Scene/site-context extent radius (metres) above which the site-scale depth profile activates. */
export const SITE_SCALE_RADIUS_M = 1_500;

/** Minimum far plane (metres) once the site-scale depth profile is active. */
export const SITE_SCALE_MIN_FAR_M = 6_000;

/** Hard upper bound (metres) for the adaptive perspective far plane. */
export const MAX_ADAPTIVE_FAR_M = 100_000;

/** Multiplier applied beyond the farthest visible geometry so orbiting never clips the far edge. */
export const FAR_MARGIN_FACTOR = 1.25;

/** The limit's share of the way to the nearest thing: small, because marks and lines are drawn a little nearer than what they lie on. */
const NEAR_SHARE = 1 / 8;

export type DepthProfileMode = "standard" | "site-scale";

export interface DepthProfile {
  readonly mode: DepthProfileMode;
  readonly reversedDepth: boolean;
  readonly floatDepthTexture: boolean;
  readonly farM: number;
  readonly sceneRadiusM: number;
}

export interface DepthProfileOptions {
  /** Combined float64 radius (metres) of authored geometry, references, and site context. */
  readonly sceneRadiusM: number;
  /** Optional farthest visible distance from the camera (metres). */
  readonly farthestDistanceM?: number;
  /** Optional explicit signal that site context alone requires site-scale rendering. */
  readonly hasLargeSiteContext?: boolean;
  /** Whether the active renderer supports hardware reversed-Z (`EXT_clip_control` in WebGL2). */
  readonly supportsReversedDepth: boolean;
  /** Baseline far plane for ordinary building models (defaults to `DEFAULT_FAR_M`). */
  readonly baseFarM?: number;
}

export interface ClipLimits {
  readonly near: number;
  readonly far: number;
  readonly siteScale: boolean;
}

export interface ReversedDepthRendererLike {
  readonly capabilities?: {
    readonly isWebGL2?: boolean;
    readonly reversedDepthBuffer?: boolean;
  };
  readonly extensions?: {
    has(name: string): boolean;
  };
  readonly state?: {
    readonly buffers?: {
      readonly depth?: {
        getReversed?(): boolean;
        setReversed?(reversed: boolean): void;
      };
    };
  };
}

export interface ReversedDepthCameraLike {
  readonly reversedDepth?: boolean;
  _reversedDepth?: boolean;
  updateProjectionMatrix(): void;
}

const toView = new THREE.Matrix4();
const frustum = new THREE.Frustum();
const eye = new THREE.Vector3();
const forward = new THREE.Vector3();
const centre = new THREE.Vector3();
const half = new THREE.Vector3();
const bounds = new THREE.Box3();
const cornerPoint = new THREE.Vector3();

/**
 * Whether `renderer` can enable hardware reversed-Z depth without sacrificing Early-Z or MSAA.
 * In WebGL2 this requires `EXT_clip_control` and Three.js's `state.buffers.depth.setReversed`.
 */
export function supportsReversedDepthBuffer(renderer: ReversedDepthRendererLike | null | undefined): boolean {
  if (!renderer) return false;
  if (renderer.capabilities?.isWebGL2 !== true) return false;
  if (renderer.extensions?.has("EXT_clip_control") !== true) return false;
  return typeof renderer.state?.buffers?.depth?.setReversed === "function";
}

/**
 * Resolve `"standard"` vs `"site-scale"` depth profile from scene extent and GPU capability.
 * Ordinary building models (extent <= `SITE_SCALE_RADIUS_M` and farthest <= `baseFarM`) keep
 * `mode: "standard"`, `reversedDepth: false`, `floatDepthTexture: false`, and `farM: baseFarM`
 * so they render byte-identically.
 */
export function resolveDepthProfile(options: DepthProfileOptions): DepthProfile {
  const baseFarM =
    options.baseFarM !== undefined && Number.isFinite(options.baseFarM) && options.baseFarM > CLOSEST_NEAR_M
      ? options.baseFarM
      : DEFAULT_FAR_M;
  const sceneRadiusM =
    Number.isFinite(options.sceneRadiusM) && options.sceneRadiusM > 0 ? options.sceneRadiusM : 0;
  const farthestDistanceM =
    options.farthestDistanceM !== undefined &&
    Number.isFinite(options.farthestDistanceM) &&
    options.farthestDistanceM > 0
      ? options.farthestDistanceM
      : 0;

  const siteScale =
    sceneRadiusM > SITE_SCALE_RADIUS_M ||
    farthestDistanceM > baseFarM ||
    options.hasLargeSiteContext === true;

  if (!siteScale) {
    return {
      mode: "standard",
      reversedDepth: false,
      floatDepthTexture: false,
      farM: baseFarM,
      sceneRadiusM,
    };
  }

  // Looking from one edge of a site of radius R to the opposite edge spans 2*R.
  const requiredSpanM = Math.max(sceneRadiusM * 2, farthestDistanceM);
  const adaptedFarM = Math.min(
    MAX_ADAPTIVE_FAR_M,
    Math.max(baseFarM, SITE_SCALE_MIN_FAR_M, Math.ceil(requiredSpanM * FAR_MARGIN_FACTOR)),
  );
  const reversedDepth = options.supportsReversedDepth === true;

  return {
    mode: "site-scale",
    reversedDepth,
    floatDepthTexture: reversedDepth,
    farM: adaptedFarM,
    sceneRadiusM,
  };
}

/**
 * Toggle hardware reversed-Z depth on `renderer` and synchronize `cameras` projection matrices.
 * Returns `true` only when depth state or any camera's reversed-depth flag actually changed.
 * Never enables reversed-Z if the renderer lacks `EXT_clip_control`.
 */
export function applyReversedDepthMode(
  renderer: ReversedDepthRendererLike | null | undefined,
  cameras: readonly ReversedDepthCameraLike[],
  enabled: boolean,
): boolean {
  const canReverse = supportsReversedDepthBuffer(renderer);
  const target = enabled && canReverse;
  const depthBuf = renderer?.state?.buffers?.depth;
  const currentRenderer = depthBuf?.getReversed?.() === true;

  let changed = false;
  if (depthBuf?.setReversed && currentRenderer !== target) {
    depthBuf.setReversed(target);
    changed = true;
  }

  for (const cam of cameras) {
    const currentCam = cam.reversedDepth === true || cam._reversedDepth === true;
    if (currentCam !== target) {
      cam._reversedDepth = target;
      cam.updateProjectionMatrix();
      changed = true;
    }
  }

  return changed;
}

/**
 * Float64 spatial extent radius (metres from origin) of a `SiteVisualContext`
 * (`imageryDrape`, `surroundingMassing`, `scatterGroups`, `decals`).
 * Pure float64 arithmetic — never reads quantized display meshes.
 */
export function siteVisualContextRadiusM(vc: SiteVisualContext | undefined): number {
  if (!vc) return 0;
  let maxDistSq = 0;
  const consider = (xMm: number, yMm: number, zMm = 0): void => {
    if (!Number.isFinite(xMm) || !Number.isFinite(yMm) || !Number.isFinite(zMm)) return;
    const xm = xMm * MM;
    const ym = yMm * MM;
    const zm = zMm * MM;
    const d2 = xm * xm + ym * ym + zm * zm;
    if (d2 > maxDistSq) maxDistSq = d2;
  };

  if (vc.imageryDrape) {
    const b = vc.imageryDrape.boundsMm;
    consider(b.minX, b.minY);
    consider(b.maxX, b.minY);
    consider(b.maxX, b.maxY);
    consider(b.minX, b.maxY);
  }
  if (vc.surroundingMassing) {
    for (const m of vc.surroundingMassing) {
      const topZ = (m.baseElevationMm ?? 0) + (m.heightMm ?? 0);
      for (const pt of m.outline) {
        consider(pt.x, pt.y, topZ);
      }
    }
  }
  if (vc.scatterGroups) {
    for (const g of vc.scatterGroups) {
      for (const inst of g.instances) {
        consider(inst.x, inst.y, inst.z ?? 0);
      }
    }
  }
  if (vc.decals) {
    for (const d of vc.decals) {
      const halfW = (d.widthMm ?? 0) * 0.5;
      const halfH = (d.heightMm ?? 0) * 0.5;
      const reach = Math.hypot(halfW, halfH);
      const cx = d.positionMm.x;
      const cy = d.positionMm.y;
      const cz = d.positionMm.z;
      consider(cx + (cx >= 0 ? reach : -reach), cy + (cy >= 0 ? reach : -reach), cz);
    }
  }

  return Math.sqrt(maxDistSq);
}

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
 * Tests `box` against the 4 side planes and near plane of `f`, skipping the far plane (`planes[4]`),
 * so distant site geometry beyond `camera.far` is still measured accurately before `far` expands.
 */
function intersectsFrustumWithoutFar(f: THREE.Frustum, box: THREE.Box3): boolean {
  const planes = f.planes;
  for (let i = 0; i < 6; i++) {
    if (i === 4) continue; // plane 4 is always the far plane (standard and reversed-Z)
    const plane = planes[i];
    if (!plane) continue;
    cornerPoint.x = plane.normal.x > 0 ? box.max.x : box.min.x;
    cornerPoint.y = plane.normal.y > 0 ? box.max.y : box.min.y;
    cornerPoint.z = plane.normal.z > 0 ? box.max.z : box.min.z;
    if (plane.distanceToPoint(cornerPoint) < 0) return false;
  }
  return true;
}

/**
 * Computes both adaptive `near` and `far` clip planes for `camera` viewing `root` in a single
 * allocation-free traversal. For ordinary scenes within `camera.far`, `far` stays equal to
 * `camera.far` and `near` matches `nearLimit(root, camera)` exactly.
 */
export function clipLimits(root: THREE.Object3D, camera: THREE.PerspectiveCamera): ClipLimits {
  frustum.setFromProjectionMatrix(
    toView.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse),
    camera.coordinateSystem,
    camera.reversedDepth,
  );
  eye.setFromMatrixPosition(camera.matrixWorld);
  forward.setFromMatrixColumn(camera.matrixWorld, 2).negate().normalize();
  // Something at a distance is at least this much of it deep, out in the corner of the view.
  const e = camera.projectionMatrix.elements;
  const corner = 1 / Math.hypot(1, 1 / e[0], 1 / e[5]);
  const tooClose = CLOSEST_NEAR_M / NEAR_SHARE;
  let nearest = Infinity;
  let farthest = 0;

  const measure = (object: THREE.Object3D): void => {
    // The sky is always drawn behind everything.
    if (object.userData.isPhysicalSky === true) return;
    const sprite = object instanceof THREE.Sprite;
    if (sprite) {
      if (nearest <= tooClose) return;
      centre.setFromMatrixPosition(object.matrixWorld);
      const middle = (centre.x - eye.x) * forward.x + (centre.y - eye.y) * forward.y + (centre.z - eye.z) * forward.z;
      // A marker can overlap the view even when its centre is offscreen. Its whole face is at one depth.
      if (middle > 0 && middle <= camera.far) nearest = Math.min(nearest, middle);
      return;
    }
    const box = ownBox(object);
    if (!box) return;
    placeBox(box, object.matrixWorld);
    const middle = (centre.x - eye.x) * forward.x + (centre.y - eye.y) * forward.y + (centre.z - eye.z) * forward.z;
    const reach = Math.abs(forward.x) * half.x + Math.abs(forward.y) * half.y + Math.abs(forward.z) * half.z;
    const maxDepth = middle + reach;
    // An off-screen or unreachable reference must not spend the building's depth precision.
    if (maxDepth <= 0 || middle - reach > MAX_ADAPTIVE_FAR_M) return;
    const extendsRange = maxDepth > farthest && (maxDepth > camera.far || maxDepth > SITE_SCALE_RADIUS_M);
    const nearer = nearest > tooClose && middle - reach < nearest;
    if (!extendsRange && !nearer) return;
    bounds.min.subVectors(centre, half);
    bounds.max.addVectors(centre, half);
    const depth = nearer ? Math.max(middle - reach, bounds.distanceToPoint(eye) * corner) : Infinity;
    if (!extendsRange && depth >= nearest) return;
    if (!intersectsFrustumWithoutFar(frustum, bounds)) return;
    if (extendsRange) farthest = maxDepth;
    if (depth < nearest) nearest = depth;
  };
  const visit = (object: THREE.Object3D): void => {
    if (!object.visible) return;
    measure(object);
    for (const child of object.children) visit(child);
  };
  visit(root);

  const far =
    farthest > camera.far
      ? Math.min(MAX_ADAPTIVE_FAR_M, Math.max(camera.far, Math.ceil(farthest * FAR_MARGIN_FACTOR)))
      : camera.far;
  const near = Number.isFinite(nearest) ? Math.max(CLOSEST_NEAR_M, nearest * NEAR_SHARE) : CLOSEST_NEAR_M;
  return {
    near,
    far,
    siteScale: far > DEFAULT_FAR_M || farthest > SITE_SCALE_RADIUS_M,
  };
}

/**
 * The farthest near limit that surely cuts nothing off, for a camera whose own limit is
 * `CLOSEST_NEAR_M`. It reads each drawn object's box, as three.js does to skip what is out of
 * view, and stops at the first one too close to gain anything. Matrices must be up to date.
 */
export function nearLimit(root: THREE.Object3D, camera: THREE.PerspectiveCamera): number {
  frustum.setFromProjectionMatrix(
    toView.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse),
    camera.coordinateSystem,
    camera.reversedDepth,
  );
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
 * Draws one frame with adaptive near/far clip limits fitted to the scene, then restores the
 * camera's own limits. Picking, streaming of linked models and saved views always see the
 * camera's own limits. World matrices are brought up to date once, here, and not again by each
 * render inside `draw`.
 */
export function drawWithNearLimit<T>(scene: THREE.Scene, camera: ViewCamera, draw: () => T): T {
  if (!(camera instanceof THREE.PerspectiveCamera)) return draw();
  const ownNear = camera.near;
  const ownFar = camera.far;
  const auto = scene.matrixWorldAutoUpdate;
  if (auto) scene.updateMatrixWorld();
  camera.updateMatrixWorld();
  const { near, far } = clipLimits(scene, camera);
  camera.near = near;
  camera.far = far;
  camera.updateProjectionMatrix();
  scene.matrixWorldAutoUpdate = false;
  try {
    return draw();
  } finally {
    scene.matrixWorldAutoUpdate = auto;
    camera.near = ownNear;
    camera.far = ownFar;
    camera.updateProjectionMatrix();
  }
}
