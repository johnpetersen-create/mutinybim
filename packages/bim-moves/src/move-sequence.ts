import { copyPlainData, isReadonlyArray, partBaseMm, type ModelState } from "@permitzip/bim-kernel";
import { p3 } from "@permitzip/bim-lint";
import type { MoveLink } from "./linked-bounds";
import { checkTurnMove, turnLine, type TurnMove, type TurnMoveAnswer } from "./move-turn";
import { checkStraightMove, moveKey, openOrder, slideLine, type MoveAnswer, type StraightMove } from "./moves";
import { unmoved, type RigidMove } from "./rigid-move";

/** One move of one placed part, counted from where the steps before it left that part. Its axis and pivot are in the
 * part's own frame, which goes with it: after a quarter turn, its own x points somewhere else. */
export type MoveStep =
  | (Pick<StraightMove, "partId" | "localAxis" | "restsOn"> & { kind: "slide"; byMm: number })
  | (Pick<TurnMove, "partId" | "localAxis" | "localPivotMm" | "restsOn"> & { kind: "turn"; byDeg: number });
/** Moves one after another. Each starts only when the one before it has ended, and nothing else moves meanwhile. */
export interface MoveSequence { kind: "sequence"; steps: readonly MoveStep[] }
export interface MoveSequenceAnswer {
  kind: "sequence";
  /** Clear only if every step is. Blocked if any step is: whether or not the steps before it get there, this order can't be finished. */
  state: MoveAnswer["state"];
  /** The step that is blocked, counted from 0. */
  blockedAt: number | null;
  /** The first step that isn't clear, counted from 0. It can come before the blocked one. */
  firstNotClear: number | null;
  /** In order. Each answer takes the steps before it as having got to their ends. Null: not asked, because an earlier step
   * is blocked or has no readable end. */
  steps: readonly (MoveAnswer | TurnMoveAnswer | null)[];
  /** Its keys, and those in `steps`, are only for comparing with another sequence. */
  basis: MoveAnswer["basis"];
}

/** Every move adds a little rounding to where a part stands, so the count is bounded. */
export const MAX_SEQUENCE_STEPS = 32;

function readSteps(request: MoveSequence): readonly MoveStep[] | null {
  try {
    const { kind, steps } = copyPlainData(request, () => { throw new Error("invalid-sequence"); });
    return kind === "sequence" && isReadonlyArray(steps) && steps.length > 0 && steps.length <= MAX_SEQUENCE_STEPS &&
      steps.every(s => s?.kind === "slide" || s?.kind === "turn") ? steps : null;
  } catch { return null; }
}

/** Where its part stands after this step. Null if its line or its distance can't be read. */
function moveOf(model: ModelState, step: MoveStep, at: RigidMove | undefined): RigidMove | null {
  const element = model.elements[step.partId];
  if (element?.kind !== "part") return null;
  const from = at ?? unmoved(p3(element.position.x, element.position.y, partBaseMm(model, element)));
  if (step.kind === "slide") {
    const along = slideLine(element, step.localAxis, undefined);
    return along && Number.isFinite(step.byMm) ? from.slid(along, step.byMm) : null;
  }
  const line = turnLine(model, element, step, undefined);
  return line && Number.isFinite(step.byDeg) ? from.turned(line.pivot, line.axis, step.byDeg) : null;
}

/** Asks the slide and turn checks about each step with the parts moved so far standing where they were left. A moved part's
 * typical copies, and anything mounted on it or connected to it, stay where the model has them. */
export function checkMoveSequence(model: ModelState, request: MoveSequence, links: readonly MoveLink[]): MoveSequenceAnswer {
  const steps = readSteps(request);
  const answers: (MoveAnswer | TurnMoveAnswer | null)[] = steps?.map(() => null) ?? [];
  const order = steps && openOrder(model, links);
  let blockedAt: number | null = null, firstNotClear: number | null = steps ? null : 0;
  if (order) for (const [i, step] of steps.entries()) {
    const { partId, localAxis, restsOn } = step, supports = restsOn === undefined ? {} : { restsOn };
    order.next = moveOf(model, step, order.moved.get(partId));
    const answer = step.kind === "slide"
      ? checkStraightMove(model, { partId, kind: "slide", localAxis, fromMm: 0, toMm: step.byMm, ...supports }, links, order)
      : checkTurnMove(model, { partId, kind: "turn", localAxis, fromDeg: 0, toDeg: step.byDeg, ...supports,
        ...("localPivotMm" in step ? { localPivotMm: step.localPivotMm } : {}) }, links, order);
    answers[i] = answer;
    if (answer.state !== "clear") firstNotClear ??= i;
    if (answer.state === "blocked") { blockedAt = i; break; }
    // A step nobody proved may still show that a later one is blocked, so go on unless it has no end to go on from.
    if (!order.next) break;
    order.moved.set(partId, order.next);
  }
  const state = blockedAt !== null ? "blocked" : firstNotClear !== null ? "not-proven" : "clear";
  return { kind: "sequence", state, blockedAt, firstNotClear, steps: answers, basis: {
    modelId: model.modelId, revision: Number(model.revision), contact: "closed", toleranceMm: 0,
    moveKey: moveKey(steps ? { kind: "sequence", steps } : ["unreadable", "sequence"]),
    geometryKey: moveKey(answers.map(a => a?.basis.geometryKey ?? null)),
  } };
}
