import { z } from "zod";
import { refuse } from "../command-core";
import { lengthText, unitSystemOf } from "../display-units";
import { elementsOfKind } from "../store";
import { asElementId, type ModelState } from "../types";

/**
 * How high or low a run may be asked to go. A height is given above its own
 * level, so a stack that belongs to a low level can rightly be told 33 m to
 * meet a tap many floors up. What a wrong number (inches sent as feet, a site
 * elevation) gets wrong is the building, so the height is checked against that:
 * from `RUN_HEIGHT_REACH_MM` below the lowest level to as far above the highest.
 */
export const RUN_HEIGHT_REACH_MM = 30_000;

/** A run height above its level, mm. The bound only keeps out nonsense: `runHeightIssue` checks it against the building. */
export const runHeightSchema = z.number().finite().min(-1_000_000).max(1_000_000);

/** Why a height above `levelId` is outside the building's reach, in words. Null when it is fine or the level isn't there to ask. */
export function runHeightIssue(model: ModelState, levelId: string, heights: readonly (number | undefined)[]): string | null {
  const level = model.elements[levelId];
  if (level?.kind !== "level") return null;
  // On either side of its own level this much is always fine, so the other levels are only read for a taller one.
  const far = heights.filter((h): h is number => h !== undefined && Math.abs(h) > RUN_HEIGHT_REACH_MM);
  if (!far.length) return null;
  let low = level, high = level;
  for (const l of elementsOfKind(model.elements, "level")) {
    if (l.elevationMm < low.elevationMm) low = l;
    if (l.elevationMm > high.elevationMm) high = l;
  }
  const units = unitSystemOf(model);
  const text = (mm: number) => lengthText(mm, units);
  for (const h of far) {
    const at = level.elevationMm + h;
    if (at > high.elevationMm + RUN_HEIGHT_REACH_MM) return `A height of ${text(h)} above ${level.name} is ${text(at - high.elevationMm)} above ${high.name}, the highest level. A run can go up to ${text(RUN_HEIGHT_REACH_MM)} above it. Check the height and its unit`;
    if (at < low.elevationMm - RUN_HEIGHT_REACH_MM) return `A height of ${text(h)} from ${level.name} is ${text(low.elevationMm - at)} below ${low.name}, the lowest level. A run can go down to ${text(RUN_HEIGHT_REACH_MM)} below it. Check the height and its unit`;
  }
  return null;
}

export function requireRunHeights(model: ModelState, levelId: string, heights: readonly (number | undefined)[]): void {
  const why = runHeightIssue(model, levelId, heights);
  if (why) refuse("invalid_value", why, [asElementId(levelId)]);
}
