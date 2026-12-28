import * as THREE from "three";
import { leanAgainst, WALK_STANDS_WITHIN_MM, type Leaning, type PartLean, type WalkStands } from "@permitzip/bim-kernel";
import { MM, sceneToPoint } from "./coords";

/**
 * Where someone could stand a long thing up: what is in front of them, how
 * high its edge is and how much floor there is out from it. The kernel says
 * how it then leans (part-model/lean.ts). It casts short rays at what is near,
 * and only while someone holds such a thing and looks up.
 */

/** Looked for this far ahead. */
const AHEAD_M = 4;
const STEP_M = 0.15;
/** Lower than this is a curb or a step. */
const LOW_M = 0.6;
/** What stands out this little is still the same face. */
const SAME_FACE_M = 0.35;
/** An edge is looked for this far above the top. */
const OVER_M = 4;
/** Its foot rests on a floor this near to the one they stand on. */
const FLOOR_M = 0.6;
/** Their back needs no room, but its foot does. */
const FOOT_M = 0.1;

const RAY = new THREE.Raycaster();
const FROM = new THREE.Vector3();
const TOWARD = new THREE.Vector3();
const DOWN = new THREE.Vector3(0, -1, 0);

export interface LeanSpot {
  readonly leaning: Leaning;
  /** Null while something is where its foot goes, or there is no floor there. */
  readonly stands: WalkStands | null;
  /** What it would touch, in the scene. */
  readonly touches: THREE.Vector3;
}

const hit = (near: THREE.Object3D[], x: number, y: number, z: number, along: THREE.Vector3, far: number) => {
  RAY.set(FROM.set(x, y, z), along);
  RAY.near = 0;
  RAY.far = far;
  return RAY.intersectObjects(near, false)[0];
};

/** What is in front of someone whose feet are here and who faces this way. Null with nothing to stand it against. */
export function findLean(near: THREE.Object3D[], feet: { readonly x: number; readonly y: number; readonly z: number }, yaw: number, lean: PartLean): LeanSpot | null {
  const { x, y, z } = feet;
  const ahead = TOWARD.set(-Math.sin(yaw), 0, -Math.cos(yaw)).clone();
  const top = lean.lengthMm * MM + OVER_M;
  let face = Infinity;
  const met: { readonly up: number; readonly far: number }[] = [];
  for (let up = LOW_M; up <= top; up += STEP_M) {
    const far = hit(near, x, y + up, z, ahead, AHEAD_M)?.distance;
    if (far === undefined) continue;
    met.push({ up, far });
    if (up <= lean.lengthMm * MM) face = Math.min(face, far);
  }
  const high = met.reduce((most, { up, far }) => (far < face + SAME_FACE_M ? Math.max(most, up) : most), 0);
  if (face === Infinity || high === 0) return null;
  // The last ray that met it was somewhere under its edge.
  const past = face + 0.03;
  const edge = high + STEP_M > top ? null : hit(near, x + ahead.x * past, y + high + STEP_M + 0.01, z + ahead.z * past, DOWN, STEP_M + 0.05);
  const riseMm = edge === null ? null : (edge ? edge.point.y - y : high) / MM;
  const free = leanAgainst(lean, { riseMm });
  const out = free.footMm * MM;
  // From the face back past them to where its foot goes.
  const behind = out + FOOT_M - face;
  const back = behind > 0 ? hit(near, x, y + 0.4, z, ahead.clone().negate(), behind)?.distance : undefined;
  const leaning = back === undefined ? free : leanAgainst(lean, { riseMm, roomMm: Math.max(0, face + back - FOOT_M) / MM });
  const foot = new THREE.Vector3(x + ahead.x * (face - out), y, z + ahead.z * (face - out));
  const floor = hit(near, foot.x, y + FLOOR_M, foot.z, DOWN, 2 * FLOOR_M);
  const fits = !leaning.problems.some(({ why }) => why === "room") && floor !== undefined;
  if (floor) foot.y = floor.point.y;
  const stands = fits && Math.hypot(foot.x - x, foot.z - z) < WALK_STANDS_WITHIN_MM * MM ? { at: sceneToPoint(foot), turnDeg: THREE.MathUtils.radToDeg(yaw) + 90, tiltDeg: leaning.tiltDeg } : null;
  return { leaning, stands, touches: new THREE.Vector3(x + ahead.x * face, y + Math.min(high, 1.8), z + ahead.z * face) };
}
