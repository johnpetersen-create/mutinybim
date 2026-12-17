import type { BranchRef } from "@permitzip/bim-kernel";
import type { HistoryReader } from "./history";
import { UNDO_HISTORY_MAX_CHANGESETS } from "./limits";
import type { BranchServerMessage } from "./protocol";
import { BranchRefusal } from "./registry";

/**
 * `undo_history` (#1335): this copy's committed changesets from `revision` to
 * the head the caller can see, oldest first. Only this session's own model or
 * branch: an undo is decided against the history of the copy it lands on, so
 * a branch never reads Main's changes from before it started. Bounded.
 */
export async function answerUndoHistory(
  requestId: string,
  revision: number,
  history: Pick<HistoryReader, "headRevision" | "changesBetween">,
  branch: BranchRef | null,
  visibleRevision?: (head: number) => number,
  recent = false,
): Promise<Extract<BranchServerMessage, { type: "undo_history_result" }>> {
  const head = await history.headRevision();
  const to = visibleRevision?.(head) ?? head;
  const where = branch ? "this branch" : "this model";
  if (recent) {
    // As much of the asked-for window as this copy keeps, within the read limit.
    const from = Math.max(revision, (branch?.baseRevision ?? 0) + 1, to - UNDO_HISTORY_MAX_CHANGESETS + 1);
    const changesets = from > to ? [] : (await history.changesBetween(from - 1, to)).filter((cs) => cs.revision >= from && cs.revision <= to);
    return { type: "undo_history_result", requestId, changesets };
  }
  if (branch && revision <= branch.baseRevision) {
    throw new BranchRefusal(`Revision ${revision} was saved on Main before this branch started (Rev ${branch.baseRevision}); undo it on Main instead.`);
  }
  if (revision > to) throw new BranchRefusal(`Revision ${revision} isn't saved on ${where} yet (it is at Rev ${to}).`);
  const count = to - revision + 1;
  if (count > UNDO_HISTORY_MAX_CHANGESETS) {
    throw new BranchRefusal(`Revision ${revision} is ${count} saves back on ${where}; an undo reads at most the last ${UNDO_HISTORY_MAX_CHANGESETS}, so it can't be undone here.`);
  }
  const changesets = (await history.changesBetween(revision - 1, to)).filter((cs) => cs.revision >= revision && cs.revision <= to);
  if (changesets[0]?.revision !== revision) {
    throw new BranchRefusal(`Revision ${revision} is older than the history ${where} keeps, so it can't be undone here.`);
  }
  return { type: "undo_history_result", requestId, changesets };
}
