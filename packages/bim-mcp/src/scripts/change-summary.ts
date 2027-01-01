import { createHash } from "node:crypto";
import { branchApprovalsOf, coordinationPolicyEquals, coordinationPolicyOf, type BranchApprovals, type CoordinationPolicy, canonicalJson, describedRecordWords, executeCommand, isLiveElement, parseBranchModelId, recordsDescribing, withUpgradePolicy, type BranchBase, type CommandContext, type ModelState, type StoryRead, branchReviewRulesOf, type BranchReviewRules, sameBranchReviewRules } from "@permitzip/bim-kernel";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { applyConsequences, landingOf, type ApplyConsequences, type ModelSlice, type ScriptOutput } from "@permitzip/bim-script";
import { ADDITIVE_ROUTING_ELEMENT_KINDS, scriptApprovalTier, type ScriptApprovalPolicy, type ScriptApprovalTier, type ScriptChangeSummary } from "./tier";

/**
 * What one checked script result would change, read the same way at preview
 * and again when the approved call runs (so a card and its result can't
 * disagree): which records it creates, edits and deletes on the head, whether
 * it touches locks or sign-offs, and whether every record it changes was in
 * the slice the person previewed.
 */

/**
 * Whole words of a step kind (its type split on `_`) that mark a step changing
 * locks, approvals, sign-offs, seals, issued state or accepted findings. A word
 * only counts whole: "block" in `add_field_block` is not "lock", and "design"
 * is not "sign".
 */
const SIGNOFF_WORDS: ReadonlySet<string> = new Set([
  "lock", "locks", "unlock",
  "sign", "signed", "signoff", "signoffs", "unsign",
  "seal", "sealed", "unseal",
  "approve", "approved", "approval", "approvals",
  "issue", "issued", "reissue",
  "accept", "accepted", "retract", "disposition",
]);

/** Step kinds that freeze, review or sign off without one of those words. */
const SIGNOFF_COMMANDS: ReadonlySet<string> = new Set(["freeze_stage", "review_submittal", "set_coordination_policy"]);

/** Whether a step of this kind changes locks, approvals, sign-offs, issued state or accepted findings. */
export function isSignoffStep(type: string): boolean {
  return SIGNOFF_COMMANDS.has(type) || type.split("_").some((word) => SIGNOFF_WORDS.has(word));
}

export function outputHash(output: ScriptOutput, resolvedStoreys?: readonly StoryRead[]): string {
  const binding = resolvedStoreys?.length ? { output, resolvedStoreys } : output;
  return `sha256:${createHash("sha256").update(canonicalJson(binding)).digest("hex")}`;
}

export interface ScriptEditChangeReport extends ScriptChangeReport {
  /** Internal review basis, never sent to tools as a raw model. */
  readonly after: ModelState;
  /** The same change decided as another actor at another time (what the model server stamps differs), for checking a save. */
  readonly alternate: () => ModelState | undefined;
}

export interface ScriptChangeReport {
  /** Derived from the checked model transition, independently of the script label. */
  readonly branchApprovalChange?: BranchApprovals;
  /** Derived from the checked model transition when Main's branch review submission rules change (#4417). */
  readonly branchReviewRulesChange?: BranchReviewRules;
  readonly coordinationPolicyChange?: CoordinationPolicy;
  readonly resolvedStoreys?: readonly StoryRead[];
  /** Records about something a step deletes that the script did not read, so its own report couldn't name them. */
  readonly unreadRecords?: readonly string[];
  readonly summary: ScriptChangeSummary;
  readonly tier: ScriptApprovalTier;
  readonly changedIds: readonly string[];
  /**
   * What the apply really does, grouped by consequence family, read from the
   * staged steps and the checked model transition (never the script's label).
   * Model edits only; a library save or a branch action has none.
   */
  readonly consequences?: ApplyConsequences;
}

export function partTypesChange(output: Extract<ScriptOutput, { kind: "part_types" }>): ScriptChangeReport {
  const summary: ScriptChangeSummary = { creates: output.types.length, edits: 0, deletes: 0, crossSystem: true, touchesSignoffs: false, insidePreviewedScope: true };
  return { summary, tier: scriptApprovalTier(summary), changedIds: [] };
}

export const BRANCH_REOPEN_APPROVAL_REASON = "Reopening makes the original branch editable again and requires approval each time.";
export const BRANCH_CLOSE_APPROVAL_REASON = "Closing a branch makes it read-only for everyone and requires approval each time. Its history is kept.";

/** #1339: every branch-to-branch merge is approved by a person, each time. */
export const BRANCH_MERGE_INTO_APPROVAL_REASON = "Merging one branch into another requires approval each time.";

export const BRANCH_PROPOSAL_APPROVAL_REASON = "Saving a proposal requires approval each time. This does not approve or apply the merge.";

/** #850: approving and landing a hosted branch merge asks unless the extended Main rule applies. */
export const BRANCH_APPROVE_MERGE_APPROVAL_REASON = "Approving and merging a hosted branch into Main (or its parent branch) changes the target line and requires explicit human approval unless the owner allows unattended merges into Main.";
/** #1488: starting a proposed reversal branch asks a person first; Main remains unchanged until the proposal passes review. */
export const BRANCH_REVERSE_MERGE_APPROVAL_REASON = "Starting a proposed reversal branch from a historical merge requires approval. Main stays unchanged until the reversal proposal passes review.";

export function branchActionChange(output: Extract<ScriptOutput, { kind: "branch_action" }>): ScriptChangeReport {
  const summary: ScriptChangeSummary = { creates: 0, edits: 0, deletes: 0, crossSystem: false, touchesSignoffs: false, insidePreviewedScope: true };
  const tier: ScriptApprovalTier =
    output.branchAction.action === "pull_comment"
      ? { tier: "ask_every_time", reasons: [output.branchAction.purpose === "request_review"
        ? "Requesting a human review requires approval each time."
        : "Posting a comment requires approval unless the review's own development branch allows unattended work when you apply."] }
      : output.branchAction.action === "propose_merge"
      ? { tier: "ask_every_time", reasons: [BRANCH_PROPOSAL_APPROVAL_REASON] }
      : output.branchAction.action === "approve_merge"
        ? { tier: "ask_every_time", reasons: [BRANCH_APPROVE_MERGE_APPROVAL_REASON] }
      : output.branchAction.action === "reverse_merge"
        ? { tier: "ask_every_time", reasons: [BRANCH_REVERSE_MERGE_APPROVAL_REASON] }
      : output.branchAction.action === "reopen"
        ? { tier: "ask_every_time", reasons: [BRANCH_REOPEN_APPROVAL_REASON] }
      : output.branchAction.action === "close"
        ? { tier: "ask_every_time", reasons: [BRANCH_CLOSE_APPROVAL_REASON] }
        : output.branchAction.action === "merge_into"
          ? { tier: "ask_every_time", reasons: [BRANCH_MERGE_INTO_APPROVAL_REASON] }
          : { tier: "session_allowed" };
  return { summary, tier, changedIds: [] };
}

/** A batch the kernel refuses on the head: its words, and beside them its code and the elements it named. */
export interface ScriptChangeRefusal {
  readonly refused: string;
  readonly next?: string;
  readonly kernel_code: string;
  readonly element_ids: readonly string[];
}

/** The kernel's words (with its code and element ids) when a batch doesn't apply on `head` (the check says the same). */
const PREVIEW_CONTEXT: CommandContext = { actorId: "script-runner", actor: { id: "script-runner", name: "Script", kind: "human" } };
const ALTERNATE_CONTEXT: CommandContext = { actorId: "script-runner-check", actor: { id: "script-runner-check", name: "Script check", kind: "human" }, at: "2000-01-01T00:00:00.000Z" };

export function editsChange(head: ModelState, output: Extract<ScriptOutput, { kind: "edits" }>, slice: ModelSlice, branchBase?: BranchBase, previewCtx: CommandContext = PREVIEW_CONTEXT, policy?: ScriptApprovalPolicy): ScriptEditChangeReport | ScriptChangeRefusal {
  const features = new Set(slice.features);
  return withModelStatePacks(head, () => {
    let model = head;
    const changed = new Set<string>();
    const resolvedStoreys: StoryRead[] = [];
    const unreadRecords = new Set<string>();
    for (const batch of output.batches) {
      const deleting = new Set(batch.commands.flatMap((c) => (c.type === "delete_elements" ? c.ids : [])));
      const landing = landingOf(batch, previewCtx, { ...(slice.undo ? { undo: slice.undo } : {}), ...(branchBase ? { branchBase } : {}) });
      const applied = withUpgradePolicy((f) => features.has(f), () => executeCommand(model, landing.command, landing.context));
      if (!applied.ok) return { refused: applied.error.message, kernel_code: applied.error.code, element_ids: [...applied.error.elementIds] };
      if (deleting.size) for (const el of recordsDescribing(model.elements, new Set(applied.removedIds), deleting)) {
        if (!slice.elements[el.id]) unreadRecords.add(describedRecordWords(el));
      }
      if (applied.resolvedStoreys) resolvedStoreys.push(...applied.resolvedStoreys);
      for (const id of applied.changedIds) changed.add(id);
      for (const id of applied.removedIds) changed.add(id);
      model = applied.model;
    }
    let creates = 0;
    let additiveRunCreates = 0;
    let edits = 0;
    let deletes = 0;
    let outside = false;
    for (const id of changed) {
      const before = isLiveElement(head.elements[id]);
      const after = isLiveElement(model.elements[id]);
      if (!before && after) {
        creates++;
        const created = model.elements[id];
        if (created && ADDITIVE_ROUTING_ELEMENT_KINDS.has(created.kind)) additiveRunCreates++;
      } else if (before && !after) deletes++;
      else if (before && after) edits++;
      if (head.elements[id] && !Object.hasOwn(slice.elements, id)) outside = true;
    }
    const nextRule = branchApprovalsOf(model.settings);
    const policyChanged = nextRule !== branchApprovalsOf(head.settings);
    const nextReviewRules = branchReviewRulesOf(model.settings);
    const reviewRulesChanged = !sameBranchReviewRules(nextReviewRules, branchReviewRulesOf(head.settings));
    const nextCoordPolicy = coordinationPolicyOf(model.settings);
    const coordPolicyChanged = !coordinationPolicyEquals(nextCoordPolicy, coordinationPolicyOf(head.settings));
    const touchesSignoffs = policyChanged || reviewRulesChanged || coordPolicyChanged || output.batches.some((b) => b.commands.some((c) => isSignoffStep(c.type)));
    const onBranch = parseBranchModelId(head.modelId) !== null;
    const summary: ScriptChangeSummary = {
      creates,
      edits,
      deletes,
      crossSystem: false,
      touchesSignoffs,
      insidePreviewedScope: !outside,
      ...(additiveRunCreates > 0 ? { additiveRunCreates } : {}),
      ...(onBranch ? { onBranch: true } : {}),
    };
    const alternate = () => {
      const other = editsChange(head, output, slice, branchBase, ALTERNATE_CONTEXT, policy);
      return "after" in other ? other.after : undefined;
    };
    const consequences = applyConsequences({
      before: head, after: model, changedIds: changed, previewedElements: slice.elements, exports: output.exports ?? [],
      operations: output.batches.flatMap((b) => b.commands.map((c) => c.type)),
    });
    return { summary, tier: scriptApprovalTier(summary, policy), changedIds: [...changed], consequences, after: model, alternate, ...(unreadRecords.size > 0 ? { unreadRecords: [...unreadRecords] } : {}), ...(policyChanged ? { branchApprovalChange: nextRule } : {}), ...(reviewRulesChanged ? { branchReviewRulesChange: nextReviewRules } : {}), ...(coordPolicyChanged ? { coordinationPolicyChange: nextCoordPolicy } : {}), ...(resolvedStoreys.length ? { resolvedStoreys } : {}) };
  });
}
