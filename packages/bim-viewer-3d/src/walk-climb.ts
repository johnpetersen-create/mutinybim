import * as THREE from "three";
import type { ColliderSpatialIndex } from "./collider-index";

/**
 * What a walker can climb: a ledge with room to stand on it, a run of rungs,
 * or a part whose own definition says so. Each look casts a fixed number of
 * short rays at what is within reach, and stops at the first that says no.
 */

/** A walker's body and which way they climb. `dir` is level and one metre long. */
export interface Climber {
  readonly x: number;
  readonly z: number;
  /** Feet and eyes, scene metres. */
  readonly footY: number;
  readonly eyeHeightM: number;
  readonly radiusM: number;
  readonly dir: { readonly x: number; readonly z: number };
}

export interface LedgeRange {
  readonly minY: number;
  readonly maxY: number;
}

/** Room above the eye for the rest of the head. */
const HEAD_M = 0.12;
const SOLE_M = 0.12;
/** How far past the body a ledge is looked for. The last clears a ladder standing off the landing it serves. */
const LEDGE_REACH_M = [0.12, 0.36, 0.6] as const;
const RUNG_PITCH_MIN_M = 0.18;
const RUNG_PITCH_MAX_M = 0.42;
/** Rays this far apart find any rung at least this thick. */
const RUNG_SCAN_M = 0.024;
/** A rung is no deeper than this: shelves and treads go on. */
const RUNG_DEPTH_M = 0.09;
const RUNGS_NEEDED = 3;
/** Hands reach this far above the feet on a ladder. */
const HAND_M = 1.7;

const UP = new THREE.Vector3(0, 1, 0);
const DOWN = new THREE.Vector3(0, -1, 0);
const RAY = new THREE.Raycaster();
const FROM = new THREE.Vector3();
const FACING = new THREE.Vector3();
const NORMAL = new THREE.Vector3();
const AROUND = [[1, 0], [-1, 0], [0, 1], [0, -1]] as const;

function cast(near: THREE.Object3D[], x: number, y: number, z: number, along: THREE.Vector3, far: number): THREE.Intersection[] {
  RAY.set(FROM.set(x, y, z), along);
  RAY.near = 0;
  RAY.far = far;
  return RAY.intersectObjects(near, false);
}

const clear = (near: THREE.Object3D[], x: number, y: number, z: number, along: THREE.Vector3, far: number) => cast(near, x, y, z, along, far).length === 0;

function facesUp({ face, object }: THREE.Intersection): boolean {
  return face !== undefined && face !== null && NORMAL.copy(face.normal).transformDirection(object.matrixWorld).y > 0.7;
}

/** Both soles rest here, and the whole body fits above. */
function standsAt(near: THREE.Object3D[], x: number, y: number, z: number, eyeHeightM: number, radiusM: number): boolean {
  const standing = eyeHeightM + HEAD_M;
  return AROUND.every(([ax, az]) => !clear(near, x + ax * SOLE_M, y + 0.06, z + az * SOLE_M, DOWN, 0.12))
    && clear(near, x, y + 0.02, z, UP, standing)
    && AROUND.every(([ax, az]) => clear(near, x + ax * radiusM * 0.7, y + 0.1, z + az * radiusM * 0.7, UP, standing - 0.1));
}

/** Where a climber would stand on the ledge in front of them, or null. At most 45 rays, and one or two where there is no ledge. */
export function findLedge(index: ColliderSpatialIndex, body: Climber, { minY, maxY }: LedgeRange): THREE.Vector3 | null {
  const { x, z, dir, radiusM, eyeHeightM } = body;
  const near = index.query(x, z, radiusM + 1);
  if (near.length === 0 || maxY <= minY) return null;
  const standing = eyeHeightM + HEAD_M;
  for (const past of LEDGE_REACH_M) {
    const reach = radiusM + past;
    const px = x + dir.x * reach;
    const pz = z + dir.z * reach;
    const top = cast(near, px, maxY + 0.01, pz, DOWN, maxY - minY + 0.01)[0];
    if (!top || !facesUp(top)) continue;
    const { y } = top.point;
    // Both feet, then the whole body, then the way up and over.
    if (!standsAt(near, px, y, pz, eyeHeightM, radiusM)) continue;
    if (!clear(near, x, body.footY + eyeHeightM * 0.6, z, UP, y + standing - body.footY - eyeHeightM * 0.6)) continue;
    FACING.set(dir.x, 0, dir.z);
    if ([0.1, 0.55, 1.06, eyeHeightM].some((up) => !clear(near, x, y + up, z, FACING, reach + SOLE_M))) continue;
    return new THREE.Vector3(px, y, pz);
  }
  return null;
}

/** Floor at about `spot`'s height with room to stand on it, and nothing between there and `from`. */
export function findRoom(near: THREE.Object3D[], spot: THREE.Vector3, from: THREE.Vector3, { eyeHeightM, radiusM }: Pick<Climber, "eyeHeightM" | "radiusM">): THREE.Vector3 | null {
  const floor = cast(near, spot.x, spot.y + 0.5, spot.z, DOWN, 1.1)[0];
  if (!floor || !facesUp(floor) || !standsAt(near, spot.x, floor.point.y, spot.z, eyeHeightM, radiusM)) return null;
  FACING.set(spot.x - from.x, 0, spot.z - from.z);
  const far = FACING.length();
  FACING.normalize();
  return [0.5, 1.3].every((up) => clear(near, from.x, from.y + up, from.z, FACING, far + radiusM)) ? floor.point.clone() : null;
}

/** Whether what a ray hit is made for climbing. Reads the ray at once: the next look moves it. */
export type Climbable = (hit: THREE.Intersection, ray: THREE.Raycaster) => boolean;

/** Something to climb, and how far in front of the climber it is. */
export interface Hold {
  readonly distance: number;
  /** Rungs are held one above the other. A face can be held anywhere. */
  readonly rungs: boolean;
}

/** Rungs or a climbable face straight ahead, or null. At most 21 rays. */
export function findHold(index: ColliderSpatialIndex, body: Climber, climbable?: Climbable): Hold | null {
  const { x, z, dir, footY, radiusM } = body;
  const far = radiusM + 0.2;
  const near = index.query(x, z, far);
  if (near.length === 0) return null;
  const face = climbable && cast(near, x, footY + 1, z, FACING.set(dir.x, 0, dir.z), far)[0];
  if (face && climbable(face, RAY)) return { distance: face.distance, rungs: false };
  // One pitch of the run, scanned finely enough that no rung falls between two rays.
  let distance = Infinity;
  for (let up = 0; up < RUNG_PITCH_MAX_M; up += RUNG_SCAN_M) {
    distance = Math.min(distance, cast(near, x, footY + 0.7 + up, z, FACING.set(dir.x, 0, dir.z), far)[0]?.distance ?? Infinity);
  }
  if (distance === Infinity) return null;
  const at = distance + 0.008;
  const tops = cast(near, x + dir.x * at, footY + 2.1, z + dir.z * at, DOWN, 2.1).filter(facesUp).map((hit) => hit.point.y);
  let even = 1;
  for (let i = 1; i < tops.length && even < RUNGS_NEEDED; i++) {
    const pitch = (tops[i - 1] ?? NaN) - (tops[i] ?? NaN);
    // The rung drawing and its edges can both report one top.
    if (pitch < 0.005) continue;
    even = pitch >= RUNG_PITCH_MIN_M && pitch <= RUNG_PITCH_MAX_M ? even + 1 : 1;
  }
  if (even < RUNGS_NEEDED) return null;
  // Nothing goes on behind the run, as shelves and treads do.
  const behind = at + RUNG_DEPTH_M;
  const deep = cast(near, x + dir.x * behind, footY + 2.1, z + dir.z * behind, DOWN, 2.1).filter(facesUp);
  return deep.length >= RUNGS_NEEDED ? null : { distance, rungs: true };
}

/** Half a rung's thickness. */
export const RUNG_HALF_M = 0.013;
/** How far to its side of the body each hand takes a rung. */
const HAND_APART_M = 0.12;

/** The rungs of a run to one side of the body (-1 left, 1 right), highest first: the middle of each. One ray. */
export function rungsBeside(index: ColliderSpatialIndex, body: Climber, hold: Hold, side: -1 | 1): THREE.Vector3[] {
  const { x, z, dir, footY, radiusM } = body;
  if (!hold.rungs) return [];
  const at = hold.distance + RUNG_HALF_M;
  const px = x + dir.x * at - dir.z * side * HAND_APART_M, pz = z + dir.z * at + dir.x * side * HAND_APART_M;
  const out: THREE.Vector3[] = [];
  for (const hit of cast(index.query(x, z, radiusM + 0.3), px, footY + 2.1, pz, DOWN, 1.3)) {
    // The rung drawing and its edges can both report one top.
    const y = hit.point.y - RUNG_HALF_M;
    if (facesUp(hit) && Math.abs((out.at(-1)?.y ?? Infinity) - y) > 0.005) out.push(hit.point.clone().setY(y));
  }
  return out;
}

/** Whether a body can pass out over an edge this far. Two rays. */
export function clearAhead(index: ColliderSpatialIndex, at: { readonly x: number; readonly z: number }, footY: number, dir: Climber["dir"], distance: number): boolean {
  const near = index.query(at.x, at.z, distance);
  FACING.set(dir.x, 0, dir.z);
  return [0.5, 1.3].every((up) => clear(near, at.x, footY + up, at.z, FACING, distance));
}

/** Whether there is still something to hold with the feet here. One ray. */
export function holds(index: ColliderSpatialIndex, body: Climber, hold: Hold, climbable?: Climbable): boolean {
  const { x, z, dir, footY, radiusM } = body;
  const near = index.query(x, z, radiusM + 0.3);
  if (hold.rungs) {
    const at = hold.distance + 0.008;
    return cast(near, x + dir.x * at, footY + HAND_M, z + dir.z * at, DOWN, HAND_M - 0.9).length > 0;
  }
  const face = cast(near, x, footY + 1.1, z, FACING.set(dir.x, 0, dir.z), hold.distance + 0.15)[0];
  return face !== undefined && (climbable?.(face, RAY) ?? false);
}
