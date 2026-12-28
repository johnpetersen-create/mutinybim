import * as THREE from "three";
import { OBB } from "three/examples/jsm/math/OBB.js";

/**
 * What moves in a walk stops short of the people in it. One rule, for a part
 * someone drives, for the controls they work and for anything set off with the
 * use key: none of its bodies may come to touch someone. A body that already
 * does may move on, or off them, and one that comes up under someone's feet
 * lifts them.
 */

/** The room a person needs, round and up. It starts at their feet: forks can be 50 mm off the floor. */
const PERSON_M = { radius: 0.25, from: 0.02, to: 1.7 } as const;
/** This far under someone's feet, a body that comes up lifts them. */
const UNDERFOOT_M = 0.2;
/** Whoever is in the way is looked for at least this often along any move: less than a person is wide, so none is skipped. */
const SWEEP_M = 0.2;
/** A move longer than this many looks is cut short there. */
const MAX_LOOKS = 64;
/** Nothing real goes further than this in one frame, so whoever is further off isn't looked at. */
const FAR_M = 10;
const PERSON = new OBB();

/** Someone's feet, in the frame the bodies are in: metres, y up. */
export type Feet = { readonly x: number; readonly y: number; readonly z: number };

/** Whether a body is where the person with these feet stands, or in the `under` metres below them. */
export function touches(body: OBB, { x, y, z }: Feet, under = 0): boolean {
  const { radius, from, to } = PERSON_M;
  PERSON.center.set(x, y + (to + from - under) / 2, z);
  PERSON.halfSize.set(radius, (to - from + under) / 2, radius);
  return body.intersectsOBB(PERSON);
}

/**
 * The rule. `was` and `now` are the bodies and one person before the move,
 * `is` and `then` the same bodies and person after some of it. Either may be
 * what moved: a control moves the bodies, and driving moves everyone else as
 * the part sees them.
 */
export function comesToTouch(was: readonly OBB[], now: Feet, is: readonly OBB[], then: Feet): boolean {
  return is.some((body, i) => {
    const before = was[i];
    return before !== undefined && touches(body, then) && !touches(before, now, UNDERFOOT_M);
  });
}

/** The furthest any point of a body goes between two places, or a little more. */
function movedM(from: OBB, to: OBB): number {
  const [a, b] = [from.rotation.elements, to.rotation.elements];
  const turned = [from.halfSize.x, from.halfSize.y, from.halfSize.z].map((half, k) => half * Math.hypot(...[0, 1, 2].map((n) => (b[3 * k + n] ?? 0) - (a[3 * k + n] ?? 0))));
  return from.center.distanceTo(to.center) + turned.reduce((sum, by) => sum + by, 0);
}

/** The furthest any of a part's bodies goes between two poses. */
const furthestM = (from: readonly OBB[], to: readonly OBB[]) => to.reduce((most, body, i) => { const was = from[i]; return was ? Math.max(most, movedM(was, body)) : most; }, 0);

/** How many looks a move this long needs. */
export const looksAlong = (metres: number): number => Math.ceil(metres / SWEEP_M);

/**
 * How much of a move, 0 to 1, a part's bodies can make before one of them
 * comes to touch someone, or can't stand there. `posed` gives the bodies that
 * far along it, always the same ones in the same order, or null where they
 * can't stand. `degrees` is how far the move turns any of its joints: a full
 * turn ends where it began, and an offset pivot swings well beyond both ends,
 * so a turn is looked at in pieces of 45 degrees at most. Costs one pose while
 * nobody is near.
 */
export function clearOfPeople(people: readonly Feet[], degrees: number, posed: (share: number) => readonly OBB[] | null): number {
  const start = people.length > 0 ? posed(0) : null;
  if (!start) return 1;
  // Within a frame a small move goes no further than FAR_M. A big turn may, so everyone is looked at.
  const near = degrees > 45 ? people : people.filter(({ x, y, z }) => start.some(({ center, halfSize }) => Math.hypot(center.x - x, center.y - y, center.z - z) < halfSize.length() + PERSON_M.to + FAR_M));
  if (near.length === 0) return 1;
  const spans = Math.max(4, Math.ceil(degrees / 45));
  let before = start;
  let left = MAX_LOOKS;
  for (let i = 0; i < spans; i++) {
    const end = left > 0 ? posed((i + 1) / spans) : null;
    if (!end) return i / spans;
    // At 45 degrees an arc is less than 1.027 times as long as the straight line between its ends.
    const looks = Math.max(1, looksAlong(furthestM(before, end) * (degrees > 0 ? 1.027 : 1)));
    for (let j = 1; j <= looks; j++) {
      const safe = (i + (j - 1) / looks) / spans;
      const there = left-- <= 0 ? null : j === looks ? end : posed((i + j / looks) / spans);
      if (!there || near.some((feet) => comesToTouch(start, feet, there, feet))) return safe;
    }
    before = end;
  }
  return 1;
}

/** How far out from the middle of the part its bodies come. */
export const reachOf = (bodies: readonly OBB[]): number => bodies.reduce((far, { center, halfSize }) => Math.max(far, Math.hypot(center.x, center.z) + halfSize.length()), 0);

/** A box moved and turned by a matrix. three's own `OBB.applyMatrix4` leaves its middle unturned. */
export function turnedBox(box: THREE.Box3, by: THREE.Matrix4): OBB {
  const turned = new OBB().fromBox3(box).applyMatrix4(by);
  box.getCenter(turned.center).applyMatrix4(by);
  return turned;
}
