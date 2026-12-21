import { RISER_DEFAULT_WIDTH_AXIS } from "../routing/fittings/geometry";
import { dir3, dot3, sub3 } from "../routing/geometry";
import { hasSides, levelWidthAxis, onItsSide } from "../routing/orientation";
import { sameSize } from "../routing/rules";
import type { RunPoint, RunSegment, RunSize } from "../routing/types";
import type { StraightSweep } from "./shape";

/** Which way a rectangular run's section lies about its own line, read from the file and compared where two runs meet. */

/** Why two rectangular runs that meet at an upright one aren't joined (`turnedFromEachOther`). */
export const TURNED_APART = "the upright run it joins is turned about its own length from the other run";

/**
 * Which way an upright rectangular run's width points in plan, as the file draws it. Null when nothing has to be kept:
 * a round run, one that isn't upright (its width is level), or a square one whose sides run along x and y. Without it,
 * the run would be drawn the way whatever it joins leaves it, or north-south, which can be a quarter turn off the file.
 */
export function uprightWidthAxis(sweep: StraightSweep, size: RunSize): RunPoint | string | null {
  if (size.shape !== "rect" || !isPlumbRun(sweep.start, sweep.end)) return null;
  const { across } = sweep;
  if (!across || Math.hypot(across.x, across.y) < 0.5) return "which way its section is turned couldn't be read from its shape";
  const axis = dir3({ x: across.x, y: across.y, z: 0 });
  if (!hasSides(size) && Math.min(Math.abs(axis.x), Math.abs(axis.y)) < 1e-3) return null;
  // One way round for the same line, so the same run always reads the same.
  return axis.y < 0 ? { x: -axis.x + 0, y: -axis.y, z: 0 } : axis;
}

const isPlumbRun = (a: RunPoint, b: RunPoint): boolean => Math.abs(dir3(sub3(b, a)).z) >= 0.999;

/**
 * Which way a rectangular run's width points, for comparing two that meet: level and square to a level or sloped
 * run; what the file says for an upright one (north-south when its record keeps nothing). Null for any other shape.
 */
function runWidthLine(run: RunSegment): RunPoint | null {
  if (run.size.shape !== "rect") return null;
  return isPlumbRun(run.start, run.end) ? run.widthAxis ?? RISER_DEFAULT_WIDTH_AXIS : levelWidthAxis(sub3(run.end, run.start));
}

/** Two directions run along one line: within about two and a half degrees. */
const SAME_LINE = 0.999;

/**
 * Whether two rectangular runs that meet are turned about their own lines from each other, so no fitting here joins
 * them: at a bend out of an upright run, its side square to the turn isn't the other run's; between two upright runs
 * in one line, their widths point different ways.
 */
export function turnedFromEachOther(a: RunSegment, b: RunSegment): boolean {
  const [u, v] = [runWidthLine(a), runWidthLine(b)];
  if (!u || !v || (!isPlumbRun(a.start, a.end) && !isPlumbRun(b.start, b.end))) return false;
  const along = Math.abs(dot3(u, v));
  if (along >= SAME_LINE) return !isPlumbRun(a.start, a.end) || !isPlumbRun(b.start, b.end) ? !sameSize(a.size, b.size) : false;
  if (along > Math.sqrt(1 - SAME_LINE * SAME_LINE)) return true;
  return !sameSize(onItsSide(a.size), b.size);
}
