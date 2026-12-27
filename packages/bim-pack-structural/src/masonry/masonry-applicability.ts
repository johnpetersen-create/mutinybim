// SPDX-License-Identifier: Apache-2.0
import { meets, type Span } from "./masonry-coursing";
import { horizontalSteelOf } from "./masonry-stack-bond";
import type { MasonryLayout, MasonryWallResult } from "./masonry-wall-layout";

/**
 * Where the strength checks don't fit how a wall is laid. A check is refused
 * with the reason, never run on a wall it was not written for. Lengths are
 * inches from the wall's start point.
 */

export type MasonryCheckedPart =
  /** A length of wall checked as one piece: a segment, a pier or strip, a lintel with its bearings. */
  | { readonly kind: "segment" | "strip" | "lintel"; readonly over: Span }
  /** The wall as a whole or its dowels, a junction, or stack bond's own rules. */
  | { readonly kind: "wall" | "junction" | "bond" };

/** Why a check of this part doesn't hold for the wall as laid, or null when it does. */
export function masonryNotApplicable(laid: MasonryWallResult, layout: MasonryLayout, part: MasonryCheckedPart): string | null {
  if (laid.shaped) return "The wall's base steps, or its top steps or slopes, and these checks take one height. Not checked: state each level length as its own wall to check it.";
  if (part.kind === "bond") return null;
  if (layout.bond === "stack") {
    if (part.kind === "lintel") return "Laid in stack bond, where a lintel's head joints line up. The lintel check is written for running bond. Not checked.";
    if (part.kind === "junction") return "Laid in stack bond. Walls may share load across a junction only in running bond. Not checked.";
    if (!layout.vertical) return "Laid in stack bond with no vertical bars. The unreinforced checks are written for running bond. Not checked.";
    // With bond beams this close a bar may count the same width as in running bond. Farther apart it may count one unit's length only.
    const apart = horizontalSteelOf(laid, layout).mostApartIn;
    if (apart === null || apart > 48) return "Laid in stack bond without bond beams 48 in apart or less over its whole height and length, so each bar may count less wall than these checks take. Not checked.";
  }
  if (!("over" in part)) return null;
  const joint = laid.joints.find((j) => meets([j.u0 / 25.4, j.u1 / 25.4], part.over));
  if (joint) return `A movement joint crosses it, ${Math.round((joint.u0 + joint.u1) / 2 / 25.4)} in along the wall. ${part.kind === "lintel" ? "Move the joint clear of the lintel." : "State the lengths each side of the joint."}`;
  return null;
}

/** Where a wall's movement joints are settled, for a wall that lays every one it states. */
export function movementJointsLaid(laid: MasonryWallResult, layout: MasonryLayout): string | undefined {
  const m = layout.movementJoints;
  if (!m || laid.findings.some((f) => f.code.startsWith("joint-") && f.severity === "error")) return undefined;
  const n = laid.joints.filter((j) => j.kind === "movement").length;
  return n ? `${n} laid, from ${m.source}` : `None needed in a wall this long, from ${m.source}`;
}
