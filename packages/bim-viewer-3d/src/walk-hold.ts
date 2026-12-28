import * as THREE from "three";
import { DEFAULT_INTERACTION_SECONDS, heldGripKind, type PartGrip, type Usable } from "@permitzip/bim-kernel";
import type { HandGrip, HandHold } from "./walk-grip";

/** What moves under a hand is drawn this long after the walker acts, so it sets off as the fingers close. */
export const HAND_LEAD_SECONDS = 0.16;
const MM = 0.001;

/**
 * A grip as the hands take it: the kernel's record, put by `place` from its own
 * frame (millimetres, Z up) into the frame of the object that moves it. Doors,
 * the thermostat's keys and scripted parts all come through here.
 */
export function handGrip(grip: PartGrip, place: THREE.Matrix4, size: (dim: PartGrip["at"][number]) => number = fixed): HandGrip {
  const direction = ([x, y, z]: readonly [number, number, number]) => new THREE.Vector3(x, y, z).transformDirection(place);
  const out = direction(grip.out);
  let along = grip.along && direction(grip.along);
  if (!along || Math.abs(along.dot(out)) > 0.99) {
    along = new THREE.Vector3(0, 1, 0).cross(out);
    if (along.lengthSq() < 1e-4) along.set(1, 0, 0);
    along.normalize();
  }
  const at = new THREE.Vector3(size(grip.at[0]), size(grip.at[1]), size(grip.at[2])).applyMatrix4(place);
  const half = (dim: PartGrip["at"][number]) => THREE.MathUtils.clamp((size(dim) * MM) / 2, 0.002, 0.06);
  const radius = grip.thicknessMm === undefined ? 0.01 : half(grip.thicknessMm);
  return { kind: heldGripKind(grip), at, out, along, radius, ...(grip.depthMm === undefined ? {} : { depth: half(grip.depthMm) }), ...(grip.free ? { free: direction(grip.free) } : {}) };
}

function fixed(dim: PartGrip["at"][number]): number {
  if (typeof dim !== "number") throw new Error("A grip that follows a parameter needs the part it belongs to");
  return dim;
}

/** Millimetres to metres, for a grip given in the axes of what moves it. */
export const METRES = new THREE.Matrix4().makeScale(MM, MM, MM);

/** The frame of something that stays where it is in the scene. */
export const still = () => new THREE.Object3D();

/** How long a hand stays on something: until it gets there, or for something quick, such as a button, until it is in. */
export function holdSeconds(use: Usable, lead = 0): number {
  const seconds = use.seconds ?? (use.level ? 0 : DEFAULT_INTERACTION_SECONDS);
  return Math.max(use.delaySeconds ?? 0, lead) + Math.max(seconds, 0.12) + Math.min(use.returnAfterSeconds ?? 0.06, 0.12);
}

/** One finger on a point that stays where it is, when nothing says how to hold it. */
export function touch(point: THREE.Vector3, eye: THREE.Vector3, seconds: number): HandHold {
  const frame = still();
  frame.position.copy(point);
  const out = new THREE.Vector3(eye.x - point.x, 0, eye.z - point.z);
  if (out.lengthSq() < 1e-4) out.set(0, 1, 0);
  return { grip: handGrip({ kind: "press", at: [0, 0, 0], out: out.normalize().toArray() }, METRES), frame, seconds };
}
