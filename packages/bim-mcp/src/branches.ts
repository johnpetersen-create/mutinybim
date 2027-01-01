import { randomUUID } from "node:crypto";
import { partGeometryForChecks } from "@permitzip/bim-editor/contracts/bim/part-geometry";
import { branchAcceptsEdits, branchCreator, branchModelId, openRebaseChild, MODEL_SETTINGS_MERGE_ID, parseBranchModelId, type BranchRef, type MergeConflict, type RecordNotDeleted } from "@permitzip/bim-kernel";
import { MAIN_CANNOT_APPROVE_MERGE_SCRIPT_ERROR, MERGE_INTO_MAIN_SCRIPT_ERROR, mergeProposalChecksAsync, type MergeProposalChecks, type ScriptPullRequest, type ScriptBranchMergeIntoResolution, type ScriptBranchRebaseResolution, type SliceBranchInfo, type SliceBranchProposal } from "@permitzip/bim-script";
import { FORK_MAIN_FROM_BRANCH, type AgentSession, type BranchMergeIntoResult, type BranchReverseMergeResult } from "@permitzip/bim-sync";
import { NO_AREA } from "./area";
import type { Extra } from "./caller";
import type { ModelAccess, ModelArgs, ToolResult } from "./host";

/**
 * Hosted model branching contracts and standalone session helpers for MCP tools.
 *
 * Host applications (such as hosted thread workspaces with durable branch
 * bookmarks) can supply their own `BranchActions` implementation; standalone
 * servers fall back to `sessionBranchActions`, which talks directly to the
 * model server via `branch_create` / `branch_list` / `branch_rebase` / `branch_close` / `merge_preview`
 * and tracks the caller's active branch in memory.
 */

export type AgentBranchResult =
  | {
      readonly status: "started";
      readonly branch: BranchRef;
      readonly thread: "switched" | "no_thread" | "not_switched";
      readonly message: string;
    }
  | {
      readonly status: "checked_out";
      readonly branch: BranchRef | null;
      readonly thread: "switched" | "no_thread" | "not_switched";
      readonly message: string;
    }
  | {
      readonly status: "rebased" | "up_to_date";
      readonly branch: BranchRef;
      readonly previousBaseRevision: number;
      readonly baseRevision: number;
      readonly branchHead: number;
      readonly mainHead: number;
      readonly autoMergedIds: readonly string[];
      /** Records kept as the branch stores them, each with the problem it already had. */
      readonly warnings?: readonly { readonly elementIds: readonly string[]; readonly words: string }[];
      /** Records the branch had deleted that are back, since nothing proves the other line got them from it. */
      readonly notDeleted?: readonly RecordNotDeleted[];
      readonly checkCutShort?: boolean;
      readonly message: string;
    }
  | {
      readonly status: "conflict";
      readonly branch: BranchRef;
      readonly previousBaseRevision: number;
      readonly baseRevision: number;
      readonly branchHead: number;
      readonly mainHead: number;
      readonly autoMergedIds: readonly string[];
      readonly conflicts: readonly MergeConflict[];
      readonly message: string;
    }
  | {
      readonly status: "reopened";
      readonly branch: BranchRef;
      readonly message: string;
    }
  | {
      readonly status: "closed";
      /** The branch as the model server saved it (`state: "closed"`): history kept, read-only. */
      readonly branch: BranchRef;
      /** "switched" when the closed branch was this caller's active branch and the thread went back to Main. */
      readonly thread?: "switched" | "no_thread" | "not_switched";
      readonly message: string;
    }
  | {
      readonly status: "proposed";
      readonly proposalId: string;
      /** True when it replaced this person's earlier proposal for the branch (the same id when nothing changed). */
      readonly refreshed?: boolean;
      /** Count of outdated review decisions expired when updating this proposal to a newer source revision. */
      readonly expiredDecisions?: number;
      readonly message: string;
      /** The automated checks run over what the branch changed, attached to the proposal (absent: the host couldn't tell what changed). Never blocking. */
      readonly checks?: MergeProposalChecks;
    }
  | {
      /** #1339: a branch-to-branch merge: `preview` (nothing saved), `merged`, `conflict` or `up_to_date`. */
      readonly status: "merge_into";
      readonly result: BranchMergeIntoResult;
      readonly message: string;
    }
  | {
      /** #1488: a reviewed merge reversal: `preview` (nothing created), `created` (reversal branch opened, Main unchanged), `conflict` or `already_reversed`. */
      readonly status: "reverse_merge";
      readonly result: BranchReverseMergeResult;
      readonly message: string;
    }
  | {
      /** #850: approval-gated hosted branch merge execution landed on Main or the branch's parent. */
      readonly status: "merged";
      readonly branch: { readonly id: string; readonly name: string; readonly state: string };
      readonly target: { readonly id: string | null; readonly name: string; readonly revision?: number };
      readonly proposalId?: string;
      readonly allLanded: boolean;
      readonly landed: readonly { readonly discipline: string; readonly elementCount: number; readonly revision: number }[];
      readonly waiting: readonly { readonly discipline: string; readonly words: string }[];
      readonly message: string;
    }
  | {
      readonly status: "refused";
      readonly message: string;
      readonly blockers?: readonly string[];
      readonly conflicts?: readonly { readonly elementId: string; readonly words: string }[];
    };

/** The branch actions open to one caller, behind approval. */
export interface CallerBranchActions {
  /**
   * Start a branch from the current session. It never moves the caller's current branch: other agents may
   * share the connection. The result names the branch; the caller opts in with `branch` or `checkout`.
   */
  start(input: {
    readonly session: AgentSession;
    readonly name: string;
    readonly fromVersion?: number;
    /** #1339: the branch to start from (id or exact name) or "main"; absent: the session's own line. */
    readonly from?: string;
  }): Promise<AgentBranchResult>;
  /**
   * Switch this connection onto an existing open branch (by id or name), or "main" to return to Main. Later calls
   * that name no branch read and preview there; an apply still lands only on the line its preview ran on.
   */
  checkout(input: {
    readonly session: AgentSession;
    readonly target: string;
  }): Promise<AgentBranchResult>;
  /** Pull/rebase Main's latest changes into the current open branch, optionally supplying explicit conflict resolutions (`ours` = Main, `theirs` = branch). */
  rebaseFromMain?(input: {
    readonly session: AgentSession;
    readonly summary?: string;
    readonly resolutions?: readonly ScriptBranchRebaseResolution[];
    /** #1339: "parent" (default) or "main". */
    readonly onto?: "parent" | "main";
  }): Promise<AgentBranchResult>;
  /** #1339: merge a branch into another branch (never Main). Optional for custom hosts; the tool falls back to `mergeIntoBranchSession`. */
  mergeInto?(input: MergeIntoSessionInput): Promise<AgentBranchResult>;
  /** #1488: preview or start a reviewed reversal branch for a specific historical merge revision on Main. Optional for custom hosts; falls back to `reverseMergeBranchSession`. */
  reverseMerge?(input: ReverseMergeSessionInput): Promise<AgentBranchResult>;
  /**
   * Close a branch (by id, composite id or exact name): it keeps its history and becomes read-only.
   * Never a delete. Optional for custom hosts; the tool falls back to `closeBranchSession`.
   */
  close?(input: {
    readonly session: AgentSession;
    readonly target: string;
    readonly reason?: string;
  }): Promise<AgentBranchResult>;
  /** Record a proposal for this branch. The proposal does not apply changes. */
  proposeMerge(input: {
    readonly session: AgentSession;
    /** Display only, from the caller's visible branches. */
    readonly parentName?: string | undefined;
    readonly userId: string;
    readonly target?: string;
    readonly summary?: string;
    /** The plan the person approved (from `planProposal`). A host saves exactly it or refuses as stale. */
    readonly plan?: BranchProposalPlan;
  }): Promise<AgentBranchResult>;
  /**
   * What `proposeMerge` would save for the session's branch, read without saving: the preview of
   * `bim_run_script` and the words of its approval. Optional: a host whose review store computes the
   * proposal itself supplies it, and the approved plan is passed back to `proposeMerge`.
   */
  planProposal?(input: { readonly session: AgentSession; readonly target?: string }): Promise<BranchProposalPlanResult>;
  /**
   * #850: what `branches.approveMerge` would approve and land into Main (or the branch's parent),
   * computed read-only without mutating Main, the branch, or any approval records. Refuses
   * conflicts, missing changes, stale proposals, unauthorized actors, and unmet policy blockers.
   */
  planMerge?(input: {
    readonly session: AgentSession;
    readonly branchId: string;
    readonly proposalId?: string;
    readonly userId: string;
  }): Promise<BranchMergePlanResult>;
  /**
   * #850: execute a gated hosted branch merge through the host's authorized
   * merge handler, re-verifying actor identity, merge permissions, policy, zero conflicts, and
   * exact pinned revisions under lock before recording the approval and landing onto Main/parent.
   */
  approveMerge?(input: {
    readonly session: AgentSession;
    readonly plan: BranchMergePlan;
    readonly userId: string;
    /** Set only by the server gate, never accepted from a script. */
    readonly underBranchRule?: true;
    readonly note?: string;
  }): Promise<AgentBranchResult>;
  /**
   * Open merge proposals on the session's model, newest first, each with the automated checks run when it was
   * proposed (a script reads them on the branch's `proposal` in `branches.list`). Optional: a host that keeps
   * no proposals leaves it out.
   */
  proposals?(input: { readonly session: AgentSession; readonly branches?: readonly BranchRef[] }): Promise<readonly MergeProposalRecord[] | BranchProposalsRead>;
  /**
   * The branch revision the session's branch is up for review at, null when it has no open merge proposal, or
   * undefined when `proposeMerge` would be refused or the host can't tell. A save's answer asks this, so it reads
   * the stored record only and never the model. Optional: without it a save says nothing about proposals.
   */
  submittedHead?(input: { readonly session: AgentSession }): Promise<number | null | undefined>;
}

/** A proposal as the host's review store would save it: the branch and target heads and the parts it pins. */
export interface BranchProposalPlan {
  /** Nested destination pinned by a hosted review. Absent for Main. */
  readonly targetId?: string;
  readonly branchId: string;
  readonly branchName: string;
  /** "Main", or the parent branch's name for a nested branch. */
  readonly targetName: string;
  readonly baseRevision: number;
  readonly branchHead: number;
  /** The target's revision the proposal compares against. */
  readonly targetHead: number;
  /** One per part a reviewer decides, with the digest that pins its changes. */
  readonly parts: readonly { readonly discipline: string; readonly elementIds: readonly string[]; readonly deltaDigest: string }[];
  readonly conflicts: readonly { readonly elementId: string; readonly words: string }[];
  /** This person's open proposal for the branch, which saving refreshes. */
  readonly refreshes?: string;
  /** A hosted discussion must keep its identity and version through approval. */
  readonly pull?: { readonly id: string; readonly version: number };
  readonly checksWords?: string;
}
export type BranchProposalPlanResult =
  // Findings describe the preview. Keep them out of the plan that binds approval.
  | { readonly status: "planned"; readonly plan: BranchProposalPlan; readonly checkResults?: ScriptPullRequest["checks"]; readonly left?: Pick<ScriptPullRequest, "notDeleted" | "notDeletedCount" | "checkCutShort"> }
  | { readonly status: "refused"; readonly message: string };

/**
 * #850: exact read-only plan for `branches.approveMerge`, binding the approving human's decision
 * to the exact source branch, target line, base/source/target revisions, part digests, and open
 * proposal/pull request version.
 */
export interface BranchMergePlan {
  readonly branchId: string;
  readonly branchName: string;
  /** Target branch id when merging into a nested parent branch; absent for Main. */
  readonly targetId?: string;
  /** `"Main"`, or the parent branch's name for a nested branch. */
  readonly targetName: string;
  readonly baseRevision: number;
  readonly branchHead: number;
  readonly targetHead: number;
  readonly parts: readonly { readonly discipline: string; readonly elementIds: readonly string[]; readonly deltaDigest: string }[];
  readonly conflicts: readonly { readonly elementId: string; readonly words: string }[];
  /** Existing open proposal or pull request id being approved and merged, if any. */
  readonly proposalId?: string;
  /** Hosted pull request id and discussion version when pinning a native PR. */
  readonly pull?: { readonly id: string; readonly version: number };
  /** True when executing this approval will also record the approving person's approval decision before landing. */
  readonly recordsApproval?: boolean;
  readonly checksWords?: string;
}

export type BranchMergePlanResult =
  | {
      readonly status: "planned";
      readonly plan: BranchMergePlan;
      readonly checkResults?: ScriptPullRequest["checks"];
      readonly left?: Pick<ScriptPullRequest, "notDeleted" | "notDeletedCount" | "checkCutShort">;
    }
  | {
      readonly status: "refused";
      readonly message: string;
      readonly blockers?: readonly string[];
      readonly conflicts?: readonly { readonly elementId: string; readonly words: string }[];
    };

/** Host-provided executor for approval-gated branch merges on standalone/local servers (`sessionBranchActions`). */
export interface BranchMergeExecutor {
  planMerge(input: {
    readonly baseModelId: string;
    readonly branchId: string;
    readonly userId: string;
    readonly proposalId?: string;
  }): Promise<BranchMergePlanResult>;
  approveMerge(input: {
    readonly baseModelId: string;
    readonly plan: BranchMergePlan;
    readonly userId: string;
    /** Set only by the server gate, never accepted from a script. */
    readonly underBranchRule?: true;
    readonly note?: string;
  }): Promise<AgentBranchResult>;
}

/** One review decision recorded against a standalone merge proposal. */
export interface MergeProposalDecision {
  readonly approverId: string;
  readonly decision: "approved" | "declined";
  readonly branchHead: number;
  readonly deltaDigest?: string;
  readonly decidedAt: string;
  readonly note?: string;
}

/** A prior review decision expired when the source branch moved or changed parts (#4417). */
export interface ExpiredMergeProposalDecision extends MergeProposalDecision {
  readonly expiredAt: string;
  readonly expiredAtBranchHead: number;
  readonly reason: string;
}

/** One entry in a merge proposal's preserved revision timeline. */
export interface MergeProposalRevisionEntry {
  readonly branchHead: number;
  readonly mainHead?: number;
  readonly updatedAt: string;
  readonly updatedBy: string;
  readonly summary?: string;
}

/** A merge proposal a host keeps: the branch's proposal as scripts read it, and which branch it is. */
export type MergeProposalRecord = Omit<SliceBranchProposal, "state"> & {
  readonly state?: string;
  readonly branchId: string;
  readonly branchName: string;
  readonly proposedBy: string;
  readonly proposedAt: string;
  readonly updatedAt?: string;
  readonly branchHead: number;
  readonly partDigests?: readonly string[];
  readonly revisionHistory?: readonly MergeProposalRevisionEntry[];
  readonly decisions?: readonly MergeProposalDecision[];
  readonly expiredDecisions?: readonly ExpiredMergeProposalDecision[];
  readonly checks: MergeProposalChecks;
};

/** A host can supply waiting status without making detailed findings available. */
export type BranchProposalInfo = SliceBranchProposal & { readonly branchId: string };
export interface BranchProposalsRead {
  readonly waiting: readonly BranchProposalInfo[];
  /** True only for a complete review store. Standalone servers only see the proposals they made. */
  readonly complete: boolean;
}

type Proposals = readonly MergeProposalRecord[] | BranchProposalsRead;

/** Merge proposals a host keeps, by base model (the standalone servers keep them in memory). */
export interface MergeProposalStore {
  /** Records a proposal; updating an existing open proposal keeps its id and discussion, expires outdated decisions, and stores fresh checks. */
  record(baseModelId: string, proposal: Omit<MergeProposalRecord, "id"> & { readonly id?: string }): MergeProposalRecord;
  /** Attaches a review decision to a branch's open proposal (standalone hosts and tests). */
  recordDecision?(baseModelId: string, branchId: string, decision: MergeProposalDecision): MergeProposalRecord | null;
  /** Open proposals on a model, newest first. */
  list(baseModelId: string): readonly MergeProposalRecord[];
}

/** Most proposals the in-memory store keeps per model (the oldest drop off first). */
export const MAX_STORED_PROPOSALS = 50;

export function createMergeProposalStore(): MergeProposalStore {
  const byModel = new Map<string, MergeProposalRecord[]>();
  return {
    record(baseModelId, proposal) {
      const rows = byModel.get(baseModelId) ?? [];
      const earlier = rows.find((p) => p.branchId === proposal.branchId);
      const now = proposal.updatedAt ?? proposal.proposedAt;
      const digestSet = proposal.partDigests ? new Set(proposal.partDigests) : null;
      const keptDecisions: MergeProposalDecision[] = [];
      const newlyExpired: ExpiredMergeProposalDecision[] = [];
      if (earlier?.decisions?.length) {
        const sourceMoved = earlier.branchHead !== proposal.branchHead;
        const targetMoved = earlier.mainHead !== undefined && proposal.mainHead !== undefined && earlier.mainHead !== proposal.mainHead;
        for (const decision of earlier.decisions) {
          const digestChanged = decision.deltaDigest !== undefined && digestSet !== null && !digestSet.has(decision.deltaDigest);
          const staleApproval = decision.decision === "approved" && (sourceMoved || targetMoved || digestChanged);
          const staleDecline = decision.decision === "declined" && digestChanged;
          if (staleApproval || staleDecline) {
            newlyExpired.push({
              ...decision,
              expiredAt: now,
              expiredAtBranchHead: proposal.branchHead,
              reason: digestChanged
                ? `Expired: reviewed changes changed at Rev ${proposal.branchHead}.`
                : sourceMoved
                  ? `Expired: source branch moved from Rev ${decision.branchHead} to Rev ${proposal.branchHead}.`
                  : `Expired: target branch moved to Rev ${proposal.mainHead}.`,
            });
          } else {
            keptDecisions.push(decision);
          }
        }
      }
      const priorHistory: readonly MergeProposalRevisionEntry[] = earlier?.revisionHistory ?? (earlier
        ? [{
            branchHead: earlier.branchHead,
            ...(earlier.mainHead !== undefined ? { mainHead: earlier.mainHead } : {}),
            updatedAt: earlier.proposedAt,
            updatedBy: earlier.proposedBy,
            ...(earlier.summary ? { summary: earlier.summary } : {}),
          }]
        : []);
      const historyEntry: MergeProposalRevisionEntry = {
        branchHead: proposal.branchHead,
        ...(proposal.mainHead !== undefined ? { mainHead: proposal.mainHead } : {}),
        updatedAt: now,
        updatedBy: proposal.proposedBy,
        ...(proposal.summary ? { summary: proposal.summary } : {}),
      };
      const allExpired = [...(earlier?.expiredDecisions ?? []), ...newlyExpired];
      const saved: MergeProposalRecord = {
        ...proposal,
        id: earlier?.id ?? proposal.id ?? randomUUID(),
        proposedBy: earlier?.proposedBy ?? proposal.proposedBy,
        proposedAt: earlier?.proposedAt ?? proposal.proposedAt,
        updatedAt: now,
        revisionHistory: [...priorHistory, historyEntry],
        ...(keptDecisions.length > 0 ? { decisions: keptDecisions } : {}),
        ...(allExpired.length > 0 ? { expiredDecisions: allExpired } : {}),
      };
      const next = [saved, ...rows.filter((p) => p.branchId !== proposal.branchId)].slice(0, MAX_STORED_PROPOSALS);
      byModel.set(baseModelId, next);
      return saved;
    },
    recordDecision(baseModelId, branchId, decision) {
      const rows = byModel.get(baseModelId) ?? [];
      const existing = rows.find((p) => p.branchId === branchId);
      if (!existing) return null;
      const decisions = [...(existing.decisions ?? []), decision];
      const updated: MergeProposalRecord = { ...existing, decisions };
      byModel.set(baseModelId, rows.map((p) => (p.branchId === branchId ? updated : p)));
      return updated;
    },
    list(baseModelId) {
      return [...(byModel.get(baseModelId) ?? [])];
    },
  };
}

/**
 * What the branch changed: the merge preview's parts when the server previews merges, else the ids changed
 * since the branch base. Null when neither can be read.
 */
async function branchChangedIds(session: AgentSession, branch: BranchRef, preview: { readonly parts: readonly { readonly elementIds: readonly string[] }[] } | null): Promise<readonly string[] | null> {
  if (preview) return [...new Set(preview.parts.flatMap((p) => p.elementIds))].filter((id) => id !== MODEL_SETTINGS_MERGE_ID);
  try {
    const head = session.revision();
    if (head <= branch.baseRevision) return [];
    const ans = await session.request({ type: "changed_between", from: branch.baseRevision, to: head });
    return ans.type === "changed_between_result" ? ans.ids : null;
  } catch {
    return null;
  }
}

/** The branch actions for a caller on a project (resolved after the caller's own checks). */
export type BranchActions = (extra: Extra, projectId: string) => Promise<CallerBranchActions>;

export const NO_BRANCHES_MESSAGE =
  "Branches need a hosted MutinyBIM model server; this server edits Main only.";

/**
 * Said instead of claiming a proposal when the model server doesn't review merges (its welcome
 * didn't advertise `branches:merge`): the same check the editor makes before it offers a merge review.
 */
export const MERGE_REVIEWS_UNAVAILABLE_MESSAGE =
  "Merge reviews aren't available on this model server, so no merge proposal was made. Ask the model server administrator to connect an approval provider. The branch and its work are unchanged.";

/** Said when a host does not configure approval-gated branch merge execution (`branches.approveMerge`). */
export const MERGE_EXECUTION_UNAVAILABLE_MESSAGE =
  "Approval-gated hosted branch merge execution isn't available on this model server, so nothing was merged. Use branches.proposeMerge(ctx) to submit a proposal for review in the editor, or connect a host with merge approval support.";

export const MAIN_CANNOT_APPROVE_MERGE_WORDS = MAIN_CANNOT_APPROVE_MERGE_SCRIPT_ERROR;

/**
 * Validates `model_id` + optional `branch` without rewriting a composite
 * `<base>~<branchId>` `model_id` (preserving composite IDs for hosted apps that
 * route and gate approvals directly by composite `model_id`). Throws if both a
 * composite `model_id` and a conflicting `branch` argument are supplied.
 */
export function validateBranchModelArgs<T extends { readonly model_id: string; readonly branch?: string }>(
  args: T,
): T {
  const explicitBranch = args.branch !== undefined ? args.branch.trim() : undefined;
  const parsed = parseBranchModelId(args.model_id);
  if (!parsed) {
    if (explicitBranch !== undefined && explicitBranch !== args.branch) {
      return { ...args, branch: explicitBranch };
    }
    return args;
  }
  if (explicitBranch !== undefined && explicitBranch.length > 0) {
    if (explicitBranch !== parsed.branchId && explicitBranch !== args.model_id) {
      throw new Error(
        `Conflicting branch targets: model_id "${args.model_id}" already specifies branch "${parsed.branchId}", but branch="${args.branch}" was also passed. Pass the base model_id "${parsed.baseModelId}" with branch="${explicitBranch}", or omit branch.`,
      );
    }
  }
  if (args.branch !== undefined) {
    const rest = { ...args };
    delete (rest as { branch?: string }).branch;
    return rest;
  }
  return args;
}

/**
 * Normalizes `model_id` + optional `branch`: if an agent passes a composite
 * branch model ID like `"demo-site~624678f6c9ef"` directly as `model_id`,
 * gracefully splits it into `{ model_id: "demo-site", branch: "624678f6c9ef" }`
 * unless a conflicting `branch` argument was also supplied.
 */
export function normalizeBranchModelArgs<T extends { readonly model_id: string; readonly branch?: string }>(
  args: T,
): T {
  const validated = validateBranchModelArgs(args);
  const parsed = parseBranchModelId(validated.model_id);
  if (!parsed) return validated;
  return {
    ...validated,
    model_id: parsed.baseModelId,
    branch: parsed.branchId,
  };
}

export type ResolvedBranchTarget =
  | { readonly ok: true; readonly branchId: string | null; readonly branch: BranchRef | null }
  | { readonly ok: false; readonly message: string };

/**
 * Resolves a branch target (`"main"`, branch ID, composite `<base>~<id>`, or
 * case-insensitive branch name) against the model server's known branches.
 */
export function resolveBranchTarget(
  branches: readonly BranchRef[],
  rawTarget: string,
  suggestionsForModelId?: string,
): ResolvedBranchTarget {
  const target = rawTarget.trim();
  if (target.length === 0) {
    return { ok: false, message: 'Branch target must not be empty. Pass a branch id, exact branch name, or "main".' };
  }
  if (target.toLowerCase() === "main") {
    return { ok: true, branchId: null, branch: null };
  }
  const byId = branches.find((b) => b.branchId === target);
  if (byId) return { ok: true, branchId: byId.branchId, branch: byId };

  const composite = parseBranchModelId(target);
  if (composite) {
    // A composite identifies one specific copy. Never reinterpret an old or
    // foreign id as a branch of this model or as a replacement branch's name.
    const byComposite = branches.find((b) => b.modelId === target);
    if (byComposite) return { ok: true, branchId: byComposite.branchId, branch: byComposite };
    return { ok: false, message: "That branch isn't available on this model. Check branches.list(ctx) and preview again." };
  }

  const lower = target.toLowerCase();
  const byName = branches.filter((b) => b.name.toLowerCase() === lower);
  const [named] = byName;
  if (named && byName.length === 1) {
    return { ok: true, branchId: named.branchId, branch: named };
  }
  if (byName.length > 1) {
    const openMatches = byName.filter((b) => branchAcceptsEdits(b.state));
    const [open] = openMatches;
    if (open && openMatches.length === 1) {
      return { ok: true, branchId: open.branchId, branch: open };
    }
    const ids = byName.map((b) => `${b.name} (${b.branchId}, ${b.state})`).join(", ");
    return {
      ok: false,
      message: `Multiple branches match "${target}": ${ids}. Pass the branch id instead.`,
    };
  }

  // Spacing is only a hint. Branches with distinct names must never resolve to each other.
  const open = branches.filter((b) =>
    branchAcceptsEdits(b.state) && (suggestionsForModelId === undefined || b.baseModelId === suggestionsForModelId),
  );
  if (open.some((b) => b.baseModelId !== open[0]?.baseModelId)) {
    return { ok: false, message: "Check branches.list(ctx) on the intended model and preview again with the branch id." };
  }
  const spaced = lower.replace(/\s+/g, " ");
  const similar = open.filter((b) => b.name.trim().toLowerCase().replace(/\s+/g, " ") === spaced);
  const [match] = similar;
  if (match && similar.length === 1) {
    return {
      ok: false,
      message: `No hosted branch "${target}" found. Check the spacing in "${match.name}" (${match.branchId}). If that is the intended branch, preview again with its id.`,
    };
  }
  if (similar.length > 1) {
    return { ok: false, message: `Several open branches match "${target}" with different spacing. Check branches.list(ctx) and preview again with the intended id.` };
  }
  const openSummary =
    open.length > 0
      ? `Open branches: ${open.map((b) => `"${b.name}" (${b.branchId})`).join(", ")}.`
      : "No open hosted branches exist on this model yet.";
  return {
    ok: false,
    message: `No hosted branch "${target}" found. ${openSummary} Pass "main" to target Main.`,
  };
}

/** Preview and apply resolve an explicit source against the caller's current branch list. */
export function resolveBranchSource(
  branches: readonly BranchRef[], from: string, current: BranchRef | null, mergeIntoAvailable: boolean,
): ResolvedBranchTarget {
  const source = resolveBranchTarget(branches, from);
  if (!source.ok) return source;
  if (source.branchId !== (current?.branchId ?? null) && !mergeIntoAvailable) {
    return { ok: false, message: MERGE_INTO_UNAVAILABLE_WORDS };
  }
  if (!source.branch && current) {
    // The welcome may omit the parent. The session's branch list carries it.
    const own = branches.find(b => b.modelId === current.modelId) ?? current;
    if (own.parentBranchId !== undefined) return { ok: false, message: FORK_MAIN_FROM_BRANCH };
  }
  if (source.branch && !branchAcceptsEdits(source.branch.state)) {
    const { name, branchId, state } = source.branch;
    return { ok: false, message: `Branch "${name}" (${branchId}) is ${state}, so a new branch can't start from it.` };
  }
  return source;
}

export const MAIN_CANNOT_CLOSE_MESSAGE =
  "Main can't be closed. Name the branch to close (its id or exact name); see branches.list(ctx).";

/**
 * Resolves `branches.approveMerge`'s branch target (explicit `branch` or current branch)
 * and refuses Main, an unknown or ambiguous branch, a foreign composite id, or a branch
 * already merged or closed.
 */
export function resolveApproveMergeTarget(
  branches: readonly BranchRef[],
  current: BranchRef | null,
  rawBranch: string | undefined,
  baseModelId?: string,
): { readonly ok: true; readonly branch: BranchRef } | { readonly ok: false; readonly message: string } {
  if (rawBranch === undefined) {
    if (!current) {
      return { ok: false, message: "Cannot merge Main into Main. Name the branch to merge with branch, or switch to it first." };
    }
    const live = branches.find((b) => b.modelId === current.modelId) ?? current;
    if (!branchAcceptsEdits(live.state)) {
      return { ok: false, message: `Branch "${live.name}" (${live.branchId}) is ${live.state} and cannot be merged.` };
    }
    return { ok: true, branch: live };
  }
  const trimmed = rawBranch.trim();
  const composite = parseBranchModelId(trimmed);
  if (composite && baseModelId !== undefined && composite.baseModelId !== baseModelId) {
    return { ok: false, message: `"${trimmed}" is a branch of model ${composite.baseModelId}, not ${baseModelId}.` };
  }
  const resolved = resolveBranchTarget(branches, trimmed, baseModelId);
  if (!resolved.ok) return resolved;
  if (!resolved.branch) return { ok: false, message: MAIN_CANNOT_APPROVE_MERGE_WORDS };
  const branch = resolved.branch;
  if ((composite && branch.modelId !== trimmed) || (baseModelId !== undefined && branch.baseModelId !== baseModelId)) {
    return { ok: false, message: "That branch isn't available on this model. Check branches.list(ctx) and preview again." };
  }
  if (!branchAcceptsEdits(branch.state)) {
    return { ok: false, message: `Branch "${branch.name}" (${branch.branchId}) is ${branch.state}; only an open branch can be merged.` };
  }
  return { ok: true, branch };
}

/**
 * Resolves `branches.close`'s target and refuses what can't be closed: Main, an unknown or
 * ambiguous branch, a composite id for another model, or a branch already merged or closed.
 * Whether the caller may close it is the model server's decision (`branch_close`).
 */
export function resolveCloseTarget(
  branches: readonly BranchRef[],
  rawTarget: string,
  baseModelId?: string,
): { readonly ok: true; readonly branch: BranchRef } | { readonly ok: false; readonly message: string } {
  const composite = parseBranchModelId(rawTarget.trim());
  if (composite && baseModelId !== undefined && composite.baseModelId !== baseModelId) {
    return { ok: false, message: `"${rawTarget.trim()}" is a branch of model ${composite.baseModelId}, not ${baseModelId}.` };
  }
  const resolved = resolveBranchTarget(branches, rawTarget, baseModelId);
  if (!resolved.ok) return resolved;
  if (!resolved.branch) return { ok: false, message: MAIN_CANNOT_CLOSE_MESSAGE };
  const branch = resolved.branch;
  // Never interpret a composite id as a name if access to the original target changed.
  if ((composite && branch.modelId !== rawTarget.trim()) || (baseModelId !== undefined && branch.baseModelId !== baseModelId)) {
    return { ok: false, message: "That branch isn't available on this model. Check branches.list(ctx) and preview again." };
  }
  if (!branchAcceptsEdits(branch.state)) {
    return { ok: false, message: `Branch "${branch.name}" (${branch.branchId}) is already ${branch.state}; only an open branch can be closed.` };
  }
  return { ok: true, branch };
}

/** An unsupported host has no branches. A failed list on a capable host tells us nothing about which branches exist. */
export async function listSessionBranches(session: Pick<AgentSession, "branchesAvailable" | "request">): Promise<readonly BranchRef[]> {
  if (!session.branchesAvailable()) return [];
  const reply = await session.request({ type: "branch_list" });
  if (reply.type === "branches") return reply.branches;
  const reason = reply.type === "request_refused" ? reply.reason : "The model server sent an unexpected reply. Try again.";
  throw new Error(`Could not list branches. ${reason}`);
}

/**
 * The branch a caller names, by id or by name, on the model a session is open on: null for Main. The server lists only
 * the branches this caller may see, so one they can't see reads like one that doesn't exist. Every host asks here.
 * Open the session with `NO_AREA`: this reads no element.
 */
export async function branchIdNamed(session: AgentSession, name: string): Promise<string | null> {
  if (!session.branchesAvailable()) throw new Error(`This model server does not support hosted branches; cannot target branch "${name}".`);
  const resolved = resolveBranchTarget(await listSessionBranches(session), name);
  if (!resolved.ok) throw new Error(resolved.message);
  return resolved.branchId;
}

/**
 * Where a branch's revision numbers start: its parent and the parent's revision. Null on Main.
 *
 * A rebase folds the branch's own revisions and counts again from the parent's, so the same number can come back
 * with other work under it. A rebase always moves the start to a later revision, or to another parent once its own
 * has merged. An edit or an undo never moves it. So a revision and this together name one state of the branch.
 *
 * `known`: the server's branch list, which names each branch's parent (the session's own record doesn't).
 */
export function branchStartOf(branch: BranchRef | null | undefined, known: readonly BranchRef[]): string | null {
  if (!branch) return null;
  const parent = known.find((b) => b.branchId === branch.branchId)?.parentBranchId;
  return `${parent ?? "main"}@${branch.baseRevision}`;
}

export const BRANCH_REBASED = "The branch was rebased since the preview, so its revisions are numbered again and the preview's base revision is other work now.";

/**
 * Read the start for the model snapshot taken before awaiting the branch list.
 * The list can have moved on before the session sees the update, or the session
 * can move while the list is in flight. Return undefined on disagreement.
 */
export function branchStartAtRead(branch: BranchRef | null, known: readonly BranchRef[], current: BranchRef | null): string | null | undefined {
  if (branch?.modelId !== current?.modelId || branch?.baseRevision !== current?.baseRevision) return undefined;
  if (!branch) return null;
  const listed = known.find((b) => b.branchId === branch.branchId);
  if (listed && (listed.modelId !== branch.modelId || listed.baseRevision !== branch.baseRevision)) return undefined;
  return branchStartOf(branch, listed ? [listed] : []);
}

/** `branchStartOf` for the line a session is on. Main asks the server nothing. */
export async function sessionBranchStart(session: AgentSession): Promise<string | null> {
  const branch = session.branch?.() ?? null;
  if (!branch) return null;
  const known = typeof session.branchesAvailable === "function" ? await listSessionBranches(session) : [];
  const start = branchStartAtRead(branch, known, session.branch?.() ?? null);
  if (start === undefined) throw new Error(BRANCH_REBASED);
  return start;
}

/** Converts a kernel `BranchRef` to the script slice's branch metadata shape. */
export function toSliceBranchInfo(ref: BranchRef, proposals: Proposals = []): SliceBranchInfo {
  // Only an open branch has an open proposal: one merged or closed since has nothing left to review.
  const waiting = "waiting" in proposals ? proposals.waiting : proposals;
  const record = branchAcceptsEdits(ref.state) ? waiting.find((p) => p.branchId === ref.branchId) : undefined;
  const proposal: SliceBranchProposal | undefined = record
    ? {
        id: record.id,
        state: record.state ?? "open",
        ...(record.summary ? { summary: record.summary } : {}),
        ...(record.proposedBy !== undefined ? { proposedBy: record.proposedBy } : {}),
        ...(record.proposedAt !== undefined ? { proposedAt: record.proposedAt } : {}),
        ...(record.branchHead !== undefined ? { branchHead: record.branchHead } : {}),
        ...(record.mainHead !== undefined ? { mainHead: record.mainHead } : {}),
        ...(record.checks ? { checks: record.checks } : {}),
      }
    : undefined;
  const known = !branchAcceptsEdits(ref.state) || proposal || ("complete" in proposals && proposals.complete);
  return {
    id: ref.branchId,
    name: ref.name,
    state: ref.state,
    baseRevision: ref.baseRevision,
    parentId: ref.parentBranchId ?? null,
    ...(known ? { proposal: proposal ?? null } : {}),
  };
}

/** Only branches returned by the latest authorized list may carry derived findings.
 * A cached welcome still identifies the current copy when the list is unavailable.
 */
export function sliceBranchContext(current: BranchRef | null, visible: readonly BranchRef[], proposals: Proposals = [], viewerId?: string) {
  const complete = "complete" in proposals && proposals.complete;
  const byBranch = new Map<string, BranchProposalInfo>();
  // The newest record comes first. Index once, including on large hosted branch lists.
  for (const record of "waiting" in proposals ? proposals.waiting : proposals) {
    if (!byBranch.has(record.branchId)) byBranch.set(record.branchId, { ...record, state: record.state ?? "open" });
  }
  const branches = visible.map((b) => {
    const found = byBranch.get(b.branchId);
    const info = toSliceBranchInfo(b, { waiting: found ? [found] : [], complete });
    return viewerId ? { ...info, mine: branchCreator(b, viewerId).mine } : info;
  });
  const index = current ? visible.findIndex((b) => b.modelId === current.modelId) : -1;
  return { branches, branch: current ? branches[index] ?? toSliceBranchInfo(current) : null };
}

/**
 * The current branch of each MCP connection (in memory, for standalone servers), read by every call that names
 * no branch. Every agent sharing a connection shares this entry, so only an explicit `branches.checkout` (or
 * closing the current branch) writes it; `branches.create` never does, and an apply never follows it.
 */
export interface ActiveBranchStore {
  get(callerKey: string, baseModelId: string): string | null;
  set(callerKey: string, baseModelId: string, branchId: string | null): void;
}

export function createActiveBranchStore(): ActiveBranchStore {
  const byCaller = new Map<string, Map<string, string>>();
  return {
    get(callerKey, baseModelId) {
      return byCaller.get(callerKey)?.get(baseModelId) ?? null;
    },
    set(callerKey, baseModelId, branchId) {
      let models = byCaller.get(callerKey);
      if (!models) {
        if (branchId === null) return;
        models = new Map();
        byCaller.set(callerKey, models);
      }
      if (branchId === null) {
        models.delete(baseModelId);
        if (models.size === 0) byCaller.delete(callerKey);
      } else {
        models.set(baseModelId, branchId);
      }
    },
  };
}

export function callerBranchKey(extra: unknown): string {
  const rec = extra && typeof extra === "object" ? (extra as { sessionId?: unknown; authInfo?: { clientId?: unknown } }) : null;
  const sessionId = typeof rec?.sessionId === "string" && rec.sessionId.length > 0 ? rec.sessionId : null;
  if (sessionId) return `session:${sessionId}`;
  const clientId = typeof rec?.authInfo?.clientId === "string" && rec.authInfo.clientId.length > 0 ? rec.authInfo.clientId : null;
  if (clientId) return `client:${clientId}`;
  return "default";
}

function baseModelIdOf(session: AgentSession): string {
  const modelId = session.model().modelId;
  return parseBranchModelId(modelId)?.baseModelId ?? modelId;
}

/** Pull/rebase Main's latest changes into the current open branch on `session`. */
export async function rebaseBranchSession(input: {
  readonly session: AgentSession;
  readonly summary?: string;
  readonly resolutions?: readonly ScriptBranchRebaseResolution[];
  readonly onto?: "parent" | "main";
}): Promise<AgentBranchResult> {
  const { session, summary, resolutions, onto } = input;
  if (!session.branchesAvailable()) {
    return { status: "refused", message: NO_BRANCHES_MESSAGE };
  }
  const current = session.branch();
  if (!current) {
    return {
      status: "refused",
      message: "Cannot rebase Main onto Main. Create or switch to an open hosted branch first.",
    };
  }
  if (!branchAcceptsEdits(current.state)) {
    return {
      status: "refused",
      message: `Branch "${current.name}" (${current.branchId}) is ${current.state} and cannot be rebased.`,
    };
  }
  // A server that reads `onto` decides it (a branch whose parent already merged into Main rebases onto Main);
  // an older one would rebase onto the parent, so it is refused here.
  if (onto === "main" && current.parentBranchId !== undefined && !session.mergeIntoAvailable()) {
    return { status: "refused", message: REBASE_ONTO_MAIN_NESTED_WORDS };
  }
  const reply = await session.request({
    type: "branch_rebase",
    ...(resolutions && resolutions.length > 0 ? { resolutions: [...resolutions] } : {}),
    // Sent only to a server that reads it; an older server rebases onto the parent (Main) either way.
    ...(onto !== undefined && session.mergeIntoAvailable() ? { onto } : {}),
  });
  if (reply.type === "request_refused") {
    return { status: "refused", message: reply.reason };
  }
  if (reply.type !== "branch_rebase_result") {
    return { status: "refused", message: `Unexpected model server reply (${reply.type}) while rebasing branch "${current.name}".` };
  }
  const note = summary ? ` (${summary})` : "";
  if (reply.status === "conflict") {
    return {
      status: "conflict",
      branch: reply.branch,
      previousBaseRevision: reply.previousBaseRevision,
      baseRevision: reply.baseRevision,
      branchHead: reply.branchHead,
      mainHead: reply.mainHead,
      autoMergedIds: reply.autoMergedIds,
      conflicts: reply.conflicts,
      message: `${reply.message}${note}`,
    };
  }
  return {
    status: reply.status,
    branch: reply.branch,
    previousBaseRevision: reply.previousBaseRevision,
    baseRevision: reply.baseRevision,
    branchHead: reply.branchHead,
    mainHead: reply.mainHead,
    autoMergedIds: reply.autoMergedIds,
    ...(reply.warnings && reply.warnings.length > 0 ? { warnings: reply.warnings } : {}),
    ...(reply.notDeleted && reply.notDeleted.length > 0 ? { notDeleted: reply.notDeleted } : {}),
    ...(reply.checkCutShort ? { checkCutShort: true } : {}),
    message: `${reply.message}${note}`,
  };
}

/**
 * Whether `branch` now goes to Main: it started from Main, or every branch above it already merged
 * into its own parent up to Main (re-parent on merge). A parent missing from the list answers no;
 * the model server decides again either way.
 */
export function parentLineMergedIntoMain(branch: BranchRef, known: readonly BranchRef[]): boolean {
  if (branch.parentBranchId === undefined) return true;
  const byId = new Map<string, BranchRef>();
  for (const ref of known) if (ref.baseModelId === branch.baseModelId) byId.set(ref.branchId, ref);
  const seen = new Set([branch.branchId]);
  for (let at = branch; at.parentBranchId !== undefined;) {
    const parent = byId.get(at.parentBranchId);
    if (!parent || parent.state !== "merged" || seen.has(parent.branchId)) return false;
    seen.add(parent.branchId);
    at = parent;
  }
  return true;
}

/**
 * Find a visible copy that still depends on this fork, including through merged
 * intermediates. The authority still checks the full lineage when saving.
 */
export function rebaseChildRefusal(branch: BranchRef, known: readonly BranchRef[]): string | null {
  const child = openRebaseChild(branch, known);
  return child ? `Cannot rebase while the open child copy ${JSON.stringify(child.name)} (${child.branchId}) depends on this branch's history. Review its changes, then merge it or close it if unneeded before rebasing.` : null;
}

export const REBASE_ONTO_MAIN_NESTED_WORDS =
  "This branch was started from another branch, so it rebases onto that branch. Merge it into its parent (branches.mergeInto), or start a branch from Main for work that goes straight to Main.";
export const MERGE_INTO_UNAVAILABLE_WORDS =
  "Merging one branch into another isn't available on this model server yet. Ask your administrator to update the server.";
export const MERGE_INTO_MAIN_WORDS = MERGE_INTO_MAIN_SCRIPT_ERROR;

export interface MergeIntoSessionInput {
  readonly session: AgentSession;
  /** Source branch (id or exact name); absent: the session's branch. */
  readonly source?: string;
  readonly target: string;
  readonly summary?: string;
  readonly resolutions?: readonly ScriptBranchMergeIntoResolution[];
  readonly includeIds?: readonly string[];
  readonly closeSource?: boolean;
  /** true: plan only, nothing saved. */
  readonly preview: boolean;
  /** For an apply: the heads the person approved; a moved branch is refused. */
  /** A rebase can bring the same head back with other work under it, so where the numbers start is checked too. */
  readonly expect?: { readonly sourceHead: number; readonly targetHead: number; readonly sourceStart?: string | undefined; readonly targetStart?: string | undefined };
}

/** Resolves a merge's source and target to branch ids, refusing Main as a target in words. */
export function resolveMergeIntoTargets(
  branches: readonly BranchRef[],
  current: BranchRef | null,
  source: string | undefined,
  target: string,
): { readonly ok: true; readonly source: BranchRef; readonly target: BranchRef } | { readonly ok: false; readonly message: string } {
  if (target.trim().toLowerCase() === "main") return { ok: false, message: MERGE_INTO_MAIN_WORDS };
  const to = resolveBranchTarget(branches, target);
  if (!to.ok) return to;
  if (!to.branch) return { ok: false, message: MERGE_INTO_MAIN_WORDS };
  let from: BranchRef | null = null;
  if (source === undefined) {
    from = current ? (branches.find((b) => b.branchId === current.branchId) ?? current) : null;
    if (!from) return { ok: false, message: "This session is on Main. Name the branch to merge with source, or switch to it first." };
  } else {
    const resolved = resolveBranchTarget(branches, source);
    if (!resolved.ok) return resolved;
    if (!resolved.branch) return { ok: false, message: "Main isn't merged into a branch. Pull Main's changes with branches.rebase(ctx) on the branch instead." };
    from = resolved.branch;
  }
  if (from.branchId === to.branch.branchId) return { ok: false, message: "A branch can't be merged into itself. Pick a different target branch." };
  if (!branchAcceptsEdits(to.branch.state)) return { ok: false, message: `Branch "${to.branch.name}" (${to.branch.branchId}) is ${to.branch.state}, so nothing can be merged into it.` };
  if (!branchAcceptsEdits(from.state)) return { ok: false, message: `Branch "${from.name}" (${from.branchId}) is ${from.state}; only an open branch's work can be merged.` };
  return { ok: true, source: from, target: to.branch };
}

/** Merge a branch into another branch through the model server (`branch_merge_into`, #1339). */
export async function mergeIntoBranchSession(input: MergeIntoSessionInput): Promise<AgentBranchResult> {
  const { session } = input;
  if (!session.branchesAvailable()) return { status: "refused", message: NO_BRANCHES_MESSAGE };
  if (!session.mergeIntoAvailable()) return { status: "refused", message: MERGE_INTO_UNAVAILABLE_WORDS };
  const resolved = resolveMergeIntoTargets(await listSessionBranches(session), session.branch(), input.source, input.target);
  if (!resolved.ok) return { status: "refused", message: resolved.message };
  const reply = await session.request({
    type: "branch_merge_into",
    source: resolved.source.branchId,
    target: resolved.target.branchId,
    ...(input.preview ? { preview: true } : {}),
    ...(input.summary ? { summary: input.summary } : {}),
    ...(input.resolutions && input.resolutions.length > 0 ? { resolutions: input.resolutions.map(r => "elementIds" in r ? { choose: r.choose, elementIds: [...r.elementIds] } : r) } : {}),
    ...(input.includeIds !== undefined ? { includeIds: [...input.includeIds] } : {}),
    ...(input.closeSource ? { closeSource: true } : {}),
    ...(input.expect ? { expect: input.expect } : {}),
  });
  if (reply.type === "request_refused") return { status: "refused", message: reply.reason };
  if (reply.type !== "branch_merge_into_result") {
    return { status: "refused", message: `Unexpected model server reply (${reply.type}) while merging "${resolved.source.name}" into "${resolved.target.name}".` };
  }
  return { status: "merge_into", result: reply, message: reply.message };
}

export interface ReverseMergeSessionInput {
  readonly session: AgentSession;
  readonly revision: number;
  readonly preview?: boolean;
  readonly name?: string;
  readonly summary?: string;
  readonly expectMainHead?: number;
}

export const REVERSE_MERGE_UNAVAILABLE_WORDS =
  "Reversing a merge from history isn't available on this model server yet. Ask your administrator to update the server.";

/** Preview or start a reviewed reversal branch for a Main merge revision (`branch_reverse_merge`, #1488). */
export async function reverseMergeBranchSession(input: ReverseMergeSessionInput): Promise<AgentBranchResult> {
  const { session } = input;
  if (!session.branchesAvailable()) return { status: "refused", message: NO_BRANCHES_MESSAGE };
  if (!session.reverseMergeAvailable()) return { status: "refused", message: REVERSE_MERGE_UNAVAILABLE_WORDS };
  const reply = await session.request({
    type: "branch_reverse_merge",
    revision: input.revision,
    ...(input.preview ? { preview: true } : {}),
    ...(input.name ? { name: input.name } : {}),
    ...(input.summary ? { summary: input.summary } : {}),
    ...(input.expectMainHead !== undefined ? { expectMainHead: input.expectMainHead } : {}),
  });
  if (reply.type === "request_refused") return { status: "refused", message: reply.reason };
  if (reply.type !== "branch_reverse_merge_result") {
    return { status: "refused", message: `Unexpected model server reply (${reply.type}) while reversing merge Rev ${input.revision}.` };
  }
  return { status: "reverse_merge", result: reply, message: reply.message };
}

/** Only an exact id in this model can restore a closed branch. Names are reusable. */
export function resolveReopenTarget(
  branches: readonly BranchRef[], target: string, baseModelId: string,
): ReturnType<typeof resolveCloseTarget> {
  const branch = branches.find(b => b.branchId === target && b.baseModelId === baseModelId);
  if (!branch || branch.state !== "closed") {
    return { ok: false, message: "Choose the exact id of a closed branch from branches.list(ctx)." };
  }
  if (branches.some(b => b.baseModelId === baseModelId && branchAcceptsEdits(b.state) && b.name.toLowerCase() === branch.name.toLowerCase())) {
    return { ok: false, message: "An open branch already uses that name. Resolve the name conflict before reopening." };
  }
  if (branch.parentBranchId && branches.some(b => b.branchId === branch.parentBranchId && b.state === "closed")) {
    return { ok: false, message: "Reopen the closed parent branch first." };
  }
  return { ok: true, branch };
}

export async function reopenBranchSession(session: AgentSession, target: string): Promise<AgentBranchResult> {
  if (!session.branchReopenAvailable?.() || session.branch()) {
    return { status: "refused", message: "Reopen from Main on a model server that supports reopening." };
  }
  const resolved = resolveReopenTarget(await listSessionBranches(session), target, baseModelIdOf(session));
  if (!resolved.ok) return { status: "refused", message: resolved.message };
  const reply = await session.request({ type: "branch_reopen", branchId: target });
  if (reply.type === "request_refused") return { status: "refused", message: reply.reason };
  if (reply.type !== "branch_saved" || reply.branch.state !== "open" || reply.branch.modelId !== resolved.branch.modelId || reply.branch.branchId !== target) {
    return { status: "refused", message: "The model server did not confirm reopening the selected branch. Check branches.list(ctx)." };
  }
  return {
    status: "reopened", branch: reply.branch,
    message: `Reopened "${reply.branch.name}" (${target}) with its history. Main is unchanged.`,
  };
}

/**
 * Close a branch through the model server (`branch_close`). The server checks the caller may edit
 * that branch and that it is still open; a closed branch keeps its history and refuses edits.
 */
export async function closeBranchSession(input: {
  readonly session: AgentSession;
  readonly target: string;
  readonly reason?: string;
}): Promise<AgentBranchResult> {
  const { session, target, reason } = input;
  if (!session.branchesAvailable()) {
    return { status: "refused", message: NO_BRANCHES_MESSAGE };
  }
  const resolved = resolveCloseTarget(await listSessionBranches(session), target, baseModelIdOf(session));
  if (!resolved.ok) return { status: "refused", message: resolved.message };
  const reply = await session.request({ type: "branch_close", branchId: resolved.branch.branchId });
  if (reply.type === "request_refused") {
    return { status: "refused", message: reply.reason };
  }
  if (reply.type !== "branch_saved") {
    return { status: "refused", message: `Unexpected model server reply (${reply.type}) while closing branch "${resolved.branch.name}".` };
  }
  const note = reason ? ` (${reason})` : "";
  return {
    status: "closed",
    branch: reply.branch,
    message: `Closed branch "${reply.branch.name}" (${reply.branch.branchId})${note}. Its history is kept and it is now read-only; nothing was deleted.`,
  };
}

/**
 * Built-in standalone `BranchActions` that talks directly to the model server
 * over `AgentSession` (`branch_create`, `branch_list`, `branch_rebase`, `merge_preview`)
 * and optionally tracks the caller's active branch in an in-memory store.
 */
export function sessionBranchActions(
  store?: ActiveBranchStore,
  proposals: MergeProposalStore = createMergeProposalStore(),
  mergeExecutor?: BranchMergeExecutor,
): BranchActions {
  return async (extra, projectId) => {
    const key = callerBranchKey(extra);
    // Model and branch ids can repeat across projects on the same host.
    const proposalScope = (session: AgentSession) => JSON.stringify([projectId, baseModelIdOf(session)]);
    return {
      async start({ session, name, fromVersion, from }) {
        if (!session.branchesAvailable()) {
          return { status: "refused", message: NO_BRANCHES_MESSAGE };
        }
        let fromId: string | undefined;
        if (from !== undefined) {
          const resolved = resolveBranchSource(await listSessionBranches(session), from, session.branch(), session.mergeIntoAvailable());
          if (!resolved.ok) return { status: "refused", message: resolved.message };
          fromId = resolved.branchId ?? "main";
        }
        const reply = await session.request({
          type: "branch_create",
          name,
          ...(fromVersion !== undefined ? { fromRevision: fromVersion } : {}),
          ...(fromId !== undefined && session.mergeIntoAvailable() ? { from: fromId } : {}),
        });
        if (reply.type === "request_refused") {
          return { status: "refused", message: reply.reason };
        }
        if (reply.type !== "branch_saved") {
          return { status: "refused", message: `Unexpected model server reply (${reply.type}) while creating branch "${name}".` };
        }
        // Creating a branch never moves the connection's current branch: every agent sharing this
        // connection keeps its target. The caller opts in with `branch` or an explicit checkout.
        return {
          status: "started",
          branch: reply.branch,
          thread: store ? "not_switched" : "no_thread",
          message: `Created branch "${reply.branch.name}" (${reply.branch.branchId}) from ${reply.branch.parentBranchId ? `branch ${reply.branch.parentBranchId}` : "Main"} Rev ${reply.branch.baseRevision}.` +
            ` This connection's active branch has not changed. To work on the new branch, pass branch: "${reply.branch.branchId}" (or model_id "${baseModelIdOf(session)}~${reply.branch.branchId}"), or check it out with branches.checkout.`,
        };
      },

      async checkout({ session, target }) {
        if (!session.branchesAvailable()) {
          return { status: "refused", message: NO_BRANCHES_MESSAGE };
        }
        const known = await listSessionBranches(session);
        const resolved = resolveBranchTarget(known, target);
        if (!resolved.ok) {
          return { status: "refused", message: resolved.message };
        }
        if (resolved.branch && !branchAcceptsEdits(resolved.branch.state)) {
          return {
            status: "refused",
            message: `Branch "${resolved.branch.name}" (${resolved.branch.branchId}) is ${resolved.branch.state} and cannot be checked out for edits.`,
          };
        }
        const baseId = baseModelIdOf(session);
        if (store) {
          store.set(key, baseId, resolved.branchId);
        }
        return {
          status: "checked_out",
          branch: resolved.branch,
          thread: store ? "switched" : "no_thread",
          message: resolved.branch
            ? `Switched active branch to "${resolved.branch.name}" (${resolved.branch.branchId}).`
            : "Switched active branch to Main.",
        };
      },

      async rebaseFromMain({ session, summary, resolutions, onto }) {
        return rebaseBranchSession({
          session,
          ...(summary !== undefined ? { summary } : {}),
          ...(resolutions && resolutions.length > 0 ? { resolutions } : {}),
          ...(onto !== undefined ? { onto } : {}),
        });
      },

      mergeInto: mergeIntoBranchSession,
      reverseMerge: reverseMergeBranchSession,

      async close({ session, target, reason }) {
        const result = await closeBranchSession({ session, target, ...(reason !== undefined ? { reason } : {}) });
        if (result.status !== "closed") return result;
        const baseId = baseModelIdOf(session);
        if (store && store.get(key, baseId) === result.branch.branchId) {
          // The closed branch refuses edits; this thread's next script runs on Main.
          store.set(key, baseId, null);
          return { ...result, thread: "switched", message: `${result.message} This session is back on Main.` };
        }
        return { ...result, thread: store ? "not_switched" : "no_thread" };
      },

      async proposeMerge({ session, target, summary, userId, parentName }) {
        if (!session.branchesAvailable()) {
          return { status: "refused", message: NO_BRANCHES_MESSAGE };
        }
        const current = session.branch();
        if (!current) {
          return {
            status: "refused",
            message: "Cannot propose a merge from Main. Create or switch to a hosted branch first.",
          };
        }
        if (!branchAcceptsEdits(current.state)) {
          return {
            status: "refused",
            message: `Branch "${current.name}" (${current.branchId}) is ${current.state} and cannot be proposed for merge.`,
          };
        }
        // No one could review or land a proposal the server can't take: never record one.
        if (!session.mergeAvailable()) {
          return { status: "refused", message: MERGE_REVIEWS_UNAVAILABLE_MESSAGE };
        }
        let targetId: string | undefined;
        let destinationName = parentName ?? "its parent";
        if (target !== undefined) {
          const visible = await listSessionBranches(session);
          const resolved = resolveBranchTarget(visible, target);
          if (!resolved.ok) return { status: "refused", message: resolved.message };
          if (resolved.branch) {
            if (!branchAcceptsEdits(resolved.branch.state)) {
              return { status: "refused", message: `Destination branch "${resolved.branch.name}" (${resolved.branch.branchId}) is ${resolved.branch.state}. Choose an open sibling branch from the same parent.` };
            }
            targetId = resolved.branch.branchId;
            destinationName = `"${resolved.branch.name}"`;
          } else {
            destinationName = "Main";
          }
        }
        const revision = session.revision();
        const answer = await session.mergeRequest({ type: "merge_preview", ...(targetId ? { targetId } : {}) });
        if (answer.type === "merge_refused") {
          return { status: "refused", message: answer.message };
        }
        const preview = answer.type === "merge_preview_result" ? answer.preview : null;
        if (targetId && preview && preview.targetId !== targetId) {
          return { status: "refused", message: `This model server could not preview a merge into ${destinationName}.` };
        }
        await partGeometryForChecks(session.model());
        // Check the branch head. Findings do not prevent recording the proposal.
        const changed = await branchChangedIds(session, current, preview);
        const head = session.model();
        const live = session.branch();
        // The changed ids and findings have to describe the same branch revision.
        // Neither the preview request nor the history fallback holds a lock.
        if (!live || live.modelId !== current.modelId || !branchAcceptsEdits(live.state) ||
            head.modelId !== current.modelId || head.revision !== revision ||
            (preview && (preview.branchId !== current.branchId || preview.branchHead !== revision))) {
          return { status: "refused", message: "The branch changed while preparing the proposal. Preview it again." };
        }
        const checks = await mergeProposalChecksAsync(head, changed, preview ? { comparison: preview, removedOpeningHostIds: preview.removedOpeningHostIds } : {});
        // A branch can advance while the checker yields between sheet batches.
        const after = session.branch();
        if (!after || after.modelId !== current.modelId || !branchAcceptsEdits(after.state) || session.revision() !== revision) {
          return { status: "refused", message: "The branch changed while preparing the proposal. Preview it again." };
        }
        const note = summary ? ` (${summary})` : "";
        const scopeKey = proposalScope(session);
        const earlier = proposals.list(scopeKey).find((p) => p.branchId === current.branchId);
        const saved = proposals.record(scopeKey, {
          branchId: current.branchId,
          branchName: current.name,
          ...(summary ? { summary } : {}),
          proposedBy: userId,
          proposedAt: new Date().toISOString(),
          branchHead: revision,
          ...(preview ? { mainHead: preview.mainHead, partDigests: preview.parts.map((p) => p.deltaDigest) } : {}),
          checks,
        });
        const expiredDecisions = (saved.expiredDecisions?.length ?? 0) - (earlier?.expiredDecisions?.length ?? 0);
        const verb = earlier ? "updated the existing review proposal" : "recorded a proposal";
        const expiredWords = expiredDecisions > 0
          ? ` Expired ${expiredDecisions} outdated review decision${expiredDecisions === 1 ? "" : "s"}.`
          : "";
        return {
          status: "proposed",
          proposalId: saved.id,
          refreshed: Boolean(earlier),
          ...(expiredDecisions > 0 ? { expiredDecisions } : {}),
          message: `This server ${verb} to merge branch "${current.name}" (${current.branchId}) into ${destinationName}${note}. No model changes were applied.${expiredWords}` +
            ` Automated checks: ${checks.words} Check the target branch rules before merging.`,
          checks,
        };
      },

      async proposals({ session }) {
        return proposals.list(proposalScope(session));
      },

      async submittedHead({ session }) {
        const branch = session.branch();
        if (!branch || !session.mergeAvailable()) return undefined;
        const open = proposals.list(proposalScope(session)).find((p) => p.branchId === branch.branchId);
        return open ? open.branchHead : null;
      },

      ...(mergeExecutor
        ? {
            async planMerge({ session, branchId, proposalId, userId }) {
              if (!session.branchesAvailable()) return { status: "refused", message: NO_BRANCHES_MESSAGE };
              if (!session.mergeAvailable()) return { status: "refused", message: MERGE_REVIEWS_UNAVAILABLE_MESSAGE };
              return mergeExecutor.planMerge({ baseModelId: baseModelIdOf(session), branchId, userId, ...(proposalId ? { proposalId } : {}) });
            },
            async approveMerge({ session, plan, userId, note, underBranchRule }) {
              if (!session.branchesAvailable()) return { status: "refused", message: NO_BRANCHES_MESSAGE };
              if (!session.mergeAvailable()) return { status: "refused", message: MERGE_REVIEWS_UNAVAILABLE_MESSAGE };
              const result = await mergeExecutor.approveMerge({ baseModelId: baseModelIdOf(session), plan, userId, ...(underBranchRule ? { underBranchRule } : {}), ...(note ? { note } : {}) });
              if (result.status === "merged" && result.allLanded && store && store.get(key, baseModelIdOf(session)) === plan.branchId) {
                store.set(key, baseModelIdOf(session), null);
              }
              return result;
            },
          }
        : {}),
    };
  };
}

const BRANCH_ROUTED = Symbol.for("@permitzip/bim-mcp/branch-routed");

type BranchRoutableHost = {
  readonly withModel?: ModelAccess["withModel"];
  readonly withArea?: ModelAccess["withArea"];
  readonly edit?: ModelAccess["edit"];
};

type ProbeOpener = <T>(
  extra: unknown,
  args: { project_id: string; model_id: string; branch?: string },
  work: (session: AgentSession) => Promise<T>,
) => Promise<T>;

function isToolResultLike(value: unknown): value is ToolResult {
  return typeof value === "object" && value !== null && Array.isArray((value as ToolResult).content);
}

function toolResultErrorText(result: ToolResult): string {
  const first = result.content[0];
  return first && first.type === "text" && first.text.trim().length > 0
    ? first.text
    : "Failed to open model session while resolving branch target.";
}

function makeProbeOpener(host: BranchRoutableHost): ProbeOpener | null {
  if (host.withModel) {
    const open = host.withModel.bind(host);
    return (extra, args, work) => open(extra, { ...args, level: NO_AREA }, work);
  }
  if (host.withArea) {
    const openArea = host.withArea.bind(host);
    return async <T>(
      extra: unknown,
      args: { project_id: string; model_id: string; branch?: string },
      work: (session: AgentSession) => Promise<T>,
    ): Promise<T> => {
      let ran = false;
      let outcome!: T;
      const res = await openArea(extra, args, async (session) => {
        ran = true;
        outcome = await work(session);
        return outcome;
      });
      if (ran) return outcome;
      if (isToolResultLike(res)) throw new Error(toolResultErrorText(res));
      return res;
    };
  }
  return null;
}

async function resolveRoutedModelArgs<T extends ModelArgs>(
  openProbe: ProbeOpener | null,
  extra: unknown,
  rawArgs: T,
  activeBranches?: ActiveBranchStore,
): Promise<T> {
  const validated = validateBranchModelArgs(rawArgs);
  if (parseBranchModelId(validated.model_id)) {
    return validated;
  }
  const baseModelId = validated.model_id;
  if (validated.branch !== undefined) {
    if (validated.branch.trim().toLowerCase() === "main") {
      return { ...validated, model_id: baseModelId, branch: "main" };
    }
    if (!openProbe) return validated;
    const targetBranch = validated.branch;
    const resolvedBranchId = await openProbe(
      extra,
      { project_id: validated.project_id, model_id: baseModelId, branch: "main" },
      (probe) => branchIdNamed(probe, targetBranch),
    );
    const next = {
      ...validated,
      model_id: resolvedBranchId ? branchModelId(baseModelId, resolvedBranchId) : baseModelId,
    };
    delete (next as { branch?: string }).branch;
    return next;
  }
  const activeBranchId = activeBranches?.get(callerBranchKey(extra), baseModelId) ?? null;
  if (activeBranchId) {
    return { ...validated, model_id: branchModelId(baseModelId, activeBranchId) };
  }
  return validated;
}

/**
 * Wraps a host's `withModel` / `withArea` / `edit` once so every MCP host
 * automatically supports `args.branch` (`"main"`, branch ID, composite
 * `<base>~<id>`, or exact branch name) without duplicating branch-target
 * lookup logic per host. Idempotent: wrapping an already-wrapped host is a
 * no-op.
 */
export function withBranchRouting<H extends BranchRoutableHost>(
  host: H,
  options: { readonly activeBranches?: ActiveBranchStore } = {},
): H {
  if (Reflect.get(host, BRANCH_ROUTED) === true) return host;
  const openProbe = makeProbeOpener(host);
  const { activeBranches } = options;
  const routed: H = {
    ...host,
    ...(host.withModel
      ? {
          withModel: async (extra, args, work) => {
            const targetArgs = await resolveRoutedModelArgs(openProbe, extra, args, activeBranches);
            // Read again on each call, so a handler the host swapped after wrapping is the one that runs.
            if (!host.withModel) throw new TypeError("host.withModel is not a function");
            return host.withModel(extra, targetArgs, work);
          },
        }
      : {}),
    ...(host.withArea
      ? {
          withArea: async (extra, args, work) => {
            const targetArgs = await resolveRoutedModelArgs(openProbe, extra, args, activeBranches);
            if (!host.withArea) throw new TypeError("host.withArea is not a function");
            return host.withArea(extra, targetArgs, work);
          },
        }
      : {}),
    ...(host.edit
      ? {
          edit: async (tool, extra, args, editArgs, build, afterSave) => {
            const targetArgs = await resolveRoutedModelArgs(openProbe, extra, args, activeBranches);
            if (!host.edit) throw new TypeError("host.edit is not a function");
            return host.edit(tool, extra, targetArgs, editArgs, build, afterSave);
          },
        }
      : {}),
  };
  Object.defineProperty(routed, BRANCH_ROUTED, { value: true, enumerable: false });
  return routed;
}
