import type { Mat4Tuple } from "@permitzip/bim-geometry";
import { z } from "zod";
import { PARAM_NAME } from "../part-dim";
import type { PartIssue, PartTypeDefinition } from "../parts";
import { DEFAULT_WALKER_BODY } from "../walk/body";
import { FREE_WALK_PAIRS, type FreeWalkPair } from "../walk/keys";
import { behaviorReader, type BehavingDefinition, type PartBehaviorRow, type PartBehaviorSubject } from "./behaviors";
import { partGripSchema } from "./grips";
import { applyMat4, IDENTITY_MAT4 } from "./mat4";
import type { ResolvedBody } from "./resolve-common";
import { GROUND_BODY, isPartModel3 } from "./schema-3";

/**
 * How a person drives a part while walking through the model: where they sit,
 * how it moves, and which of its joints extra keys work. Anything with bodies
 * can be driven, whatever it is for.
 *
 * Driving is play, like an interaction (interactions.ts). It never edits the
 * model, and leaving the walk puts the part back where it is placed.
 */

export const DEFAULT_DRIVE_FORWARD_DEG = 90;
/** Eyes of a seated person above the seat, millimetres. */
export const DRIVER_EYE_MM = 780;
export const MAX_DRIVE_CONTROLS = 8;

/** The letters a control can have: those a walk leaves free, by the key's place on the keyboard. */
export type DriveKey = FreeWalkPair[number];
export const DRIVE_KEYS: readonly string[] = FREE_WALK_PAIRS.flat();
const letter = z.string().regex(/^[A-Z]$/, "a letter from A to Z");

const name = z.string().trim().min(1).max(80);
const mm = z.number().finite().min(-100_000).max(100_000);

export const driveControlSchema = z.looseObject({
  /** What moves, as the prompt names it. */
  name,
  /** The instance parameter it moves, between that parameter's own limits. */
  param: z.string().regex(PARAM_NAME),
  /** How fast it moves while a key is held, in the parameter's unit each second. */
  perSecond: z.number().positive().max(100_000),
  /** The key that raises the value and the key that lowers it. Absent: the next free pair, starting R and F. */
  keys: z.tuple([letter, letter]).optional(),
  /** What goes round and round as the value is raised: a handle that is pumped, a crank. It finishes the round it is in and rests at its smallest value. Lowering never moves it. */
  stroke: z.looseObject({
    /** The instance parameter that goes round between its own min and max, where it looks the same. */
    param: z.string().regex(PARAM_NAME),
    /** How far one round raises the control, in the control's own unit. */
    per: z.number().positive("more than 0, how far one stroke raises it").max(100_000),
  }).optional(),
});
export type DriveControl = z.infer<typeof driveControlSchema>;

const bodyId = z.string().min(1).max(80);

/** A grip in fixed sizes: what a driver holds changes no shape, it only moves. */
const drivenGrip = partGripSchema.extend({
  at: z.tuple([mm, mm, mm]),
  thicknessMm: z.number().positive().max(200).optional(),
  depthMm: z.number().positive().max(200).optional(),
  /** The body it is on, by id: a wheel that turns, a lever. The hand goes where it goes. Absent: the body the seat is on. */
  body: bodyId.optional(),
});
export type DrivenGrip = z.infer<typeof drivenGrip>;

export const partDriveSchema = z.looseObject({
  /** What a person gets on, as the prompt names it. */
  name,
  /** The top of the seat in the part's own frame as drawn (every joint at 0), millimetres. Where the feet are, when the driver stands. */
  seat: z.object({ x: mm, y: mm, z: mm }),
  /** The body the seat is on, by id: the driver goes where it goes. Absent: the part's fixed piece. */
  seatBody: bodyId.optional(),
  /** They stand to drive it. Absent: they sit. */
  standing: z.boolean().optional(),
  /** They walk with it, their feet on the floor at the seat's x and y: a hand truck, a mower. So they stand, and their body has to fit where it goes. */
  onFoot: z.boolean().optional(),
  /** Which way is forward, degrees counterclockwise from the part's x axis. Absent: 90, along its y axis. */
  forwardDeg: z.number().min(-360).max(360).optional(),
  topSpeedMmPerSec: z.number().min(100).max(60_000),
  accelerationMmPerSec2: z.number().min(100).max(30_000),
  /** How fast it turns at full lock. */
  turnDegPerSec: z.number().min(5).max(360),
  /** It turns where it stands, as tracks do. Absent: it steers only while it rolls. */
  turnsInPlace: z.boolean().optional(),
  /** False: it only goes forward. Absent: it reverses, at half its top speed. */
  reverses: z.boolean().optional(),
  controls: z.array(driveControlSchema).max(MAX_DRIVE_CONTROLS).optional(),
  /** What each of the driver's hands holds, in the part's own frame as drawn: the sides of a wheel, a pair of levers. Absent: nothing. */
  grips: z.looseObject({ left: drivenGrip.optional(), right: drivenGrip.optional() }).optional(),
  /** The body that goes in under a load and lifts it, by id, and the most it lifts, kilograms (load.ts). Absent: it lifts nothing. */
  forks: z.looseObject({ body: bodyId, capacityKg: z.number().positive().max(1_000_000).optional() }).optional(),
  /** The length parameter that says how far it has rolled, backward down. It goes round between that parameter's min and max, so whole turns apart they look the same. */
  rolled: z.string().regex(PARAM_NAME).optional(),
  /** The angle parameter that says how far it is steered: its max at full left, 0 straight ahead, its min at full right. */
  steered: z.string().regex(PARAM_NAME).optional(),
});
export type PartDrive = z.infer<typeof partDriveSchema>;

/** The keys a control names, unless a walk has taken one since it was saved. */
const ownKeys = ({ keys }: DriveControl) => (keys?.every((key) => DRIVE_KEYS.includes(key)) ? keys : undefined);

/** Each control with the keys that work it. A pair a control names is never given to another. */
export function driveControls(drive: PartDrive): (DriveControl & { readonly keys: readonly [string, string] })[] {
  const controls = drive.controls ?? [];
  const taken = new Set(controls.flatMap((c) => ownKeys(c) ?? []));
  const free = FREE_WALK_PAIRS.filter((pair) => !pair.some((key) => taken.has(key)));
  return controls.flatMap((control) => {
    const keys = ownKeys(control) ?? free.shift();
    return keys ? [{ ...control, keys: [keys[0], keys[1]] }] : [];
  });
}

/** Whether the driver is on their feet, on the part or beside it. */
export const driverStands = ({ standing, onFoot }: PartDrive): boolean => standing === true || onFoot === true;

/** How high the driver's eyes are above the seat, millimetres. */
export const driverEyeMm = (drive: PartDrive): number => (driverStands(drive) ? DEFAULT_WALKER_BODY.eyeHeightMm : DRIVER_EYE_MM);

/**
 * How the body the driver goes with has moved, with the part's bodies where
 * they are now (`partPoser`). With a grip, how the one that hand is on has.
 */
export function driveSeatMove({ seatBody }: PartDrive, bodies: readonly Pick<ResolvedBody, "id" | "transform">[], grip?: { readonly body?: string }): Mat4Tuple {
  const on = grip?.body ?? seatBody;
  return (on === undefined ? undefined : bodies.find(({ id }) => id === on)?.transform) ?? IDENTITY_MAT4;
}

/** Where the seat is with the part's bodies where they are now, in the part's own frame, millimetres. */
export function driveSeat(drive: PartDrive, bodies: readonly Pick<ResolvedBody, "id" | "transform">[]): PartDrive["seat"] {
  const { seat } = drive;
  const [x, y, z] = applyMat4(driveSeatMove(drive, bodies), [seat.x, seat.y, seat.z]);
  return { x, y, z };
}

/** How high the driver's feet are above the floor the part is on, millimetres: where they stand, or how far a seat has been raised. */
export function driverFootMm(drive: PartDrive, bodies: readonly Pick<ResolvedBody, "id" | "transform">[]): number {
  const { z } = driveSeat(drive, bodies);
  return driverStands(drive) ? z : z - drive.seat.z;
}

/** What is wrong with the parameters a drive sets by itself as it goes (drive-follow.ts). */
function followerIssues(drive: PartDrive, { definition, moves, redraws, standsAt }: PartBehaviorSubject): PartIssue[] {
  const issues: PartIssue[] = [];
  for (const [field, kind, says] of [["rolled", "length", "how far it has rolled"], ["steered", "angle", "how far it is steered"]] as const) {
    const param = drive[field];
    if (param === undefined) continue;
    const say = (why: string) => issues.push({ field, message: `${drive.name} says ${says} with ${param}, which ${why}` });
    const p = definition.instanceParams.find((q) => q.name === param);
    if (!p || p.kind !== kind || p.formula) say(`isn't ${kind === "angle" ? "an angle" : "a length"} that a placed part can set`);
    else if (drive.controls?.some((c) => c.param === param)) say("one of its controls already moves; give each its own parameter");
    else if (p.min === undefined || p.max === undefined || p.max <= p.min) say(field === "rolled" ? "needs a smallest and a largest value to go round between, a whole number of turns apart" : "needs a smallest and a largest value: full right and full left");
    else if (field === "steered" && (p.min > 0 || p.max < 0)) say("can't be 0, straight ahead");
    else if (redraws(param)) say("changes a body's drawn shape; name one that only turns joints");
    else if (moves) for (const value of [p.min, p.max]) issues.push(...standsAt({ [param]: value }, field, `${drive.name} with ${p.label} at ${value}`));
  }
  const goesRound = new Set<string>([drive.rolled, drive.steered, ...(drive.controls ?? []).map((c) => c.param)].filter((param) => param !== undefined));
  for (const { name: control, param: raised, stroke } of drive.controls ?? []) {
    if (!stroke) continue;
    const { param, per } = stroke;
    const field = `controls.${raised}.stroke`;
    const say = (why: string) => issues.push({ field, message: `${control} is raised in strokes of ${param}, which ${why}` });
    const p = definition.instanceParams.find((q) => q.name === param);
    if (!p || (p.kind !== "number" && p.kind !== "length" && p.kind !== "angle") || p.formula) say("isn't a number, length or angle that a placed part can set");
    else if (goesRound.has(param)) say("the drive already moves; give each its own parameter");
    else if (p.min === undefined || p.max === undefined || p.max <= p.min) say("needs a smallest and a largest value to go round between, where it looks the same");
    else if (p.default !== p.min) say(`rests at its smallest value, so make its default ${p.min}`);
    else if (redraws(param)) say("changes a body's drawn shape; name one that only turns joints");
    else if (moves) for (const value of [p.min, (p.min + p.max) / 2, p.max]) issues.push(...standsAt({ [param]: value }, field, `${control} with ${p.label} at ${value}`));
    goesRound.add(param);
    const whole = definition.instanceParams.find((q) => q.name === raised);
    if (whole?.min !== undefined && whole.max !== undefined && per > whole.max - whole.min) {
      const unit = whole.kind === "length" ? " mm" : whole.kind === "angle" ? " degrees" : "";
      issues.push({ field, message: `One stroke raises ${control} by ${per}${unit}, further than it goes (${whole.min} to ${whole.max}${unit}); say how far one stroke raises it, in the unit of ${whole.label}` });
    }
  }
  return issues;
}

/** What a drive says that the part can't do. As with interactions, a control only moves joints. */
function driveIssues(drive: PartDrive, part: PartBehaviorSubject): PartIssue[] {
  const { definition, moves, redraws, standsAt } = part;
  const issues: PartIssue[] = [];
  if (!moves) issues.push({ field: "", message: `${drive.name} is driven as a part with bodies; give it bodies and joints` });
  for (const { id, trigger, body } of definition.interactions ?? []) {
    if (id === DRIVE_USE_ID) issues.push({ field: "", message: `Getting on ${drive.name} is the use "${DRIVE_USE_ID}", so give the interaction with that id another one` });
    else if (trigger === "use" && body === undefined) issues.push({ field: "", message: `${drive.name} can't be got on, because an interaction is used wherever a person faces the part; name that interaction's body` });
  }
  if (definition.model && isPartModel3(definition.model)) {
    const bodies = [GROUND_BODY, ...definition.model.bodies.map((b) => b.id)];
    const { seatBody, grips, forks } = drive;
    for (const [field, what, body] of [["seatBody", "seat", seatBody], ["grips.left", "left hand", grips?.left?.body], ["grips.right", "right hand", grips?.right?.body], ["forks", "fork", forks?.body]] as const) {
      if (body !== undefined && !bodies.includes(body)) issues.push({ field, message: `${drive.name}'s ${what} is on the body ${body}, which the part doesn't have (it has ${bodies.join(", ")})` });
    }
  }
  if (drive.onFoot) {
    if (drive.standing === false) issues.push({ field: "standing", message: `Whoever takes ${drive.name} walks with it, so they stand; leave standing out` });
    if (drive.seatBody !== undefined) issues.push({ field: "seatBody", message: `Whoever takes ${drive.name} walks with it on the floor, so no body of it can carry them; leave out the seat's body` });
    if (drive.seat.z !== 0) issues.push({ field: "seat", message: `Whoever takes ${drive.name} walks with it on the floor, so make the height of the seat 0` });
  }
  const keys = new Set<string>();
  for (const { name: control, param, keys: own } of drive.controls ?? []) {
    const field = `controls.${param}`;
    for (const key of own ?? []) {
      if (!DRIVE_KEYS.includes(key)) issues.push({ field, message: `${control} can't have the key ${key}; a walk leaves ${DRIVE_KEYS.join(", ")} free` });
      if (keys.has(key)) issues.push({ field, message: `${control} uses the key ${key}, which already does something else` });
      keys.add(key);
    }
    const p = definition.instanceParams.find((q) => q.name === param);
    if (!p || (p.kind !== "number" && p.kind !== "length" && p.kind !== "angle") || p.formula) {
      issues.push({ field, message: `${control} moves ${param}, which isn't a number, length or angle that a placed part can set` });
    } else if (p.min === undefined || p.max === undefined || p.max <= p.min) {
      issues.push({ field, message: `${control} moves ${p.label}, which needs a smallest and a largest value to stop at` });
    } else if (redraws(param)) {
      issues.push({ field, message: `${control} moves ${p.label}, which changes a body's drawn shape; a control sets a joint parameter` });
    } else if (moves) {
      for (const value of [p.min, p.max]) issues.push(...standsAt({ [param]: value }, field, `${control} with ${p.label} at ${value}`));
    }
  }
  issues.push(...followerIssues(drive, part));
  if (driveControls(drive).length < (drive.controls?.length ?? 0)) issues.push({ field: "controls", message: `${drive.name} has more controls than there are pairs of keys; take one off, or name the keys of each` });
  return issues;
}

export const DRIVE_BEHAVIOR: PartBehaviorRow<PartDrive> = { kind: "drive", label: "How it is driven", schema: partDriveSchema, issues: driveIssues };

const ON_A_FIXED_BASE = { error: "On a fixed base, set the top speed, acceleration and turning speed to 0, and leave out turning in place, reversing, rolled and steered" };
const NO_CONTROLS = { error: "Give it at least one control for people to work" };

/** A fixed base with a seat and joint controls. A distinct kind lets older readers
 * preserve the data without trying to move the base or rejecting its zero speeds. */
export const STATIONARY_DRIVE_BEHAVIOR: PartBehaviorRow<PartDrive> = {
  kind: "stationary_drive",
  label: "Stationary controls",
  schema: partDriveSchema.extend({
    topSpeedMmPerSec: z.literal(0, ON_A_FIXED_BASE),
    accelerationMmPerSec2: z.literal(0, ON_A_FIXED_BASE),
    turnDegPerSec: z.literal(0, ON_A_FIXED_BASE),
    turnsInPlace: z.literal(false, ON_A_FIXED_BASE).optional(),
    reverses: z.literal(false, ON_A_FIXED_BASE).optional(),
    rolled: z.never(ON_A_FIXED_BASE).optional(),
    steered: z.never(ON_A_FIXED_BASE).optional(),
    controls: z.array(driveControlSchema, NO_CONTROLS).min(1, NO_CONTROLS).max(MAX_DRIVE_CONTROLS),
  }),
  issues(drive, part) {
    if (mobileDrive(part.definition)) return [{ field: "", message: "Choose either stationary controls or a mobile drive." }];
    return driveIssues(drive, part);
  },
};
const mobileDrive = behaviorReader(DRIVE_BEHAVIOR);
const stationaryDrive = behaviorReader(STATIONARY_DRIVE_BEHAVIOR);
/** How a person drives this type, null when nobody can. */
export function driveOf(definition: BehavingDefinition): PartDrive | null {
  return mobileDrive(definition) ?? stationaryDrive(definition);
}

/** Getting on and off is a use too, by this id, so no interaction of a part to drive can have it. */
export const DRIVE_USE_ID = "drive";

/** Where a driven part is, measured from where it was placed: `xMm` ahead, `yMm` to its left, turned counterclockwise. */
export interface DrivePose {
  readonly xMm: number;
  readonly yMm: number;
  readonly headingDeg: number;
}
export interface DriveState extends DrivePose {
  /** Along its heading. Negative is backward. */
  readonly speedMmPerSec: number;
}
/** The furthest anything is said to stand from where it was placed: 100 km. */
const FAR_MM = 1e8;
/** A pose as it arrives from someone else. */
export const drivePoseSchema: z.ZodType<DrivePose> = z.object({
  xMm: z.number().min(-FAR_MM).max(FAR_MM),
  yMm: z.number().min(-FAR_MM).max(FAR_MM),
  headingDeg: z.number().min(-360).max(360),
});
/** How high the floor is under its back and its front, millimetres from where it was placed. */
export interface DriveFloor {
  readonly backMm: number;
  readonly frontMm: number;
}
/** The floor its driver has under it. Whoever hears of it draws it there and never looks for a floor of their own, which could be on another storey. */
export const driveFloorSchema: z.ZodType<DriveFloor> = z.object({
  backMm: z.number().min(-FAR_MM).max(FAR_MM),
  frontMm: z.number().min(-FAR_MM).max(FAR_MM),
});
/** Where a drive's controls stand, by parameter, as it arrives from someone else. */
export const driveControlValuesSchema: z.ZodType<Readonly<Record<string, number>>> = z
  .record(z.string().regex(PARAM_NAME), z.number().finite())
  .refine((values) => Object.keys(values).length <= MAX_DRIVE_CONTROLS, `at most ${MAX_DRIVE_CONTROLS} controls`);
export const DRIVE_START: DriveState = Object.freeze({ xMm: 0, yMm: 0, headingDeg: 0, speedMmPerSec: 0 });

/** What one step covered, which its two ends alone don't say: it can turn on the way, meet something, or take less time than the frame. */
export interface DriveTravel {
  /** Ground its wheels rolled over, millimetres. Backward is negative. */
  readonly rolledMm: number;
  /** The time it moved for. A very slow frame counts for less than it took. */
  readonly seconds: number;
}

export interface DriveInput {
  /** 1 forward, -1 back. */
  readonly throttle: number;
  /** 1 left, -1 right. */
  readonly steer: number;
  readonly brake?: boolean;
}

/** Rolling to a stop, and braking, as shares of the acceleration. */
const COAST = 0.7;
const BRAKE = 2.5;
const REVERSE_SPEED = 0.5;
/** It steers fully from this share of its top speed. */
const FULL_LOCK_SPEED = 0.3;
/** The longest move tested in one go, so nothing is jumped over. */
const TEST_MM = 100;
const TEST_DEG = 4;
const MAX_TESTS = 24;
const MAX_STEP_SECONDS = 0.1;

const toward = (from: number, to: number, by: number) => (from < to ? Math.min(to, from + by) : Math.max(to, from - by));
const one = (n: number) => (Number.isFinite(n) ? Math.min(1, Math.max(-1, n)) : 0);

/** How much of the steering takes at this speed, less than nothing going backward. */
export function steerGrip({ turnsInPlace, topSpeedMmPerSec }: PartDrive, speedMmPerSec: number): number {
  if (topSpeedMmPerSec === 0) return 0;
  return turnsInPlace ? (speedMmPerSec < 0 ? -1 : 1) : one(speedMmPerSec / (topSpeedMmPerSec * FULL_LOCK_SPEED));
}

/**
 * Advance a driven part. `fits` answers whether it can stand somewhere. What
 * is in the way stops it, though it can still turn, or slide on unturned.
 * Pure, so a viewer, a test and a game script drive alike.
 */
export function stepDrive(drive: PartDrive, state: DriveState, input: DriveInput, seconds: number, fits: (pose: DrivePose) => boolean): DriveState {
  return travelDrive(drive, state, input, seconds, fits).state;
}

/** `stepDrive`, with what the step covered: wheels turn by that (drive-follow.ts). */
export function travelDrive(drive: PartDrive, state: DriveState, input: DriveInput, seconds: number, fits: (pose: DrivePose) => boolean): { readonly state: DriveState; readonly travel: DriveTravel } {
  if (drive.topSpeedMmPerSec === 0) return { state: DRIVE_START, travel: { rolledMm: 0, seconds: 0 } };
  if (!(seconds > 0)) return { state, travel: { rolledMm: 0, seconds: 0 } };
  const elapsed = Math.min(seconds, MAX_STEP_SECONDS);
  const throttle = one(input.throttle);
  const top = drive.topSpeedMmPerSec;
  const wanted = input.brake ? 0 : throttle > 0 ? throttle * top : drive.reverses === false ? 0 : throttle * top * REVERSE_SPEED;
  const { speedMmPerSec: was } = state;
  const braking = input.brake || throttle * was < 0;
  // Brake to a stop before going the other way.
  const goal = braking ? 0 : wanted;
  const rate = drive.accelerationMmPerSec2 * (braking ? BRAKE : throttle === 0 ? COAST : 1);
  // On a slow frame, shorten the step instead of spreading the collision
  // samples farther apart. Acceleration cannot overshoot either endpoint.
  const endSpeed = toward(was, goal, rate * elapsed);
  const fastest = Math.max(Math.abs(was), Math.abs(endSpeed));
  const dt = fastest * elapsed > MAX_TESTS * TEST_MM ? (MAX_TESTS * TEST_MM) / fastest : elapsed;
  let speed = dt === elapsed ? endSpeed : toward(was, goal, rate * dt);
  const turn = one(input.steer) * drive.turnDegPerSec * steerGrip(drive, speed) * dt;
  const tests = Math.min(MAX_TESTS, Math.max(1, Math.ceil(Math.max((Math.abs(speed) * dt) / TEST_MM, Math.abs(turn) / TEST_DEG))));
  let { xMm, yMm, headingDeg } = state;
  if (speed === 0 && turn === 0) return { state: was === 0 ? state : { xMm, yMm, headingDeg, speedMmPerSec: 0 }, travel: { rolledMm: 0, seconds: dt } };
  let rolledMm = 0;
  for (let i = 0; i < tests; i++) {
    const heading = headingDeg + turn / tests;
    const along = ((headingDeg + heading) / 2) * (Math.PI / 180);
    const ahead = (speed * dt) / tests;
    const there = { xMm: xMm + ahead * Math.cos(along), yMm: yMm + ahead * Math.sin(along) };
    if (fits({ ...there, headingDeg: heading })) {
      ({ xMm, yMm } = there);
      headingDeg = heading;
      rolledMm += ahead;
    } else if (turn !== 0 && ahead !== 0 && fits({ ...there, headingDeg })) {
      ({ xMm, yMm } = there);
      rolledMm += ahead;
    } else {
      speed = 0;
      if (turn === 0 || !fits({ xMm, yMm, headingDeg: heading })) break;
      headingDeg = heading;
    }
  }
  return { state: { xMm, yMm, headingDeg, speedMmPerSec: speed }, travel: { rolledMm, seconds: dt } };
}

/** The same way round, between -180 and 180. */
export const driveHeading = (deg: number): number => deg - 360 * Math.round(deg / 360);

/** Go `share` of the way to where someone else has it, turning the short way round. The last millimetre is made at once, so it comes to rest. */
export function easeDrive(from: DrivePose, to: DrivePose, share: number): DriveState {
  const turn = driveHeading(to.headingDeg - from.headingDeg);
  const by = Math.hypot(to.xMm - from.xMm, to.yMm - from.yMm) < 1 && Math.abs(turn) < 0.05 ? 1 : one(share);
  return {
    xMm: from.xMm + (to.xMm - from.xMm) * by,
    yMm: from.yMm + (to.yMm - from.yMm) * by,
    headingDeg: driveHeading(from.headingDeg + turn * by),
    speedMmPerSec: 0,
  };
}

/** The smallest and largest value a control stops at. Null when its parameter has none. */
export function driveControlLimits(definition: Pick<PartTypeDefinition, "instanceParams">, control: DriveControl): { readonly min: number; readonly max: number } | null {
  const param = definition.instanceParams.find((p) => p.name === control.param);
  return param?.min === undefined || param.max === undefined ? null : { min: param.min, max: param.max };
}

/** What someone else says the controls stand at, as far as this drive goes: its own controls, each within its limits. */
export function readDriveControls(definition: Pick<PartTypeDefinition, "instanceParams">, drive: PartDrive, said: Readonly<Record<string, number>>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const control of drive.controls ?? []) {
    const value = said[control.param];
    const limits = driveControlLimits(definition, control);
    if (value !== undefined && limits) out[control.param] = Math.min(limits.max, Math.max(limits.min, value));
  }
  return out;
}

/** Move a control's value while its key is held: `direction` 1 raises, -1 lowers, between the parameter's limits. */
export function stepDriveControl(control: DriveControl, value: number, direction: number, seconds: number, limits: { readonly min: number; readonly max: number }): number {
  const next = value + one(direction) * control.perSecond * Math.min(Math.max(0, seconds), MAX_STEP_SECONDS);
  return Math.min(limits.max, Math.max(limits.min, next));
}
