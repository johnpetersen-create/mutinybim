// SPDX-License-Identifier: Apache-2.0
import type { ModelState } from "@permitzip/bim-kernel";
import type { PairMeasure } from "./geometry/convex";
import { measureNeighborPair, type MeasuredBody } from "./measure-bodies";
import type { ElementShape } from "./shapes";

/** A body to measure; `asItIs` for a wall with recesses (`ElementShape.asItIs`). */
export type ReadBody = MeasuredBody & Pick<ElementShape, "asItIs">;

/** Points are kept to 0.001 mm, so two bodies that meet can read this far apart or into each other. */
const TOUCH_MM = 1e-3;

/** Why the check's figure for a recessed wall isn't the real one, after the clearance in a message. Short: messages are cut off at a set length. */
export const RECESS_REASON = "wall at a recess counts as thicker";

/**
 * How two bodies really stand when one is a wall with recesses. The checks take thin wall that a recess leaves, and wall
 * where recesses in opposite faces meet, as a little thicker than it is, and that is what `checked` was measured on.
 * A touch is a gap of 0. Undefined when the check's figure is the real one, null when the wall can't be followed.
 */
export function pairAsItIs(elements: ModelState["elements"], a: ReadBody, b: ReadBody, checked: PairMeasure): PairMeasure | null | undefined {
  if (!a.asItIs && !b.asItIs) return undefined;
  const [one, two] = [a, b].map((x) => (x.asItIs ? x.asItIs() : x.pieces()));
  if (!one || !two) return null;
  const real = measureNeighborPair({ elements }, { elementId: a.elementId, box: a.box, pieces: () => one }, { elementId: b.elementId, box: b.box, pieces: () => two }, Infinity, Infinity);
  const apart = (m: PairMeasure) => (m.kind === "gap" ? m.gapMm : -m.depthMm);
  if (apart(real) - apart(checked) <= TOUCH_MM) return undefined;
  return real.kind === "overlap" && real.depthMm <= TOUCH_MM ? { kind: "gap", gapMm: 0 } : real;
}
