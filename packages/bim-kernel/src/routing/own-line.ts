import { dot3, isPlumbLeg, len3, scale3, segmentAxis, sub3 } from "./geometry";
import { AIR_RUN_DOMAIN, type RunPoint, type RunSegment } from "./types";
import { RUN_LEVEL_MM } from "./validate";

/** What rounding the ends to 0.001 mm may put a drawn-on end off its line, mm. */
const ROUNDING_MM = 0.005;
/** The same rounding, as it grows when a short run is drawn on: this much for each time its length, mm. */
const ROUNDING_PER_LENGTH_MM = 0.001;

export const isLevelRun = (seg: RunSegment): boolean => Math.abs(seg.end.z - seg.start.z) < RUN_LEVEL_MM;

/**
 * Whether an air run would tilt with one end at `to` and the other held at `fixed`. The model takes such a run at any slope, so
 * nothing after an edit would catch it. A level run stays level and an upright one upright to what their checks allow,
 * and any other keeps to its own line as nearly as a listed slope is held (`isSlopeAt`).
 */
export function wouldTilt(seg: RunSegment, fixed: RunPoint, to: RunPoint): boolean {
  if (seg.domain !== AIR_RUN_DOMAIN || seg.flex) return false;
  if (isLevelRun(seg)) return Math.abs(to.z - fixed.z) >= RUN_LEVEL_MM;
  const along = segmentAxis(seg);
  const v = sub3(to, fixed);
  const off = len3(sub3(v, scale3(along, dot3(v, along))));
  // A riser a hair out of plumb is still upright when it's drawn straight up, though that leaves its exact line.
  if (isPlumbLeg(sub3(seg.end, seg.start))) return off >= RUN_LEVEL_MM && !isPlumbLeg(v);
  // `isSlopeAt` measures a miss straight up, which is more than the distance off the line the steeper the run is.
  const held = RUN_LEVEL_MM * Math.max(1, Math.hypot(v.x, v.y) / 1000) * Math.hypot(along.x, along.y);
  const rounding = ROUNDING_MM + (ROUNDING_PER_LENGTH_MM * len3(v)) / len3(sub3(seg.end, seg.start));
  return off >= Math.max(held, rounding);
}
