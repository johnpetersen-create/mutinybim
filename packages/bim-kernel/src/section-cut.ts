import type { SectionCut } from "./documents";

/** The part of a section or elevation's cut that places its drawing. */
export type CutLine = Pick<SectionCut, "start" | "end" | "direction" | "depthMm">;

/**
 * A cut as its viewer reads it: `start` at the left of the drawing, `end` at the right, looking to the left of
 * start→end. Looking right (`direction` -1) is the same cut with its ends swapped, so its drawing starts at the
 * stored `end`.
 *
 * Everything placed in a section's or elevation's own frame (distance along the cut, height) reads the cut through
 * this: what it draws, its crop, tags, dimensions, picks and drags. The mark on the plan reads the stored cut,
 * because its head stays at the stored `start`.
 */
export function seenCut(cut: CutLine): CutLine {
  return cut.direction === -1 ? { start: cut.end, end: cut.start, direction: 1, depthMm: cut.depthMm } : cut;
}
