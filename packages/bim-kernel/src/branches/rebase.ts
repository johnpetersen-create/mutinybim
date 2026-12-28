/**
 * Kernel command/proposal rebase engine.
 *
 * When a proposal or branch command batch was authored against an earlier
 * revision (`baseModel`) and the target head (`headModel`) has since moved,
 * `rebaseCommands`:
 *   1. Always preserves `originalAfter` and `originalDiff` (`baseModel -> baseAfter`)
 *      so reviewers and agents NEVER lose visibility into what was originally proposed.
 *   2. Replays the command stream onto `headModel`, automatically:
 *      - refreshing `edit_text_note.expectedContent` when the command uses targeted
 *        patch ops (`replace`, `appendParagraphs`, `insertParagraphs`, `removeParagraphs`)
 *        and the target note still matches cleanly on `headModel`;
 *      - applying optional `overrideDeterminationIds` when a reviewer or agent
 *        explicitly acknowledges a newer governing provenance determination.
 *   3. Returns structured `RebaseConflict[]` with field-level `base / ours / theirs`
 *      diffs and `blockingDeterminationIds` so both UI reviewers and AI agents can
 *      inspect and resolve conflicts deterministically.
 */
import { noteContentFingerprint } from "../annotation/text-note-commands";
import { executeCommand, type Command } from "../commands";
import { compareModels, type ModelDiffSummary } from "../graph/model-diff";
import { withUpgradePolicy, type UpgradePolicy } from "../schema-version/registry";
import { elementsOfKind } from "../store";
import type { BimElement, ElementId, ModelState } from "../types";
import { findDuplicateOrOverlappingViewport, findDuplicateScheduleView, mixedScheduleConflicts, threeWayMerge } from "./merge";
import type { MergeFieldConflict } from "./merge-types";

export interface RebaseConflict {
  readonly stepIndex: number;
  readonly commandType: string;
  readonly code: string;
  readonly message: string;
  readonly elementIds: readonly string[];
  /** Active provenance determinations blocking this step (resolvable via `overrideDeterminationIds`). */
  readonly blockingDeterminationIds: readonly string[];
  /** True when explicitly acknowledging `blockingDeterminationIds` lets this step rebase cleanly. */
  readonly canResolveWithOverride: boolean;
  /** Structured `base / ours / theirs` field conflicts when head and proposal edited overlapping fields. */
  readonly fieldConflicts: readonly MergeFieldConflict[];
}

export interface RebaseCommandsOptions {
  /** Determination IDs explicitly acknowledged by the reviewer or agent during rebase. */
  readonly overrideDeterminationIds?: readonly string[];
  /** When true (default), auto-refresh `edit_text_note.expectedContent` for targeted patch edits. */
  readonly autoRefreshTargetedNotes?: boolean;
  /** Optional peer-read policy for gated schema features during replay (preserves ambient policy when omitted). */
  readonly upgradePolicy?: UpgradePolicy;
}

export interface RebaseCommandsResult {
  /**
   * - `"clean"`: `baseModel.revision === headModel.revision` and all commands replay cleanly.
   * - `"rebased"`: `headModel` moved ahead of `baseModel`, and all commands rebased cleanly onto `headModel`.
   * - `"conflict"`: one or more commands conflicted with `headModel`; `originalAfter` / `originalDiff` are still preserved.
   */
  readonly status: "clean" | "rebased" | "conflict";
  readonly baseRevision: number;
  readonly headRevision: number;
  /** Original result of replaying `commands` onto `baseModel` (null only if commands fail even on `baseModel`). */
  readonly originalAfter: ModelState | null;
  readonly originalDiff: ModelDiffSummary | null;
  /** Rebased result of replaying `rebasedCommands` onto `headModel` (null when `status === "conflict"`). */
  readonly rebasedAfter: ModelState | null;
  readonly rebasedDiff: ModelDiffSummary | null;
  /** The exact rebased command list (with refreshed note fingerprints / overrides attached). */
  readonly rebasedCommands: readonly Command[];
  readonly conflicts: readonly RebaseConflict[];
  /** True when every conflict can be resolved by passing `overrideDeterminationIds`. */
  readonly canAutoRebaseWithOverrides: boolean;
  /** Deduplicated union of all `blockingDeterminationIds` across `conflicts`. */
  readonly allBlockingDeterminationIds: readonly string[];
}

function isTargetedNoteEdit(cmd: Command): boolean {
  if (cmd.type !== "edit_text_note") return false;
  const rec = cmd as Record<string, unknown>;
  return (
    (Array.isArray(rec.replace) && rec.replace.length > 0) ||
    (Array.isArray(rec.appendParagraphs) && rec.appendParagraphs.length > 0) ||
    (Array.isArray(rec.insertParagraphs) && rec.insertParagraphs.length > 0) ||
    (Array.isArray(rec.removeParagraphs) && rec.removeParagraphs.length > 0)
  );
}

function attachOverrides(cmd: Command, overrideIds: readonly string[]): Command {
  if (overrideIds.length === 0) return cmd;
  const existing = Array.isArray((cmd as Record<string, unknown>).overrideDeterminationIds)
    ? ((cmd as Record<string, unknown>).overrideDeterminationIds as readonly string[])
    : [];
  const merged = [...new Set([...existing, ...overrideIds])];
  return { ...(cmd as Record<string, unknown>), overrideDeterminationIds: merged } as Command;
}

function extractBlockingDeterminations(code: string, message: string, elementIds: readonly string[]): readonly string[] {
  if (code !== "forbidden" || !/determination/i.test(message)) return [];
  const found = new Set<string>();
  for (const id of elementIds) {
    if (id.startsWith("det-") || message.includes(`"${id}"`)) found.add(id);
  }
  const rx = /determination\s+"([^"]+)"/gi;
  let m: RegExpExecArray | null;
  while ((m = rx.exec(message)) !== null) {
    if (m[1]) found.add(m[1]);
  }
  return [...found];
}

function fieldConflictsFor(
  baseModel: ModelState,
  headModel: ModelState,
  originalAfter: ModelState | null,
  targetIds: readonly string[],
): readonly MergeFieldConflict[] {
  if (!originalAfter) return [];
  const headDiff = compareModels(baseModel, headModel);
  const propDiff = compareModels(baseModel, originalAfter);
  const candidateIds = targetIds.length > 0 ? targetIds : propDiff.changedIds;
  const idsToCheck = candidateIds.filter(
    (id) => propDiff.changedIds.includes(id) && headDiff.changedIds.includes(id),
  ) as ElementId[];
  if (idsToCheck.length === 0) return [];
  const at = (m: ModelState) => (id: ElementId): BimElement | null => m.elements[id] ?? null;
  const merged = threeWayMerge(at(baseModel), at(headModel), at(originalAfter), idsToCheck, headDiff.changedIds as ElementId[]);
  return merged.conflicts.flatMap((c) => c.fields ?? []);
}

function findRebaseDuplicateDocument(
  before: ModelState,
  after: ModelState,
  changedIds: readonly ElementId[],
): { readonly message: string; readonly elementIds: readonly string[] } | null {
  // As the step leaves them: one step may take a view off a sheet and place it again, or move it out of the way.
  const existingViews = elementsOfKind(before.elements, "view").flatMap((v) => {
    const now = after.elements[v.id];
    return now?.kind === "view" ? [now] : [];
  });
  const existingViewports = elementsOfKind(before.elements, "viewport").flatMap((v) => {
    const now = after.elements[v.id];
    return now?.kind === "viewport" ? [now] : [];
  });
  const lookupBeforeView = (id: ElementId) => {
    const el = before.elements[id];
    return el?.kind === "view" && !el.deleted ? el : null;
  };
  for (const id of changedIds) {
    const prev = before.elements[id] ?? null;
    const next = after.elements[id] ?? null;
    if (next === null || ("deleted" in next && next.deleted)) continue;
    const wasNew = prev === null || ("deleted" in prev && prev.deleted);
    if (!wasNew) continue;
    if (next.kind === "view" && next.viewType === "schedule") {
      const dup = findDuplicateScheduleView(next, existingViews);
      if (dup) {
        return {
          message: `Cannot replay schedule "${next.name}" (${next.id}): target head already has matching schedule "${dup.name}" (${dup.id}).`,
          elementIds: [next.id, dup.id],
        };
      }
    } else if (next.kind === "viewport") {
      const rawCandView = after.elements[next.viewId];
      const candView = rawCandView?.kind === "view" && !rawCandView.deleted ? rawCandView : null;
      const dupVp = findDuplicateOrOverlappingViewport(next, candView, existingViewports, lookupBeforeView);
      if (dupVp) {
        const sheetEl = before.elements[next.sheetId] ?? after.elements[next.sheetId];
        const sheetLabel = sheetEl?.kind === "sheet" ? `sheet ${sheetEl.number}` : `sheet ${next.sheetId}`;
        const existingView = lookupBeforeView(dupVp.viewport.viewId);
        const existingName = existingView ? `"${existingView.name}"` : dupVp.viewport.viewId;
        const candName = candView ? `"${candView.name}"` : next.viewId;
        return {
          message: `Cannot replay viewport ${next.id} (${candName}) on ${sheetLabel}: target head already placed ${existingName} (viewport ${dupVp.viewport.id}) at a duplicate or overlapping position.`,
          elementIds: [next.id, dupVp.viewport.id, next.sheetId],
        };
      }
    }
  }
  return null;
}

export function rebaseCommands(
  baseModel: ModelState,
  headModel: ModelState,
  commands: readonly Command[],
  options: RebaseCommandsOptions = {},
): RebaseCommandsResult {
  const run = (): RebaseCommandsResult => rebaseCommandsInner(baseModel, headModel, commands, options);
  return options.upgradePolicy ? withUpgradePolicy(options.upgradePolicy, run) : run();
}

function rebaseCommandsInner(
  baseModel: ModelState,
  headModel: ModelState,
  commands: readonly Command[],
  options: RebaseCommandsOptions,
): RebaseCommandsResult {
  const autoRefreshTargetedNotes = options.autoRefreshTargetedNotes ?? true;
  const overrideIds = options.overrideDeterminationIds ?? [];

  // 1. Always evaluate original commands on baseModel so originalDiff is preserved even on conflict.
  let baseCur = baseModel;
  let baseOk = true;
  for (const cmd of commands) {
    const r = executeCommand(baseCur, cmd);
    if (!r.ok) {
      baseOk = false;
      break;
    }
    baseCur = r.model;
  }
  const originalAfter = baseOk ? baseCur : null;
  const originalDiff = originalAfter ? compareModels(baseModel, originalAfter) : null;

  // 2. Replay onto headModel with safe targeted-note fingerprint refresh + explicit overrides.
  let headCur = headModel;
  const rebasedCommands: Command[] = [];
  const conflicts: RebaseConflict[] = [];
  const placementSteps = new Map<ElementId, number>();

  for (const [i, command] of commands.entries()) {
    let cmd = command;

    if (autoRefreshTargetedNotes && isTargetedNoteEdit(cmd)) {
      const itemId = (cmd as { readonly itemId?: string }).itemId;
      const liveItem = itemId ? headCur.elements[itemId] : undefined;
      if (liveItem && liveItem.kind === "drawing_item") {
        cmd = {
          ...(cmd as Record<string, unknown>),
          expectedContent: noteContentFingerprint(liveItem),
        } as Command;
      }
    }

    let res = executeCommand(headCur, cmd);
    if (!res.ok && overrideIds.length > 0) {
      const blocking = extractBlockingDeterminations(res.error.code, res.error.message, res.error.elementIds ?? []);
      const applicable = blocking.filter((id) => overrideIds.includes(id));
      if (applicable.length > 0) {
        const withOverride = attachOverrides(cmd, applicable);
        const retry = executeCommand(headCur, withOverride, { overrideDeterminationIds: applicable });
        if (retry.ok) {
          cmd = {
            type: "batch_edits",
            commands: [cmd],
            overrideDeterminationIds: applicable,
          } as Command;
          res = retry;
        }
      }
    }

    if (!res.ok) {
      const elIds = res.error.elementIds ?? [];
      const blocking = extractBlockingDeterminations(res.error.code, res.error.message, elIds);
      const targetId = typeof (cmd as Record<string, unknown>).id === "string"
        ? [(cmd as Record<string, unknown>).id as string]
        : typeof (cmd as Record<string, unknown>).itemId === "string"
          ? [(cmd as Record<string, unknown>).itemId as string]
          : elIds;
      conflicts.push({
        stepIndex: i,
        commandType: cmd.type,
        code: res.error.code,
        message: res.error.message,
        elementIds: elIds,
        blockingDeterminationIds: blocking,
        canResolveWithOverride: blocking.length > 0,
        fieldConflicts: fieldConflictsFor(baseModel, headModel, originalAfter, targetId),
      });
      rebasedCommands.push(cmd);
      break;
    }

    const duplicateDoc = findRebaseDuplicateDocument(headCur, res.model, res.changedIds);
    if (duplicateDoc) {
      conflicts.push({
        stepIndex: i,
        commandType: cmd.type,
        code: "duplicate_document",
        message: duplicateDoc.message,
        elementIds: duplicateDoc.elementIds,
        blockingDeterminationIds: [],
        canResolveWithOverride: false,
        fieldConflicts: [],
      });
      rebasedCommands.push(cmd);
      break;
    }

    for (const id of [...res.changedIds, ...res.removedIds]) {
      const el = res.model.elements[id] ?? headCur.elements[id];
      if (el?.kind === "viewport" || el?.kind === "drawing_item") placementSteps.set(id, i);
    }
    rebasedCommands.push(cmd);
    headCur = res.model;
  }

  // A migration may delete the old table after placing its replacement.
  if (!conflicts.length && placementSteps.size) {
    const writes = [...placementSteps.keys()].map((elementId) => ({ elementId, record: headCur.elements[elementId] ?? null }));
    const mixed = mixedScheduleConflicts(
      elementsOfKind(headModel.elements, "viewport", "drawing_item"),
      (id) => headModel.elements[id] ?? null, (id) => headCur.elements[id] ?? null, writes,
    );
    for (const c of mixed) {
      const stepIndex = placementSteps.get(c.elementId);
      const placed = stepIndex === undefined ? undefined : commands[stepIndex];
      if (stepIndex === undefined || !placed) throw new Error(`No edit on this branch places ${c.elementId}, so its schedule overlap can't be reported.`);
      conflicts.push({
        stepIndex, commandType: placed.type, code: "duplicate_document", message: c.words,
        elementIds: [c.elementId, ...(c.duplicateOfElementId ? [c.duplicateOfElementId] : [])],
        blockingDeterminationIds: [], canResolveWithOverride: false, fieldConflicts: [],
      });
    }
  }

  const allBlockingDeterminationIds = [...new Set(conflicts.flatMap((c) => c.blockingDeterminationIds))];
  const canAutoRebaseWithOverrides = conflicts.length > 0 && conflicts.every((c) => c.canResolveWithOverride);

  if (conflicts.length > 0) {
    return {
      status: "conflict",
      baseRevision: baseModel.revision,
      headRevision: headModel.revision,
      originalAfter,
      originalDiff,
      rebasedAfter: null,
      rebasedDiff: null,
      rebasedCommands,
      conflicts,
      canAutoRebaseWithOverrides,
      allBlockingDeterminationIds,
    };
  }

  const rebasedDiff = compareModels(headModel, headCur);
  const headMoved = headModel.revision !== baseModel.revision || compareModels(baseModel, headModel).counts.total > 0;
  return {
    status: headMoved ? "rebased" : "clean",
    baseRevision: baseModel.revision,
    headRevision: headModel.revision,
    originalAfter,
    originalDiff,
    rebasedAfter: headCur,
    rebasedDiff,
    rebasedCommands,
    conflicts: [],
    canAutoRebaseWithOverrides: false,
    allBlockingDeterminationIds: [],
  };
}
