// SPDX-License-Identifier: Apache-2.0
/**
 * In-memory agent proposal queue for `npm run demo` (`bim-devserver`), so the
 * editor's Review Queue lets a person inspect proposed agent edits directly as
 * a 3D/2D visual diff, read exact before/after field changes, and Approve,
 * Return with a note/pin, or Decline — landing approved changes atomically on
 * the live model server.
 */
import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import {
  asRevision,
  canonicalJson,
  commandIssueMessage,
  commandSchema,
  executeCommand,
  isPartialApplySelection,
  MAX_EDIT_BATCH_STEPS,
  noteContentFingerprint,
  partialApplyPlan,
  rebaseCommands,
  serverOnlyCommandRefusal,
  withoutPrivateNote,
  withUpgradePolicy,
  type BimElement,
  type Command,
  type DrawingItem,
  type ModelDiffSummary,
  type ModelState,
  type PartialApplyDependency,
  type PartialApplyPlan,
  type RebaseConflict,
} from "@permitzip/bim-kernel";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import type { InMemoryBranchHost } from "@permitzip/bim-sync";
import { readRequestBody } from "./request-body";

export type DevProposalStatus = "pending" | "approved" | "returned" | "declined";
export type DevProposalRebaseStatus = "clean" | "rebased" | "conflict";

export interface DevProposalFeedback {
  readonly note: string;
  readonly elementId?: string;
  readonly at: string;
}

export interface DevProposalRecord {
  reviewVersion: string;
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  readonly agent: string;
  readonly modelId: string;
  baseRevision: number;
  baseSnapshot: ModelState;
  readonly createdAt: string;
  commands: readonly Command[];
  readonly publicNote?: string;
  status: DevProposalStatus;
  landedRevision?: number;
  feedback?: DevProposalFeedback;
  /** Approved in part (#2267): the changes that landed and the ones dropped in review. */
  keptIds?: readonly string[];
  droppedIds?: readonly string[];
}

/** What keeping only some changes would do, as the review panel reads it (#2267). Never lands anything. */
export interface DevKeepPlanView {
  readonly ok: boolean;
  readonly same: boolean;
  readonly kept: readonly string[];
  readonly dropped: readonly string[];
  readonly unknown: readonly string[];
  readonly missingDependencies: readonly PartialApplyDependency[];
  readonly problem?: string;
}

export interface DevProposalView {
  readonly reviewVersion: string;
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  readonly agent: string;
  readonly modelId: string;
  readonly baseRevision: number;
  readonly currentRevision: number;
  readonly stale: boolean;
  /** Kernel rebase verdict against current head: `"clean"`, `"rebased"`, or `"conflict"`. */
  readonly rebaseStatus: DevProposalRebaseStatus;
  /** Whether `diff` / `beforeElements` / `afterElements` are relative to `"head"` (clean/rebased) or `"base"` (preserved original diff during conflict). */
  readonly diffBasis: "head" | "base";
  readonly conflicts: readonly RebaseConflict[];
  readonly canAutoRebaseWithOverrides: boolean;
  readonly blockingDeterminationIds: readonly string[];
  readonly createdAt: string;
  readonly status: DevProposalStatus;
  readonly landedRevision?: number;
  readonly feedback?: DevProposalFeedback;
  readonly keptIds?: readonly string[];
  readonly droppedIds?: readonly string[];
  readonly stepCount: number;
  readonly diff: ModelDiffSummary;
  readonly beforeElements: Readonly<Record<string, BimElement | null>>;
  readonly afterElements: Readonly<Record<string, BimElement | null>>;
}

export interface EnqueueProposalInput {
  readonly id?: string;
  readonly title: string;
  readonly summary: string;
  readonly agent: string;
  readonly modelId: string;
  readonly commands: readonly Command[];
  readonly publicNote?: string;
  /** When set, enqueue refuses with a conflict error if the live model head has moved past this revision. */
  readonly baseRevision?: number;
  /** When true (HTTP boundary), validates every command strictly against `commandSchema`. */
  readonly strictCommands?: boolean;
}

export type ProposalQueueConflictCode = "stale_revision" | "review_in_progress";

export class ProposalQueueConflictError extends Error {
  constructor(readonly code: ProposalQueueConflictCode, message: string) {
    super(message);
    this.name = "ProposalQueueConflictError";
  }
}

export interface EnqueueProposalResult {
  readonly record: DevProposalRecord;
  readonly deduplicated: boolean;
}

const SERVER_ONLY_COMMAND_TYPES: ReadonlySet<string> = new Set([
  "import_elements",
  "merge_branch_part",
  "publish_private_note",
]);

function commandStepCount(commands: readonly Command[]): number {
  let count = 0;
  for (const cmd of commands) {
    if (cmd.type === "batch_edits" && Array.isArray((cmd as { readonly commands?: unknown }).commands)) {
      count += (cmd as { readonly commands: readonly unknown[] }).commands.length;
    } else {
      count += 1;
    }
  }
  return count;
}

function validateProposalCommands(head: ModelState, rawCommands: readonly unknown[], strict: boolean): readonly Command[] {
  if (rawCommands.length === 0) throw new Error("Provide at least one command.");
  if (rawCommands.length > MAX_EDIT_BATCH_STEPS) {
    throw new Error(`Proposal has ${rawCommands.length} commands; the maximum per proposal is ${MAX_EDIT_BATCH_STEPS}.`);
  }
  const validated: Command[] = [];
  let totalSteps = 0;
  withModelStatePacks(head, () => {
    for (const raw of rawCommands) {
      let cmd: Command;
      if (strict) {
        const parsed = commandSchema.safeParse(raw);
        if (!parsed.success) {
          throw new Error(`Invalid proposal command: ${commandIssueMessage(parsed.error, raw)}`);
        }
        cmd = parsed.data;
      } else {
        if (typeof raw !== "object" || raw === null || typeof (raw as { readonly type?: unknown }).type !== "string") {
          throw new Error("Invalid proposal command: missing command type.");
        }
        cmd = raw as Command;
      }
      if (SERVER_ONLY_COMMAND_TYPES.has(cmd.type)) {
        throw new Error(serverOnlyCommandRefusal(cmd.type));
      }
      const steps = cmd.type === "batch_edits" && Array.isArray((cmd as { readonly commands?: unknown }).commands)
        ? (cmd as { readonly commands: readonly unknown[] }).commands.length
        : 1;
      totalSteps += steps;
      if (totalSteps > MAX_EDIT_BATCH_STEPS) {
        throw new Error(`Proposal has more than ${MAX_EDIT_BATCH_STEPS} edit steps.`);
      }
      validated.push(cmd);
    }
  });
  return validated;
}

const FT = 304.8;
/** Front of CRAH-1B's top coil section: the unit stands at y = 69 ft and the section is 940 mm deep. */
const CRAH_1B_FACE_Y = Math.round(69 * FT) - 480;

function previewCommands(head: ModelState, commands: readonly Command[]): { readonly ok: true; readonly after: ModelState } | { readonly ok: false; readonly message: string } {
  return withModelStatePacks(head, () => withUpgradePolicy(() => true, () => {
    let state = head;
    for (const cmd of commands) {
      const res = executeCommand(state, cmd);
      if (!res.ok) return { ok: false, message: res.error.message };
      state = res.model;
    }
    return { ok: true, after: state };
  }));
}

type ReviewDecision =
  | { action: "approve"; actor: string }
  | { action: "keep"; actor: string; keep: readonly string[]; note?: string }
  | { action: "rebase"; overrideDeterminationIds?: readonly string[] }
  | { action: "return"; note: string; elementId?: string }
  | { action: "decline" };

export class DevProposalQueue {
  private readonly deciding = new Set<string>();
  private readonly items: DevProposalRecord[] = [];
  private seq = 0;

  constructor(private readonly host: InMemoryBranchHost, private readonly now: () => string = () => new Date().toISOString()) {}

  async enqueue(input: EnqueueProposalInput): Promise<DevProposalRecord> {
    return (await this.enqueueWithMeta(input)).record;
  }

  async enqueueWithMeta(input: EnqueueProposalInput): Promise<EnqueueProposalResult> {
    const served = await this.host.open(input.modelId);
    if (!served) throw new Error(`No model or branch "${input.modelId}" on this server.`);
    const head = await served.sequencer.head();
    if (input.baseRevision !== undefined && Number(head.revision) !== input.baseRevision) {
      throw new ProposalQueueConflictError(
        "stale_revision",
        `Model "${input.modelId}" is at Rev ${head.revision}, not Rev ${input.baseRevision}. Re-run the preview on the latest revision before queuing.`,
      );
    }
    const commands = validateProposalCommands(head, input.commands, input.strictCommands === true);
    const id = input.id?.trim() || `prop-${++this.seq}`;
    if (this.deciding.has(id)) {
      throw new ProposalQueueConflictError("review_in_progress", "This proposal is being reviewed. Wait for the decision before replacing it.");
    }
    const existing = this.items.findIndex((p) => p.id === id);
    const prev = existing >= 0 ? this.items[existing] : undefined;
    if (
      prev &&
      prev.status === "pending" &&
      prev.modelId === input.modelId &&
      prev.baseRevision === Number(head.revision) &&
      prev.title === input.title &&
      prev.summary === input.summary &&
      prev.agent === input.agent &&
      (prev.publicNote ?? undefined) === (input.publicNote ?? undefined) &&
      canonicalJson(prev.commands) === canonicalJson(commands)
    ) {
      return { record: prev, deduplicated: true };
    }
    const checked = previewCommands(head, commands);
    if (!checked.ok) throw new Error(`Proposal preview refused: ${checked.message}`);
    const rec: DevProposalRecord = {
      id, reviewVersion: randomUUID(),
      title: input.title,
      summary: input.summary,
      agent: input.agent,
      modelId: input.modelId,
      baseRevision: Number(head.revision),
      baseSnapshot: head,
      createdAt: this.now(),
      commands: [...commands],
      ...(input.publicNote ? { publicNote: input.publicNote } : {}),
      status: "pending",
    };
    if (existing >= 0) this.items[existing] = rec;
    else this.items.unshift(rec);
    return { record: rec, deduplicated: false };
  }

  async list(modelId?: string): Promise<readonly DevProposalView[]> {
    const out: DevProposalView[] = [];
    for (const rec of this.items) {
      if (modelId && rec.modelId !== modelId) continue;
      const view = await this.describe(rec);
      if (view) out.push(view);
    }
    return out;
  }

  async describeById(id: string): Promise<DevProposalView | null> {
    const rec = this.items.find((p) => p.id === id);
    return rec ? this.describe(rec) : null;
  }

  private async describe(rec: DevProposalRecord): Promise<DevProposalView | null> {
    const served = await this.host.open(rec.modelId);
    if (!served) return null;
    const head = await served.sequencer.head();
    const currentRevision = Number(head.revision);
    const emptyDiff: ModelDiffSummary = { added: [], modified: [], removed: [], counts: { added: 0, modified: 0, removed: 0, total: 0 }, changedIds: [] };

    let rebaseStatus: DevProposalRebaseStatus = "clean";
    let diffBasis: "head" | "base" = "head";
    let diff: ModelDiffSummary = emptyDiff;
    let beforeSource: ModelState = head;
    let afterSource: ModelState = head;
    let conflicts: readonly RebaseConflict[] = [];
    let canAutoRebaseWithOverrides = false;
    let blockingDeterminationIds: readonly string[] = [];

    if (rec.status === "pending") {
      const rebased = withUpgradePolicy(() => true, () => rebaseCommands(rec.baseSnapshot, head, rec.commands));
      rebaseStatus = rebased.status;
      conflicts = rebased.conflicts;
      canAutoRebaseWithOverrides = rebased.canAutoRebaseWithOverrides;
      blockingDeterminationIds = rebased.allBlockingDeterminationIds;
      if (rebased.status !== "conflict" && rebased.rebasedDiff && rebased.rebasedAfter) {
        diffBasis = "head";
        diff = rebased.rebasedDiff;
        beforeSource = head;
        afterSource = rebased.rebasedAfter;
      } else if (rebased.originalDiff && rebased.originalAfter) {
        // Conflict on moved head: preserve the full original diff so reviewers can STILL inspect 3D + sheets!
        diffBasis = "base";
        diff = rebased.originalDiff;
        beforeSource = rec.baseSnapshot;
        afterSource = rebased.originalAfter;
      }
    }

    const beforeElements: Record<string, BimElement | null> = {};
    const afterElements: Record<string, BimElement | null> = {};
    for (const id of diff.changedIds) {
      const b = beforeSource.elements[id];
      const a = afterSource.elements[id];
      beforeElements[id] = b ? withoutPrivateNote(b, null) : null;
      afterElements[id] = a ? withoutPrivateNote(a, null) : null;
    }
    return {
      id: rec.id, reviewVersion: rec.reviewVersion,
      title: rec.title,
      summary: rec.summary,
      agent: rec.agent,
      modelId: rec.modelId,
      baseRevision: rec.baseRevision,
      currentRevision,
      stale: rec.status === "pending" && currentRevision !== rec.baseRevision,
      rebaseStatus,
      diffBasis,
      conflicts,
      canAutoRebaseWithOverrides,
      blockingDeterminationIds,
      createdAt: rec.createdAt,
      status: rec.status,
      ...(rec.landedRevision !== undefined ? { landedRevision: rec.landedRevision } : {}),
      ...(rec.feedback ? { feedback: rec.feedback } : {}),
      ...(rec.keptIds ? { keptIds: rec.keptIds } : {}),
      ...(rec.droppedIds ? { droppedIds: rec.droppedIds } : {}),
      stepCount: commandStepCount(rec.commands),
      diff,
      beforeElements,
      afterElements,
    };
  }

  /** A client decision applies only to its displayed proposal. An agent can
   * replace a proposal under the same id, even in the same millisecond. */
  async decide(id: string, reviewVersion: string, decision: ReviewDecision) {
    const rec = this.items.find(p => p.id === id);
    if (!rec || rec.reviewVersion !== reviewVersion) {
      return { ok: false, message: "The proposal changed. Review the current proposal before deciding." } as const;
    }
    if (this.deciding.has(id)) return { ok: false, message: "A decision is already in progress." } as const;
    this.deciding.add(id);
    try {
      switch (decision.action) {
        case "approve": return await this.approve(id, decision.actor);
        case "keep": return await this.approveKept(id, decision.actor, decision.keep, decision.note);
        case "rebase": return await this.rebase(id, decision);
        case "return": return await this.returnForChanges(id, decision.note, decision.elementId);
        case "decline": return await this.decline(id);
      }
    } finally {
      this.deciding.delete(id);
    }
  }

  async rebase(
    id: string,
    options: { readonly overrideDeterminationIds?: readonly string[] } = {},
  ): Promise<{ readonly ok: true; readonly proposal: DevProposalView | null } | { readonly ok: false; readonly message: string; readonly conflicts?: readonly RebaseConflict[] }> {
    const rec = this.items.find((p) => p.id === id);
    if (!rec) return { ok: false, message: `Proposal "${id}" was not found.` };
    if (rec.status !== "pending") return { ok: false, message: `Proposal "${id}" is already ${rec.status}.` };
    const served = await this.host.open(rec.modelId);
    if (!served) return { ok: false, message: `Model "${rec.modelId}" is no longer available.` };
    const head = await served.sequencer.head();
    const rebased = withUpgradePolicy(() => true, () =>
      rebaseCommands(rec.baseSnapshot, head, rec.commands, {
        ...(options.overrideDeterminationIds ? { overrideDeterminationIds: options.overrideDeterminationIds } : {}),
      }),
    );
    if (rebased.status === "conflict") {
      return {
        ok: false,
        message: rebased.conflicts[0]?.message ?? "Could not rebase proposal onto current head.",
        conflicts: rebased.conflicts,
      };
    }
    rec.baseRevision = Number(head.revision);
    rec.baseSnapshot = head;
    rec.commands = rebased.rebasedCommands;
    rec.reviewVersion = randomUUID();
    const view = await this.describe(rec);
    return { ok: true, proposal: view };
  }

  async approve(id: string, actorName = "Reviewer"): Promise<{ readonly ok: true; readonly revision: number; readonly proposal: DevProposalView | null } | { readonly ok: false; readonly message: string }> {
    const rec = this.items.find((p) => p.id === id);
    if (!rec) return { ok: false, message: `Proposal "${id}" was not found.` };
    if (rec.status !== "pending") return { ok: false, message: `Proposal "${id}" is already ${rec.status}.` };
    const served = await this.host.open(rec.modelId);
    if (!served) return { ok: false, message: `Model "${rec.modelId}" is no longer available.` };
    const head = await served.sequencer.head();
    // Auto-rebase safe changes (e.g. disjoint edits or refreshed note fingerprints) onto current head before committing.
    const rebased = withUpgradePolicy(() => true, () => rebaseCommands(rec.baseSnapshot, head, rec.commands));
    if (rebased.status === "conflict") {
      return { ok: false, message: `Rebase conflict at Rev ${head.revision}: ${rebased.conflicts[0]?.message ?? "Could not apply proposal."}` };
    }
    const cmds = rebased.rebasedCommands;
    const [only] = cmds;
    const command: Command = only && cmds.length === 1
      ? only
      : ({ type: "batch_edits", label: rec.title.slice(0, 160), commands: [...cmds] } as Command);
    const outcome = await withUpgradePolicy(() => true, () => served.sequencer.submit({
      idempotencyKey: `dev-proposal-${rec.reviewVersion}-${head.revision}`,
      baseRevision: asRevision(Number(head.revision)),
      actor: { id: `reviewer:${actorName}`, name: actorName, kind: "human" },
      clientSessionId: `dev-proposal-${randomUUID()}`,
      command,
    }));
    if (outcome.status !== "committed") {
      return { ok: false, message: `Could not apply proposal: ${outcome.error.message}` };
    }
    rec.baseRevision = Number(head.revision);
    rec.baseSnapshot = head;
    rec.commands = cmds;
    rec.status = "approved";
    rec.landedRevision = Number(outcome.revision);
    const view = await this.describe(rec);
    return { ok: true, revision: Number(outcome.revision), proposal: view };
  }

  /** The kept changes' plan against the current head: the proposal rebased onto head, then only the kept records (#2267). */
  private async keepPlan(rec: DevProposalRecord, keep: readonly string[]): Promise<{ readonly ok: true; readonly head: ModelState; readonly plan: PartialApplyPlan } | { readonly ok: false; readonly message: string }> {
    const served = await this.host.open(rec.modelId);
    if (!served) return { ok: false, message: `Model "${rec.modelId}" is no longer available.` };
    const head = await served.sequencer.head();
    const rebased = withUpgradePolicy(() => true, () => rebaseCommands(rec.baseSnapshot, head, rec.commands));
    if (rebased.status === "conflict" || !rebased.rebasedAfter || !rebased.rebasedDiff) {
      return { ok: false, message: `Update the proposal onto Rev ${head.revision} before keeping some of its changes: ${rebased.conflicts[0]?.message ?? "it no longer applies."}` };
    }
    const after = rebased.rebasedAfter;
    const changedIds = rebased.rebasedDiff.changedIds;
    const plan = withUpgradePolicy(() => true, () => partialApplyPlan({ before: head, after, keep, changedIds }));
    return { ok: true, head, plan };
  }

  /** Check keeping only some of a pending proposal's changes, without landing anything (#2267). */
  async planKept(id: string, reviewVersion: string, keep: readonly string[]): Promise<{ readonly ok: true; readonly plan: DevKeepPlanView } | { readonly ok: false; readonly message: string }> {
    const rec = this.items.find((p) => p.id === id);
    if (!rec || rec.reviewVersion !== reviewVersion) return { ok: false, message: "The proposal changed. Review the current proposal before deciding." };
    if (rec.status !== "pending") return { ok: false, message: `Proposal "${id}" is already ${rec.status}.` };
    const checked = await this.keepPlan(rec, keep);
    if (!checked.ok) return checked;
    const { ok, same, kept, dropped, unknown, missingDependencies, problem } = checked.plan;
    return { ok: true, plan: { ok, same, kept, dropped, unknown, missingDependencies, ...(problem ? { problem } : {}) } };
  }

  /**
   * Land only the kept changes as one revision, held to the kernel's checks
   * like a merged part. Keeping every change is the same as approving. The
   * dropped changes go back to the agent on the proposal (`droppedIds` and a
   * note pinned to the first one), as a return would send them.
   */
  async approveKept(id: string, actorName: string, keep: readonly string[], note?: string): Promise<
    | { readonly ok: true; readonly revision: number; readonly proposal: DevProposalView | null }
    | { readonly ok: false; readonly message: string; readonly missingDependencies?: readonly PartialApplyDependency[] }
  > {
    const rec = this.items.find((p) => p.id === id);
    if (!rec) return { ok: false, message: `Proposal "${id}" was not found.` };
    if (rec.status !== "pending") return { ok: false, message: `Proposal "${id}" is already ${rec.status}.` };
    const checked = await this.keepPlan(rec, keep);
    if (!checked.ok) return checked;
    const { head, plan } = checked;
    if (!plan.ok || !plan.landing) {
      return { ok: false, message: plan.problem ?? "The kept changes can't be applied.", ...(plan.missingDependencies.length ? { missingDependencies: plan.missingDependencies } : {}) };
    }
    if (plan.same) return this.approve(id, actorName);
    const served = await this.host.open(rec.modelId);
    if (!served) return { ok: false, message: `Model "${rec.modelId}" is no longer available.` };
    const landing = plan.landing;
    const outcome = await withUpgradePolicy(() => true, () => served.sequencer.submit(
      {
        idempotencyKey: `dev-proposal-kept-${rec.reviewVersion}-${head.revision}`,
        baseRevision: asRevision(Number(head.revision)),
        actor: { id: `reviewer:${actorName}`, name: actorName, kind: "human" },
        clientSessionId: `dev-proposal-${randomUUID()}`,
        command: {
          type: "merge_branch_part",
          branchModelId: rec.modelId,
          discipline: "review",
          label: `Kept ${plan.kept.length} of ${plan.kept.length + plan.dropped.length} changes: ${rec.title}`.slice(0, 160),
        } as Command,
      },
      { mergeLanding: { writes: landing.writes, add: landing.add, remove: landing.remove } },
    ));
    if (outcome.status !== "committed") return { ok: false, message: `Could not apply the kept changes: ${outcome.error.message}` };
    const reviewerNote = note?.trim();
    rec.baseRevision = Number(head.revision);
    rec.baseSnapshot = head;
    rec.status = "approved";
    rec.landedRevision = Number(outcome.revision);
    rec.keptIds = plan.kept;
    rec.droppedIds = plan.dropped;
    rec.feedback = {
      note: (`Kept ${plan.kept.length} of ${plan.kept.length + plan.dropped.length} changes. Dropped: ${plan.dropped.join(", ")}.` + (reviewerNote ? ` ${reviewerNote}` : "")).slice(0, 500),
      ...(plan.dropped[0] ? { elementId: plan.dropped[0] } : {}),
      at: this.now(),
    };
    const view = await this.describe(rec);
    if (!view) return { ok: false, message: `Model "${rec.modelId}" is no longer available.` };
    return { ok: true, revision: Number(outcome.revision), proposal: view };
  }

  async returnForChanges(id: string, note: string, elementId?: string): Promise<{ readonly ok: true; readonly proposal: DevProposalView | null } | { readonly ok: false; readonly message: string }> {
    const rec = this.items.find((p) => p.id === id);
    if (!rec) return { ok: false, message: `Proposal "${id}" was not found.` };
    if (rec.status !== "pending") return { ok: false, message: `Proposal "${id}" is already ${rec.status}.` };
    const cleanNote = note.trim();
    if (!cleanNote) return { ok: false, message: "Enter a review note describing what the agent should change." };
    rec.status = "returned";
    rec.feedback = { note: cleanNote.slice(0, 500), ...(elementId?.trim() ? { elementId: elementId.trim() } : {}), at: this.now() };
    const view = await this.describe(rec);
    return { ok: true, proposal: view };
  }

  async headOf(modelId: string): Promise<ModelState | null> {
    const served = await this.host.open(modelId);
    return served ? served.sequencer.head() : null;
  }

  async decline(id: string): Promise<{ readonly ok: true; readonly proposal: DevProposalView | null } | { readonly ok: false; readonly message: string }> {
    const rec = this.items.find((p) => p.id === id);
    if (!rec) return { ok: false, message: `Proposal "${id}" was not found.` };
    if (rec.status !== "pending") return { ok: false, message: `Proposal "${id}" is already ${rec.status}.` };
    rec.status = "declined";
    const view = await this.describe(rec);
    return { ok: true, proposal: view };
  }
}

export async function seedShowcaseProposals(queue: DevProposalQueue, mainModelId: string): Promise<readonly DevProposalRecord[]> {
  const made: DevProposalRecord[] = [];
  made.push(await queue.enqueue({
    id: "prop-mep-crah-standby",
    title: "Add standby CRAH-1B & update CRAH-1 cooling redundancy",
    summary: "Places standby 150 kW perimeter CRAH-1B across the cooling gallery from CRAH-1, pipes it to the primary chilled-water mains at the recorded 8'-2\" and 8'-9.5\" elevations, and records the N+1 redundancy basis on CRAH-1.",
    agent: "MEP Sizing Agent",
    modelId: mainModelId,
    publicNote: "Proposed N+1 cooling standby CRAH-1B for Data Hall 01 per Tier III redundancy review.",
    commands: [
      {
        type: "place_part",
        partId: "dc-crah-1b-proposed",
        typeId: "showcase:dc-crah-unit@1",
        levelId: "L1",
        discipline: "mechanical",
        position: { x: Math.round(146 * FT), y: Math.round(69 * FT) },
        offsetMm: 0,
        rotationDeg: 0,
        mark: "CRAH-1B",
        values: { serves: "Data Hall 01 (N+1 standby)", chw_loop: "Primary CHW" },
      } as Command,
      // Tap both mains in the gallery and end each branch at the front of the unit's coil section.
      // Both taps keep the elevations in the engineer's cooling separation basis, so the batch acknowledges it.
      {
        type: "batch_edits",
        label: "Pipe CRAH-1B to the primary chilled-water mains",
        overrideDeterminationIds: ["det-campus-b-cooling"],
        commands: [
          {
            type: "route_run",
            idPrefix: "dc-crah-1b-chws",
            levelId: "L1",
            domain: "pipe",
            discipline: "mechanical",
            size: { shape: "pipe", nominalMm: 50.8, material: "steel", spec: "sch40" },
            elevationMm: Math.round(FT * (8 + 2 / 12)),
            system: { id: "show-hall-supply", kind: "chilled_water_supply", name: "Data Hall Liquid Cooling Supply" },
            from: { kind: "run_branch", segmentId: "show-hall-supply-s2" },
            points: [{ x: Math.round(148 * FT), y: Math.round(66 * FT) }, { x: Math.round(148 * FT), y: CRAH_1B_FACE_Y }],
          },
          {
            type: "route_run",
            idPrefix: "dc-crah-1b-chwr",
            levelId: "L1",
            domain: "pipe",
            discipline: "mechanical",
            size: { shape: "pipe", nominalMm: 50.8, material: "steel", spec: "sch40" },
            elevationMm: Math.round(FT * (8 + 9.5 / 12)),
            system: { id: "show-hall-return", kind: "chilled_water_return", name: "Data Hall Liquid Cooling Return" },
            from: { kind: "run_branch", segmentId: "show-hall-return-s3" },
            points: [{ x: Math.round(154 * FT), y: Math.round(66.8 * FT) }, { x: Math.round(144 * FT), y: Math.round(66.8 * FT) }, { x: Math.round(144 * FT), y: CRAH_1B_FACE_Y }],
          },
          {
            type: "set_element_phases",
            ids: ["dc-crah-1b-proposed", "dc-crah-1b-chws-f1", "dc-crah-1b-chws-s1", "dc-crah-1b-chwr-f1", "dc-crah-1b-chwr-s1", "dc-crah-1b-chwr-f2", "dc-crah-1b-chwr-s2"],
            phaseCreated: "phase-2-data-center",
          },
        ],
      } as Command,
      {
        type: "add_drawing_item",
        shape: "tag",
        itemId: "tag-plant-dc-crah-1b",
        ownerId: "view-data-hall-mechanical",
        points: [{ x: Math.round(146 * FT), y: Math.round(73 * FT) }],
        tag: { elementId: "dc-crah-1b-proposed", template: "mark", textSizeMm: 2, leader: false, mask: true },
      } as Command,
      {
        type: "set_parameters",
        id: "dc-crah-1",
        scope: "instance",
        values: { serves: "Data Hall 01 (duty, CRAH-1B standby)" },
      } as Command,
      {
        type: "record_determination",
        determinationId: "det-prop-crah-1b",
        subject: { kind: "element", id: "dc-crah-1" },
        key: "cooling_redundancy_proposal",
        title: "Data Hall 01 N+1 Standby CRAH-1B",
        value: "Add CRAH-1B on the primary CHW loop",
        reasoning: "CRAH-1 and CRAH-2 carry Data Hall 01. A third equal unit across the gallery keeps full capacity with any one unit down (N+1).",
        publicNote: "Proposed by MEP Sizing Agent; pending EOR visual review.",
        decidedBy: "MEP Sizing Agent",
        confidence: "high",
      } as Command,
    ],
  }));

  made.push(await queue.enqueue({
    id: "prop-coord-rfi101-clearance",
    title: "Record 20\" busway clearance verification (RFI-101)",
    summary: "Updates CRAH-1 CHW loop hanger note and logs coordination determination verifying 20\" clearance above Data Hall 01 cold aisle containment.",
    agent: "Coordination Agent",
    modelId: mainModelId,
    publicNote: "Verified 20\" vertical clearance under 2N Overhead Busway A (10'-4\" AFF) to close RFI-101.",
    commands: [
      {
        type: "set_parameters",
        id: "dc-crah-1",
        scope: "instance",
        values: { chw_loop: "Primary CHW (20\" clearance verified — RFI-101)" },
      } as Command,
      {
        type: "record_determination",
        determinationId: "det-prop-rfi101-clearance",
        subject: { kind: "element", id: "dc-crah-1" },
        key: "rfi_101_busway_clearance",
        title: "RFI-101 Overhead Busway Clearance",
        value: "20 in. clear (>= 18 in. required)",
        reasoning: "Confirmed bottom of busway at 10'-4\" AFF clears revised CRAH coil top plenum by 20\".",
        publicNote: "Field clearance check ready for EOR sign-off.",
        decidedBy: "Coordination Agent",
        confidence: "high",
      } as Command,
    ],
  }));

  const head = await queue.headOf(mainModelId);
  const g706Note = head?.elements["note-g706-action-review"] as DrawingItem | undefined;
  const addendumCommands: Command[] = [
    {
      type: "set_parameters",
      id: "ef-1",
      scope: "type",
      values: { exhaust_cfm: 425, mca: 2.8 },
    } as Command,
    {
      type: "set_parameters",
      id: "ef-1",
      scope: "instance",
      values: { serves: "Restrooms 102, 202 & Janitor (Addendum 1)" },
    } as Command,
    ...(g706Note
      ? [
          {
            type: "edit_text_note",
            itemId: "note-g706-action-review",
            expectedContent: noteContentFingerprint(g706Note),
            // Kernel-level targeted text patch: revises one word in line 3 and appends line 6 without resending the full note.
            replace: [{ old: "The IFC export is excluded.", new: "The IFC export is verified." }],
            appendParagraphs: [
              {
                runs: [
                  {
                    text: "6. ADDENDUM 1 SPEC NOTE: EF-1 increased from 300 CFM to 425 CFM (2.8 A MCA); verify acoustic curb & balancing.",
                    bold: true,
                  },
                ],
              },
            ],
          } as Command,
        ]
      : []),
    {
      type: "create_text_note",
      itemId: "note-wh-addendum1-detail",
      ownerId: "view-detail-wh-assembly",
      at: { x: 1067, y: 760 },
      width: 68,
      textSize: 2.0,
      paragraphs: [
        {
          runs: [
            {
              text: 'ADDENDUM 1: ROUTE 1" THERMAL EXPANSION RELIEF INDIRECTLY TO FLOOR SINK WITH 2" AIR GAP.',
              bold: true,
            },
          ],
        },
      ],
    } as Command,
  ];

  made.push(await queue.enqueue({
    id: "prop-mep-schedule-notes-detail",
    title: "Addendum 1: Update EF-1 schedule (425 CFM), G-706 spec note & P-501 detail",
    summary: "Bumps EF-1 exhaust capacity on M-101 Exhaust Fan Schedule (300 → 425 CFM), appends Addendum 1 verification note on G-706, and adds relief-drain callout to P-501 Water Heater Detail.",
    agent: "MEP Documentation Agent",
    modelId: mainModelId,
    publicNote: "Addendum 1 schedule, specification note, and plumbing detail update.",
    commands: addendumCommands,
  }));

  // Several independent changes and one pair that stands together (a new door in a new partition),
  // so a reviewer can step through, keep some and see a refusal (#2267, Showcase sheet G-731).
  const IN = 25.4;
  const at = (x: number, y: number) => ({ x: Math.round(x), y: Math.round(y) });
  made.push(await queue.enqueue({
    id: "prop-fitout-phone-room",
    title: "Studio phone room and glazing pass",
    summary: "Adds a phone room partition with door D108 in the Design Studio, flips door D104's swing, lowers the solar heat gain of restroom windows W101 and W102, and notes the phone room on G-731.",
    agent: "Fit-out Agent",
    modelId: mainModelId,
    publicNote: "Proposed studio phone room and west glazing update for review one change at a time.",
    commands: [
      {
        type: "create_element",
        elementId: "w-prop-phone-room",
        levelId: "L1",
        kind: "wall",
        typeId: "type-wall-interior",
        placement: { kind: "line", start: at(40 * FT, 20.5 * FT), end: at(47 * FT, 20.5 * FT) },
        size: { thicknessMm: Math.round(5 * IN), heightMm: Math.round(12 * FT) },
      } as Command,
      {
        type: "add_architecture",
        levelId: "L1",
        walls: [],
        rooms: [],
        casework: [],
        openings: [{ openingId: "d-prop-phone-room", wallId: "w-prop-phone-room", kind: "door", offsetMm: Math.round(3.5 * FT), widthMm: Math.round(3 * FT), heightMm: Math.round(7 * FT), mark: "D108" }],
      } as Command,
      { type: "set_element_values", elementIds: ["d-104"], values: { "architecture.door_operation": "SINGLE_SWING_LEFT" } } as Command,
      { type: "set_element_values", elementIds: ["win-101"], values: { "architecture.shgc": 0.28 } } as Command,
      { type: "set_element_values", elementIds: ["win-102"], values: { "architecture.shgc": 0.28 } } as Command,
      {
        type: "create_text_note",
        itemId: "note-g731-phone-room",
        ownerId: "sheet-g731-change-review",
        at: { x: 28, y: 150 },
        width: 200,
        textSize: 3.2,
        paragraphs: [{ runs: [{ text: "PROPOSED: PHONE ROOM 104A WITH DOOR D108 (FIT-OUT AGENT).", bold: true }] }],
      } as Command,
    ],
  }));

  return made;
}

const MAX_PROPOSAL_BODY_BYTES = 4 * 1024 * 1024;
const LOOPBACK_REMOTE_ADDRS = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
const LOOPBACK_HOSTNAMES = new Set(["localhost", "127.0.0.1", "[::1]"]);

export const enqueueProposalBodySchema = z.looseObject({
  id: z.string().trim().min(1).max(160).optional(),
  title: z.string().trim().min(1).max(200),
  summary: z.string().trim().max(2000).optional(),
  agent: z.string().trim().min(1).max(160),
  modelId: z.string().trim().min(1).max(200).optional(),
  baseRevision: z.number().int().min(0).optional(),
  commands: z.array(z.unknown()).min(1).max(MAX_EDIT_BATCH_STEPS),
  publicNote: z.string().trim().max(2000).optional(),
});

function isLoopbackProposalClient(req: IncomingMessage, url: URL): boolean {
  const remote = req.socket?.remoteAddress ?? "";
  if (!LOOPBACK_REMOTE_ADDRS.has(remote)) return false;
  if (!LOOPBACK_HOSTNAMES.has(url.hostname)) return false;
  if (req.headers.origin && req.headers.origin !== url.origin) return false;
  if (req.headers["sec-fetch-site"] === "cross-site") return false;
  return true;
}

function writeProposalJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, {
    "content-type": "application/json",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  res.end(JSON.stringify(body));
}

export interface DevProposalQueueHandlerOptions {
  readonly defaultModelId: string;
  /** True when devserver proxies an external authority rather than serving an in-process model. */
  readonly disabled?: boolean;
}

/**
 * HTTP route handler for `/api/dev/proposals` and `/api/dev/proposals/:id/:action`.
 * Enforces loopback/same-origin access, JSON content-type, bounded payload size,
 * Zod boundary validation, base-revision pinning, and idempotent deduplication.
 */
export function createDevProposalQueueHandler(
  proposalQueue: DevProposalQueue,
  options: DevProposalQueueHandlerOptions,
): (req: IncomingMessage, res: ServerResponse, url: URL) => Promise<boolean> {
  return async (req, res, url) => {
    const isCollection = url.pathname === "/api/dev/proposals";
    const actionMatch = !isCollection
      ? /^\/api\/dev\/proposals\/([^/]+)\/(approve|keep|plan|rebase|return|decline)$/.exec(url.pathname)
      : null;
    if (!isCollection && !actionMatch) return false;

    if (options.disabled) {
      writeProposalJson(res, 404, { error: "This dev server does not host an in-process proposal queue." });
      return true;
    }

    if (isCollection && req.method === "GET") {
      if ((req.headers.origin && req.headers.origin !== url.origin) || req.headers["sec-fetch-site"] === "cross-site") {
        writeProposalJson(res, 403, { error: "Proposal queue requests require a same-origin client." });
        return true;
      }
      const targetModelId = url.searchParams.get("model") ?? undefined;
      const proposals = await proposalQueue.list(targetModelId);
      writeProposalJson(res, 200, { proposals });
      return true;
    }

    if (req.method !== "POST") {
      writeProposalJson(res, 405, { error: "Method not allowed for proposal queue." });
      return true;
    }

    if (!isLoopbackProposalClient(req, url)) {
      writeProposalJson(res, 403, { error: "Proposal queue mutations require a loopback client on localhost." });
      return true;
    }

    if (req.headers["content-type"]?.split(";")[0]?.trim() !== "application/json") {
      writeProposalJson(res, 415, { error: "Send proposal queue requests as application/json." });
      return true;
    }

    const bytes = await readRequestBody(req, MAX_PROPOSAL_BODY_BYTES);
    if (bytes === "too large") {
      writeProposalJson(res, 413, { error: "Proposal request exceeds the 4 MB limit." });
      return true;
    }
    if (!Buffer.isBuffer(bytes)) {
      writeProposalJson(res, 400, { error: "Invalid JSON body." });
      return true;
    }

    if (isCollection) {
      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(bytes.toString("utf8"));
      } catch {
        writeProposalJson(res, 400, { error: "Invalid JSON body." });
        return true;
      }
      const parsed = enqueueProposalBodySchema.safeParse(parsedJson);
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        const detail = issue ? `${issue.path.join(".") || "body"}: ${issue.message}` : "Provide title, agent, and at least one command.";
        writeProposalJson(res, 400, { error: `Invalid proposal request (${detail}).` });
        return true;
      }
      const data = parsed.data;
      try {
        const { record, deduplicated } = await proposalQueue.enqueueWithMeta({
          ...(data.id ? { id: data.id } : {}),
          title: data.title,
          summary: data.summary && data.summary.length > 0 ? data.summary : data.title,
          agent: data.agent,
          modelId: data.modelId ?? options.defaultModelId,
          commands: data.commands as readonly Command[],
          strictCommands: true,
          ...(data.baseRevision !== undefined ? { baseRevision: data.baseRevision } : {}),
          ...(data.publicNote && data.publicNote.length > 0 ? { publicNote: data.publicNote } : {}),
        });
        const view = await proposalQueue.describeById(record.id);
        writeProposalJson(res, deduplicated ? 200 : 201, { proposal: view, deduplicated });
      } catch (err) {
        if (err instanceof ProposalQueueConflictError) {
          writeProposalJson(res, 409, { error: err.message, code: err.code });
        } else {
          writeProposalJson(res, 400, { error: err instanceof Error ? err.message : "Could not enqueue proposal." });
        }
      }
      return true;
    }

    const rawId = actionMatch?.[1];
    const action = actionMatch?.[2];
    if (rawId === undefined || action === undefined) return false;
    let id: string;
    try {
      id = decodeURIComponent(rawId);
    } catch {
      writeProposalJson(res, 400, { error: "Invalid proposal id." });
      return true;
    }
    let body: { readonly [K in "reviewVersion" | "actor" | "overrideDeterminationIds" | "note" | "elementId" | "keep"]?: unknown } = {};
    if (bytes.length > 0) {
      try {
        const parsed: unknown = JSON.parse(bytes.toString("utf8"));
        if (typeof parsed === "object" && parsed !== null) body = parsed;
      } catch {
        writeProposalJson(res, 400, { error: "Invalid JSON body." });
        return true;
      }
    }
    if (typeof body.reviewVersion !== "string" || !body.reviewVersion) {
      writeProposalJson(res, 409, { ok: false, message: "Reload the review queue to get the current proposal version." });
      return true;
    }
    const keep = isPartialApplySelection(body.keep) ? body.keep : null;
    const actor = typeof body.actor === "string" && body.actor.trim() ? body.actor.trim() : "Reviewer";
    if (action === "keep" || action === "plan") {
      if (!keep) {
        writeProposalJson(res, 400, { ok: false, message: "List the ids of the changes to keep." });
        return true;
      }
      if (action === "plan") {
        // A check only: nothing lands, so it doesn't wait for or block a decision.
        const planned = await proposalQueue.planKept(id, body.reviewVersion, keep);
        writeProposalJson(res, planned.ok ? 200 : 409, planned);
        return true;
      }
    }
    const result = await proposalQueue.decide(id, body.reviewVersion,
      action === "approve" ? { action, actor }
      : action === "keep" ? { action, actor, keep: keep ?? [], ...(typeof body.note === "string" ? { note: body.note } : {}) }
      : action === "rebase" ? {
        action, ...(Array.isArray(body.overrideDeterminationIds)
          ? { overrideDeterminationIds: body.overrideDeterminationIds.filter((v): v is string => typeof v === "string" && v.length > 0) } : {}),
      }
      : action === "return" ? {
        action, note: typeof body.note === "string" ? body.note : "",
        ...(typeof body.elementId === "string" ? { elementId: body.elementId } : {}),
      }
      : { action: "decline" });
    writeProposalJson(res, result.ok ? 200 : 409, result);
    return true;
  };
}
