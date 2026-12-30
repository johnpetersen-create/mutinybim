import { fineLengthText, type UnitSystem } from "../display-units";
import { domainWord } from "../routing/rules";
import { AIR_RUN_DOMAIN } from "../routing/types";
import { dist3, dot3, scale3, segmentAxis, sub3 } from "../routing/geometry";
import { RUN_LEVEL_MM as LEVEL_MM, routingIssues, routingNeighbours, type RunIssue } from "../routing/validate";
import { draftElements } from "../store";
import { IMPORT_RETRIES, importChunks, linksLostWith, settleDropped, spareHosts } from "./apply";
import type { BimElement, ElementId, ModelState, RunPoint, RunSegment } from "../types";

/**
 * Runs a file draws a hair off level. Routing takes a run as level when its ends are within 0.01 mm of one height
 * (`validate.ts`); one that rises 0.02 mm over its length counts as sloped, and takes no branch, though it is plainly
 * meant level. A tool that works in feet or in single precision writes such runs. Rounding every end to a tenth of a millimetre hid
 * them, and changed the slope of a short offset, so ends keep the file's precision and only these runs are set level.
 *
 * Set as each run is planned, before anything is joined to it: a branch, a bend or a drawn-on end is then worked out
 * from the level run. A run the level check takes keeps its ends exactly, and so does one that rises more. Only air runs
 * are set level (`settles`).
 *
 * Moving a run by a few hundredths can still cost something it joins: a fitting whose runs then lie too far apart to
 * be read, or a joint that only just met. So a file with such a run is planned a second time with every run as drawn,
 * and all that comes in that way has to come in still, joined as it was but for what a run set level joined only by its
 * lean (`levelWithoutLoss`).
 */

/** The most a run may rise over its whole length and still be set level, mm. */
export const NEAR_LEVEL_MM = 0.1;
/** Nor may it lean this much: a very short offset is a slope, however little it rises. */
const NEAR_LEVEL_DEG = 1;
/** The most an end may be kept off the point its fitting meets it at, mm: how near two points count as one there. */
const MEET_MM = 1;
/** Two places nearer than this are one, mm: an import keeps its ends to this, and working out a distance rounds. */
const SAME_MM = 1e-6;

/**
 * Air runs only. Pipe may be pitched and has checks of its own, and a profile is matched face to face by
 * `route-profile.ts`. A run whose turns are limited over a whole path stays as drawn too: a joint made by setting it
 * level can take that path past its limit, which routing's checks don't look at and landing refuses for the whole import.
 */
const settles = (r: RunSegment): boolean => r.domain === AIR_RUN_DOMAIN && !r.flex;

/** The run with both ends at their middle height, or null when it is level already or not meant to be. */
export function levelNearRun(r: RunSegment): RunSegment | null {
  if (!settles(r)) return null;
  const rise = Math.abs(r.end.z - r.start.z);
  // Compare at the precision of imported endpoints. Subtracting elevations
  // can turn exactly 0.1 mm into 0.10000000000036 mm on an upper floor.
  if (!(rise >= LEVEL_MM && Math.round(rise * 1e6) <= NEAR_LEVEL_MM * 1e6)) return null;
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

/** Which runs to leave as the file draws them. */
export type AsDrawn = Pick<ReadonlySet<ElementId>, "has">;
export const SET_LEVEL: AsDrawn = new Set();
export const ALL_AS_DRAWN: AsDrawn = { has: () => true };

/** One planning of the file: what it makes, and the runs it set level. */
interface Planned {
  readonly records: readonly BimElement[];
  readonly levelled: LevelledRuns;
}

/**
 * The file planned with its near-level runs set level, and nothing lost by it. `plan` plans the file once. What comes in
 * with every run as drawn is worked out with that one plan; where setting runs level loses some of it, the runs set level next to
 * what is lost are left as drawn and the file is planned again, then every one joined to it however far along. If
 * something is lost even so, all are left as drawn. So a file is planned once when it has no such run, twice when it has
 * and nothing is lost, and never more than four times.
 */
export function levelWithoutLoss<P extends Planned>(model: ModelState, plan: (asDrawn: AsDrawn) => P): P {
  let now = plan(SET_LEVEL);
  if (now.levelled.size === 0) return now;
  const drawn = plan(ALL_AS_DRAWN);
  // A run set level has to come in still, but isn't held to its joints and place as drawn: it leans a hair there, and a
  // joint only its lean makes would keep it crooked. All else is held to what comes in without such runs.
  const settled = new Set(now.levelled.keys());
  const asDrawn = comesIn(drawn.records, model).kept;
  const had = comesIn(drawn.records, model, settled).kept;
  const lostIn = (comes: ComesIn) => [...lostFrom(had, comes.kept, most), ...[...settled].filter((id) => asDrawn.has(id) && !comes.kept.has(id))];
  const most = Math.max(Math.min(model.settings.connectorToleranceMm, MEET_MM), SAME_MM);
  const leave = new Set<ElementId>();
  for (const steps of [2, Infinity]) {
    const comes = comesIn(now.records, model);
    const lost = lostIn(comes);
    if (lost.length === 0) return now;
    // What a chunk landing gives up on loses is lost to the records it went on refusing, not to its own runs.
    const from = new Set<ElementId>();
    for (const blamed of new Set(lost.map((id) => comes.gaveUp.get(id) ?? [id]))) for (const id of blamed) from.add(id);
    const near = joinedWithin([...from], steps, [drawn.records, now.records]);
    const before = leave.size;
    for (const id of now.levelled.keys()) if (near.has(id)) leave.add(id);
    if (leave.size > before) now = plan(leave);
  }
  return lostIn(comesIn(now.records, model)).length === 0 ? now : drawn;
}

/** What of a plan comes in. */
interface ComesIn {
  /** The records that land, without the joins to those that don't. */
  readonly kept: ReadonlyMap<ElementId, BimElement>;
  /** Each record of a chunk landing gives up on, with all that was refused in that chunk. */
  readonly gaveUp: ReadonlyMap<ElementId, readonly ElementId[]>;
}

/**
 * What of a plan lands, as far as routing's own checks decide it: chunk by chunk, and in no more rounds than landing
 * takes (`landImport`). A chunk still refused after those is set aside whole, with everything else in it. `aside`: runs
 * that count as refused where they lean.
 */
function comesIn(records: readonly BimElement[], model: ModelState, aside: AsDrawn = SET_LEVEL): ComesIn {
  const elements = draftElements(model.elements);
  const landed = new Map<ElementId, BimElement>();
  const gaveUp = new Map<ElementId, readonly ElementId[]>();
  const gone = new Set<ElementId>();
  for (const chunk of importChunks(records)) {
    const refusedHere: ElementId[] = [];
    let kept = without(chunk, gone);
    for (let attempt = 0; kept.length > 0; attempt++) {
      for (const r of kept) elements[r.id] = r;
      const refused = refusedByRouting(elements, kept, model, aside);
      if (refused.size === 0) break;
      for (const id of refused) refusedHere.push(id);
      if (attempt === IMPORT_RETRIES) for (const r of kept) gaveUp.set(r.id, refusedHere);
      const still = attempt === IMPORT_RETRIES ? [] : without(kept, refused);
      const stay = new Set(still.map((r) => r.id));
      for (const r of kept) if (!stay.has(r.id)) {
        delete elements[r.id];
        gone.add(r.id);
      }
      kept = still;
    }
    for (const r of kept) landed.set(r.id, r);
  }
  return { kept: landed, gaveUp };
}

/** `records` once `refused` are set aside, with a served-from link fed from one and what can't land without them. */
function without(records: readonly BimElement[], refused: ReadonlySet<ElementId>): readonly BimElement[] {
  if (refused.size === 0) return records;
  return settleDropped(records, new Set([...refused, ...linksLostWith(records, refused).map((l) => l.id)])).kept;
}

/** The runs, fittings and parts among `kept` that routing refuses in one round. */
function refusedByRouting(elements: Record<ElementId, BimElement>, kept: readonly BimElement[], model: ModelState, aside: AsDrawn): Set<ElementId> {
  const refused = new Set<ElementId>();
  for (const r of kept) {
    if (!isRouted(r)) continue;
    if (r.kind === "run_segment" && aside.has(r.id) && Math.abs(r.end.z - r.start.z) >= LEVEL_MM) refused.add(r.id);
    const issues: RunIssue[] = [];
    routingIssues(elements, r, model.settings, issues);
    // Only the records an issue names are looked through for its hosts.
    for (const issue of issues) for (const id of spareHosts(issue.elementIds.flatMap((id) => elements[id] ?? []), issue.elementIds)) refused.add(id);
  }
  return refused;
}

const isRouted = (r: BimElement): boolean => r.kind === "run_segment" || r.kind === "run_fitting" || r.kind === "part";

/** What came in before (`had`) and now doesn't, has lost a joint, or lies more than `most` mm off where it was. */
function lostFrom(had: ReadonlyMap<ElementId, BimElement>, now: ReadonlyMap<ElementId, BimElement>, most: number): ElementId[] {
  return [...had].filter(([id, was]) => {
    const is = now.get(id);
    if (!is || movedMm(was, is) > most) return true;
    const joins = new Set(routingNeighbours(is));
    return routingNeighbours(was).some((other) => !joins.has(other));
  }).map(([id]) => id);
}

/** How far a run's ends lie off its line now (a fitting may draw it on along that line), or a fitting from where it was. */
function movedMm(was: BimElement, is: BimElement): number {
  if (was.kind === "run_fitting" && is.kind === "run_fitting") return dist3(was.position, is.position);
  if (was.kind !== "run_segment" || is.kind !== "run_segment") return 0;
  const along = segmentAxis(is);
  return Math.max(...[was.start, was.end].map((at) => {
    const off = sub3(at, is.start);
    return dist3(off, scale3(along, dot3(off, along)));
  }));
}

/** `from`, and all that is joined to it in any of these plans within so many steps. */
function joinedWithin(from: readonly ElementId[], steps: number, plans: readonly (readonly BimElement[])[]): Set<ElementId> {
  const joins = new Map<ElementId, ElementId[]>();
  for (const records of plans) for (const r of records) for (const other of routingNeighbours(r)) {
    const own = joins.get(r.id);
    if (own) own.push(other);
    else joins.set(r.id, [other]);
  }
  const seen = new Set(from);
  let edge: readonly ElementId[] = from;
  for (let step = 0; step < steps && edge.length > 0; step++) {
    const next: ElementId[] = [];
    for (const id of edge) for (const other of joins.get(id) ?? []) {
      if (seen.has(other)) continue;
      seen.add(other);
      next.push(other);
    }
    edge = next;
  }
  return seen;
}

/** The note on runs left off level so that nothing is lost, or null when there are none. */
export function keptDrawnNote(count: number): string | null {
  if (count === 0) return null;
  const why = "because setting such runs level would have lost, opened or moved other parts of this import. Check these runs and their joints in the file";
  return count === 1
    ? `1 run the file draws a hair off level was left as drawn, ${why}`
    : `${count} runs the file draws a hair off level were left as drawn, ${why}`;
}

/** The import's one note on them, or null when none was set level. `runs`: those that came in. */
export function levelledNote(runs: readonly RunSegment[], levelled: LevelledRuns, units: UnitSystem): string | null {
  const own = runs.filter((r) => levelled.has(r.id));
  const [first] = own;
  if (!first) return null;
  const word = domainWord(first.domain);
  const moved = own.reduce((most, r) => Math.max(most, levelled.get(r.id) ?? 0), 0);
  // Rounded up to what the length shows, so the note never says less than an end moved.
  const step = units === "imperial" ? 0.254 : 0.1;
  const most = fineLengthText(Math.ceil(moved / step - 1e-6) * step, units);
  return own.length === 1
    ? `1 ${word} the file draws a hair off level was set level; no end moved more than ${most}`
    : `${own.length} ${word}s the file draws a hair off level were set level; no end moved more than ${most}`;
}
