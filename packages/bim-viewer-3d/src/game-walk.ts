import * as THREE from "three";
import { DEFAULT_WALKER_BODY, WALK_MAX_PITCH_RAD, walkerBody, type WalkerAbility, type WalkerBody, type WalkProfile } from "@permitzip/bim-kernel";
import { ColliderSpatialIndex, interactionHit } from "./collider-index";
import { keptByPlanes } from "./crop-box";
import { standsAcross, supportAcross } from "./footing";
import { placeOfHit } from "./solid-batch";
import type { HandHold } from "./walk-grip";
import { clearAhead, findHold, findLeanBeyond, findLedge, GUARD_M, handhold, HOLD_DISTANCE_M, holds, ledgeHold, roomNear, roomOf, type Climbable, type Climber, type HandRange, type Hold, type Leans, type Ledge, type Standing } from "./walk-climb";
import { KEY_TILT_RADPS, KEY_TURN_RADPS, onWalkFocusLost, WALK_SPEED_WHEEL_LOG_STEP } from "./walk";
import { arrowsBelongTo, dialogOwnsWalkKey, GAME_WALK_ACTIONS, isTyping, lookKeyOf, walkKeyOf, type LookKey, type WalkKey } from "./walk-keys";
import { wheelMagnification, WheelSourceTracker, WHEEL_STREAM_GAP_MS } from "./wheel-zoom";
import type { CameraModeClaim } from "./viewer";

/**
 * First-person architectural walkthrough controller with pointer-lock look
 * (plus drag-to-look fallback), floor/stair height snapping, and wall-sliding
 * horizontal collision detection.
 *
 * Pure collision helpers (`resolveGroundHeight`, `resolveHorizontalSlide`) are
 * exported separately for deterministic Node unit testing without a DOM.
 */

/** Return the allowed XZ displacement in metres. Treat the live camera and scratch delta as read-only. */
export type HorizontalResolver = ((
  origin: THREE.Vector3,
  desiredDelta: THREE.Vector3,
  colliders: readonly THREE.Object3D[],
  radiusM: number,
  spatialIndex: ColliderSpatialIndex | undefined,
  footY: number,
) => THREE.Vector3) & {
  /** Preferred travel between ground samples. Omit for one sweep per frame. */
  readonly supportIntervalM?: number;
};

/** The kernel's walker body in metres, and how this screen looks round. */
export interface GameWalkConfig {
  /** Standing eye height above finished floor in metres (default 1.65 m). */
  readonly eyeHeightM: number;
  /** Crouched eye height above finished floor in metres (default 1.15 m). */
  readonly crouchEyeHeightM: number;
  /** Normal walking speed in metres per second (default 3.2 m/s). */
  readonly walkSpeedMps: number;
  /** Sprinting speed (Shift held) in metres per second (default 9.6 m/s, three times a walk). */
  readonly sprintSpeedMps: number;
  /** Crouched speed in metres per second (default 1.7 m/s). A crouched walker never sprints. */
  readonly crouchSpeedMps: number;
  /** Up and down a ladder, metres per second (default 1.4 m/s). */
  readonly ladderSpeedMps: number;
  /** Leaving the floor in a jump, metres per second (default 3.6 m/s). */
  readonly jumpSpeedMps: number;
  /** What pulls a walker down, metres per second squared (default 9.81). A bounce is thrown against the same. */
  readonly gravityMps2: number;
  /** Horizontal body collision clearance radius in metres (default 0.32 m). */
  readonly collisionRadiusM: number;
  /** Maximum climbable stair riser / threshold step height in metres (default 0.45 m). */
  readonly maxStepUpM: number;
  /** The highest ledge a walker pulls up onto from the floor, in metres (default 2.2 m). */
  readonly ledgeM: number;
  /** Overrides the default eye-level wall slide. Ground snapping still uses maxStepUpM. */
  readonly resolveHorizontal?: HorizontalResolver;
  /** What this walker may do (default: everything). */
  readonly abilities: WalkerBody["abilities"];
  /** Mouse look angular sensitivity in radians per CSS pixel (default 0.0022). */
  readonly lookSensitivity: number;
  /** Keep the cursor visible and continue looking at the edges. Default Walk binds click to pointer lock. */
  readonly cursorMode?: "visible" | "capture";
}

/** A body as the controller uses it. */
function configOf(body: WalkerBody): Omit<GameWalkConfig, "lookSensitivity"> {
  return {
    eyeHeightM: body.eyeHeightMm / 1000,
    crouchEyeHeightM: body.crouchEyeHeightMm / 1000,
    walkSpeedMps: body.walkMmPerSec / 1000,
    sprintSpeedMps: body.sprintMmPerSec / 1000,
    crouchSpeedMps: body.crouchMmPerSec / 1000,
    ladderSpeedMps: body.ladderMmPerSec / 1000,
    jumpSpeedMps: body.jumpMmPerSec / 1000,
    gravityMps2: body.gravityMmPerSec2 / 1000,
    collisionRadiusM: body.radiusMm / 1000,
    maxStepUpM: body.maxStepMm / 1000,
    ledgeM: body.ledgeMm / 1000,
    abilities: body.abilities,
  };
}

/** The controller's settings for the body a view gives its walkers. */
export function gameWalkConfig(profile: WalkProfile): Partial<GameWalkConfig> {
  const body = walkerBody(profile);
  return { ...configOf(body), ...(profile.bandsMm ? { resolveHorizontal: bandedHorizontalResolver({ bands: profile.bandsMm, maxStepMm: body.maxStepMm }) } : {}) };
}

export const DEFAULT_GAME_WALK_CONFIG: GameWalkConfig = { ...configOf(DEFAULT_WALKER_BODY), lookSensitivity: 0.0022 };

/** Scale each axis independently so a stationary cursor can keep turning even in a corner. */
function edgeRate(offset: number, size: number): number {
  const band = Math.min(92, size * 0.12);
  if (band <= 0) return 0;
  const depth = 1 - Math.min(offset, size - offset) / band;
  return 720 * Math.sign(offset - size / 2) * THREE.MathUtils.clamp(depth, 0, 1);
}

/** A frame walks at most this long: the same as the viewer's own limit on a frame (`nextFrameDelta`), so at under 4 frames a second people and everything else slow down together. */
const MAX_STEP_DELTA_SEC = 0.25;
/** Turning at the screen's edge has no slices to stop in, so a slow frame turns less rather than too far. */
const MAX_TURN_DELTA_SEC = 0.1;
/** How quickly the eyes get up to the arrow keys' speed and stop. */
const KEY_LOOK_RATE = 16;
/** A resolver that asks for closer looks at the floor gets at most this many more in each tenth of a second. */
const MAX_SUPPORT_STEPS = 8;
/** A longer frame is walked in slices no longer than this, so a walk goes the same way at any frame rate. */
const SLICE_SEC = 1 / 60;
/**
 * The floor under a walker is looked up at least this often along their way, at any speed, so no gap wider than this is
 * crossed unseen. A narrower one than FOOT_SPAN_M is stood across. The gap between a landing and its ladder, about
 * 0.17 m, is neither.
 */
const TREAD_SAMPLE_M = 0.1;
/** No slice goes further: 48 m/s, above the fastest sprint. It bounds the lookups a frame can take. */
const MAX_SLICE_M = 0.8;
const SOLE_RADIUS_M = 0.12;
/** Feet rest on both sides of a gap up to this wide: a seam, a grate, springs. */
const FOOT_SPAN_M = 0.135;
const MAX_GROUND_DROP_M = 24;
const RAY_EPS = 1e-3;
/** The part of their radius people have at least while they walk along a wall. */
const WALKING_ROOM = 0.75;
const GROUND_SMOOTH_RATE = 18;
/** A crouch starts gently, falls fast and settles without a bounce, in about a quarter of a second. */
const CROUCH_RATE = 18;
const MOVE_SMOOTH_RATE = 18;
/** Off the floor there is nothing to push against: a jump keeps its way, and steering only bends it. */
const AIR_STEER_RATE = 5;
const AIR_DRIFT_RATE = 0.4;
/** A jump pressed this long before landing is taken on landing. */
const JUMP_EARLY_SECONDS = 0.12;
/** The part of a landing's speed the knees take, and the most they take: a jump bends them about 6 cm, a long drop 12 cm. */
const KNEES = 0.8;
const MAX_KNEES_MPS = 6;
/** The lowest eyes a shared walk carries. Someone shorter bends their knees less, and never to below this. */
const LOWEST_EYE_M = 0.1;
/** Reaching a sprint, and the wider view that goes with it. */
const SPRINT_RATE = 10;
const SPRINT_VIEW_RATE = 8;
/** At a full sprint the lens zooms out this much: a 60° view opens to about 65°. */
const SPRINT_ZOOM_OUT = 0.1;

const DOUBLE_TAP_MS = 300;
const HEAD_CLEARANCE_M = 0.12;
/** Once off the floor, a ledge is this much nearer than the highest a walker reaches from it. */
const LEDGE_JUMP_M = 0.65;
/** Ladders are looked for this often, and only while pushing forward. */
const HOLD_LOOK_SECONDS = 0.1;
/** After letting go, nothing is grabbed again for this long. */
const LET_GO_SECONDS = 0.5;
const LET_GO_MPS = 0.4;
const ease = (t: number) => THREE.MathUtils.smoothstep(t, 0, 1);

/** Which way a climber faces, level and one metre long. */
type Facing = Climber["dir"];
/** A ledge someone is on their way up to: where they will stand on it, in the axes of what it belongs to, and now in the scene as `frame`'s position. */
interface Edge {
  readonly on: THREE.Object3D;
  readonly at: THREE.Vector3;
  readonly frame: THREE.Object3D;
}
/** Moving onto a ledge or ladder, or holding on to one. */
type Climb =
  | { readonly from: THREE.Vector3; readonly to: THREE.Vector3; readonly seconds: number; elapsed: number; readonly then: { readonly hold: Hold; readonly dir: Facing } | null; readonly edge: Edge | null }
  | { readonly hold: Hold; readonly dir: Facing };
const DOWN_DIR = new THREE.Vector3(0, -1, 0);

export { ColliderSpatialIndex };

const SHARED_GROUND_RAYCASTER = new THREE.Raycaster();
const SHARED_GROUND_ORIGIN = new THREE.Vector3();
const FLOOR_RAYCASTER = new THREE.Raycaster();
const FLOOR_ORIGIN = new THREE.Vector3();
/** Feet can be this far into a floor they are looked under for. */
const OVER_FEET_M = 0.1;
const SWEEP_DIRECTION = new THREE.Vector3();
const SHARED_HORIZ_RAYCASTER = new THREE.Raycaster();
const SHARED_HORIZ_ORIGIN = new THREE.Vector3();
const SHARED_NORMAL_MATRIX = new THREE.Matrix3();
const SHARED_INSTANCE_WORLD = new THREE.Matrix4();

function isPickableCollider(obj: THREE.Object3D): boolean {
  let cur: THREE.Object3D | null = obj;
  while (cur) {
    if (!cur.visible) return false;
    if (cur.userData && cur.userData.nonPickable === true) return false;
    cur = cur.parent;
  }
  return true;
}

function prepareColliders(colliders: readonly THREE.Object3D[]): THREE.Object3D[] {
  const active: THREE.Object3D[] = [];
  for (let i = 0; i < colliders.length; i++) {
    const obj = colliders[i];
    if (!obj || !obj.visible) continue;
    if (obj.userData && obj.userData.nonPickable === true) continue;
    obj.updateMatrixWorld(false);
    active.push(obj);
  }
  return active;
}

/**
 * Raycast downward from `currentFootY + maxStepUpM` (or `origin.y + maxStepUpM`
 * when `origin.y` is at foot level) against `colliders` (floors, slabs, stairs,
 * site terrain) to snap eye/foot elevation across rooms and up/down stairs while
 * ignoring ceilings above `maxStepUpM`.
 */
export function resolveGroundHeight(
  origin: THREE.Vector3,
  currentFootY: number,
  colliders: readonly THREE.Object3D[],
  maxStepUpM: number = DEFAULT_GAME_WALK_CONFIG.maxStepUpM,
  spatialIndex?: ColliderSpatialIndex,
): number | null {
  const useIndex = spatialIndex !== undefined && spatialIndex.size() > 0;
  const active = useIndex ? spatialIndex.forRays(origin.x, origin.z, 0.35) : prepareColliders(colliders);
  if (active.length === 0) return null;

  const stepUp = Number.isFinite(maxStepUpM) && maxStepUpM > 0 ? maxStepUpM : DEFAULT_GAME_WALK_CONFIG.maxStepUpM;
  const baseFootY = Number.isFinite(currentFootY) ? currentFootY : origin.y;
  const maxReachY = baseFootY + stepUp;
  const startY = maxReachY + RAY_EPS;

  SHARED_GROUND_ORIGIN.set(origin.x, startY, origin.z);
  SHARED_GROUND_RAYCASTER.set(SHARED_GROUND_ORIGIN, DOWN_DIR);
  SHARED_GROUND_RAYCASTER.near = 0;
  SHARED_GROUND_RAYCASTER.far = stepUp + MAX_GROUND_DROP_M + RAY_EPS;
  const hits = SHARED_GROUND_RAYCASTER.intersectObjects(active, !useIndex);

  for (let i = 0; i < hits.length; i++) {
    const hit = hits[i];
    if (!hit) continue;
    if (!useIndex && !isPickableCollider(hit.object)) continue;
    if (hit.point.y <= maxReachY + RAY_EPS) {
      return hit.point.y;
    }
  }
  return null;
}

interface HorizontalSweepHit {
  readonly distance: number;
  readonly normal: THREE.Vector3;
}

/** A rail runs across the way, so one ray at each height finds it. */
const STRAIGHT_AHEAD = [0] as const;

function sweepHorizontalRays(
  originX: number,
  probeHeights: readonly number[],
  originZ: number,
  dir: THREE.Vector3,
  moveLen: number,
  radius: number,
  colliders: readonly THREE.Object3D[],
  recursive: boolean,
  maxStepY?: number,
  guardHeights: readonly number[] = [],
): HorizontalSweepHit | null {
  const maxDistance = moveLen + radius + RAY_EPS;
  const perpX = -dir.z;
  const perpZ = dir.x;
  const shoulderOffset = radius * 0.72;
  const lateralOffsets = [0, -shoulderOffset, shoulderOffset];

  let bestDist = Infinity;
  let bestNormal: THREE.Vector3 | null = null;

  const bodyProbes = probeHeights.length;
  for (let hIdx = 0; hIdx < bodyProbes + guardHeights.length; hIdx++) {
    const py = probeHeights[hIdx] ?? guardHeights[hIdx - bodyProbes];
    if (py === undefined) continue;
    for (const lat of hIdx < bodyProbes ? lateralOffsets : STRAIGHT_AHEAD) {
      SHARED_HORIZ_ORIGIN.set(originX + perpX * lat, py, originZ + perpZ * lat);
      const reach = lat === 0 ? maxDistance : Math.max(radius, maxDistance - radius * 0.15);
      SHARED_HORIZ_RAYCASTER.set(SHARED_HORIZ_ORIGIN, dir);
      SHARED_HORIZ_RAYCASTER.near = 0;
      SHARED_HORIZ_RAYCASTER.far = reach;

      const hits = SHARED_HORIZ_RAYCASTER.intersectObjects(colliders as THREE.Object3D[], recursive);
      for (let i = 0; i < hits.length; i++) {
        const hit = hits[i];
        if (!hit) continue;
        if (recursive && !isPickableCollider(hit.object)) continue;
        if (hit.distance >= bestDist) break;

        const worldNormal = new THREE.Vector3();
        if (hit.face) {
          SHARED_NORMAL_MATRIX.getNormalMatrix(placeOfHit(hit, SHARED_INSTANCE_WORLD));
          worldNormal.copy(hit.face.normal).applyMatrix3(SHARED_NORMAL_MATRIX);
          // A band can meet a ramp inside the body's clearance radius. Let the
          // ground probe handle floor-like faces within reach at the end of
          // this move. Keep looking for a blocking face behind the ramp.
          if (maxStepY !== undefined && worldNormal.y > Math.hypot(worldNormal.x, worldNormal.z)) {
            const risePerMetre = -worldNormal.dot(dir) / worldNormal.y;
            if (py + (moveLen - hit.distance) * risePerMetre <= maxStepY) continue;
          }
          worldNormal.y = 0;
        }
        if (worldNormal.lengthSq() < 1e-6) {
          // Fallback: opposite of travel direction when hitting a vertical edge/degenerate face
          worldNormal.set(-dir.x, 0, -dir.z);
        }
        worldNormal.normalize();
        // Ensure normal opposes travel direction (handles DoubleSide walls cleanly)
        if (worldNormal.dot(dir) > 0) {
          worldNormal.negate();
        }

        bestDist = hit.distance;
        bestNormal = worldNormal;
        break;
      }
    }
  }

  if (!bestNormal || !Number.isFinite(bestDist)) return null;
  return { distance: bestDist, normal: bestNormal };
}

/**
 * Resolve horizontal movement `(desiredDelta.x, 0, desiredDelta.z)` against
 * architectural wall/partition colliders using multi-height, shoulder-width
 * horizontal raycasts and tangent wall-sliding so walking diagonally into a
 * wall glides along its face while straight collisions stop cleanly at
 * `radiusM` and open doorways pass unimpeded. With `footY` it also stops at a
 * guard rail 35 mm or thicker, unless the walker is small enough to pass under.
 */
export function resolveHorizontalSlide(
  origin: THREE.Vector3,
  desiredDelta: THREE.Vector3,
  colliders: readonly THREE.Object3D[],
  radiusM: number = DEFAULT_GAME_WALK_CONFIG.collisionRadiusM,
  spatialIndex?: ColliderSpatialIndex,
  footY?: number,
): THREE.Vector3 {
  const y = origin.y;
  const guard = footY === undefined ? undefined : GUARD_M.map((up) => footY + up).filter((at) => at <= y);
  return slideAtHeights(origin, desiredDelta, colliders, radiusM, spatialIndex, y >= 1.0 ? [y, y - 0.45] : [y, y + 0.35], undefined, guard);
}

export interface BandedHorizontalOptions {
  /** Discrete ray heights above the foot in mm. Thin objects between samples can be missed. */
  readonly bands: readonly number[];
  /** Inclusive step-over limit in mm. Set maxStepUpM separately for vertical snapping. */
  readonly maxStepMm: number;
}

/** Replace eye-level probes with a foot-relative profile, keeping shoulder and corner sweeps. */
export function bandedHorizontalResolver({ bands, maxStepMm }: BandedHorizontalOptions): HorizontalResolver {
  if (!Number.isFinite(maxStepMm) || maxStepMm < 0 || bands.some(h => !Number.isFinite(h) || h < 0)) {
    throw new RangeError("Walk probe heights and step limit must be finite non-negative millimetres");
  }
  // Sample just above the climbable edge even when the first body ray is much higher.
  // One micrometre clears float32 box edges without using the full 1 mm wall backoff.
  const offsets = [maxStepMm / 1000 + 1e-6, ...bands.filter(h => h > maxStepMm).map(h => h / 1000)];
  const resolve: HorizontalResolver = (origin, delta, colliders, radiusM, spatialIndex, footY) =>
    slideAtHeights(origin, delta, colliders, radiusM, spatialIndex, offsets.map(h => footY + h), footY + maxStepMm / 1000);
  // Aim for one step of rise on a 1:10 slope, leaving headroom on a 1:12 ramp.
  // This controls sampling only. Each sweep still enforces the full curb check.
  return Object.assign(resolve, { supportIntervalM: 10 * maxStepMm / 1000 });
}

function slideAtHeights(
  origin: THREE.Vector3,
  desiredDelta: THREE.Vector3,
  colliders: readonly THREE.Object3D[],
  radiusM: number,
  spatialIndex: ColliderSpatialIndex | undefined,
  probeHeights: readonly number[],
  maxStepY?: number,
  guardHeights?: readonly number[],
): THREE.Vector3 {
  const horiz = new THREE.Vector3(desiredDelta.x, 0, desiredDelta.z);
  const moveLen = horiz.length();
  if (!Number.isFinite(moveLen) || moveLen < 1e-6) {
    return new THREE.Vector3(0, 0, 0);
  }
  const radius = Number.isFinite(radiusM) && radiusM > 0 ? radiusM : DEFAULT_GAME_WALK_CONFIG.collisionRadiusM;
  const useIndex = spatialIndex !== undefined && spatialIndex.size() > 0;
  const active = useIndex
    ? spatialIndex.forRays(origin.x, origin.z, moveLen + radius + 0.6)
    : prepareColliders(colliders);
  if (active.length === 0) return horiz;

  const moveDir = horiz.clone().divideScalar(moveLen);

  const primaryHit = sweepHorizontalRays(
    origin.x,
    probeHeights,
    origin.z,
    moveDir,
    moveLen,
    radius,
    active,
    !useIndex,
    maxStepY,
    guardHeights,
  );
  if (!primaryHit) {
    return horiz;
  }

  // Keep perpendicular clearance >= radius along angled wall contact
  const cosIncidence = Math.max(0.18, Math.abs(moveDir.dot(primaryHit.normal)));
  const backoff = Math.min(primaryHit.distance, radius / cosIncidence + RAY_EPS);
  const safeAdvanceDist = Math.max(0, Math.min(moveLen, primaryHit.distance - backoff));
  const advance = moveDir.clone().multiplyScalar(safeAdvanceDist);

  // Project remaining displacement onto the wall tangent plane for smooth sliding
  const remaining = horiz.clone().sub(advance);
  const intoWall = remaining.dot(primaryHit.normal);
  const slide =
    intoWall < 0
      ? remaining.clone().addScaledVector(primaryHit.normal, -intoWall)
      : remaining.clone();
  slide.y = 0;

  const slideLen = slide.length();
  if (slideLen < 1e-5) {
    return advance;
  }

  // Secondary sweep along the wall tangent prevents sliding through an intersecting corner wall
  const slideDir = slide.clone().divideScalar(slideLen);
  const slideHit = sweepHorizontalRays(
    origin.x + advance.x,
    probeHeights,
    origin.z + advance.z,
    slideDir,
    slideLen,
    radius,
    active,
    !useIndex,
    maxStepY,
    guardHeights,
  );

  if (!slideHit) {
    return advance.add(slide);
  }

  const slideCos = Math.max(0.18, Math.abs(slideDir.dot(slideHit.normal)));
  const slideBackoff = Math.min(slideHit.distance, radius / slideCos + RAY_EPS);
  const safeSlideDist = Math.max(0, Math.min(slideLen, slideHit.distance - slideBackoff));
  return advance.addScaledVector(slideDir, safeSlideDist);
}

/** How much of a line of sight is tested at once. */
const LOOK_STRETCH_M = 16;
/** As far away as a walker can point at something. */
export const POINT_REACH_M = 200;

/**
 * First-person game-style architectural walkthrough controller.
 *
 * Supports pointer-lock mouse look (clicking the canvas engages pointer lock
 * when supported, with drag-to-look fallback when unavailable), WASD
 * movement, arrow keys to look, Shift sprint, C crouch toggle, Escape exit, floor/stair snapping,
 * and smooth wall-sliding collision.
 */
export class GameWalkController {
  private config: GameWalkConfig;
  private active = false;
  private navigationPaused = false;
  private pointerLocked = false;
  private crouched = false;
  private readonly sprintKeys = new Set<string>();
  private get sprinting(): boolean {
    return this.sprintKeys.size > 0 && this.config.abilities.sprint;
  }
  private flying = false;
  private airborne = false;
  private verticalSpeed = 0;
  /** Seconds left in which a jump already asked for is still taken. */
  private jumpSoon = 0;
  /** The knees are still taking a landing, which slows nobody as a crouch does. */
  private landing = false;
  /** 0 at a walk, 1 at a full sprint. */
  private sprintPace = 0;
  private sprintView = 0;
  private baseZoom = 1;
  private reducedMotion: MediaQueryList | null = null;
  private spaceHeld = false;
  private lastSpaceAt = -Infinity;
  private readonly takeoff = new THREE.Vector3();
  private climb: Climb | null = null;
  private riding = false;
  private sinceHoldLook = Infinity;
  private climbRest = 0;
  /** Met something overhead or underneath in flight during this frame. */
  private levelled = false;
  /** The key that carried a walker over an edge onto a ladder goes on taking them down until it comes up. */
  private climbDown = false;
  private climbable: Climbable | undefined;
  private readonly nextAt = new THREE.Vector3();
  private onFlight: ((active: boolean) => void) | null = null;
  private draggingLook = false;
  /** Where the pointer's travel goes while a hand has hold of something. */
  private grip: ((right: number, down: number) => void) | null = null;
  private lastDragX = 0;
  private lastDragY = 0;

  private camera: THREE.PerspectiveCamera | null = null;
  private domElement: HTMLElement | null = null;
  private getColliders: (() => readonly THREE.Object3D[]) | null = null;
  private onExit: (() => void) | null = null;
  private onSpeedStep: ((direction: 1 | -1) => void) | null = null;
  private speedScale = 1;

  private yaw = 0;
  private pitch = 0;
  private lookDirty = false;
  /** Placed by `adopt` this frame, so gravity and the floor wait for the next one. */
  private carried = false;
  private readonly edge = new THREE.Vector2();
  private readonly heldLook = new Set<LookKey>();
  /** How fast the arrow keys turn (x, left) and tilt (y, up) the eyes now, radians per second. */
  private readonly keyLook = new THREE.Vector2();
  private useKeyTaken: (() => boolean) | null = null;
  private footY = 0;
  private supportY = 0;
  private hasSupport = false;
  private readonly supportProbe = new THREE.Vector3();
  private currentEyeHeight: number;
  private eyeSpeed = 0;
  private readonly velocity = new THREE.Vector3();
  private readonly heldKeys = new Set<WalkKey>();
  /** A direction pressed since the last movement slice. A whole tap can fall between slow frames. */
  private readonly freshKeys = new Set<WalkKey>();

  private readonly scratchEuler = new THREE.Euler(0, 0, 0, "YXZ");
  private readonly scratchForward = new THREE.Vector3();
  private readonly scratchRight = new THREE.Vector3();
  private readonly scratchDesiredVel = new THREE.Vector3();
  private readonly scratchStepDelta = new THREE.Vector3();
  private readonly spatialIndex = new ColliderSpatialIndex();
  private collidersDirty = true;
  private groundSettled = false;
  private modelChanged = false;
  /** The room round the walker before the model changed (`roomOf`), metres. Null when nobody looked. */
  private hadRoom: number | null = null;
  /** Whether what they climb has been looked for since the colliders were last built. */
  private holdChecked = false;
  private drawn = 0;

  private cleanupListeners: Array<() => void> = [];

  constructor(config?: Partial<GameWalkConfig>) {
    this.config = {
      ...DEFAULT_GAME_WALK_CONFIG,
      ...config,
    };
    this.currentEyeHeight = this.config.eyeHeightM;
  }

  /** Same floor and smoothed eye height as the local view, including crouches and stairs. */
  pose() {
    if (!this.active || !this.camera) return null;
    const { x, z } = this.camera.position;
    const stance: "air" | "crouch" | undefined = this.airborne ? "air" : this.crouched ? "crouch" : undefined;
    return { x, y: this.footY, z, yaw: Math.atan2(Math.sin(this.yaw), Math.cos(this.yaw)), pitch: this.pitch, eyeHeight: this.currentEyeHeight, ...(stance ? { stance } : {}) };
  }

  /** Walk in another body from here on, without ending the walk. Whoever was flying and no longer may falls to the floor. */
  setBody(config?: Partial<GameWalkConfig>): void {
    this.config = { ...DEFAULT_GAME_WALK_CONFIG, ...config };
    if (this.config.abilities.fly) return;
    this.lastSpaceAt = -Infinity;
    this.dropLift();
    if (!this.flying) return;
    this.flying = false;
    this.verticalSpeed = 0;
    this.onFlight?.(false);
  }

  /** See from another height, as someone wearing an avatar does. The eyes ease there; clearances and steps stay the walk's own. */
  setEyeHeight(eyeHeightM: number, crouchEyeHeightM: number): void {
    this.config = { ...this.config, eyeHeightM, crouchEyeHeightM };
  }

  /** Ask this before E rises in flight: true while E does something else, and says so on screen. */
  setUseKeyTaken(taken: () => boolean): void {
    this.useKeyTaken = taken;
  }

  /** This person is moving themselves: a key is held or a short tap is waiting for its first step. */
  isSteering(): boolean {
    return this.heldKeys.size > 0 || this.freshKeys.size > 0 || this.spaceHeld;
  }

  isFlying(): boolean {
    return this.flying;
  }

  /** Recall a saved walk position without snapping a flying walker to the floor or ending the session. */
  restorePose(pose: NonNullable<ReturnType<GameWalkController["pose"]>>, flying: boolean): boolean {
    const { camera } = this;
    if (!this.active || this.navigationPaused || !camera || this.riding || (flying && !this.config.abilities.fly)) return false;
    this.stopStride(camera);
    this.placeAt(camera, pose, flying);
    // The very next use may be another photo, before the next animation frame.
    this.applyLook(camera);
    camera.updateMatrixWorld();
    return true;
  }

  /** Stand exactly where someone else stands, seeing what they see. Walking goes on from there once nobody calls this for a frame. */
  adopt(pose: NonNullable<ReturnType<GameWalkController["pose"]>>): void {
    const { camera } = this;
    if (!this.active || !camera) return;
    this.placeAt(camera, pose, false);
    camera.updateMatrixWorld();
  }

  private placeAt(camera: THREE.PerspectiveCamera, pose: NonNullable<ReturnType<GameWalkController["pose"]>>, flying: boolean): void {
    this.edge.set(0, 0);
    this.stopKeyLook();
    this.resetAir(flying);
    this.crouched = pose.stance === "crouch";
    this.velocity.set(0, 0, 0);
    this.yaw = pose.yaw;
    this.pitch = THREE.MathUtils.clamp(pose.pitch, -WALK_MAX_PITCH_RAD, WALK_MAX_PITCH_RAD);
    this.lookDirty = true;
    this.currentEyeHeight = pose.eyeHeight;
    this.footY = pose.y;
    this.supportY = pose.y;
    this.hasSupport = true;
    this.groundSettled = false;
    this.carried = true;
    camera.position.set(pose.x, pose.y + pose.eyeHeight, pose.z);
    if (flying) this.leaveFloor(camera.position);
  }

  /** After `adopt`: whoever was left in the air falls to the floor under them. */
  letDown(): void {
    const { camera } = this;
    if (!this.active || !camera || this.airborne) return;
    if (this.verticalHit(camera.position, this.footY, -(this.config.maxStepUpM + RAY_EPS))) return;
    this.takeoff.set(camera.position.x, this.footY, camera.position.z);
    this.airborne = true;
    this.verticalSpeed = 0;
  }

  /** Walk straight to a point in short steps. False, and stopped short, when a wall, a step too high or the edge of a floor is in the way. */
  walkTo(x: number, z: number): boolean {
    const { camera, getColliders } = this;
    if (!this.active || !camera || !getColliders) return false;
    const colliders = getColliders();
    if (this.collidersDirty) {
      this.spatialIndex.rebuild(colliders);
      this.collidersDirty = false;
    }
    const far = Math.hypot(x - camera.position.x, z - camera.position.z);
    const steps = Math.ceil(far / TREAD_SAMPLE_M);
    const delta = new THREE.Vector3(x - camera.position.x, 0, z - camera.position.z).divideScalar(Math.max(1, steps));
    const resolveHorizontal = this.config.resolveHorizontal ?? resolveHorizontalSlide;
    for (let i = 0; i < steps; i++) {
      const by = resolveHorizontal(camera.position, delta, colliders, this.config.collisionRadiusM, this.spatialIndex, this.supportY);
      if (Math.hypot(by.x - delta.x, by.z - delta.z) > 1e-3) return false;
      this.supportProbe.copy(camera.position).add(delta);
      const floor = this.floorAt(this.supportProbe, colliders);
      if (floor === null || Math.abs(floor - this.supportY) > this.config.maxStepUpM) return false;
      this.supportY = floor;
      this.footY = floor;
      camera.position.set(this.supportProbe.x, floor + this.currentEyeHeight, this.supportProbe.z);
    }
    camera.updateMatrixWorld();
    return true;
  }

  /** Look level toward a point. */
  face(x: number, z: number): void {
    if (!this.camera) return;
    this.yaw = Math.atan2(this.camera.position.x - x, this.camera.position.z - z);
    this.pitch = 0;
    this.lookDirty = true;
  }

  /** Test a nearby handle or control against the same visible geometry as movement. */
  reachHit(target: THREE.Vector3): THREE.Intersection | undefined {
    if (!this.camera) return;
    const direction = target.clone().sub(this.camera.position);
    const distance = direction.length();
    return distance > 3 ? undefined : this.firstHit(direction, distance);
  }

  /** The nearest surface this way from the eye, against the same visible geometry as movement. Looks at the stretches of building along the way, nearest first, never the whole of it. */
  firstHit(direction: THREE.Vector3, distance: number, view?: {
    readonly near: number;
    readonly planes: readonly THREE.Plane[];
    /** A visible drawing may replace a collider, as when looking inside a wall. */
    readonly accept?: (hit: THREE.Intersection) => boolean;
  }): THREE.Intersection | undefined {
    if (!this.camera || !this.getColliders || !distance) return;
    if (this.collidersDirty) {
      this.spatialIndex.rebuild(this.getColliders());
      this.collidersDirty = false;
    }
    const ray = new THREE.Raycaster(this.camera.position, direction.clone().normalize());
    const middle = new THREE.Vector3();
    // Pointing follows the visible view. A hand still meets a wall hidden by a section cut.
    for (let from = view?.near ?? 0; from < distance; from = ray.far) {
      ray.near = from;
      ray.far = Math.min(distance, from + LOOK_STRETCH_M);
      ray.ray.at((from + ray.far) / 2, middle);
      const hits = ray.intersectObjects(this.spatialIndex.forRays(middle.x, middle.z, (ray.far - from) / 2), false);
      for (const hit of hits) {
        if (view?.planes.length && !keptByPlanes(view.planes, hit.point)) continue;
        const drawn = interactionHit(hit);
        if (drawn && (!view?.accept || view.accept(drawn))) return drawn;
      }
    }
    return undefined;
  }

  /** The spot the walker's eyes look straight at, as far as pointing reaches. */
  aimedAt(planes: readonly THREE.Plane[]): THREE.Vector3 | undefined {
    const { camera } = this;
    return camera ? this.firstHit(camera.getWorldDirection(new THREE.Vector3()), POINT_REACH_M, { near: camera.near, planes })?.point : undefined;
  }

  /** Changes each time the collider index is built. */
  colliderBuild(): number {
    return this.spatialIndex.builds;
  }

  /** Read more of what stands further off into the index, nearest first, while there is time. What is near is read when it is needed. True once all is in. */
  readAhead(more: () => boolean): boolean {
    if (!this.active || !this.camera || this.collidersDirty) return true;
    return this.spatialIndex.openNearest(this.camera.position.x, this.camera.position.z, more);
  }

  /** Mark static collider geometry stale so the 2D spatial hash rebuilds lazily on the next step. */
  invalidateColliders(): void {
    this.collidersDirty = true;
    // Pointing can rebuild the index before the next step checks a climber's hold.
    this.holdChecked = false;
    this.groundSettled = false;
  }

  /** The model is about to be drawn again. Whoever has room now keeps it, whatever that brings (`keepClear`). */
  modelChanging(): void {
    if (this.active && this.camera && !this.collidersDirty) {
      this.hadRoom = this.riding || this.flying || this.climb ? null : roomOf(this.spatialIndex, this.standing(this.camera.position));
    }
    this.modelChanged = true;
    this.invalidateColliders();
  }

  private standing(at: THREE.Vector3): Standing {
    const { eyeHeightM, collisionRadiusM: radiusM, maxStepUpM: stepM } = this.config;
    return { foot: new THREE.Vector3(at.x, this.airborne ? this.footY : this.supportY, at.z), eyeHeightM, radiusM, stepM };
  }

  /** After the model changed: let go of a ladder that went, and step out of what is now where they stand. */
  private keepClear(position: THREE.Vector3): void {
    if (this.climb && "hold" in this.climb && !this.holdChecked) {
      this.holdChecked = true;
      if (holds(this.spatialIndex, this.climber(position, this.climb.dir), this.climb.hold, this.climbable)) this.drawn++;
      else this.letGo();
    }
    if (this.climb || this.flying) return;
    this.modelChanged = false;
    const had = this.hadRoom ?? this.config.collisionRadiusM * WALKING_ROOM;
    this.hadRoom = null;
    const to = had > 0 ? roomNear(this.spatialIndex, this.standing(position), had) : null;
    if (!to) return;
    this.resetAir();
    this.velocity.set(0, 0, 0);
    this.footY = this.supportY = to.y;
    position.set(to.x, to.y + this.currentEyeHeight, to.z);
    this.hasSupport = true;
    this.groundSettled = false;
  }

  private partMovers: readonly THREE.Mesh[] = [];
  private doorMovers: readonly THREE.Mesh[] = [];

  /** A scripted part can start or stop moving while a door is in use. */
  setDoorMovers(doors: readonly THREE.Mesh[]): void {
    this.doorMovers = doors;
    this.setMovers(this.partMovers);
  }

  private leaning: readonly THREE.Mesh[] = [];
  /** What people stood up somewhere in this walk, met and climbed where it leans. */
  setLeaning(leaning: readonly THREE.Mesh[]): void {
    this.leaning = leaning;
    this.setMovers(this.partMovers);
    this.unsettle();
  }

  /** Parts now moving, tested where they are on every probe (`ColliderSpatialIndex.setMovers`). */
  setMovers(movers: readonly THREE.Mesh[]): void {
    this.partMovers = movers;
    this.spatialIndex.setMovers(this.doorMovers.length + this.leaning.length > 0 ? [...movers, ...this.doorMovers, ...this.leaning] : movers);
  }

  /** The floor under the walker may have moved: look again, even if they stand still. */
  unsettle(): void {
    this.groundSettled = false;
  }

  /** What a ray from near this point could touch. Targets can stand in for part of a mesh, so read `userData`. */
  collidersNear(x: number, z: number, radius: number): THREE.Object3D[] {
    this.refreshRider();
    return this.spatialIndex.query(x, z, radius);
  }

  /** What stands near this point, as it was drawn (`colliderSource`). Cheaper than `collidersNear`, for who needs no ray. */
  drawnNear(x: number, z: number, radius: number): ReturnType<ColliderSpatialIndex["drawnNear"]> {
    this.refreshRider();
    return this.spatialIndex.drawnNear(x, z, radius);
  }

  /** A rider skips advance(), which normally refreshes the index after a model edit. */
  private refreshRider(): void {
    if (!this.riding || !this.collidersDirty || !this.getColliders) return;
    this.spatialIndex.rebuild(this.getColliders());
    this.collidersDirty = false;
  }

  /** The height of the floor at most this far under a point, null for none. One short ray at what is near. */
  floorUnder({ x, y, z }: Readonly<THREE.Vector3>, reachM: number): number | null {
    FLOOR_RAYCASTER.set(FLOOR_ORIGIN.set(x, y + OVER_FEET_M, z), DOWN_DIR);
    FLOOR_RAYCASTER.far = reachM + OVER_FEET_M;
    return FLOOR_RAYCASTER.intersectObjects(this.collidersNear(x, z, 0.1), false)[0]?.point.y ?? null;
  }

  /** Where the walker's feet rest, in scene metres; null in the air or over nothing. */
  standingAt(): { readonly x: number; readonly y: number; readonly z: number } | null {
    if (!this.active || !this.camera || this.airborne || this.riding || !this.hasSupport) return null;
    return { x: this.camera.position.x, y: this.supportY, z: this.camera.position.z };
  }

  /** Say which hits belong to something made for climbing, beyond the ladders a walker sees for themselves. */
  setClimbable(climbable: Climbable): void {
    this.climbable = climbable;
  }

  /** On a ladder, or on the way up onto a ledge. */
  isClimbing(): boolean {
    return this.climb !== null;
  }

  /** A climber's eyes, for their hands. Null while they hang on to nothing. */
  climbingAt(): number | null {
    return this.climb && "hold" in this.climb ? this.footY + this.config.eyeHeightM : null;
  }

  /** Changes each time what they climb has been drawn again and is still there. */
  climbDrawn(): number {
    return this.drawn;
  }

  /** What a climber's hand could take on this side. */
  handhold(side: -1 | 1, range: HandRange): HandHold | null {
    const { climb, camera } = this;
    return climb && "hold" in climb && camera ? handhold(this.spatialIndex, this.climber(camera.position, climb.dir), climb.hold, side, range) : null;
  }

  /** The climb over an edge a walker is on, the same one until they stand on it. */
  pullingUp(): object | null {
    const { climb } = this;
    return climb && !("hold" in climb) && climb.edge ? climb : null;
  }

  /** Where this hand goes on that edge. It moves with the edge. */
  edgeHold(side: -1 | 1): HandHold | null {
    const { climb, camera } = this;
    if (!climb || "hold" in climb || !climb.edge || !camera) return null;
    const dir = { x: climb.to.x - climb.from.x, z: climb.to.z - climb.from.z };
    const far = Math.hypot(dir.x, dir.z);
    if (far < 1e-3) return null;
    const hold = ledgeHold(this.spatialIndex, this.climber(camera.position, { x: dir.x / far, z: dir.z / far }), climb.to.y, side);
    return hold && { ...hold, grip: { ...hold.grip, at: hold.grip.at.clone().sub(climb.to) }, frame: climb.edge.frame };
  }

  /** Sit down in something that moves: the keys steer it (`steering`), and `carry` puts the eyes where its seat goes. */
  ride(yaw: number): void {
    this.resetAir();
    this.crouched = false;
    this.velocity.set(0, 0, 0);
    this.sprintPace = 0;
    if (this.camera) this.widenView(this.camera, 0);
    this.riding = true;
    this.yaw = yaw;
    this.pitch = 0;
    this.lookDirty = true;
  }

  isRiding(): boolean {
    return this.riding;
  }

  /** What the held keys ask of whatever the walker rides. */
  steering(): { readonly throttle: number; readonly steer: number; readonly brake: boolean } {
    const held = (key: WalkKey) => Number(this.heldKeys.has(key));
    return { throttle: held("forward") - held("back"), steer: held("left") - held("right"), brake: this.spaceHeld };
  }

  /** The seat moved: the eyes are here now, and turned by this much with it. */
  carry(eye: THREE.Vector3, turn: number): void {
    if (!this.riding || !this.camera) return;
    this.camera.position.copy(eye);
    this.footY = this.supportY = eye.y - this.currentEyeHeight;
    this.yaw += turn;
    this.scratchEuler.set(this.pitch, this.yaw, 0, "YXZ");
    this.camera.quaternion.setFromEuler(this.scratchEuler);
    this.camera.updateMatrixWorld();
  }

  /** Get off, onto the floor at `foot`. */
  stepOff(foot: THREE.Vector3): void {
    if (!this.riding || !this.camera) return;
    this.riding = false;
    this.footY = this.supportY = foot.y;
    this.camera.position.set(foot.x, foot.y + this.currentEyeHeight, foot.z);
    this.camera.updateMatrixWorld();
    this.hasSupport = true;
    this.groundSettled = false;
  }

  /** Throw a standing walker upward at this speed, as a jump does. False when they aren't standing on anything. */
  launch(speedMps: number): boolean {
    const at = this.standingAt();
    if (!at || !(speedMps > 0)) return false;
    this.leaveFloor(at);
    this.verticalSpeed = speedMps;
    return true;
  }

  /** Whether the body this walk uses may do this. */
  can(ability: WalkerAbility): boolean {
    return this.config.abilities[ability];
  }

  /** What pulls this walker down, for whatever throws them up. */
  gravityMmPerSec2(): number {
    return this.config.gravityMps2 * 1000;
  }

  /** Return a `CameraModeClaim` compatible descriptor for exclusive viewer camera coordination. */
  asCameraModeClaim(): CameraModeClaim {
    return {
      id: "game-walk",
      stop: () => this.stop(),
    };
  }

  /**
   * Enter first-person walkthrough mode on `camera`, binding keyboard and
   * pointer-lock / drag-look listeners to `domElement` and `window`/`document`.
   */
  /** Multiply both base walk and sprint speeds by the host's pace multiplier (0.1× – 10×). */
  setSpeedScale(scale: number): void {
    if (!Number.isFinite(scale)) return;
    this.speedScale = !this.config.abilities.changeSpeed ? 1 : THREE.MathUtils.clamp(scale, 0.1, 10);
  }

  /** Current pace multiplier applied to walk and sprint speeds. */
  getSpeedScale(): number {
    return this.speedScale;
  }

  start(
    camera: THREE.PerspectiveCamera,
    domElement: HTMLElement | null,
    getColliders: () => readonly THREE.Object3D[],
    onExit?: () => void,
    onSpeedStep?: (direction: 1 | -1) => void,
    onLens?: (fovDeg: number, settle: boolean) => void,
    onFlight?: (active: boolean) => void,
  ): void {
    if (this.active) {
      this.stop();
    }

    this.camera = camera;
    this.baseZoom = camera.zoom;
    this.reducedMotion = typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;
    this.domElement = domElement;
    this.getColliders = getColliders;
    this.onExit = onExit ?? null;
    this.onFlight = onFlight ?? null;
    this.onSpeedStep = onSpeedStep ?? null;
    this.active = true;
    this.resetFromCamera();
    this.pointerLocked =
      typeof document !== "undefined" && domElement !== null && document.pointerLockElement === domElement;

    this.bindEvents(onLens);
  }

  /** Put the walker's feet here at once, facing `yaw` (null: as they are) and looking level. */
  standAt(feet: { readonly x: number; readonly y: number; readonly z: number }, yaw: number | null): void {
    if (!this.active || !this.camera) return;
    this.camera.position.set(feet.x, feet.y + this.config.eyeHeightM, feet.z);
    this.camera.quaternion.setFromEuler(new THREE.Euler(0, yaw ?? this.yaw, 0, "YXZ"));
    this.camera.updateMatrixWorld();
    this.resetFromCamera();
  }

  private stopStride(camera: THREE.PerspectiveCamera): void {
    this.sprintKeys.clear();
    this.draggingLook = false;
    this.heldKeys.clear();
    this.sprintPace = 0;
    this.widenView(camera, 0);
    this.eyeSpeed = 0;
  }

  /** Adopt a new pose without releasing pointer lock or restarting the walk session. */
  resetFromCamera(): void {
    const { camera, getColliders } = this;
    if (!this.active || !camera || !getColliders) return;
    this.edge.set(0, 0);
    this.resetAir();
    this.crouched = false;
    this.stopStride(camera);
    this.stopKeyLook();
    this.velocity.set(0, 0, 0);
    this.currentEyeHeight = this.config.eyeHeightM;

    // Preserve current camera look orientation without jarring snaps
    this.scratchEuler.setFromQuaternion(camera.quaternion, "YXZ");
    this.yaw = Number.isFinite(this.scratchEuler.y) ? this.scratchEuler.y : 0;
    this.pitch = THREE.MathUtils.clamp(
      Number.isFinite(this.scratchEuler.x) ? this.scratchEuler.x : 0,
      -WALK_MAX_PITCH_RAD,
      WALK_MAX_PITCH_RAD,
    );
    this.lookDirty = true;

    this.footY = camera.position.y - this.currentEyeHeight;
    const initialColliders = getColliders();
    if (this.collidersDirty) {
      this.spatialIndex.rebuild(initialColliders);
      this.collidersDirty = false;
    }
    this.supportY = this.footY;
    const snappedGround = this.floorAt(camera.position, initialColliders)
      ?? resolveGroundHeight(camera.position, this.footY, initialColliders, this.config.maxStepUpM, this.spatialIndex);
    if (snappedGround !== null) {
      this.footY = snappedGround;
      camera.position.y = this.footY + this.currentEyeHeight;
    }
    this.supportY = this.footY;
    this.hasSupport = snappedGround !== null;
    this.groundSettled = true;
  }

  /**
   * The floor under a point for someone standing at `supportY`: what is right
   * under it, or `supportY` where there is a gap their feet reach across. Null
   * over nothing they could stand on or step down to. The feet are only looked
   * at where the middle finds nothing near.
   */
  private floorAt(at: THREE.Vector3, colliders: readonly THREE.Object3D[]): number | null {
    const { maxStepUpM, collisionRadiusM } = this.config;
    const support = resolveGroundHeight(at, this.supportY, colliders, maxStepUpM, this.spatialIndex);
    const reach = maxStepUpM + RAY_EPS;
    if (support !== null && support >= this.supportY - reach) return support;
    const span = Math.min(FOOT_SPAN_M, collisionRadiusM);
    return standsAcross(this.spatialIndex.query(at.x, at.z, span), at.x, at.z, span, this.supportY - reach, this.supportY + reach) ? this.supportY : null;
  }

  /** Whether none of the four ways the keys go leads anywhere from here: a post, a bar end, a beam that runs askew. */
  private perched(at: THREE.Vector3, step: THREE.Vector3, colliders: readonly THREE.Object3D[]): boolean {
    // Sliding, coasting or holding two keys can turn the step away from the four directions the keys actually go.
    // Try the key closest to the way back first, usually the only look needed at an ordinary edge.
    const forward = step.dot(this.scratchForward), right = step.dot(this.scratchRight);
    const along = Math.abs(forward) >= Math.abs(right);
    const axis = along ? this.scratchForward : this.scratchRight;
    const distance = (along ? forward : right) < 0 ? -TREAD_SAMPLE_M : TREAD_SAMPLE_M;
    const x = axis.x * distance, z = axis.z * distance;
    return [[-x, -z], [z, -x], [-z, x], [x, z]].every(([dx = 0, dz = 0]) =>
      this.floorAt(this.supportProbe.set(at.x + dx, at.y, at.z + dz), colliders) === null);
  }

  private resetAir(flying = false): void {
    this.freshKeys.clear();
    this.verticalSpeed = 0;
    this.jumpSoon = 0;
    this.landing = false;
    this.spaceHeld = false;
    this.lastSpaceAt = -Infinity;
    this.airborne = false;
    this.climb = null;
    this.riding = false;
    this.dropLift();
    if (this.flying !== flying) {
      this.flying = flying;
      this.onFlight?.(flying);
    }
  }

  /** The keys that rise and descend only mean that in the air. */
  private dropLift(): void {
    this.heldKeys.delete("up");
    this.heldKeys.delete("down");
  }

  private stopKeyLook(): void {
    this.heldLook.clear();
    this.keyLook.set(0, 0);
  }

  private pressSpace(at: number): void {
    const camera = this.camera;
    if (!camera || this.spaceHeld) return;
    this.spaceHeld = true;
    if (this.riding) return;
    const { fly, jump } = this.config.abilities;
    const toggle = fly && at - this.lastSpaceAt <= DOUBLE_TAP_MS;
    this.lastSpaceAt = fly && !toggle ? at : -Infinity;
    if (this.climb && !toggle) {
      if ("hold" in this.climb) this.letGo();
      return;
    }
    if (!toggle && !jump) return;
    this.climb = null;
    if (!this.airborne) {
      if (!toggle && !this.hasSupport) return;
      this.leaveFloor(camera.position);
    } else if (!toggle) {
      if (!this.flying) this.jumpSoon = JUMP_EARLY_SECONDS;
      return;
    }
    if (toggle) {
      this.jumpSoon = 0;
      this.flying = !this.flying;
      this.dropLift();
      this.onFlight?.(this.flying);
    }
    this.verticalSpeed = toggle ? 0 : this.config.jumpSpeedMps;
  }

  private leaveFloor(at: { readonly x: number; readonly z: number }): void {
    this.jumpSoon = 0;
    this.footY = this.supportY;
    this.takeoff.set(at.x, this.footY, at.z);
    this.airborne = true;
  }

  /** The knees take a landing on the spring a crouch moves on, so everyone in the walk sees them bend. */
  private bendKnees(fellMps: number): void {
    if (this.crouched || this.reducedMotion?.matches) return;
    this.landing = true;
    // On the first step out of a crouch the eyes can still be at the minimum.
    const room = Math.min(this.currentEyeHeight, this.config.eyeHeightM) - LOWEST_EYE_M;
    const height = THREE.MathUtils.clamp(room / (DEFAULT_GAME_WALK_CONFIG.eyeHeightM - LOWEST_EYE_M), 0, 1);
    this.eyeSpeed -= KNEES * Math.min(fellMps, MAX_KNEES_MPS) * height;
  }

  /** Cast from the previous position to the new head or foot, including any slide in plan. */
  private verticalHit(position: THREE.Vector3, origin: number, dy: number, slide?: THREE.Vector3) {
    const dx = slide?.x ?? 0, dz = slide?.z ?? 0;
    const active = this.spatialIndex.forRays(position.x - dx / 2, position.z - dz / 2, SOLE_RADIUS_M + Math.max(Math.abs(dx), Math.abs(dz)) / 2);
    const length = SWEEP_DIRECTION.set(dx, dy, dz).length();
    SWEEP_DIRECTION.normalize();
    SHARED_GROUND_ORIGIN.set(position.x - dx, origin, position.z - dz).addScaledVector(SWEEP_DIRECTION, -RAY_EPS);
    SHARED_GROUND_RAYCASTER.set(SHARED_GROUND_ORIGIN, SWEEP_DIRECTION);
    SHARED_GROUND_RAYCASTER.near = 0;
    SHARED_GROUND_RAYCASTER.far = length + 2 * RAY_EPS;
    return SHARED_GROUND_RAYCASTER.intersectObjects(active, false)[0];
  }

  /** Sweep the entire vertical step before moving, even at maximum pace or a low frame rate. */
  private stepAir(position: THREE.Vector3, dt: number, slide?: THREE.Vector3): void {
    const dy = this.flying
      ? this.velocity.y * dt
      : (this.verticalSpeed - this.config.gravityMps2 * dt / 2) * dt;
    if (!this.flying) this.verticalSpeed -= this.config.gravityMps2 * dt;
    if (dy === 0) return;
    const rising = dy > 0;
    const offset = rising ? this.currentEyeHeight + HEAD_CLEARANCE_M : 0;
    const origin = this.footY + offset;
    const hit = this.verticalHit(position, origin, dy, slide);
    // A jump over a grate can miss every bar with the centre ray. Check the same footprint as a step,
    // only on the way down and only over the height swept this slice.
    const span = Math.min(FOOT_SPAN_M, this.config.collisionRadiusM);
    const contact = hit?.point.y ?? (!rising && !this.flying
      ? supportAcross(this.spatialIndex.query(position.x, position.z, span), position.x, position.z, span, origin + dy - RAY_EPS, origin + RAY_EPS)
      : null);
    if (contact !== null) {
      this.footY = contact - offset;
      // Finish this frame level after contact. Input is sampled again on the next frame.
      if (this.flying) {
        this.velocity.y = 0;
        this.levelled = true;
      }
      const fellMps = -this.verticalSpeed;
      this.verticalSpeed = 0;
      if (!rising && !this.flying) {
        this.bendKnees(fellMps);
        this.airborne = false;
        this.hasSupport = true;
        this.groundSettled = true;
      }
    } else {
      this.footY += dy;
      // Once below every collider there is nowhere left to land. Keep the
      // distance limit for deep models and geometry with unknown bounds.
      if (!this.flying && !rising && this.footY < this.takeoff.y &&
          (this.footY < this.takeoff.y - MAX_GROUND_DROP_M || this.spatialIndex.belowModel(this.footY + RAY_EPS))) {
        position.copy(this.takeoff);
        this.jumpSoon = 0;
        this.footY = this.takeoff.y;
        this.verticalSpeed = 0;
        this.airborne = false;
        this.groundSettled = false;
        this.velocity.set(0, 0, 0);
      }
    }
    this.supportY = this.footY;
  }

  /** Exit walkthrough mode, release pointer lock, and unbind all listeners. */
  stop(): void {
    if (!this.active) return;
    this.active = false;
    this.navigationPaused = false;
    this.resetAir();
    this.onFlight = null;
    this.heldKeys.clear();
    this.stopKeyLook();
    this.sprintKeys.clear();
    this.draggingLook = false;
    this.grip = null;
    this.velocity.set(0, 0, 0);

    const el = this.domElement;
    if (
      typeof document !== "undefined" &&
      el !== null &&
      document.pointerLockElement === el &&
      typeof document.exitPointerLock === "function"
    ) {
      try {
        document.exitPointerLock();
      } catch {
        // Ignore in headless/restricted environments
      }
    }
    this.pointerLocked = false;

    for (const off of this.cleanupListeners) off();
    this.cleanupListeners = [];

    if (this.camera) this.widenView(this.camera, 0);
    this.sprintPace = 0;
    const exitCb = this.onExit;
    this.camera = null;
    this.domElement = null;
    this.getColliders = null;
    this.onExit = null;
    this.onSpeedStep = null;
    this.spatialIndex.clear();
    this.doorMovers = [];
    this.setMovers([]);
    this.collidersDirty = true;
    this.groundSettled = false;

    exitCb?.();
  }

  isActive(): boolean {
    return this.active;
  }

  /**
   * Pause or resume first-person navigation without leaving Walk mode or
   * moving the camera. Pausing releases pointer lock and stops movement/look
   * input so the user can intentionally select and inspect elements in place.
   */
  setNavigationPaused(paused: boolean): void {
    const next = Boolean(paused) && this.active;
    if (next === this.navigationPaused) return;
    this.navigationPaused = next;
    this.heldKeys.clear();
    this.freshKeys.clear();
    this.stopKeyLook();
    this.sprintKeys.clear();
    this.draggingLook = false;
    this.spaceHeld = false;
    this.jumpSoon = 0;
    this.edge.set(0, 0);
    this.velocity.set(0, 0, 0);
    if (next) {
      const el = this.domElement;
      if (
        typeof document !== "undefined" &&
        el !== null &&
        document.pointerLockElement === el &&
        typeof document.exitPointerLock === "function"
      ) {
        try {
          document.exitPointerLock();
        } catch {
          // Ignore in headless/restricted environments
        }
      }
      this.pointerLocked = false;
    }
  }

  isNavigationPaused(): boolean {
    return this.active && this.navigationPaused;
  }

  isPointerLocked(): boolean {
    return this.pointerLocked;
  }

  /** Touch controls use the same movement and look paths as keyboard and mouse. */
  holdDirection(key: WalkKey, pressed: boolean): void {
    if (pressed && this.active && !this.navigationPaused) this.heldKeys.add(key);
    else this.heldKeys.delete(key);
  }

  setCrouch(crouched: boolean): void {
    this.crouched = Boolean(crouched);
  }

  isCrouched(): boolean {
    return this.crouched;
  }

  private applyLook(camera: THREE.PerspectiveCamera): void {
    this.scratchEuler.set(this.pitch, this.yaw, 0, "YXZ");
    camera.quaternion.setFromEuler(this.scratchEuler);
    this.lookDirty = false;
  }

  /**
   * Advance walkthrough simulation by `deltaSec` seconds: applies yaw/pitch look,
   * WASD velocity with wall-sliding collision, floor/stair snapping, and
   * smooth crouch height interpolation. Returns `true` if the camera changed.
   */
  step(deltaSec: number): boolean {
    if (!this.active || this.navigationPaused || !this.camera) return false;
    if (!Number.isFinite(deltaSec) || deltaSec <= 0) return false;

    const dt = Math.min(deltaSec, MAX_STEP_DELTA_SEC);
    const { camera } = this;
    let moved = false;

    const turning = Math.min(dt, MAX_TURN_DELTA_SEC);
    this.applyLookDelta(this.edge.x * turning, this.edge.y * turning);
    this.lookByKeys(turning);
    if (this.lookDirty) {
      this.applyLook(camera);
      moved = true;
    }
    if (this.carried) {
      this.carried = false;
      // No slice looks at the floor this time, and whoever asks what is near next must not get what was drawn before.
      if (this.collidersDirty && this.getColliders) {
        this.spatialIndex.rebuild(this.getColliders());
        this.collidersDirty = false;
      }
      camera.updateMatrixWorld();
      return true;
    }

    if (!this.riding) {
      // WalkPlay checks for a stand interaction after all slices of a frame.
      // Give it the landing first. A bounce uses up the jump through launch().
      if (this.jumpSoon > 0 && !this.airborne) this.launch(this.config.jumpSpeedMps);
      const slices = Math.ceil(dt / SLICE_SEC - 1e-6);
      this.levelled = false;
      let closer = MAX_SUPPORT_STEPS * Math.ceil(dt / 0.1 - 1e-6);
      const colliders = this.getColliders?.() ?? [];
      for (let left = slices; left > 0; left--) {
        const share = Math.ceil(closer / left);
        closer -= share;
        moved = this.advance(camera, dt / slices, share, colliders) || moved;
      }
    }
    if (moved) camera.updateMatrixWorld();
    return moved;
  }

  /** One slice of a step, `dt` seconds, with up to `closer` looks at the floor for a resolver that wants them close together. True if the camera moved. */
  private advance(camera: THREE.PerspectiveCamera, dt: number, closer: number, colliders: readonly THREE.Object3D[]): boolean {
    const prevX = camera.position.x;
    const prevY = camera.position.y;
    const prevZ = camera.position.z;
    let moved = false;

    // In flight, forward follows the camera. Strafing stays level, and the
    // vertical keys can override pitch for precise adjustments beside equipment.
    const lift = this.flying ? Number(this.spaceHeld || this.heldKeys.has("up")) - Number(this.heldKeys.has("down")) : 0;
    if (this.flying && !lift) this.scratchForward.set(0, 0, -1).applyQuaternion(camera.quaternion);
    else this.scratchForward.set(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
    this.scratchRight.set(Math.cos(this.yaw), 0, -Math.sin(this.yaw));

    this.scratchDesiredVel.set(0, lift, 0);
    // Give a missed tap one normal collision-checked slice, never a whole slow frame.
    const { heldKeys, freshKeys } = this;
    if (heldKeys.has("forward") || freshKeys.has("forward")) this.scratchDesiredVel.add(this.scratchForward);
    if (heldKeys.has("back") || freshKeys.has("back")) this.scratchDesiredVel.sub(this.scratchForward);
    if (heldKeys.has("right") || freshKeys.has("right")) this.scratchDesiredVel.add(this.scratchRight);
    if (heldKeys.has("left") || freshKeys.has("left")) this.scratchDesiredVel.sub(this.scratchRight);
    if (this.freshKeys.size) this.freshKeys.clear();

    const stoop = this.flying ? 0 : this.stoop();
    const sprinting = this.sprinting && (this.flying || !this.crouched) && stoop < 0.1 && this.scratchDesiredVel.lengthSq() > 0;
    const jumping = this.airborne && !this.flying && !this.climb;
    // Nobody finds or loses pace in the air.
    if (!jumping) this.sprintPace = sprinting ? this.sprintPace + (1 - this.sprintPace) * (1 - Math.exp(-dt * SPRINT_RATE)) : 0;
    const { walkSpeedMps, sprintSpeedMps, crouchSpeedMps } = this.config;
    const baseSpeed = THREE.MathUtils.lerp(THREE.MathUtils.lerp(walkSpeedMps, sprintSpeedMps, this.sprintPace), crouchSpeedMps, stoop);
    const speed = baseSpeed * this.speedScale;
    if (this.climb) {
      this.scratchDesiredVel.set(0, 0, 0);
      this.velocity.set(0, 0, 0);
    }
    if (this.scratchDesiredVel.lengthSq() > 0) {
      this.scratchDesiredVel.normalize().multiplyScalar(speed);
    }

    const drifting = jumping && this.scratchDesiredVel.lengthSq() === 0;
    const moveAlpha = 1 - Math.exp(-dt * (drifting ? AIR_DRIFT_RATE : jumping ? AIR_STEER_RATE : MOVE_SMOOTH_RATE));
    this.velocity.lerp(this.scratchDesiredVel, moveAlpha);
    // Hover immediately on release, including blur and the transition back to walking.
    if (lift || !this.scratchDesiredVel.y) this.velocity.y = this.scratchDesiredVel.y;
    if (this.levelled) this.velocity.y = 0;
    if (this.heldKeys.size === 0 && this.velocity.lengthSq() < 1e-5) {
      this.velocity.set(0, 0, 0);
    }

    if (this.collidersDirty) {
      this.spatialIndex.rebuild(colliders);
      this.collidersDirty = false;
    }

    if (this.modelChanged) this.keepClear(camera.position);
    // Being moved clear of something is not pace.
    const { x: fromX, z: fromZ } = camera.position;

    // Measure each step from the actual support. The smoothed eye can lag
    // several risers behind while sprinting or on a slow frame.
    let groundY: number | null = null;
    let movedHoriz = false;
    let atEdge = false;
    const horizontal = this.velocity.x !== 0 || this.velocity.z !== 0;
    if (horizontal) {
      this.scratchStepDelta.copy(this.velocity).multiplyScalar(dt).clampLength(0, MAX_SLICE_M);
      const resolveHorizontal = this.config.resolveHorizontal ?? resolveHorizontalSlide;
      const interval = this.flying ? undefined : this.config.resolveHorizontal?.supportIntervalM;
      const distance = this.scratchStepDelta.length();
      const steps = Math.max(1, Math.ceil(distance / TREAD_SAMPLE_M), interval ? Math.min(closer, Math.ceil(distance / interval)) : 1);
      if (steps > 1) this.scratchStepDelta.divideScalar(steps);
      for (let i = 0; i < steps; i++) {
        const safeDelta = this.airborne ? slideAtHeights(
          camera.position, this.scratchStepDelta, colliders, this.config.collisionRadiusM, this.spatialIndex,
          [this.footY + RAY_EPS, this.footY + this.currentEyeHeight / 2, this.footY + this.currentEyeHeight],
        ) : resolveHorizontal(
          camera.position,
          this.scratchStepDelta,
          colliders,
          this.config.collisionRadiusM,
          this.spatialIndex,
          this.supportY,
        );
        if (this.flying) {
          // Trace the diagonal in bounded steps so a fast climb cannot skip
          // the underside of an obstruction between the start and end points.
          camera.position.x += safeDelta.x;
          camera.position.z += safeDelta.z;
          this.stepAir(camera.position, dt / steps, safeDelta);
          continue;
        }
        if (Math.abs(safeDelta.x) <= 1e-6 && Math.abs(safeDelta.z) <= 1e-6) break;
        const oldX = camera.position.x;
        const oldZ = camera.position.z;
        camera.position.x += safeDelta.x;
        camera.position.z += safeDelta.z;
        if (this.airborne) continue;
        const support = this.hasSupport ? this.floorAt(camera.position, colliders)
          : resolveGroundHeight(camera.position, this.supportY, colliders, this.config.maxStepUpM, this.spatialIndex);
        // A walk can begin without a slab. The first surface we meet must
        // still be within step range, even if the ground ray reaches farther.
        const drop = support !== null && support < this.supportY - this.config.maxStepUpM - RAY_EPS;
        if (drop || (this.hasSupport && support === null)) {
          this.takeoff.set(oldX, this.supportY, oldZ);
          if (this.hasSupport && this.perched(this.takeoff, safeDelta, colliders)) {
            // No key would move them, so they come off instead of standing there for good.
            this.footY = this.supportY;
            this.airborne = true;
            this.verticalSpeed = 0;
            continue;
          }
          camera.position.x = oldX;
          camera.position.z = oldZ;
          atEdge = true;
          break;
        }
        if (support !== null) {
          this.hasSupport = true;
          this.supportY = support;
        }
        groundY = support;
        movedHoriz = true;
        this.groundSettled = false;
      }
    }

    // Drifting into a wall ends there: past its corner they don't set off again.
    if (drifting) this.velocity.set((camera.position.x - fromX) / dt, 0, (camera.position.z - fromZ) / dt);

    this.climbRest = Math.max(0, this.climbRest - dt);
    this.sinceHoldLook += dt;
    if (!this.climb && this.config.abilities.climb && !this.flying && this.climbRest === 0) this.reachForClimb(camera.position, atEdge);

    // Ease the camera once per frame. A pause over a seam must keep the
    // accepted support rather than reselect the lower floor through it.
    if (this.climb) {
      this.stepClimb(camera.position, colliders, dt);
    } else if (this.airborne) {
      if (!this.flying || !horizontal) this.stepAir(camera.position, dt);
    } else if (movedHoriz || !this.groundSettled) {
      if (!movedHoriz) {
        groundY = (this.hasSupport ? this.floorAt(camera.position, colliders) : null)
          ?? resolveGroundHeight(camera.position, this.supportY, colliders, this.config.maxStepUpM, this.spatialIndex);
        this.hasSupport = groundY !== null;
      }
      if (groundY !== null) {
        this.supportY = groundY;
        const groundAlpha = 1 - Math.exp(-dt * GROUND_SMOOTH_RATE);
        if (Math.abs(groundY - this.footY) < 1e-3) {
          this.footY = groundY;
          this.groundSettled = true;
        } else {
          this.footY += (groundY - this.footY) * groundAlpha;
        }
      } else {
        this.groundSettled = true;
      }
    }

    if (this.airborne) this.jumpSoon = Math.max(0, this.jumpSoon - dt);

    // Smooth standing <-> crouched eye height transition
    const targetEyeHeight = this.crouched ? Math.min(this.config.crouchEyeHeightM, this.config.eyeHeightM) : this.config.eyeHeightM;
    const change = targetEyeHeight - this.currentEyeHeight;
    const rise = this.eyeStep(change, dt);
    // Standing up moves the head even with stationary feet, including while hovering.
    const head = this.footY + this.currentEyeHeight + HEAD_CLEARANCE_M;
    const ceiling = rise > 0 ? this.verticalHit(camera.position, head, rise) : undefined;
    this.currentEyeHeight += ceiling ? THREE.MathUtils.clamp(ceiling.point.y - head, 0, rise) : rise;
    if (ceiling) this.eyeSpeed = 0;
    if (ceiling || this.crouched || this.eyeSpeed === 0) this.landing = false;
    camera.position.y = this.footY + this.currentEyeHeight;

    if (
      Math.abs(camera.position.x - prevX) > 1e-6 ||
      Math.abs(camera.position.y - prevY) > 1e-6 ||
      Math.abs(camera.position.z - prevZ) > 1e-6
    ) {
      moved = true;
    }

    // The view opens with the ground actually covered, so running into a wall doesn't open it.
    const covered = Math.hypot(camera.position.x - prevX, camera.position.z - prevZ) / dt;
    const running = this.reducedMotion?.matches || sprintSpeedMps <= walkSpeedMps ? 0
      : this.sprintPace * THREE.MathUtils.clamp((covered / this.speedScale - walkSpeedMps) / (sprintSpeedMps - walkSpeedMps), 0, 1);
    if (running !== this.sprintView) {
      const view = this.sprintView + (running - this.sprintView) * (1 - Math.exp(-dt * SPRINT_VIEW_RATE));
      this.widenView(camera, Math.abs(running - view) < 1e-3 ? running : view);
      moved = true;
    }
    return moved;
  }

  /** Open the lens for a sprint through `zoom`, so `fov` stays the one the person chose. At 0 the lens is exactly as it was. */
  private widenView(camera: THREE.PerspectiveCamera, view: number): void {
    if (view === this.sprintView) return;
    this.sprintView = view;
    camera.zoom = this.baseZoom * (1 - SPRINT_ZOOM_OUT * view);
    camera.updateProjectionMatrix();
  }

  /** The highest ledge above their feet they catch in the air or from a ladder. */
  private airReach(): number {
    return Math.max(this.config.maxStepUpM, this.config.ledgeM - LEDGE_JUMP_M);
  }

  private climber(position: THREE.Vector3, dir: Facing, footY = this.footY): Climber {
    return { x: position.x, z: position.z, footY, dir, eyeHeightM: this.config.eyeHeightM, radiusM: this.config.collisionRadiusM };
  }

  /** Pushing forward in the air: a ledge to pull up onto. Pushing forward anywhere: a ladder. Pushing over an edge: a ladder down it. */
  private reachForClimb(position: THREE.Vector3, atEdge: boolean): void {
    const forward = this.heldKeys.has("forward");
    // They may let go of the key once they are down, and the next push takes them up again.
    if (!forward) this.climbDown = false;
    if (!forward && !atEdge) return;
    const dir = { x: -Math.sin(this.yaw), z: -Math.cos(this.yaw) };
    if (forward && this.airborne) {
      const ledge = findLedge(this.spatialIndex, this.climber(position, dir), {
        minY: this.footY < this.takeoff.y ? this.footY + 0.1 : this.takeoff.y + this.config.maxStepUpM,
        maxY: Math.max(this.takeoff.y + this.config.ledgeM, this.footY + this.airReach()),
      });
      if (ledge) {
        this.pullUp(position, ledge);
        return;
      }
    }
    if (this.sinceHoldLook < HOLD_LOOK_SECONDS) return;
    this.sinceHoldLook = 0;
    if (atEdge) {
      const speed = Math.hypot(this.velocity.x, this.velocity.z);
      if (speed > 0) this.reachBelowEdge(position, { x: this.velocity.x / speed, z: this.velocity.z / speed });
      return;
    }
    const hold = findHold(this.spatialIndex, this.climber(position, dir), this.climbable);
    if (!hold) {
      const over = findLeanBeyond(this.spatialIndex, this.climber(position, dir), this.climbable);
      if (over) this.stepOnto(position, dir, over);
      return;
    }
    // Close enough to hold on, never pushed back into whatever is behind.
    const nearer = Math.max(0, hold.distance - HOLD_DISTANCE_M);
    const to = new THREE.Vector3(position.x + dir.x * nearer - dir.z * hold.aside, this.footY, position.z + dir.z * nearer + dir.x * hold.aside);
    this.glide(position, to, 0.16, { hold: { ...hold, distance: hold.distance - nearer }, dir });
  }

  /** Turn round and step down onto a ladder that comes up to this edge. */
  private reachBelowEdge(position: THREE.Vector3, out: Facing): void {
    const beyond = 0.95;
    if (!clearAhead(this.spatialIndex, position, this.footY, out, beyond)) return;
    const at = new THREE.Vector3(position.x + out.x * beyond, 0, position.z + out.z * beyond);
    const dir = { x: -out.x, z: -out.z };
    const hold = findHold(this.spatialIndex, this.climber(at, dir, this.footY - 1.3), this.climbable, 0.8);
    if (!hold) return;
    const nearer = Math.max(0, hold.distance - HOLD_DISTANCE_M);
    at.set(at.x + dir.x * nearer - dir.z * hold.aside, this.footY - 0.9, at.z + dir.z * nearer + dir.x * hold.aside);
    this.climbDown = this.heldKeys.has("forward");
    this.glide(position, at, 0.6, { hold: { ...hold, distance: hold.distance - nearer }, dir });
  }

  /** Turn round and step out past the top of something that leans up to this edge, onto it. */
  private stepOnto(position: THREE.Vector3, out: Facing, { distance, leans }: { readonly distance: number; readonly leans: Leans }): void {
    const dir = { x: leans.forward.x, z: leans.forward.z };
    const footY = this.footY - 0.9;
    const beyond = distance + 0.9;
    const at = new THREE.Vector3(position.x + out.x * beyond, 0, position.z + out.z * beyond);
    const hold = findHold(this.spatialIndex, this.climber(at, dir, footY), this.climbable, 1.2);
    if (!hold) return;
    const nearer = hold.distance - HOLD_DISTANCE_M;
    at.set(at.x + dir.x * nearer - dir.z * hold.aside, footY, at.z + dir.z * nearer + dir.x * hold.aside);
    this.climbDown = this.heldKeys.has("forward");
    this.glide(position, at, 0.7, { hold: { ...hold, distance: HOLD_DISTANCE_M }, dir });
  }

  /** Up over a ledge, going where it goes meanwhile. */
  private pullUp(position: THREE.Vector3, { at, on }: Ledge): void {
    const frame = new THREE.Object3D();
    frame.position.copy(at);
    this.glide(position, frame.position, 0.3 + 0.28 * (at.y - this.footY), null, { on, frame, at: on.worldToLocal(at.clone()) });
  }

  private glide(position: THREE.Vector3, to: THREE.Vector3, seconds: number, then: Extract<Climb, { from: unknown }>["then"], edge: Edge | null = null): void {
    this.climb = { from: new THREE.Vector3(position.x, this.footY, position.z), to, seconds, elapsed: 0, then, edge };
    this.airborne = true;
    this.verticalSpeed = 0;
    this.velocity.set(0, 0, 0);
  }

  private stepClimb(position: THREE.Vector3, colliders: readonly THREE.Object3D[], dt: number): void {
    const { climb } = this;
    if (!climb) return;
    if ("hold" in climb) {
      this.stepHold(position, climb, colliders, dt);
    } else {
      climb.elapsed += dt;
      const { from, to, edge } = climb;
      // Movers keep their `matrixWorld` current.
      if (edge) to.copy(edge.at).applyMatrix4(edge.on.matrixWorld);
      const t = Math.min(1, climb.elapsed / climb.seconds);
      // Up and then over, or out and then down.
      const first = ease(Math.min(1, t / 0.65));
      const second = ease(Math.max(0, (t - 0.35) / 0.65));
      const up = edge !== null || to.y >= from.y;
      this.footY = THREE.MathUtils.lerp(from.y, to.y, up ? first : second);
      const across = up ? second : first;
      position.x = THREE.MathUtils.lerp(from.x, to.x, across);
      position.z = THREE.MathUtils.lerp(from.z, to.z, across);
      if (t === 1 && climb.then) this.climb = climb.then;
      else if (t === 1) this.land();
    }
    this.supportY = this.footY;
  }

  /** Forward climbs, back climbs down, and neither hangs on. */
  private stepHold(position: THREE.Vector3, { hold, dir }: Extract<Climb, { hold: unknown }>, colliders: readonly THREE.Object3D[], dt: number): void {
    const forward = this.heldKeys.has("forward");
    if (!forward) this.climbDown = false;
    const want = Number(forward) * (this.climbDown ? -1 : 1) - Number(this.heldKeys.has("back"));
    if (want === 0) return;
    const travel = this.config.ladderSpeedMps * (this.sprinting ? 1.8 : 1) * Math.min(3, this.speedScale) * dt;
    const lean = hold.part?.leans?.perM ?? 0;
    if (want > 0) {
      const ledge = findLedge(this.spatialIndex, this.climber(position, dir), { minY: this.footY + 0.15, maxY: this.footY + this.airReach() }, hold.part?.leans);
      if (ledge) return this.pullUp(position, ledge);
      if (this.verticalHit(position, this.footY + this.currentEyeHeight + HEAD_CLEARANCE_M, travel)) return;
      if (!holds(this.spatialIndex, this.climber(this.along(position, dir, travel * lean), dir, this.footY + travel), hold, this.climbable)) return;
      this.footY += travel;
      position.copy(this.along(position, dir, travel * lean));
      return;
    }
    const floor = resolveGroundHeight(position, this.footY, colliders, 0.05, this.spatialIndex);
    if (floor !== null && floor >= this.footY - travel) {
      this.footY = floor;
      this.climbRest = LET_GO_SECONDS;
      return this.land();
    }
    this.footY -= travel;
    position.copy(this.along(position, dir, -travel * lean));
    // The run ends above the floor: drop the rest.
    if (!holds(this.spatialIndex, this.climber(position, dir, this.footY - 0.8), hold, this.climbable)
      && !holds(this.spatialIndex, this.climber(position, dir), hold, this.climbable)) this.letGo();
  }

  private along(position: THREE.Vector3, dir: Facing, by: number): THREE.Vector3 {
    return this.nextAt.set(position.x + dir.x * by, position.y, position.z + dir.z * by);
  }

  private land(): void {
    this.climb = null;
    this.airborne = false;
    this.verticalSpeed = 0;
    this.hasSupport = true;
    this.groundSettled = false;
  }

  private letGo(): void {
    const { climb, camera } = this;
    if (!climb || !("hold" in climb) || !camera) return;
    this.climb = null;
    this.climbRest = LET_GO_SECONDS;
    this.airborne = true;
    this.verticalSpeed = 0;
    // Clear of the rungs, and no further.
    this.velocity.set(-climb.dir.x * LET_GO_MPS, 0, -climb.dir.z * LET_GO_MPS);
    this.takeoff.set(camera.position.x, this.footY, camera.position.z);
  }

  /** How far the eye moves this step toward a stance `change` metres away. */
  private eyeStep(change: number, dt: number): number {
    if (Math.abs(change) < 1e-3 && Math.abs(this.eyeSpeed) < 0.01) {
      this.eyeSpeed = 0;
      return change;
    }
    // A critically damped spring, solved exactly so every frame rate draws the same crouch.
    const push = this.eyeSpeed - CROUCH_RATE * change;
    const decay = Math.exp(-CROUCH_RATE * dt);
    this.eyeSpeed = (this.eyeSpeed - CROUCH_RATE * push * dt) * decay;
    return change + (push * dt - change) * decay;
  }

  /** 0 standing, 1 fully crouched. Between the two while the eye moves, or while something low holds the head down. */
  private stoop(): number {
    const { eyeHeightM, crouchEyeHeightM } = this.config;
    if (eyeHeightM <= crouchEyeHeightM) return Number(this.crouched);
    if (this.landing) return 0;
    return THREE.MathUtils.clamp((eyeHeightM - this.currentEyeHeight) / (eyeHeightM - crouchEyeHeightM), 0, 1);
  }

  dispose(): void {
    this.stop();
  }

  /** A hand takes the pointer's travel, in pixels, and the head stays still until it gives it back with null. */
  grab(hand: ((right: number, down: number) => void) | null): void {
    this.grip = hand;
    this.edge.set(0, 0);
    // Someone who lets go with the button still down doesn't start to look round.
    if (!hand) this.draggingLook = false;
  }

  private pointerMoved(right: number, down: number): void {
    if (this.grip) this.grip(right, down);
    else this.applyLookDelta(right, down);
  }

  /** Turn while an arrow key is held. Eased, and the same turn however the time is cut into frames. */
  private lookByKeys(dt: number): void {
    const { heldLook, keyLook } = this;
    if (heldLook.size === 0 && keyLook.lengthSq() === 0) return;
    const eased = 1 - Math.exp(-KEY_LOOK_RATE * dt);
    const turn = (axis: "x" | "y", target: number) => {
      const short = target - keyLook[axis];
      keyLook[axis] += short * eased;
      return target * dt - (short * eased) / KEY_LOOK_RATE;
    };
    this.yaw += turn("x", KEY_TURN_RADPS * (Number(heldLook.has("left")) - Number(heldLook.has("right"))));
    const tilt = turn("y", KEY_TILT_RADPS * (Number(heldLook.has("up")) - Number(heldLook.has("down"))));
    this.pitch = THREE.MathUtils.clamp(this.pitch + tilt, -WALK_MAX_PITCH_RAD, WALK_MAX_PITCH_RAD);
    if (heldLook.size === 0 && keyLook.length() < 1e-3) keyLook.set(0, 0);
    this.lookDirty = true;
  }

  private applyLookDelta(deltaX: number, deltaY: number): void {
    if (this.grip) return;
    if (!Number.isFinite(deltaX) || !Number.isFinite(deltaY)) return;
    if (deltaX === 0 && deltaY === 0) return;
    this.yaw -= deltaX * this.config.lookSensitivity;
    this.pitch = THREE.MathUtils.clamp(
      this.pitch - deltaY * this.config.lookSensitivity,
      -WALK_MAX_PITCH_RAD,
      WALK_MAX_PITCH_RAD,
    );
    this.lookDirty = true;
  }

  private bindEvents(onLens?: (fovDeg: number, settle: boolean) => void): void {
    const dom = this.domElement;
    let dragged = false;
    let steering: { id: number; x: number; y: number } | undefined;
    let hoverReady = this.config.cursorMode !== "visible";
    const pauseHover = () => { hoverReady = false; this.edge.set(0, 0); };

    if (typeof window !== "undefined") {
      const onKeyDown = (e: KeyboardEvent) => {
        if (!this.active || this.navigationPaused) return;
        if (isTyping(e.target)) return;
        if (dialogOwnsWalkKey(e)) return;

        if (e.code === "Escape") {
          if (e.defaultPrevented) return;
          e.preventDefault();
          this.stop();
          return;
        }
        if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
        if (e.target instanceof Element && e.target.closest('[role="slider"]')) return;
        if (e.code === GAME_WALK_ACTIONS.jump) {
          if (e.target instanceof Element && e.target.closest('button, a[href], summary, [role="button"], [role="checkbox"], [role="switch"], [role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"], [role="radio"], [role="tab"], [role="option"], [role="treeitem"], [role="listbox"], [role="tree"], [role="combobox"]')) return;
          e.preventDefault();
          if (!e.repeat) this.pressSpace(e.timeStamp);
          return;
        }
        if (GAME_WALK_ACTIONS.sprint.includes(e.code)) {
          if (this.config.abilities.sprint) this.sprintKeys.add(e.code);
          return;
        }
        if (e.code === GAME_WALK_ACTIONS.crouch && !e.repeat) {
          e.preventDefault();
          if (!this.riding) this.crouched = !this.crouched;
          return;
        }
        const look = lookKeyOf(e.code);
        if (look) {
          if (arrowsBelongTo(e.target)) return;
          e.preventDefault();
          this.heldLook.add(look);
          return;
        }
        const dir = walkKeyOf(e.code);
        if ((dir === "up" || dir === "down") && !this.flying) return;
        // E rises in flight, unless it is offered for something in reach. Held on after using that, it doesn't start to rise.
        if (dir === "up" && !this.heldKeys.has("up") && (e.repeat || this.useKeyTaken?.())) return;
        if (dir) {
          e.preventDefault();
          if (!e.repeat && !this.riding && dir !== "up" && dir !== "down") this.freshKeys.add(dir);
          this.holdDirection(dir, true);
        }
      };

      const onKeyUp = (e: KeyboardEvent) => {
        if (!this.active) return;
        if (e.code === GAME_WALK_ACTIONS.jump) this.spaceHeld = false;
        if (GAME_WALK_ACTIONS.sprint.includes(e.code)) {
          this.sprintKeys.delete(e.code);
          return;
        }
        const look = lookKeyOf(e.code);
        if (look) this.heldLook.delete(look);
        const dir = walkKeyOf(e.code);
        if (dir) {
          this.holdDirection(dir, false);
        }
      };

      const onBlur = () => {
        steering = undefined;
        pauseHover();
        this.spaceHeld = false;
        this.jumpSoon = 0;
        this.lastSpaceAt = -Infinity;
        this.heldKeys.clear();
        this.freshKeys.clear();
        this.stopKeyLook();
        this.sprintKeys.clear();
        this.draggingLook = false;
      };

      window.addEventListener("keydown", onKeyDown);
      window.addEventListener("keyup", onKeyUp, { capture: true });
      this.cleanupListeners.push(onWalkFocusLost(window, onBlur));
      this.cleanupListeners.push(() => {
        window.removeEventListener("keydown", onKeyDown);
        window.removeEventListener("keyup", onKeyUp, { capture: true });
      });
    }

    if (typeof document !== "undefined") {
      const onPointerLockChange = () => {
        pauseHover();
        this.pointerLocked = this.domElement !== null && document.pointerLockElement === this.domElement;
        if (this.pointerLocked) {
          this.draggingLook = false;
        }
      };

      const onMouseMove = (e: MouseEvent) => {
        if (!this.active || this.navigationPaused) return;
        if (this.pointerLocked) {
          this.pointerMoved(e.movementX, e.movementY);
        } else if (this.draggingLook) {
          const dx = e.clientX - this.lastDragX;
          const dy = e.clientY - this.lastDragY;
          this.lastDragX = e.clientX;
          this.lastDragY = e.clientY;
          if (dx !== 0 || dy !== 0) dragged = true;
          this.pointerMoved(dx, dy);
        } else if (dom && e.target === dom && e.buttons === 0) {
          // Free look over the model only. Ignore the jump from a menu, another tab or lock release.
          if (hoverReady) this.applyLookDelta(e.movementX, e.movementY);
          hoverReady = true;
          if (this.config.cursorMode === "visible") {
            const rect = dom.getBoundingClientRect();
            this.edge.set(edgeRate(e.clientX - rect.left, rect.width), edgeRate(e.clientY - rect.top, rect.height));
          }
        }
      };

      const onMouseUp = (e: MouseEvent) => {
        if (e.button === 0) this.draggingLook = false;
      };

      document.addEventListener("pointerlockchange", onPointerLockChange);
      document.addEventListener("mousemove", onMouseMove);
      document.addEventListener("mouseup", onMouseUp);
      this.cleanupListeners.push(() => {
        document.removeEventListener("pointerlockchange", onPointerLockChange);
        document.removeEventListener("mousemove", onMouseMove);
        document.removeEventListener("mouseup", onMouseUp);
      });
    }

    if (dom) {
      const onClick = (e: MouseEvent) => {
        // A finger looks by swiping and has no cursor to lock.
        if ("pointerType" in e && e.pointerType === "touch") return;
        if (!this.active || this.navigationPaused || this.pointerLocked || dragged || this.config.cursorMode === "visible") return;
        const lockFn = (dom as HTMLElement & { requestPointerLock?: () => Promise<void> | void }).requestPointerLock;
        if (typeof lockFn === "function") {
          try {
            const maybePromise = lockFn.call(dom);
            if (maybePromise && typeof (maybePromise as Promise<void>).catch === "function") {
              (maybePromise as Promise<void>).catch(() => {
                // Pointer lock declined or unavailable; drag-to-look fallback remains active
              });
            }
          } catch {
            // Pointer lock unavailable; drag-to-look fallback remains active
          }
        }
      };

      const onMouseDown = (e: MouseEvent) => {
        if (!this.active || this.navigationPaused || this.pointerLocked) return;
        if (e.button !== 0) return;
        this.edge.set(0, 0);
        dragged = false;
        this.draggingLook = true;
        this.lastDragX = e.clientX;
        this.lastDragY = e.clientY;
      };

      const sources = new WheelSourceTracker();
      let lensTimer: ReturnType<typeof setTimeout> | undefined;
      const settleLens = () => {
        if (lensTimer === undefined) return;
        clearTimeout(lensTimer);
        lensTimer = undefined;
        if (this.camera) onLens?.(this.camera.fov, true);
      };
      // A pinch changes focal length, leaving the eye, direction and pace alone.
      const magnify = (factor: number) => {
        if (!this.camera || !onLens || !Number.isFinite(factor) || factor <= 0 || factor === 1) return;
        const halfAngle = THREE.MathUtils.degToRad(this.camera.fov) / 2;
        onLens(2 * THREE.MathUtils.radToDeg(Math.atan(Math.tan(halfAngle) / factor)), false);
        clearTimeout(lensTimer);
        lensTimer = setTimeout(settleLens, WHEEL_STREAM_GAP_MS);
      };
      const onWheel = (e: WheelEvent) => {
        if (!this.active || this.navigationPaused) return;
        e.preventDefault();
        if (e.ctrlKey) {
          magnify(wheelMagnification(e));
        } else if (sources.classify(e, e.timeStamp) === "trackpad") {
          this.applyLookDelta(-e.deltaX, -e.deltaY);
        } else if (e.deltaY !== 0) {
          const direction = e.deltaY < 0 ? 1 : -1;
          if (this.onSpeedStep) this.onSpeedStep(direction);
          else this.setSpeedScale(this.speedScale * 10 ** (direction * WALK_SPEED_WHEEL_LOG_STEP));
        }
      };
      // Safari reports cumulative pinch scale rather than Ctrl-wheel deltas.
      let gestureScale = 1;
      const onGesture = (e: Event) => {
        if (!this.active || this.navigationPaused) return;
        e.preventDefault();
        if (e.type === "gesturestart") gestureScale = 1;
        if (e.type === "gestureend") return settleLens();
        if (e.type !== "gesturechange" || !("scale" in e)) return;
        const scale = e.scale;
        if (typeof scale !== "number" || !Number.isFinite(scale) || scale <= 0) return;
        magnify(scale / gestureScale);
        gestureScale = scale;
      };
      const gestures = ["gesturestart", "gesturechange", "gestureend"];
      for (const type of gestures) dom.addEventListener(type, onGesture, { passive: false });

      // The movement button can own the primary touch. Steer with the first
      // touch that starts on this canvas, using its implicit touch capture.
      const beginSwipe = (e: PointerEvent) => {
        if (this.navigationPaused || e.pointerType !== "touch" || steering) return;
        pauseHover();
        steering = { id: e.pointerId, x: e.clientX, y: e.clientY };
      };
      const swipe = (e: PointerEvent) => {
        if (this.navigationPaused || !steering || e.pointerId !== steering.id) return;
        // Touch movementX/Y may be zero even when the finger moves.
        this.applyLookDelta(e.clientX - steering.x, e.clientY - steering.y);
        steering.x = e.clientX;
        steering.y = e.clientY;
      };
      const endSwipe = (e: PointerEvent) => {
        if (e.pointerId === steering?.id) steering = undefined;
      };
      const ends = ["pointerup", "pointercancel", "lostpointercapture"] as const;
      dom.addEventListener("pointerdown", beginSwipe);
      dom.addEventListener("pointermove", swipe);
      for (const type of ends) dom.addEventListener(type, endSwipe);
      this.cleanupListeners.push(() => {
        dom.removeEventListener("pointerdown", beginSwipe);
        dom.removeEventListener("pointermove", swipe);
        for (const type of ends) dom.removeEventListener(type, endSwipe);
      });
      dom.addEventListener("mouseleave", pauseHover);
      dom.addEventListener("click", onClick);
      dom.addEventListener("mousedown", onMouseDown);
      dom.addEventListener("wheel", onWheel, { passive: false });
      this.cleanupListeners.push(() => {
        settleLens();
        for (const type of gestures) dom.removeEventListener(type, onGesture);
        dom.removeEventListener("mouseleave", pauseHover);
        dom.removeEventListener("click", onClick);
        dom.removeEventListener("mousedown", onMouseDown);
        dom.removeEventListener("wheel", onWheel);
      });
    }
  }
}
