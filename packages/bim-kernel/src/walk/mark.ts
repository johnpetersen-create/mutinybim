import type { Point3 } from "../view3d";

/**
 * A spot shown to the people in a walk for a few seconds: "look at this". A
 * person's pointing, a game's rule and an add-on all place the same thing. It
 * is drawn and gone, and never part of the model.
 */
export interface WalkMark {
  /** Millimetres, in the model's own coordinates. */
  readonly at: Point3;
  /** Who points, or what to look at. */
  readonly label: string;
  /** How long it stays. Absent: `WALK_MARK_SECONDS`. */
  readonly seconds?: number;
}

export const WALK_MARK_SECONDS = 6;
export const WALK_MARK_LABEL_CHARS = 80;
