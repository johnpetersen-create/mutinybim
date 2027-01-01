/**
 * The approval hook: a person decides every edit and every library save
 * before it lands. A gated tool first re-runs and re-checks what was
 * previewed, then asks the gate, and lands only on yes.
 *
 * Three gates ship:
 *
 * - `hostDecidedApproval`: the host's own agent harness asked the person
 *   before the call reached the tool (an Approve card backed by a durable
 *   ledger, or the MCP client's own confirmation). The tool never records
 *   or invents approval state itself.
 * - `elicitationApproval`: the tool server asks the person directly through
 *   MCP elicitation, which the client shows to the person and the agent
 *   cannot answer. A client without elicitation is refused in words.
 * - `autoApproval`: yes in a local demo on your own computer only
 *   (`--approve auto`). Script edits that export files still ask.
 */

import { parseBranchModelId, type ReviewPicture } from "@permitzip/bim-kernel";
import { CONSEQUENCES_HEADING, consequenceLines, type ApplyConsequences } from "@permitzip/bim-script";

/** Bounded linework for an exact, checked edit. Coordinates are normalized for the review canvas. */
export interface ScriptApprovalPlan {
  readonly panels: readonly {
    readonly level: string;
    readonly before: string;
    readonly after: string;
    readonly unchanged: string;
    /** Inverse canvas transform for a feedback pin. Not rendered or sent to browser clients. */
    readonly worldBasis?: { readonly centerXmm: number; readonly centerYmm: number; readonly mmPerUnit: number };
  }[];
  readonly omitted: number;
  /** Walls drawn as unchanged whose recesses do change: above or below the height a plan is cut at. */
  readonly recessedWallIds?: readonly string[];
}

export interface ApprovalProposal {
  readonly tool: string;
  readonly projectId: string;
  readonly modelId?: string;
  /** One line the person reads: what lands and where. */
  readonly summary: string;
  readonly tier: "session_allowed" | "ask_every_time";
  readonly reasons?: readonly string[];
  /** Checked action identity for hosts that persist an approval for a later retry. */
  readonly outputEvidence?: {
    readonly baseRevision: number;
    readonly previewHash: string;
    readonly outputHash: string;
  };
  /** File effects for the person's confirmation, never download URLs or file paths. */
  readonly exportDetails?: readonly string[];
  /** Optional visual evidence from the checked base and result, never supplied by the script. */
  readonly planReview?: ScriptApprovalPlan;
  /** The server reran this script and bound previewHash to its inputs. Outside outputs supply their own provenance. */
  readonly verifiedScriptRun?: true;
  /** Binds a deferred approval to the same pinned preview, even when two previews have the same title and counts. */
  readonly previewBinding?: string;
  /** Existing approval gate retry binding for an exact, staged model action. */
  readonly reviewedActionReceipt?: string;
  /** Shared review publication asks unless a verified grant covers this review's source branch. */
  readonly pullComment?: true;
  /** Source from the host's writable review, never from the comment or its attachment. */
  readonly pullSourceBranchId?: string;
  /** The checked attachment to show the person before publishing it. */
  readonly pullPicture?: ReviewPicture;
  /**
   * The ids this result changes and the ids its script read explicitly (at
   * most MAX_TOUCHED_IDS; absent when there are more). A host that keeps an
   * approval waiting compares them with what landed since
   * `outputEvidence.baseRevision` to tell a disjoint later change (still
   * approvable) from a conflicting one.
   */
  readonly touchedIds?: readonly string[];
  /** Set when the model moved past the previewed revision and the same output re-checked cleanly on this later head. */
  readonly rebasedOnto?: number;
  /**
   * Set when the model's branch approval rule lets this result land without
   * a per-step approval (#1402): an ordinary result on a branch, never Main,
   * and Main's owner has allowed unattended work. A gate lands it
   * without asking (`by: "branch_rule"`) after its own access checks; a gate
   * may still ask.
   */
  readonly branchRule?: BranchRuleGrant;
  /**
   * Set when Main's independent branch review rule lets this `propose_merge`
   * submit or update a review without a separate confirmation (#4417). Never
   * allows unattended edits or approves/lands a merge.
   */
  readonly branchReviewRule?: BranchReviewRuleGrant;
  /** Marks a `propose_merge` review submission so `branchReviewRule` only applies there. */
  readonly submitsBranchReview?: true;
  /** Changing future approval requirements always needs explicit consent, even in a local demo. */
  readonly changesBranchApprovals?: true;
  /** Changing automatic branch review submission rules always needs explicit consent, even in a local demo. */
  readonly changesBranchReviewRules?: true;
  /** Only an explicit Main merge grant can replace the per-merge prompt. */
  readonly approvesBranchMerge?: true;
  /** Confirming a source-cited question resolution into a project decision always needs explicit human consent (#2793). */
  readonly confirmsQuestionDecision?: true;
  /** Routine cross-branch coordination permitted automatically by Main's coordination policy (#2793). */
  readonly coordinationAutoAllowed?: true;
  /**
   * What the apply really does, by consequence family (deletes, exports,
   * sign-offs, geometry, properties, creates), with a bounded before → after
   * sample. Computed by the tool from the staged steps and the checked model
   * diff, never from the agent's words. Every gate shows it (`proposalLines`).
   */
  readonly consequences?: ApplyConsequences;
}

/**
 * The lines a person reads before saying yes: the summary, the reasons it
 * asks, the consequences by family and the files it exports. Every gate that
 * asks in words (the MCP approval box, a CLI, a hosted page) reads these.
 */
export function proposalLines(proposal: ApprovalProposal, extra: readonly string[] = []): string[] {
  // With consequences, each exported file is described under their export heading; without, the export lines stand alone.
  const fileLines = proposal.exportDetails ?? [];
  const exportsShown = proposal.consequences?.exportsFiles === true;
  // The agent's description first, marked as such in the summary; what the apply really does directly under it.
  return [
    proposal.summary,
    ...(proposal.consequences ? [CONSEQUENCES_HEADING, ...consequenceLines(proposal.consequences, { fileLines })] : []),
    ...(proposal.reasons ?? []),
    ...extra,
    ...(exportsShown ? [] : fileLines),
  ];
}

/** What lets a branch result land without asking: the branch, and the rule read from Main at apply time. */
export interface BranchRuleGrant {
  readonly projectId: string;
  readonly baseModelId: string;
  readonly branchId: string;
  readonly approvals: "none" | "none_including_merges";
  /** Bound only after verifying the planned source and Main destination. */
  readonly mainAction?: "propose_merge" | "approve_merge";
}

/** What lets a matching development branch submit or update a merge review without a separate confirmation (#4417). */
export interface BranchReviewRuleGrant {
  readonly projectId: string;
  readonly baseModelId: string;
  readonly branchId: string;
  readonly branchName: string;
  /** Verified destination branch id, or null for Main. */
  readonly targetBranchId: string | null;
}

/** Both hosted and local gates require a grant for this exact branch and project. */
export function branchRuleApplies(proposal: ApprovalProposal): boolean {
  const grant = proposal.branchRule;
  const on = proposal.modelId ? parseBranchModelId(proposal.modelId) : null;
  if (!on || !grant || grant.projectId !== proposal.projectId ||
      grant.baseModelId !== on.baseModelId || grant.branchId !== on.branchId ||
      proposal.changesBranchApprovals || proposal.changesBranchReviewRules ||
      proposal.confirmsQuestionDecision || proposal.reviewedActionReceipt || proposal.exportDetails?.length) return false;
  if (proposal.submitsBranchReview || proposal.approvesBranchMerge) {
    return grant.approvals === "none_including_merges" && !proposal.pullComment &&
      !(proposal.submitsBranchReview && proposal.approvesBranchMerge) &&
      grant.mainAction === (proposal.approvesBranchMerge ? "approve_merge" : "propose_merge");
  }
  return (grant.approvals === "none" || grant.approvals === "none_including_merges") &&
    !grant.mainAction && (!proposal.pullComment || proposal.pullSourceBranchId === on.branchId);
}

/** Independent grant for submitting or updating a merge review on a matching open development branch (#4417). */
export function branchReviewRuleApplies(proposal: ApprovalProposal): boolean {
  const grant = proposal.branchReviewRule;
  const on = proposal.modelId ? parseBranchModelId(proposal.modelId) : null;
  return !!on && !!grant && proposal.submitsBranchReview === true &&
    grant.projectId === proposal.projectId &&
    grant.baseModelId === on.baseModelId &&
    grant.branchId === on.branchId &&
    !proposal.changesBranchApprovals &&
    !proposal.changesBranchReviewRules &&
    !proposal.approvesBranchMerge &&
    !proposal.confirmsQuestionDecision &&
    !proposal.reviewedActionReceipt &&
    !proposal.exportDetails?.length;
}

/** Routine coordination actions allowed without extra human prompts under Main's coordination policy (#2793). */
export function coordinationPolicyAutoApplies(proposal: ApprovalProposal): boolean {
  return proposal.coordinationAutoAllowed === true &&
    !proposal.confirmsQuestionDecision &&
    !proposal.changesBranchApprovals &&
    !proposal.changesBranchReviewRules &&
    !proposal.approvesBranchMerge &&
    !proposal.pullComment &&
    !proposal.reviewedActionReceipt &&
    !proposal.exportDetails?.length;
}

/** Said on a result that landed under the branch rule. */
export const BRANCH_RULE_NOTE = "Landed without a per-step approval: the model owner enabled unattended work on eligible development branches with branches.setApprovals. Direct Main edits still ask.";

/** Said on a review submission or update that landed under Main's independent branch review rule (#4417). */
export const BRANCH_REVIEW_RULE_NOTE = "Submitted without a separate confirmation: Main's branch review rule allows automatic review submissions and updates for this branch. Approving or landing the merge still requires a separate decision.";

/** Touched ids an approval carries at most; past this a host treats any later change as stale. */
export const MAX_TOUCHED_IDS = 5000;

/** Human feedback about the exact output they returned without approval. An optional pin gives the plan review coordinates and its approximate point in model millimetres. */
export interface ScriptReviewFeedback {
  readonly approval_id: string;
  readonly model_id: string;
  readonly base_revision: number;
  readonly note: string;
  readonly pin?: { readonly panel: number; readonly level: string; readonly x: number; readonly y: number; readonly model_mm?: { readonly x: number; readonly y: number } };
}

export type ApprovalDecision = { readonly approved: true; readonly by: string } | {
  readonly approved: false;
  readonly message: string;
  /** Only an explicit no from the reviewer. An expired grant, a pending request or an unavailable client is not a decline. */
  readonly declined?: true;
  /** Nobody answered, and nobody can any more: the model changed what this preview touches while it waited. */
  readonly outdated?: true;
  readonly reviewFeedback?: ScriptReviewFeedback;
};

/**
 * How long a person may take to answer an approval box during
 * `bim_apply_output`, which answers `pending` meanwhile and carries on. As long
 * as the hosted approvals page keeps a request open (`APPROVAL_KEEP_MS` in the
 * web app), so a person has the same time wherever they approve. Then the box closes
 * and a later yes lands nothing. A caller that waits for the save must
 * outlast this (`applyAndWait` in examples.ts).
 */
export const APPROVAL_ANSWER_MS = 30 * 60_000;
/**
 * The same during a call that can't answer `pending` (saving part types, an
 * edit from a pack tool): the caller's client gives up on it after about 60 s,
 * so a longer wait could only save after the caller has gone.
 */
export const APPROVAL_IN_CALL_MS = 60_000;

/**
 * How asking the person through the client ended. Only "approved" may land
 * anything, and only "declined" is the person's no. "unanswered": the box
 * closed or was dismissed without a choice. "timed_out": nobody answered in
 * time, and a later answer is ignored. "unsupported": the client can't ask.
 */
export type ApprovalAnswer = "approved" | "declined" | "unanswered" | "timed_out" | "unsupported";

/** What the tool server can do to reach the person during a call. */
export interface ApprovalIo {
  /** Ask the person yes or no through the client. */
  confirm(message: string): Promise<ApprovalAnswer>;
  /** How long `confirm` waits for an answer. */
  readonly answerMs?: number;
  /**
   * Present inside `bim_apply_output`, which answers `pending` in time while
   * the person decides and carries on. A gate names where the person approves
   * (a link), and may keep waiting for as long as its approval stays open:
   * the agent reads the outcome by sending the same call again.
   */
  waiting?(where: { readonly url?: string; readonly message: string }): void;
  /** Inside `bim_apply_output`: true once the call answered pending, so a gate may wait past its in-call wait. */
  answeredPending?(): boolean;
}

export interface ApprovalGate {
  /** Shown in the server's description of itself. */
  readonly mode: "host_decided" | "elicitation" | "auto";
  /** When true, approvals are bound to the exact previewed base_revision (e.g. deferred retry approvals), so advancing HEAD returns stale_preview instead of rebasing disjoint previews. */
  readonly pinBaseRevision?: boolean;
  /**
   * With pinBaseRevision: a pinned script result whose model moved on still
   * lands when it is the same work (#1401): the script re-runs at the new
   * head, makes the same output, passes the checks and touches nothing that
   * changed since the preview. The approval stays bound to the previewed
   * revision (`outputEvidence.baseRevision`) and says `rebasedOnto`. Any
   * overlap is still stale_preview, with the conflicting ids.
   */
  readonly rebaseUnchangedOutput?: boolean;
  decide(extra: unknown, proposal: ApprovalProposal, io: ApprovalIo): Promise<ApprovalDecision>;
}

export const hostDecidedApproval: ApprovalGate = {
  mode: "host_decided",
  async decide() {
    return { approved: true, by: "host" };
  },
};

export const ELICITATION_UNSUPPORTED =
  "Not applied: your agent client can't ask you to approve this change (it doesn't support MCP elicitation). Use a client that does, or restart the server with --approve auto for a local demo where every change lands without asking.";

/** Said when the approval box closed without a choice. */
export const ELICITATION_UNANSWERED = "Not applied: the approval box closed without an answer. Nobody approved or declined it. Ask the person, then send exactly the same request again. Nothing changed.";

/** Said when nobody answered the approval box in time. */
export function elicitationTimedOut(answerMs: number): string {
  const minutes = Math.round(answerMs / 60_000);
  return `Not applied: time ran out before anyone approved or declined it. The approval box stays open for ${minutes} minute${minutes === 1 ? "" : "s"} at most, and an answer after that does nothing. Ask the person, then send exactly the same request again. Nothing changed.`;
}

export function elicitationApproval(): ApprovalGate {
  return {
    mode: "elicitation",
    async decide(_extra, proposal, io) {
      if (coordinationPolicyAutoApplies(proposal)) return { approved: true, by: "coordination_policy" };
      if (branchRuleApplies(proposal)) return { approved: true, by: "branch_rule" };
      if (branchReviewRuleApplies(proposal)) return { approved: true, by: "branch_review_rule" };
      const rebased = proposal.rebasedOnto !== undefined && proposal.outputEvidence ? [rebasedWords(proposal.outputEvidence.baseRevision, proposal.rebasedOnto)] : [];
      const lines = proposalLines(proposal, rebased).join("\n");
      let answer: ApprovalAnswer;
      try {
        io.waiting?.({ message: "Waiting for the person to approve it in the agent client's approval box." });
        answer = await io.confirm(`MutinyBIM wants to ${lines}\nApprove?`);
      } catch (err) {
        console.error("[bim-mcp] asking the person to approve failed", { tool: proposal.tool, err });
        return { approved: false, message: `Not applied: asking you to approve failed (${err instanceof Error ? err.message : String(err)}). Nothing changed.` };
      }
      if (answer === "approved") return { approved: true, by: "person" };
      if (answer === "unsupported") return { approved: false, message: proposal.exportDetails?.length
        ? "Not applied: exporting files from a script with changes requires explicit approval. Use an agent client with MCP elicitation. Nothing changed."
        : ELICITATION_UNSUPPORTED };
      if (answer === "unanswered") return { approved: false, message: ELICITATION_UNANSWERED };
      if (answer === "timed_out") return { approved: false, message: elicitationTimedOut(io.answerMs ?? APPROVAL_IN_CALL_MS) };
      return { approved: false, declined: true, message: "Not applied: you declined it. Nothing changed." };
    },
  };
}

/** What a person reads when a waiting change was re-checked on a later head (#1401). */
export function rebasedWords(previewed: number, onto: number): string {
  return `Rebased onto Rev ${onto}: the changes since the previewed Rev ${previewed} touch nothing this change touches or reads, and the script makes the same output there.`;
}

export const AUTO_APPROVAL_NOTE = "Landed without asking: this server runs with --approve auto (a local demo).";

export const autoApproval: ApprovalGate = {
  mode: "auto",
  async decide() {
    return { approved: true, by: "auto" };
  },
};

/** What one apply does that decides its gate. */
export interface GateCall {
  readonly exportsFiles: boolean;
  /** The result changes the model's branch approval rule (#1402). */
  readonly changesBranchApprovals?: boolean;
  /** The result changes Main's automatic branch review submission rule (#4417). */
  readonly changesBranchReviewRules?: boolean;
  /** The result approves and executes a hosted branch merge into Main or a parent branch (#850). */
  readonly approvesBranchMerge?: boolean;
  /** The result confirms/rejects a question resolution proposal into a project decision (#2793). */
  readonly confirmsQuestionDecision?: boolean;
}

/**
 * The gate that decides one apply. `--approve auto` lands changes without
 * asking, except a result that exports files, changes the branch approval
 * or review submission rules, approves and executes a hosted branch merge, or confirms a project
 * question decision: those go through the elicitation gate.
 * The apply asks this gate and the preview reports it (`approvalAsks`), so
 * the two can't disagree.
 */
export function gateFor(gate: ApprovalGate, call: GateCall): ApprovalGate {
  return (call.exportsFiles || call.changesBranchApprovals || call.changesBranchReviewRules || call.approvesBranchMerge || call.confirmsQuestionDecision) && gate.mode === "auto" ? elicitationApproval() : gate;
}

/**
 * What this server does when the result is applied, whatever its risk tier
 * (`ApprovalProposal.tier`, the preview's `approval`) says:
 *
 * - `every_time`: this server asks the person on every apply.
 * - `host_decides`: the host's own approval step decides; only a
 *   `session_allowed` result may ride its "Approve for this session".
 * - `not_asked`: `--approve auto`, a local demo; it lands without asking.
 */
export type ApprovalAsks = "every_time" | "host_decides" | "not_asked";

export function approvalAsks(gate: ApprovalGate, call: GateCall): ApprovalAsks {
  const mode = gateFor(gate, call).mode;
  switch (mode) {
    case "elicitation": return "every_time";
    case "host_decided": return "host_decides";
    case "auto": return "not_asked";
    default: {
      // A new gate mode must say here what it asks, so a preview never guesses.
      const unknown: never = mode;
      throw new Error(`No approval_asks for gate mode ${String(unknown)}.`);
    }
  }
}

/**
 * What a client's elicitation result says. A yes is an accepted form with
 * Approve on; a no is an explicit decline, or a form sent with Approve off.
 * Anything else ("cancel", or a form without the field) is no answer.
 */
export function elicitationAnswer(result: { readonly action: string; readonly content?: Readonly<Record<string, unknown>> | undefined }): "approved" | "declined" | "unanswered" {
  if (result.action === "decline") return "declined";
  if (result.action !== "accept") return "unanswered";
  const approve = result.content?.approve;
  return approve === true ? "approved" : approve === false ? "declined" : "unanswered";
}

/** What the MCP SDK rejects a request with when its time runs out (`ErrorCode.RequestTimeout`). By then it ignores any answer. */
const REQUEST_TIMED_OUT = -32001;

/** Waits for the box's answer. Running out of time is an answer; any other failure is thrown. */
export async function boxAnswer(asked: Promise<Parameters<typeof elicitationAnswer>[0]>): Promise<ApprovalAnswer> {
  try {
    return elicitationAnswer(await asked);
  } catch (err) {
    if (err instanceof Error && "code" in err && err.code === REQUEST_TIMED_OUT) return "timed_out";
    throw err;
  }
}

const APPROVE_SCHEMA = { type: "object" as const, properties: { approve: { type: "boolean" as const, title: "Approve", description: "Land this change" } }, required: ["approve"] };

/**
 * How a tool reaches the person from inside a call when it has only the
 * request (MCP elicitation over the request's own channel). A client that
 * can't ask answers "unsupported".
 */
export function approvalIoFromRequest(extra: unknown): ApprovalIo {
  return {
    answerMs: APPROVAL_IN_CALL_MS,
    async confirm(message) {
      const send = typeof extra === "object" && extra !== null && "sendRequest" in extra ? (extra as { sendRequest: unknown }).sendRequest : undefined;
      if (typeof send !== "function") return "unsupported";
      const { ElicitResultSchema } = await import("@modelcontextprotocol/sdk/types.js");
      try {
        return await boxAnswer((send as (r: unknown, s: typeof ElicitResultSchema, options: { timeout: number }) => Promise<{ action: string; content?: Record<string, unknown> }>)({ method: "elicitation/create", params: { message, requestedSchema: APPROVE_SCHEMA } }, ElicitResultSchema, { timeout: APPROVAL_IN_CALL_MS }));
      } catch (err) {
        if (err instanceof Error && /elicitation/i.test(err.message)) return "unsupported";
        throw err;
      }
    },
  };
}
