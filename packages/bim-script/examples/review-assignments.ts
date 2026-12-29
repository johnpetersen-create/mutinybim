// SPDX-License-Identifier: Apache-2.0
// Name a reviewer for a deliverable and see what a new revision does to their answer. The report is read-only.
// npm run example -- review-assignments
import { defineScript, documents, type DeliverableArtifact, type DeliverableTemplate, type ReviewAssignment,
  type ReviewAssignmentEvidence } from "@permitzip/bim-script";

const scope = { phase: "design", discipline: "layout", deliverable: "plan" } as const;
const template: DeliverableTemplate = { id: "sample-review-template", version: "1", rules: [
  { phases: [scope.phase], disciplines: [scope.discipline],
    requirements: [{ id: scope.deliverable, kind: "sheet", label: "Layout plan", requiredStanding: "reviewed" }] },
] };
const assignment: ReviewAssignment = { id: "plan-review", scope, reviewerOrganizationId: "sample-design-team",
  reviewerRole: "lead reviewer", reviewer: { kind: "person", provider: "example", subject: "reviewer-1" }, assignedOn: "2026-03-01" };
// In a real review, measure these digests from the files that were sent. These are synthetic.
const rev1: DeliverableArtifact = { sourceId: "sample-plan.pdf", revision: "1", digest: "sha512:" + "1".repeat(128) };
const rev2: DeliverableArtifact = { sourceId: "sample-plan.pdf", revision: "2", digest: "sha512:" + "2".repeat(128) };
const evidence: ReviewAssignmentEvidence = {
  arrivals: [
    { id: "arrived-rev1", assignmentId: assignment.id, artifact: rev1, arrivedOn: "2026-03-02" },
    { id: "arrived-rev2", assignmentId: assignment.id, artifact: rev2, arrivedOn: "2026-03-10" },
  ],
  responses: [
    { id: "answer-rev1", assignmentId: assignment.id, arrivalId: "arrived-rev1", responder: assignment.reviewer,
      decidedOn: "2026-03-03", choice: "accepted" },
  ],
};
// A deputy answers revision 2 under a named delegation. Only a host holding approval records can confirm it,
// so a script lists it as "delegate-not-checked" and the reviewer's answer is still awaited.
const withDeputy: ReviewAssignmentEvidence = { ...evidence, responses: [...evidence.responses!,
  { id: "deputy-rev2", assignmentId: assignment.id, arrivalId: "arrived-rev2", decidedOn: "2026-03-11", choice: "accepted",
    responder: { kind: "person", provider: "example", subject: "deputy-1" }, delegationRef: "sample-delegation-1" }] };

export default defineScript({
  kind: "layout",
  reads: { kinds: ["sheet"] },
  parameters: {},
  run(ctx) {
    const report = (file: DeliverableArtifact, given: ReviewAssignmentEvidence) => documents.reviewAssignments(ctx, { template,
      assignments: [assignment], evidence: given,
      deliveries: { receipts: [{ ...scope, artifact: file, receiptRef: `sample-issue-${file.revision}` }] } });
    const before = report(rev1, evidence).rows[0]!;
    const revised = report(rev2, withDeputy);
    const after = revised.rows[0]!;
    // delegationsChecked is false here: no host looked up approval records, so the deputy's answer is not counted.
    ctx.report("Review of the plan before and after revision 2", { before, after, delegationsChecked: revised.delegationsChecked });

    // Optional demo display. Omit these edits to get only the report.
    const sheet = documents.sheet(ctx, { number: "G-966", name: "Synthetic review assignments" });
    const who = `${after.assignment.reviewerRole}, ${after.assignment.reviewerOrganizationId}`;
    ctx.edit({ type: "create_text_note", itemId: ctx.id("review-notes"), ownerId: sheet, at: { x: 70, y: 120 }, width: 480, textSize: 5,
      paragraphs: [
        { runs: [{ text: "REVIEW ASSIGNMENTS — DEMO", bold: true }] },
        { runs: [{ text: `Revision 1 — ${before.state} (${who})` }] },
        { runs: [{ text: `Revision 2 — ${after.state} (${who})` }] },
        ...after.history.map((entry) => ({ runs: [{ text: entry.kind === "response"
          ? `History: revision ${entry.artifact.revision} ${entry.response.choice} on ${entry.response.decidedOn} — ${entry.reason}`
          : `History: revision ${entry.arrival.artifact.revision} arrived on ${entry.arrival.arrivedOn} — ${entry.reason}` }] })),
        { runs: [{ text: "A delegate's answer counts only when the host's approval records confirm it." }] },
        { runs: [{ text: "A recorded answer is not a signature or approval to issue." }] },
      ] });
    ctx.note({ publicNote: "Place a synthetic review assignment showing a stale answer after a new revision." });
    ctx.label("Show the reviewer on the revised plan");
  },
});
