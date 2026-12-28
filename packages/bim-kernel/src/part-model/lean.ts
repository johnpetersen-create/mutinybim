import { z } from "zod";
import { DEFAULT_UNIT_SYSTEM, lengthText, type UnitSystem } from "../display-units";
import { behaviorReader, type PartBehaviorRow } from "./behaviors";

/**
 * Long things that stand against something to be climbed: how far out from it
 * the foot goes, and how far past the edge the top comes. The part is drawn
 * standing straight up, and is climbed facing its +y. Standing one up never
 * edits the model.
 */

/** A quarter as far out as it reaches up. */
export const LEAN_DEG = 75.5;
/** So far past the edge, there is something to hold while stepping off. */
export const LEAN_PAST_MM = 900;
/** The drawn part is this close to the length it says. */
const SAME_LENGTH = 0.1;

export const partLeanSchema = z.looseObject({
  lengthMm: z.number().min(500).max(30_000),
  /** From the floor. Absent: `LEAN_DEG`. */
  tiltDeg: z.number().min(45).max(88).optional(),
  /** Its top goes this far past an edge, straight up. Absent: `LEAN_PAST_MM`. */
  pastMm: z.number().min(0).max(3000).optional(),
});
export type PartLean = z.infer<typeof partLeanSchema>;

export const LEAN_BEHAVIOR: PartBehaviorRow<PartLean> = {
  kind: "lean", label: "Stands against something to be climbed", schema: partLeanSchema,
  issues: ({ lengthMm }, part) => {
    const span = part.spanMm();
    return span === null || Math.abs(span - lengthMm) <= SAME_LENGTH * lengthMm ? [] : [{ field: "lengthMm", message: `It says it is ${part.length(lengthMm)} long and is drawn ${part.length(span)} long` }];
  },
};
/** How a type stands against something, null for one that doesn't. */
export const leanOf = behaviorReader(LEAN_BEHAVIOR);

/** What a lean thing would stand against, from its foot. */
export interface LeanAgainst {
  /** How far up the edge is. Null: it goes on up further than anything reaches. */
  readonly riseMm: number | null;
  /** Free floor out from it. Absent: enough. */
  readonly roomMm?: number;
}

/** `short`: its top doesn't come far enough past the edge. `room`: something is where its foot goes. */
export interface LeanProblem {
  readonly why: "short" | "room";
  readonly needsMm: number;
  readonly hasMm: number;
}

export interface Leaning {
  /** How far out from what it touches its foot stands. */
  readonly footMm: number;
  readonly tiltDeg: number;
  /** How far past the edge its top comes, straight up; less than 0 when it doesn't reach. Null with no edge. */
  readonly pastMm: number | null;
  readonly problems: readonly LeanProblem[];
}

export function leanAgainst({ lengthMm, tiltDeg = LEAN_DEG, pastMm = LEAN_PAST_MM }: PartLean, { riseMm, roomMm }: LeanAgainst): Leaning {
  const tilt = (tiltDeg * Math.PI) / 180;
  const top = lengthMm * Math.sin(tilt);
  const footMm = Math.min(top, riseMm ?? Infinity) / Math.tan(tilt);
  return {
    footMm, tiltDeg, pastMm: riseMm === null ? null : top - riseMm,
    problems: [
      ...(riseMm !== null && top - riseMm < pastMm - 1 ? [{ why: "short" as const, needsMm: riseMm + pastMm, hasMm: top }] : []),
      ...(roomMm !== undefined && roomMm < footMm - 1 ? [{ why: "room" as const, needsMm: footMm, hasMm: Math.max(0, roomMm) }] : []),
    ],
  };
}

/** The problem as the person reads it, with both numbers. */
export function leanProblemText(name: string, { why, needsMm, hasMm }: LeanProblem, units: UnitSystem = DEFAULT_UNIT_SYSTEM): string {
  const needs = lengthText(needsMm, units, { round: "up" }), has = lengthText(hasMm, units, { round: "down" });
  return why === "short" ? `${name} reaches ${has} up. It has to reach ${needs} to get past the edge` : `${name} needs ${needs} of floor out from the wall. There is ${has}`;
}
