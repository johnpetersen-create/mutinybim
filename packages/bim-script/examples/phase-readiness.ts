// SPDX-License-Identifier: Apache-2.0
import { defineScript, documents, type DeliverableEvidence, type DeliverableScope, type DeliverableTemplate, type PhaseReadinessPlan } from "@permitzip/bim-script";

const layout = { phase: "basis", discipline: "layout", deliverable: "layout" } satisfies DeliverableScope;
const support = { phase: "basis", discipline: "support", deliverable: "support" } satisfies DeliverableScope;
const survey = { phase: "field", discipline: "field", deliverable: "site" } satisfies DeliverableScope;
const lead = { organizationId: "layout-studio", role: "layout lead" };
const checker = { organizationId: "frame-studio", role: "support lead" };
const workshop = { organizationId: "sample-workshop", role: "process designer" };
const consultant = { organizationId: "sample-services", role: "service designer" };

const template: DeliverableTemplate = {
  id: "sample-basis-deliveries", version: "1",
  rules: [layout, support, survey].map(({ phase, discipline, deliverable }) => ({
    phases: [phase], disciplines: [discipline], requirements: [{ id: deliverable, label: deliverable,
      kind: "report", requiredStanding: "reviewed" }],
  })),
};
const plan: PhaseReadinessPlan = {
  id: "sample-work-sequence", version: "1",
  phases: [
    { id: "basis", label: "Shared layout and support basis", deliverables: [layout, support], freezeBy: [lead, checker] },
    { id: "field", label: "Independent field check", deliverables: [survey] },
    { id: "process", label: "Process layout", deliverables: [], prerequisites: [{ phaseId: "basis", recipient: workshop }] },
    { id: "services", label: "Consultant services", deliverables: [], prerequisites: [{ phaseId: "basis", recipient: consultant }] },
  ],
};

export default defineScript({
  kind: "layout",
  reads: { kinds: ["sheet"] },
  parameters: {},
  run(ctx) {
    // Sample receipts only. On a project, read the current files and keep their real review and handoff references.
    const receipts = [layout, support, survey].map((scope, i) => ({ ...scope, receiptRef: `sample-file-${i}`,
      artifact: { sourceId: `${scope.deliverable}.pdf`, revision: "1", digest: "sha256:" + (i + 1).toString().repeat(64) } }));
    const deliveries: DeliverableEvidence = { receipts, reviews: receipts.map(({ artifact, ...scope }, i) =>
      ({ ...scope, artifact, reviewRef: `sample-review-${i}` })) };
    const initial = documents.phaseReadiness(ctx, { template, plan, deliveries });
    const basisDigest = initial.rows.find(({ id }) => id === "basis")?.basisDigest;
    if (!basisDigest) throw new Error("Review both source files before freezing the shared basis.");
    const report = documents.phaseReadiness(ctx, { template, plan, deliveries, readiness: {
      freezes: [lead, checker].map((party, i) => ({ phaseId: "basis", party, basisDigest, receiptRef: `sample-freeze-${i}` })),
      handoffs: [{ fromPhaseId: "basis", toPhaseId: "process", recipient: workshop, basisDigest, receiptRef: "sample-received-01" }],
    } });
    ctx.report("Phase readiness", report);

    // Optional Showcase display. The report above needs no edit or file export.
    const sheet = documents.sheet(ctx, { number: "G-961", name: "Synthetic phase readiness" });
    ctx.edit({ type: "create_text_note", itemId: ctx.id("readiness"), ownerId: sheet,
      at: { x: 70, y: 120 }, width: 420, textSize: 5,
      paragraphs: [
        { runs: [{ text: "SAMPLE PHASE READINESS", bold: true }] },
        ...report.rows.map((row) => ({ runs: [{ text: `${row.label} — ${row.state}${row.blockers.some(({ kind }) => kind === "missing-handoff") ? " (waiting for exact handoff receipt)" : ""}` }] })),
      ] });
    ctx.note({ publicNote: "Place a synthetic phase-readiness summary. It does not issue, send or share any file." });
    ctx.label("Show the reviewed basis and pending consultant handoff");
  },
});
