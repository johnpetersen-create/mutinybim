import type { Changeset } from "../changeset";
import type { BimElement, ElementId, ModelSettings } from "../types";
import { resolveThreeWayMerge, sameMergeContent, threeWayMerge, threeWayMergeSettings } from "./merge";
import { MODEL_SETTINGS_MERGE_ID, type ConnectionChanges, type ElementAt, type MergeConflict, type MergeResolution, type MergeSideNames, type MergeWrite } from "./merge-types";
import type { Connection } from "../types";

/**
 * Branch-to-branch merges (#1339): one hosted branch's changes land on
 * another branch as one revision, with the same field-level three-way merge
 * a merge into Main uses. Main is never a target here: Main only changes
 * through the reviewed merge (`proposeMerge`, #850; ground rules in #787).
 *
 * The merge base is where the two branches last agreed:
 * - the source's head at the last merge from source into target, when the
 *   target's history since their common ancestor records one; else
 * - their common ancestor (the fork point), from the copies' parent pins.
 *
 * The merge record is the landing changeset itself (`merge_branch_part`
 * with `sourceRevision`), so the next merge between the two reads it from
 * the target's own history and only carries the source's newer changes.
 */

/** Said when a branch-to-branch merge names Main as its target. */
export const MERGE_INTO_MAIN_REFUSED =
  "Main only changes through a reviewed merge. Use branches.proposeMerge(ctx) from the branch to send its work to Main for review.";

/** A recorded branch-to-branch merge: the source's head it carried and the target revision it landed as. */
export interface MergeIntoRecord {
  readonly sourceModelId: string;
  readonly sourceRevision: number;
  readonly targetRevision: number;
}

/** The merge record a landing changeset carries, or null when it isn't a branch-to-branch landing. */
export function mergeIntoRecordOf(cs: Changeset): MergeIntoRecord | null {
  const cmd = cs.command as { readonly type?: unknown; readonly branchModelId?: unknown; readonly sourceRevision?: unknown };
  if (cmd.type !== "merge_branch_part" || typeof cmd.branchModelId !== "string") return null;
  if (typeof cmd.sourceRevision !== "number" || !Number.isInteger(cmd.sourceRevision) || cmd.sourceRevision < 0) return null;
  return { sourceModelId: cmd.branchModelId, sourceRevision: cmd.sourceRevision, targetRevision: Number(cs.revision) };
}

/** The newest merge from `sourceModelId` recorded in `targetChanges` (any order), or null. */
export function lastMergeInto(targetChanges: readonly Changeset[], sourceModelId: string): MergeIntoRecord | null {
  let last: MergeIntoRecord | null = null;
  for (const cs of targetChanges) {
    const rec = mergeIntoRecordOf(cs);
    if (rec && rec.sourceModelId === sourceModelId && (!last || rec.targetRevision > last.targetRevision)) last = rec;
  }
  return last;
}

/** Where a branch-to-branch merge starts from. */
export interface MergeIntoBase {
  /** `fork`: the two branches' common ancestor; `last_merge`: the source's head at the last merge into this target. */
  readonly kind: "fork" | "last_merge";
  /** The revision on the source's line the base is read at. */
  readonly sourceRevision: number;
  /** Target changes after this revision count as the target's side. */
  readonly targetFrom: number;
}

/**
 * The base of a merge from source into target. `ancestorRevision` is their
 * common ancestor's revision (the same revision names the same state on both
 * lines). A recorded merge older than that ancestor (the source was rebased
 * since) no longer names a state on the source's line, so the fork is used.
 */
export function mergeIntoBase(ancestorRevision: number, last: MergeIntoRecord | null): MergeIntoBase {
  if (last && last.targetRevision > ancestorRevision && last.sourceRevision >= ancestorRevision) {
    return { kind: "last_merge", sourceRevision: last.sourceRevision, targetFrom: last.targetRevision };
  }
  return { kind: "fork", sourceRevision: ancestorRevision, targetFrom: ancestorRevision };
}

export interface BranchMergeIntoInput {
  /** Records at the merge base. */
  readonly base: ElementAt;
  /** Records on the target now ("ours"). */
  readonly target: ElementAt;
  /** Records on the source now ("theirs"). */
  readonly source: ElementAt;
  /** Ids the source changed since the base. */
  readonly changedOnSource: readonly ElementId[];
  /** Ids the target changed since the base (or since the last merge). */
  readonly changedOnTarget: readonly ElementId[];
  readonly connections?: { readonly source: ConnectionChanges; readonly target: ConnectionChanges };
  /** The target's schedules, viewports and tables, so a new source document can't duplicate one. */
  readonly targetDocuments?: Iterable<BimElement>;
  /** `ours` = target, `theirs` = source, `custom` = `value`. */
  readonly resolutions?: readonly MergeResolution[];
  readonly settings?: { readonly base: ModelSettings; readonly target: ModelSettings; readonly source: ModelSettings };
  /**
   * How conflict words name the two branches (`receiving` = target, `incoming` = source), e.g. `"Unified set"`.
   * Absent: `"the target branch"` and `"the source branch"`. Never "Main": Main is never a target here.
   */
  readonly sides?: MergeSideNames;
}

/** Conflict words' names when a caller gives none. */
const UNNAMED_SIDES: MergeSideNames = { receiving: "the target branch", incoming: "the source branch" };

/** What a merge from source into target would land, and what stops it. */
export interface BranchMergeIntoPlan {
  readonly writes: readonly MergeWrite[];
  readonly addConnections: readonly Connection[];
  readonly removeConnections: readonly Connection[];
  /** Merged model settings to write, or null when they don't change. */
  readonly settings: ModelSettings | null;
  /** Ids new on the target. */
  readonly creates: readonly ElementId[];
  /** Ids the target has that change. */
  readonly edits: readonly ElementId[];
  /** Ids removed from the target. */
  readonly deletes: readonly ElementId[];
  readonly autoMergedIds: readonly ElementId[];
  readonly conflicts: readonly MergeConflict[];
}

function isLive(el: BimElement | null): el is BimElement {
  return el !== null && !("deleted" in el && el.deleted === true);
}

/**
 * Plans a merge from source into target. The target's side is what it
 * changed since the base, plus any record the source changed that the target
 * holds differently from the base (a target edit from before the last merge
 * the source never had): that is a real overlap, never a silent overwrite.
 */
export function planBranchMergeInto(input: BranchMergeIntoInput): BranchMergeIntoPlan {
  const onTarget = new Set<ElementId>(input.changedOnTarget);
  for (const id of input.changedOnSource) {
    if (!onTarget.has(id) && !sameMergeContent(input.target(id), input.base(id))) onTarget.add(id);
  }
  const connections = input.connections ? { branch: input.connections.source, main: input.connections.target } : undefined;
  const resolutions = input.resolutions ?? [];
  const sides = input.sides ?? UNNAMED_SIDES;
  const merged = resolutions.length > 0
    ? resolveThreeWayMerge(input.base, input.target, input.source, input.changedOnSource, onTarget, resolutions, connections, input.targetDocuments, sides)
    : threeWayMerge(input.base, input.target, input.source, input.changedOnSource, onTarget, connections, input.targetDocuments, sides);
  const settings = input.settings ? threeWayMergeSettings(input.settings.base, input.settings.target, input.settings.source, resolutions, sides) : null;
  const creates: ElementId[] = [];
  const edits: ElementId[] = [];
  const deletes: ElementId[] = [];
  for (const w of merged.writes) {
    const before = input.target(w.elementId);
    if (w.record === null || !isLive(w.record)) {
      if (isLive(before)) deletes.push(w.elementId);
    } else if (!isLive(before)) creates.push(w.elementId);
    else edits.push(w.elementId);
  }
  return {
    writes: merged.writes,
    addConnections: merged.addConnections,
    removeConnections: merged.removeConnections,
    settings: settings?.nextSettings ?? null,
    creates,
    edits,
    deletes,
    autoMergedIds: [...(merged.autoMerged ?? []), ...(settings && settings.autoMergedKeys.length > 0 ? [MODEL_SETTINGS_MERGE_ID] : [])],
    conflicts: [...merged.conflicts, ...(settings?.conflict ? [settings.conflict] : [])],
  };
}

/** Whether a plan lands anything. */
export function mergeIntoPlanHasWrites(plan: BranchMergeIntoPlan): boolean {
  return plan.writes.length > 0 || plan.addConnections.length > 0 || plan.removeConnections.length > 0 || plan.settings !== null;
}
