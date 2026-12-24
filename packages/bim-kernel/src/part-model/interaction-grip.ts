import type { Mat4Tuple, Vec3Tuple } from "@permitzip/bim-geometry";
import { paramValue, resolveDim, type PartTypeDefinition } from "../parts";
import type { ParamValue } from "../types";
import { partBodyPoses, partPieces, type PartPiece } from "./engine";
import { gripAlong, gripFromShape, gripStill, type GripBox } from "./grip-shape";
import type { PartGrip } from "./grips";
import type { PartInteraction } from "./interactions";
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
