/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { buildDeliverableMatrix, buildReviewAssignments, type DeliverableArtifact, type DeliverableTemplate,
  type ReviewArrival, type ReviewAssignment, type ReviewResponse } from "../src";
import { threeOffices } from "./q7-fixtures";

const model = threeOffices();
const scope = { phase: "design", discipline: "layout", deliverable: "plan" } as const;
const waivedScope = { phase: "design", discipline: "layout", deliverable: "memo" } as const;
const template: DeliverableTemplate = { id: "review-template", version: "1", rules: [{ phases: [scope.phase], disciplines: [scope.discipline], requirements: [
  { id: scope.deliverable, label: "Plan", kind: "sheet", requiredStanding: "reviewed" },
  { id: waivedScope.deliverable, label: "Memo", kind: "report", requiredStanding: "received" },
] }], waivers: [{ ...waivedScope, decisionRef: "waiver-1", reason: "Folded into the plan." }] };
const reviewer = { kind: "person", provider: "example", subject: "reviewer-1" } as const;
const someoneElse = { ...reviewer, subject: "reviewer-2" } as const;
const assignment: ReviewAssignment = { id: "plan-review", scope, reviewerOrganizationId: "design-team", reviewerRole: "lead reviewer",
  reviewer, assignedOn: "2026-03-01" };
const rev1: DeliverableArtifact = { sourceId: "plan.pdf", revision: "1", digest: "sha512:" + "1".repeat(128) };
const rev2: DeliverableArtifact = { sourceId: "plan.pdf", revision: "2", digest: "sha512:" + "2".repeat(128) };
const matrix = (file: DeliverableArtifact | null = rev1) =>
  buildDeliverableMatrix(model, template, file ? { receipts: [{ ...scope, artifact: file, receiptRef: `issue-${file.revision}` }] } : {});
const arrival1: ReviewArrival = { id: "arrived-1", assignmentId: assignment.id, artifact: rev1, arrivedOn: "2026-03-02" };
const arrival2: ReviewArrival = { id: "arrived-2", assignmentId: assignment.id, artifact: rev2, arrivedOn: "2026-03-10" };
const accepted1: ReviewResponse = { id: "answer-1", assignmentId: assignment.id, arrivalId: arrival1.id, responder: reviewer,
  decidedOn: "2026-03-03", choice: "accepted" };
const row = (file: DeliverableArtifact | null, arrivals: readonly ReviewArrival[] = [], responses: readonly ReviewResponse[] = [],
  assigned: ReviewAssignment = assignment) => buildReviewAssignments(matrix(file), [assigned], { arrivals, responses }).rows[0]!;

it("waits for the file, then for the answer, then reports it", () => {
  expect(row(null)).toMatchObject({ state: "awaiting-file", artifact: null, arrival: null, response: null });
  expect(row(rev1)).toMatchObject({ state: "awaiting-file", artifact: rev1, arrival: null });
  expect(row(rev1, [arrival1])).toMatchObject({ state: "awaiting-response", arrival: arrival1, response: null });
  expect(row(rev1, [arrival1], [accepted1])).toMatchObject({ state: "accepted", arrival: arrival1, response: accepted1, history: [] });
});

it("keeps the reviewer on a new revision and moves the old answer to history", () => {
  const before = row(rev2, [arrival1], [accepted1]);
  expect(before).toMatchObject({ assignment, state: "awaiting-file", artifact: rev2, response: null });
  const after = row(rev2, [arrival1, arrival2], [accepted1]);
  expect(after).toMatchObject({ assignment, state: "awaiting-response", arrival: arrival2, response: null });
  expect(after.history).toEqual([
    { kind: "response", response: accepted1, artifact: rev1, reason: "earlier-revision" },
    { kind: "arrival", arrival: arrival1, reason: "earlier-revision" },
  ]);
  const changes: ReviewResponse = { ...accepted1, id: "answer-2", arrivalId: arrival2.id, decidedOn: "2026-03-12", choice: "changes-requested" };
  expect(row(rev2, [arrival1, arrival2], [accepted1, changes])).toMatchObject({ state: "changes-requested", response: changes });
});

it("leaves two different answers on the same day unresolved", () => {
  const declined: ReviewResponse = { ...accepted1, id: "answer-b", choice: "declined" };
  expect(row(rev1, [arrival1], [accepted1, declined])).toMatchObject({ state: "unresolved", response: null, conflicting: [accepted1, declined] });
  const sameAnswer: ReviewResponse = { ...accepted1, id: "answer-c" };
  expect(row(rev1, [arrival1], [accepted1, sameAnswer])).toMatchObject({ state: "accepted", conflicting: [] });
  const nextDay: ReviewResponse = { ...declined, decidedOn: "2026-03-04" };
  const later = row(rev1, [arrival1], [accepted1, nextDay]);
  expect(later).toMatchObject({ state: "declined", response: nextDay });
  expect(later.history).toEqual([{ kind: "response", response: accepted1, artifact: rev1, reason: "later-answer" }]);
});

it("does not count an answer from before the assignment or before the file arrived", () => {
  const early: ReviewArrival = { ...arrival1, arrivedOn: "2026-02-20" };
  const earlyAnswer: ReviewResponse = { ...accepted1, decidedOn: "2026-02-21" };
  expect(row(rev1, [early], [earlyAnswer])).toMatchObject({ state: "awaiting-file", response: null,
    history: [{ kind: "response", reason: "before-assignment" }, { kind: "arrival", reason: "before-assignment" }] });
  const beforeArrival: ReviewResponse = { ...accepted1, decidedOn: "2026-03-01" };
  expect(row(rev1, [arrival1], [beforeArrival])).toMatchObject({ state: "awaiting-response", history: [{ kind: "response", reason: "before-arrival" }] });
});

it("lists but does not count an answer from someone other than the reviewer, even a named delegate", () => {
  const other: ReviewResponse = { ...accepted1, responder: someoneElse };
  expect(row(rev1, [arrival1], [other])).toMatchObject({ state: "awaiting-response", history: [{ reason: "not-the-reviewer" }] });
  expect(row(rev1, [arrival1], [{ ...other, delegationRef: "delegation-7" }])).toMatchObject({ state: "awaiting-response",
    history: [{ reason: "delegate-not-checked" }] });
});

it("reports a waived deliverable as not required and counts states", () => {
  const memo: ReviewAssignment = { ...assignment, id: "memo-review", scope: waivedScope };
  const report = buildReviewAssignments(matrix(rev1), [assignment, memo], { arrivals: [arrival1], responses: [accepted1] });
  expect(report.rows.map((r) => r.state)).toEqual(["accepted", "not-required"]);
  expect(report.counts).toMatchObject({ accepted: 1, "not-required": 1, "awaiting-file": 0, unresolved: 0 });
  expect(report.modelId).toBe(model.modelId);
});

it("refuses inputs it cannot read exactly", () => {
  expect(() => row(rev1, [], [], { ...assignment, reviewer: { ...reviewer, kind: "agent" } })).toThrow(/Name a person/);
  expect(() => row(rev1, [], [], { ...assignment, assignedOn: "2026-02-30" })).toThrow(/real YYYY-MM-DD/);
  expect(() => row(rev1, [], [], { ...assignment, scope: { ...scope, deliverable: "elevation" } })).toThrow(/does not declare/);
  expect(() => row(rev1, [{ ...arrival1, artifact: { ...rev1, digest: "md5:abc" } }])).toThrow(/sha256, sha384 or sha512/);
  expect(() => row(rev1, [arrival1], [{ ...accepted1, arrivalId: "nowhere" }])).toThrow(/same assignment/);
  expect(() => row(rev1, [arrival1], [{ ...accepted1, choice: "approved" as never }])).toThrow(/accepted, changes-requested or declined/);
  expect(() => buildReviewAssignments(matrix(rev1), [assignment, assignment])).toThrow(/once/);
});

it("retains every delivery of the same file, including the one backing an acceptance", () => {
  const later = { ...arrival1, id: "later", arrivedOn: "2026-03-04" };
  const report = row(rev1, [arrival1, later], [accepted1]);
  expect(report).toMatchObject({ state: "accepted", arrival: later, response: accepted1 });
  expect(report.history).toEqual([{ kind: "arrival", arrival: arrival1, reason: "repeat-delivery" }]);
  expect(row(rev1, [later, arrival1], [accepted1])).toEqual(report);
});

it("accounts for matching answers on the same day and keeps all conflicting ones separate", () => {
  const second = { ...accepted1, id: "answer-2" };
  const third = { ...accepted1, id: "answer-3" };
  const dissent: ReviewResponse = { ...accepted1, id: "answer-4", choice: "declined" };
  const report = row(rev1, [arrival1], [third, accepted1, second]);
  expect(report).toMatchObject({ state: "accepted", response: accepted1, conflicting: [] });
  expect(report.history).toEqual([second, third].map((response) =>
    ({ kind: "response", response, artifact: rev1, reason: "same-day-answer" })));
  expect(row(rev1, [arrival1], [second, accepted1, third])).toEqual(report);
  const conflict = row(rev1, [arrival1], [dissent, third, second, accepted1]);
  expect(row(rev1, [arrival1], [accepted1, second, third, dissent])).toEqual(conflict);
  expect(conflict).toMatchObject({
    state: "unresolved", response: null, conflicting: [accepted1, second, third, dissent], history: [],
  });
});
