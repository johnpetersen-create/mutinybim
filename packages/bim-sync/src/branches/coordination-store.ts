// SPDX-License-Identifier: Apache-2.0
/**
 * Model-level shared coordination store (#2793).
 *
 * Lives outside individual branch revisions so independent branches can share
 * assignments, dependencies, deterministic change notices, and question
 * resolution proposals. Implementations exist for both in-memory/self-hosted
 * hosts (`InMemoryCoordinationStore`) and hosted Postgres (`PgCoordinationStore`).
 */
import {
  canonicalJson,
  coordinationOwnerKey,
  coordinationOwnerLabel,
  detectCoordinationImpacts,
  emptyCoordinationRecord,
  findOverlappingAssignments,
  isAssignmentOpen,
  isScopeEmpty,
  MAX_COORDINATION_ASSIGNMENTS,
  MAX_COORDINATION_DEPENDENCIES,
  MAX_COORDINATION_NOTICES,
  MAX_COORDINATION_PROPOSALS,
  normalizeCoordinationScope,
  type Changeset,
  type CoordinationAssignment,
  type CoordinationAssignmentRole,
  type CoordinationAssignmentStatus,
  type CoordinationDependency,
  type CoordinationDependencySource,
  type CoordinationDependencyTarget,
  type CoordinationNotice,
  type CoordinationOverlap,
  type CoordinationOwner,
  type CoordinationQuestionProposal,
  type CoordinationScope,
  type CoordinationSourceCitation,
  type ModelCoordinationRecord,
  type ModelState,
} from "@permitzip/bim-kernel";
import { BranchRefusal } from "./registry";

export interface UpsertAssignmentInput {
  readonly assignmentId?: string;
  readonly branchId: string;
  readonly branchName: string;
  readonly owner: CoordinationOwner;
  readonly canManage?: boolean;
  readonly summary: string;
  readonly scope: CoordinationScope;
  readonly role?: CoordinationAssignmentRole;
  readonly status?: CoordinationAssignmentStatus;
}

export interface ReleaseAssignmentInput {
  readonly assignmentId: string;
  readonly owner: CoordinationOwner;
  readonly canManage?: boolean;
  readonly status?: "paused" | "completed" | "released";
}

export interface RecordDependencyInput {
  readonly dependencyId?: string;
  readonly branchId: string;
  readonly branchName: string;
  readonly owner: CoordinationOwner;
  readonly canManage?: boolean;
  readonly assignmentId?: string;
  readonly source?: CoordinationDependencySource;
  readonly target: CoordinationDependencyTarget;
  readonly dependentElementIds?: readonly string[];
  readonly assumption: string;
  readonly baseline?: Readonly<Record<string, unknown>>;
}

export interface RemoveDependencyInput {
  readonly dependencyId: string;
  readonly owner: CoordinationOwner;
  readonly canManage?: boolean;
}

export interface AcknowledgeNoticesInput {
  readonly principalKey: string;
  readonly branchId: string;
  readonly upToSeq: number;
}

export interface ProposeResolutionInput {
  readonly questionId: string;
  readonly questionNumber?: string;
  readonly questionBranchId?: string;
  readonly sourceBranchId: string;
  readonly sourceBranchName: string;
  readonly proposedBy: CoordinationOwner;
  readonly proposedAnswer: string;
  readonly sources: readonly CoordinationSourceCitation[];
}

export interface ConfirmResolutionInput {
  readonly proposalId: string;
  readonly decision: "confirm" | "reject";
  readonly confirmedBy: { readonly accountId: string; readonly displayName?: string };
  readonly note?: string;
}

export interface RecordModelCommitInput {
  readonly sourceBranchId: string;
  readonly sourceBranchName: string;
  readonly changeset: Changeset;
  readonly afterModel: ModelState;
  readonly allowInferred: boolean;
}

export interface CoordinationStore {
  read(baseModelId: string): Promise<ModelCoordinationRecord>;
  upsertAssignment(
    baseModelId: string,
    input: UpsertAssignmentInput,
  ): Promise<{ readonly assignment: CoordinationAssignment; readonly overlaps: readonly CoordinationOverlap[] }>;
  releaseAssignment(baseModelId: string, input: ReleaseAssignmentInput): Promise<CoordinationAssignment>;
  recordDependency(baseModelId: string, input: RecordDependencyInput): Promise<CoordinationDependency>;
  removeDependency(baseModelId: string, input: RemoveDependencyInput): Promise<void>;
  acknowledgeNotices(baseModelId: string, input: AcknowledgeNoticesInput): Promise<number>;
  proposeResolution(baseModelId: string, input: ProposeResolutionInput): Promise<CoordinationQuestionProposal>;
  confirmResolution(baseModelId: string, input: ConfirmResolutionInput): Promise<CoordinationQuestionProposal>;
  recordModelCommit(
    baseModelId: string,
    input: RecordModelCommitInput,
  ): Promise<{ readonly notices: readonly CoordinationNotice[]; readonly staleDependencyIds: readonly string[] }>;
}

/** Pure state transition helpers shared by `InMemoryCoordinationStore` and `PgCoordinationStore`. */
export function applyUpsertAssignment(
  record: ModelCoordinationRecord,
  input: UpsertAssignmentInput,
  now: string,
): { readonly next: ModelCoordinationRecord; readonly assignment: CoordinationAssignment; readonly overlaps: readonly CoordinationOverlap[] } {
  const scope = normalizeCoordinationScope(input.scope);
  if (isScopeEmpty(scope)) {
    throw new BranchRefusal("Specify at least one discipline, level, space, element, or zone tag for a work assignment.");
  }
  const ownerKey = coordinationOwnerKey(input.owner);
  let seq = record.nextSeq;
  const assignments = [...record.assignments];
  const notices = [...record.notices];

  const existingIndex = input.assignmentId
    ? assignments.findIndex((a) => a.id === input.assignmentId)
    : -1;
  const existing = existingIndex >= 0 ? assignments[existingIndex] : undefined;
  if (input.assignmentId && !existing) {
    throw new BranchRefusal(`No coordination assignment "${input.assignmentId}" was found.`);
  }
  if (existing && coordinationOwnerKey(existing.owner) !== ownerKey && !input.canManage) {
    throw new BranchRefusal("You can only update your own coordination assignment.");
  }

  const overlaps = findOverlappingAssignments(scope, assignments, {
    ...(existing ? { excludeAssignmentId: existing.id } : {}),
    excludeBranchId: input.branchId,
  });

  // First agent to claim overlapping scope holds lead; later overlapping claimants default to contributor unless they request alternative.
  const hasExistingLead = overlaps.length > 0;
  let role: CoordinationAssignmentRole = input.role ?? (hasExistingLead ? "contributor" : "lead");
  if (hasExistingLead && role === "lead") {
    role = "contributor";
  }
  const status: CoordinationAssignmentStatus = input.status ?? "active";

  let saved: CoordinationAssignment;
  if (existing) {
    saved = {
      ...existing,
      branchId: input.branchId,
      branchName: input.branchName,
      owner: input.owner,
      summary: input.summary,
      scope,
      role,
      status,
      updatedAt: now,
    };
    assignments[existingIndex] = saved;
  } else {
    const id = `asgn-${seq}`;
    saved = {
      id,
      seq,
      branchId: input.branchId,
      branchName: input.branchName,
      owner: input.owner,
      status,
      role,
      summary: input.summary,
      scope,
      claimedAt: now,
      updatedAt: now,
    };
    seq += 1;
    assignments.push(saved);
  }

  // Emit targeted overlap notices ONLY to the branches whose open assignment overlapped (never to unrelated branches).
  if (isAssignmentOpen(status) && overlaps.length > 0) {
    const notifiedBranches = new Set<string>();
    for (const overlap of overlaps) {
      if (notifiedBranches.has(overlap.existingBranchId)) continue;
      notifiedBranches.add(overlap.existingBranchId);
      notices.push({
        id: `ntc-${seq}`,
        seq,
        createdAt: now,
        kind: "assignment_overlap",
        sourceBranchId: input.branchId,
        sourceBranchName: input.branchName,
        targetBranchId: overlap.existingBranchId,
        targetAssignmentId: overlap.existingAssignmentId,
        reason: overlap.reason,
        summary: `${coordinationOwnerLabel(input.owner)} on ${input.branchName} declared overlapping ${role} work: "${input.summary}". ${overlap.reason}`,
      });
      seq += 1;
    }
  }

  const trimmedAssignments = assignments.length > MAX_COORDINATION_ASSIGNMENTS
    ? trimOldClosed(assignments, MAX_COORDINATION_ASSIGNMENTS, (a) => !isAssignmentOpen(a.status))
    : assignments;
  const trimmedNotices = notices.length > MAX_COORDINATION_NOTICES ? notices.slice(-MAX_COORDINATION_NOTICES) : notices;

  return {
    next: { ...record, nextSeq: seq, assignments: trimmedAssignments, notices: trimmedNotices },
    assignment: saved,
    overlaps,
  };
}

export function applyReleaseAssignment(
  record: ModelCoordinationRecord,
  input: ReleaseAssignmentInput,
  now: string,
): { readonly next: ModelCoordinationRecord; readonly assignment: CoordinationAssignment } {
  const index = record.assignments.findIndex((a) => a.id === input.assignmentId);
  const prior = index >= 0 ? record.assignments[index] : undefined;
  if (!prior) throw new BranchRefusal(`No coordination assignment "${input.assignmentId}" was found.`);
  if (coordinationOwnerKey(prior.owner) !== coordinationOwnerKey(input.owner) && !input.canManage) {
    throw new BranchRefusal("You can only release or pause your own coordination assignment.");
  }
  const status = input.status ?? "released";
  const updated: CoordinationAssignment = { ...prior, owner: input.owner, status, updatedAt: now };
  const assignments = [...record.assignments];
  assignments[index] = updated;
  return { next: { ...record, assignments }, assignment: updated };
}

export function applyRecordDependency(
  record: ModelCoordinationRecord,
  input: RecordDependencyInput,
  now: string,
): { readonly next: ModelCoordinationRecord; readonly dependency: CoordinationDependency } {
  let seq = record.nextSeq;
  const dependencies = [...record.dependencies];
  const ownerKey = coordinationOwnerKey(input.owner);

  const existingIndex = input.dependencyId
    ? dependencies.findIndex((d) => d.id === input.dependencyId)
    : -1;
  const existing = existingIndex >= 0 ? dependencies[existingIndex] : undefined;
  if (input.dependencyId && !existing) {
    throw new BranchRefusal(`No coordination dependency "${input.dependencyId}" was found.`);
  }
  if (existing && coordinationOwnerKey(existing.owner) !== ownerKey && !input.canManage) {
    throw new BranchRefusal("You can only update your own coordination dependency.");
  }

  let saved: CoordinationDependency;
  if (existing) {
    // The service captures the accepted values from the caller's current branch.
    if (existing.branchId !== input.branchId) {
      throw new BranchRefusal("Switch to the branch that recorded this dependency before updating it.");
    }
    // Accepted values belong to the item and fields they were read from.
    const { baseline: kept, ...rest } = existing;
    const watched = (t: CoordinationDependency["target"]) => canonicalJson([t.elementId, t.fields ?? []]);
    saved = {
      ...rest,
      ...(kept && watched(existing.target) === watched(input.target) ? { baseline: kept } : {}),
      owner: input.owner,
      ...(input.assignmentId !== undefined ? { assignmentId: input.assignmentId } : {}),
      target: input.target,
      ...(input.dependentElementIds !== undefined ? { dependentElementIds: input.dependentElementIds } : {}),
      assumption: input.assumption,
      ...(input.baseline !== undefined ? { baseline: input.baseline } : {}),
      status: "active",
      updatedAt: now,
    };
    dependencies[existingIndex] = saved;
  } else {
    const id = `dep-${seq}`;
    saved = {
      id,
      seq,
      branchId: input.branchId,
      branchName: input.branchName,
      owner: input.owner,
      ...(input.assignmentId ? { assignmentId: input.assignmentId } : {}),
      source: input.source ?? "declared",
      target: input.target,
      ...(input.dependentElementIds && input.dependentElementIds.length > 0 ? { dependentElementIds: [...new Set(input.dependentElementIds)] } : {}),
      assumption: input.assumption,
      ...(input.baseline !== undefined ? { baseline: input.baseline } : {}),
      status: "active",
      createdAt: now,
      updatedAt: now,
    };
    seq += 1;
    dependencies.push(saved);
  }

  const trimmed = dependencies.length > MAX_COORDINATION_DEPENDENCIES
    ? trimOldClosed(dependencies, MAX_COORDINATION_DEPENDENCIES, (d) => d.status === "resolved")
    : dependencies;

  return { next: { ...record, nextSeq: seq, dependencies: trimmed }, dependency: saved };
}

export function applyRemoveDependency(
  record: ModelCoordinationRecord,
  input: RemoveDependencyInput,
  now: string,
): ModelCoordinationRecord {
  const index = record.dependencies.findIndex((d) => d.id === input.dependencyId);
  const prior = index >= 0 ? record.dependencies[index] : undefined;
  if (!prior) throw new BranchRefusal(`No coordination dependency "${input.dependencyId}" was found.`);
  if (coordinationOwnerKey(prior.owner) !== coordinationOwnerKey(input.owner) && !input.canManage) {
    throw new BranchRefusal("You can only resolve or remove your own coordination dependency.");
  }
  const dependencies = [...record.dependencies];
  dependencies[index] = { ...prior, status: "resolved", updatedAt: now };
  return { ...record, dependencies };
}

export function applyAcknowledgeNotices(
  record: ModelCoordinationRecord,
  input: AcknowledgeNoticesInput,
  now: string,
): { readonly next: ModelCoordinationRecord; readonly cursorSeq: number } {
  const cursors = [...record.cursors];
  const idx = cursors.findIndex((c) => c.principalKey === input.principalKey && c.branchId === input.branchId);
  const previous = (idx >= 0 ? cursors[idx]?.lastSeenSeq : undefined) ?? 0;
  const cursorSeq = Math.max(previous, input.upToSeq);
  const entry = { principalKey: input.principalKey, branchId: input.branchId, lastSeenSeq: cursorSeq, updatedAt: now };
  if (idx >= 0) cursors[idx] = entry;
  else cursors.push(entry);
  return { next: { ...record, cursors }, cursorSeq };
}

export function applyProposeResolution(
  record: ModelCoordinationRecord,
  input: ProposeResolutionInput,
  now: string,
): { readonly next: ModelCoordinationRecord; readonly proposal: CoordinationQuestionProposal } {
  const firstSource = input.sources[0];
  if (!firstSource) {
    throw new BranchRefusal("Cite at least one project document, correspondence, or transcript source when proposing a question resolution.");
  }
  let seq = record.nextSeq;
  const id = `qprop-${seq}`;
  const proposal: CoordinationQuestionProposal = {
    id,
    seq,
    createdAt: now,
    updatedAt: now,
    questionId: input.questionId,
    ...(input.questionNumber ? { questionNumber: input.questionNumber } : {}),
    ...(input.questionBranchId ? { questionBranchId: input.questionBranchId } : {}),
    sourceBranchId: input.sourceBranchId,
    sourceBranchName: input.sourceBranchName,
    proposedBy: input.proposedBy,
    proposedAnswer: input.proposedAnswer,
    sources: input.sources,
    status: "pending_confirmation",
  };
  seq += 1;
  const proposals = [...record.proposals, proposal];
  const notices = [...record.notices];
  // Only emit a notice if there is at least one non-restricted source OR scoped to the source branch so restricted citations never leak.
  const allRestricted = input.sources.every((s) => s.restricted === true);
  if (!allRestricted) {
    notices.push({
      id: `ntc-${seq}`,
      seq,
      createdAt: now,
      kind: "question_proposed",
      sourceBranchId: input.sourceBranchId,
      sourceBranchName: input.sourceBranchName,
      ...(input.questionBranchId ? { targetBranchId: input.questionBranchId } : {}),
      questionProposalId: id,
      summary: `Proposed resolution for ${input.questionNumber ?? input.questionId} pending confirmation (citing ${firstSource.title}).`,
    });
    seq += 1;
  }

  const trimmedProposals = proposals.length > MAX_COORDINATION_PROPOSALS
    ? trimOldClosed(proposals, MAX_COORDINATION_PROPOSALS, (p) => p.status !== "pending_confirmation")
    : proposals;
  const trimmedNotices = notices.length > MAX_COORDINATION_NOTICES ? notices.slice(-MAX_COORDINATION_NOTICES) : notices;

  return {
    next: { ...record, nextSeq: seq, proposals: trimmedProposals, notices: trimmedNotices },
    proposal,
  };
}

export function applyConfirmResolution(
  record: ModelCoordinationRecord,
  input: ConfirmResolutionInput,
  now: string,
): { readonly next: ModelCoordinationRecord; readonly proposal: CoordinationQuestionProposal } {
  const index = record.proposals.findIndex((p) => p.id === input.proposalId);
  const prior = index >= 0 ? record.proposals[index] : undefined;
  if (!prior) throw new BranchRefusal(`No question resolution proposal "${input.proposalId}" was found.`);
  if (prior.status !== "pending_confirmation") {
    throw new BranchRefusal(`Question resolution proposal "${input.proposalId}" was already ${prior.status}.`);
  }
  let seq = record.nextSeq;
  const status = input.decision === "confirm" ? "confirmed" : "rejected";
  const updated: CoordinationQuestionProposal = {
    ...prior,
    status,
    updatedAt: now,
    confirmedBy: {
      accountId: input.confirmedBy.accountId,
      ...(input.confirmedBy.displayName ? { displayName: input.confirmedBy.displayName } : {}),
      at: now,
      ...(input.note ? { note: input.note } : {}),
    },
  };
  const proposals = [...record.proposals];
  proposals[index] = updated;
  const notices = [...record.notices];
  if (status === "confirmed") {
    const allRestricted = prior.sources.every((s) => s.restricted === true);
    if (!allRestricted) {
      notices.push({
        id: `ntc-${seq}`,
        seq,
        createdAt: now,
        kind: "question_decided",
        sourceBranchId: prior.sourceBranchId,
        sourceBranchName: prior.sourceBranchName,
        questionProposalId: prior.id,
        summary: `Project decision confirmed for ${prior.questionNumber ?? prior.questionId}: ${prior.proposedAnswer}`,
      });
      seq += 1;
    }
  }
  const trimmedNotices = notices.length > MAX_COORDINATION_NOTICES ? notices.slice(-MAX_COORDINATION_NOTICES) : notices;
  return { next: { ...record, nextSeq: seq, proposals, notices: trimmedNotices }, proposal: updated };
}

export function applyRecordModelCommit(
  record: ModelCoordinationRecord,
  input: RecordModelCommitInput,
  now: string,
): { readonly next: ModelCoordinationRecord; readonly notices: readonly CoordinationNotice[]; readonly staleDependencyIds: readonly string[] } {
  const changedIds = input.changeset.elements.map((e) => e.id);
  const removedIds = input.changeset.removedIds ?? [];
  const detected = detectCoordinationImpacts({
    record,
    sourceBranchId: input.sourceBranchId,
    sourceBranchName: input.sourceBranchName,
    sourceRevision: input.changeset.revision,
    ...(input.changeset.before ? { beforeElements: input.changeset.before } : {}),
    ...(input.changeset.removedConnections ? { removedConnections: input.changeset.removedConnections } : {}),
    afterModel: input.afterModel,
    changedIds,
    removedIds,
    allowInferred: input.allowInferred,
    now,
  });
  if (detected.notices.length === 0 && detected.staleDependencyIds.length === 0) {
    return { next: record, notices: [], staleDependencyIds: [] };
  }
  let seq = record.nextSeq;
  const createdNotices: CoordinationNotice[] = detected.notices.map((n) => {
    const notice: CoordinationNotice = { ...n, id: `ntc-${seq}`, seq };
    seq += 1;
    return notice;
  });
  const staleSet = new Set(detected.staleDependencyIds);
  // `updatedAt` stays the owner's own: moving it would tell a reader that a branch they can't see changed.
  const dependencies = staleSet.size > 0
    ? record.dependencies.map((d) => (staleSet.has(d.id) && d.status === "active" ? { ...d, status: "stale" as const } : d))
    : record.dependencies;
  const combinedNotices = [...record.notices, ...createdNotices];
  const trimmedNotices = combinedNotices.length > MAX_COORDINATION_NOTICES ? combinedNotices.slice(-MAX_COORDINATION_NOTICES) : combinedNotices;
  return {
    next: { ...record, nextSeq: seq, dependencies, notices: trimmedNotices },
    notices: createdNotices,
    staleDependencyIds: detected.staleDependencyIds,
  };
}

function trimOldClosed<T>(items: readonly T[], limit: number, isClosed: (item: T) => boolean): T[] {
  if (items.length <= limit) return [...items];
  const out = [...items];
  let excess = out.length - limit;
  const filtered: T[] = [];
  for (const item of out) {
    if (excess > 0 && isClosed(item)) {
      excess -= 1;
      continue;
    }
    filtered.push(item);
  }
  return filtered.length > limit ? filtered.slice(-limit) : filtered;
}

export type InMemoryCoordinationSnapshot = Readonly<Record<string, ModelCoordinationRecord>>;

/**
 * In-memory coordination store for local devserver, Showcase, single-machine
 * hosts (persisted via `snapshot()`), and unit/integration tests.
 */
export class InMemoryCoordinationStore implements CoordinationStore {
  private readonly records = new Map<string, ModelCoordinationRecord>();
  private readonly listeners = new Set<() => void>();

  constructor(
    private readonly now: () => string = () => new Date().toISOString(),
    restored?: InMemoryCoordinationSnapshot,
  ) {
    if (restored) {
      for (const [modelId, rec] of Object.entries(restored)) {
        this.records.set(modelId, rec);
      }
    }
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private changed(): void {
    for (const listener of this.listeners) listener();
  }

  snapshot(): InMemoryCoordinationSnapshot {
    return Object.fromEntries(this.records);
  }

  private getOrEmpty(baseModelId: string): ModelCoordinationRecord {
    return this.records.get(baseModelId) ?? emptyCoordinationRecord();
  }

  async read(baseModelId: string): Promise<ModelCoordinationRecord> {
    return this.getOrEmpty(baseModelId);
  }

  async upsertAssignment(baseModelId: string, input: UpsertAssignmentInput) {
    const res = applyUpsertAssignment(this.getOrEmpty(baseModelId), input, this.now());
    this.records.set(baseModelId, res.next);
    this.changed();
    return { assignment: res.assignment, overlaps: res.overlaps };
  }

  async releaseAssignment(baseModelId: string, input: ReleaseAssignmentInput) {
    const res = applyReleaseAssignment(this.getOrEmpty(baseModelId), input, this.now());
    this.records.set(baseModelId, res.next);
    this.changed();
    return res.assignment;
  }

  async recordDependency(baseModelId: string, input: RecordDependencyInput) {
    const res = applyRecordDependency(this.getOrEmpty(baseModelId), input, this.now());
    this.records.set(baseModelId, res.next);
    this.changed();
    return res.dependency;
  }

  async removeDependency(baseModelId: string, input: RemoveDependencyInput) {
    const next = applyRemoveDependency(this.getOrEmpty(baseModelId), input, this.now());
    this.records.set(baseModelId, next);
    this.changed();
  }

  async acknowledgeNotices(baseModelId: string, input: AcknowledgeNoticesInput) {
    const res = applyAcknowledgeNotices(this.getOrEmpty(baseModelId), input, this.now());
    this.records.set(baseModelId, res.next);
    this.changed();
    return res.cursorSeq;
  }

  async proposeResolution(baseModelId: string, input: ProposeResolutionInput) {
    const res = applyProposeResolution(this.getOrEmpty(baseModelId), input, this.now());
    this.records.set(baseModelId, res.next);
    this.changed();
    return res.proposal;
  }

  async confirmResolution(baseModelId: string, input: ConfirmResolutionInput) {
    const res = applyConfirmResolution(this.getOrEmpty(baseModelId), input, this.now());
    this.records.set(baseModelId, res.next);
    this.changed();
    return res.proposal;
  }

  async recordModelCommit(baseModelId: string, input: RecordModelCommitInput) {
    const res = applyRecordModelCommit(this.getOrEmpty(baseModelId), input, this.now());
    if (res.next !== this.getOrEmpty(baseModelId)) {
      this.records.set(baseModelId, res.next);
      this.changed();
    }
    return { notices: res.notices, staleDependencyIds: res.staleDependencyIds };
  }
}
