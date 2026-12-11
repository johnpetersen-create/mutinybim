import {
  ForkHistoryError,
  HISTORY_MAIN_LINEAGE_ID,
  asElementId,
  branchAcceptsEdits,
  branchClosedMessage,
  branchModelId,
  forkSteps,
  parseBranchModelId,
  summarizeChangeset,
  type BranchRef,
  type HistoryCommitSummary,
  type MergeResolution,
  type ModelState,
} from "@permitzip/bim-kernel";
import { lineageChain, lineageLookup, lineageModelId } from "@permitzip/bim-kernel/lineages";
import { answerCoverage, COVERAGE_WORDS, CoverageRefusal } from "./coverage";
import { BRANCH_EDIT_REQUIRED, type BranchClientMessage, type BranchServerMessage } from "./protocol";
import { idsChangedBetween, idsChangedMainVsBranch, type HistoryReader } from "./history";
import { BranchRefusal, type BranchRegistry } from "./registry";
import { createChildLineage } from "../lineages/registry";
import type { PrincipalLineage } from "../authorization";
import { lineageAsBranchRef } from "../lineages/protocol";
import { LINEAGE_RIGHTS_WORDS, rightsOn, type LineageRow } from "../lineages/rights";
import type { LineageStore } from "../lineages/service";

/** Who is asking (the hub's principal for the connection). */
export interface BranchCaller {
  readonly actorId: string;
  readonly canWrite: boolean;
  /** Round 11 (W11): the caller's rights per copy; with it, lists show only copies they can read and closing a copy needs edit on it. */
  readonly lineage?: PrincipalLineage;
}

export interface BranchServiceOptions {
  /** The model this hub serves: Main's id, or a branch's `<base>~<branch>` id. */
  readonly modelId: string;
  readonly registry: BranchRegistry;
  /** This model's history (on a branch: `branchHistory`). */
  readonly history: HistoryReader;
  /** On a branch: Main's history, for "compare with Main". */
  readonly main?: HistoryReader;
  /** Optional sibling/child copy history lookup for visual branch-to-branch compare (Main vs branch or branch A vs branch B). */
  readonly historyOfBranch?: (branchId: string) => Promise<{ readonly history: HistoryReader; readonly branch: BranchRef } | null>;
  /** On a branch: its record as loaded. */
  readonly branch?: BranchRef | null;
  /** The model as it stands (round 9 `coverage_check` reads classes, systems and sheets from it). Absent: coverage isn't served. */
  readonly head?: () => Promise<ModelState>;
  /** On a branch: pull/rebase Main's latest changes into this open branch, optionally resolving conflicts. */
  readonly rebase?: (
    who: BranchCaller,
    resolutions?: readonly MergeResolution[],
  ) => Promise<Omit<Extract<BranchServerMessage, { type: "branch_rebase_result" }>, "type" | "requestId">>;
}

/** Round 8b words, no longer said by this service (a branch session makes a copy of itself, round 11); kept for callers that still read it. */
export const START_BRANCH_FROM_MAIN = "Branches start from Main. Switch back to Main, then start a new branch.";
export const NOT_ON_A_BRANCH = "This session is on Main, so there is no Main to compare with. Open a branch first.";
export const HISTORY_EDIT_PENDING = "This revision includes an edit of yours that is still being saved. Try again when it is saved.";
const REQUEST_FAILED = "The model server couldn't do that just now; see its log. Try again.";
const NO_SUCH_COPY = "That copy no longer exists. Pick another from the list.";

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

  /** This service answers `coverage_check` (its host gave it the model's head). */
  servesCoverage(): boolean {
    return this.opts.head !== undefined;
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
      if (err instanceof BranchRefusal || err instanceof ForkHistoryError || err instanceof CoverageRefusal) return { type: "request_refused", requestId, reason: err.message };
      console.error("[bim-sync] branch request failed", { type: msg.type, modelId: this.opts.modelId, err });
      return { type: "request_refused", requestId, reason: REQUEST_FAILED };
    }
  }

  private async answer(msg: BranchClientMessage, who: BranchCaller, visibleRevision?: (head: number) => number): Promise<BranchServerMessage> {
    const { requestId } = msg;
    const registry = this.opts.registry;
    switch (msg.type) {
      case "branch_list":
        return { type: "branches", requestId, branches: who.lineage && isLineageStore(registry) ? await this.readableBranches(registry, who.lineage) : await registry.list(this.baseModelId) };
      case "branch_create": {
        if (!who.canWrite) throw new BranchRefusal(BRANCH_EDIT_REQUIRED);
        const head = await this.opts.history.headRevision();
        const from = msg.fromRevision ?? head;
        if (from < head) forkSteps(head, from, await this.opts.history.changesBetween(from, head));
        else if (from > head) throw new BranchRefusal(`Version ${from} is newer than this model (it is at version ${head}).`);
        const forkSettings = this.opts.history.settingsAt ? await this.opts.history.settingsAt(from) : undefined;
        // Round 11 (L11): any copy can be a parent; a branch session makes a copy of itself.
        const branch = this.branch
          ? await createChildLineage(registry, { parent: this.branch, name: msg.name, baseRevision: from, createdBy: who.actorId })
          : await registry.create({ baseModelId: this.baseModelId, name: msg.name, baseRevision: from, createdBy: who.actorId, ...(forkSettings ? { settings: forkSettings } : {}) });
        return { type: "branch_saved", requestId, branch };
      }
      case "branch_close": {
        if (!who.canWrite && !who.lineage) throw new BranchRefusal(BRANCH_EDIT_REQUIRED);
        const id = branchModelId(this.baseModelId, msg.branchId);
        if (who.lineage && isLineageStore(registry)) await this.requireEditOn(registry, who.lineage, msg.branchId);
        const branch = await registry.close(id, who.actorId);
        this.setCurrent(branch);
        return { type: "branch_saved", requestId, branch };
      }
      case "branch_rebase": {
        const branch = this.branch;
        if (!branch) throw new BranchRefusal(NOT_ON_A_BRANCH);
        if (!branchAcceptsEdits(branch.state)) throw new BranchRefusal(branchClosedMessage(branch.state));
        if (!who.canWrite && !who.lineage) throw new BranchRefusal(BRANCH_EDIT_REQUIRED);
        if (who.lineage && isLineageStore(registry)) await this.requireEditOn(registry, who.lineage, branch.branchId);
        if (!this.opts.rebase) throw new BranchRefusal("Rebasing from Main isn't available on this model server yet.");
        const resolutions: readonly MergeResolution[] | undefined = msg.resolutions?.map((r) => ({
          elementId: asElementId(r.elementId),
          ...(r.field !== undefined ? { field: r.field } : {}),
          choose: r.choose,
          ...(r.value !== undefined ? { value: r.value } : {}),
        }));
        const result = await this.opts.rebase(who, resolutions);
        if (result.status === "rebased") this.setCurrent(result.branch);
        return { type: "branch_rebase_result", requestId, ...result };
      }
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
          history = this.branch ? this.mainHistory() : this.opts.history;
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
              const main = this.branch ? this.mainHistory() : this.opts.history;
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
              const main = this.branch ? this.mainHistory() : this.opts.history;
              const mainHead = await main.headRevision();
              for (const id of await idsChangedBetween(left.history, left.branch.baseRevision, left.rev)) ids.add(id);
              for (const id of await idsChangedBetween(right.history, right.branch.baseRevision, right.rev)) ids.add(id);
              if (left.branch.baseRevision !== right.branch.baseRevision) {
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
            const main = this.mainHistory();
            const mainHead = await main.headRevision();
            const minBase = Math.min(this.branch.baseRevision, other.branch.baseRevision);
            for (const id of await idsChangedBetween(this.opts.history, this.branch.baseRevision, to)) ids.add(id);
            for (const id of await idsChangedBetween(other.history, other.branch.baseRevision, otherRev)) ids.add(id);
            if (this.branch.baseRevision !== other.branch.baseRevision) {
              const maxBase = Math.min(mainHead, Math.max(this.branch.baseRevision, other.branch.baseRevision));
              for (const id of await idsChangedBetween(main, minBase, maxBase)) ids.add(id);
            }
          }
          return { type: "changed_between_result", requestId, ids: [...ids].sort(), truncated: false };
        }
        const branch = this.branch;
        if (!branch) throw new BranchRefusal(NOT_ON_A_BRANCH);
        const main = this.mainHistory();
        const mainRevision = msg.from.revision === "head" ? await main.headRevision() : msg.from.revision;
        const ids = await idsChangedMainVsBranch(branch, this.opts.history, main, mainRevision);
        return { type: "changed_between_result", requestId, ids, truncated: false };
      }
      case "history_log": {
        const limit = Math.min(200, Math.max(1, msg.limit ?? 60));
        const includeBranches = msg.includeBranches ?? true;
        const main = this.branch ? this.mainHistory() : this.opts.history;
        const mainHead = await main.headRevision();
        const mainFrom = Math.max(0, mainHead - limit);
        const rawMain = await main.changesBetween(mainFrom, mainHead);
        const mainCommits = rawMain.slice(-limit).map((cs) => summarizeChangeset(cs, HISTORY_MAIN_LINEAGE_ID));
        const branchCommits: Record<string, readonly HistoryCommitSummary[]> = {};
        if (includeBranches) {
          const readBranchOwn = async (branch: BranchRef, history: HistoryReader): Promise<readonly HistoryCommitSummary[]> => {
            const bHead = await history.headRevision();
            if (bHead <= branch.baseRevision) return [];
            const from = Math.max(branch.baseRevision, bHead - limit);
            const rawB = await history.changesBetween(from, bHead);
            return rawB
              .filter((cs) => Number(cs.revision) > branch.baseRevision)
              .slice(-limit)
              .map((cs) => summarizeChangeset(cs, branch.branchId));
          };
          if (this.opts.historyOfBranch) {
            const visible = who.lineage && isLineageStore(registry)
              ? await this.readableBranches(registry, who.lineage)
              : await registry.list(this.baseModelId);
            for (const b of visible) {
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
          } else if (this.branch) {
            try {
              branchCommits[this.branch.branchId] = await readBranchOwn(this.branch, this.opts.history);
            } catch {
              branchCommits[this.branch.branchId] = [];
            }
          }
        }
        return { type: "history_log_result", requestId, mainHead, mainCommits, branchCommits };
      }
      case "coverage_check": {
        const head = this.opts.head;
        if (!head) throw new CoverageRefusal(COVERAGE_WORDS.unavailable);
        return answerCoverage(msg, { history: this.opts.history, main: this.opts.main ?? null, branch: this.branch, head });
      }
    }
  }

  /** Copies whose parent is the first copy, that the caller can read, in their branch form (`branch_list` for every page). */
  private async readableBranches(store: LineageStore, lineage: PrincipalLineage): Promise<BranchRef[]> {
    const rows = await store.rows(this.baseModelId);
    const byId = new Map(rows.map((r) => [r.lineage.id, r]));
    const lookup = lineageLookup(rows.map((r) => r.lineage));
    const out: { ref: BranchRef; at: string }[] = [];
    for (const row of rows) {
      const parent = row.lineage.parent ? byId.get(row.lineage.parent.lineageId) : undefined;
      const ref = lineageAsBranchRef(this.baseModelId, row.lineage, parent?.lineage);
      if (!ref) continue;
      const chain = lineageChain(lookup, row.lineage.id).flatMap((l) => byId.get(l.lineage.id) ?? []);
      if (!rightsOn(lineage.rightsOf(chain), row.lineage.id).has("read")) continue;
      const stored = await this.opts.registry.get(lineageModelId(this.baseModelId, row.lineage));
      out.push({ ref: stored ?? ref, at: row.lineage.createdAt });
    }
    return out.sort((a, b) => b.at.localeCompare(a.at)).map((o) => o.ref);
  }

  private async requireEditOn(store: LineageStore, lineage: PrincipalLineage, lineageId: string): Promise<void> {
    const rows = await store.rows(this.baseModelId);
    const byId = new Map(rows.map((r) => [r.lineage.id, r]));
    if (!byId.has(lineageId)) throw new BranchRefusal(NO_SUCH_COPY);
    const chain: LineageRow[] = lineageChain(lineageLookup(rows.map((r) => r.lineage)), lineageId).flatMap((l) => byId.get(l.lineage.id) ?? []);
    if (!rightsOn(lineage.rightsOf(chain), lineageId).has("edit")) throw new BranchRefusal(LINEAGE_RIGHTS_WORDS.noEdit);
  }

  private async branchHistoryOf(branchId: string, who: BranchCaller): Promise<{ readonly history: HistoryReader; readonly branch: BranchRef }> {
    if (!this.opts.historyOfBranch) throw new BranchRefusal("This model server can compare with Main only.");
    if (who.lineage && isLineageStore(this.opts.registry)) {
      const rows = await this.opts.registry.rows(this.baseModelId);
      const byId = new Map(rows.map((r) => [r.lineage.id, r]));
      if (!byId.has(branchId)) throw new BranchRefusal(NO_SUCH_COPY);
      const chain: LineageRow[] = lineageChain(lineageLookup(rows.map((r) => r.lineage)), branchId).flatMap((l) => byId.get(l.lineage.id) ?? []);
      if (!rightsOn(who.lineage.rightsOf(chain), branchId).has("read")) throw new BranchRefusal(LINEAGE_RIGHTS_WORDS.noRead);
    }
    const found = await this.opts.historyOfBranch(branchId);
    if (!found) throw new BranchRefusal(NO_SUCH_COPY);
    return found;
  }

  private mainHistory(): HistoryReader {
    if (!this.branch || !this.opts.main) throw new BranchRefusal(NOT_ON_A_BRANCH);
    return this.opts.main;
  }
}
