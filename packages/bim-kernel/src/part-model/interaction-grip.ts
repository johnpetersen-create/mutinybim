import type { Mat4Tuple, Vec3Tuple } from "@permitzip/bim-geometry";
import { localBounds, paramValue, resolveDim, resolveGeometry, type PartTypeDefinition } from "../parts";
import type { ParamValue } from "../types";
import { partBodyPoses, partPieces, type PartPiece } from "./engine";
import { gripAlong, gripFromShape, gripsToCarry, gripStill, hangsFrom, type CarryShape, type GripBox } from "./grip-shape";
import type { PartGrip } from "./grips";
import { CARRY_TRIGGER, partInteractions, type PartInteraction } from "./interactions";
import { applyMat4, mulMat4 } from "./mat4";
import { useStep, useValues } from "./play";

/** What a hand takes hold of when a person uses a part: a body, and the grip in the part's frame as drawn. It moves with the body. */
export interface InteractionGrip {
  readonly body: string;
  readonly grip: PartGrip;
}

/** Undo a rigid move. */
function undo(m: Mat4Tuple): Mat4Tuple {
  const at = (row: number) => -((m[row * 4] ?? 0) * m[12] + (m[row * 4 + 1] ?? 0) * m[13] + (m[row * 4 + 2] ?? 0) * m[14]);
  return [m[0], m[4], m[8], 0, m[1], m[5], m[9], 0, m[2], m[6], m[10], 0, at(0), at(1), at(2), 1];
}

/**
 * Whether the hand that uses it is on what moves: a door, a drawer, a lever.
 * False for a button or a switch that names a body of its own and moves
 * another, so whoever works it can be in the way like anyone else.
 */
export function movedByHand(def: PartTypeDefinition, values: Readonly<Record<string, ParamValue>>, use: Pick<PartInteraction, "body" | "states" | "level">): boolean {
  const { body, states, level } = use;
  if (body === undefined) return true;
  const ends = level ? [level.min, level.max] : (states ?? []).map((_, i) => i);
  const posed = ends.map((at) => partBodyPoses(def, { ...values, ...useValues(use, at) }).find(({ id }) => id === body)?.transform);
  return posed.some((there) => there?.some((n, i) => Math.abs(n - (posed[0]?.[i] ?? n)) > 1e-6));
}

/** One use of an interaction, by a person. */
export interface InteractionReach {
  /** Where it stands: the number of its state, or its level. */
  readonly at: number;
  /** Steps a level is turned, down when negative. Absent: one up. */
  readonly turn?: number;
  /** The person's eyes and what they face, in the part's own frame (millimetres). Facing absent: the middle of what moves. */
  readonly eye: Vec3Tuple;
  readonly facing?: Vec3Tuple;
}

/**
 * How a hand uses an interaction of a part drawn with these values: as the
 * part says, or as the shape of what moves suggests. A level at its limit is
 * held as though it went on, so a hand pushes it against its stop. No solid is
 * built for it. What is climbed doesn't move: a hand takes the piece nearest
 * what they face, or its own grip anywhere along that. Null when there is
 * nothing to hold.
 */
export function interactionGrip(
  def: PartTypeDefinition, values: Readonly<Record<string, ParamValue>>, interaction: PartInteraction, { at, turn = 1, eye, facing }: InteractionReach,
): InteractionGrip | null {
  if (interaction.trigger === "climb") return stillGrip(def, values, interaction, partPieces(def, values), eye, facing ?? eye);
  const now = partBodyPoses(def, values);
  const posed = (where: number) => new Map(partBodyPoses(def, { ...values, ...useValues(interaction, where) }).map((body) => [body.id, body.transform]));
  const next = useStep(interaction, at, turn);
  const stopped = interaction.level !== undefined && next === at;
  // From where it is on its way to, which is where it is drawn unless it is moving.
  const here = Object.entries(useValues(interaction, at)).every(([name, value]) => paramValue(def, values, name) === value)
    ? new Map(now.map((body) => [body.id, body.transform])) : posed(at);
  const [before, after] = stopped ? [posed(useStep(interaction, at, -turn)), here] : [here, posed(next)];
  let found: { readonly body: (typeof now)[number]; readonly travel: Mat4Tuple } | null = null;
  let furthest = -1;
  for (const body of now) {
    const [from, to] = [before.get(body.id), after.get(body.id)];
    const [box] = body.drawnBounds;
    if (!from || !to || !box || (interaction.body !== undefined && body.id !== interaction.body)) continue;
    const travel = mulMat4(undo(from), to);
    const far = Math.max(...body.drawnBounds.map(({ min, max }) => {
      const middle: Vec3Tuple = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
      const gone = applyMat4(travel, middle);
      return Math.hypot(gone[0] - middle[0], gone[1] - middle[1], gone[2] - middle[2]);
    }));
    if (far <= furthest) continue;
    furthest = far;
    found = { body, travel };
  }
  if (!found) return null;
  const { body, travel } = found;
  const back = undo(body.transform);
  const inBody = (p: Vec3Tuple) => applyMat4(back, p);
  const grip = interaction.grip ?? gripFromShape({ pieces: body.drawnBounds, travel, eye: inBody(eye), ...(facing ? { facing: inBody(facing) } : {}) });
  return grip && { body: body.id, grip };
}

function stillGrip(
  def: PartTypeDefinition, values: Readonly<Record<string, ParamValue>>, { body: only, grip }: PartInteraction, bodies: readonly PartPiece[], eye: Vec3Tuple, near: Vec3Tuple,
): InteractionGrip | null {
  const at = grip && ([resolveDim(def, values, grip.at[0]), resolveDim(def, values, grip.at[1]), resolveDim(def, values, grip.at[2])] as const);
  let best: { readonly body: (typeof bodies)[number]; readonly piece: GripBox; readonly away: number } | null = null;
  for (const body of bodies) {
    if (only !== undefined && body.id !== only) continue;
    const to = at ?? applyMat4(undo(body.transform), near);
    for (const piece of body.drawnBounds) {
      const gap = (axis: 0 | 1 | 2) => Math.max(piece.min[axis] - to[axis], to[axis] - piece.max[axis], 0);
      const away = Math.hypot(gap(0), gap(1), gap(2));
      if (away < (best?.away ?? Infinity)) best = { body, piece, away };
    }
  }
  if (!best) return null;
  const { body, piece } = best;
  const back = undo(body.transform);
  const inBody = applyMat4(back, near);
  return { body: body.id, grip: grip && at ? { ...grip, at: gripAlong(grip, piece, inBody, at) } : gripStill({ piece, eye: applyMat4(back, eye), near: inBody }) };
}

type Point = [number, number, number];

/** Somebody who takes a part along. */
export interface CarryReach extends Omit<CarryShape, "pieces"> {
  /** Which way is up and which way they face, in the part's own frame: as it lies, or as it goes along. */
  readonly up: Vec3Tuple;
  readonly ahead: Vec3Tuple;
  /** Its boxes in that frame, for a part whose type has none of its own. */
  readonly drawn?: readonly GripBox[];
}

/** What each hand has of a part somebody takes along, in the part's own frame. */
export interface CarryGrips {
  readonly left: PartGrip | null;
  readonly right: PartGrip | null;
  /** One hand has all of it, so it goes at that side of them and not in front. */
  readonly beside: boolean;
  /** The way of its own that goes ahead of them, so they hold it square. */
  readonly ahead: Vec3Tuple;
  /** The box round all of it. */
  readonly box: GripBox;
}

const along = (axis: number, sign: number): Vec3Tuple => [axis === 0 ? sign : 0, axis === 1 ? sign : 0, axis === 2 ? sign : 0];
/** The way of its own nearest to one, square to another. */
function nearestAxis(to: Vec3Tuple, square?: Vec3Tuple): Vec3Tuple {
  const best = [0, 1, 2].reduce((b, axis) => (square && square[axis] !== 0 ? b : b < 0 || Math.abs(to[axis] ?? 0) > Math.abs(to[b] ?? 0) + 1e-6 ? axis : b), -1);
  return along(best, (to[best] ?? 0) < 0 ? -1 : 1);
}

/**
 * How a person takes a part along: as its type says (up to two interactions
 * set off by carrying it, each with a grip; one alone is the right hand's), or
 * else as its shape suggests. No solid is built for it. Null with nothing to hold.
 */
export function carryGrips(def: PartTypeDefinition, values: Readonly<Record<string, ParamValue>>, { up: upward, ahead: facing, drawn = [], both, along: spots }: CarryReach): CarryGrips | null {
  const up = nearestAxis(upward), ahead = nearestAxis(facing, up);
  const right: Vec3Tuple = [ahead[1] * up[2] - ahead[2] * up[1], ahead[2] * up[0] - ahead[0] * up[2], ahead[0] * up[1] - ahead[1] * up[0]];
  const toThem: Mat4Tuple = [right[0], ahead[0], up[0], 0, right[1], ahead[1], up[1], 0, right[2], ahead[2], up[2], 0, 0, 0, 0, 1];
  const back = undo(toThem);
  const own = def.model
    ? partPieces(def, values).flatMap(({ transform, drawnBounds }) => drawnBounds.map((box) => boxAt(transform, box)))
    : resolveGeometry(def, values).map((solid) => localBounds([solid]));
  const pieces = (own.length > 0 ? own : drawn).map((box) => boxAt(toThem, box));
  const [first] = pieces;
  if (!first) return null;
  const whole = pieces.reduce<GripBox>((box, { min, max }) => ({
    min: [Math.min(box.min[0], min[0]), Math.min(box.min[1], min[1]), Math.min(box.min[2], min[2])], max: [Math.max(box.max[0], max[0]), Math.max(box.max[1], max[1]), Math.max(box.max[2], max[2])],
  }), first);
  const said = partInteractions(def).flatMap(({ trigger, grip }) => {
    if (trigger !== CARRY_TRIGGER || !grip) return [];
    const at: Point = [resolveDim(def, values, grip.at[0]), resolveDim(def, values, grip.at[1]), resolveDim(def, values, grip.at[2])];
    const thick = grip.thicknessMm === undefined ? {} : { thicknessMm: resolveDim(def, values, grip.thicknessMm) };
    return [{ ...grip, at, ...thick, ...(grip.depthMm === undefined ? {} : { depthMm: resolveDim(def, values, grip.depthMm) }) }];
  });
  const [one, two] = said;
  const box = boxAt(back, whole);
  const side = (at: Vec3Tuple) => applyMat4(toThem, at)[0];
  // A handle that runs across them is turned to run the way they go.
  const lengthwise = (grip: PartGrip) => { const way = grip.along && nearestAxis(grip.along); return way && right.some((n, i) => n !== 0 && way[i] !== 0) ? right : ahead; };
  if (one) {
    if (two) return side(one.at) <= side(two.at) ? { left: one, right: two, beside: false, ahead, box } : { left: two, right: one, beside: false, ahead, box };
    const hangs = !both && hangsFrom(whole, applyMat4(toThem, one.at));
    return { left: null, right: one, beside: hangs || whole.max.every((n, i) => n - (whole.min[i] ?? 0) <= 160), ahead: hangs ? lengthwise(one) : ahead, box };
  }
  const held = gripsToCarry({ pieces, ...(both ? { both } : {}), ...(spots ? { along: spots } : {}) });
  if (!held) return null;
  const inPart = (grip: PartGrip | null): PartGrip | null => {
    if (!grip) return null;
    const turned = (v: Vec3Tuple): Point => { const [a, b, c] = applyMat4(back, v); return [a, b, c]; }, [x, y, z] = grip.at;
    return { ...grip, at: typeof x === "number" && typeof y === "number" && typeof z === "number" ? turned([x, y, z]) : grip.at, out: turned(grip.out), ...(grip.along ? { along: turned(grip.along) } : {}), ...(grip.free ? { free: turned(grip.free) } : {}) };
  };
  const taken = { left: inPart(held.left), right: inPart(held.right) };
  return { ...taken, beside: held.beside, ahead: held.beside && !spots && taken.right?.kind === "bar" ? lengthwise(taken.right) : ahead, box };
}

/** The box round a moved box, square to the axes. */
function boxAt(m: Mat4Tuple, { min, max }: GripBox): GripBox {
  const from: Point = [m[12], m[13], m[14]], to: Point = [m[12], m[13], m[14]];
  for (const row of [0, 1, 2] as const) for (const axis of [0, 1, 2] as const) {
    const a = (m[axis * 4 + row] ?? 0) * min[axis], b = (m[axis * 4 + row] ?? 0) * max[axis];
    from[row] += Math.min(a, b);
    to[row] += Math.max(a, b);
  }
  return { min: from, max: to };
}
