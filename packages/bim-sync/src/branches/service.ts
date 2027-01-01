import {
  DEFAULT_BRANCH_REVIEW_RULES,
  DISCARD_ON_MAIN,
  ForkHistoryError,
  HISTORY_MAIN_LINEAGE_ID,
  MAIN_LINE_ID,
  MERGE_INTO_MAIN_REFUSED,
  MERGE_REVERSAL_ALREADY_REVERSED_REFUSAL,
  MergeSelectionError,
  defaultReversalBranchName,
  mergeIntoConflictWords,
  mergeResolutionWords,
  mergeReversalChangeCounts,
  mergeReversalConflictWords,
  mergeReversalHasWrites,
  carryingCutShortWords,
  notDeletedWords,
  asElementId,
  branchAcceptsEdits,
  branchRevisionStatus,
  branchApprovalsOf,
  branchReviewRulesOf,
  branchClosedMessage,
  branchModelId,
  captureElementBaseline,
  coordinationOwnerKey,
  coordinationPolicyOf,
  DEFAULT_COORDINATION_POLICY,
  filterCoordinationForViewer,
  forkSteps,
  isAgentOwner,
  mergeIntoPlanHasWrites,
  ownerFromActorId,
  parseBranchModelId,
  sha256HexOf,
  summarizeChangeset,
  type BranchApprovals,
  type BranchBase,
  type BranchRef,
  type BranchReviewRules,
  type CoordinationDependency,
  type CoordinationPolicy,
  type HistoryCommitSummary,
  type MergeResolution,
  type ModelState,
} from "@permitzip/bim-kernel";
import { commonAncestor, LineageError, lineageChain, lineageLookup, lineageModelId, mergeTarget, ROOT_LINEAGE_ID } from "@permitzip/bim-kernel/lineages";
import { answerCoverage, COVERAGE_WORDS, CoverageRefusal } from "./coverage";
import { verifyDependencies, type ReadCoordinationElements } from "./verify-dependencies";
import type { CoordinationStore } from "./coordination-store";
import { BRANCH_EDIT_REQUIRED, type BranchClientMessage, type BranchServerMessage } from "./protocol";
import { answerUndoHistory } from "./undo-history";
import { idsChangedBetween, idsChangedMainVsBranch, type HistoryReader } from "./history";
import { BranchRefusal, type BranchRegistry } from "./registry";
import { computeBranchMergeInto, type BranchMergeIntoHost } from "./merge-into";
import { computeMergeReversal, type BranchReverseMergeHost } from "./reverse-merge";
import { carryingBranches, lineStartIn, startIn } from "./received";
import { createChildLineage } from "../lineages/registry";
import type { PrincipalLineage } from "../authorization";
import { lineageAsBranchRef } from "../lineages/protocol";
import { LINEAGE_RIGHTS_WORDS, rightsOn, type LineageRow } from "../lineages/rights";
import type { LineageStore } from "../lineages/service";

/** Who is asking (the hub's principal for the connection). */
export interface BranchCaller {
  readonly actorId: string;
  /** Optional display label (never used for ownership matching). */
  readonly actorName?: string;
  readonly canWrite: boolean;
  readonly canManage?: boolean;
  /** False when restricted/private notes and sources are withheld from this caller. */
  readonly canReadRestrictedSources?: boolean;
  /** True only on unauthenticated local wildcard dev sessions (`actorId === "*"`). */
  readonly wildcardLocal?: boolean;
  /** Round 11 (W11): the caller's rights per copy; with it, lists show only copies they can read and closing a copy needs edit on it. */
  readonly lineage?: PrincipalLineage;
  /** Current access for a second write after landing, or null if the caller has gone away. */
  readonly current?: () => BranchCaller | null;
}

/** A review host serializes branch recovery against decisions and stages related records only after authorization. */
export type ReopenReview = (id: string, restore: (beforeSave?: () => void) => Promise<BranchRef>) => Promise<BranchRef>;

export interface BranchServiceOptions {
  /** Null disables reopening when a merge provider cannot retire old proposals. */
  readonly reopenReview?: ReopenReview | null;
  /** The model this hub serves: Main's id, or a branch's `<base>~<branch>` id. */
  readonly modelId: string;
  readonly registry: BranchRegistry;
  /** This model's history (on a branch: `branchHistory`). */
  readonly history: HistoryReader;
  /** On a branch: its immediate parent's history, selected as "main" on the wire. */
  readonly main?: HistoryReader;
  /** Optional sibling/child copy history lookup for visual branch-to-branch compare (Main vs branch or branch A vs branch B). */
  readonly historyOfBranch?: (branchId: string) => Promise<{ readonly history: HistoryReader; readonly branch: BranchRef } | null>;
  /** On a branch: its record as loaded. */
  readonly branch?: BranchRef | null;
  /** The model as it stands (round 9 `coverage_check` reads classes, systems and sheets from it). Absent: coverage isn't served. */
  readonly head?: () => Promise<ModelState>;
  /** On a branch: Main as it stands, for the branch approval rule. Absent: the branch list doesn't say it. */
  readonly mainHead?: () => Promise<ModelState>;
  /** On a branch: pull/rebase Main's latest changes into this open branch, optionally resolving conflicts. */
  readonly rebase?: (
    who: BranchCaller,
    resolutions?: readonly MergeResolution[],
  ) => Promise<Omit<Extract<BranchServerMessage, { type: "branch_rebase_result" }>, "type" | "requestId">>;
  /** #1339: branch-to-branch merges (`branch_merge_into`) and forks from a named branch. Absent: not served (an older host). */
  readonly mergeInto?: BranchMergeIntoHost;
  /** #1488: reviewed merge reversal (`branch_reverse_merge`) proposing a reversal branch from Main history. Absent: not served. */
  readonly reverseMerge?: BranchReverseMergeHost;
  /**
   * `rebase` moves a branch whose parent already merged onto the line the parent merged into
   * (re-parent on merge), so `onto: "main"` is served for a branch whose parent line merged into Main.
   * Absent: a branch started from another branch rebases onto that branch only.
   */
  readonly rebaseReparents?: boolean;
  /** #2793: model-level shared coordination record (assignments, dependencies, notices, proposals). */
  readonly coordination?: CoordinationStore;
  /** Hosts with cold copies can project just the watched elements from storage. */
  readonly coordinationElements?: ReadCoordinationElements;
}

/** Round 8b words, no longer said by this service (a branch session makes a copy of itself, round 11); kept for callers that still read it. */
export const START_BRANCH_FROM_MAIN = "Branches start from Main. Switch back to Main, then start a new branch.";
export const NOT_ON_A_BRANCH = "This session is on Main, so there is no Main to compare with. Open a branch first.";
export const HISTORY_EDIT_PENDING = "This revision includes an edit of yours that is still being saved. Try again when it is saved.";
const REQUEST_FAILED = "The model server couldn't do that just now; see its log. Try again.";
const NO_SUCH_COPY = "That copy no longer exists. Pick another from the list.";
/** #1339 words. */
export const MERGE_INTO_UNAVAILABLE = "Merging one branch into another isn't available on this model server yet. Ask your administrator to update the server.";
export const MERGE_INTO_REBASED = "A branch was rebased while this merge was being worked out. Preview the merge again.";
export const MERGE_INTO_STALE = "A branch changed after this merge was previewed. Preview the merge again, then approve what it shows.";
export const MERGE_INTO_SAME = "A branch can't be merged into itself. Pick a different target branch.";
export const MERGE_FROM_MAIN = "Main isn't merged into a branch. Pull Main's changes with branches.rebase(ctx) on the branch instead.";
export const REBASE_ONTO_MAIN_NESTED = "This branch was started from another branch, so it rebases onto that branch. Merge it into its parent (branches.mergeInto), or start a branch from Main for work that goes straight to Main.";
export const FORK_MAIN_FROM_BRANCH = "Open Main to start a branch from Main; this session is on a branch started from another branch.";
/** #1488 words. */
export const MERGE_REVERSAL_UNAVAILABLE = "Reversing a merge from history isn't available on this model server yet. Ask your administrator to update the server.";
export const MERGE_REVERSAL_STALE = (expected: number, actual: number) =>
  `Main moved from Rev ${expected} to Rev ${actual} since this reversal was previewed. Preview the reversal again for fresh review.`;

/**
 * Whether a `state_at` read names the copy this service serves (no model; "main" while on Main; this copy's own id). Only
 * that history holds the caller's edits still being saved, so only that read is held back until they are.
 */
export function stateAtReadsThisCopy(model: "main" | { readonly branchId: string } | undefined, current: BranchRef | null): boolean {
  if (model === undefined) return true;
  if (model === "main") return current === null;
  return current !== null && model.branchId === current.branchId;
}

function isLineageStore(registry: BranchRegistry): registry is BranchRegistry & LineageStore {
  return typeof Reflect.get(registry, "rows") === "function" && typeof Reflect.get(registry, "createCopy") === "function";
}

/**
 * Answers branch and history requests for one hub. Creating or closing a
 * branch needs model editing access; listing and reading need only the read
 * access every connection already passed.
 */
export class BranchService {
  private branch: BranchRef | null;
  readonly baseModelId: string;

  constructor(private readonly opts: BranchServiceOptions) {
    this.branch = opts.branch ?? null;
    this.baseModelId = parseBranchModelId(opts.modelId)?.baseModelId ?? opts.modelId;
  }

  /** This service merges branches into branches and forks named branches (#1339): its host gave it `mergeInto` and copies record a parent. */
  servesMergeInto(): boolean {
    return this.opts.mergeInto !== undefined && isLineageStore(this.opts.registry);
  }

  /** This service previews and starts reviewed reversal branches for Main merges (#1488). */
  servesMergeReversal(): boolean {
    return this.opts.reverseMerge !== undefined;
  }

  /** Only Main can reopen proposals. Hosts that discard fork history must not advertise it. */
  servesReopen(): boolean {
    return !this.branch && this.opts.registry.reopen !== undefined && this.opts.reopenReview !== null;
  }

  /** This service answers `coverage_check` (its host gave it the model's head). */
  servesCoverage(): boolean {
    return this.opts.head !== undefined;
  }

  /** This service answers cross-branch coordination messages (#2793). */
  servesCoordination(): boolean {
    return this.opts.coordination !== undefined;
  }

  /** The branch this hub serves (null on Main). */
  current(): BranchRef | null {
    return this.branch;
  }

  private readonly stateListeners = new Set<(ref: BranchRef) => void>();

  /** The branch's record changed elsewhere (closed, merged, rebased). Listeners hear state or base-revision changes. */
  setCurrent(ref: BranchRef): void {
    const prior = this.branch;
    if (!prior || ref.modelId !== prior.modelId) return;
    this.branch = ref;
    if (prior.state === ref.state && prior.baseRevision === ref.baseRevision) return;
    for (const listener of this.stateListeners) {
      try {
        listener(ref);
      } catch (err) {
        console.error("[bim-sync] a branch state listener failed", { modelId: ref.modelId, state: ref.state, err });
      }
    }
  }

  /**
   * Main's records and connections at this branch's start, for `ids` (#1335):
   * the "base version of an element on this branch" the history reads use
   * (revisions at or below the base are Main's). Null on Main.
   */
  async branchBase(ids: readonly string[]): Promise<BranchBase | null> {
    const branch = this.branch;
    if (!branch) return null;
    const history = this.opts.history;
    if (!history.connectionsAt) throw new BranchRefusal("This model server can't read Main's connections at a branch's start yet.");
    const unique = [...new Set(ids)];
    const [elements, connections] = await Promise.all([history.elementsAt(branch.baseRevision, unique), history.connectionsAt(branch.baseRevision, unique)]);
    const { parentBranchId } = await this.withParent(branch);
    return { revision: branch.baseRevision, ...(parentBranchId ? { parentBranchId } : {}), elements, connections };
  }

  /** Called once per change of this branch's state (the hub tells its connections). */
  onStateChange(listener: (ref: BranchRef) => void): () => void {
    this.stateListeners.add(listener);
    return () => this.stateListeners.delete(listener);
  }

  async handle(msg: BranchClientMessage, who: BranchCaller, visibleRevision?: (head: number) => number): Promise<BranchServerMessage> {
    const { requestId } = msg;
    try {
      return await this.answer(msg, who, visibleRevision);
    } catch (err) {
      if (err instanceof MergeSelectionError || err instanceof BranchRefusal || err instanceof ForkHistoryError || err instanceof CoverageRefusal || err instanceof LineageError) return { type: "request_refused", requestId, reason: err.message };
      console.error("[bim-sync] branch request failed", { type: msg.type, modelId: this.opts.modelId, err });
      return { type: "request_refused", requestId, reason: REQUEST_FAILED };
    }
  }

  private async answer(msg: BranchClientMessage, who: BranchCaller, visibleRevision?: (head: number) => number): Promise<BranchServerMessage> {
    const { requestId } = msg;
    const registry = this.opts.registry;
    switch (msg.type) {
      case "branch_list": {
        const policy = await this.branchPolicyRules(who);
        return {
          type: "branches",
          requestId,
          ...(policy.approvals ? { approvals: policy.approvals } : {}),
          ...(policy.reviewRules ? { reviewRules: policy.reviewRules } : {}),
          branches: await this.withParents(who.lineage && isLineageStore(registry) ? await this.readableBranches(registry, who.lineage, msg.includeNested === true && this.servesMergeInto()) : await registry.list(this.baseModelId)),
        };
      }
      case "branch_create": {
        if (!who.canWrite) throw new BranchRefusal(BRANCH_EDIT_REQUIRED);
        const named = await this.namedFork(msg.from, who);
        if (named) {
          const head = await named.history.headRevision();
          const from = msg.fromRevision ?? head;
          if (from < head) forkSteps(head, from, await named.history.changesBetween(from, head));
          else if (from > head) throw new BranchRefusal(`Version ${from} is newer than the branch it would start from (it is at version ${head}).`);
          if (named.branch) {
            const branch = await createChildLineage(registry, { parent: named.branch, name: msg.name, baseRevision: from, createdBy: who.actorId });
            return { type: "branch_saved", requestId, branch: await this.withParent(branch) };
          }
          const forkSettings = named.history.settingsAt ? await named.history.settingsAt(from) : undefined;
          const branch = await registry.create({ baseModelId: this.baseModelId, name: msg.name, baseRevision: from, createdBy: who.actorId, ...(forkSettings ? { settings: forkSettings } : {}) });
          return { type: "branch_saved", requestId, branch };
        }
        const head = await this.opts.history.headRevision();
        const from = msg.fromRevision ?? head;
        if (from < head) forkSteps(head, from, await this.opts.history.changesBetween(from, head));
        else if (from > head) throw new BranchRefusal(`Version ${from} is newer than this model (it is at version ${head}).`);
        const forkSettings = this.opts.history.settingsAt ? await this.opts.history.settingsAt(from) : undefined;
        // Round 11 (L11): any copy can be a parent; a branch session makes a copy of itself.
        const branch = this.branch
          ? await createChildLineage(registry, { parent: this.branch, name: msg.name, baseRevision: from, createdBy: who.actorId })
          : await registry.create({ baseModelId: this.baseModelId, name: msg.name, baseRevision: from, createdBy: who.actorId, ...(forkSettings ? { settings: forkSettings } : {}) });
        return { type: "branch_saved", requestId, branch: await this.withParent(branch) };
      }
      case "branch_close": {
        if (!who.canWrite && !who.lineage) throw new BranchRefusal(BRANCH_EDIT_REQUIRED);
        const id = branchModelId(this.baseModelId, msg.branchId);
        if (who.lineage && isLineageStore(registry)) this.requireEditOn(await registry.rows(this.baseModelId), who.lineage, msg.branchId);
        const branch = await registry.close(id, who.actorId);
        this.setCurrent(branch);
        return { type: "branch_saved", requestId, branch };
      }
      case "branch_reopen": {
        if (!this.servesReopen() || !registry.reopen) throw new BranchRefusal("Reopen a closed branch from Main on a server that supports reopening.");
        if (!who.canWrite) throw new BranchRefusal(BRANCH_EDIT_REQUIRED);
        const reopen = registry.reopen.bind(registry);
        const restore = (beforeSave?: () => void) => reopen(branchModelId(this.baseModelId, msg.branchId), chain => {
          const caller = who.current ? who.current() : who;
          if (!caller?.canWrite || caller.actorId !== who.actorId || (who.lineage && !caller.lineage)) throw new BranchRefusal(BRANCH_EDIT_REQUIRED);
          if (!caller.lineage) return;
          // Closed copies are read-only. Evaluate existing grants with only the target open.
          const rights = caller.lineage.rightsOf(chain.map((row, i) => i ? row : { ...row, lineage: { ...row.lineage, state: "open" } }));
          if (chain.some(row => !rightsOn(rights, row.lineage.id).has("read")) || !rightsOn(rights, msg.branchId).has("edit")) {
            throw new BranchRefusal(LINEAGE_RIGHTS_WORDS.noEdit);
          }
        }, beforeSave);
        const branch = this.opts.reopenReview ? await this.opts.reopenReview(msg.branchId, restore) : await restore();
        return { type: "branch_saved", requestId, branch: await this.withParent(branch) };
      }
      case "branch_rebase": {
        const branch = this.branch;
        if (!branch) throw new BranchRefusal(NOT_ON_A_BRANCH);
        if (!branchAcceptsEdits(branch.state)) throw new BranchRefusal(branchClosedMessage(branch.state));
        if (!who.canWrite && !who.lineage) throw new BranchRefusal(BRANCH_EDIT_REQUIRED);
        if (!this.opts.rebase) throw new BranchRefusal("Rebasing from Main isn't available on this model server yet.");
        await this.requireRebaseAccess(branch, who.lineage, msg.onto === "main");
        const resolutions: readonly MergeResolution[] | undefined = msg.resolutions?.map((r) => ({
          elementId: asElementId(r.elementId),
          ...(r.field !== undefined ? { field: r.field } : {}),
          choose: r.choose,
          ...(r.value !== undefined ? { value: r.value } : {}),
        }));
        const result = await this.opts.rebase(who, resolutions);
        if (result.status === "rebased") this.setCurrent(result.branch);
        return { type: "branch_rebase_result", requestId, ...result, branch: await this.withParent(result.branch) };
      }
      case "branch_merge_into":
        return this.mergeInto(msg, who);
      case "branch_reverse_merge":
        return this.reverseMerge(msg, who);
      case "version_list":
        return { type: "versions", requestId, head: await this.opts.history.headRevision(), versions: await registry.versions(this.opts.modelId) };
      case "version_save": {
        if (!who.canWrite) throw new BranchRefusal("You can view this model but not save versions. Ask a project admin for model editing access.");
        const head = await this.opts.history.headRevision();
        const revision = msg.revision ?? head;
        if (revision > head) throw new BranchRefusal(`Version ${revision} is newer than this model (it is at version ${head}).`);
        return { type: "version_saved", requestId, version: await registry.saveVersion({ modelId: this.opts.modelId, revision, name: msg.name, savedBy: who.actorId }) };
      }
      case "version_delete": {
        if (!who.canWrite) throw new BranchRefusal("You can view this model but not delete versions. Ask a project admin for model editing access.");
        await registry.deleteVersion(this.opts.modelId, msg.versionId);
        return { type: "version_deleted", requestId, versionId: msg.versionId };
      }
      case "state_at": {
        let history = this.opts.history;
        if (msg.model === "main") {
          history = await this.mainHistory(who);
        } else if (msg.model && typeof msg.model === "object") {
          history = (await this.branchHistoryOf(msg.model.branchId, who)).history;
        } else {
          history = this.opts.history;
        }
        // Only a read of this copy can show the caller's own edit that is still being saved; Main and other copies keep their own.
        const visible = stateAtReadsThisCopy(msg.model, this.branch) ? visibleRevision : undefined;
        let at = msg.revision;
        if (at === "head") {
          const head = await history.headRevision();
          at = visible?.(head) ?? head;
        }
        if (visible && visible(at) < at) throw new BranchRefusal(HISTORY_EDIT_PENDING);
        return { type: "state_at_result", requestId, revision: at, elements: await history.elementsAt(at, msg.ids) };
      }
      case "branch_base": {
        const base = await this.branchBase(msg.ids);
        if (!base) throw new BranchRefusal(DISCARD_ON_MAIN);
        return { type: "branch_base_result", requestId, base };
      }
      case "undo_history":
        return answerUndoHistory(requestId, msg.revision, this.opts.history, this.branch, visibleRevision, msg.recent === true);
      case "changed_between": {
        // Symmetric branch/model endpoint comparison (supports `Main <-> Branch`, `Branch A <-> Branch B`, or `revA <-> revB`).
        if (typeof msg.to === "object" && msg.to !== null) {
          type Hist = typeof this.opts.history;
          const resolveEndpoint = async (
            ep: number | "head" | { readonly model: "main"; readonly revision: number | "head" } | { readonly branchId: string; readonly revision: number | "head" },
          ): Promise<{ readonly kind: "main"; readonly history: Hist; readonly rev: number } | { readonly kind: "branch"; readonly branch: BranchRef; readonly history: Hist; readonly rev: number }> => {
            if (typeof ep === "number" || ep === "head") {
              const rev = ep === "head" ? await this.opts.history.headRevision() : ep;
              return this.branch
                ? { kind: "branch", branch: this.branch, history: this.opts.history, rev }
                : { kind: "main", history: this.opts.history, rev };
            }
            if ("model" in ep) {
              const main = await this.mainHistory(who);
              const rev = ep.revision === "head" ? await main.headRevision() : ep.revision;
              return { kind: "main", history: main, rev };
            }
            const b = await this.branchHistoryOf(ep.branchId, who);
            const rev = ep.revision === "head" ? await b.history.headRevision() : ep.revision;
            return { kind: "branch", branch: b.branch, history: b.history, rev };
          };

          const left = await resolveEndpoint(msg.from);
          const right = await resolveEndpoint(msg.to);
          const ids = new Set<string>();
          if (left.kind === "main" && right.kind === "main") {
            const lo = Math.min(left.rev, right.rev);
            const hi = Math.max(left.rev, right.rev);
            for (const id of await idsChangedBetween(left.history, lo, hi)) ids.add(id);
          } else if (left.kind === "main" && right.kind === "branch") {
            for (const id of await idsChangedMainVsBranch(right.branch, right.history, left.history, left.rev)) ids.add(id);
          } else if (left.kind === "branch" && right.kind === "main") {
            for (const id of await idsChangedMainVsBranch(left.branch, left.history, right.history, right.rev)) ids.add(id);
          } else if (left.kind === "branch" && right.kind === "branch") {
            if (left.branch.branchId === right.branch.branchId) {
              const lo = Math.min(left.rev, right.rev);
              const hi = Math.max(left.rev, right.rev);
              for (const id of await idsChangedBetween(left.history, lo, hi)) ids.add(id);
            } else {
              for (const id of await idsChangedBetween(left.history, left.branch.baseRevision, left.rev)) ids.add(id);
              for (const id of await idsChangedBetween(right.history, right.branch.baseRevision, right.rev)) ids.add(id);
              if (left.branch.baseRevision !== right.branch.baseRevision) {
                const main = await this.mainHistory(who);
                const mainHead = await main.headRevision();
                const minBase = Math.min(left.branch.baseRevision, right.branch.baseRevision);
                const maxBase = Math.min(mainHead, Math.max(left.branch.baseRevision, right.branch.baseRevision));
                for (const id of await idsChangedBetween(main, minBase, maxBase)) ids.add(id);
              }
            }
          }
          return { type: "changed_between_result", requestId, ids: [...ids].sort(), truncated: false };
        }

        const to = msg.to === "head" ? await this.opts.history.headRevision() : msg.to;
        if (typeof msg.from === "number") return { type: "changed_between_result", requestId, ids: await idsChangedBetween(this.opts.history, msg.from, to), truncated: false };
        if ("branchId" in msg.from) {
          const other = await this.branchHistoryOf(msg.from.branchId, who);
          const otherRev = msg.from.revision === "head" ? await other.history.headRevision() : msg.from.revision;
          const ids = new Set<string>();
          if (!this.branch) {
            for (const id of await idsChangedMainVsBranch(other.branch, other.history, this.opts.history, to)) ids.add(id);
          } else if (other.branch.branchId === this.branch.branchId) {
            for (const id of await idsChangedBetween(this.opts.history, otherRev, to)) ids.add(id);
          } else {
            const minBase = Math.min(this.branch.baseRevision, other.branch.baseRevision);
            for (const id of await idsChangedBetween(this.opts.history, this.branch.baseRevision, to)) ids.add(id);
            for (const id of await idsChangedBetween(other.history, other.branch.baseRevision, otherRev)) ids.add(id);
            if (this.branch.baseRevision !== other.branch.baseRevision) {
              const main = await this.mainHistory(who);
              const mainHead = await main.headRevision();
              const maxBase = Math.min(mainHead, Math.max(this.branch.baseRevision, other.branch.baseRevision));
              for (const id of await idsChangedBetween(main, minBase, maxBase)) ids.add(id);
            }
          }
          return { type: "changed_between_result", requestId, ids: [...ids].sort(), truncated: false };
        }
        const branch = this.branch;
        if (!branch) throw new BranchRefusal(NOT_ON_A_BRANCH);
        const main = await this.mainHistory(who);
        const mainRevision = msg.from.revision === "head" ? await main.headRevision() : msg.from.revision;
        const ids = await idsChangedMainVsBranch(branch, this.opts.history, main, mainRevision);
        return { type: "changed_between_result", requestId, ids, truncated: false };
      }
      case "history_log": {
        const limit = Math.min(200, Math.max(1, msg.limit ?? 60));
        const includeBranches = msg.includeBranches ?? true;
        const main = await this.mainHistory(who);
        const mainHead = await main.headRevision();
        // Cursors are exclusive revisions. New edits cannot shift the page boundary.
        const lanes = msg.lanes && new Map(msg.lanes.map(lane => [lane.branchId, lane.before]));
        const mainTo = Math.max(0, Math.min(mainHead, (msg.mainBefore ?? mainHead + 1) - 1));
        const mainFrom = Math.max(0, mainTo - limit);
        const rawMain = mainTo > mainFrom ? await main.changesBetween(mainFrom, mainTo) : [];
        let hasOlder = mainFrom > 0 && rawMain.length === limit;
        // The requested lanes are a filter, never a grant. Resolve visibility
        // once for both history lanes and the source fields on landing rows.
        const permitted = who.lineage && isLineageStore(registry)
          ? await this.readableBranches(registry, who.lineage, lanes !== undefined && this.servesMergeInto())
          : undefined;
        const sources = permitted && new Set(permitted.map(b => b.branchId));
        const mainCommits = rawMain.slice(-limit).map((cs) => summarizeChangeset(cs, HISTORY_MAIN_LINEAGE_ID, sources));
        const branchCommits: Record<string, readonly HistoryCommitSummary[]> = {};
        const heads = new Map<string, number>();
        if (includeBranches) {
          const readBranchOwn = async (branch: BranchRef, history: HistoryReader): Promise<readonly HistoryCommitSummary[]> => {
            const head = await history.headRevision();
            heads.set(branch.branchId, head);
            const to = Math.min(head, (lanes?.get(branch.branchId) ?? head + 1) - 1);
            if (to <= branch.baseRevision) return [];
            const from = Math.max(branch.baseRevision, to - limit);
            const rawB = await history.changesBetween(from, to);
            if (from > branch.baseRevision && rawB.length === limit) hasOlder = true;
            return rawB
              .filter((cs) => Number(cs.revision) > branch.baseRevision)
              .slice(-limit)
              .map((cs) => summarizeChangeset(cs, branch.branchId, sources));
          };
          if (this.opts.historyOfBranch) {
            const visible = permitted ?? await registry.list(this.baseModelId);
            for (const b of visible) {
              if (lanes && !lanes.has(b.branchId)) continue;
              try {
                if (this.branch && b.branchId === this.branch.branchId) {
                  branchCommits[b.branchId] = await readBranchOwn(b, this.opts.history);
                } else {
                  const opened = await this.branchHistoryOf(b.branchId, who);
                  branchCommits[b.branchId] = await readBranchOwn(b, opened.history);
                }
              } catch {
                branchCommits[b.branchId] = [];
              }
            }
          } else if (this.branch && (!lanes || lanes.has(this.branch.branchId))) {
            try {
              branchCommits[this.branch.branchId] = await readBranchOwn(this.branch, this.opts.history);
            } catch {
              branchCommits[this.branch.branchId] = [];
            }
          }
        }
        const branchStatus = includeBranches && msg.includeStatus && lanes
          ? await this.laneStatuses(lanes, heads, mainHead, permitted, who)
          : undefined;
        return {
          type: "history_log_result", requestId, mainHead, mainCommits, branchCommits, hasOlder,
          ...(branchStatus && { branchStatus }),
          ...(branchStatus && this.opts.rebaseReparents && this.opts.rebase && { rebaseReparents: true as const }),
        };
      }
      case "coverage_check": {
        const head = this.opts.head;
        if (!head) throw new CoverageRefusal(COVERAGE_WORDS.unavailable);
        const main = msg.target.kind === "branch" && this.branch && this.opts.main ? await this.mainHistory(who) : null;
        return answerCoverage(msg, { history: this.opts.history, main, branch: this.branch, head });
      }
      case "coordination_read":
      case "coordination_upsert_assignment":
      case "coordination_release_assignment":
      case "coordination_record_dependency":
      case "coordination_remove_dependency":
      case "coordination_ack_notices":
      case "coordination_propose_resolution":
      case "coordination_confirm_resolution":
        return this.answerCoordination(msg, who);
    }
  }

  /** The history window may omit the parent entirely. Read its head once per
   * request, under the same access checks, without loading another commit log. */
  private async laneStatuses(
    lanes: ReadonlyMap<string, unknown>, heads: Map<string, number>, sessionParentHead: number,
    permitted: readonly BranchRef[] | undefined, who: BranchCaller,
  ) {
    const registry = this.opts.registry;
    const visible = await this.withParents(permitted ?? await registry.list(this.baseModelId));
    const byId = new Map(visible.map(b => [b.branchId, b]));
    const requested = visible.filter(b => lanes.has(b.branchId));
    // On a nested branch the history's "main" lane is its direct parent.
    // A root-level sibling must compare with the real Main.
    let rootHead: number | undefined = sessionParentHead;
    if (this.branch) {
      const current = byId.get(this.branch.branchId);
      if (!current || current.parentBranchId) {
        rootHead = undefined;
        if (current?.parentBranchId && byId.has(current.parentBranchId)) heads.set(current.parentBranchId, sessionParentHead);
        if (this.opts.mainHead && requested.some(b => !b.parentBranchId)) {
          try {
            if (who.lineage && isLineageStore(registry)) this.requireReadOn(await registry.rows(this.baseModelId), who.lineage, ROOT_LINEAGE_ID);
            rootHead = Number((await this.opts.mainHead()).revision);
          } catch { /* The caller may have access only to a subtree. */ }
        }
      }
    }
    const missing = new Set(requested.map(b => b.parentBranchId));
    for (const id of missing) {
      if (!id || !byId.has(id) || heads.has(id) || lanes.has(id)) continue;
      try {
        const history = id === this.branch?.branchId ? this.opts.history : (await this.branchHistoryOf(id, who)).history;
        heads.set(id, await history.headRevision());
      } catch { /* A failed or revoked read is unknown, never zero. */ }
    }
    return requested.map(b => branchRevisionStatus(
      b, heads.get(b.branchId), b.parentBranchId ? byId.get(b.parentBranchId) : undefined,
      b.parentBranchId ? heads.get(b.parentBranchId) : rootHead,
    ));
  }

  /** Each branch with the branch it was forked from (#1339); a branch forked from Main (or on a registry without copy rows) has none. */
  private async withParents(refs: readonly BranchRef[]): Promise<BranchRef[]> {
    const registry = this.opts.registry;
    if (!isLineageStore(registry) || refs.length === 0) return [...refs];
    const rows = await registry.rows(this.baseModelId);
    const byId = new Map(rows.map((r) => [r.lineage.id, r.lineage] as const));
    return refs.map((ref) => {
      const parentId = byId.get(ref.branchId)?.parent?.lineageId;
      const parent = parentId ? byId.get(parentId) : undefined;
      if (!parent || parent.parent === null) {
        if (ref.parentBranchId === undefined) return ref;
        const { parentBranchId: _drop, ...rest } = ref;
        return rest;
      }
      return { ...ref, parentBranchId: parent.id };
    });
  }

  /** A directly shared child can be editable without reading the copy a rebase would bring in. */
  private async requireRebaseAccess(branch: BranchRef, principal: PrincipalLineage | undefined, mainOnly: boolean): Promise<void> {
    const registry = this.opts.registry;
    if (!isLineageStore(registry)) {
      if (mainOnly && branch.parentBranchId !== undefined) throw new BranchRefusal(REBASE_ONTO_MAIN_NESTED);
      return;
    }
    const rows = await registry.rows(this.baseModelId);
    const byId = new Map(rows.map(row => [row.lineage.id, row]));
    const links = lineageChain(id => byId.get(id)?.lineage, branch.branchId);
    const rights = principal?.rightsOf(links.map(({ lineage }) => {
      const row = byId.get(lineage.id);
      if (!row) throw new BranchRefusal(LINEAGE_RIGHTS_WORDS.noRead);
      return row;
    }));
    if (rights && !rightsOn(rights, branch.branchId).has("edit")) throw new BranchRefusal(LINEAGE_RIGHTS_WORDS.noEdit);
    const merged = new Set<string>();
    if (this.opts.rebaseReparents) {
      for (const { lineage } of links.slice(1)) {
        if (lineage.parent === null || (await registry.get(lineageModelId(this.baseModelId, lineage)))?.state !== "merged") break;
        merged.add(lineage.id);
      }
    }
    const target = mergeTarget(links, lineage => merged.has(lineage.id));
    if (!target || (rights && !rightsOn(rights, target.lineage.id).has("read"))) throw new BranchRefusal(LINEAGE_RIGHTS_WORDS.noRead);
    if (mainOnly && target.lineage.parent !== null) throw new BranchRefusal(REBASE_ONTO_MAIN_NESTED);
  }

  private async withParent(ref: BranchRef): Promise<BranchRef> {
    return (await this.withParents([ref]))[0] ?? ref;
  }

  /**
   * A fork from a named line (#1339): `from` a branch id, or "main". Null when `from` names this session's own
   * line (the round 8b/11 path: a branch session copies itself, a Main session starts a branch from Main).
   */
  private async namedFork(from: string | undefined, who: BranchCaller): Promise<{ readonly branch: BranchRef | null; readonly history: HistoryReader } | null> {
    if (from === undefined) return null;
    if (from.toLowerCase() === "main") {
      if (!this.branch) return null;
      if ((await this.withParent(this.branch)).parentBranchId !== undefined || !this.opts.main) throw new BranchRefusal(FORK_MAIN_FROM_BRANCH);
      return { branch: null, history: await this.mainHistory(who) };
    }
    if (this.branch && from === this.branch.branchId) return null;
    if (!this.servesMergeInto()) throw new BranchRefusal(MERGE_INTO_UNAVAILABLE);
    const opened = await this.branchHistoryOf(from, who);
    if (!branchAcceptsEdits(opened.branch.state)) throw new BranchRefusal(`Branch "${opened.branch.name}" is ${opened.branch.state}, so a new branch can't start from it. Pick an open branch.`);
    return opened;
  }

  /** #1339: merge one branch into another; never into Main. A preview saves nothing; an apply lands one revision on the target. */
  private async mergeInto(msg: Extract<BranchClientMessage, { type: "branch_merge_into" }>, who: BranchCaller): Promise<BranchServerMessage> {
    const { requestId } = msg;
    const registry = this.opts.registry;
    const host = this.opts.mergeInto;
    if (msg.includeIds !== undefined && msg.closeSource) throw new BranchRefusal("A selected merge keeps its source open. Omit closeSource.");
    if (msg.target.toLowerCase() === "main") throw new BranchRefusal(MERGE_INTO_MAIN_REFUSED);
    if (msg.source.toLowerCase() === "main") throw new BranchRefusal(MERGE_FROM_MAIN);
    if (!host || !isLineageStore(registry)) throw new BranchRefusal(MERGE_INTO_UNAVAILABLE);
    if (msg.source === msg.target) throw new BranchRefusal(MERGE_INTO_SAME);
    const rows = await registry.rows(this.baseModelId);
    const targetRow = rows.find((r) => r.lineage.id === msg.target);
    const sourceRow = rows.find((r) => r.lineage.id === msg.source);
    if (!targetRow || !sourceRow) throw new BranchRefusal(NO_SUCH_COPY);
    // The model's first line is Main, whatever its id: only the reviewed merge changes it.
    if (targetRow.lineage.parent === null) throw new BranchRefusal(MERGE_INTO_MAIN_REFUSED);
    if (sourceRow.lineage.parent === null) throw new BranchRefusal(MERGE_FROM_MAIN);
    const [sourceRef, targetRef] = await Promise.all([registry.get(lineageModelId(this.baseModelId, sourceRow.lineage)), registry.get(lineageModelId(this.baseModelId, targetRow.lineage))]);
    if (!sourceRef || !targetRef) throw new BranchRefusal(NO_SUCH_COPY);
    const [source, target] = await this.withParents([sourceRef, targetRef]);
    if (!source || !target) throw new BranchRefusal(NO_SUCH_COPY);
    if (!branchAcceptsEdits(target.state)) throw new BranchRefusal(`Branch "${target.name}" is ${target.state}, so nothing can be merged into it. Pick an open branch.`);
    if (!branchAcceptsEdits(source.state)) throw new BranchRefusal(`Branch "${source.name}" is ${source.state}; only an open branch's work can be merged.`);
    // Check every write before either side changes. Carrying work needs read on the source; closing it needs the same edit right as branch_close.
    if (who.lineage) {
      this.requireEditOn(rows, who.lineage, target.branchId);
      if (msg.closeSource) this.requireEditOn(rows, who.lineage, source.branchId);
      await this.branchHistoryOf(source.branchId, who);
    } else if (!who.canWrite) {
      throw new BranchRefusal(BRANCH_EDIT_REQUIRED);
    }
    const lookup = lineageLookup(rows.map((r) => r.lineage));
    const ancestor = commonAncestor(lookup, source.branchId, target.branchId);
    const decided = () => Promise.all([host.decided(source.branchId), host.decided(target.branchId)]);
    await decided();
    const [sourceLine, targetLine, upgradePolicy] = await Promise.all([host.line(source.branchId), host.line(target.branchId), host.upgradePolicy?.(target.branchId)]);
    // Branches that brought work to the target are read for what they had of the source. Their names never reach the answer: the caller may not be able to open them.
    const { named, followed, carrying } = carryingBranches({ baseModelId: this.baseModelId, line: host.line, decided: host.decided }, rows, source.branchId);
    const computed = await computeBranchMergeInto({ source, target, ancestorRevision: ancestor.revision, sourceLine, targetLine, upgradePolicy, ...(named(source.branchId) && named(target.branchId) ? { carrying } : {}), ...(msg.includeIds ? { includeIds: msg.includeIds.map(asElementId) } : {}), ...(msg.resolutions && msg.resolutions.length > 0 ? { resolutions: msg.resolutions } : {}) });
    // The ancestor came from `rows`. A rebase since then would pair it, or a record, with other work.
    const rebased = async (...ids: readonly string[]) => {
      const now = await registry.rows(this.baseModelId);
      return ids.some((id) => lineStartIn(now, id) !== lineStartIn(rows, id));
    };
    await Promise.all([decided(), ...followed.map((id) => host.decided(id))]);
    if (await rebased(source.branchId, target.branchId, ...followed)) throw new BranchRefusal(msg.preview ? MERGE_INTO_REBASED : MERGE_INTO_STALE);
    // A rebase between preview and apply can change which deletions the target inherited
    // without moving either endpoint. Bind its start token to the lines actually read.
    // A caller with access to both endpoints needn't have access to the branches between.
    const targetStart = startIn(rows, target.branchId);
    const starts = {
      sourceStart: startIn(rows, source.branchId),
      targetStart: followed.length === 0 ? targetStart : sha256HexOf(JSON.stringify([targetStart, followed.slice().sort().map((id) => [id, lineStartIn(rows, id)])])),
    };
    const { expect } = msg;
    if (!msg.preview && expect && (expect.sourceHead !== computed.sourceHead || expect.targetHead !== computed.targetHead ||
        (expect.sourceStart ?? starts.sourceStart) !== starts.sourceStart || (expect.targetStart ?? starts.targetStart) !== starts.targetStart)) {
      throw new BranchRefusal(MERGE_INTO_STALE);
    }
    const { plan } = computed;
    if (plan.groupedKeepRefusal) throw new BranchRefusal(plan.groupedKeepRefusal);
    const where = `${msg.includeIds ? "selected elements from " : ""}"${source.name}" into "${target.name}"`;
    const connectionCounts = msg.includeIds && (plan.addConnections.length || plan.removeConnections.length)
      ? { added: plan.addConnections.length, removed: plan.removeConnections.length }
      : null;
    const connections = connectionCounts ? `, connections added ${connectionCounts.added}, connections removed ${connectionCounts.removed}` : "";
    const counts = `${plan.creates.length} new, ${plan.edits.length} changed, ${plan.deletes.length} removed${connections}`;
    const answer = {
      type: "branch_merge_into_result" as const,
      requestId,
      source,
      target,
      base: { kind: computed.base.kind, revision: computed.base.sourceRevision },
      sourceHead: computed.sourceHead,
      targetHead: computed.targetHead,
      ...starts,
      creates: plan.creates,
      edits: plan.edits,
      deletes: plan.deletes,
      autoMergedIds: plan.autoMergedIds,
      ...(connectionCounts ? { connectionCounts } : {}),
      conflicts: plan.conflicts,
      ...(plan.resolutions.length > 0 ? { resolutions: plan.resolutions } : {}),
      ...(plan.notDeleted.length > 0 ? { notDeleted: plan.notDeleted } : {}),
      ...(computed.cutShort ? { checkCutShort: true } : {}),
    };
    // What the supplied resolutions did: applied, not applied, or naming nothing in this merge.
    const settled = plan.resolutions.length > 0 ? ` ${mergeResolutionWords(plan.resolutions)}` : "";
    // Then what this merge can't settle, in every answer.
    const left = notDeletedWords(plan.notDeleted, `"${source.name}"`, `"${target.name}"`);
    const cut = computed.cutShort ? ` ${carryingCutShortWords(`"${target.name}"`)}` : "";
    const resolved = `${settled}${left ? ` ${left}` : ""}${cut}`;
    if (plan.conflicts.length > 0) {
      return { ...answer, status: "conflict", message: `Merging ${where} has ${plan.conflicts.length} conflict${plan.conflicts.length === 1 ? "" : "s"}. Nothing was changed. ${mergeIntoConflictWords(plan.conflicts, target.name, source.name)}${resolved}` };
    }
    if (!mergeIntoPlanHasWrites(plan)) {
      const why = plan.resolutions.some((r) => r.outcome === "applied")
        ? "The selected resolutions leave no changes to merge."
        : msg.includeIds ? "The selected elements have no changes to merge."
        : left || cut ? `"${source.name}" has nothing this merge would change on "${target.name}".`
        : `There are no pending changes from "${source.name}" to "${target.name}". The branches can still differ. Compare the records you need on both branches.`;
      return { ...answer, status: "up_to_date", message: why + resolved };
    }
    if (msg.preview) {
      return { ...answer, status: "preview", message: `Merge ${where} would land one revision on "${target.name}": ${counts}.${msg.closeSource ? ` This would also close "${source.name}" and keep its history.` : ""} Nothing was saved by this preview.${resolved}` };
    }
    const actor = { id: who.actorId, name: who.actorId, kind: who.actorId.startsWith("agent:") ? ("agent" as const) : ("human" as const) };
    const label = `Merge ${msg.includeIds ? "selection from Rev " + computed.sourceHead + " of " : ""}"${source.name}" into "${target.name}"${msg.summary ? `: ${msg.summary}` : ""}`.slice(0, 160);
    const landed = await host.land({ target, source, actor, managerRequired: who.canManage === false, plan, ...(msg.includeIds ? {} : { sourceRevision: computed.sourceHead }), targetHead: computed.targetHead, label, recheck: async () => ((await rebased(target.branchId, ...followed)) ? MERGE_INTO_STALE : null) });
    if (!landed.ok) throw new BranchRefusal(landed.message);
    // The target is already durable. Never report a refused merge if only the optional close failed.
    let sourceClosed = false;
    if (msg.closeSource && host.closeSource) {
      try {
        const closed = await host.closeSource(source, computed.sourceHead, (latest) => {
          if (startIn(latest, source.branchId) !== starts.sourceStart) return false;
          const caller = who.current ? who.current() : who;
          if (!caller || caller.actorId !== who.actorId) return false;
          if (!caller.lineage) return !who.lineage && caller.canWrite;
          this.requireEditOn(latest, caller.lineage, source.branchId);
          return true;
        });
        if (closed) {
          this.setCurrent(closed);
          sourceClosed = true;
        }
      } catch (err) {
        if (!(err instanceof BranchRefusal)) console.error("[bim-sync] source close after merge failed", { modelId: source.modelId, err });
      }
    }
    const closeResult = sourceClosed ? ` "${source.name}" is closed; its history is kept.` : msg.closeSource ? " Check the source branch before closing it. Its closure could not be confirmed." : "";
    return {
      ...answer,
      source: sourceClosed ? { ...source, state: "closed" } : source,
      status: "merged",
      revision: landed.revision,
      ...(sourceClosed ? { sourceClosed } : {}),
      message: `Merged ${where} as Rev ${landed.revision} (${counts}).${closeResult}${resolved}`,
    };
  }

  /** #1488: preview or create a proposed reversal branch for a specific historical merge revision on Main. */
  private async reverseMerge(
    msg: Extract<BranchClientMessage, { type: "branch_reverse_merge" }>,
    who: BranchCaller,
  ): Promise<Extract<BranchServerMessage, { type: "branch_reverse_merge_result" }>> {
    const { requestId } = msg;
    const host = this.opts.reverseMerge;
    if (!host) throw new BranchRefusal(MERGE_REVERSAL_UNAVAILABLE);
    const registry = this.opts.registry;
    const lineageStore = isLineageStore(registry) ? registry : null;

    if (who.lineage && lineageStore) {
      const rows = await lineageStore.rows(this.baseModelId);
      if (msg.preview) this.requireReadOn(rows, who.lineage, ROOT_LINEAGE_ID);
      else this.requireEditOn(rows, who.lineage, ROOT_LINEAGE_ID);
    }
    if (!msg.preview && !who.canWrite) throw new BranchRefusal(BRANCH_EDIT_REQUIRED);

    const visibleBranches = who.lineage && lineageStore
      ? await this.readableBranches(lineageStore, who.lineage, this.servesMergeInto())
      : await registry.list(this.baseModelId);
    const readableSources = who.lineage && lineageStore ? new Set(visibleBranches.map((b) => b.branchId)) : undefined;

    const mainLine = await host.mainLine();
    const computed = await computeMergeReversal({
      revision: msg.revision,
      mainLine,
      ...(readableSources ? { readableSources } : {}),
    });
    const { plan, mainHead, mainSettings } = computed;
    if (msg.expectMainHead !== undefined && mainHead !== msg.expectMainHead) {
      throw new BranchRefusal(MERGE_REVERSAL_STALE(msg.expectMainHead, mainHead));
    }

    const sourceBranchName = plan.target.sourceBranchId
      ? visibleBranches.find((b) => b.branchId === plan.target.sourceBranchId)?.name
      : undefined;
    const connCounts =
      plan.addConnections.length + plan.removeConnections.length > 0
        ? { added: plan.addConnections.length, removed: plan.removeConnections.length }
        : undefined;
    const baseAnswer = {
      type: "branch_reverse_merge_result" as const,
      requestId,
      target: plan.target,
      ...(sourceBranchName ? { sourceBranchName } : {}),
      mainHead,
      creates: plan.creates,
      edits: plan.edits,
      deletes: plan.deletes,
      autoMergedIds: plan.autoMergedIds,
      ...(connCounts ? { connectionCounts: connCounts } : {}),
      ...(plan.changedSettingsKeys.length > 0 ? { changedSettingsKeys: plan.changedSettingsKeys } : {}),
      conflicts: plan.conflicts,
      keptLaterRevisions: plan.keptLaterRevisions,
    };

    const keptCount = plan.keptLaterRevisions.length;
    const keptWords = keptCount > 0
      ? ` ${keptCount} later revision${keptCount === 1 ? "" : "s"} on Main stay untouched.`
      : "";

    if (plan.conflicts.length > 0) {
      return {
        ...baseAnswer,
        status: "conflict",
        message: `${mergeReversalConflictWords(plan.conflicts, plan.target.revision)} Main was not changed.`,
      };
    }

    if (!mergeReversalHasWrites(plan)) {
      return {
        ...baseAnswer,
        status: "already_reversed",
        message: `${MERGE_REVERSAL_ALREADY_REVERSED_REFUSAL}${keptWords}`,
      };
    }

    const counts = mergeReversalChangeCounts(plan);
    const sourceLabel = sourceBranchName ? `"${sourceBranchName}"` : `Rev ${plan.target.revision}`;
    if (msg.preview) {
      return {
        ...baseAnswer,
        status: "preview",
        message: `Reversing merge Rev ${plan.target.revision} (${sourceLabel}) against Main Rev ${mainHead} would propose: ${counts}.${keptWords} Main stays unchanged until the reversal branch is reviewed and approved.`,
      };
    }

    const branchName = msg.name ?? defaultReversalBranchName(plan.target, sourceBranchName);
    const summaryNote = msg.summary ? `: ${msg.summary}` : "";
    const label = `Reverse merge r${plan.target.revision} (${sourceBranchName ?? plan.target.label})${summaryNote}`.slice(0, 160);
    const actor = {
      id: who.actorId,
      name: who.actorId,
      kind: who.actorId.startsWith("agent:") ? ("agent" as const) : ("human" as const),
    };

    const recheck = async (): Promise<string | null> => {
      const caller = who.current ? who.current() : who;
      if (!caller || (caller.actorId !== "*" && caller.actorId !== who.actorId) || !caller.canWrite) return BRANCH_EDIT_REQUIRED;
      if (caller.lineage && lineageStore) {
        try {
          this.requireEditOn(await lineageStore.rows(this.baseModelId), caller.lineage, ROOT_LINEAGE_ID);
        } catch (err) {
          return err instanceof BranchRefusal ? err.message : LINEAGE_RIGHTS_WORDS.noEdit;
        }
      }
      const liveHead = Number((await (await host.mainLine()).head()).revision);
      if (liveHead !== mainHead) return MERGE_REVERSAL_STALE(mainHead, liveHead);
      return null;
    };

    const created = await host.createReversalBranch({
      name: branchName,
      baseRevision: mainHead,
      settings: mainSettings,
      actor,
      managerRequired: who.canManage === false,
      plan,
      label,
      recheck,
    });
    if (!created.ok) throw new BranchRefusal(created.message);

    const branch = await this.withParent(created.branch);
    return {
      ...baseAnswer,
      status: "created",
      branch,
      branchHead: created.branchHead,
      message: `Started proposed reversal branch "${branch.name}" at Rev ${created.branchHead} from Main Rev ${mainHead} (${counts}).${keptWords} Main stays unchanged until this proposal passes review and approval.`,
    };
  }

  /** The branch approval and review-submission rules as they hold where this caller is. Empty when unreadable or unauthorized: never a guess. */
  private async branchPolicyRules(who: BranchCaller): Promise<{ readonly approvals?: BranchApprovals; readonly reviewRules?: BranchReviewRules }> {
    const { registry, mainHead, head } = this.opts;
    const branch = this.branch;
    const read = branch ? mainHead : head;
    if (!read) return {};
    try {
      if (branch && isLineageStore(registry)) {
        const rows = await registry.rows(this.baseModelId);
        const row = rows.find((r) => r.lineage.id === branch.branchId);
        const root = rows.find((r) => r.lineage.parent === null);
        if (!row || !root) return {};
        // Private, shop and submittal copies ask whatever Main's rules say, so their readers hear only that.
        if (row.lineage.role !== "proposal") return { approvals: "each_step", reviewRules: DEFAULT_BRANCH_REVIEW_RULES };
        if (who.lineage && !rightsOn(who.lineage.rightsOf([root]), root.lineage.id).has("read")) return {};
      }
      const settings = (await read()).settings;
      return {
        approvals: branchApprovalsOf(settings),
        reviewRules: branchReviewRulesOf(settings),
      };
    } catch (err) {
      console.error("[bim-sync] reading the branch approval rule failed", { modelId: this.opts.modelId, err });
      return {};
    }
  }

  private async coordinationPolicyFor(who: BranchCaller): Promise<CoordinationPolicy> {
    const { registry, mainHead, head } = this.opts;
    const read = this.branch ? mainHead : head;
    if (!read) return DEFAULT_COORDINATION_POLICY;
    try {
      if (this.branch && who.lineage && isLineageStore(registry)) {
        const rows = await registry.rows(this.baseModelId);
        const root = rows.find((r) => r.lineage.parent === null);
        if (root && !rightsOn(who.lineage.rightsOf([root]), root.lineage.id).has("read")) {
          return DEFAULT_COORDINATION_POLICY;
        }
      }
      return coordinationPolicyOf((await read()).settings);
    } catch {
      return DEFAULT_COORDINATION_POLICY;
    }
  }

  private async readableBranchIdSet(who: BranchCaller): Promise<Set<string>> {
    const registry = this.opts.registry;
    const ids = new Set<string>();
    if (who.lineage && isLineageStore(registry)) {
      const rows = await registry.rows(this.baseModelId);
      const byId = new Map(rows.map((r) => [r.lineage.id, r]));
      const lookup = lineageLookup(rows.map((r) => r.lineage));
      for (const row of rows) {
        const chain = lineageChain(lookup, row.lineage.id).flatMap((l) => byId.get(l.lineage.id) ?? []);
        const rights = who.lineage.rightsOf(chain);
        if (!rightsOn(rights, row.lineage.id).has("read")) continue;
        ids.add(row.lineage.parent === null ? MAIN_LINE_ID : row.lineage.id);
      }
      return ids;
    }
    ids.add(MAIN_LINE_ID);
    const listed = await registry.list(this.baseModelId);
    for (const ref of listed) ids.add(ref.branchId);
    return ids;
  }

  private async checkDependencies(dependencies: readonly CoordinationDependency[], readable: ReadonlySet<string>) {
    if (!dependencies.some(d => d.status !== "resolved")) return dependencies;
    const read: ReadCoordinationElements = this.opts.coordinationElements ?? (async (id, ids) => {
      if (id === MAIN_LINE_ID || id === this.branch?.branchId) {
        const head = await (id === MAIN_LINE_ID && this.branch ? this.opts.mainHead : this.opts.head)?.();
        if (!head) throw new Error("Cannot read this model.");
        return Object.fromEntries(ids.map(key => [key, head.elements[key] ?? null]));
      }
      const copy = await this.opts.historyOfBranch?.(id);
      if (!copy) throw new Error("Cannot read this branch.");
      return copy.history.elementsAt(await copy.history.headRevision(), ids);
    });
    return verifyDependencies(dependencies, readable, await this.opts.registry.list(this.baseModelId), read);
  }

  private requireCoordinationEdit(who: BranchCaller): void {
    if (!who.canWrite) throw new BranchRefusal(BRANCH_EDIT_REQUIRED);
  }

  private async requireBranchCoordinationEdit(who: BranchCaller, branchId: string): Promise<void> {
    this.requireCoordinationEdit(who);
    if (branchId !== MAIN_LINE_ID && who.lineage && isLineageStore(this.opts.registry)) {
      this.requireEditOn(await this.opts.registry.rows(this.baseModelId), who.lineage, branchId);
    }
  }

  private async answerCoordination(
    msg: Extract<
      BranchClientMessage,
      {
        type:
          | "coordination_read"
          | "coordination_upsert_assignment"
          | "coordination_release_assignment"
          | "coordination_record_dependency"
          | "coordination_remove_dependency"
          | "coordination_ack_notices"
          | "coordination_propose_resolution"
          | "coordination_confirm_resolution";
      }
    >,
    who: BranchCaller,
  ): Promise<BranchServerMessage> {
    const store = this.opts.coordination;
    if (!store) throw new BranchRefusal("Cross-branch coordination isn't available on this model server yet.");
    const { requestId } = msg;
    const owner = ownerFromActorId(who.actorId, who.actorName);
    const principalKey = coordinationOwnerKey(owner);
    const currentBranchId = this.branch?.branchId ?? MAIN_LINE_ID;
    const currentBranchName = this.branch?.name ?? "Main";

    switch (msg.type) {
      case "coordination_read": {
        const readableBranchIds = await this.readableBranchIdSet(who);
        if (msg.branchId && !readableBranchIds.has(msg.branchId)) {
          throw new BranchRefusal(LINEAGE_RIGHTS_WORDS.noRead);
        }
        const [record, policy] = await Promise.all([store.read(this.baseModelId), this.coordinationPolicyFor(who)]);
        const filtered = filterCoordinationForViewer(record, {
          readableBranchIds,
          canReadRestrictedSources: who.canReadRestrictedSources !== false,
          branchId: msg.branchId ?? currentBranchId,
          principalKey,
          ...(msg.sinceSeq !== undefined ? { sinceSeq: msg.sinceSeq } : {}),
          ...(msg.unreadOnly !== undefined ? { unreadOnly: msg.unreadOnly } : {}),
          ...(msg.includeClosed !== undefined ? { includeClosed: msg.includeClosed } : {}),
        });
        const dependencies = await this.checkDependencies(filtered.dependencies, readableBranchIds);
        return { type: "coordination_state", requestId, policy, ...filtered, dependencies };
      }
      case "coordination_upsert_assignment": {
        await this.requireBranchCoordinationEdit(who, currentBranchId);
        const readableBranchIds = await this.readableBranchIdSet(who);
        const saved = await store.upsertAssignment(this.baseModelId, {
          ...(msg.assignmentId ? { assignmentId: msg.assignmentId } : {}),
          branchId: currentBranchId,
          branchName: currentBranchName,
          owner,
          ...(who.canManage ? { canManage: true } : {}),
          summary: msg.summary,
          scope: msg.scope,
          ...(msg.role ? { role: msg.role } : {}),
          ...(msg.status ? { status: msg.status } : {}),
        });
        // Never leak overlapping assignments from restricted branches this caller cannot read.
        const overlaps = saved.overlaps.filter((o) => readableBranchIds.has(o.existingBranchId));
        return { type: "coordination_assignment_saved", requestId, assignment: saved.assignment, overlaps };
      }
      case "coordination_release_assignment": {
        await this.requireBranchCoordinationEdit(who, currentBranchId);
        const assignment = await store.releaseAssignment(this.baseModelId, {
          assignmentId: msg.assignmentId,
          owner,
          ...(who.canManage ? { canManage: true } : {}),
          ...(msg.status ? { status: msg.status } : {}),
        });
        return { type: "coordination_assignment_saved", requestId, assignment, overlaps: [] };
      }
      case "coordination_record_dependency": {
        await this.requireBranchCoordinationEdit(who, currentBranchId);
        const readableBranchIds = await this.readableBranchIdSet(who);
        if (msg.sourceBranchId && !readableBranchIds.has(msg.sourceBranchId)) {
          throw new BranchRefusal(LINEAGE_RIGHTS_WORDS.noRead);
        }
        let baseline = msg.baseline;
        if (!baseline && this.opts.head) {
          const headModel = await this.opts.head();
          const el = headModel.elements[msg.elementId];
          if (el) baseline = captureElementBaseline(el, msg.fields);
        }
        const dependency = await store.recordDependency(this.baseModelId, {
          ...(msg.dependencyId ? { dependencyId: msg.dependencyId } : {}),
          ...(msg.assignmentId ? { assignmentId: msg.assignmentId } : {}),
          branchId: currentBranchId,
          branchName: currentBranchName,
          owner,
          ...(who.canManage ? { canManage: true } : {}),
          target: {
            elementId: msg.elementId,
            ...(msg.fields && msg.fields.length > 0 ? { fields: msg.fields } : {}),
            ...(msg.sourceBranchId ? { sourceBranchId: msg.sourceBranchId } : {}),
          },
          ...(msg.dependentElementIds ? { dependentElementIds: msg.dependentElementIds } : {}),
          assumption: msg.assumption,
          ...(baseline ? { baseline } : {}),
        });
        // It is saved by now, so a failed check must not read as a refusal: a retry would record it twice.
        const [checked] = await this.checkDependencies([dependency], readableBranchIds).catch(() => []);
        return { type: "coordination_dependency_saved", requestId, dependency: checked ?? { ...dependency, unchecked: true } };
      }
      case "coordination_remove_dependency": {
        await this.requireBranchCoordinationEdit(who, currentBranchId);
        await store.removeDependency(this.baseModelId, {
          dependencyId: msg.dependencyId,
          owner,
          ...(who.canManage ? { canManage: true } : {}),
        });
        return { type: "coordination_ok", requestId };
      }
      case "coordination_ack_notices": {
        const targetBranch = msg.branchId ?? currentBranchId;
        const readableBranchIds = await this.readableBranchIdSet(who);
        if (!readableBranchIds.has(targetBranch)) {
          throw new BranchRefusal(LINEAGE_RIGHTS_WORDS.noRead);
        }
        const cursorSeq = await store.acknowledgeNotices(this.baseModelId, {
          principalKey,
          branchId: targetBranch,
          upToSeq: msg.upToSeq,
        });
        return { type: "coordination_ok", requestId, cursorSeq };
      }
      case "coordination_propose_resolution": {
        await this.requireBranchCoordinationEdit(who, currentBranchId);
        const readableBranchIds = await this.readableBranchIdSet(who);
        if (msg.questionBranchId && !readableBranchIds.has(msg.questionBranchId)) {
          throw new BranchRefusal(LINEAGE_RIGHTS_WORDS.noRead);
        }
        const proposal = await store.proposeResolution(this.baseModelId, {
          questionId: msg.questionId,
          ...(msg.questionNumber ? { questionNumber: msg.questionNumber } : {}),
          ...(msg.questionBranchId ? { questionBranchId: msg.questionBranchId } : {}),
          sourceBranchId: currentBranchId,
          sourceBranchName: currentBranchName,
          proposedBy: owner,
          proposedAnswer: msg.proposedAnswer,
          sources: msg.sources,
        });
        return { type: "coordination_proposal_saved", requestId, proposal };
      }
      case "coordination_confirm_resolution": {
        await this.requireBranchCoordinationEdit(who, currentBranchId);
        const confirmedByHuman = !isAgentOwner(owner) || who.canManage === true || (who.wildcardLocal === true && msg.humanConfirmed === true);
        if (!confirmedByHuman) {
          throw new BranchRefusal("Confirming a proposed question resolution into a project decision requires a person's confirmation.");
        }
        const readableBranchIds = await this.readableBranchIdSet(who);
        const currentRecord = await store.read(this.baseModelId);
        const existing = currentRecord.proposals.find((p) => p.id === msg.proposalId);
        if (existing && (!readableBranchIds.has(existing.sourceBranchId) || (existing.questionBranchId && !readableBranchIds.has(existing.questionBranchId)))) {
          throw new BranchRefusal(LINEAGE_RIGHTS_WORDS.noRead);
        }
        const proposal = await store.confirmResolution(this.baseModelId, {
          proposalId: msg.proposalId,
          decision: msg.decision,
          confirmedBy: {
            accountId: owner.accountId,
            ...(owner.displayName ? { displayName: owner.displayName } : {}),
          },
          ...(msg.note ? { note: msg.note } : {}),
        });
        return { type: "coordination_proposal_saved", requestId, proposal };
      }
    }
  }

  /** Only parent-aware branch lists and explicitly requested history lanes include nested forks. */
  private async readableBranches(store: LineageStore, lineage: PrincipalLineage, includeNested = false): Promise<BranchRef[]> {
    const rows = await store.rows(this.baseModelId);
    const byId = new Map(rows.map((r) => [r.lineage.id, r]));
    const lookup = lineageLookup(rows.map((r) => r.lineage));
    const out: { ref: BranchRef; at: string }[] = [];
    for (const row of rows) {
      const parent = row.lineage.parent ? byId.get(row.lineage.parent.lineageId) : undefined;
      const ref = lineageAsBranchRef(this.baseModelId, row.lineage, parent?.lineage);
      // Only parent-aware peers can safely display a stored fork of a fork.
      if (!ref && !(includeNested && parent?.lineage.parent)) continue;
      const chain = lineageChain(lookup, row.lineage.id).flatMap((l) => byId.get(l.lineage.id) ?? []);
      const rights = lineage.rightsOf(chain);
      if (!rightsOn(rights, row.lineage.id).has("read")) continue;
      // A direct grant on a child does not by itself disclose its parent.
      if (!ref && chain.some(({ lineage: ancestor }) => !rightsOn(rights, ancestor.id).has("read"))) continue;
      const branch = await this.opts.registry.get(lineageModelId(this.baseModelId, row.lineage)) ?? ref;
      if (branch) out.push({ ref: branch, at: row.lineage.createdAt });
    }
    return out.sort((a, b) => b.at.localeCompare(a.at)).map((o) => o.ref);
  }

  private requireEditOn(rows: readonly LineageRow[], lineage: PrincipalLineage, lineageId: string): void {
    const byId = new Map(rows.map((r) => [r.lineage.id, r]));
    if (!byId.has(lineageId)) throw new BranchRefusal(NO_SUCH_COPY);
    const chain: LineageRow[] = lineageChain(lineageLookup(rows.map((r) => r.lineage)), lineageId).flatMap((l) => byId.get(l.lineage.id) ?? []);
    if (!rightsOn(lineage.rightsOf(chain), lineageId).has("edit")) throw new BranchRefusal(LINEAGE_RIGHTS_WORDS.noEdit);
  }

  private requireReadOn(rows: readonly LineageRow[], principal: PrincipalLineage, id: string): LineageRow {
    const byId = new Map(rows.map(row => [row.lineage.id, row]));
    const target = byId.get(id);
    if (!target) throw new BranchRefusal(NO_SUCH_COPY);
    const chain = lineageChain(key => byId.get(key)?.lineage, id).flatMap(link => byId.get(link.lineage.id) ?? []);
    if (!rightsOn(principal.rightsOf(chain), id).has("read")) throw new BranchRefusal(LINEAGE_RIGHTS_WORDS.noRead);
    return target;
  }

  private async branchHistoryOf(branchId: string, who: BranchCaller): Promise<{ readonly history: HistoryReader; readonly branch: BranchRef }> {
    if (who.lineage && isLineageStore(this.opts.registry)) {
      this.requireReadOn(await this.opts.registry.rows(this.baseModelId), who.lineage, branchId);
    }
    return this.openBranchHistory(branchId);
  }

  private async openBranchHistory(branchId: string): Promise<{ readonly history: HistoryReader; readonly branch: BranchRef }> {
    if (!this.opts.historyOfBranch) throw new BranchRefusal("This model server can compare with Main only.");
    const found = await this.opts.historyOfBranch(branchId);
    if (!found) throw new BranchRefusal(NO_SUCH_COPY);
    return found;
  }

  /** On a copy the wire name "main" selects its live parent. A grant on the child need not include it. */
  private async mainHistory(who: BranchCaller): Promise<HistoryReader> {
    const branch = this.branch;
    if (!branch) return this.opts.history;
    const { main, registry } = this.opts;
    if (!main) throw new BranchRefusal(NOT_ON_A_BRANCH);
    if (!who.lineage) return main;
    if (!isLineageStore(registry)) throw new BranchRefusal(LINEAGE_RIGHTS_WORDS.noRead);
    const rows = await registry.rows(this.baseModelId);
    const parent = rows.find(row => row.lineage.id === branch.branchId)?.lineage.parent;
    if (!parent) throw new BranchRefusal(LINEAGE_RIGHTS_WORDS.noRead);
    const target = this.requireReadOn(rows, who.lineage, parent.lineageId);
    // Pin a nested read to the authorized copy even if a concurrent rebase changes the live parent.
    if (target.lineage.parent && this.opts.historyOfBranch) return (await this.openBranchHistory(target.lineage.id)).history;
    return main;
  }
}
