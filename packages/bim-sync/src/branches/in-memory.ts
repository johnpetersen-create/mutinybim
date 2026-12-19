import {
  asBranchState,
  branchAcceptsEdits,
  branchClosedMessage,
  branchWriteRefusal,
  forkState,
  pullRuleFor,
  type BimElement,
  type BranchRef,
  type Changeset,
  type ModelState,
  type PullRules,
} from "@permitzip/bim-kernel";
import {
  lineageChain,
  lineageLookup,
  lineageModelId,
  ROOT_LINEAGE_ID,
  type RecordedLineageAct,
} from "@permitzip/bim-kernel/lineages";
import { SyncHub, type HubOptions } from "../hub";
import { Sequencer } from "../sequencer";
import { InMemoryCommitStore } from "../store";
import { SavedInMemoryCommitStore } from "../saved-store";
import { branchHistory, storeHistory, type HistoryReader } from "./history";
import { computeBranchRebase } from "./rebase";
import { BranchRefusal, InMemoryBranchRegistry, type InMemoryRegistrySnapshot } from "./registry";
import { BranchService } from "./service";
import type { BranchMergeIntoHost } from "./merge-into";
import type { MergeApprovalSource, MergeSides } from "../merge/engine";
import { sequencerLander } from "../merge/lander";
import { mergeSessionHandler } from "../merge/session";
import type { ConnectionLineage } from "../authorization";
import { lineageHistory } from "../lineages/history";
import { LINEAGE_CHECKPOINT_EVERY, lineageCheckpointBody, openLineageHead, type LineageCheckpointStore, type OpenedLineageHead } from "../lineages/checkpoints";
import type { LineageRow } from "../lineages/rights";
import { LineageService, lineageActKey, type LineageActRecorder } from "../lineages/service";

/** A host with authenticated sessions can bind the shared merge handler to
 * each branch, recheck grants before each landing and persist its receipt. */
export type InMemoryMergeSession = (input: {
  readonly sides: () => Promise<MergeSides>;
  readonly branchModelId: string;
  readonly branch: Sequencer;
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
  private readonly branches = new Map<string, Promise<ServedModel>>();
  /** Own changesets of copies closed in this process (`reopen` reads them, as a restarted server reads its database). */
  private readonly ownLog = new Map<string, readonly Changeset[]>();
  private readonly changeListeners = new Set<(what: InMemoryHostChange) => void>();

  private constructor(
    readonly main: ServedModel,
    readonly registry: InMemoryBranchRegistry,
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
    sequencer.setWriteGate(write => branchWriteRefusal(pullRuleFor(lineageOptions.pullRules?.(), ROOT_LINEAGE_ID), write));
    const registry = new InMemoryBranchRegistry(undefined, restored?.registry);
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
    const service = new BranchService({ modelId, registry, history: storeHistory(store), historyOfBranch, head: () => sequencer.head(), mergeInto: InMemoryBranchHost.mergeIntoVia(served) });
    const lineages = InMemoryBranchHost.lineageService(modelId, ROOT_LINEAGE_ID, registry, served, lineageOptions);
    const hub = new SyncHub(sequencer, { ...hubOptions, branches: service, lineages });
    const host = new InMemoryBranchHost({ store, sequencer, hub, opened: null }, registry, hubOptions, mergeSource, lineageOptions, persistence);
    served.host = host;
    for (const [modelId, own] of Object.entries(restored?.copies ?? {})) host.ownLog.set(modelId, own);
    sequencer.onCommit(() => host.changed("edit"));
    registry.onStored(() => host.changed("records"));
    return host;
  }

  /**
   * Called after any edit on Main or a copy, and after a branch, copy or saved version changes: the cue to save `snapshot()`.
   * A host started with `persistence` is already asked to save each edit, so it needs this for `records` only.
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
    const copies: Record<string, readonly Changeset[]> = {};
    for (const ref of await this.registry.list(base)) copies[ref.modelId] = await this.ownChanges(ref);
    // Read last and in one step: an edit decided while the copies were read is then in both the head and the history, or in neither.
    return { main: this.main.store.headWithHistory(), registry: this.registry.snapshot(), copies };
  }

  /** Every edit decided so far on Main and on each open copy is saved (rejects when one could not be). */
  async drain(): Promise<void> {
    await this.main.sequencer.exportSnapshot();
    for (const opening of [...this.branches.values()]) {
      const served = await opening.catch(() => null);
      if (served) await served.sequencer.exportSnapshot();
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
      land: async ({ target, source, actor, plan, sourceRevision, targetHead, label }) => {
        const opened = await hostOf().open(target.modelId);
        if (!opened) return { ok: false, message: `Branch "${target.name}" can't be opened right now. Try again.` };
        return sequencerLander({ sequencer: opened.sequencer, actor, branchModelId: source.modelId }).land({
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
      lander: async (targetLineageId, actor, fromLineageId) => {
        const host = hostOf();
        const target = await host.servedLineage(targetLineageId);
        return sequencerLander({ sequencer: target.sequencer, actor, branchModelId: await host.modelIdOf(fromLineageId) });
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

  /** A copy's line (its head and its history over its whole chain). */
  async line(lineageId: string): Promise<{ readonly head: () => Promise<ModelState>; readonly history: HistoryReader }> {
    const served = await this.servedLineage(lineageId);
    const chain = (await this.chainOf(await this.modelIdOf(lineageId))) ?? [];
    const readers = new Map<string, HistoryReader>();
    for (const link of chain) readers.set(link.lineage.id, storeHistory((await this.servedLineage(link.lineage.id)).store));
    return { head: () => served.store.head(), history: lineageHistory(chain, (id) => readers.get(id)) };
  }

  /** The hub for a model id: Main, an existing copy at any depth, or null ("No such model"). */
  async open(modelId: string): Promise<ServedModel | null> {
    const mainId = await this.baseModelId();
    if (modelId === mainId) return this.main;
    const pending = this.branches.get(modelId);
    if (pending) return pending;
    const ref = await this.registry.get(modelId);
    if (!ref || ref.baseModelId !== mainId) return null;
    const opening = this.openBranch(modelId);
    this.branches.set(modelId, opening);
    return opening;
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

  private async openBranch(modelId: string): Promise<ServedModel> {
    const ref = await this.registry.get(modelId);
    if (!ref) throw new Error(`Branch ${modelId} vanished while opening`);
    const chain = (await this.chainOf(modelId)) ?? [];
    const here = chain[0];
    const parentRow = chain[1];
    if (!here || !parentRow || !here.lineage.parent) throw new Error(`Copy ${modelId} has no parent copy`);
    const base = await this.baseModelId();
    const parent = await this.open(lineageModelId(base, parentRow.lineage));
    if (!parent) throw new Error(`The parent of copy ${modelId} can't be opened`);
    const pin = here.lineage.parent.revision;
    const parentHead = await parent.store.head();
    const fork = asBranchState(forkState(parentHead, pin, pin < parentHead.revision ? await parent.store.changesSince(pin) : []), modelId);
    const own = this.ownLog.get(modelId) ?? [];
    const checkpoint = this.lineageOptions.checkpoints && own.length > 0 ? await this.lineageOptions.checkpoints.latest(modelId, Math.max(...own.map((c) => c.revision))) : null;
    const opened = openLineageHead({ fork, checkpoint, own });
    // The copy's own changesets stay in its log, so a later reopen, undo or save still has them.
    const store = InMemoryBranchHost.storeFor(opened.model, own, this.persistence);
    const sequencer = await Sequencer.start(store);
    sequencer.onCommit(() => this.changed("edit"));
    const rule = () => pullRuleFor(this.lineageOptions.pullRules?.(), ref.branchId);
    sequencer.setWriteGate(write => {
      const state = this.registry.stateOf(modelId) ?? "closed";
      return branchAcceptsEdits(state) ? branchWriteRefusal(rule(), write) : branchClosedMessage(state);
    });
    const parentHistory = (await this.line(parentRow.lineage.id)).history;
    const ownHistory = branchHistory(() => this.registry.baseRevisionOf(modelId) ?? pin, store, parentHistory);
    const service = new BranchService({
      modelId,
      registry: this.registry,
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
      mergeInto: InMemoryBranchHost.mergeIntoVia({ host: this }),
      rebase: (who, resolutions) =>
        sequencer.serialize(async () => {
          const current = (await this.registry.get(modelId)) ?? ref;
          const allRows = await this.registry.rows(base);
          const hasOpenChild = allRows.some(
            (r) => r.lineage.parent?.lineageId === current.branchId && r.lineage.state !== "merged" && r.lineage.state !== "closed",
          );
          if (hasOpenChild) {
            throw new BranchRefusal("This branch has open child copies forked from it. Close or merge them before rebasing.");
          }
          const [mainHeadModel, branchHeadModel] = await Promise.all([parent.store.head(), store.head()]);
          const computed = await computeBranchRebase({
            branch: current,
            mainHeadModel,
            branchHeadModel,
            mainHistory: parentHistory,
            branchHistory: ownHistory,
            upgradePolicy: sequencer.upgradePolicy(),
            ...(parentRow.lineage.parent !== null ? { ontoName: `"${parentRow.lineage.name}"` } : {}),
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
          // Rebasing can change records without submitting a sequencer command.
          const refusal = branchWriteRefusal(rule(), "direct");
          if (refusal) throw new BranchRefusal(refusal);
          const ownNext = computed.ownChangeset ? [computed.ownChangeset] : [];
          await store.replaceBranchState(computed.model, ownNext);
          this.ownLog.set(modelId, ownNext);
          await this.lineageOptions.checkpoints?.clear?.(modelId);
          const updated = await this.registry.rebase(modelId, computed.baseRevision);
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
            message: computed.message,
          };
        }),
    });
    this.registry.onChange((changed) => service.setCurrent(changed));
    const source = this.mergeSource;
    const sides = async () => ({ branch: service.current() ?? ref, mainHistory: parentHistory, branchHistory: ownHistory, branchHead: await sequencer.head() });
    const merge = typeof source === "function"
      ? source({ sides, branchModelId: modelId, branch: sequencer, parent: parent.sequencer })
      : source ? mergeSessionHandler({
          source,
          sides,
          // In process, the admitted actor is the person and the host reads its records without a token. A merge lands on the parent: edit there, never edit here, decides.
          who: (_connectionId, principal, actor) => ({ userId: principal.actorId === "*" && actor ? actor.id : principal.actorId, token: "", canEdit: principal.lineage ? (principal.lineage.rights.get(parentRow.lineage.id)?.has("edit") ?? false) : principal.canWrite }),
          lander: (actor) => sequencerLander({ sequencer: parent.sequencer, actor, branchModelId: modelId }),
          onAnswered: async (_msg, reply) => {
            if (reply.type === "merge_apply_result" && reply.allLanded) this.registry.markMerged(modelId);
          },
        })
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
        this.checkpoint(modelId).catch((err) => console.error("[bim-sync] copy checkpoint failed; will try again at the next interval", { modelId, revision, err }));
      });
    }
    return { store, sequencer, hub, opened };
  }
}
