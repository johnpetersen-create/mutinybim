import type { MergeServerMessage, MergeSides } from "@permitzip/bim-sync";

/** What landed, for the logs (`/morning-audit` reads them). */
export function logMergeReply(sides: Pick<MergeSides, "branch"> | null, reply: MergeServerMessage): void {
  if (reply.type !== "merge_apply_result" || !sides) return;
  console.log("[bim-authority] merge applied", {
    baseModelId: sides.branch.baseModelId,
    branchId: sides.branch.branchId,
    landed: reply.landed.map((l) => ({ discipline: l.discipline, revision: l.revision, count: l.elementIds.length })),
    waiting: reply.waiting.length,
  });
}
