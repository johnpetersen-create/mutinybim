import { MAIN_LINE_ID, parseBranchModelId, type CompareToBaseReview } from "@permitzip/bim-kernel";
import type { ScriptReads } from "@permitzip/bim-library";
import {
  readCompareToBase,
  readCompareToBaseWithSnapshots,
  readOptionCopies,
  type CompareToBaseWithSnapshotsResult,
  type OptionCopiesReadResult,
} from "@permitzip/bim-sync";
import { baseModelOf, inTime, openLine, SCRIPT_BRANCH_WAIT_MS } from "./branch-reader";
import type { ModelAccess } from "./host";

function branchReaderAdapter(
  host: Pick<ModelAccess, "withModel">,
  extra: unknown,
  projectId: string,
  endsAt: number,
  fullModel: boolean,
) {
  return async <T>(modelId: string, work: (reader: {
    confirmedModel: () => ReturnType<Parameters<Parameters<typeof openLine>[4]>[0]["model"]>;
    request: Parameters<Parameters<typeof openLine>[4]>[0]["request"];
    lineageRequest: Parameters<Parameters<typeof openLine>[4]>[0]["lineageRequest"];
  }) => Promise<T>): Promise<T | null> => {
    if (Date.now() >= endsAt) return null;
    const id = parseBranchModelId(modelId)?.branchId ?? MAIN_LINE_ID;
    const opening = openLine(host, extra, { project_id: projectId }, { id, modelId }, async (session) => {
      if (Date.now() >= endsAt) return null;
      // Release each session on timeout even if a deeper read never replies.
      return (await inTime(work({
        confirmedModel: () => { session.requireOpen(); return session.model(); },
        request: (message) => session.request(message),
        lineageRequest: (message) => session.lineageRequest(message),
      }), endsAt)) ?? null;
    }, { fullModel });
    return (await inTime(opening, endsAt)) ?? null;
  };
}

/**
 * `reads.compareToBase` (#2353): open the base's line and each option's branch
 * as the caller, one at a time within one time budget, and compare. A line the
 * caller can't read, or one that doesn't answer in time, reads as unavailable.
 * Connection errors and the host's own words never reach the script.
 */
export async function readCompareToBaseForScript(host: Pick<ModelAccess, "withModel">, extra: unknown, projectId: string, current: string,
  declared: NonNullable<ScriptReads["compareToBase"]>, waitMs = SCRIPT_BRANCH_WAIT_MS): Promise<CompareToBaseReview> {
  const endsAt = Date.now() + waitMs;
  return await readCompareToBase(branchReaderAdapter(host, extra, projectId, endsAt, false), { ...declared, modelId: baseModelOf(current) });
}

/**
 * `reads.compareToBase` with `metrics: true` (#2353 / #2262): same authorized
 * per-branch reads and lineage/saved-head checks, plus sanitized full-model
 * snapshots (private notes stripped) for comparable options only.
 */
export async function readCompareToBaseWithSnapshotsForScript(
  host: Pick<ModelAccess, "withModel">,
  extra: unknown,
  projectId: string,
  current: string,
  declared: NonNullable<ScriptReads["compareToBase"]>,
  waitMs = SCRIPT_BRANCH_WAIT_MS,
): Promise<CompareToBaseWithSnapshotsResult> {
  const endsAt = Date.now() + waitMs;
  return await readCompareToBaseWithSnapshots(branchReaderAdapter(host, extra, projectId, endsAt, true), { ...declared, modelId: baseModelOf(current) });
}

/**
 * `reads.optionCopies` (#2262 Later Step 3): authorized read of child `option`
 * lineage copies (`role: "option"` in `lineages/roles.ts`) forked from the
 * current model's lineage at `baseRevision`, with private notes stripped fail-closed.
 */
export async function readOptionCopiesForScript(
  host: Pick<ModelAccess, "withModel">,
  extra: unknown,
  projectId: string,
  currentModelId: string,
  baseRevision: number,
  selector: NonNullable<ScriptReads["optionCopies"]>,
  waitMs = SCRIPT_BRANCH_WAIT_MS,
): Promise<OptionCopiesReadResult> {
  const endsAt = Date.now() + waitMs;
  const parsed = parseBranchModelId(currentModelId);
  const baseModelId = parsed?.baseModelId ?? currentModelId;
  const parentLineageId = parsed?.branchId ?? MAIN_LINE_ID;
  return await readOptionCopies(branchReaderAdapter(host, extra, projectId, endsAt, true), {
    baseModelId,
    parentLineageId,
    parentModelId: currentModelId,
    baseRevision,
    selector,
  });
}
