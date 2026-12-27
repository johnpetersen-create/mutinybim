import { paramValue, type PartTypeDefinition } from "../parts";
import type { ParamValue } from "../types";
import { steerGrip, type DrivePose, type DriveTravel, type PartDrive } from "./drive";

/**
 * The parameters a drive sets by itself as the part goes along: how far it has
 * rolled, how far it is steered, and the strokes that raise a control, as a
 * pumped handle. Strokes go by the control's value, which everyone in the walk
 * has. For the other two, its driver knows both exactly, from the
 * step itself (`travelDrive`). Whoever watches works them out from where the
 * part was and is, without being told: an estimate, close enough to look at.
 *
 * Like the rest of driving it is play: the values are for the walk to draw
 * with, never for the model.
 */

export interface DriveFollower {
  readonly param: string;
  readonly min: number;
  readonly max: number;
  readonly start: number;
}
export interface DriveFollowers {
  readonly rolled?: DriveFollower;
  readonly steered?: DriveFollower;
  readonly strokes?: readonly DriveStroke[];
}
/** What goes round as a control is raised, resting at its `min`. */
export interface DriveStroke extends DriveFollower {
  /** The parameter of the control that it raises. */
  readonly raises: string;
  /** Where that parameter stands until something sets it. */
  readonly raisesFrom: number;
  readonly roundsPerSecond: number;
  /** The control's own speed, in its unit each second. */
  readonly raisesPerSecond: number;
}

/** From straight to full lock, and back, takes this long. */
const LOCK_SECONDS = 0.25;
/** Turning over less ground than this says nothing about the steering. */
const STILL_MM = 0.1;
/** Raised slower than this share of its speed, a control starts no new stroke. Someone watching sees it ease into place, and that isn't work. */
const WORKED = 0.25;

function follower(definition: PartTypeDefinition, param: string | undefined): DriveFollower | undefined {
  const own = param === undefined ? undefined : definition.instanceParams.find((p) => p.name === param);
  if (!own || own.min === undefined || own.max === undefined || own.max <= own.min) return undefined;
  const start = paramValue(definition, {}, own.name);
  return { param: own.name, min: own.min, max: own.max, start: typeof start === "number" ? start : own.min };
}

/** What this drive sets as it goes, null for nothing. Read it once for a ride. */
export function driveFollowers(definition: PartTypeDefinition, { rolled, steered, controls }: PartDrive): DriveFollowers | null {
  const roll = follower(definition, rolled);
  const steer = follower(definition, steered);
  const strokes = (controls ?? []).flatMap(({ param, perSecond, stroke }): DriveStroke[] => {
    const goes = follower(definition, stroke?.param);
    const raised = follower(definition, param);
    return stroke && goes && raised ? [{ ...goes, start: goes.min, raises: param, raisesFrom: raised.start, roundsPerSecond: perSecond / stroke.per, raisesPerSecond: perSecond }] : [];
  });
  return roll || steer || strokes.length > 0 ? { ...(roll ? { rolled: roll } : {}), ...(steer ? { steered: steer } : {}), ...(strokes.length > 0 ? { strokes } : {}) } : null;
}

/** The followers with the part at rest: wheels straight, and nothing halfway through a stroke. What it runs into is measured so. */
export function driveAtRest({ rolled, steered, strokes = [] }: DriveFollowers): Record<string, number> {
  return { ...(rolled ? { [rolled.param]: rolled.start } : {}), ...(steered ? { [steered.param]: 0 } : {}), ...Object.fromEntries(strokes.map(({ param, min }) => [param, min])) };
}

const within = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
/** The short way round, between -180 and 180. */
const turnOf = (from: DrivePose, to: DrivePose) => {
  const deg = to.headingDeg - from.headingDeg;
  return deg - 360 * Math.round(deg / 360);
};

/**
 * Ground covered along its heading, millimetres, estimated from two poses as
 * one even curve between them. Backward is negative, and a slide sideways or a
 * turn on the spot is none. What happened between the two is not in it: a stop
 * halfway, or a bend one way and back.
 */
export function rolledMm(from: DrivePose, to: DrivePose): number {
  const half = (turnOf(from, to) / 2) * (Math.PI / 180);
  const along = from.headingDeg * (Math.PI / 180) + half;
  const straight = (to.xMm - from.xMm) * Math.cos(along) + (to.yMm - from.yMm) * Math.sin(along);
  return half === 0 ? straight : (straight * half) / Math.sin(half);
}

/**
 * The steering that made this move, 1 full left to -1 full right: `stepDrive`
 * read backward. 0 for one that stood still. Estimated from two poses and the
 * time between them, which the part may not have moved for all of.
 */
export function steeredBy(drive: PartDrive, from: DrivePose, to: DrivePose, seconds: number): number {
  if (drive.topSpeedMmPerSec === 0 || !(seconds > 0)) return 0;
  const rolled = rolledMm(from, to);
  const rolling = Math.abs(rolled) >= STILL_MM;
  if (!rolling && !drive.turnsInPlace) return 0;
  return within(turnOf(from, to) / (drive.turnDegPerSec * steerGrip(drive, rolling ? rolled / seconds : 0) * seconds), -1, 1);
}

/** The driver's own: what the step covered, and what they hold, 1 left to -1 right, so it steers standing still. */
export interface DriveOwnMove extends DriveTravel {
  readonly steer: number;
}
/** What someone watching has: where it was, where it is, the time between, and the steering its driver holds when they say so. The rest is estimated. */
export interface DriveSeenMove {
  readonly from: DrivePose;
  readonly to: DrivePose;
  readonly seconds: number;
  /** 1 left to -1 right. Absent: read from how it turned, so it is straight at a standstill. */
  readonly steer?: number | undefined;
}

/**
 * The followers' values after one move, from the part's values before it.
 * Null when none changed, so a part at rest asks for no drawing. A driver who
 * has let go or got off passes no distance and `steer: 0` until then. `was` is
 * the part's values before its controls moved: a control raised since then is
 * being worked.
 */
export function stepDriveFollowers(drive: PartDrive, { rolled, steered, strokes = [] }: DriveFollowers, values: Readonly<Record<string, ParamValue>>, move: DriveOwnMove | DriveSeenMove, was = values): Record<string, number> | null {
  const next: Record<string, number> = {};
  const { seconds } = move;
  const set = ({ param, start }: DriveFollower, step: (now: number) => number) => {
    const now = values[param] ?? start;
    const value = typeof now === "number" ? now : start;
    const then = step(value);
    if (then !== value) next[param] = then;
  };
  if (rolled) {
    const by = "rolledMm" in move ? move.rolledMm : rolledMm(move.from, move.to);
    const round = rolled.max - rolled.min;
    if (by !== 0) set(rolled, (now) => rolled.min + ((((now - rolled.min + by) % round) + round) % round));
  }
  if (steered && seconds > 0) {
    const share = move.steer !== undefined ? within(move.steer, -1, 1) : "rolledMm" in move ? 0 : steeredBy(drive, move.from, move.to, seconds);
    const goal = share > 0 ? share * steered.max : -share * steered.min;
    const most = (Math.max(steered.max, -steered.min) * seconds) / LOCK_SECONDS;
    set(steered, (now) => (Math.abs(goal - now) <= most ? goal : now + Math.sign(goal - now) * most));
  }
  if (seconds > 0) for (const stroke of strokes) {
    const { raises, raisesFrom, min, max, roundsPerSecond, raisesPerSecond } = stroke;
    const worked = Number(values[raises] ?? raisesFrom) - Number(was[raises] ?? raisesFrom) >= WORKED * raisesPerSecond * seconds;
    set(stroke, (now) => {
      if (now <= min && !worked) return min;
      const on = now - min + (max - min) * roundsPerSecond * seconds;
      return on < max - min ? min + on : worked ? min + (on % (max - min)) : min;
    });
  }
  return Object.keys(next).length > 0 ? next : null;
}
