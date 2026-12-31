import { RISER_DEFAULT_WIDTH_AXIS } from "../routing/fittings/geometry";
import { dir3, dot3, isPlumbLeg, sub3 } from "../routing/geometry";
import { hasSides, levelWidthAxis, onItsSide } from "../routing/orientation";
import { sameSize } from "../routing/rules";
import type { RunPoint, RunSegment, RunSize } from "../routing/types";
import type { ImportRuleContext } from "./rule-point";
import { runSweep, type StraightSweep } from "./shape";
import type { ImportProduct } from "./types";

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
  if (!hasSides(size) && isPlumbLeg(sub3(sweep.end, sweep.start)) && Math.min(Math.abs(axis.x), Math.abs(axis.y)) < 1e-3) return null;
  // One way round for the same line, so the same run always reads the same.
  return axis.y < 0 ? { x: -axis.x + 0, y: -axis.y, z: 0 } : axis;
}

/**
 * An upright rectangular run with its width and height named the way the run it joins lies, as the kernel draws a
 * riser (`segmentWidthAxis`): out of an elbow, or through a transition or offset, from a level or sloped run, its
 * width is that run's level width; joined straight to another upright run, the way that one is named. The body is
 * the file's either way; only which side is called the width changes. With nothing to follow, as `runSweep` names it
 * (the side nearer north-south), the way the kernel draws a riser that joins nothing.
 */
export function namedAsJoined(sweep: StraightSweep, p: ImportProduct, ctx: Pick<ImportRuleContext, "joinedTo">): StraightSweep {
  const { section: s, across } = sweep;
  if (s.shape !== "rect" || !across || !isPlumbRun(sweep.start, sweep.end)) return sweep;
  const follow = joinedLevelWidth(p, ctx, new Set([p.sourceId]), 0);
  if (!follow) return sweep;
  const u = dir3(sub3(sweep.end, sweep.start));
  const other = { x: u.y * across.z - u.z * across.y, y: u.z * across.x - u.x * across.z, z: u.x * across.y - u.y * across.x };
  return Math.abs(dot3(other, follow)) > Math.abs(dot3(across, follow)) ? { ...sweep, section: { shape: "rect", width: s.height, height: s.width }, across: other } : sweep;
}

const isSegment = (p: ImportProduct): boolean => /Segment$/.test(p.entity) || !!p.generalEntities?.includes("IfcFlowSegment");
const isFitting = (p: ImportProduct): boolean => /Fitting$/.test(p.entity) || !!p.generalEntities?.includes("IfcFlowFitting");
/** How many pieces away a run is looked for: a riser in a few stacked pieces, each joined by a fitting. */
const FOLLOW_PIECES = 8;

/** The level width of the first level or sloped run reached from `p` through upright runs and two-opening fittings. */
function joinedLevelWidth(p: ImportProduct, ctx: Pick<ImportRuleContext, "joinedTo">, seen: Set<string>, depth: number): RunPoint | null {
  if (depth >= FOLLOW_PIECES) return null;
  for (const port of p.ports) {
    for (const { product: n } of ctx.joinedTo(port)) {
      if (seen.has(n.sourceId)) continue;
      seen.add(n.sourceId);
      if (isFitting(n)) {
        // A tee or a cross doesn't carry one run's width on to another (nor does the kernel).
        const w = n.ports.length === 2 ? joinedLevelWidth(n, ctx, seen, depth + 1) : null;
        if (w) return w;
        continue;
      }
      if (!isSegment(n)) continue;
      const run = runSweep(n.geometry, n.runLength);
      if (!run || typeof run === "string") continue;
      const along = sub3(run.end, run.start);
      if (!isPlumbRun(run.start, run.end)) return levelWidthAxis(along);
      const w = joinedLevelWidth(n, ctx, seen, depth + 1);
      if (w) return w;
    }
  }
  return null;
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
