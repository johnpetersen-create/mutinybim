import { dot3, isPlumbLeg, len3, scale3, segmentAxis, sub3 } from "./geometry";
import { AIR_RUN_DOMAIN, type RunPoint, type RunSegment } from "./types";

/** What the level check allows between a run's two ends, mm (`validate.ts`). */
const LEVEL_MM = 0.01;

/** What rounding the ends to 0.001 mm may put a drawn-on end off its line, mm. */
const ROUNDING_MM = 0.005;

export const isLevelRun = (seg: RunSegment): boolean => Math.abs(seg.end.z - seg.start.z) < LEVEL_MM;

/**
 * Whether an air run would tilt with one end at `to` and the other held at `fixed`. The model takes such a run at any slope, so
 * nothing after an edit would catch it. A level run stays level to what the level check allows, and any other keeps
 * to its own line as nearly as a listed slope is held (`isSlopeAt`).
 */
export function wouldTilt(seg: RunSegment, fixed: RunPoint, to: RunPoint): boolean {
  if (seg.domain !== AIR_RUN_DOMAIN || seg.flex) return false;
  if (isLevelRun(seg)) return Math.abs(to.z - fixed.z) >= LEVEL_MM;
  const along = segmentAxis(seg);
  const v = sub3(to, fixed);
  const off = len3(sub3(v, scale3(along, dot3(v, along))));
  if (isPlumbLeg(sub3(seg.end, seg.start))) return off >= LEVEL_MM;
  // `isSlopeAt` measures a miss straight up, which is more than the distance off the line the steeper the run is.
  const held = LEVEL_MM * Math.max(1, Math.hypot(v.x, v.y) / 1000) * Math.hypot(along.x, along.y);
  return off >= Math.max(held, ROUNDING_MM);
}
