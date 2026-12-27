import { z } from "zod";
import { sha256HexOf } from "../authorship/canonical";
import { canonicalJson } from "../canonical";

const MAX_LANES = 256;
const MAX_BANDS = 5_000;
const MAX_DEPTH = 32;
const DAY = 86_400_000;

const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/);
const text = z.string().trim().min(1).max(200);
const offset = z.number().int().min(-2400).max(2400);
const date = z.string().refine((value) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value < "1900-01-01") return false;
  const ms = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value;
}, "Use a real calendar date from 1900 onward, as YYYY-MM-DD.");
const pin = z.strictObject({ id, revision: id, digest: z.string().regex(/^sha256:[a-f0-9]{64}$/) });
const band = z.strictObject({ id, label: text, phase: z.enum(["pre_implementation", "implementation"]), start: offset, endExclusive: offset })
  .refine((range) => range.start < range.endExclusive, "The exclusive end must come after the start.");
const lane = z.strictObject({ id, label: text, parentId: id.optional(), unit: z.enum(["week", "month"]), offset, bands: z.array(band).max(MAX_BANDS) });
const shared = { id, revision: id, anchor: z.strictObject({ id, date }), lanes: z.array(lane).min(1).max(MAX_LANES) };
const approval = z.strictObject({ ...shared, status: z.literal("approved") });
const proposal = z.strictObject({ ...shared, status: z.literal("proposed"), basedOn: pin });
const activityKey = z.strictObject({ laneId: id, bandId: id });
const dependency = z.strictObject({
  id, from: activityKey, to: activityKey, relation: z.enum(["FS", "SS", "FF", "SF"]),
  lag: z.strictObject({ days: z.number().int().min(-2400).max(2400), calendar: z.enum(["calendar_days", "business_days", "project_calendar"]) }),
});
const scheduleLogic = z.strictObject({ proposal: pin, dependencies: z.array(dependency).min(1).max(MAX_BANDS) });

export type ScheduleBaselinePin = Readonly<z.infer<typeof pin>>;
type Approved = z.infer<typeof approval>;
type Proposed = z.infer<typeof proposal>;
type Snapshot = Approved | Proposed;
type Lane = z.infer<typeof lane>;
type Band = z.infer<typeof band>;

export type ScheduleCalendarWindow = { readonly kind: "dated"; readonly start: string; readonly endExclusive: string }
  | { readonly kind: "unresolved"; readonly reason: "lane_anchor_outside_calendar" | "start_outside_calendar" | "end_outside_calendar" };
type DatedWindow = Extract<ScheduleCalendarWindow, { kind: "dated" }>;

export interface ScheduleRebaseLane<R> {
  readonly id: string;
  readonly label: string;
  readonly parentId?: string;
  readonly unit: "week" | "month";
  readonly offset: number;
  readonly origin: string | null;
  readonly bands: readonly R[];
}

export type ScheduleRebaseBand = Readonly<Band> & { readonly window: ScheduleCalendarWindow };
export type ScheduleRebaseChange = Readonly<Band> & {
  readonly before: ScheduleCalendarWindow;
  readonly after: ScheduleCalendarWindow;
  readonly effect: "preserved_pre_implementation" | "unchanged_implementation" | "shifted_implementation" | "unresolved";
  readonly overlappingPreparationId?: string;
  readonly dependencyDelayPeriods?: number;
};

type Dependency = z.infer<typeof dependency>;
type ActivityKey = z.infer<typeof activityKey>;
export type ScheduleLogicBlocker = {
  readonly kind: "unmapped_activity" | "cycle_or_depends_on_cycle" | "unsupported_calendar" |
    "unresolved_activity_window" | "unresolved_dependency" | "fixed_preparation" | "dependency_outside_calendar";
  readonly activity?: Readonly<ActivityKey>;
  readonly dependencyId?: string;
};
export interface ScheduleLogicReview {
  readonly digest: string;
  readonly blockers: readonly ScheduleLogicBlocker[];
}

export interface ScheduleRebasePreview {
  readonly format: "mutiny-schedule-rebase-preview-v1";
  readonly status: "preview_only" | "review_required";
  readonly logic?: ScheduleLogicReview;
  readonly approved: { readonly pin: ScheduleBaselinePin; readonly anchor: Readonly<Approved["anchor"]>; readonly lanes: readonly ScheduleRebaseLane<ScheduleRebaseBand>[] };
  readonly proposed: { readonly pin: ScheduleBaselinePin; readonly basedOn: ScheduleBaselinePin; readonly anchor: Readonly<Proposed["anchor"]>; readonly requestedAnchor: string;
    readonly lanes: readonly (ScheduleRebaseLane<ScheduleRebaseChange> & { readonly rebasedOrigin: string | null })[] };
}

function parsed<T>(schema: z.ZodType<T>, input: unknown, name: string): T {
  const result = schema.safeParse(input);
  if (!result.success) {
    const first = result.error.issues[0];
    throw new Error(`${name}${first?.path.length ? ` ${first.path.join(".")}` : ""}: ${first?.message ?? "invalid schedule"}`);
  }
  return result.data;
}

function digest(snapshot: Snapshot): ScheduleBaselinePin {
  return { id: snapshot.id, revision: snapshot.revision, digest: `sha256:${sha256HexOf(canonicalJson(snapshot))}` };
}

function indexLanes(snapshot: Snapshot): ReadonlyMap<string, Lane> {
  const lanes = new Map<string, Lane>();
  let bandCount = 0;
  for (const axis of snapshot.lanes) {
    if (lanes.has(axis.id)) throw new Error(`The schedule repeats lane ${axis.id}.`);
    lanes.set(axis.id, axis);
    bandCount += axis.bands.length;
    if (bandCount > MAX_BANDS) throw new Error(`Review at most ${MAX_BANDS} planned intervals in one schedule snapshot.`);
    if (new Set(axis.bands.map(({ id: bandId }) => bandId)).size !== axis.bands.length) throw new Error(`Lane ${axis.id} repeats an interval ID.`);
  }
  for (const axis of lanes.values()) {
    let parentId = axis.parentId;
    const visited = new Set([axis.id]);
    while (parentId) {
      if (visited.has(parentId)) throw new Error(`Lane ${axis.id} is in a nesting cycle.`);
      if (visited.size > MAX_DEPTH) throw new Error(`Lane ${axis.id} is nested too deeply.`);
      visited.add(parentId);
      const parent = lanes.get(parentId);
      if (!parent) throw new Error(`Lane ${axis.id} refers to missing parent ${parentId}.`);
      parentId = parent.parentId;
    }
  }
  return lanes;
}

/** Prepare a content pin. The caller supplies the approved record, not an instruction to approve one. */
export function pinApprovedSchedule(input: unknown): ScheduleBaselinePin {
  const record = parsed(approval, input, "Approved baseline");
  indexLanes(record);
  return digest(record);
}

function dateText(value: Date): string | null {
  const year = value.getUTCFullYear();
  return year >= 1900 && year <= 9999 ? value.toISOString().slice(0, 10) : null;
}

/** One whole week is seven calendar days. A month preserves the day when that day exists. */
function shift(value: string, count: number, unit: Lane["unit"]): string | null {
  if (count === 0) return value;
  if (unit === "week") return dateText(new Date(Date.parse(`${value}T00:00:00Z`) + count * 7 * DAY));
  const y = Number(value.slice(0, 4)), m = Number(value.slice(5, 7)), day = Number(value.slice(8, 10));
  const shifted = new Date(Date.UTC(y, m - 1 + count, day));
  return shifted.getUTCDate() === day ? dateText(shifted) : null;
}

function origins(lanes: ReadonlyMap<string, Lane>, anchor: string): (axis: Lane) => string | null {
  const memo = new Map<string, string | null>();
  function resolve(axis: Lane): string | null {
    const known = memo.get(axis.id);
    if (known !== undefined) return known;
    const parent = axis.parentId ? lanes.get(axis.parentId) : undefined;
    if (axis.parentId && !parent) throw new Error(`Lane ${axis.id} refers to missing parent ${axis.parentId}.`);
    const parentOrigin = parent ? resolve(parent) : anchor;
    const own = parentOrigin ? shift(parentOrigin, axis.offset, axis.unit) : null;
    memo.set(axis.id, own);
    return own;
  }
  return resolve;
}

function windowAt(source: string | null, axis: Pick<Lane, "unit">, range: Band): ScheduleCalendarWindow {
  if (!source) return { kind: "unresolved", reason: "lane_anchor_outside_calendar" };
  const start = shift(source, range.start, axis.unit);
  if (!start) return { kind: "unresolved", reason: "start_outside_calendar" };
  const endExclusive = shift(source, range.endExclusive, axis.unit);
  if (!endExclusive) return { kind: "unresolved", reason: "end_outside_calendar" };
  return { kind: "dated", start, endExclusive };
}

function preparationOverlap(rows: readonly ScheduleRebaseChange[]): (window: DatedWindow) => string | undefined {
  const prep = rows.flatMap((row) => row.phase === "pre_implementation" && row.before.kind === "dated" ? [{ id: row.id, ...row.before }] : [])
    .sort((a, b) => a.start < b.start ? -1 : a.start > b.start ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const maxEnd: typeof prep = [];
  for (const item of prep) {
    const prior = maxEnd.at(-1);
    maxEnd.push(!prior || item.endExclusive > prior.endExclusive ? item : prior);
  }
  return (window) => {
    let lo = 0, hi = prep.length;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      const item = prep[mid];
      if (item && item.start < window.endExclusive) lo = mid + 1;
      else hi = mid;
    }
    const hit = maxEnd[lo - 1];
    return hit && hit.endExclusive > window.start ? hit.id : undefined;
  };
}

function laneAt<R>(axis: Lane, origin: string | null, bands: readonly R[]): ScheduleRebaseLane<R> {
  const { id: axisId, label, parentId, unit, offset: relativeOffset } = axis;
  return { id: axisId, label, ...(parentId ? { parentId } : {}), unit, offset: relativeOffset, origin, bands };
}

type ProposedLane = ScheduleRebasePreview["proposed"]["lanes"][number];
interface Timing {
  readonly key: ActivityKey;
  readonly row: ScheduleRebaseChange;
  readonly lane: ProposedLane;
}

function timingKey({ laneId, bandId }: ActivityKey): string {
  return JSON.stringify([laneId, bandId]);
}

function addDays(date: string, days: number): string | null {
  return dateText(new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY));
}

function endpointSteps(endpoint: string, earliest: string, unit: Lane["unit"]): number | null {
  if (endpoint >= earliest) return 0;
  if (unit === "week") return Math.ceil((Date.parse(earliest) - Date.parse(endpoint)) / (7 * DAY));
  const monthIndex = (day: string) => Number(day.slice(0, 4)) * 12 + Number(day.slice(5, 7));
  const elapsedMonths = monthIndex(earliest) - monthIndex(endpoint);
  const sameMonth = shift(endpoint, elapsedMonths, "month");
  if (sameMonth === null) return null;
  return elapsedMonths + (sameMonth < earliest ? 1 : 0);
}

function rebaseEffect(phase: ScheduleRebaseChange["phase"], before: ScheduleRebaseChange["before"],
  after: ScheduleRebaseChange["after"]): ScheduleRebaseChange["effect"] {
  if (before.kind === "unresolved" || after.kind === "unresolved") return "unresolved";
  if (phase === "pre_implementation") return "preserved_pre_implementation";
  return before.start === after.start && before.endExclusive === after.endExclusive ? "unchanged_implementation" : "shifted_implementation";
}

function scheduleDependencies(
  lanes: readonly ProposedLane[], logic: z.infer<typeof scheduleLogic>,
): { readonly lanes: readonly ProposedLane[]; readonly blockers: readonly ScheduleLogicBlocker[] } {
  const timings = new Map<string, Timing>();
  const inbound = new Map<string, Dependency[]>();
  const outbound = new Map<string, string[]>();
  const remaining = new Map<string, number>();
  const blocked = new Set<string>();
  const changed = new Map<string, ScheduleRebaseChange>();
  const blockers: ScheduleLogicBlocker[] = [];
  for (const lane of lanes) for (const row of lane.bands) {
    const key = { laneId: lane.id, bandId: row.id };
    timings.set(timingKey(key), { key, row, lane });
  }
  const linkIds = new Set<string>();
  for (const link of logic.dependencies) {
    if (linkIds.has(link.id)) throw new Error(`The schedule repeats dependency ${link.id}.`);
    linkIds.add(link.id);
    const from = timingKey(link.from), to = timingKey(link.to);
    const fromKnown = timings.has(from), toKnown = timings.has(to);
    if (!fromKnown || !toKnown) {
      if (!fromKnown) blockers.push({ kind: "unmapped_activity", activity: link.from, dependencyId: link.id });
      if (!toKnown) blockers.push({ kind: "unmapped_activity", activity: link.to, dependencyId: link.id });
      if (toKnown) blocked.add(to);
      continue;
    }
    const before = inbound.get(to) ?? [];
    before.push(link);
    inbound.set(to, before);
    const after = outbound.get(from) ?? [];
    after.push(to);
    outbound.set(from, after);
    remaining.set(to, (remaining.get(to) ?? 0) + 1);
  }
  const timingAt = (key: string): Timing => {
    const timing = timings.get(key);
    if (!timing) throw new Error(`The schedule has no activity ${key}.`);
    return timing;
  };
  const queue = [...timings.keys()].filter((key) => !remaining.has(key));
  const done = new Set<string>();
  // Activities join the end of the queue as their last dependency clears.
  for (const key of queue) {
    const timing = timingAt(key);
    const { row, lane } = timing;
    done.add(key);
    let periods = 0;
    for (const link of inbound.get(key) ?? []) {
      const priorKey = timingKey(link.from);
      const prior = (changed.get(priorKey) ?? timingAt(priorKey).row).after;
      const proposed = row.after;
      const stop = (kind: ScheduleLogicBlocker["kind"]) => {
        blockers.push({ kind, activity: timing.key, dependencyId: link.id });
        blocked.add(key);
      };
      if (link.lag.calendar !== "calendar_days") { stop("unsupported_calendar"); continue; }
      if (blocked.has(priorKey) || prior.kind !== "dated") { stop("unresolved_dependency"); continue; }
      if (proposed.kind !== "dated") { stop("unresolved_activity_window"); continue; }
      const earliest = addDays(link.relation[0] === "F" ? prior.endExclusive : prior.start, link.lag.days);
      if (!earliest) { stop("dependency_outside_calendar"); continue; }
      const current = link.relation[1] === "F" ? proposed.endExclusive : proposed.start;
      if (current >= earliest) continue;
      if (row.phase === "pre_implementation") { stop("fixed_preparation"); continue; }
      const steps = endpointSteps(current, earliest, lane.unit);
      if (steps === null || steps > 2400) { stop("dependency_outside_calendar"); continue; }
      periods = Math.max(periods, steps);
    }
    if (periods > 0 && !blocked.has(key)) {
      const after = windowAt(lane.rebasedOrigin, lane, { ...row, start: row.start + periods, endExclusive: row.endExclusive + periods });
      if (after.kind !== "dated") {
        blockers.push({ kind: "dependency_outside_calendar", activity: timing.key });
        blocked.add(key);
      } else {
        changed.set(key, { ...row, after, effect: rebaseEffect(row.phase, row.before, after), dependencyDelayPeriods: periods });
      }
    }
    for (const next of outbound.get(key) ?? []) {
      const waiting = remaining.get(next);
      if (waiting === undefined) continue;
      const count = waiting - 1;
      remaining.set(next, count);
      if (count === 0) queue.push(next);
    }
  }
  for (const [key, { key: activity }] of timings) {
    if (!done.has(key)) blockers.push({ kind: "cycle_or_depends_on_cycle", activity });
  }
  return { blockers, lanes: lanes.map((lane) => ({
    ...lane, bands: lane.bands.map((row) => changed.get(timingKey({ laneId: lane.id, bandId: row.id })) ?? row),
  })) };
}

/** Review only. No observation, model change, or approval can be produced by this function. */
export function previewScheduleRebase(input: { readonly approved: unknown; readonly proposed: unknown; readonly targetAnchor: unknown; readonly logic?: unknown }): ScheduleRebasePreview {
  const approved = parsed(approval, input.approved, "Approved baseline");
  const proposed = parsed(proposal, input.proposed, "Working proposal");
  const targetAnchor = parsed(date, input.targetAnchor, "Requested implementation anchor");
  const approvedPin = digest(approved);
  if (approvedPin.id !== proposed.basedOn.id || approvedPin.revision !== proposed.basedOn.revision || approvedPin.digest !== proposed.basedOn.digest) {
    throw new Error("The working proposal must cite the exact approved baseline ID, revision and digest.");
  }
  if (approved.id === proposed.id && approved.revision === proposed.revision) throw new Error("Keep the approved and proposed snapshots at distinct revisions or IDs.");
  if (approved.anchor.id !== proposed.anchor.id) throw new Error("The approved and proposed snapshots must name the same anchor.");
  const proposedPin = digest(proposed);
  const logic = input.logic === undefined ? undefined : parsed(scheduleLogic, input.logic, "Schedule dependencies");
  if (logic && (logic.proposal.id !== proposedPin.id || logic.proposal.revision !== proposedPin.revision || logic.proposal.digest !== proposedPin.digest)) {
    throw new Error("Schedule dependencies must cite the exact working proposal ID, revision and digest.");
  }
  const approvedOrigin = origins(indexLanes(approved), approved.anchor.date);
  const proposedIndex = indexLanes(proposed);
  const priorOrigin = origins(proposedIndex, proposed.anchor.date);
  const nextOrigin = origins(proposedIndex, targetAnchor);
  let needsReview = false;
  const approvedLanes = approved.lanes.map((axis) => {
    const origin = approvedOrigin(axis);
    const bands = axis.bands.map((range) => {
      const window = windowAt(origin, axis, range);
      if (window.kind === "unresolved") needsReview = true;
      return { ...range, window };
    });
    return laneAt(axis, origin, bands);
  });
  const anchorLanes = proposed.lanes.map((axis) => {
    const origin = priorOrigin(axis), rebasedOrigin = nextOrigin(axis);
    const rows = axis.bands.map((range): ScheduleRebaseChange => {
      const before = windowAt(origin, axis, range);
      const after = range.phase === "pre_implementation" ? { ...before } : windowAt(rebasedOrigin, axis, range);
      const effect = rebaseEffect(range.phase, before, after);
      if (effect === "unresolved") needsReview = true;
      return { ...range, before, after, effect };
    });
    return { ...laneAt(axis, origin, rows), rebasedOrigin };
  });
  const result = logic ? scheduleDependencies(anchorLanes, logic) : undefined;
  if (result?.blockers.length) needsReview = true;
  const proposedLanes = (result?.lanes ?? anchorLanes).map((axis) => {
    const overlaps = preparationOverlap(axis.bands);
    const bands = axis.bands.map((row): ScheduleRebaseChange => {
      const hit = row.effect === "shifted_implementation" && row.after.kind === "dated" ? overlaps(row.after) : undefined;
      if (!hit) return row;
      needsReview = true;
      return { ...row, overlappingPreparationId: hit };
    });
    return { ...axis, bands };
  });
  return { format: "mutiny-schedule-rebase-preview-v1", status: needsReview ? "review_required" : "preview_only",
    ...(logic && result ? { logic: { digest: `sha256:${sha256HexOf(canonicalJson(logic))}`, blockers: result.blockers } } : {}),
    approved: { pin: approvedPin, anchor: approved.anchor, lanes: approvedLanes },
    proposed: { pin: proposedPin, basedOn: proposed.basedOn, anchor: proposed.anchor, requestedAnchor: targetAnchor, lanes: proposedLanes } };
}
