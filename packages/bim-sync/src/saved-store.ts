import type { Changeset, CommitDecision, ModelState } from "@permitzip/bim-kernel";
import type { DecidedCommit, LocalDecision, PipelinedCommitStore } from "./group-commit";
import { InMemoryCommitStore, PipelineBrokenError, StaleLeaseError, withCommandDigest, type CommitOutcome, type TransactResult } from "./store";

/**
 * The in-memory store for a host that saves its state somewhere of its own
 * (the single-machine hosted app writes one file per model). It takes the
 * sequencer's group-commit path (see group-commit.ts): an edit is decided in
 * memory and other people see it at once, `save` then writes the host's
 * state, and only when that has landed does the durable revision move and the
 * author hear "saved". Edits that arrive while a write is out go in the next.
 *
 * `save` writes the host's state as it is when called, or later, and resolves
 * once it is written. If it rejects, the sequencer stops taking edits (it can
 * no longer vouch for its head), so a host that can try a write again should
 * do so inside `save`.
 *
 * Refusals are answered from memory and are not saved, as in the plain
 * in-memory store: after a restart a refused change that is sent again is
 * decided again.
 */
export class SavedInMemoryCommitStore extends InMemoryCommitStore implements PipelinedCommitStore {
  private durable: number;

  constructor(
    initial: ModelState,
    history: readonly Changeset[],
    private readonly save: () => Promise<void>,
  ) {
    super(initial, history);
    this.durable = initial.revision;
  }

  durableRevision(): number {
    return this.durable;
  }

  /** The whole history is in memory. */
  needsHistory(): boolean {
    return false;
  }

  /** One process owns the model for its whole life: every answered key is in memory. */
  needsPriorCheck(): boolean {
    return false;
  }

  async priorOutcome(idempotencyKey: string): Promise<CommitOutcome | null> {
    return this.outcomes.get(idempotencyKey) ?? null;
  }

  decideLocal(
    generation: number,
    idempotencyKey: string,
    baseRevision: number,
    decide: (head: ModelState, sinceBase: readonly Changeset[]) => CommitDecision,
    actorId: string,
    _history: readonly Changeset[] = [],
    commandDigest?: string,
  ): LocalDecision {
    if (generation !== this.generation) throw new StaleLeaseError(generation, this.generation);
    const prior = this.outcomes.get(idempotencyKey);
    if (prior) return { kind: "replay", outcome: prior };
    const before = this.model;
    const decision = decide(
      before,
      this.log.filter((cs) => cs.revision > baseRevision),
    );
    if (!decision.ok) {
      const outcome = withCommandDigest({ status: "rejected", error: decision.error, conflict: decision.conflict }, commandDigest);
      this.outcomes.set(idempotencyKey, outcome);
      return { kind: "decided", commit: { idempotencyKey, actorId, outcome, before, after: before } };
    }
    const changeset = decision.changeset;
    this.model = decision.model;
    this.log.push(changeset);
    const outcome = withCommandDigest({ status: "committed", revision: changeset.revision, rebased: changeset.rebased }, commandDigest);
    this.outcomes.set(idempotencyKey, outcome);
    return { kind: "decided", commit: { idempotencyKey, actorId, outcome, changeset, before, after: decision.model } };
  }

  async flush(generation: number, commits: readonly DecidedCommit[]): Promise<void> {
    if (generation !== this.generation) throw new PipelineBrokenError(generation, new StaleLeaseError(generation, this.generation));
    const through = commits.reduce((max, c) => Math.max(max, c.changeset?.revision ?? max), this.durable);
    // A batch of refusals changes nothing a restart would read, so it needs no write.
    if (through === this.durable) return;
    // Called before anything is awaited: these edits are already in memory, so the write holds them.
    await this.save();
    this.durable = Math.max(this.durable, through);
  }

  /** The serial path (a sequencer with group commit off): one write per edit, answered after it. */
  override async transact(
    generation: number,
    idempotencyKey: string,
    baseRevision: number,
    decide: (head: ModelState, sinceBase: readonly Changeset[]) => CommitDecision,
    actorId?: string,
    commandDigest?: string,
  ): Promise<TransactResult> {
    const local = this.decideLocal(generation, idempotencyKey, baseRevision, decide, actorId ?? "", [], commandDigest);
    if (local.kind === "replay") return { outcome: local.outcome, replayed: true };
    if (local.kind === "fallback") throw new Error(`[bim-sync] the saved in-memory store could not decide in memory: ${local.reason}`);
    const { commit } = local;
    try {
      await this.flush(generation, [commit]);
    } catch (err) {
      // Not saved: take the edit back out, so there is neither a head nobody saved nor an answered key to replay.
      if (commit.changeset && this.log.at(-1) === commit.changeset) {
        this.log.pop();
        this.model = commit.before;
        this.outcomes.delete(idempotencyKey);
      }
      throw err;
    }
    return { outcome: commit.outcome, ...(commit.changeset ? { changeset: commit.changeset } : {}), replayed: false };
  }

  /** The host has already persisted the new history in the same file as its fork pin. */
  async installSavedBranchState(model: ModelState, ownHistory: readonly Changeset[]): Promise<void> {
    await super.replaceBranchState(model, ownHistory);
    this.durable = model.revision;
  }

  override async replaceBranchState(model: ModelState, ownHistory: readonly Changeset[]): Promise<void> {
    const prevModel = this.model;
    const prevCopyGeneration = this.copyGeneration;
    const prevLog = [...this.log];
    const prevOutcomes = new Map(this.outcomes);
    const prevDurable = this.durable;
    await super.replaceBranchState(model, ownHistory);
    try {
      await this.save();
      this.durable = model.revision;
    } catch (err) {
      this.model = prevModel;
      this.copyGeneration = prevCopyGeneration;
      this.log.splice(0, this.log.length, ...prevLog);
      this.outcomes.clear();
      for (const [k, v] of prevOutcomes) this.outcomes.set(k, v);
      this.durable = prevDurable;
      throw err;
    }
  }
}
