import {
  asBranchState,
  branchAcceptsEdits,
  branchClosedMessage,
  branchModelId,
  coordinationPolicyOf,
  MAIN_LINE_ID,
  openRebaseChild,
  branchWriteRefusal,
  forkState,
  pullRuleFor,
  type BimElement,
  type BranchRef,
  type BranchState,
  type Changeset,
  type ModelState,
  type PullRules,
  elementCount,
  timedWork,
} from "@permitzip/bim-kernel";
import {
  assertLineageAncestry,
  commonAncestor,
  lineageChain,
  lineageLookup,
  lineageModelId,
  mergeTarget,
  ROOT_LINEAGE_ID,
  type MergeTargetLink,
  type RecordedLineageAct,
} from "@permitzip/bim-kernel/lineages";
import { SyncHub, type HubOptions } from "../hub";
import { Sequencer, type FileBringer, type ModelSetupGate } from "../sequencer";
import { InMemoryCommitStore } from "../store";
import { SavedInMemoryCommitStore } from "../saved-store";
import { branchHistory, lazyHistory, storeHistory, type HistoryReader, type MergeFork } from "./history";
import { computeBranchRebase } from "./rebase";
import { carryingBranches, receivedReader } from "./received";
import { BranchRefusal, InMemoryBranchRegistry, type InMemoryRegistrySnapshot } from "./registry";
import { InMemoryCoordinationStore, type InMemoryCoordinationSnapshot } from "./coordination-store";
import { BranchService, type ReopenReview } from "./service";
import type { BranchMergeIntoHost } from "./merge-into";
import type { BranchReverseMergeHost } from "./reverse-merge";
import type { MergeApprovalSource, MergeSides } from "../merge/engine";
import { sequencerLander } from "../merge/lander";
import { mergeSessionHandler } from "../merge/session";
import type { ConnectionLineage } from "../authorization";
import { lineageHistory } from "../lineages/history";
import { LINEAGE_CHECKPOINT_EVERY, lineageCheckpointBody, openLineageHead, type LineageCheckpointStore, type OpenedLineageHead } from "../lineages/checkpoints";
import { LINEAGE_RIGHTS_WORDS, rightsOn, type LineageRow } from "../lineages/rights";
import { LineageService, lineageActKey, type LineageActRecorder } from "../lineages/service";

/** A host with authenticated sessions can bind the shared merge handler to
 * each branch, recheck grants before each landing and persist its receipt. */
export type InMemoryMergeSession = (input: {
  /** Merge sides for the default parent/re-parented line, or for a sibling branch from the same parent (#1436). */
  readonly sides: (targetId?: string | null) => Promise<MergeSides>;
  /** The sequencer receiving a reviewed merge: the default parent line, or a pinned sibling branch (#1436). */
  readonly target: (targetId?: string | null) => Promise<Sequencer | null>;
  readonly branchModelId: string;
  readonly branch: Sequencer;
  /**
   * The line a merge lands on, read when used: the parent, or the line the
   * parent merged into once it did (re-parent on merge). Read it once per
   * request so one landing never spans two lines.
   */
  readonly parent: Sequencer;
}) => NonNullable<HubOptions["merge"]>;

export interface ServedModel {
  readonly store: InMemoryCommitStore;
  readonly sequencer: Sequencer;
  readonly hub: SyncHub;
  /** How this copy was opened (null: the first copy). */
  readonly opened: OpenedLineageHead | null;
}

/** Signed acts kept in memory (tests, the development server). */
export class InMemoryLineageActs implements LineageActRecorder {
  readonly recorded: RecordedLineageAct[] = [];

  private readonly byKey = new Map<string, { readonly seq: number; readonly ref: string }>();

  async record(input: Parameters<LineageActRecorder["record"]>[0]): Promise<{ readonly seq: number; readonly ref: string }> {
    const key = lineageActKey(input);
    const already = this.byKey.get(key);
    if (already) return already;
    const seq = this.recorded.length + 1;
    const ref = `act-${seq}`;
    this.recorded.push({ ref, act: input.act });
    this.byKey.set(key, { seq, ref });
    return { seq, ref };
  }

  async list(): Promise<readonly RecordedLineageAct[]> {
    return this.recorded;
  }
}

export interface InMemoryLineageOptions {
  readonly reopenReview?: ReopenReview;
  /** Hosts that refuse incomplete setups also check edits and rebases on this server. */
  readonly modelSetupGate?: ModelSetupGate;
  /** Where the files of part types a model doesn't have yet come from, for Main and its copies (`Sequencer.setFileBringer`). */
  readonly bringFiles?: FileBringer;
  /** Latest server-owned rules. Read in the decision queue, even on open sockets. */
  readonly pullRules?: () => PullRules | undefined;
  /** Where copies' checkpoints live; absent: copies replay from their fork. */
  readonly checkpoints?: LineageCheckpointStore;
  /** Own revisions between checkpoints (default LINEAGE_CHECKPOINT_EVERY). */
  readonly checkpointEvery?: number;
  /** Signed acts (review, accept back); absent: those are not served. */
  readonly acts?: LineageActRecorder;
  /** Who covers what on the parent (the engineer of record), read as the person. */
  readonly responsibleOn?: (input: { readonly userId: string; readonly chain: readonly LineageRow[]; readonly changed: (lineageId: string) => Promise<readonly BimElement[]> }) => Promise<ReadonlySet<string>>;
}

/** What changed on a host: an `edit` on Main or a copy (it has a revision), or its `records` (a branch, a copy or a saved version). */
export type InMemoryHostChange = "edit" | "records";

/** How a host that saves its own state (the single-machine hosted app's file) is told to save it. */
export interface InMemoryHostPersistence {
  /**
   * Writes `snapshot()` where it outlives the process, as the host is when this
   * is called or later, and resolves once it is written. An edit on Main or a
   * copy is then reported durable, and its author answered, only after the
   * write that holds it. If this rejects, that model stops taking edits, so
   * try a failed write again in here.
   */
  readonly save: () => Promise<void>;
}

/** Main, its copies and its saved versions as plain data (JSON-safe): what a single-machine host saves to start again after a restart. */
export interface InMemoryHostSnapshot {
  readonly main: { readonly head: ModelState; readonly history: readonly Changeset[] };
  readonly registry: InMemoryRegistrySnapshot;
  /** Each copy's own changesets since its fork, by copy model id. */
  readonly copies: Readonly<Record<string, readonly Changeset[]>>;
  /** #2793: model-level cross-branch coordination state (outside branch revisions). */
  readonly coordination?: InMemoryCoordinationSnapshot;
}

/**
 * Main and its copies in one process (tests, the development server, the
 * single-machine hosted app, which saves `snapshot()` and passes it back to
 * `start`). The
 * model server does the same over Postgres: a copy is opened from its
 * parent's state at its fork pin (copy on write), plus its newest
 * checkpoint's net change, plus its own changesets after that. Copies of
 * copies open the same way at any depth.
 */
export class InMemoryBranchHost {
  private readonly branches = new Map<string, Promise<ServedModel | null>>();
  /** Own changesets of copies closed in this process (`reopen` reads them, as a restarted server reads its database). */
  private readonly ownLog = new Map<string, readonly Changeset[]>();
  private pendingRecords: { registry: InMemoryRegistrySnapshot; replacement?: { id: string; history: readonly Changeset[] } } | null = null;
  private recordsGeneration = 0;
  private readonly changeListeners = new Set<(what: InMemoryHostChange) => void>();

  private constructor(
    readonly main: ServedModel,
    readonly registry: InMemoryBranchRegistry,
    readonly coordination: InMemoryCoordinationStore,
    private readonly hubOptions: Omit<HubOptions, "branches">,
    /** Who is responsible and who approved (the host's records). Absent: branches don't serve merges. */
    private readonly mergeSource: MergeApprovalSource | InMemoryMergeSession | null,
    private readonly lineageOptions: InMemoryLineageOptions,
    /** Absent: the commit boundary is memory (tests, the development server). */
    private readonly persistence: InMemoryHostPersistence | null,
  ) {}

  private static storeFor(head: ModelState, history: readonly Changeset[], persistence: InMemoryHostPersistence | null): InMemoryCommitStore {
    return persistence ? new SavedInMemoryCommitStore(head, history, persistence.save) : new InMemoryCommitStore(head, history);
  }

  /** `restored`: a `snapshot()` saved earlier; `initial` is then ignored. `persistence`: how this host's state is saved (see InMemoryHostPersistence). */
  static async start(initial: ModelState, hubOptions: Omit<HubOptions, "branches"> = {}, mergeSource: MergeApprovalSource | InMemoryMergeSession | null = null, lineageOptions: InMemoryLineageOptions = {}, restored?: InMemoryHostSnapshot, persistence: InMemoryHostPersistence | null = null): Promise<InMemoryBranchHost> {
    const store = InMemoryBranchHost.storeFor(restored ? restored.main.head : initial, restored ? restored.main.history : [], persistence);
    const sequencer = await Sequencer.start(store);
    if (lineageOptions.bringFiles) sequencer.setFileBringer(lineageOptions.bringFiles);
    if (lineageOptions.modelSetupGate) sequencer.setModelSetupGate(lineageOptions.modelSetupGate);
    sequencer.setWriteGate(write => branchWriteRefusal(pullRuleFor(lineageOptions.pullRules?.(), ROOT_LINEAGE_ID), write));
    const registry = new InMemoryBranchRegistry(undefined, restored?.registry,
      persistence ? (snapshot, replacement) => host.saveRecords(snapshot, replacement) : undefined);
    const coordination = new InMemoryCoordinationStore(undefined, restored?.coordination);
    const modelId = restored ? restored.main.head.modelId : initial.modelId;
    const served: { host: InMemoryBranchHost | null } = { host: null };
    const historyOfBranch = async (branchId: string) => {
      const h = served.host;
      if (!h) return null;
      const baseId = await h.baseModelId();
      const targetModelId = `${baseId}~${branchId}`;
      const branch = await registry.get(targetModelId);
      if (!branch) return null;
      const opened = await h.line(branchId);
      return { history: opened.history, branch };
    };
    const service = new BranchService({
      coordinationElements: (id, ids) => host.coordinationElements(id, ids),
      modelId, registry, coordination, history: storeHistory(store), historyOfBranch, head: () => sequencer.head(), mergeInto: InMemoryBranchHost.mergeIntoVia(served), reverseMerge: InMemoryBranchHost.reverseMergeVia(served),
      // A separate review book must retire stale approvals or refuse to reopen.
      ...(mergeSource || lineageOptions.reopenReview ? { reopenReview: lineageOptions.reopenReview ?? null } : {}),
    });
    const lineages = InMemoryBranchHost.lineageService(modelId, ROOT_LINEAGE_ID, registry, served, lineageOptions);
    const hub = new SyncHub(sequencer, { ...hubOptions, branches: service, lineages });
    const host: InMemoryBranchHost = new InMemoryBranchHost({ store, sequencer, hub, opened: null }, registry, coordination, hubOptions, mergeSource, lineageOptions, persistence);
    served.host = host;
    for (const [modelId, own] of Object.entries(restored?.copies ?? {})) host.ownLog.set(modelId, own);
    sequencer.onCommit((changeset) => {
      host.changed("edit");
      void sequencer.head().then((afterModel) => {
        const policy = coordinationPolicyOf(afterModel.settings);
        return coordination.recordModelCommit(modelId, {
          sourceBranchId: MAIN_LINE_ID,
          sourceBranchName: "Main",
          changeset,
          afterModel,
          allowInferred: policy.allowInferredNotices,
        });
      }).catch((err: unknown) => console.error("[bim-sync] coordination commit tracking on Main failed", { modelId, err }));
    });
    coordination.onChange(() => host.changed("records"));
    registry.onStored(() => {
      host.pendingRecords = null;
      host.recordsGeneration++;
      host.changed("records");
    });
    return host;
  }

  /**
   * Called after any edit on Main or a copy, and after a branch, copy or saved version changes: the cue to save `snapshot()`.
   * With `persistence`, both edits and records already have a save barrier.
   */
  onChange(listener: (what: InMemoryHostChange) => void): () => void {
    this.changeListeners.add(listener);
    return () => this.changeListeners.delete(listener);
  }

  private changed(what: InMemoryHostChange): void {
    for (const listener of this.changeListeners) listener(what);
  }

  /** Main, every copy and every saved version now, as plain data. */
  async snapshot(): Promise<InMemoryHostSnapshot> {
    const base = await this.baseModelId();
    for (;;) {
      const generation = this.recordsGeneration;
      const registry = this.pendingRecords?.registry ?? this.registry.snapshot();
      const replacement = this.pendingRecords?.replacement;
      const copies: Record<string, readonly Changeset[]> = {};
      for (const ref of registry.branches) {
        if (ref.baseModelId !== base) continue;
        copies[ref.modelId] = replacement?.id === ref.modelId ? replacement.history : await this.ownChanges(ref);
      }
      // A rebase may have landed during an asynchronous history read. Never mix generations.
      const coordination = this.coordination.snapshot();
      if (generation === this.recordsGeneration) return { main: this.main.store.headWithHistory(), registry, copies, ...(Object.keys(coordination).length > 0 ? { coordination } : {}) };
    }
  }

  private async saveRecords(registry: InMemoryRegistrySnapshot, replacement?: { id: string; history: readonly Changeset[] }): Promise<void> {
    if (!this.persistence) throw new Error("Missing host persistence");
    this.pendingRecords = { registry, ...(replacement ? { replacement } : {}) };
    this.recordsGeneration++;
    try {
      await this.persistence.save();
    } catch (error) {
      this.pendingRecords = null;
      this.recordsGeneration++;
      throw error;
    }
  }

  /** Every edit decided so far on Main and on each open copy is saved (rejects when one could not be). */
  async drain(): Promise<void> {
    await this.registry.drain();
    await this.main.sequencer.settled();
    for (const opening of [...this.branches.values()]) {
      const served = await opening.catch(() => null);
      if (served) await served.sequencer.settled();
    }
  }

  private async ownChanges(ref: BranchRef): Promise<readonly Changeset[]> {
    const served = await this.branches.get(ref.modelId)?.catch((err: unknown) => {
      console.error("[bim-sync] a copy failed to open; its saved changes are kept as they were", { modelId: ref.modelId, err });
      return null;
    });
    if (!served) return this.ownLog.get(ref.modelId) ?? [];
    return served.store.changesSince(ref.baseRevision);
  }

  /** #1339: branch-to-branch merges read each branch's line and land on the target's own sequencer (one revision, recording the source's head). */
  private static mergeIntoVia(served: { host: InMemoryBranchHost | null }): BranchMergeIntoHost {
    const hostOf = (): InMemoryBranchHost => {
      if (!served.host) throw new Error("The copy host isn't started yet.");
      return served.host;
    };
    return {
      line: (branchId) => hostOf().line(branchId),
      upgradePolicy: async (branchId) => (await hostOf().servedLineage(branchId)).sequencer.upgradePolicy(),
      decided: async (branchId) => (await hostOf().servedLineage(branchId)).sequencer.decided(),
      closeSource: async (source, revision, mayClose) => {
        const host = hostOf();
        const opened = await host.open(source.modelId);
        if (!opened) return null;
        return opened.sequencer.serialize(async () => {
          if ((await opened.sequencer.head()).revision !== revision) return null;
          // No await between checking the current fork and changing its state and pin.
          if (!mayClose(host.registry.rowsNow(source.baseModelId))) return null;
          return host.registry.close(source.modelId);
        });
      },
      land: async ({ target, source, actor, managerRequired, plan, sourceRevision, targetHead, label, recheck }) => {
        const opened = await hostOf().open(target.modelId);
        if (!opened) return { ok: false, message: `Branch "${target.name}" can't be opened right now. Try again.` };
        return sequencerLander({ sequencer: opened.sequencer, actor, managerRequired, branchModelId: source.modelId, sourceFork: source, recheck }).land({
          writes: plan.writes,
          add: plan.addConnections,
          remove: plan.removeConnections,
          label,
          discipline: "branch",
          ...(plan.settings ? { settings: plan.settings } : {}),
          mainHead: targetHead,
          sourceRevision,
        });
      },
    };
  }

  /** #1488: reviewed merge reversal creates a new open branch forked from Main and lands the reversal commit on that branch only. */
  private static reverseMergeVia(served: { host: InMemoryBranchHost | null }): BranchReverseMergeHost {
    const hostOf = (): InMemoryBranchHost => {
      if (!served.host) throw new Error("The copy host isn't started yet.");
      return served.host;
    };
    return {
      mainLine: () => hostOf().line(ROOT_LINEAGE_ID),
      createReversalBranch: async ({ name, baseRevision, settings, actor, managerRequired, plan, label, recheck }) => {
        const host = hostOf();
        const refused = await recheck();
        if (refused) return { ok: false, message: refused };
        const base = await host.baseModelId();
        const branch = await host.registry.create({
          baseModelId: base,
          name,
          baseRevision,
          createdBy: actor.id,
          ...(settings ? { settings } : {}),
        });
        const opened = await host.open(branch.modelId);
        if (!opened) {
          await host.registry.close(branch.modelId).catch(() => {});
          return { ok: false, message: `Reversal branch "${branch.name}" couldn't be opened right now. Try again.` };
        }
        const landed = await sequencerLander({
          sequencer: opened.sequencer,
          actor,
          managerRequired,
          branchModelId: base,
          recheck,
          reversalBranchInit: true,
        }).land({
          writes: plan.writes,
          add: plan.addConnections,
          remove: plan.removeConnections,
          label,
          discipline: "branch",
          ...(plan.settings ? { settings: plan.settings } : {}),
          mainHead: baseRevision,
          reversesRevision: plan.target.revision,
        });
        if (!landed.ok) {
          await host.registry.close(branch.modelId).catch(() => {});
          return { ok: false, message: landed.message };
        }
        return { ok: true, branch, branchHead: landed.revision };
      },
    };
  }

  private static lineageService(baseModelId: string, lineageId: string, registry: InMemoryBranchRegistry, served: { host: InMemoryBranchHost | null }, opts: InMemoryLineageOptions): LineageService {
    const hostOf = (): InMemoryBranchHost => {
      if (!served.host) throw new Error("The copy host isn't started yet.");
      return served.host;
    };
    return new LineageService({
      baseModelId,
      lineageId,
      store: registry,
      line: (id) => hostOf().line(id),
      ...(opts.acts ? { acts: opts.acts } : {}),
      upgradePolicy: async (targetLineageId) => (await hostOf().servedLineage(targetLineageId)).sequencer.upgradePolicy(),
      lander: async (targetLineageId, actor, fromLineageId, managerRequired) => {
        const host = hostOf();
        const target = await host.servedLineage(targetLineageId);
        return sequencerLander({ sequencer: target.sequencer, actor, managerRequired, branchModelId: await host.modelIdOf(fromLineageId) });
      },
    });
  }

  private async baseModelId(): Promise<string> {
    return (await this.main.store.head()).modelId;
  }

  async modelIdOf(lineageId: string): Promise<string> {
    const base = await this.baseModelId();
    const row = (await this.registry.rows(base)).find((r) => r.lineage.id === lineageId);
    if (!row) throw new Error(`No copy ${lineageId} on ${base}`);
    return lineageModelId(base, row.lineage);
  }

  private async servedLineage(lineageId: string): Promise<ServedModel> {
    const served = await this.open(await this.modelIdOf(lineageId));
    if (!served) throw new Error(`Copy ${lineageId} can't be opened`);
    return served;
  }

  /** The chain of copies a model id is served under, nearest first (null: not a copy of this model). */
  async chainOf(modelId: string): Promise<readonly LineageRow[] | null> {
    const base = await this.baseModelId();
    const rows = await this.registry.rows(base);
    const row = modelId === base ? rows[0] : rows.find((r) => lineageModelId(base, r.lineage) === modelId);
    if (!row) return null;
    const byId = new Map(rows.map((r) => [r.lineage.id, r]));
    return lineageChain(lineageLookup(rows.map((r) => r.lineage)), row.lineage.id).flatMap((l) => byId.get(l.lineage.id) ?? []);
  }

  /** What `authorizeConnection` needs to decide a connection to `modelId` per copy (null: no such copy). */
  async connectionLineage(modelId: string, userId: string): Promise<ConnectionLineage | null> {
    const chain = await this.chainOf(modelId);
    if (!chain) return null;
    const responsible = this.lineageOptions.responsibleOn;
    return {
      chain,
      ...(responsible ? { responsibleOn: () => responsible({ userId, chain, changed: (id) => this.changedOn(id) }) } : {}),
    };
  }

  /** The records a copy changed since its fork, as it has them (removed ones as they were). */
  async changedOn(lineageId: string): Promise<readonly BimElement[]> {
    const served = await this.servedLineage(lineageId);
    const chain = await this.chainOf(await this.modelIdOf(lineageId));
    const pin = chain?.[0]?.lineage.parent?.revision ?? 0;
    const head = await served.store.head();
    const own = await served.store.changesSince(pin);
    const out = new Map<string, BimElement>();
    for (const cs of own) {
      for (const id of cs.removedIds ?? []) {
        const before = cs.before?.[id];
        if (before) out.set(id, before);
      }
      for (const el of cs.elements) out.set(el.id, head.elements[el.id] ?? el);
    }
    return [...out.values()];
  }

  /** Resolve watched ids without opening every dormant copy after a restart. */
  private async coordinationElements(id: string, ids: readonly string[]) {
    const base = await this.baseModelId();
    const source = id === MAIN_LINE_ID ? base : branchModelId(base, id);
    const open = await this.ifOpen(source);
    if (open) {
      const head = await open.sequencer.head();
      return Object.fromEntries(ids.map(key => [key, head.elements[key] ?? null]));
    }
    const chain = await this.chainOf(source);
    if (!chain) throw new Error("The coordination source is unavailable.");
    const found = new Map<string, BimElement | null>();
    const wanted = new Set(ids);
    let at: number | undefined;
    for (const { lineage } of chain) {
      const pin = lineage.parent?.revision;
      if (at !== undefined && pin !== undefined && at <= pin) continue;
      const modelId = lineageModelId(base, lineage);
      const served = await this.ifOpen(modelId);
      if (served) {
        const history = storeHistory(served.store);
        const rest = await history.elementsAt(at ?? await history.headRevision(), [...wanted]);
        return { ...rest, ...Object.fromEntries(found) };
      }
      // The newest edit of a watched id wins. Inherit the rest at this copy's pin.
      const own = this.ownLog.get(modelId) ?? [];
      for (let i = own.length - 1; i >= 0 && wanted.size; i--) {
        const edit = own[i];
        if (!edit) throw new Error("The coordination history is incomplete.");
        if (at !== undefined && edit.revision > at) continue;
        for (const el of edit.elements) if (wanted.delete(el.id)) found.set(el.id, el);
        for (const key of edit.removedIds ?? []) if (wanted.delete(key)) found.set(key, null);
      }
      if (!wanted.size) break;
      at = pin;
    }
    return Object.fromEntries(found);
  }

  /** A copy's line (its head and its history over its whole chain). */
  async line(lineageId: string): Promise<{ readonly head: () => Promise<ModelState>; readonly history: HistoryReader }> {
    const served = await this.servedLineage(lineageId);
    const chain = (await this.chainOf(await this.modelIdOf(lineageId))) ?? [];
    const readers = new Map<string, HistoryReader>();
    for (const link of chain) readers.set(link.lineage.id, storeHistory((await this.servedLineage(link.lineage.id)).store));
    return { head: () => served.store.head(), history: lineageHistory(chain, (id) => readers.get(id)) };
  }

  /** How many pages, agents and guests are on Main and the copies open here. */
  async connections(): Promise<number> {
    const copies = await Promise.all([...this.branches.values()].map((opening) => opening.catch(() => null)));
    return copies.reduce((sum, copy) => sum + (copy?.hub.connectionCount() ?? 0), this.main.hub.connectionCount());
  }

  /** Main, or a copy that is already open here. It opens nothing. */
  async ifOpen(modelId: string): Promise<ServedModel | null> {
    return modelId === (await this.baseModelId()) ? this.main : (await this.branches.get(modelId)) ?? null;
  }

  /** The hub for a model id: Main, an existing copy at any depth, or null ("No such model"). */
  async open(modelId: string): Promise<ServedModel | null> {
    const mainId = await this.baseModelId();
    if (modelId === mainId) return this.main;
    const pending = this.branches.get(modelId);
    if (pending) return pending;
    // Share the whole lookup and replay, not just the final sequencer. Only
    // that sequencer's edits will be present in the next snapshot.
    const opening = this.openBranch(modelId, mainId);
    this.branches.set(modelId, opening);
    let served: ServedModel | null = null;
    try {
      served = await opening;
      return served;
    } finally {
      // Everyone awaiting a failed read gets the same error. Later attempts
      // must be able to retry it, or find a branch that didn't exist yet.
      if (!served && this.branches.get(modelId) === opening) this.branches.delete(modelId);
    }
  }

  /**
   * Drop a served copy and open it again, as a restarted server would (its own
   * changesets kept): it opens from its newest checkpoint and replays only
   * what came after.
   */
  async reopen(modelId: string): Promise<ServedModel | null> {
    const served = await this.branches.get(modelId);
    if (served) {
      const chain = await this.chainOf(modelId);
      const pin = chain?.[0]?.lineage.parent?.revision ?? 0;
      this.ownLog.set(modelId, await served.store.changesSince(pin));
      this.branches.delete(modelId);
    }
    return this.open(modelId);
  }

  /** Write a checkpoint of a served copy now (the host does it every `checkpointEvery` own revisions, off the commit path). */
  async checkpoint(modelId: string): Promise<boolean> {
    const store = this.lineageOptions.checkpoints;
    const served = await this.branches.get(modelId);
    const row = await this.registry.rowOf(modelId);
    if (!store || !served || !row?.lineage.parent) return false;
    const head = await served.store.head();
    const pin = row.lineage.parent.revision;
    await store.write(modelId, lineageCheckpointBody(row.lineage.id, pin, head, await served.store.changesSince(pin)));
    return true;
  }

  /**
   * Where an open copy stands now, without a round trip: the parent its line
   * reads below its base, and the line its work merges into and rebases onto
   * (the parent, or the line the parent merged into: `mergeTarget`). A copy
   * that is no longer open keeps its parent as its target.
   */
  private whereNow(baseModelId: string, modelId: string, lineageId: string): { readonly parentId: string; readonly target: MergeTargetLink; readonly fork: MergeFork | null } {
    const rows = this.registry.rowsNow(baseModelId);
    const links = lineageChain(lineageLookup(rows.map((r) => r.lineage)), lineageId);
    const open = branchAcceptsEdits(this.registry.stateOf(modelId) ?? "closed");
    const target = mergeTarget(links, (lineage) => open && this.registry.stateOf(lineageModelId(baseModelId, lineage)) === "merged");
    const parentId = links[1]?.lineage.id;
    if (!parentId || !target) throw new Error(`Copy ${modelId} has no parent copy`);
    return { parentId, target, fork: target.merged.length > 0 ? { targetPin: target.pinnedAt } : null };
  }

  private async openBranch(modelId: string, base: string): Promise<ServedModel | null> {
    const initial = await this.registry.get(modelId);
    if (!initial || initial.baseModelId !== base) return null;
    const chain = (await this.chainOf(modelId)) ?? [];
    const here = chain[0];
    const parentRow = chain[1];
    if (!here || !parentRow || !here.lineage.parent) throw new Error(`Copy ${modelId} has no parent copy`);
    // Every copy above this one is opened: the parent, and each line it may merge into once the parent merged there.
    const ancestors = new Map<string, ServedModel>();
    for (const link of chain.slice(1)) {
      const opened = await this.open(lineageModelId(base, link.lineage));
      if (!opened) throw new Error(`The parent of copy ${modelId} can't be opened`);
      ancestors.set(link.lineage.id, opened);
    }
    const parent = ancestors.get(parentRow.lineage.id);
    if (!parent) throw new Error(`The parent of copy ${modelId} can't be opened`);
    // Read again only after the registry changed (a merge, a close, a rebase): edits and history reads stay O(1).
    let whereCache: ReturnType<InMemoryBranchHost["whereNow"]> | null = null;
    const where = () => (whereCache ??= this.whereNow(base, modelId, here.lineage.id));
    const servedOf = (lineageId: string): ServedModel => {
      const opened = ancestors.get(lineageId);
      if (!opened) throw new Error(`Copy ${modelId} can't reach ${lineageId}`);
      return opened;
    };
    const pin = here.lineage.parent.revision;
    const parentHead = await parent.store.head();
    const fork = asBranchState(forkState(parentHead, pin, pin < parentHead.revision ? await parent.store.changesSince(pin) : []), modelId);
    const own = this.ownLog.get(modelId) ?? [];
    const checkpoint = this.lineageOptions.checkpoints && own.length > 0 ? await this.lineageOptions.checkpoints.latest(modelId, Math.max(...own.map((c) => c.revision))) : null;
    const opened = timedWork("rebuild a branch", elementCount(fork.elements), () => openLineageHead({ fork, checkpoint, own }));
    // The copy's own changesets stay in its log, so a later reopen, undo or save still has them.
    const store = InMemoryBranchHost.storeFor(opened.model, own, this.persistence);
    const sequencer = await Sequencer.start(store);
    // The branch may have closed while we fetched the checkpoint. Use the
    // current record for the first welcome and subscribe in the same turn.
    const ref = this.registry.getNow(modelId);
    if (!ref || ref.baseModelId !== base) return null;
    sequencer.onCommit((changeset) => {
      this.changed("edit");
      void Promise.all([sequencer.head(), this.main.sequencer.head()]).then(([afterModel, mainHeadModel]) => {
        const policy = coordinationPolicyOf(mainHeadModel.settings);
        const currentRef = this.registry.getNow(modelId) ?? ref;
        return this.coordination.recordModelCommit(base, {
          sourceBranchId: currentRef.branchId,
          sourceBranchName: currentRef.name,
          changeset,
          afterModel,
          allowInferred: policy.allowInferredNotices,
        });
      }).catch((err: unknown) => console.error("[bim-sync] coordination commit tracking on branch failed", { modelId, err }));
    });
    if (this.lineageOptions.bringFiles) sequencer.setFileBringer(this.lineageOptions.bringFiles);
    if (this.lineageOptions.modelSetupGate) sequencer.setModelSetupGate(this.lineageOptions.modelSetupGate);
    const rule = () => pullRuleFor(this.lineageOptions.pullRules?.(), ref.branchId);
    sequencer.setWriteGate(write => {
      const state = this.registry.stateOf(modelId) ?? "closed";
      return branchAcceptsEdits(state) ? branchWriteRefusal(rule(), write) : branchClosedMessage(state);
    });
    // The parent's line, read live: a rebase across a merged parent moves this copy under another line.
    let parentLine: { readonly id: string; readonly history: HistoryReader } | null = null;
    const parentHistory = lazyHistory(async () => {
      const id = where().parentId;
      if (parentLine?.id !== id) parentLine = { id, history: (await this.line(id)).history };
      return parentLine.history;
    });
    const targetHistory = async (lineageId: string) => (lineageId === where().parentId ? parentHistory : (await this.line(lineageId)).history);
    const ownHistory = branchHistory(() => this.registry.baseRevisionOf(modelId) ?? pin, store, parentHistory);
    const received = receivedReader({
      baseModelId: base,
      rows: () => this.registry.rows(base),
      line: (id) => this.line(id),
      decided: async (id) => (await this.servedLineage(id)).sequencer.decided(),
    }, here.lineage.id, () => where().target.lineage.id);
    const service = new BranchService({
      modelId,
      registry: this.registry,
      coordination: this.coordination,
      coordinationElements: (id, ids) => this.coordinationElements(id, ids),
      history: ownHistory,
      main: parentHistory,
      historyOfBranch: async (branchId: string) => {
        const baseId = await this.baseModelId();
        const branch = await this.registry.get(`${baseId}~${branchId}`);
        if (!branch) return null;
        const openedLine = await this.line(branchId);
        return { history: openedLine.history, branch };
      },
      branch: ref,
      head: () => sequencer.head(),
      mainHead: () => this.main.sequencer.head(),
      mergeInto: InMemoryBranchHost.mergeIntoVia({ host: this }),
      reverseMerge: InMemoryBranchHost.reverseMergeVia({ host: this }),
      rebaseReparents: true,
      rebase: (who, resolutions) =>
        sequencer.serialize(async () => {
          const current = (await this.registry.get(modelId)) ?? ref;
          const allRows = await this.registry.rows(base);
          // Validate full ancestry even when the preview could see only part of it.
          const lineages = allRows.map(row => row.lineage);
          const starts = lineages.filter(l => l.state === "open" && l.parent).map(l => l.id);
          assertLineageAncestry(lineageLookup(lineages), starts);
          const links = lineages.map(lineage => {
            // The lineage reader folds both closed and merged branches into "closed".
            const state: BranchState = lineage.state === "open" ? "open"
              : this.registry.stateOf(lineageModelId(base, lineage)) === "merged" ? "merged" : "closed";
            return {
              baseModelId: base,
              branchId: lineage.id,
              parentBranchId: lineage.parent?.lineageId,
              state,
            };
          });
          if (openRebaseChild(current, links)) {
            throw new BranchRefusal("This branch has open child copies forked from it. Close or merge them before rebasing.");
          }
          // Onto the parent, or across it onto the line it merged into (re-parent on merge).
          const { target, fork } = where();
          if (who.lineage) {
            const chain = await this.chainOf(modelId);
            if (!chain || !rightsOn(who.lineage.rightsOf(chain), target.lineage.id).has("read")) throw new BranchRefusal(LINEAGE_RIGHTS_WORDS.noRead);
          }
          const onto = servedOf(target.lineage.id);
          const [mainHeadModel, branchHeadModel] = await Promise.all([onto.store.head(), store.head()]);
          const computed = await computeBranchRebase({
            branch: current,
            mainHeadModel,
            branchHeadModel,
            mainHistory: await targetHistory(target.lineage.id),
            branchHistory: ownHistory,
            received,
            upgradePolicy: sequencer.upgradePolicy(),
            ...(target.lineage.parent !== null ? { ontoName: `"${target.lineage.name}"` } : {}),
            ...(fork ? { fork } : {}),
            ...(resolutions && resolutions.length > 0 ? { resolutions } : {}),
            actor: {
              id: who.actorId,
              name: who.actorId,
              kind: who.actorId.startsWith("agent:") ? "agent" : "human",
            },
          });
          if (computed.status !== "rebased") {
            return {
              status: computed.status,
              branch: current,
              previousBaseRevision: computed.previousBaseRevision,
              baseRevision: computed.baseRevision,
              branchHead: computed.branchHead,
              mainHead: computed.mainHead,
              autoMergedIds: computed.autoMergedIds,
              conflicts: computed.conflicts,
              message: computed.message,
            };
          }
          if (where().target.lineage.id !== target.lineage.id) throw new BranchRefusal("The parent changed. Try the rebase again.");
          // Rebasing can change records without submitting a sequencer command.
          const refusal = branchWriteRefusal(rule(), "direct") ?? this.lineageOptions.modelSetupGate?.(computed.model);
          if (refusal) throw new BranchRefusal(refusal);
          const ownNext = computed.ownChangeset ? [computed.ownChangeset] : [];
          await this.lineageOptions.checkpoints?.clear?.(modelId);
          // Keep the old live branch until the complete replacement snapshot has landed.
          if (!(store instanceof SavedInMemoryCommitStore)) await store.replaceBranchState(computed.model, ownNext);
          const replacement = store instanceof SavedInMemoryCommitStore ? {
            history: ownNext,
            install: () => store.installSavedBranchState(computed.model, ownNext),
          } : undefined;
          const updated = fork
            ? await this.registry.reparent(modelId, { lineageId: target.lineage.id, modelId: lineageModelId(base, target.lineage) }, computed.baseRevision, replacement)
            : await this.registry.rebase(modelId, computed.baseRevision, replacement);
          this.ownLog.set(modelId, ownNext);
          this.changed("edit");
          return {
            status: "rebased",
            branch: updated,
            previousBaseRevision: computed.previousBaseRevision,
            baseRevision: computed.baseRevision,
            branchHead: computed.branchHead,
            mainHead: computed.mainHead,
            autoMergedIds: computed.autoMergedIds,
            conflicts: [],
            ...(computed.warnings ? { warnings: computed.warnings } : {}),
            ...(computed.notDeleted ? { notDeleted: computed.notDeleted } : {}),
            ...(computed.checkCutShort ? { checkCutShort: true } : {}),
            message: computed.message,
          };
        }),
    });
    const source = this.mergeSource;
    const siblingTargetRows = (targetId: string) => {
      const rows = this.registry.rowsNow(base);
      const sourceRow = rows.find((r) => r.lineage.id === here.lineage.id);
      const targetRow = rows.find((r) => r.lineage.id === targetId);
      const sourceParent = sourceRow?.lineage.parent;
      const targetParent = targetRow?.lineage.parent;
      if (!sourceRow || !targetRow || !sourceParent || !targetParent || targetRow.lineage.id === sourceRow.lineage.id) return null;
      if (targetParent.lineageId !== sourceParent.lineageId) return null;
      return { rows, sourceRow, targetRow, sourceParentId: sourceParent.lineageId, targetParentId: targetParent.lineageId };
    };
    const withParentId = (branch: BranchRef, parentLineageId: string): BranchRef => {
      if (parentLineageId === ROOT_LINEAGE_ID) {
        if (branch.parentBranchId === undefined) return branch;
        const { parentBranchId: _drop, ...rest } = branch;
        return rest;
      }
      return { ...branch, parentBranchId: parentLineageId };
    };
    // A merge compares with and lands on the line this copy merges into now: its parent, the line the parent merged into, or an explicit sibling branch (#1436).
    const sides = async (requestedTargetId?: string | null): Promise<MergeSides> => {
      const { target, fork } = where();
      const defaultTargetId = target.lineage.parent ? target.lineage.id : null;
      if (requestedTargetId === undefined || requestedTargetId === defaultTargetId) {
        return { branch: service.current() ?? ref, mainHistory: await targetHistory(target.lineage.id), branchHistory: ownHistory, branchHead: await sequencer.head(), received, ...(fork ? { fork } : {}) };
      }
      if (requestedTargetId === null) {
        throw new BranchRefusal("Main is not the destination for this branch.");
      }
      const match = siblingTargetRows(requestedTargetId);
      if (!match) {
        throw new BranchRefusal("Choose an open sibling branch from the same parent.");
      }
      const { rows, targetRow, sourceParentId, targetParentId } = match;
      const [liveSource, liveTarget] = await Promise.all([
        this.registry.get(modelId),
        this.registry.get(lineageModelId(base, targetRow.lineage)),
      ]);
      if (!liveSource || !liveTarget) throw new BranchRefusal("The selected destination branch is unavailable.");
      const sourceWithParent = withParentId(liveSource, sourceParentId);
      const targetWithParent = withParentId(liveTarget, targetParentId);
      const targetServed = await this.open(liveTarget.modelId);
      if (!targetServed) throw new BranchRefusal("The selected destination branch could not be opened.");
      // Only await the target branch's queue (never `sequencer.decided()`, which would deadlock when `sides()` runs inside `sequencer.serialize`).
      await targetServed.sequencer.decided();
      const [sourceLine, targetLine] = await Promise.all([this.line(here.lineage.id), this.line(requestedTargetId)]);
      const ancestor = commonAncestor(lineageLookup(rows.map((r) => r.lineage)), here.lineage.id, requestedTargetId);
      const { named, carrying } = carryingBranches(
        { baseModelId: base, line: (id) => this.line(id), decided: async (id) => (id === here.lineage.id ? undefined : (await this.servedLineage(id)).sequencer.decided()) },
        rows,
        here.lineage.id,
      );
      return {
        branch: sourceWithParent,
        mainHistory: targetLine.history,
        branchHistory: ownHistory,
        branchHead: await sequencer.head(),
        sibling: {
          source: sourceWithParent,
          target: targetWithParent,
          ancestorRevision: ancestor.revision,
          sourceLine,
          targetLine,
          upgradePolicy: targetServed.sequencer.upgradePolicy(),
          ...(named(here.lineage.id) && named(requestedTargetId) ? { carrying } : {}),
        },
      };
    };
    const targetSequencer = () => servedOf(where().target.lineage.id).sequencer;
    const resolveTargetSequencer = async (requestedTargetId?: string | null): Promise<Sequencer | null> => {
      const { target } = where();
      const defaultTargetId = target.lineage.parent ? target.lineage.id : null;
      if (requestedTargetId === undefined || requestedTargetId === defaultTargetId) return targetSequencer();
      if (requestedTargetId === null) return null;
      const match = siblingTargetRows(requestedTargetId);
      if (!match) return null;
      const targetServed = await this.open(branchModelId(base, requestedTargetId));
      return targetServed?.sequencer ?? null;
    };
    const merge = typeof source === "function"
      ? source({ sides, target: resolveTargetSequencer, branchModelId: modelId, branch: sequencer, get parent() { return targetSequencer(); } })
      : source ? (() => {
          const inner = mergeSessionHandler({
            source,
            sides,
            // In process, the admitted actor is the person and the host reads its records without a token. A merge lands on the target: edit there, never edit here, decides.
            who: (_connectionId, principal, actor) => ({ userId: principal.actorId === "*" && actor ? actor.id : principal.actorId, token: "", canEdit: principal.lineage ? (principal.lineage.rights.get(where().target.lineage.id)?.has("edit") ?? false) : principal.canWrite }),
            lander: (actor, managerRequired) => sequencerLander({ sequencer: targetSequencer(), actor, managerRequired, branchModelId: modelId }),
            onAnswered: async (_msg, reply) => {
              if (reply.type === "merge_apply_result" && reply.allLanded) await this.registry.markMerged(modelId);
            },
          });
          const wrapped: NonNullable<HubOptions["merge"]> = async (msg, from) => {
            if (msg.type === "merge_preview" && msg.targetId && from.principal.lineage) {
              const targetChain = await this.chainOf(branchModelId(base, msg.targetId));
              if (!targetChain || !rightsOn(from.principal.lineage.rightsOf(targetChain), msg.targetId).has("edit")) {
                return { type: "merge_refused" as const, requestId: msg.requestId, message: LINEAGE_RIGHTS_WORDS.noAcceptBack };
              }
            }
            return inner(msg, from);
          };
          return wrapped;
        })()
      : null;
    const served: { host: InMemoryBranchHost | null } = { host: this };
    const lineages = InMemoryBranchHost.lineageService(base, here.lineage.id, this.registry, served, this.lineageOptions);
    const hub = new SyncHub(sequencer, { ...this.hubOptions, branches: service, lineages, ...(merge ? { merge } : {}) });
    const every = this.lineageOptions.checkpointEvery ?? LINEAGE_CHECKPOINT_EVERY;
    if (this.lineageOptions.checkpoints) {
      let last = opened.fromCheckpoint ?? pin;
      sequencer.onDurable((revision) => {
        if (revision - last < every) return;
        last = revision;
        // Off the commit path: the commit is already durable; a failed checkpoint is logged and retried at the next interval.
        this.checkpoint(modelId).catch((err: unknown) => console.error("[bim-sync] copy checkpoint failed; will try again at the next interval", { modelId, revision, err }));
      });
    }
    // Only a successfully opened copy should retain a registry listener.
    this.registry.onChange((changed) => {
      whereCache = null;
      service.setCurrent(changed);
    });
    return { store, sequencer, hub, opened };
  }
}
