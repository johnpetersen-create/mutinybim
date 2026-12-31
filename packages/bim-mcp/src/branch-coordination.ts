// SPDX-License-Identifier: Apache-2.0
/**
 * MCP surfacing helpers for cross-branch agent coordination (#2793).
 *
 * Surfaces coordination context automatically through the existing core tools
 * (`bim_model_summary`, `bim_run_script`, `bim_apply_output`) without adding
 * any new MCP tools (strict <= 10 core tool budget).
 */
import {
  coordinationOwnerLabel,
  detectCoordinationImpacts,
  elementLevel,
  findOverlappingAssignments,
  MAIN_LINE_ID,
  normalizeCoordinationScope,
  readTrackedElementField,
  type CoordinationNotice,
  type CoordinationOverlap,
  type CoordinationPolicy,
  type CoordinationScope,
  type ModelCoordinationRecord,
  type ModelState,
} from "@permitzip/bim-kernel";
import type { ScriptCoordinationAction, SliceCoordination } from "@permitzip/bim-script";
import type { AgentSession } from "@permitzip/bim-sync";
import { pinApplyLines } from "./scripts/apply-ledger";

function coordinationSupported(session: AgentSession): boolean {
  return session.coordinationAvailable();
}

/** Reads the coordination board without changing it. Null means the host has none. A failed read throws, so no caller mistakes it for an empty board. */
export async function readCoordinationForSession(
  session: AgentSession,
  opts: { readonly sinceSeq?: number; readonly unreadOnly?: boolean; readonly includeClosed?: boolean } = {},
): Promise<SliceCoordination | null> {
  if (!coordinationSupported(session)) return null;
  const reply = await session.request({
    type: "coordination_read",
    ...(opts.sinceSeq !== undefined ? { sinceSeq: opts.sinceSeq } : {}),
    ...(opts.unreadOnly !== undefined ? { unreadOnly: opts.unreadOnly } : {}),
    ...(opts.includeClosed !== undefined ? { includeClosed: opts.includeClosed } : {}),
  });
  if (reply.type !== "coordination_state") throw new Error("The coordination board could not be read.");
  return {
    policy: reply.policy,
    cursorSeq: reply.cursorSeq,
    latestSeq: reply.latestSeq,
    assignments: reply.assignments,
    dependencies: reply.dependencies,
    notices: reply.notices,
    proposals: reply.proposals,
    decisions: reply.decisions,
  };
}

/** Compact coordination block for `bim_model_summary`. Returns undefined when nothing active exists (zero noise). */
export function summaryCoordinationBlock(state: SliceCoordination): Record<string, unknown> | undefined {
  const unread = state.notices.filter((n) => n.seq > state.cursorSeq);
  const staleDeps = state.dependencies.filter((d) => d.status === "stale" || d.unchecked);
  if (
    state.assignments.length === 0 &&
    unread.length === 0 &&
    state.proposals.length === 0 &&
    state.decisions.length === 0 &&
    staleDeps.length === 0
  ) {
    return undefined;
  }
  return {
    policy: state.policy,
    cursor_seq: state.cursorSeq,
    latest_seq: state.latestSeq,
    ...(state.assignments.length > 0
      ? {
          assignments: state.assignments.slice(0, 15).map((a) => ({
            id: a.id,
            branch: a.branchName,
            owner: coordinationOwnerLabel(a.owner),
            role: a.role,
            status: a.status,
            summary: a.summary,
            scope: a.scope,
          })),
          ...(state.assignments.length > 15 ? { more_assignments: state.assignments.length - 15 } : {}),
        }
      : {}),
    ...(unread.length > 0
      ? {
          unread_notices_count: unread.length,
          unread_notices: unread.slice(-10).map(compactNotice),
        }
      : {}),
    ...(staleDeps.length > 0
      ? {
          stale_dependencies: staleDeps.slice(0, 10).map((d) => ({
            id: d.id,
            branch: d.branchName,
            element_id: d.target.elementId,
            assumption: d.assumption,
            ...(d.differences ? { differences: d.differences } : {}),
            ...(d.unchecked ? { unchecked: true } : {}),
          })),
        }
      : {}),
    ...(state.proposals.length > 0
      ? {
          pending_question_proposals: state.proposals.slice(0, 10).map((p) => ({
            id: p.id,
            question_id: p.questionId,
            ...(p.questionNumber ? { question_number: p.questionNumber } : {}),
            branch: p.sourceBranchName,
            proposed_answer: p.proposedAnswer,
            sources: p.sources.map((s) => ({ kind: s.kind, title: s.title, reference: s.reference })),
          })),
        }
      : {}),
    ...(state.decisions.length > 0
      ? {
          confirmed_decisions: state.decisions.slice(-10).map((d) => ({
            id: d.id,
            question_id: d.questionId,
            ...(d.questionNumber ? { question_number: d.questionNumber } : {}),
            answer: d.proposedAnswer,
            confirmed_by: d.confirmedBy?.displayName ?? d.confirmedBy?.accountId,
          })),
        }
      : {}),
    read_more: "In a script: reads { coordination: true }, branches.coordination(ctx), branches.claimWork, branches.dependOn, branches.acknowledgeNotices, branches.proposeQuestionResolution.",
  };
}

function compactNotice(n: CoordinationNotice) {
  return {
    id: n.id,
    seq: n.seq,
    kind: n.kind,
    from_branch: n.sourceBranchName,
    ...(n.sourceRevision !== undefined ? { from_revision: n.sourceRevision } : {}),
    ...(n.elementId ? { element_id: n.elementId } : {}),
    ...(n.elementMark ? { element_mark: n.elementMark } : {}),
    ...(n.inferred !== undefined ? { inferred: n.inferred } : {}),
    ...(n.changes && n.changes.length > 0 ? { changes: n.changes } : {}),
    ...(n.assumption ? { assumption: n.assumption } : {}),
    summary: n.summary,
  };
}

function compactOverlap(o: CoordinationOverlap) {
  return {
    assignment_id: o.existingAssignmentId,
    branch: o.existingBranchName,
    owner: coordinationOwnerLabel(o.existingOwner),
    role: o.existingRole,
    summary: o.existingSummary,
    overlapping: o.overlapping,
    reason: o.reason,
  };
}

function asRecordView(state: SliceCoordination): ModelCoordinationRecord {
  return {
    version: 1,
    nextSeq: state.latestSeq + 1,
    assignments: state.assignments,
    dependencies: state.dependencies,
    notices: state.notices,
    proposals: [...state.proposals, ...state.decisions],
    cursors: [],
  };
}

function scopeOfEditedElements(head: ModelState, after: ModelState, touchedIds: readonly string[]): CoordinationScope {
  const disciplines = new Set<string>();
  const levelIds = new Set<string>();
  const spaceIds = new Set<string>();
  const elementIds: string[] = [];
  for (const id of touchedIds) {
    elementIds.push(id);
    const el = after.elements[id] ?? head.elements[id];
    if (!el) continue;
    const lvl = elementLevel(after.elements, el)?.id ?? elementLevel(head.elements, el)?.id ?? el.partition?.level;
    if (lvl) levelIds.add(lvl);
    const rawDisc = readTrackedElementField(el, "discipline");
    const disc = typeof rawDisc === "string" ? rawDisc : el.partition?.discipline;
    if (disc) disciplines.add(disc);
    const rawSpaceId = readTrackedElementField(el, "spaceId");
    if (typeof rawSpaceId === "string" && rawSpaceId) spaceIds.add(rawSpaceId);
  }
  return normalizeCoordinationScope({
    ...(disciplines.size > 0 ? { disciplines: [...disciplines] } : {}),
    ...(levelIds.size > 0 ? { levelIds: [...levelIds] } : {}),
    ...(spaceIds.size > 0 ? { spaceIds: [...spaceIds] } : {}),
    ...(elementIds.length > 0 ? { elementIds: elementIds.slice(0, 200) } : {}),
  });
}

/**
 * Read-only coordination preview for model edits (`bim_run_script`):
 * identifies overlapping assignments on other branches, deterministic impacts on
 * recorded dependencies and connected/hosted disciplines, and unread notices.
 */
export function previewCoordinationForEdits(
  state: SliceCoordination | null,
  currentBranch: { readonly id: string; readonly name: string },
  head: ModelState,
  after: ModelState,
  changedIds: readonly string[],
): Record<string, unknown> | undefined {
  if (!state) return undefined;
  const unread = state.notices.filter((n) => n.seq > state.cursorSeq);
  const removedIds = changedIds.filter((id) => head.elements[id] && !after.elements[id]);
  const modifiedIds = changedIds.filter((id) => Boolean(after.elements[id]));
  const candidateScope = scopeOfEditedElements(head, after, changedIds);
  const overlaps = changedIds.length > 0
    ? findOverlappingAssignments(candidateScope, state.assignments, { excludeBranchId: currentBranch.id })
    : [];
  const impacts = changedIds.length > 0
    ? detectCoordinationImpacts({
        record: asRecordView(state),
        sourceBranchId: currentBranch.id,
        sourceBranchName: currentBranch.name,
        beforeModel: head,
        afterModel: after,
        changedIds: modifiedIds,
        removedIds,
        allowInferred: state.policy.allowInferredNotices,
        now: new Date().toISOString(),
      })
    : { notices: [], staleDependencyIds: [] };

  const changed = changedAssumptions(state, currentBranch.id);
  if (!changed.length && !overlaps.length && !impacts.notices.length && !unread.length) return undefined;
  return {
    ...(changed.length ? { changed_assumptions: changed } : {}),
    ...(overlaps.length > 0 ? { overlapping_assignments: overlaps.slice(0, 10).map(compactOverlap) } : {}),
    ...(impacts.notices.length > 0
      ? {
          affected_dependents: impacts.notices.slice(0, 15).map((n) => ({
            kind: n.kind,
            target_branch_id: n.targetBranchId,
            ...(n.elementId ? { element_id: n.elementId } : {}),
            ...(n.elementMark ? { element_mark: n.elementMark } : {}),
            inferred: Boolean(n.inferred),
            ...(n.changes ? { changes: n.changes } : {}),
            ...(n.assumption ? { assumption: n.assumption } : {}),
            summary: n.summary,
          })),
        }
      : {}),
    ...(unread.length > 0 ? { unread_notices: unread.slice(-10).map(compactNotice) } : {}),
  };
}

/** Read-only preview for standalone `ScriptCoordinationAction` items. */
export function previewCoordinationActions(
  state: SliceCoordination | null,
  currentBranchId: string,
  actions: readonly ScriptCoordinationAction[],
): Record<string, unknown> {
  const claims = actions.filter((a): a is Extract<ScriptCoordinationAction, { action: "claim_work" }> => a.action === "claim_work");
  const overlaps: ReturnType<typeof compactOverlap>[] = [];
  if (state) {
    for (const c of claims) {
      for (const hit of findOverlappingAssignments(c.scope, state.assignments, { excludeBranchId: currentBranchId, ...(c.assignmentId ? { excludeAssignmentId: c.assignmentId } : {}) })) {
        overlaps.push(compactOverlap(hit));
      }
    }
  }
  return {
    action_count: actions.length,
    actions: actions.map((a) => ({
      action: a.action,
      ...("summary" in a ? { summary: a.summary } : {}),
      ...("scope" in a ? { scope: a.scope } : {}),
      ...("elementId" in a ? { element_id: a.elementId } : {}),
      ...("assumption" in a ? { assumption: a.assumption } : {}),
      ...("questionId" in a ? { question_id: a.questionId } : {}),
      ...("proposalId" in a ? { proposal_id: a.proposalId, decision: a.decision } : {}),
      ...("upToSeq" in a ? { up_to_seq: a.upToSeq } : {}),
    })),
    ...(overlaps.length > 0 ? { overlapping_assignments: overlaps, role_note: "Existing lead assignment detected on overlapping scope; new claim will coordinate as contributor/alternative." } : {}),
    ...(state ? { policy: state.policy } : {}),
  };
}

/** Evaluates whether a set of coordination actions can run automatically under Main's coordination policy or requires human confirmation. */
export function evaluateCoordinationApproval(
  actions: readonly ScriptCoordinationAction[],
  policy: CoordinationPolicy,
): {
  readonly confirmsQuestionDecision: boolean;
  readonly requiresApproval: boolean;
  readonly reasons: readonly string[];
} {
  const reasons: string[] = [];
  let confirmsQuestionDecision = false;
  for (const a of actions) {
    if (a.action === "confirm_question_resolution") {
      confirmsQuestionDecision = true;
      reasons.push("Confirming or rejecting a proposed question resolution into a project decision always requires a person's confirmation.");
    } else if ((a.action === "claim_work" || a.action === "release_work") && policy.assignments === "require_approval") {
      reasons.push("Project coordination policy requires approval for work assignments.");
    } else if ((a.action === "record_dependency" || a.action === "remove_dependency") && policy.dependencies === "require_approval") {
      reasons.push("Project coordination policy requires approval for dependency updates.");
    } else if (a.action === "propose_question_resolution" && policy.questionProposals === "require_approval") {
      reasons.push("Project coordination policy requires approval for question resolution proposals.");
    }
  }
  const unique = [...new Set(reasons)];
  return {
    confirmsQuestionDecision,
    requiresApproval: confirmsQuestionDecision || unique.length > 0,
    reasons: unique,
  };
}

export interface ExecutedCoordinationResult {
  readonly ok: true;
  readonly results: readonly Record<string, unknown>[];
}

export interface RefusedCoordinationResult {
  readonly ok: false;
  readonly message: string;
}

/** Executes `ScriptCoordinationAction` items against the model server's `BranchService`. */
export async function executeCoordinationActions(
  session: AgentSession,
  actions: readonly ScriptCoordinationAction[],
  options: { readonly humanConfirmed?: boolean } = {},
): Promise<ExecutedCoordinationResult | RefusedCoordinationResult> {
  if (!coordinationSupported(session)) {
    return { ok: false, message: "Cross-branch coordination isn't available on this model server yet." };
  }
  const results: Record<string, unknown>[] = [];
  for (const act of actions) {
    let reply;
    switch (act.action) {
      case "claim_work":
        reply = await session.request({
          type: "coordination_upsert_assignment",
          ...(act.assignmentId ? { assignmentId: act.assignmentId } : {}),
          summary: act.summary,
          scope: act.scope,
          ...(act.role ? { role: act.role } : {}),
          ...(act.status ? { status: act.status } : {}),
        });
        if (reply.type === "request_refused") return { ok: false, message: reply.reason };
        if (reply.type !== "coordination_assignment_saved") return { ok: false, message: "Unexpected response saving work assignment." };
        results.push({
          action: act.action,
          assignment: reply.assignment,
          ...(reply.overlaps.length > 0 ? { overlaps: reply.overlaps.map(compactOverlap) } : {}),
        });
        break;
      case "release_work":
        reply = await session.request({
          type: "coordination_release_assignment",
          assignmentId: act.assignmentId,
          ...(act.status ? { status: act.status } : {}),
        });
        if (reply.type === "request_refused") return { ok: false, message: reply.reason };
        if (reply.type !== "coordination_assignment_saved") return { ok: false, message: "Unexpected response releasing work assignment." };
        results.push({ action: act.action, assignment: reply.assignment });
        break;
      case "record_dependency":
        reply = await session.request({
          type: "coordination_record_dependency",
          ...(act.dependencyId ? { dependencyId: act.dependencyId } : {}),
          ...(act.assignmentId ? { assignmentId: act.assignmentId } : {}),
          elementId: act.elementId,
          ...(act.fields ? { fields: [...act.fields] } : {}),
          ...(act.sourceBranchId ? { sourceBranchId: act.sourceBranchId } : {}),
          ...(act.dependentElementIds ? { dependentElementIds: [...act.dependentElementIds] } : {}),
          assumption: act.assumption,
        });
        if (reply.type === "request_refused") return { ok: false, message: reply.reason };
        if (reply.type !== "coordination_dependency_saved") return { ok: false, message: "Unexpected response recording dependency." };
        // The answer now shows these branches' values, so a repeat of it needs them readable.
        pinApplyLines((reply.dependency.differences ?? []).map(d => d.sourceBranchId));
        results.push({ action: act.action, dependency: reply.dependency });
        break;
      case "remove_dependency":
        reply = await session.request({ type: "coordination_remove_dependency", dependencyId: act.dependencyId });
        if (reply.type === "request_refused") return { ok: false, message: reply.reason };
        results.push({ action: act.action, dependency_id: act.dependencyId, status: "resolved" });
        break;
      case "acknowledge_notices":
        reply = await session.request({
          type: "coordination_ack_notices",
          upToSeq: act.upToSeq,
          ...(act.branchId ? { branchId: act.branchId } : {}),
        });
        if (reply.type === "request_refused") return { ok: false, message: reply.reason };
        results.push({ action: act.action, cursor_seq: reply.type === "coordination_ok" ? reply.cursorSeq ?? act.upToSeq : act.upToSeq });
        break;
      case "propose_question_resolution":
        reply = await session.request({
          type: "coordination_propose_resolution",
          questionId: act.questionId,
          ...(act.questionNumber ? { questionNumber: act.questionNumber } : {}),
          ...(act.questionBranchId ? { questionBranchId: act.questionBranchId } : {}),
          proposedAnswer: act.proposedAnswer,
          sources: [...act.sources],
        });
        if (reply.type === "request_refused") return { ok: false, message: reply.reason };
        if (reply.type !== "coordination_proposal_saved") return { ok: false, message: "Unexpected response saving question resolution proposal." };
        results.push({ action: act.action, proposal: reply.proposal });
        break;
      case "confirm_question_resolution":
        reply = await session.request({
          type: "coordination_confirm_resolution",
          proposalId: act.proposalId,
          decision: act.decision,
          ...(act.note ? { note: act.note } : {}),
          ...(options.humanConfirmed ? { humanConfirmed: true as const } : {}),
        });
        if (reply.type === "request_refused") return { ok: false, message: reply.reason };
        if (reply.type !== "coordination_proposal_saved") return { ok: false, message: "Unexpected response confirming question resolution." };
        results.push({ action: act.action, proposal: reply.proposal });
        break;
    }
  }
  return { ok: true, results };
}

/** The current branch's evidence only. Unrelated notices and acknowledgments never invalidate an edit. */
export function branchDependencies(state: SliceCoordination | null | undefined, branchId: string) {
  return state?.dependencies.filter(d => d.branchId === branchId && d.status !== "resolved")
    .map(({ id, assumption, target, baseline, differences, status, unchecked }) =>
      ({ id, assumption, target, baseline, differences, status, unchecked })) ?? [];
}

export function changedAssumptions(state: SliceCoordination | null | undefined, branchId: string) {
  const result: Record<string, unknown>[] = [];
  for (const d of branchDependencies(state, branchId)) {
    if (d.status !== "stale" && !d.unchecked) continue;
    const detail = {
      dependency_id: d.id, element_id: d.target.elementId, assumption: d.assumption,
      ...(d.unchecked ? { unchecked: true } : {}),
    };
    if (!d.differences?.length) result.push(detail);
    for (const source of d.differences ?? []) {
      result.push({ ...detail, source_branch: source.sourceBranchName, changes: source.changes });
    }
  }
  return result;
}

export function currentBranchOfSession(session: AgentSession): { readonly id: string; readonly name: string } {
  const b = session.branch?.() ?? null;
  return b ? { id: b.branchId, name: b.name } : { id: MAIN_LINE_ID, name: "Main" };
}
