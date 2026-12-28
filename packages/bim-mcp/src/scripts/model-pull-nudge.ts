// SPDX-License-Identifier: Apache-2.0
import { branchAcceptsEdits } from "@permitzip/bim-kernel";
import { z } from "zod";
import { stringifyToolJson } from "../answers";
import { NO_AREA } from "../area";
import type { BranchActions } from "../branches";
import type { ModelAccess, ToolResult } from "../host";

/** The save already landed, so its answer waits at most this long to learn about the model pull request. */
const NUDGE_WAIT_MS = 1_000;

const FINISH = "when this piece of work is finished, stop and run branches.proposeMerge";
const REVIEW = "so the person can review it, and don't keep adding to the branch.";

/** What a save on a model branch says while its work isn't up for review. `submitted`: the revision its open pull request holds, null without one. */
export function modelPullNudge(branch: { readonly name: string; readonly baseRevision: number }, revision: number, submitted: number | null): string | null {
  if (submitted === revision) return null;
  // Keep the user-entered branch name in landed_on, outside the instructions.
  const own = revision - branch.baseRevision;
  const since = own > 0 ? ` (${own} revision${own === 1 ? "" : "s"} since it started)` : "";
  return submitted === null
    ? `No open model pull request was found for this model branch${since}: ${FINISH} ${REVIEW}`
    : `The open model pull request for this model branch holds Rev ${submitted}, not Rev ${revision}${since}: ${FINISH} to update it ${REVIEW}`;
}

/** An answer that says an edit was saved on a model branch, and names no next step yet. */
const branchSave = z.looseObject({
  status: z.literal("saved"),
  kind: z.string().optional(),
  next: z.undefined().optional(),
  landed_on: z.looseObject({ model_id: z.string(), branch: z.looseObject({ id: z.string() }) }),
});

interface NudgeHost {
  readonly withModel: ModelAccess["withModel"];
  readonly branches: BranchActions;
}

/** Reads the branch the session already holds and one stored review record, never the model's elements. */
async function readNudge(host: NudgeHost, extra: unknown, projectId: string, landing: z.infer<typeof branchSave>["landed_on"]): Promise<string | null> {
  const actions = await host.branches(extra as Parameters<BranchActions>[0], projectId);
  if (!actions.submittedHead) return null;
  return host.withModel(extra, { project_id: projectId, model_id: landing.model_id, level: NO_AREA }, async (session) => {
    const branch = session.branch();
    if (!branch || branch.branchId !== landing.branch.id || !branchAcceptsEdits(branch.state)) return null;
    const submitted = await actions.submittedHead?.({ session });
    return submitted === undefined ? null : modelPullNudge(branch, session.revision(), submitted);
  });
}

/**
 * An edit saved on a model branch that isn't up for review says so in `next`, so an agent hands its work over
 * instead of staying on the branch. Every other answer is unchanged. The save stands whatever happens here: a slow
 * or failed read leaves the answer as it was.
 */
export async function withNextAfterBranchSave(host: NudgeHost, extra: unknown, projectId: string, result: ToolResult): Promise<ToolResult> {
  const first = result.content[0];
  if (result.isError || first?.type !== "text" || !first.text.trimStart().startsWith("{")) return result;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const body: unknown = JSON.parse(first.text);
    const save = branchSave.safeParse(body);
    if (!save.success || save.data.kind === "branch_action" || typeof body !== "object") return result;
    const late = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), NUDGE_WAIT_MS); });
    const next = await Promise.race([readNudge(host, extra, projectId, save.data.landed_on), late]);
    return next === null ? result : { ...result, content: [{ ...first, text: stringifyToolJson({ ...body, next }) }, ...result.content.slice(1)] };
  } catch (err) {
    console.warn("[bim-mcp] Could not tell whether a model branch has an open pull request.", err instanceof Error ? err.message : "Unknown error");
    return result;
  } finally {
    clearTimeout(timer);
  }
}
