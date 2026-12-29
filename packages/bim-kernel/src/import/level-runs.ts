import { fineLengthText, type UnitSystem } from "../display-units";
import { domainWord } from "../routing/rules";
import { linksSound } from "../routing/validate";
import { draftElements } from "../store";
import type { BimElement, ElementId, ModelState, RunPoint, RunSegment } from "../types";

/**
 * Runs a file draws a hair off level. Routing takes a run as level when its ends are within 0.01 mm of one height
 * (`validate.ts`); one that rises 0.02 mm over its length is refused as sloped, though it is plainly meant level. A
 * tool that works in feet or in single precision writes such runs. Rounding every end to a tenth of a millimetre hid
 * them, and changed the slope of a short offset, so ends keep the file's precision and only these runs are set level.
 *
 * Set as each run is planned, before anything is joined to it: a branch, a bend or a drawn-on end is then worked out
 * from the level run. A run the level check takes keeps its ends exactly, and so does one that rises more. Pipe is
 * never touched: it may be pitched, and has checks of its own.
 *
 * Joins between two runs, or a run and a part, are made afterwards from the level ends, and one that no longer meets
 * is left open. A fitting is placed from its runs, so a joint there that only just met could come apart, and landing
 * refuses both sides of such a joint: a sound neighbour with it. Those runs are left as drawn (`levelsThatBreakJoints`).
 */

/** What the level check itself allows between a run's two ends, mm (`validate.ts`). */
const LEVEL_MM = 0.01;
/** The most a run may rise over its whole length and still be set level, mm. */
export const NEAR_LEVEL_MM = 0.1;
/** Nor may it lean this much: a very short offset is a slope, however little it rises. */
const NEAR_LEVEL_DEG = 1;
/** The most an end may be kept off the point its fitting meets it at, mm: how near two points count as one there. */
const MEET_MM = 1;

/** Duct and conduit. Pipe may be pitched, and a profile (tray, busway) is matched face to face by `route-profile.ts`. */
const settles = (r: RunSegment): boolean => r.domain !== "pipe" && r.domain !== "profile" && !r.flex;

/** The run with both ends at their middle height, or null when it is level already or not meant to be. */
export function levelNearRun(r: RunSegment): RunSegment | null {
  if (!settles(r)) return null;
  const rise = Math.abs(r.end.z - r.start.z);
  if (!(rise >= LEVEL_MM && rise <= NEAR_LEVEL_MM)) return null;
  const plan = Math.hypot(r.end.x - r.start.x, r.end.y - r.start.y);
  if (rise >= plan * Math.tan((NEAR_LEVEL_DEG * Math.PI) / 180)) return null;
  // To a millionth of a millimetre, as every imported end is kept.
  const z = Math.round(((r.start.z + r.end.z) / 2) * 1e6) / 1e6;
  return { ...r, start: { ...r.start, z }, end: { ...r.end, z } };
}

/**
 * Where a run's end goes when a fitting draws it on to `to`. The fitting's point comes from the file's own line, so on
 * a run drawn a hair off level it sits a little above or below the level run, and further the further it is drawn on:
 * 0.05 mm of rise can become 0.3. Where that would tilt a level run past the level check, the end keeps its height.
 */
export function drawnOnLevel(r: RunSegment, end: "start" | "end", to: RunPoint): RunPoint {
  if (!settles(r) || Math.abs(r.end.z - r.start.z) >= LEVEL_MM) return to;
  const rise = Math.abs(to.z - r[end === "start" ? "end" : "start"].z);
  return rise >= LEVEL_MM && Math.abs(to.z - r[end].z) <= MEET_MM ? { ...to, z: r[end].z } : to;
}

/** The runs set level so far, each with the most an end of it moved, mm. */
export type LevelledRuns = Map<ElementId, number>;

export function recordLevelled(levelled: LevelledRuns, id: ElementId, movedMm: number): void {
  levelled.set(id, Math.max(levelled.get(id) ?? 0, movedMm));
}

/**
 * The runs set level that leave a joint broken at one of their ends, or at any opening of a fitting they join or
 * carry. The plan is then made again with these left as the file draws them, so what they join comes in as it would have.
 */
export function levelsThatBreakJoints(records: readonly BimElement[], levelled: LevelledRuns, model: ModelState): ElementId[] {
  if (levelled.size === 0) return [];
  const elements = draftElements(model.elements);
  for (const r of records) elements[r.id] = r;
  return [...levelled.keys()].filter((id) => {
    const r = elements[id];
    if (r?.kind !== "run_segment") return false;
    return [id, ...joinedTo(r)].some((near) => {
      const e = elements[near];
      return e !== undefined && !linksSound(elements, e, model.settings);
    });
  });
}

/** The runs and fittings a run or fitting is joined to, and those on it. */
function joinedTo(r: BimElement): ElementId[] {
  if (r.kind === "run_segment") return [...[r.links.start, r.links.end].flatMap((l) => (l ? [l.elementId] : [])), ...r.branches];
  if (r.kind === "run_fitting") return [...r.ports.flatMap((p) => (p.link ? [p.link.elementId] : [])), ...(r.host ? [r.host.segmentId] : [])];
  return [];
}

/** `from`, and every other run set level that is joined to one of them, however far along the runs and fittings between. */
export function levelledAlong(from: readonly ElementId[], records: readonly BimElement[], levelled: LevelledRuns): ElementId[] {
  const byId = new Map(records.map((r) => [r.id, r]));
  const seen = new Set(from);
  for (const id of seen) {
    const r = byId.get(id);
    if (r) for (const near of joinedTo(r)) seen.add(near);
  }
  return [...seen].filter((id) => levelled.has(id));
}

/** The note on runs left off level because setting them level would break a joint, or null when there are none. */
export function keptDrawnNote(count: number): string | null {
  if (count === 0) return null;
  return count === 1
    ? "1 run the file draws a hair off level was left as drawn: setting it level would open a connection. Check the joint gaps in the file"
    : `${count} runs the file draws a hair off level were left as drawn: setting them level would open a connection. Check the joint gaps in the file`;
}

/** The import's one note on them, or null when none was set level. `runs`: those that came in. */
export function levelledNote(runs: readonly RunSegment[], levelled: LevelledRuns, units: UnitSystem): string | null {
  const own = runs.filter((r) => levelled.has(r.id));
  const [first] = own;
  if (!first) return null;
  const word = own.every((r) => r.domain === first.domain) ? domainWord(first.domain) : "run";
  const moved = own.reduce((most, r) => Math.max(most, levelled.get(r.id) ?? 0), 0);
  // Rounded up to what the length shows, so the note never says less than an end moved.
  const step = units === "imperial" ? 0.254 : 0.1;
  const most = fineLengthText(Math.ceil(moved / step - 1e-6) * step, units);
  return own.length === 1
    ? `1 ${word} the file draws a hair off level was set level; no end moved more than ${most}`
    : `${own.length} ${word}s the file draws a hair off level were set level; no end moved more than ${most}`;
}
