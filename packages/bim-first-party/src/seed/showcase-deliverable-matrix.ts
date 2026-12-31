// SPDX-License-Identifier: Apache-2.0
import { buildDeliverableMatrix, buildReviewAssignments, createHostReviewDelegationLookup, payloadDigest, utf8Bytes, type Command, type DeliverableTemplate, type HostReviewDelegationRecord, type ModelState,
  type ReviewArrival, type ReviewAssignment, type ReviewAssignmentRow, type ReviewResponse } from "@permitzip/bim-kernel";

/** Sheet G-902: Campus BEP Deliverable Matrix rendered as a crisp bordered CAD table. */
export function showcaseDeliverableMatrix(model: ModelState): readonly Command[] {
  const phase1 = "Phase 1 (Bldg A)";
  const phase2 = "Phase 2 (Bldg B DC)";
  const template: DeliverableTemplate = {
    id: "showcase-campus-deliverables",
    version: "2",
    rules: [
      {
        phases: [phase1],
        disciplines: ["architecture", "mechanical"],
        requirements: [{ id: "scope-report", label: "Campus scope report", kind: "report", requiredStanding: "reviewed" }],
      },
      {
        phases: [phase1],
        disciplines: ["architecture"],
        requirements: [
          { id: "plan", label: "Building A Level 1 plan PDF", kind: "sheet", sheetId: "sheet-a101", requiredStanding: "reviewed" },
          { id: "editable", label: "Editable campus IFC 4.3", kind: "editable", requiredStanding: "received" },
        ],
      },
      {
        phases: [phase1],
        disciplines: ["mechanical"],
        requirements: [{ id: "loads", label: "Building A HVAC load calc", kind: "calculation", requiredStanding: "signed" }],
      },
      {
        phases: [phase2],
        disciplines: ["architecture"],
        requirements: [{ id: "dh-plan", label: "Building B Data Center Plan PDF", kind: "sheet", sheetId: "sheet-a151", requiredStanding: "reviewed" }],
      },
      {
        phases: [phase2],
        disciplines: ["structure"],
        requirements: [{ id: "dh-struct", label: "Building B Structural Framing PDF", kind: "sheet", sheetId: "sheet-s151", requiredStanding: "reviewed" }],
      },
      {
        phases: [phase2],
        disciplines: ["electrical"],
        requirements: [{ id: "dh-elec", label: "Building B Tray & 2N Busway PDF", kind: "sheet", sheetId: "sheet-e152", requiredStanding: "reviewed" }],
      },
      {
        phases: [phase2],
        disciplines: ["mechanical"],
        requirements: [{ id: "dh-routing", label: "Building B Liquid Cooling & CHW PDF", kind: "sheet", sheetId: "sheet-m152", requiredStanding: "signed" }],
      },
    ],
    waivers: [
      {
        phase: phase1,
        discipline: "mechanical",
        deliverable: "scope-report",
        decisionRef: "Campus waiver W-01",
        reason: "Architect owns consolidated campus scope report.",
      },
    ],
  };

  const makeArtifact = (sourceId: string) => ({ sourceId, revision: "R1", digest: payloadDigest(utf8Bytes("campus: " + sourceId)) });
  const planArtifact = makeArtifact("campus-a101-plan.pdf");
  // Revision R2 of the plan was issued after REV-01 accepted R1, so the matrix asks for review again.
  const planR2 = { sourceId: "campus-a101-plan.pdf", revision: "R2", digest: payloadDigest(utf8Bytes("campus: campus-a101-plan.pdf R2")) };
  const dhPlanArtifact = makeArtifact("campus-a151-data-center.pdf");
  const dhStructArtifact = makeArtifact("campus-s151-dc-framing.pdf");
  const dhElecArtifact = makeArtifact("campus-e152-dc-tray-busway.pdf");
  const dhRoutingArtifact = makeArtifact("campus-m152-dc-cooling.pdf");

  const receipts = [
    { phase: phase1, discipline: "architecture", deliverable: "plan", receiptRef: "R-08", sheetId: "sheet-a101", artifact: planR2, evidence: { assetRef: "campus-a101-plan.pdf", digest: planR2.digest, reading: "direct" as const, locator: { kind: "pdf_page" as const, page: 1 } } },
    { phase: phase1, discipline: "architecture", deliverable: "editable", receiptRef: "R-02", artifact: makeArtifact("campus-model.ifc") },
    { phase: phase1, discipline: "mechanical", deliverable: "loads", receiptRef: "R-03", artifact: makeArtifact("campus-load-summary.pdf") },
    { phase: phase2, discipline: "architecture", deliverable: "dh-plan", receiptRef: "R-04", sheetId: "sheet-a151", artifact: dhPlanArtifact, evidence: { assetRef: "campus-a151-data-center.pdf", digest: dhPlanArtifact.digest, reading: "direct" as const, locator: { kind: "pdf_page" as const, page: 1 } } },
    { phase: phase2, discipline: "structure", deliverable: "dh-struct", receiptRef: "R-05", sheetId: "sheet-s151", artifact: dhStructArtifact },
    { phase: phase2, discipline: "electrical", deliverable: "dh-elec", receiptRef: "R-06", sheetId: "sheet-e152", artifact: dhElecArtifact },
    { phase: phase2, discipline: "mechanical", deliverable: "dh-routing", receiptRef: "R-07", sheetId: "sheet-m152", artifact: dhRoutingArtifact, evidence: { assetRef: "campus-m152-dc-cooling.pdf", digest: dhRoutingArtifact.digest, reading: "direct" as const, locator: { kind: "pdf_page" as const, page: 1 } } },
  ];

  const reviews = [
    { phase: phase1, discipline: "architecture", deliverable: "plan", reviewRef: "REV-01", artifact: planArtifact },
    { phase: phase2, discipline: "architecture", deliverable: "dh-plan", reviewRef: "REV-02", artifact: dhPlanArtifact },
    { phase: phase2, discipline: "structure", deliverable: "dh-struct", reviewRef: "REV-03", artifact: dhStructArtifact },
    { phase: phase2, discipline: "electrical", deliverable: "dh-elec", reviewRef: "REV-04", artifact: dhElecArtifact },
    { phase: phase2, discipline: "mechanical", deliverable: "dh-routing", reviewRef: "REV-05", artifact: dhRoutingArtifact },
  ];

  const matrix = buildDeliverableMatrix(model, template, { receipts, reviews });
  const sheetId = "sheet-g902-deliverable-matrix";

  // Named reviewers: the plan reviewer accepted R1; R2 reached them and waits. The structural reviewer has not had the file yet.
  const planReview: ReviewAssignment = { id: "RA-01", scope: { phase: phase1, discipline: "architecture", deliverable: "plan" },
    reviewerOrganizationId: "Campus owner's design team", reviewerRole: "Lead plan reviewer",
    reviewer: { kind: "person", provider: "showcase", subject: "reviewer-plan", displayName: "Plan reviewer" }, assignedOn: "2026-03-01" };
  const structReview: ReviewAssignment = { id: "RA-02", scope: { phase: phase2, discipline: "structure", deliverable: "dh-struct" },
    reviewerOrganizationId: "Campus owner's design team", reviewerRole: "Structural reviewer",
    reviewer: { kind: "person", provider: "showcase", subject: "reviewer-structure", displayName: "Structural reviewer" }, assignedOn: "2026-03-05" };
  // A deputy answered for the data hall plan reviewer under delegation DLG-01.
  const dhPlanReview: ReviewAssignment = { id: "RA-03", scope: { phase: phase2, discipline: "architecture", deliverable: "dh-plan" },
    reviewerOrganizationId: "Campus owner's design team", reviewerRole: "Data hall plan reviewer",
    reviewer: { kind: "person", provider: "showcase", subject: "reviewer-data-hall", displayName: "Data hall plan reviewer" }, assignedOn: "2026-03-05" };
  const deputy = { kind: "person", provider: "showcase", subject: "deputy-data-hall", displayName: "Deputy plan reviewer" } as const;
  const planArrivals: readonly ReviewArrival[] = [
    { id: "T-01", assignmentId: planReview.id, artifact: planArtifact, arrivedOn: "2026-03-02" },
    { id: "T-02", assignmentId: planReview.id, artifact: planR2, arrivedOn: "2026-03-10" },
  ];
  const planResponses: readonly ReviewResponse[] = [
    { id: "A-01", assignmentId: planReview.id, arrivalId: "T-01", responder: planReview.reviewer, decidedOn: "2026-03-03", choice: "accepted" },
  ];
  const dhPlanArrivals: readonly ReviewArrival[] = [
    { id: "T-03", assignmentId: dhPlanReview.id, artifact: dhPlanArtifact, arrivedOn: "2026-03-06" },
  ];
  const dhPlanResponses: readonly ReviewResponse[] = [
    { id: "A-02", assignmentId: dhPlanReview.id, arrivalId: "T-03", responder: deputy, decidedOn: "2026-03-08", choice: "accepted", delegationRef: "DLG-01" },
  ];
  // The Showcase stands in for a host that holds approval records. Only a host can confirm a delegate; a script or model record cannot.
  const hostDelegation: HostReviewDelegationRecord = {
    approvalRef: "AP-01",
    delegationRef: "DLG-01",
    modelId: matrix.modelId,
    principal: dhPlanReview.reviewer,
    delegate: deputy,
    scope: dhPlanReview.scope,
    state: "active",
    validFrom: "2026-03-01",
    validUntil: "2026-03-31",
  };
  const { lookup: verifyHostDelegation } = createHostReviewDelegationLookup([hostDelegation], { modelId: matrix.modelId });
  const review = buildReviewAssignments(matrix, [planReview, structReview, dhPlanReview], {
    arrivals: [...planArrivals, ...dhPlanArrivals],
    responses: [...planResponses, ...dhPlanResponses],
  }, verifyHostDelegation);
  const reviewRow = (row: ReviewAssignmentRow) => {
    const label = matrix.rows.find((m) => m.phase === row.assignment.scope.phase && m.discipline === row.assignment.scope.discipline &&
      m.deliverable === row.assignment.scope.deliverable)?.label ?? row.assignment.scope.deliverable;
    const now = row.artifact?.revision ?? "—";
    const arrived = row.arrival ? `${row.arrival.arrivedOn} (${row.arrival.id})` : "not yet";
    const delegated = row.delegated.find((d) => d.responseId === row.response?.id);
    const by = delegated ? ` by delegate (${delegated.delegationRef}, host record ${delegated.approvalRef})` : "";
    const answer = row.response ? `${row.response.choice} ${row.response.decidedOn}${by}` : "—";
    const older = row.history.filter((h) => h.kind === "response").map((h) => h.kind === "response"
      ? `${h.artifact.revision} ${h.response.choice} ${h.response.decidedOn} (${h.reason})` : "").join("; ") || "—";
    return `${label} | ${row.assignment.reviewerRole} | ${now} | ${arrived} | ${row.state.toUpperCase()} | ${answer} | ${older}`;
  };

  return [
    // Model-stored review assignments: visible in the Editor Governance Hub and readable via documents.storedReviewAssignments / documents.reviewAssignments.
    // Host delegation approvals (AP-01) stay outside the model and are never stored on these records.
    { type: "set_review_assignment", assignment: planReview, arrivals: [...planArrivals], responses: [...planResponses] },
    { type: "set_review_assignment", assignment: structReview },
    { type: "set_review_assignment", assignment: dhPlanReview, arrivals: [...dhPlanArrivals], responses: [...dhPlanResponses] },
    { type: "create_sheet", sheetId, number: "G-902", name: "CAMPUS BEP DELIVERABLE MATRIX", discipline: "general", group: "General", sortOrder: 902 },
    {
      type: "add_field_block",
      itemId: "note-g902-matrix",
      sheetId,
      at: { x: 45, y: 75 },
      textSize: 2.6,
      block: {
        title: "CAMPUS BIM EXECUTION PLAN (BEP) — DECLARED DELIVERABLE MATRIX",
        graphics: { maxWidthMm: 380 },
        template: [
          "Phase | Discipline | Deliverable | Sheet / Artifact | Required | Standing | Notes / Waiver",
          ...matrix.rows.map((row) => {
            const ref = row.sheet?.number ?? row.receipt?.artifact.sourceId ?? "—";
            const note = row.waiver ? `Waived (${row.waiver.decisionRef})` : row.receipt?.receiptRef ? `Receipt ${row.receipt.receiptRef}` : "Awaiting issue";
            return `${row.phase} | ${row.discipline} | ${row.label} | ${ref} | ${row.requiredStanding} | ${row.status.toUpperCase()} | ${note}`;
          }),
          "Section: Matrix Governance Summary",
          "Template | Total Declared | Complete / Waived | Outstanding Action Items | Signature Verification",
          `${matrix.template.id} v${matrix.template.version} | ${matrix.rows.length} | ${matrix.rows.length - matrix.outstanding.length} | ${matrix.outstanding.length} | Issued record PDFs require PE signature at issue`,
          "Editable IFC 4.3: Export IFC (Sheets rail, Issue menu) or run export-ifc. Each lists what the file leaves out and why.",
          "INFO: PE signing applies strictly to immutable issued record drawings and formal calculation deliverables — never to editable BIM models. Run bim_run_script(deliverable-matrix) to evaluate new receipts live.",
        ].join("\n"),
      },
    },
    {
      type: "add_field_block",
      itemId: "note-g902-review-assignments",
      sheetId,
      at: { x: 45, y: 185 },
      textSize: 2.6,
      block: {
        title: "WHO IS REVIEWING EACH DELIVERABLE (documents.reviewAssignments)",
        graphics: { maxWidthMm: 380 },
        template: [
          "Deliverable | Reviewer | Current revision | Reached reviewer | State | Current answer | Earlier answers",
          ...review.rows.map(reviewRow),
          "A new revision keeps the reviewer and moves the old answer to history. A delegate's answer counts only when the host's own approval record confirms it; a script cannot. A recorded answer is not a signature or approval to issue. Run bim_run_script(review-assignments) to try it.",
        ].join("\n"),
      },
    },
  ];
}
