import { NOTHING_RECEIVED, receivedThrough, startStillNamed, type BranchStart, type CarryingLine, type ReceivedThrough, type ReceivedThroughInput } from "@permitzip/bim-kernel";
import { commonAncestor, lineageChain, lineageLookup, lineageModelId } from "@permitzip/bim-kernel/lineages";
import type { LineageRow } from "../lineages/rights";
import type { HistoryReader } from "./history";

/**
 * Reading what a merge's target already has of the source through other
 * branches (`receivedThrough` in the kernel decides what counts). Merges
 * between branches, merges into Main and updates from Main share it.
 */

/** A branch that merged into the target, or into Main before the target started: work of the source may have come through it. */
export interface CarryingBranch {
  /** Where its revisions start now. */
  readonly start: BranchStart;
  /** The newest source revision its line holds from where the two split. */
  readonly sharedRevision: number;
  readonly history: HistoryReader;
}

/** How many branches' histories one merge follows to find where the target's records came from. */
export const MAX_CARRYING_BRANCHES = 8;

/** The two sides of a merge, as `receivedThrough` reads them. */
export type ReceivingSides = Pick<ReceivedThroughInput, "source" | "target">;

export interface ReceivedByTarget {
  readonly received: ReceivedThrough;
  /** Following where the target's records came from stopped at `MAX_CARRYING_BRANCHES`. */
  readonly cutShort: boolean;
}

const NOTHING: ReceivedByTarget = { received: NOTHING_RECEIVED, cutShort: false };

/** What the target already received from the source through other branches. Reads each branch's history once, and none when no record needs it. */
export async function receivedByTarget(sides: ReceivingSides, carrying: (modelId: string) => Promise<CarryingBranch | null>): Promise<ReceivedByTarget> {
  const lines = new Map<string, CarryingLine | null>();
  let followed = 0;
  let cutShort = false;
  for (;;) {
    const received = receivedThrough({ ...sides, lines });
    if (received.missing.length === 0) return { received, cutShort };
    for (const modelId of received.missing) {
      if (followed === MAX_CARRYING_BRANCHES) cutShort = true;
      const branch = cutShort ? null : await carrying(modelId);
      if (!branch) {
        lines.set(modelId, null);
        continue;
      }
      followed++;
      const { start, sharedRevision, history } = branch;
      const head = await history.headRevision();
      lines.set(modelId, { start, head, sharedRevision, changes: await history.changesBetween(sharedRevision, head) });
    }
  }
}

/** Where a branch's revision numbers start, as the rows had it. A rebase renumbers the branch, so its merges and base would name other work. */
export const startIn = (rows: readonly LineageRow[], id: string): string | undefined => {
  const parent = rows.find((r) => r.lineage.id === id)?.lineage.parent;
  return parent ? `${parent.lineageId}@${parent.revision}` : undefined;
};

/** The start a merge from this branch records: its parent is named unless that is Main. */
function recordedStart(rows: readonly LineageRow[], id: string): BranchStart | null {
  const parent = rows.find((r) => r.lineage.id === id)?.lineage.parent;
  if (!parent) return null;
  const nested = rows.some((r) => r.lineage.id === parent.lineageId && r.lineage.parent !== null);
  return { baseRevision: parent.revision, ...(nested ? { parentBranchId: parent.lineageId } : {}) };
}

/** Where every branch on a line starts, nearest first. A closed branch keeps its own start when the one it came from is rebased. */
export const lineStartIn = (rows: readonly LineageRow[], id: string): string => {
  const starts: string[] = [];
  for (let at: string | undefined = id; at !== undefined && starts.length < rows.length;) {
    const start = startIn(rows, at);
    if (start === undefined) break;
    starts.push(start);
    at = rows.find((r) => r.lineage.id === at)?.lineage.parent?.lineageId;
  }
  return starts.join(" ");
};

export interface CarryingHost {
  readonly baseModelId: string;
  /** A copy's line, by lineage id. */
  readonly line: (id: string) => Promise<{ readonly history: HistoryReader }>;
  /** Resolves once the copy's work in hand is decided, a rebase included. */
  readonly decided: (id: string) => Promise<unknown>;
}

/** Reads the carrying branches for a merge from `sourceId`. `followed` fills with the ids of those read. */
export function carryingBranches(host: CarryingHost, rows: readonly LineageRow[], sourceId: string): { readonly named: (id: string) => boolean; readonly followed: readonly string[]; readonly carrying: (modelId: string) => Promise<CarryingBranch | null> } {
  const lookup = lineageLookup(rows.map((r) => r.lineage));
  const named = (id: string) => startStillNamed(lineageChain(lookup, id));
  const followed: string[] = [];
  return {
    named,
    followed,
    carrying: async (modelId) => {
      const row = rows.find((r) => lineageModelId(host.baseModelId, r.lineage) === modelId);
      const start = row && recordedStart(rows, row.lineage.id);
      if (!start || !named(row.lineage.id)) return null;
      const { id } = row.lineage;
      await host.decided(id);
      const { history } = await host.line(id);
      followed.push(id);
      return {
        start,
        sharedRevision: commonAncestor(lookup, sourceId, id).revision,
        history,
      };
    },
  };
}

/** Reads what the target already has of a branch's work through others. Unsure of anything: nothing is proven. */
export type ReceivedReader = (sides: ReceivingSides) => Promise<ReceivedByTarget>;

/** How long to wait for a carrying branch that is busy. Two branches updating at once can each wait for the other. */
const BUSY_WAIT_MS = 2_000;

class BranchBusy extends Error {}

async function within(ms: number, work: Promise<unknown>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([work, new Promise((_, reject) => { timer = setTimeout(() => reject(new BranchBusy("The branch is busy")), ms); })]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The reader for a branch merging into, or updating from, the line it came
 * from. It asks for the model's branches only when a record came through
 * another one, and proves nothing when a line moved while it was read.
 */
export function receivedReader(host: CarryingHost & { readonly rows: () => Promise<readonly LineageRow[]> }, sourceId: string, targetId: () => string): ReceivedReader {
  return async (sides) => {
    // The branch's own landings are `sinceLandings`' to read.
    if (receivedThrough({ ...sides, lines: new Map() }).missing.length === 0) return NOTHING;
    const target = targetId();
    const rows = await host.rows();
    const settled = (id: string) => within(BUSY_WAIT_MS, host.decided(id));
    const { named, followed, carrying } = carryingBranches({ ...host, decided: settled }, rows, sourceId);
    // A branch's own reference doesn't name the branch it started from. The rows do, as its landings did.
    const start = recordedStart(rows, sourceId);
    if (!named(sourceId) || !named(target) || start?.baseRevision !== sides.source.start.baseRevision) return NOTHING;
    try {
      const out = await receivedByTarget({ ...sides, source: { ...sides.source, start } }, carrying);
      await Promise.all(followed.map(settled));
      const now = await host.rows();
      return [sourceId, target, ...followed].every((id) => lineStartIn(now, id) === lineStartIn(rows, id)) ? out : NOTHING;
    } catch (err) {
      if (err instanceof BranchBusy) return NOTHING;
      throw err;
    }
  };
}
