/**
 * Reviewed merge reversal primitive (#1488, #787 §3).
 *
 * Computes the exact three-way reverse merge of a specific `merge_branch_part`
 * revision `R` on Main (or a target line) against the current head `H >= R`:
 *
 * - **Base** = state immediately after merge `R` (`afterMerge`)
 * - **Ours** = current head `H` (`currentHead`, keeping all later unrelated work)
 * - **Theirs** = state immediately before merge `R` (`beforeMerge`)
 *
 * Only elements touched by revision `R` and later revisions `(R, H]` are read:
 * never a full-model scan. Uses the exact same `threeWayMerge`,
 * `threeWayMergeSettings`, and `danglingReferenceConflicts` rules as any other
 * merge so preview and review never disagree.
 *
 * Never mutates Main directly: the caller lands the resulting plan on a new
 * open reversal branch forked from `H`, which then goes through the normal
 * branch comparison, affected drawings, checks, and review approval pipeline.
 */
import type { Changeset } from "../changeset";
import { netConnectionChanges } from "../lineages/acts";
import { elementsOfKind } from "../store";
import type { BimElement, Connection, ElementId, ModelSettings, ModelState } from "../types";
import { HISTORY_MAIN_LINEAGE_ID, summarizeChangeset } from "./history-graph";
import { threeWayMerge, threeWayMergeSettings } from "./merge";
import { MODEL_SETTINGS_MERGE_ID, type ConnectionChanges, type ElementAt, type MergeConflict, type MergeSideNames, type MergeWrite } from "./merge-types";
import { parseBranchModelId } from "./types";

/** Refused when the selected revision is not a landed branch merge (`merge_branch_part`). */
export const MERGE_REVERSAL_NOT_A_MERGE_REFUSAL =
  "Only a merged branch revision can be reversed here. Select a merge commit on Main.";

/** Refused when a later edit or earlier reversal already undid everything this merge changed. */
export const MERGE_REVERSAL_ALREADY_REVERSED_REFUSAL =
  "Nothing remains to reverse: this merge's changes are already reversed on Main.";

/** Metadata describing the exact historical merge revision targeted for reversal. */
export interface MergeReversalTarget {
  readonly revision: number;
  /** Source branch id when the merge came from a branch (`<base>~<branch>`), omitted if hidden from caller. */
  readonly sourceBranchId?: string;
  /** Raw `branchModelId` recorded on the merge changeset (redacted to base model id if source branch is hidden). */
  readonly sourceBranchModelId: string;
  readonly sourceRevision?: number;
  readonly label: string;
  readonly actorName: string;
  readonly committedAt: string;
  readonly discipline?: string;
  readonly disciplines?: readonly string[];
}

/** One later revision on Main after the reversed merge that stays intact in the model. */
export interface MergeReversalKeptRevision {
  readonly revision: number;
  readonly actorName: string;
  readonly committedAt: string;
  readonly summary: string;
  readonly elementCount: number;
  readonly changedIds: readonly ElementId[];
}

/** Result of planning a three-way reversal of merge revision `R` against Main head `H`. */
export interface MergeReversalPlan {
  readonly target: MergeReversalTarget;
  readonly mainHead: number;
  readonly writes: readonly MergeWrite[];
  /** Elements restored that the merge had deleted. */
  readonly creates: readonly ElementId[];
  /** Elements reverted to their pre-merge values (or field-level merged with disjoint later edits). */
  readonly edits: readonly ElementId[];
  /** Elements removed that the merge had added. */
  readonly deletes: readonly ElementId[];
  /** Elements whose disjoint later edits auto-merged cleanly with the reversal. */
  readonly autoMergedIds: readonly ElementId[];
  readonly addConnections: readonly Connection[];
  readonly removeConnections: readonly Connection[];
  /** Merged model settings to write, or null when model settings do not change. */
  readonly settings: ModelSettings | null;
  readonly changedSettingsKeys: readonly string[];
  readonly conflicts: readonly MergeConflict[];
  /** Count of elements/settings from the merge that Main already holds in pre-merge state. */
  readonly alreadyReversedCount: number;
  /** Later revisions on Main after the reversed merge that remain intact. */
  readonly keptLaterRevisions: readonly MergeReversalKeptRevision[];
}

export interface PlanMergeReversalInput {
  /** The exact `merge_branch_part` changeset at revision `R` on Main. */
  readonly mergeChangeset: Changeset;
  /** All changesets on Main strictly after `R` through `currentHeadRevision` (`(R, H]`). */
  readonly laterChangesets: readonly Changeset[];
  /** Current Main head revision `H` (`H >= R`). */
  readonly currentHeadRevision: number;
  /** Element records immediately before merge `R` (`R - 1`). */
  readonly beforeMerge: ElementAt;
  /** Element records immediately after merge `R` (`R`). */
  readonly afterMerge: ElementAt;
  /** Element records on Main now (`H`). */
  readonly currentHead: ElementAt;
  /** Optional current Main model state, for duplicate document checks when restoring deleted views/viewports. */
  readonly currentModel?: ModelState;
  /** Optional model settings at `R - 1`, `R`, and `H`. */
  readonly settings?: {
    readonly beforeMerge: ModelSettings;
    readonly afterMerge: ModelSettings;
    readonly currentHead: ModelSettings;
  };
  /** Optional set of source branch ids readable by the caller (prevents leaking restricted branch names/ids). */
  readonly readableSources?: ReadonlySet<string>;
}

function isLive(el: BimElement | null | undefined): el is BimElement {
  return el !== null && el !== undefined && !("deleted" in el && el.deleted === true);
}

function touchedIdsOf(changesets: readonly Changeset[]): ElementId[] {
  const ids = new Set<ElementId>();
  for (const cs of changesets) {
    for (const el of cs.elements) ids.add(el.id);
    for (const id of cs.removedIds ?? []) ids.add(id);
  }
  return [...ids];
}

/** Extract `MergeReversalTarget` from a `merge_branch_part` changeset, or `null` if it is not a branch merge. */
export function mergeReversalTargetOf(
  cs: Changeset,
  readableSources?: ReadonlySet<string>,
): MergeReversalTarget | null {
  if (cs.command.type !== "merge_branch_part") return null;
  const parsed = parseBranchModelId(cs.command.branchModelId);
  const rawBranchId = parsed?.branchId;
  const hidden = Boolean(readableSources && (!rawBranchId || !readableSources.has(rawBranchId)));
  const label = hidden ? "Merged changes" : cs.command.label.trim() || "Merged changes";
  return {
    revision: Number(cs.revision),
    ...(rawBranchId && !hidden ? { sourceBranchId: rawBranchId } : {}),
    sourceBranchModelId: hidden ? (parsed?.baseModelId ?? cs.command.branchModelId) : cs.command.branchModelId,
    ...(!hidden && cs.command.sourceRevision !== undefined ? { sourceRevision: cs.command.sourceRevision } : {}),
    label,
    actorName: cs.actor.name || cs.actor.id || "Unknown",
    committedAt: cs.committedAt,
    ...(cs.command.discipline ? { discipline: cs.command.discipline } : {}),
    ...(cs.command.disciplines && cs.command.disciplines.length > 1 ? { disciplines: cs.command.disciplines } : {}),
  };
}

/**
 * Pure three-way reversal plan for a specific historical merge revision `R` on Main.
 * Throws an `Error` if `mergeChangeset` is not a `merge_branch_part` changeset.
 */
export function planMergeReversal(input: PlanMergeReversalInput): MergeReversalPlan {
  const target = mergeReversalTargetOf(input.mergeChangeset, input.readableSources);
  if (!target) {
    throw new Error(MERGE_REVERSAL_NOT_A_MERGE_REFUSAL);
  }
  const rev = target.revision;
  const changedByMerge = touchedIdsOf([input.mergeChangeset]);
  const changedAfterMerge = touchedIdsOf(input.laterChangesets);
  const changedAfterSet = new Set<ElementId>(changedAfterMerge);

  // Invert the merge's net connection changes: what it added is removed, what it removed is restored.
  const mergeNetConns = netConnectionChanges([input.mergeChangeset], rev - 1, rev);
  const reversalConnections: ConnectionChanges = {
    added: mergeNetConns.removed,
    removed: mergeNetConns.added,
  };
  const laterConnections = netConnectionChanges(input.laterChangesets, rev, input.currentHeadRevision);

  // Collect unchanged document records when restoring a deleted view/viewport/drawing_item so duplicate checks run.
  const docs: BimElement[] = [];
  if (
    input.currentModel &&
    changedByMerge.some((id) => {
      const el = input.beforeMerge(id);
      return el?.kind === "view" || el?.kind === "viewport" || el?.kind === "drawing_item";
    })
  ) {
    const touched = new Set<ElementId>([...changedByMerge, ...changedAfterMerge]);
    for (const el of elementsOfKind(input.currentModel.elements, "view", "viewport", "drawing_item")) {
      if (!touched.has(el.id)) docs.push(el);
    }
    for (const id of touched) {
      const el = input.currentHead(id);
      if (el && (el.kind === "view" || el.kind === "viewport" || el.kind === "drawing_item")) docs.push(el);
    }
  }

  const sides: MergeSideNames = {
    receiving: "Main",
    incoming: `reversing merge Rev ${rev}`,
  };

  // Three-way reverse merge: base = after merge (R), ours = current Main (H), theirs = before merge (R-1).
  const merged = threeWayMerge(
    input.afterMerge,
    input.currentHead,
    input.beforeMerge,
    changedByMerge,
    changedAfterSet,
    { branch: reversalConnections, main: laterConnections },
    docs.length > 0 ? docs : undefined,
    sides,
  );

  const settingsMerged = input.settings
    ? threeWayMergeSettings(input.settings.afterMerge, input.settings.currentHead, input.settings.beforeMerge)
    : { nextSettings: null, changedKeys: [] as readonly string[], autoMergedKeys: [] as readonly string[], alreadyOnMainKeys: [] as readonly string[], conflict: null };

  const conflicts: readonly MergeConflict[] = settingsMerged.conflict
    ? [...merged.conflicts, settingsMerged.conflict]
    : merged.conflicts;

  const creates: ElementId[] = [];
  const edits: ElementId[] = [];
  const deletes: ElementId[] = [];
  for (const w of merged.writes) {
    const nowLive = isLive(input.currentHead(w.elementId));
    const nextLive = isLive(w.record);
    if (!nowLive && nextLive) creates.push(w.elementId);
    else if (nowLive && !nextLive) deletes.push(w.elementId);
    else if (nowLive && nextLive) edits.push(w.elementId);
  }

  const sortedLater = [...input.laterChangesets].sort((a, b) => Number(a.revision) - Number(b.revision));
  const keptLaterRevisions: MergeReversalKeptRevision[] = sortedLater.map((cs) => {
    const summarized = summarizeChangeset(cs, HISTORY_MAIN_LINEAGE_ID, input.readableSources);
    return {
      revision: summarized.revision,
      actorName: summarized.actorName,
      committedAt: summarized.committedAt,
      summary: summarized.summary,
      elementCount: summarized.elementCount,
      changedIds: summarized.changedIds as readonly ElementId[],
    };
  });

  return {
    target,
    mainHead: input.currentHeadRevision,
    writes: merged.writes,
    creates,
    edits,
    deletes,
    autoMergedIds: merged.autoMerged ?? [],
    addConnections: merged.addConnections,
    removeConnections: merged.removeConnections,
    settings: settingsMerged.nextSettings,
    changedSettingsKeys: settingsMerged.changedKeys,
    conflicts,
    alreadyReversedCount: merged.alreadyOnMain.length + settingsMerged.alreadyOnMainKeys.length,
    keptLaterRevisions,
  };
}

/** True when a reversal plan actually changes at least one element, connection, or setting. */
export function mergeReversalHasWrites(
  plan: Pick<MergeReversalPlan, "writes" | "addConnections" | "removeConnections" | "settings">,
): boolean {
  return plan.writes.length > 0 || plan.addConnections.length > 0 || plan.removeConnections.length > 0 || plan.settings !== null;
}

/** Default branch name for a proposed merge reversal, bounded to 80 characters. */
export function defaultReversalBranchName(
  target: Pick<MergeReversalTarget, "revision" | "label">,
  sourceBranchName?: string,
): string {
  const hint = sourceBranchName?.trim() || target.label.trim();
  const base = hint ? `Reverse merge r${target.revision} (${hint})` : `Reverse merge r${target.revision}`;
  return base.slice(0, 80).trim();
}

/** Short human-readable counts of what a merge reversal would change on Main. */
export function mergeReversalChangeCounts(
  plan: Pick<MergeReversalPlan, "creates" | "edits" | "deletes" | "addConnections" | "removeConnections" | "changedSettingsKeys">,
): string {
  const bits: string[] = [];
  if (plan.deletes.length > 0) bits.push(`${plan.deletes.length} removed`);
  if (plan.edits.length > 0) bits.push(`${plan.edits.length} reverted`);
  if (plan.creates.length > 0) bits.push(`${plan.creates.length} restored`);
  const connChanges = plan.addConnections.length + plan.removeConnections.length;
  if (connChanges > 0) bits.push(`${connChanges} connection${connChanges === 1 ? "" : "s"}`);
  if (plan.changedSettingsKeys.length > 0) bits.push(`settings (${plan.changedSettingsKeys.join(", ")})`);
  return bits.length > 0 ? bits.join(", ") : "no changes";
}

/** Clear refusal wording when later work on Main conflicts with reversing merge revision `targetRevision`. */
export function mergeReversalConflictWords(conflicts: readonly MergeConflict[], targetRevision: number): string {
  const ids = [...new Set(conflicts.map((c) => (c.elementId === MODEL_SETTINGS_MERGE_ID ? "model settings" : c.elementId)))];
  const listed = ids.slice(0, 5).join(", ") + (ids.length > 5 ? `, and ${ids.length - 5} more` : "");
  return `Reversing merge Rev ${targetRevision} conflicts with later changes on Main (${listed}). Resolve or reconcile the conflicting later changes on a branch before requesting fresh review.`;
}
