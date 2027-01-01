// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import type { BranchRef } from "./types";

const revision = z.number().int().nonnegative();
export const branchRevisionStatusSchema = z.object({
  branchId: z.string().min(1).max(64),
  parentBranchId: z.string().min(1).max(64).nullable(),
  parentOnly: z.boolean(),
  baseRevision: revision,
  headRevision: revision.nullable(),
  parentRevision: revision.nullable(),
  ahead: revision.nullable(),
  behind: revision.nullable(),
  status: z.enum(["current", "ahead", "behind", "diverged", "merged", "closed", "parent_merged", "parent_closed", "protected", "unknown"]),
});
export type BranchRevisionStatus = Readonly<z.infer<typeof branchRevisionStatusSchema>>;

/**
 * Revision distances from a single recorded fork pin. These are neither object
 * differences nor conflict counts. A rebase can squash the branch's own edits.
 * A merged parent may be skipped on the next rebase, but its child's pin is
 * not a revision of the new destination. Never subtract across that boundary.
 */
export function branchRevisionStatus(
  branch: BranchRef & { readonly returnPolicy?: "parent_only" },
  head: number | undefined,
  parent: BranchRef | undefined,
  parentHead: number | undefined,
): BranchRevisionStatus {
  const { branchId, baseRevision, parentBranchId } = branch;
  const parentOnly = branch.returnPolicy === "parent_only";
  const knownParent = parentBranchId === undefined
    ? !parent && !parentOnly
    : parent?.branchId === parentBranchId && parent.baseModelId === branch.baseModelId;
  const parentRevision = knownParent ? parentHead ?? null : null;
  const ahead = head !== undefined && head >= baseRevision ? head - baseRevision : null;
  const facts = {
    branchId, baseRevision, parentOnly, parentBranchId: knownParent ? parentBranchId ?? null : null,
    headRevision: head ?? null, parentRevision, ahead, behind: null,
  };
  if (branch.state === "merged" || branch.state === "closed") {
    return { ...facts, status: branch.state, ahead: null };
  }
  if (knownParent && (parent?.state === "merged" || parent?.state === "closed")) {
    return { ...facts, status: parentOnly ? "protected" : parent.state === "merged" ? "parent_merged" : "parent_closed" };
  }
  if (ahead === null || parentRevision === null || parentRevision < baseRevision) return { ...facts, status: "unknown" };
  const behind = parentRevision - baseRevision;
  return {
    ...facts, behind,
    status: behind > 0 ? (ahead > 0 ? "diverged" : "behind") : (ahead > 0 ? "ahead" : "current"),
  };
}
