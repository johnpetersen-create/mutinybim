import * as THREE from "three";
import { gripStill } from "@permitzip/bim-kernel";
import { colliderSource, type ColliderSpatialIndex } from "./collider-index";
import type { HandHold } from "./walk-grip";
import { handGrip, still } from "./walk-hold";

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
/**
 * Heights above the foot where a guard's top rail is, metres: 34 to 45 in. A
 * rail is too thin for the body's two probes to meet, so these are closer
 * together than one is thick, straight ahead only: a rail runs across.
 */
export const GUARD_M: readonly number[] = Array.from({ length: 9 }, (_, i) => 0.87 + i * 0.034);
/** Rays this far apart find any rung at least this thick. */
const RUNG_SCAN_M = 0.024;
/** A rung is no deeper than this: shelves and treads go on. */
const RUNG_DEPTH_M = 0.09;
const RUNGS_NEEDED = 3;
/** Hands reach this far above the feet on a ladder. */
const HAND_M = 1.7;

/** What is looked at round someone who may have to move aside. */
const NEAR_M = 3;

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

/** Where someone would stand on a ledge, and what it belongs to. */
export interface Ledge {
  readonly at: THREE.Vector3;
  /** Its own object. It may be moving. */
  readonly on: THREE.Object3D;
}

/** The ledge in front of a climber with room to stand on it, or null. At most 45 rays, and one or two where there is no ledge. Off something that leans, they step past its top when there is room to: 15 more. */
export function findLedge(index: ColliderSpatialIndex, body: Climber, { minY, maxY }: LedgeRange, leans?: Leans): Ledge | null {
  const { x, z, dir, radiusM, eyeHeightM } = body;
  if (maxY <= minY) return null;
  const near = index.forRays(x, z, radiusM + (leans ? 2 : 1)).filter((o) => o !== leans?.body);
  if (near.length === 0) return null;
  const standing = eyeHeightM + HEAD_M;
  const ledgeAt = (reach: number): Ledge | null => {
    const px = x + dir.x * reach;
    const pz = z + dir.z * reach;
    const top = cast(near, px, maxY + 0.01, pz, DOWN, maxY - minY + 0.01)[0];
    if (!top || !facesUp(top)) return null;
    const { y } = top.point;
    // Both feet, then the whole body, then the way up and over.
    if (!standsAt(near, px, y, pz, eyeHeightM, radiusM)) return null;
    if (!clear(near, x, body.footY + eyeHeightM * 0.6, z, UP, y + standing - body.footY - eyeHeightM * 0.6)) return null;
    FACING.set(dir.x, 0, dir.z);
    if ([0.1, 0.55, 1.06, eyeHeightM].some((up) => !clear(near, x, y + up, z, FACING, reach + SOLE_M))) return null;
    return { at: new THREE.Vector3(px, y, pz), on: colliderSource(top.object).object };
  };
  for (const further of LEDGE_REACH_M) {
    const ledge = ledgeAt(radiusM + further);
    if (ledge) return (leans && ledgeAt(aheadOf(body, leans, ledge.at.y + standing) + radiusM)) ?? ledge;
  }
  return null;
}

type Body = Pick<Climber, "eyeHeightM" | "radiusM">;

/** Floor at about `spot`'s height with room to stand on it. */
export function roomAt(near: THREE.Object3D[], spot: THREE.Vector3, { eyeHeightM, radiusM }: Body): THREE.Vector3 | null {
  const floor = cast(near, spot.x, spot.y + 0.5, spot.z, DOWN, 1.1)[0];
  return floor && facesUp(floor) && standsAt(near, spot.x, floor.point.y, spot.z, eyeHeightM, radiusM) ? floor.point.clone() : null;
}

/** Room at about `spot`'s height, and nothing between there and `from`: no wall, and no guard rail. */
export function findRoom(near: THREE.Object3D[], spot: THREE.Vector3, from: THREE.Vector3, body: Body): THREE.Vector3 | null {
  const room = roomAt(near, spot, body);
  if (!room) return null;
  FACING.set(spot.x - from.x, 0, spot.z - from.z);
  const far = FACING.length();
  FACING.normalize();
  return [0.5, ...GUARD_M, 1.3].every((up) => clear(near, from.x, from.y + up, from.z, FACING, far + body.radiusM)) ? room : null;
}

/** How hands hold something made for climbing. */
export interface ClimbedPart {
  /** What a hand near this point holds, when the part says. Absent: whatever is in reach there, by its shape. */
  hold?(near: THREE.Vector3): HandHold | null;
  /** It leans: a climber goes forward as they go up, and holds its sides. */
  readonly leans?: Leans;
}

export interface Leans {
  /** The way they face who climb it, level and one metre long. */
  readonly forward: Readonly<THREE.Vector3>;
  /** How far forward it goes for each metre up. */
  readonly perM: number;
  /** A point on its middle line. */
  readonly middle: Readonly<THREE.Vector3>;
  readonly halfWidth: number;
  /** What is met of it. Whoever climbs it steps off past this. */
  readonly body: THREE.Object3D;
}

/** Further than this and they have lost their place. */
const ASIDE_M = [0.35, 0.65, 1, 1.4, 1.9, 2.4] as const;
/** Rather than go further than this, stand on what has come up under them. */
const ASIDE_FIRST_M = 1;
const ACROSS = [[1, 0], [0, 1], [Math.SQRT1_2, Math.SQRT1_2], [Math.SQRT1_2, -Math.SQRT1_2]] as const;
const TOWARD = new THREE.Vector3();
/** Less than this is the same room. */
const SAME_ROOM_M = 0.002;

/**
 * How much room a body has round it here, up to its own radius. 0 when
 * something solid stands where it does. Only the outsides of things are hit,
 * so a body in the middle of a thick wall touches nothing: there, more is
 * entered on the way in to them than on the way out.
 */
function roomRound(near: THREE.Object3D[], { x, y, z }: THREE.Vector3, { eyeHeightM, stepM, radiusM }: Standing): number {
  const low = Math.min(stepM + 0.1, eyeHeightM);
  const met = (px: number, up: number, pz: number, dx: number, dz: number, far: number) => new Set(cast(near, px, y + up, pz, TOWARD.set(dx, 0, dz), far).map((hit) => Math.round(hit.distance * 1000))).size;
  const inside = (up: number, dx: number, dz: number) => met(x + dx * NEAR_M, up, z + dz * NEAR_M, -dx, -dz, NEAR_M) > met(x, up, z, dx, dz, NEAR_M);
  let room = radiusM;
  for (const up of [low, (low + eyeHeightM) / 2, eyeHeightM]) {
    for (const [dx, dz] of ACROSS) {
      if (inside(up, dx, dz) && inside(up, -dx, -dz)) return 0;
      for (const way of [1, -1]) room = Math.min(room, cast(near, x, y + up, z, TOWARD.set(dx * way, 0, dz * way), radiusM)[0]?.distance ?? room);
    }
  }
  return room;
}

/** Someone on their feet, and how high they step. */
export interface Standing extends Pick<Climber, "eyeHeightM" | "radiusM"> {
  readonly foot: THREE.Vector3;
  readonly stepM: number;
}

/** The top of whatever now comes up through this body, too high to step onto. */
function risen(near: THREE.Object3D[], { foot, eyeHeightM, stepM }: Standing): number | null {
  const top = cast(near, foot.x, foot.y + eyeHeightM, foot.z, DOWN, eyeHeightM - stepM)[0];
  return top && facesUp(top) ? top.point.y : null;
}

/** How much room they have where they stand, up to their own radius. 0 when something is in their place. */
export function roomOf(index: ColliderSpatialIndex, body: Standing): number {
  const near = index.forRays(body.foot.x, body.foot.z, NEAR_M);
  return risen(near, body) === null ? roomRound(near, body.foot, body) : 0;
}

/**
 * The building changed round someone standing: the nearest place to stand if
 * something is now where they are, or the floor if that came up. Null when
 * they are fine where they are, or there is nowhere better. `had` is the room
 * they had before (`roomOf`): walking along a wall takes people closer to it
 * than their radius, and that is no reason to move them.
 */
export function roomNear(index: ColliderSpatialIndex, body: Standing, had: number): THREE.Vector3 | null {
  if (roomOf(index, body) >= had - SAME_ROOM_M) return null;
  const { foot, stepM, eyeHeightM, radiusM } = body;
  const near = index.forRays(foot.x, foot.z, NEAR_M);
  const free = (at: THREE.Vector3 | null) => (at && roomRound(near, at, body) >= radiusM ? at : null);
  const aside = (reach: number) => {
    for (let n = 0; n < 12; n++) {
      const turn = (n * Math.PI) / 6;
      const spot = new THREE.Vector3(foot.x + reach * Math.cos(turn), foot.y, foot.z + reach * Math.sin(turn));
      const at = free(findRoom(near, spot, foot, body));
      if (at && Math.abs(at.y - foot.y) <= stepM) return at;
    }
    return null;
  };
  const up = risen(near, body);
  for (const reach of ASIDE_M) {
    if (up !== null && reach > ASIDE_FIRST_M && standsAt(near, foot.x, up, foot.z, eyeHeightM, radiusM)) {
      const at = free(new THREE.Vector3(foot.x, up, foot.z));
      if (at) return at;
    }
    const at = aside(reach);
    if (at) return at;
  }
  return null;
}

/** Whether what a ray hit is made for climbing. Reads the ray at once: the next look moves it. */
export type Climbable = (hit: THREE.Intersection, ray: THREE.Raycaster) => ClimbedPart | boolean | null;

/** Something to climb, and how far in front of the climber it is. */
export interface Hold {
  readonly distance: number;
  /** How far to the climber's right the middle of it is, metres. Their body goes there. */
  readonly aside: number;
  /** Rungs are held one above the other. A face can be held anywhere. */
  readonly rungs: boolean;
  readonly part?: ClimbedPart;
}

/** Just off the middle of the body, so a ray never runs along the seam of a round thing they face squarely. */
const MIDDLE_M = 0.003;
/** To each side of there, the nearest first: close enough together to meet a pole, and as far as both hands reach round one. */
const BESIDE_M = [0, -0.04, 0.04, -0.08, 0.08, -0.12, 0.12] as const;
/** How far in front of the climber's middle what they hold is. */
export const HOLD_DISTANCE_M = 0.36;

/** Whether nothing beside the body is in the way of its going this far to the right, here and as far forward as it then goes. Six rays at most. */
function roomBeside(near: THREE.Object3D[], body: Climber, aside: number, forward: number): boolean {
  const side = Math.sign(aside);
  return [0, forward].every((ahead) => [0.5, 1, 1.5].every((up) => {
    const from = beside(body, 0, ahead, body.footY + up);
    return clear(near, from.x, from.y, from.z, FACING.set(-body.dir.z * side, 0, body.dir.x * side), Math.abs(aside) + body.radiusM);
  }));
}

const facesAlong = ({ dir }: Climber, { forward }: Leans) => dir.x * forward.x + dir.z * forward.z;
/** How far ahead of the climber its middle line is at that height. */
const aheadOf = ({ x, z, dir }: Climber, { middle, perM }: Leans, y: number) => (middle.x - x) * dir.x + (middle.z - z) * dir.z + (y - middle.y) * perM;
/** How far to the climber's right its middle line is. */
const asideOf = ({ x, z, dir }: Climber, { middle }: Leans) => (z - middle.z) * dir.x - (x - middle.x) * dir.z;

/** Something that leans up to the edge in front of someone, from the other side: how far off it is. One ray. */
export function findLeanBeyond(index: ColliderSpatialIndex, body: Climber, climbable: Climbable | undefined): { readonly distance: number; readonly leans: Leans } | null {
  const { x, z, dir, footY, radiusM } = body;
  // Its top leans over them, and stops them that much sooner than its foot would.
  const far = radiusM + 0.5;
  const face = cast(index.forRays(x, z, far), x, footY + 0.5, z, FACING.set(dir.x, 0, dir.z), far)[0];
  const part = face && climbable?.(face, RAY);
  return face && part && part !== true && part.leans && facesAlong(body, part.leans) < -0.5 ? { distance: face.distance, leans: part.leans } : null;
}

/** Rungs straight ahead, or a climbable face there or within a hand's breadth of it with room to get in front of it, or null. At most 63 rays, and 27 where nothing is off to one side. */
export function findHold(index: ColliderSpatialIndex, body: Climber, climbable?: Climbable, far = body.radiusM + 0.2): Hold | null {
  const { x, z, dir, footY } = body;
  const near = index.forRays(x, z, Math.max(far, body.radiusM + 0.2));
  if (near.length === 0) return null;
  if (climbable) for (const aside of BESIDE_M) {
    const from = beside(body, aside + MIDDLE_M, 0, 0);
    const face = cast(near, from.x, footY + 1, from.z, FACING.set(dir.x, 0, dir.z), far)[0];
    const part = face && climbable(face, RAY);
    // They go to its middle, wherever they first met it. One whose line is behind their feet, they have climbed.
    if (part && part !== true && part.leans) return facesAlong(body, part.leans) > 0 && aheadOf(body, part.leans, footY) > 0 ? { distance: face.distance, aside: asideOf(body, part.leans), rungs: false, part } : null;
    if (part && (aside === 0 || roomBeside(near, body, aside, Math.max(0, face.distance - HOLD_DISTANCE_M)))) return { distance: face.distance, aside, rungs: false, ...(part === true ? {} : { part }) };
  }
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
  return deep.length >= RUNGS_NEEDED ? null : { distance, aside: 0, rungs: true };
}

/** How far to its side of the body each hand reaches, and where else it feels when nothing is there. */
const HAND_APART_M = 0.13;
const HANDS_APART_M = [HAND_APART_M, 0.21, 0.05] as const;
/** The hands of someone pulling up onto a ledge are this far to each side. */
const LEDGE_APART_M = 0.19;
/** Anything deeper or taller than this is felt no further: it is broad. */
const FELT_M = 0.16;
const RIGHT = new THREE.Vector3();
const TO_SCENE = new THREE.Matrix4();
const NEAR = new THREE.Vector3();

/** Where one hand may go, scene metres. */
export interface HandRange {
  readonly low: number;
  readonly high: number;
  /** The height it would like best. */
  readonly want: number;
  /** The height of the other hand, which has that hold. */
  readonly taken: number | null;
}
/** Two holds this close are the same one. */
const SAME_M = 0.03;
/** On one upright, hands go this far apart. */
const STACKED_M = 0.12;
/** Something wider than this to either side of a hand is felt no further. */
const WIDE_M = 0.15;

/**
 * What the hand on this side (-1 left, 1 right) takes to climb: what the part
 * says, or a rung, a strand or a block it can feel there, or else the face
 * itself. It looks only at what is within reach, with at most 14 rays.
 */
export function handhold(index: ColliderSpatialIndex, body: Climber, hold: Hold, side: -1 | 1, range: HandRange): HandHold | null {
  const { low, high, want, taken } = range;
  const free = (y: number) => y >= low - 0.005 && y <= high + 0.005 && (taken === null || Math.abs(y - taken) > SAME_M);
  /** For what can be held at any height: apart from the other hand. */
  const level = free(want) ? want : (low + high) / 2;
  if (hold.part?.hold) {
    let held = false;
    for (const y of [want, (low + high) / 2, low + high - want]) {
      const found = hold.part.hold(beside(body, side * HAND_APART_M, hold.distance, y).clone());
      held ||= found !== null;
      const at = found && heightOf(found);
      if (at !== null && at >= low - 0.005 && at <= high + 0.005 && (taken === null || Math.abs(at - taken) > STACKED_M)) return found;
    }
    // With nothing of its own to hold after all, a hand feels for its shape.
    if (held) return null;
  }
  if (hold.part?.leans) {
    const { perM, halfWidth } = hold.part.leans;
    const y = free(want) ? want : level;
    return take(body, side * halfWidth, hold.distance + (y - body.footY - 1) * perM, 0.05, y - 1, y + 1, y, [side * halfWidth - 0.02, side * halfWidth + 0.02]);
  }
  const near = index.forRays(body.x, body.z, hold.distance + 0.5);
  for (const apart of HANDS_APART_M) {
    // Just behind the front of a rung or a strand, or on what stands out from a face.
    for (const into of hold.rungs ? [0.008] : [0.008, -0.03]) {
      const { x, z } = beside(body, side * apart, hold.distance + into, 0);
      let best = NaN;
      for (const hit of cast(near, x, high + 0.005, z, DOWN, high - low + 0.01)) {
        const { y } = hit.point;
        if (facesUp(hit) && free(y) && !(Math.abs(y - want) >= Math.abs(best - want))) best = y;
      }
      const found = Number.isNaN(best) ? null : feel(near, body, side * apart, best);
      if (found) return found;
    }
  }
  if (hold.rungs) return null;
  const from = beside(body, side * HAND_APART_M, 0, level);
  const face = cast(near, from.x, level, from.z, FACING.set(body.dir.x, 0, body.dir.z), hold.distance + 0.15)[0];
  return face ? take(body, side * HAND_APART_M, face.distance, FELT_M, level - 1, level + 1, level) : null;
}

/** What each hand has while the body goes up over an edge whose top is at `y`. Five rays. */
export function ledgeHold(index: ColliderSpatialIndex, body: Climber, y: number, side: -1 | 1): HandHold | null {
  return feel(index.forRays(body.x, body.z, 1.2), body, side * LEDGE_APART_M, y, 1);
}

/** A point level with `y`, this far to the right of the body and this far in front of it. */
function beside({ x, z, dir }: Climber, right: number, ahead: number, y: number): THREE.Vector3 {
  return NEAR.set(x + dir.x * ahead - dir.z * right, y, z + dir.z * ahead + dir.x * right);
}

/** Feel how thick, deep and wide the thing is whose top a hand found at `top`, and take hold of it. Five rays. */
function feel(near: THREE.Object3D[], body: Climber, right: number, top: number, far = 0.8): HandHold | null {
  const { x, z } = beside(body, right, 0, 0);
  const front = cast(near, x, top - 0.006, z, FACING.set(body.dir.x, 0, body.dir.z), far)[0]?.distance;
  if (front === undefined) return null;
  const inside = beside(body, right, front + 0.008, 0);
  let under = top - FELT_M;
  for (const { face, object, point } of cast(near, inside.x, under, inside.z, UP, FELT_M - 0.002)) {
    if (face && NORMAL.copy(face.normal).transformDirection(object.matrixWorld).y < -0.7) under = Math.max(under, point.y);
  }
  // From behind it, back toward the body.
  const middle = (top + under) / 2;
  const behind = beside(body, right, front + FELT_M, 0);
  const back = cast(near, behind.x, middle, behind.z, FACING.set(-body.dir.x, 0, -body.dir.z), FELT_M)[0];
  // From each side of it, back toward the hand.
  const ends = ([-1, 1] as const).map((way) => {
    const from = beside(body, right + way * WIDE_M, front + 0.008, 0);
    const end = cast(near, from.x, middle, from.z, FACING.set(way * body.dir.z, 0, -way * body.dir.x), WIDE_M)[0];
    return right + way * (WIDE_M - (end?.distance ?? 0));
  });
  return take(body, right, front, back ? FELT_M - back.distance : FELT_M, under, top, top, ends);
}

/** The kernel's hold on a box this far ahead of the body, for a hand that comes to it at `y`. */
function take(body: Climber, right: number, front: number, deep: number, bottom: number, top: number, y: number, [left = 0, far = 0]: readonly number[] = [right - WIDE_M, right + WIDE_M]): HandHold {
  const { x, z, dir, footY, eyeHeightM } = body;
  const mm = (m: number) => m * 1000;
  // To the right, ahead and up, from the middle of the body at the scene's floor.
  TO_SCENE.makeBasis(RIGHT.set(-dir.z, 0, dir.x), FACING.set(dir.x, 0, dir.z), UP).setPosition(x, 0, z).scale(NEAR.setScalar(0.001));
  const grip = gripStill({
    piece: { min: [mm(left), mm(front), mm(bottom)], max: [mm(far), mm(front + deep), mm(top)] },
    eye: [0, 0, mm(footY + eyeHeightM)], near: [mm(right), mm(front), mm(y)],
  });
  return { grip: handGrip(grip, TO_SCENE), frame: still(), seconds: Infinity };
}

const AT = new THREE.Vector3();
/** Where a hold is, in the scene. The same vector every time. */
export function placeOf({ grip, frame }: HandHold): Readonly<THREE.Vector3> {
  frame.updateWorldMatrix(true, false);
  return AT.copy(grip.at).applyMatrix4(frame.matrixWorld);
}
/** How high up a hold is, in the scene. */
export const heightOf = (hold: HandHold): number => placeOf(hold).y;

/** Whether a body can pass out over an edge this far. Two rays. */
export function clearAhead(index: ColliderSpatialIndex, at: { readonly x: number; readonly z: number }, footY: number, dir: Climber["dir"], distance: number): boolean {
  const near = index.forRays(at.x, at.z, distance);
  FACING.set(dir.x, 0, dir.z);
  return [0.5, 1.3].every((up) => clear(near, at.x, footY + up, at.z, FACING, distance));
}

/** Whether there is still something to hold with the feet here. One ray. */
export function holds(index: ColliderSpatialIndex, body: Climber, hold: Hold, climbable?: Climbable): boolean {
  const { x, z, dir, footY, radiusM } = body;
  const near = index.forRays(x, z, radiusM + 0.3);
  if (hold.rungs) {
    const at = hold.distance + 0.008;
    return cast(near, x + dir.x * at, footY + HAND_M, z + dir.z * at, DOWN, HAND_M - 0.9).length > 0;
  }
  const from = beside(body, MIDDLE_M, 0, 0);
  const face = cast(near, from.x, footY + 1.1, from.z, FACING.set(dir.x, 0, dir.z), hold.distance + 0.15)[0];
  return face !== undefined && Boolean(climbable?.(face, RAY));
}
