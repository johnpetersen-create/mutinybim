// SPDX-License-Identifier: Apache-2.0
import { branchAcceptsEdits } from "@permitzip/bim-kernel";
import { z } from "zod";
import { stringifyToolJson } from "../answers";
import type { BranchReviewRuleGrant } from "../approvals";
import { NO_AREA } from "../area";
import type { BranchActions } from "../branches";
import type { ModelAccess, ToolResult } from "../host";

/** The save already landed, so reading review status waits at most this long. */
const NUDGE_WAIT_MS = 1_000;
/** Bounded timeout only after confirming an existing open review qualifies for automatic refresh. */
const AUTO_REFRESH_WAIT_MS = 15_000;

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

/** An answer that says an edit (or branch move) was saved on a model branch, and names no next step yet. */
const branchSave = z.looseObject({
  status: z.literal("saved"),
  kind: z.string().optional(),
  action: z.string().optional(),
  branch_result: z.string().optional(),
  next: z.undefined().optional(),
  landed_on: z.looseObject({ model_id: z.string(), branch: z.looseObject({ id: z.string() }) }),
});

interface NudgeHost {
  readonly withModel: ModelAccess["withModel"];
  readonly branches: BranchActions;
}

export interface BranchSaveFollowUpOptions {
  /** True when the caller explicitly requested human confirmation (`ask_first: true`), suppressing automatic review refresh. */
  readonly askFirst?: boolean;
  /** Caller id attributed to an automatic review update. */
  readonly callerId?: string;
  /** Verifies Main's independent branch review rule (and open proposal copy role + target access) before auto-updating an existing open review. */
  readonly checkReviewRule?: (modelId: string) => Promise<BranchReviewRuleGrant | null | undefined>;
}

interface BranchSaveFollowUp {
  readonly next?: string | null;
  readonly reviewUpdated?: Record<string, unknown>;
}

function isAutoRefreshableBranchAction(data: z.infer<typeof branchSave>): boolean {
  if (data.kind !== "branch_action") return false;
  return (
    (data.action === "rebase" || data.action === "rebase_from_main") && data.branch_result === "rebased"
  ) || (data.action === "merge_into" && data.branch_result === "merged");
}

function withTimeout<T>(work: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    work,
    new Promise<T>((resolve) => {
      timer = setTimeout(() => resolve(fallback), ms);
      timer.unref?.();
    }),
  ]).finally(() => clearTimeout(timer));
}

/**
 * Reads the branch the session already holds and one stored review record, never the model's elements.
 * Reading `submittedHead` stays bounded by `NUDGE_WAIT_MS` (1 s). Only when the branch already has
 * an open review at an older revision AND Main's independent branch review rule matches this branch
 * (and `ask_first` wasn't set) does it run the automatic refresh under `AUTO_REFRESH_WAIT_MS`.
 */
async function readFollowUp(
  host: NudgeHost,
  extra: unknown,
  projectId: string,
  landing: z.infer<typeof branchSave>["landed_on"],
  isBranchAction: boolean,
  opts: BranchSaveFollowUpOptions,
): Promise<BranchSaveFollowUp | null> {
  const actions = await host.branches(extra as Parameters<BranchActions>[0], projectId);
  if (!actions.submittedHead) return null;
  const inspected = await withTimeout(
    host.withModel(extra, { project_id: projectId, model_id: landing.model_id, level: NO_AREA }, async (session) => {
      const branch = session.branch();
      if (!branch || branch.branchId !== landing.branch.id || !branchAcceptsEdits(branch.state)) return null;
      const revision = session.revision();
      const submitted = await actions.submittedHead?.({ session });
      if (submitted === undefined) return null;
      const writable = session.canWrite() !== false;
      return { branch, revision, submitted, writable };
    }),
    NUDGE_WAIT_MS,
    null,
  );
  if (!inspected) return null;
  const { branch, revision, submitted, writable } = inspected;

  if (submitted !== null && submitted !== revision && writable && !opts.askFirst && opts.checkReviewRule) {
    const rule = await withTimeout(opts.checkReviewRule(landing.model_id), NUDGE_WAIT_MS, null);
    if (rule) {
      const refreshed = await withTimeout(
        (async (): Promise<Record<string, unknown> | null> => {
          try {
            return await host.withModel(extra, { project_id: projectId, model_id: landing.model_id, level: NO_AREA }, async (session) => {
              const live = session.branch();
              if (!live || live.branchId !== landing.branch.id || !branchAcceptsEdits(live.state) || session.revision() !== revision || session.canWrite() === false) {
                return null;
              }
              if (actions.planProposal) {
                const planned = await actions.planProposal({ session });
                // Only auto-refresh an existing open review; never open a brand-new review unasked on an edit.
                if (planned.status === "planned" && planned.plan.refreshes && planned.plan.branchHead === revision) {
                  const saved = await actions.proposeMerge({
                    session,
                    plan: planned.plan,
                    userId: opts.callerId ?? "local",
                    summary: `Updated automatically after commit Rev ${revision}`,
                  });
                  if (saved.status === "proposed") {
                    return {
                      proposal_id: saved.proposalId,
                      refreshed: true,
                      previous_branch_head: submitted,
                      branch_head: revision,
                      ...(saved.expiredDecisions ? { expired_decisions: saved.expiredDecisions } : {}),
                      ...(saved.checks ? { checks: saved.checks } : {}),
                      approved_by: "branch_review_rule",
                    };
                  }
                }
                return null;
              }
              const saved = await actions.proposeMerge({
                session,
                userId: opts.callerId ?? "local",
                summary: `Updated automatically after commit Rev ${revision}`,
              });
              if (saved.status === "proposed") {
                return {
                  proposal_id: saved.proposalId,
                  refreshed: saved.refreshed ?? true,
                  previous_branch_head: submitted,
                  branch_head: revision,
                  ...(saved.expiredDecisions ? { expired_decisions: saved.expiredDecisions } : {}),
                  ...(saved.checks ? { checks: saved.checks } : {}),
                  approved_by: "branch_review_rule",
                };
              }
              return null;
            });
          } catch (err) {
            console.warn(
              "[bim-mcp] Automatic review refresh after branch commit did not complete.",
              err instanceof Error ? err.message : "Unknown error",
            );
            return null;
          }
        })(),
        AUTO_REFRESH_WAIT_MS,
        null,
      );
      if (refreshed) return { reviewUpdated: refreshed };
    }
  }

  if (isBranchAction) return null;
  const nudge = modelPullNudge(branch, revision, submitted);
  return nudge === null ? null : { next: nudge };
}

/**
 * An edit saved on a model branch that isn't up for review says so in `next`, so an agent hands its work over
 * instead of staying on the branch — or, when Main's independent branch review rule covers this branch and it
 * already has an open review, automatically refreshes that review (keeping the same discussion, expiring
 * outdated decisions, and refreshing checks) without ever approving or landing the merge.
 * Every other answer is unchanged. The save stands whatever happens here: a slow or failed follow-up leaves
 * the answer as it was.
 */
export async function withNextAfterBranchSave(
  host: NudgeHost,
  extra: unknown,
  projectId: string,
  result: ToolResult,
  opts: BranchSaveFollowUpOptions = {},
): Promise<ToolResult> {
  const first = result.content[0];
  if (result.isError || first?.type !== "text" || !first.text.trimStart().startsWith("{")) return result;
  try {
    const body: unknown = JSON.parse(first.text);
    const save = branchSave.safeParse(body);
    if (!save.success || typeof body !== "object") return result;
    const isBranchAction = save.data.kind === "branch_action";
    if (isBranchAction && !isAutoRefreshableBranchAction(save.data)) return result;
    const followUp = await readFollowUp(host, extra, projectId, save.data.landed_on, isBranchAction, opts);
    if (!followUp) return result;
    const updated: Record<string, unknown> = { ...(body as Record<string, unknown>) };
    if (followUp.reviewUpdated) updated.review_updated = followUp.reviewUpdated;
    if (followUp.next) updated.next = followUp.next;
    return { ...result, content: [{ ...first, text: stringifyToolJson(updated) }, ...result.content.slice(1)] };
  } catch (err) {
    console.warn("[bim-mcp] Could not tell whether a model branch has an open pull request.", err instanceof Error ? err.message : "Unknown error");
    return result;
  }
}
