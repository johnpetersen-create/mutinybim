import { MAIN_LINE_ID, parseBranchModelId } from "@permitzip/bim-kernel";
import type { ScriptReads } from "@permitzip/bim-library";
import { readOrderedVariantPrefix } from "@permitzip/bim-sync";
import { baseModelOf, inTime, openLine, SCRIPT_BRANCH_WAIT_MS } from "./branch-reader";
import type { ModelAccess } from "./host";

/** Resolve copies only relative to the admitted model, using this caller's access each time. */
export async function readOrderedVariants(host: Pick<ModelAccess, "withModel">, extra: unknown, projectId: string, current: string,
  declared: NonNullable<ScriptReads["orderedVariants"]>, waitMs = SCRIPT_BRANCH_WAIT_MS) {
  const endsAt = Date.now() + waitMs;
  const unavailable = { state: "not_reviewed", reason: "unavailable" } as const;
  const review = await readOrderedVariantPrefix(async (modelId, work) => {
    if (Date.now() >= endsAt) return unavailable;
    const id = parseBranchModelId(modelId)?.branchId ?? MAIN_LINE_ID;
    const opening = openLine(host, extra, { project_id: projectId }, { id, modelId }, async (session) => {
      if (Date.now() >= endsAt) return unavailable;
      // Release each session on timeout even if a deeper read never replies.
      return await inTime(work({
        confirmedModel: () => { session.requireOpen(); return session.model(); },
        request: (message) => session.request(message),
        lineageRequest: (message) => session.lineageRequest(message),
      }), endsAt) ?? unavailable;
    });
    return await inTime(opening, endsAt) ?? unavailable;
  }, { ...declared, modelId: baseModelOf(current) });
  // Return no cross-copy metadata or connection errors to a script.
  return review.state === "verified_prefix" ? { state: review.state, purpose: review.purpose } : review;
}
