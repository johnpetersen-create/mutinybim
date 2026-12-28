/**
 * What a branch received from another one through the branches in between.
 *
 * X merges into A, and A merges into Main or into B. B now holds X's records,
 * but no landing on B names X, so a merge from X into B would start at the
 * fork, where those records didn't exist yet. X deleting one then reads as no
 * change at all, and X or B changing one reads as two separate additions.
 *
 * So each record gets its own base: X's version at the newest X revision that
 * the landings prove reached B. The proof is the chain of landings alone: B's
 * landing names A and the A revision it carried, and A's history up to that
 * revision holds a landing that names X. Lines that split from each other hold
 * the same records up to there without one, except what the branch in between
 * took back since. A landing counts only up to the revision it carried. One
 * that doesn't record the revision (picked records), was undone, or came from a
 * branch that has moved to a new start since proves nothing. Neither does one
 * older than the changes its revision names now: the numbers were used again
 * after a rebase. Landings on Main, and older ones, don't say where the branch
 * started: those count only at one of the branch's own revisions now, and for a
 * record its line still holds there exactly as it landed.
 *
 * The histories in between are the host's to read. `missing` names the ones
 * needed next, so it reads each once, and none when no record needs it.
 */
import type { Changeset } from "../changeset";
import { netConnectionChanges } from "../lineages/acts";
import type { LineageChainLink } from "../lineages/chain";
import { undoneRevisions } from "../part-commands";
import type { BimElement, ElementId } from "../types";
import { sameMergeContent } from "./merge";
import type { ConnectionChanges, ElementAt } from "./merge-types";
import type { BranchRef } from "./types";

/** Where a branch's own revisions start. A branch that moved to a new start reuses its revision numbers. */
export type BranchStart = Pick<BranchRef, "baseRevision" | "parentBranchId">;

/** One branch's line, as far as a merge from the source needs it. */
export interface ReceivingLine {
  /** The newest source revision this line holds from where the two lines split. */
  readonly sharedRevision: number;
  /** Its changesets since then, over its whole line. */
  readonly changes: readonly Changeset[];
}

/** A line work may have come through. */
export interface CarryingLine extends ReceivingLine {
  readonly head: number;
  readonly start: BranchStart;
}

export interface ReceivedThroughInput {
  readonly source: {
    readonly modelId: string;
    readonly start: BranchStart;
    readonly head: number;
    /** The source revision the merge starts from without this (the fork, or the last direct merge), its records, and the source's changesets since. */
    readonly from: number;
    readonly base: ElementAt;
    readonly changes: readonly Changeset[];
    /** Records at the source's head. */
    readonly now: ElementAt;
  };
  readonly target: ReceivingLine & {
    /** Landings up to this target revision are already in the merge's base. */
    readonly after: number;
    /** Records at the target's head. */
    readonly now: ElementAt;
  };
  /** The lines read so far, by model id. Null: that branch can't be read. */
  readonly lines: ReadonlyMap<string, CarryingLine | null>;
}

export interface ReceivedThrough {
  /** The source's version of each record the target proved to have received, newer than the merge's own base. */
  readonly records: ReadonlyMap<ElementId, BimElement | null>;
  /** The source revision each of those was read at. */
  readonly revisions: ReadonlyMap<ElementId, number>;
  /** The same for each connection. */
  readonly connectionRevisions: ReadonlyMap<string, number>;
  /** Those the source hasn't changed since: whatever the target holds now, it already had the source's last word. */
  readonly settled: ReadonlySet<ElementId>;
  /** Connections the source had made and cut by the revisions the target received. */
  readonly connections: ConnectionChanges;
  /** Branches whose lines are needed to go on, by model id. */
  readonly missing: readonly string[];
}

/** No proof of anything. */
export const NOTHING_RECEIVED: ReceivedThrough = { records: new Map(), revisions: new Map(), connectionRevisions: new Map(), settled: new Set(), connections: { added: [], removed: [] }, missing: [] };

/**
 * Whether every revision a branch's chain starts at still names the work it started from. An open branch keeps its
 * parent from being rebased. Once it closes, the parent can be, and then uses its revision numbers again.
 */
export function startStillNamed(chain: readonly LineageChainLink[]): boolean {
  return chain.every(({ lineage: parent }, i) => {
    const child = chain[i - 1]?.lineage;
    return !child || parent.parent === null || child.state === "open";
  });
}

interface Landing {
  readonly changeset: Changeset;
  readonly from: string;
  readonly revision: number;
  /** Recorded by merges from one branch into another, which carry the whole branch. Without it, only the landed records are proven. */
  readonly start: BranchStart | undefined;
  readonly records: ReadonlyMap<ElementId, BimElement | null>;
  /** Connections it made (true) or cut (false). */
  readonly connections: ReadonlyMap<string, boolean>;
}

/** The newest proven source revision, for each record and connection. */
interface Proven {
  readonly records: Map<ElementId, number>;
  readonly connections: Map<string, number>;
}

const nothingProven = (): Proven => ({ records: new Map(), connections: new Map() });

function touchedIn(changes: readonly Changeset[]): { readonly records: Set<ElementId>; readonly connections: Set<string> } {
  const records = new Set<ElementId>();
  const connections = new Set<string>();
  for (const cs of changes) {
    for (const el of cs.elements) records.add(el.id);
    for (const id of cs.removedIds ?? []) records.add(id);
    for (const c of [...(cs.addedConnections ?? []), ...(cs.removedConnections ?? [])]) connections.add(c.id);
  }
  return { records, connections };
}

function sameStart(a: BranchStart, b: BranchStart): boolean {
  return a.baseRevision === b.baseRevision && a.parentBranchId === b.parentBranchId;
}

function byRevision(changes: readonly Changeset[]): readonly Changeset[] {
  return [...changes].sort((a, b) => a.revision - b.revision);
}

/** When the newest of the changesets up to a revision was saved, or null when one doesn't say. */
function savedBy(changes: readonly Changeset[]): (revision: number) => number | null {
  const upTo: { readonly revision: number; readonly at: number }[] = [];
  for (const cs of byRevision(changes)) upTo.push({ revision: cs.revision, at: Math.max(upTo.at(-1)?.at ?? Number.NEGATIVE_INFINITY, Date.parse(cs.committedAt)) });
  return (revision) => {
    const at = upTo.findLast((v) => v.revision <= revision)?.at ?? Number.NEGATIVE_INFINITY;
    return Number.isNaN(at) ? null : at;
  };
}

/** What a line's standing undos took back of the work from before it split off at `shared`. */
function tookBack(changes: readonly Changeset[], shared: number, upTo: number): ReturnType<typeof touchedIn> {
  const reached = changes.filter((cs) => cs.revision <= upTo);
  const undone = undoneRevisions(reached);
  return touchedIn(reached.filter((cs) => cs.command.type === "undo" && cs.command.revision <= shared && !undone.has(cs.revision)));
}

/** Every version of the given records and connections on one line, oldest first. */
function versionsOn(changes: readonly Changeset[], ids: ReadonlySet<ElementId>, connectionIds: ReadonlySet<string>) {
  const records = new Map<ElementId, { readonly revision: number; readonly record: BimElement | null }[]>();
  const connections = new Map<string, { readonly revision: number; readonly held: boolean }[]>();
  const push = <K, V>(map: Map<K, V[]>, key: K, value: V) => {
    const list = map.get(key);
    if (list) list.push(value);
    else map.set(key, [value]);
  };
  for (const { revision, elements, removedIds, addedConnections, removedConnections } of byRevision(changes)) {
    for (const id of removedIds ?? []) if (ids.has(id)) push(records, id, { revision, record: null });
    for (const el of elements) if (ids.has(el.id)) push(records, el.id, { revision, record: el });
    for (const c of removedConnections ?? []) if (connectionIds.has(c.id)) push(connections, c.id, { revision, held: false });
    for (const c of addedConnections ?? []) if (connectionIds.has(c.id)) push(connections, c.id, { revision, held: true });
  }
  return {
    /** Undefined: this line didn't change it up to then. */
    record: (id: ElementId, revision: number) => records.get(id)?.findLast((v) => v.revision <= revision)?.record,
    /** The last revision that changed it. */
    changedAt: (id: ElementId) => records.get(id)?.at(-1)?.revision ?? 0,
    held: (id: string, revision: number) => connections.get(id)?.findLast((v) => v.revision <= revision)?.held,
  };
}

/** Reads what the target already received from the source through other branches. Nothing to correct: empty, and nothing is missing. */
export function receivedThrough(input: ReceivedThroughInput): ReceivedThrough {
  const { source, target } = input;
  const arrivals = target.changes.filter((cs) => cs.revision > target.after && cs.command.type === "merge_branch_part");
  if (arrivals.length === 0 || source.changes.length === 0) return NOTHING_RECEIVED;
  // Only what the source changed, a landing brought to the target and the two hold differently can be misread.
  const onSource = touchedIn(source.changes);
  const landed = touchedIn(arrivals);
  const ids = new Set([...onSource.records].filter((id) => landed.records.has(id) && !sameMergeContent(source.now(id), target.now(id))));
  const bothTouched = new Set([...onSource.connections].filter((id) => landed.connections.has(id)));
  const heldOn = (changes: readonly Changeset[]) => versionsOn(changes, new Set(), bothTouched);
  const [onTheSource, onTheTarget] = bothTouched.size > 0 ? [heldOn(source.changes), heldOn(target.changes)] : [null, null];
  const connectionIds = new Set([...bothTouched].filter((id) => onTheSource?.held(id, Number.POSITIVE_INFINITY) !== onTheTarget?.held(id, Number.POSITIVE_INFINITY)));
  if (ids.size === 0 && connectionIds.size === 0) return NOTHING_RECEIVED;

  /** The landings on one line, oldest first, of each branch that brought it something in question. */
  const landingsOn = (changes: readonly Changeset[]): ReadonlyMap<string, readonly Landing[]> => {
    const all = new Map<string, Landing[]>();
    const brought = new Set<string>();
    for (const cs of byRevision(changes)) {
      const { command } = cs;
      if (command.type !== "merge_branch_part" || command.sourceRevision === undefined) continue;
      const records = new Map<ElementId, BimElement | null>();
      for (const id of cs.removedIds ?? []) if (ids.has(id)) records.set(id, null);
      for (const el of cs.elements) if (ids.has(el.id)) records.set(el.id, el);
      const connections = new Map<string, boolean>();
      for (const c of cs.removedConnections ?? []) if (connectionIds.has(c.id)) connections.set(c.id, false);
      for (const c of cs.addedConnections ?? []) if (connectionIds.has(c.id)) connections.set(c.id, true);
      const from = command.branchModelId;
      if (records.size > 0 || connections.size > 0 || from === source.modelId) brought.add(from);
      const landing: Landing = { changeset: cs, from, revision: command.sourceRevision, start: command.sourceFork, records, connections };
      const list = all.get(from);
      if (list) list.push(landing);
      else all.set(from, [landing]);
    }
    return new Map([...all].filter(([from]) => brought.has(from)));
  };

  const sourceVersions = versionsOn(source.changes, ids, connectionIds);
  const sourceSaved = savedBy(source.changes);
  const read = new Map<string, { readonly landings: ReturnType<typeof landingsOn>; readonly versions: ReturnType<typeof versionsOn>; readonly saved: ReturnType<typeof savedBy> }>();
  const lineOf = (modelId: string, line: CarryingLine) => {
    const known = read.get(modelId);
    if (known) return known;
    const held = { landings: landingsOn(line.changes), versions: versionsOn(line.changes, ids, connectionIds), saved: savedBy(line.changes) };
    read.set(modelId, held);
    return held;
  };

  /** A landing can't have carried work saved after it: its revision then names something else now. */
  const couldCarry = (landing: Landing, line: CarryingLine | null): boolean => {
    const landedAt = Date.parse(landing.changeset.committedAt);
    const own = line ? lineOf(landing.from, line).saved(landing.revision) : Number.NEGATIVE_INFINITY;
    const shared = sourceSaved(line ? Math.min(landing.revision, line.sharedRevision) : landing.revision);
    return own !== null && shared !== null && own <= landedAt && shared <= landedAt;
  };

  const missing = new Set<string>();
  const memo = new Map<string, Proven>();
  /** What a line had received from the source once the landings up to `upTo` were in. */
  const provenBy = (landings: ReturnType<typeof landingsOn>, changes: readonly Changeset[], upTo: number): Proven => {
    const out = nothingProven();
    const newest = <K>(map: Map<K, number>, key: K, revision: number) => map.set(key, Math.max(map.get(key) ?? revision, revision));
    let undone: ReadonlySet<number> | null = null;
    for (const [from, all] of landings) {
      const reached = all.filter((l) => l.changeset.revision <= upTo);
      if (reached.length === 0) continue;
      undone ??= undoneRevisions(changes.filter((cs) => cs.revision <= upTo));
      const cancelled = undone;
      const direct = from === source.modelId;
      const line = direct ? null : input.lines.get(from);
      if (line === undefined) {
        missing.add(from);
        continue;
      }
      if (!direct && line === null) continue;
      const start = line ? line.start : source.start;
      const standing = reached.filter((l) => !cancelled.has(l.changeset.revision) && couldCarry(l, line));
      // The newest landing of the whole branch replaces what the ones before it brought.
      const whole = standing.findLastIndex((l) => l.start !== undefined && sameStart(l.start, start));
      const own = provenFrom(whole < 0 ? standing : standing.slice(whole), start, line);
      for (const [id, revision] of own.records) newest(out.records, id, revision);
      for (const [id, revision] of own.connections) newest(out.connections, id, revision);
    }
    return out;
  };
  /** What one branch's landings prove, oldest first. `line` null: the source itself. */
  const provenFrom = (landings: readonly Landing[], start: BranchStart, line: CarryingLine | null): Proven => {
    const out = nothingProven();
    const from = landings[0]?.from ?? "";
    const own = line ? lineOf(from, line).versions : null;
    /** What this branch held at a revision: its own changes, else those from before it split from the source. */
    const split = (revision: number) => (line ? Math.min(revision, line.sharedRevision) : revision);
    const recordAt = (id: ElementId, revision: number) => {
      const there = own?.record(id, revision);
      return there === undefined ? sourceVersions.record(id, split(revision)) : there;
    };
    const connectedAt = (id: string, revision: number) => own?.held(id, revision) ?? sourceVersions.held(id, split(revision));
    /** The source revision this branch held at the landing. Undefined: not proven. */
    const heldAt = (revision: number): { readonly record: (id: ElementId) => number | undefined; readonly connection: (id: string) => number | undefined } => {
      if (!line) return { record: () => revision, connection: () => revision };
      const key = `${from}@${revision}`;
      let carried = memo.get(key);
      if (!carried) {
        // Two lines can only name each other in a loop once one was renumbered: the inner one then proves nothing.
        memo.set(key, nothingProven());
        carried = provenBy(lineOf(from, line).landings, line.changes, revision);
        memo.set(key, carried);
      }
      const { records, connections } = carried;
      // A landing from before the two lines split carried only what they shared by then.
      const shared = Math.min(revision, line.sharedRevision);
      const back = tookBack(line.changes, line.sharedRevision, revision);
      return {
        record: (id) => (back.records.has(id) ? records.get(id) : Math.max(records.get(id) ?? shared, shared)),
        connection: (id) => (back.connections.has(id) ? connections.get(id) : Math.max(connections.get(id) ?? shared, shared)),
      };
    };
    /** The newest landing has the last word, also when it proves nothing. */
    const put = <K>(map: Map<K, number>, key: K, revision: number | undefined) => {
      if (revision === undefined) map.delete(key);
      else map.set(key, revision);
    };
    for (const landing of landings) {
      if (landing.start && !sameStart(landing.start, start)) continue;
      // Outside the branch's own revisions now: it was numbered from an earlier start, and names other work.
      if (landing.revision > (line ?? source).head || (!landing.start && landing.revision <= start.baseRevision)) continue;
      const held = heldAt(landing.revision);
      if (landing.start) {
        for (const id of ids) put(out.records, id, held.record(id));
        for (const id of connectionIds) put(out.connections, id, held.connection(id));
        continue;
      }
      for (const [id, record] of landing.records) {
        const there = recordAt(id, landing.revision);
        if (there !== undefined && sameMergeContent(there, record)) put(out.records, id, held.record(id));
      }
      for (const [id, made] of landing.connections) {
        if (connectedAt(id, landing.revision) === made) put(out.connections, id, held.connection(id));
      }
    }
    return out;
  };
  const proven = provenBy(landingsOn(arrivals), target.changes, Number.POSITIVE_INFINITY);

  const records = new Map<ElementId, BimElement | null>();
  const revisions = new Map<ElementId, number>();
  const settled = new Set<ElementId>();
  for (const [id, revision] of proven.records) {
    if (revision <= source.from) continue;
    const then = sourceVersions.record(id, revision);
    records.set(id, then === undefined ? source.base(id) : then);
    revisions.set(id, revision);
    if (revision >= sourceVersions.changedAt(id)) settled.add(id);
  }
  // The connections the source had made and cut by the revision that arrived, one revision at a time.
  const added: ConnectionChanges["added"][number][] = [];
  const removed: ConnectionChanges["removed"][number][] = [];
  const connectionRevisions = new Map([...proven.connections].filter(([, revision]) => revision > source.from));
  for (const revision of new Set(connectionRevisions.values())) {
    const net = netConnectionChanges(source.changes, source.from, revision);
    const arrived = (c: { readonly id: string }) => connectionRevisions.get(c.id) === revision;
    added.push(...net.added.filter(arrived));
    removed.push(...net.removed.filter(arrived));
  }
  return { records, revisions, connectionRevisions, settled, connections: { added, removed }, missing: [...missing] };
}
