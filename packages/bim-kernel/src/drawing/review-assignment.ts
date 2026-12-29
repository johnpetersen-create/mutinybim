// SPDX-License-Identifier: Apache-2.0
import type { AuthorRef } from "../authorship/types";
import { CONTENT_DIGEST_RE } from "../graph/document-evidence";
import type { DeliverableApprovalBinding, DeliverableArtifact, DeliverableMatrix, DeliverableScope } from "./deliverable-matrix";

/** One named person asked to review one declared deliverable. */
export interface ReviewAssignment {
  readonly id: string;
  readonly scope: DeliverableScope;
  readonly reviewerOrganizationId: string;
  readonly reviewerRole: string;
  /** A person, by the provider's stable account id. A display name alone is not enough. */
  readonly reviewer: AuthorRef;
  /** YYYY-MM-DD. */
  readonly assignedOn: string;
}

/** One revision of the file reaching the reviewer. */
export interface ReviewArrival {
  readonly id: string;
  readonly assignmentId: string;
  readonly artifact: DeliverableArtifact;
  /** YYYY-MM-DD. */
  readonly arrivedOn: string;
}

export type ReviewChoice = "accepted" | "changes-requested" | "declined";

/** A dated answer to one arrival. */
export interface ReviewResponse {
  readonly id: string;
  readonly assignmentId: string;
  readonly arrivalId: string;
  readonly responder: AuthorRef;
  /** YYYY-MM-DD. */
  readonly decidedOn: string;
  readonly choice: ReviewChoice;
  /** Names a delegation. The answer counts only when the host's own approval records confirm it. */
  readonly delegationRef?: string;
}

export interface ReviewAssignmentEvidence {
  readonly arrivals?: readonly ReviewArrival[];
  readonly responses?: readonly ReviewResponse[];
}

/** Why an arrival or answer is listed but does not set the current state. */
export type ReviewHistoryReason =
  | "earlier-revision" | "before-assignment" | "before-arrival" | "later-answer" | "same-day-answer" | "repeat-delivery"
  | "not-the-reviewer" | "delegate-not-checked" | "delegate-not-confirmed";

export type ReviewHistoryEntry =
  | { readonly kind: "arrival"; readonly arrival: ReviewArrival; readonly reason: ReviewHistoryReason }
  | { readonly kind: "response"; readonly response: ReviewResponse; readonly artifact: DeliverableArtifact; readonly reason: ReviewHistoryReason };

/** The host confirms one delegate's exact answer to one delivery of the current file. */
export interface ReviewDelegationBinding extends DeliverableApprovalBinding {
  readonly assignmentId: string;
  readonly arrivalId: string;
  readonly responseId: string;
  readonly choice: ReviewChoice;
  readonly reviewer: AuthorRef;
  readonly delegate: AuthorRef;
  readonly delegationRef: string;
  /** YYYY-MM-DD, the day the delegate answered. */
  readonly decidedOn: string;
}

/** The host's own approval record for a binding. It must repeat the binding exactly. */
export interface VerifiedReviewDelegation extends ReviewDelegationBinding {
  readonly approvalRef: string;
}

/**
 * A trusted host looks up its own approval records and returns the one that lets this delegate answer, or null.
 * A script or a JSON input cannot provide this authority.
 */
export type ReviewDelegationLookup = (binding: ReviewDelegationBinding) => VerifiedReviewDelegation | null;

/** A delegate's answer that the host confirmed, with the host's approval record. */
export interface ConfirmedReviewDelegation {
  readonly responseId: string;
  readonly delegationRef: string;
  readonly approvalRef: string;
}

export type ReviewAssignmentState =
  | "not-required" | "awaiting-file" | "awaiting-response" | "accepted" | "changes-requested" | "declined" | "unresolved";

export interface ReviewAssignmentRow {
  readonly assignment: ReviewAssignment;
  /** The file the matrix holds now, or null when it is missing or waived. */
  readonly artifact: DeliverableArtifact | null;
  readonly state: ReviewAssignmentState;
  /** The latest arrival of the current file. */
  readonly arrival: ReviewArrival | null;
  /** The answer that sets the state, or null. */
  readonly response: ReviewResponse | null;
  /** Different answers given on the same latest day. The state is "unresolved" and none is picked. */
  readonly conflicting: readonly ReviewResponse[];
  /** The delegates' answers among `response` and `conflicting` that the host confirmed. */
  readonly delegated: readonly ConfirmedReviewDelegation[];
  /** Everything else, newest first. */
  readonly history: readonly ReviewHistoryEntry[];
}

export interface ReviewAssignmentsReport {
  readonly modelId: string;
  readonly modelRevision: number;
  readonly rows: readonly ReviewAssignmentRow[];
  readonly counts: Readonly<Record<ReviewAssignmentState, number>>;
  /** True when a host looked up its own approval records. Without one, delegates read "delegate-not-checked". */
  readonly delegationsChecked: boolean;
}

const states = ["not-required", "awaiting-file", "awaiting-response", "accepted", "changes-requested", "declined", "unresolved"] as const;
const choices: readonly string[] = ["accepted", "changes-requested", "declined"];
const dayFormat = /^\d{4}-\d{2}-\d{2}$/;
const scopeKey = ({ phase, discipline, deliverable }: DeliverableScope) => JSON.stringify([phase, discipline, deliverable]);
const samePerson = (a: AuthorRef, b: AuthorRef) => a.kind === "person" && b.kind === "person" && a.provider === b.provider && a.subject === b.subject;
const sameArtifact = (a: DeliverableArtifact, b: DeliverableArtifact | null) =>
  b !== null && a.sourceId === b.sourceId && a.revision === b.revision && a.digest === b.digest;
const byText = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;

function named(value: unknown, what: string): asserts value is string {
  if (typeof value !== "string" || !value || value.length > 240 || value !== value.trim() || /\p{Cc}/u.test(value)) {
    throw new Error(`Name ${what} in the review assignments.`);
  }
}

function day(value: unknown, what: string): void {
  const parsed = typeof value === "string" && dayFormat.test(value) ? new Date(`${value}T00:00:00.000Z`) : null;
  if (!parsed || !Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    throw new Error(`Use a real YYYY-MM-DD date for ${what}.`);
  }
}

function person(value: AuthorRef, what: string): void {
  if (value?.kind !== "person") throw new Error(`Name a person as ${what}. An agent or a group cannot stand in for one.`);
  named(value.provider, "the person's account provider");
  named(value.subject, "the person's stable account id");
}

function pinned(artifact: DeliverableArtifact): void {
  named(artifact?.sourceId, "the file that arrived");
  named(artifact.revision, "the revision that arrived");
  if (typeof artifact.digest !== "string" || !CONTENT_DIGEST_RE.test(artifact.digest)) {
    throw new Error("Pin the file that arrived with a complete sha256, sha384 or sha512 digest.");
  }
}

function confirmDelegation(record: VerifiedReviewDelegation, binding: ReviewDelegationBinding): void {
  const exact = typeof record === "object" && record !== null && record.modelId === binding.modelId &&
    record.templateDigest === binding.templateDigest && record.assignmentId === binding.assignmentId &&
    record.arrivalId === binding.arrivalId && record.responseId === binding.responseId && record.choice === binding.choice &&
    scopeKey(record.scope ?? {} as DeliverableScope) === scopeKey(binding.scope) &&
    samePerson(record.reviewer ?? {} as AuthorRef, binding.reviewer) && samePerson(record.delegate ?? {} as AuthorRef, binding.delegate) &&
    record.delegationRef === binding.delegationRef && sameArtifact(record.artifact ?? {} as DeliverableArtifact, binding.artifact) &&
    record.decidedOn === binding.decidedOn;
  if (!exact) throw new Error(`The host's approval record for answer ${binding.responseId} does not match the submitted review.`);
  named(record.approvalRef, "the host's approval record");
}

/**
 * Who reviews each declared deliverable, when each revision reached them and what they answered.
 * A new revision keeps the reviewer and moves the old answer to history. Two different answers on
 * the same day stay unresolved. Read only: it sends nothing and grants nothing. A delegate's answer
 * counts only when a trusted host passes `verifiedDelegation` and its own record confirms that answer.
 */
export function buildReviewAssignments(matrix: DeliverableMatrix, assignments: readonly ReviewAssignment[],
  evidence: ReviewAssignmentEvidence = {}, verifiedDelegation?: ReviewDelegationLookup): ReviewAssignmentsReport {
  const arrivalsIn = evidence.arrivals ?? [], responsesIn = evidence.responses ?? [];
  if (!assignments.length || assignments.length > 1_000 || arrivalsIn.length + responsesIn.length > 10_000) {
    throw new Error("Give one to 1,000 assignments and up to 10,000 arrivals and answers at a time.");
  }
  const matrixRows = new Map(matrix.rows.map((row) => [scopeKey(row), row]));
  const declared = new Map<string, DeliverableMatrix["rows"][number]>();
  const assigned: { readonly assignment: ReviewAssignment; readonly matrixRow: DeliverableMatrix["rows"][number] }[] = [];
  for (const assignment of assignments) {
    named(assignment.id, "each assignment");
    named(assignment.reviewerOrganizationId, "the reviewing organisation");
    named(assignment.reviewerRole, "the reviewer's role");
    person(assignment.reviewer, "the reviewer");
    day(assignment.assignedOn, `assignment ${assignment.id}`);
    const matrixRow = matrixRows.get(scopeKey(assignment.scope ?? {} as DeliverableScope));
    if (!matrixRow) throw new Error(`Assignment ${assignment.id} names a deliverable the matrix does not declare.`);
    if (declared.has(assignment.id)) throw new Error(`Use assignment id ${assignment.id} once.`);
    declared.set(assignment.id, matrixRow);
    assigned.push({ assignment, matrixRow });
  }
  const arrivals = new Map<string, ReviewArrival>();
  for (const arrival of arrivalsIn) {
    named(arrival.id, "each arrival");
    pinned(arrival.artifact);
    day(arrival.arrivedOn, `arrival ${arrival.id}`);
    if (!declared.has(arrival.assignmentId)) throw new Error(`Arrival ${arrival.id} names no given assignment.`);
    if (arrivals.has(arrival.id)) throw new Error(`Use arrival id ${arrival.id} once.`);
    arrivals.set(arrival.id, arrival);
  }
  const responseIds = new Set<string>();
  const answered: { readonly response: ReviewResponse; readonly arrival: ReviewArrival }[] = [];
  for (const response of responsesIn) {
    named(response.id, "each answer");
    person(response.responder, "the person who answered");
    day(response.decidedOn, `answer ${response.id}`);
    if (!choices.includes(response.choice)) throw new Error(`Answer ${response.id} must be accepted, changes-requested or declined.`);
    if (response.delegationRef !== undefined) named(response.delegationRef, "the delegation");
    const arrival = arrivals.get(response.arrivalId);
    if (!arrival || arrival.assignmentId !== response.assignmentId) {
      throw new Error(`Answer ${response.id} must answer an arrival of the same assignment.`);
    }
    if (responseIds.has(response.id)) throw new Error(`Use answer id ${response.id} once.`);
    responseIds.add(response.id);
    answered.push({ response, arrival });
  }

  const rows = assigned.map(({ assignment, matrixRow }): ReviewAssignmentRow => {
    const artifact = matrixRow.status === "waived" || matrixRow.status === "missing" ? null : matrixRow.receipt?.artifact ?? null;
    const history: ReviewHistoryEntry[] = [];
    const current = new Set<string>();
    const own = arrivalsIn.filter((a) => a.assignmentId === assignment.id);
    for (const arrival of own) {
      if (!sameArtifact(arrival.artifact, artifact)) history.push({ kind: "arrival", arrival, reason: "earlier-revision" });
      else if (arrival.arrivedOn < assignment.assignedOn) history.push({ kind: "arrival", arrival, reason: "before-assignment" });
      else current.add(arrival.id);
    }
    const counted: { readonly response: ReviewResponse; readonly arrival: ReviewArrival }[] = [];
    const delegated: ConfirmedReviewDelegation[] = [];
    for (const pair of answered.filter((r) => r.response.assignmentId === assignment.id)) {
      const { response, arrival } = pair;
      const listed = (reason: ReviewHistoryReason) => history.push({ kind: "response", response, artifact: arrival.artifact, reason });
      if (!current.has(arrival.id)) listed(sameArtifact(arrival.artifact, artifact) ? "before-assignment" : "earlier-revision");
      else if (response.decidedOn < arrival.arrivedOn) listed("before-arrival");
      else if (samePerson(assignment.reviewer, response.responder)) counted.push(pair);
      else if (!response.delegationRef) listed("not-the-reviewer");
      else if (!verifiedDelegation) listed("delegate-not-checked");
      else {
        const binding: ReviewDelegationBinding = { modelId: matrix.modelId, templateDigest: matrix.template.digest, scope: assignment.scope,
          assignmentId: assignment.id, arrivalId: arrival.id, responseId: response.id, choice: response.choice,
          reviewer: assignment.reviewer, delegate: response.responder, delegationRef: response.delegationRef,
          artifact: arrival.artifact, decidedOn: response.decidedOn };
        const record = verifiedDelegation(binding);
        if (record === null) listed("delegate-not-confirmed");
        else {
          confirmDelegation(record, binding);
          counted.push(pair);
          delegated.push({ responseId: response.id, delegationRef: response.delegationRef, approvalRef: record.approvalRef });
        }
      }
    }
    counted.sort((a, b) => byText(b.response.decidedOn, a.response.decidedOn) || byText(a.response.id, b.response.id));
    const latest = counted[0]?.response;
    const sameDay = latest ? counted.filter(({ response }) => response.decidedOn === latest.decidedOn).map(({ response }) => response) : [];
    const conflict = sameDay.some((r) => r.choice !== latest?.choice);
    // A disagreement displays every latest-day answer. Otherwise only the first is shown.
    for (const { response: r, arrival: a } of counted.slice(conflict ? sameDay.length : 1)) {
      history.push({ kind: "response", response: r, artifact: a.artifact,
        reason: r.decidedOn === latest?.decidedOn ? "same-day-answer" : "later-answer" });
    }
    const [arrival = null, ...previous] = own.filter((a) => current.has(a.id)).sort((a, b) => byText(b.arrivedOn, a.arrivedOn) || byText(a.id, b.id));
    for (const a of previous) history.push({ kind: "arrival", arrival: a, reason: "repeat-delivery" });
    const response = latest && !conflict ? latest : null;
    const state: ReviewAssignmentState = matrixRow.status === "waived" ? "not-required" : !artifact || !arrival ? "awaiting-file" :
      conflict ? "unresolved" : response ? response.choice : "awaiting-response";
    const dated = (entry: ReviewHistoryEntry) => entry.kind === "arrival" ? entry.arrival.arrivedOn : entry.response.decidedOn;
    const id = (entry: ReviewHistoryEntry) => entry.kind === "arrival" ? entry.arrival.id : entry.response.id;
    history.sort((a, b) => byText(dated(b), dated(a)) || byText(a.kind, b.kind) || byText(id(a), id(b)));
    const shown = new Set((conflict ? sameDay : response ? [response] : []).map((r) => r.id));
    return { assignment, artifact, state, arrival, response, conflicting: conflict ? sameDay : [],
      delegated: delegated.filter((d) => shown.has(d.responseId)).sort((a, b) => byText(a.responseId, b.responseId)), history };
  });
  const counts = Object.fromEntries(states.map((s) => [s, rows.filter((row) => row.state === s).length])) as Record<ReviewAssignmentState, number>;
  return { modelId: matrix.modelId, modelRevision: matrix.modelRevision, rows, counts, delegationsChecked: verifiedDelegation !== undefined };
}
