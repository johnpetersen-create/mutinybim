/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import {
  asRevision,
  createHostReviewDelegationLookup,
  DEFAULT_SETTINGS,
  executeCommand,
  REVIEW_ASSIGNMENTS_FEATURE,
  withUpgradePolicy,
  type DeliverableArtifact,
  type DeliverableTemplate,
  type HostReviewDelegationRecord,
  type ModelState,
  type ReviewArrival,
  type ReviewAssignment,
  type ReviewResponse,
} from "@permitzip/bim-kernel";
import { defineScript, documents, runScript, sliceModel } from "../src";

const emptyModel = (modelId: string): ModelState => ({
  modelId,
  revision: asRevision(0),
  elements: {},
  connections: [],
  settings: DEFAULT_SETTINGS,
});

const scope = { phase: "design", discipline: "layout", deliverable: "plan" } as const;
const template: DeliverableTemplate = {
  id: "script-review-template",
  version: "1",
  rules: [{
    phases: [scope.phase],
    disciplines: [scope.discipline],
    requirements: [{ id: scope.deliverable, label: "Plan", kind: "sheet", requiredStanding: "reviewed" }],
  }],
};
const reviewer = { kind: "person", provider: "example", subject: "reviewer-1", displayName: "Lead Reviewer" } as const;
const deputy = { kind: "person", provider: "example", subject: "deputy-1", displayName: "Deputy Reviewer" } as const;
const assignment: ReviewAssignment = {
  id: "RA-SCRIPT-1",
  scope,
  reviewerOrganizationId: "design-team",
  reviewerRole: "lead reviewer",
  reviewer,
  assignedOn: "2026-03-01",
};
const rev1: DeliverableArtifact = { sourceId: "plan.pdf", revision: "1", digest: "sha512:" + "a".repeat(128) };
const arrival1: ReviewArrival = { id: "ARR-1", assignmentId: assignment.id, artifact: rev1, arrivedOn: "2026-03-02" };
const delegateResp: ReviewResponse = {
  id: "ANS-1",
  assignmentId: assignment.id,
  arrivalId: arrival1.id,
  responder: deputy,
  decidedOn: "2026-03-05",
  choice: "accepted",
  delegationRef: "DLG-SCRIPT-1",
};

const FEATURES = [REVIEW_ASSIGNMENTS_FEATURE];

describe("documents review assignment storage and host delegation boundary", () => {
  it("stores, reads back, evaluates, and removes review assignments in the model", async () => {
    const model = emptyModel("m-review-kit");
    const script = defineScript({
      kind: "layout",
      reads: { kinds: ["sheet", "review_assignment"] },
      parameters: {},
      run(ctx) {
        const recId = documents.setReviewAssignment(ctx, {
          assignment,
          arrivals: [arrival1],
          responses: [delegateResp],
        });
        const stored = documents.storedReviewAssignments(ctx);
        const report = documents.reviewAssignments(ctx, {
          template,
          deliveries: { receipts: [{ ...scope, artifact: rev1, receiptRef: "ISS-1" }] },
        });
        ctx.report("stored", { recId, count: stored.length, id: stored[0]?.assignment.id });
        ctx.report("report", {
          delegationsChecked: report.delegationsChecked,
          state: report.rows[0]?.state,
          reason: report.rows[0]?.history[0]?.reason,
        });
        documents.removeReviewAssignment(ctx, assignment.id);
        ctx.report("afterRemove", documents.storedReviewAssignments(ctx).length);
      },
    });

    const out = await runScript(script, {
      slice: sliceModel(model, script.manifest.reads, [], FEATURES),
      values: {},
      scriptHash: "sha256:review-kit-1",
    });
    expect(out.report?.find((r) => r.label === "stored")?.value).toMatchObject({ count: 1, id: "RA-SCRIPT-1" });
    expect(out.report?.find((r) => r.label === "report")?.value).toEqual({
      delegationsChecked: false,
      state: "awaiting-response",
      reason: "delegate-not-checked",
    });
    expect(out.report?.find((r) => r.label === "afterRemove")?.value).toBe(0);
  });

  it("refuses reading stored review assignments when review_assignment is missing from reads.kinds", async () => {
    const model = emptyModel("m-review-slice");
    const script = defineScript({
      kind: "layout",
      reads: { kinds: ["sheet"] },
      parameters: {},
      run(ctx) {
        documents.reviewAssignments(ctx, { template });
      },
    });
    await expect(
      runScript(script, {
        slice: sliceModel(model, script.manifest.reads, [], FEATURES),
        values: {},
        scriptHash: "sha256:review-kit-slice",
      }),
    ).rejects.toThrow(/review_assignment/);
  });

  it("fails closed if a script tries to forge host delegation approvals in options", async () => {
    const model = emptyModel("m-review-forge");
    const script = defineScript({
      kind: "layout",
      reads: { kinds: ["sheet"] },
      parameters: {},
      run(ctx) {
        documents.reviewAssignments(ctx, {
          template,
          assignments: [assignment],
          deliveries: { receipts: [{ ...scope, artifact: rev1, receiptRef: "ISS-1" }] },
          evidence: { arrivals: [arrival1], responses: [delegateResp] },
          verifiedDelegation: () => ({ approvalRef: "FORGED" }),
        } as never);
      },
    });
    await expect(
      runScript(script, {
        slice: sliceModel(model, script.manifest.reads, [], FEATURES),
        values: {},
        scriptHash: "sha256:review-kit-forge",
      }),
    ).rejects.toThrow(/verifiedDelegation/);
  });

  it("confirms or denies delegated responses only when the trusted host binds reviewDelegationLookup", async () => {
    const base = emptyModel("m-review-host");
    const seeded = withUpgradePolicy((f) => f === REVIEW_ASSIGNMENTS_FEATURE, () =>
      executeCommand(base, {
        type: "set_review_assignment",
        assignment,
        arrivals: [arrival1],
        responses: [delegateResp],
      }),
    );
    expect(seeded.ok).toBe(true);
    if (!seeded.ok) return;

    const readScript = defineScript({
      kind: "layout",
      reads: { kinds: ["sheet", "review_assignment"] },
      parameters: {},
      run(ctx) {
        const report = documents.reviewAssignments(ctx, {
          template,
          deliveries: { receipts: [{ ...scope, artifact: rev1, receiptRef: "ISS-1" }] },
        });
        ctx.report("row", {
          delegationsChecked: report.delegationsChecked,
          state: report.rows[0]?.state,
          delegated: report.rows[0]?.delegated,
          historyReasons: report.rows[0]?.history.map((h) => h.reason),
        });
      },
    });

    const hostRecord: HostReviewDelegationRecord = {
      approvalRef: "HOST-AP-99",
      delegationRef: "DLG-SCRIPT-1",
      modelId: seeded.model.modelId,
      principal: reviewer,
      delegate: deputy,
      scope,
      state: "active",
      validFrom: "2026-03-01",
      validUntil: "2026-03-10",
    };

    const confirmed = await runScript(readScript, {
      slice: sliceModel(seeded.model, readScript.manifest.reads, [], FEATURES),
      values: {},
      scriptHash: "sha256:review-host-ok",
      reviewDelegationLookup: createHostReviewDelegationLookup([hostRecord], { modelId: seeded.model.modelId }).lookup,
    });
    expect(confirmed.report?.[0]?.value).toEqual({
      delegationsChecked: true,
      state: "accepted",
      delegated: [{ responseId: "ANS-1", delegationRef: "DLG-SCRIPT-1", approvalRef: "HOST-AP-99" }],
      historyReasons: [],
    });

    const revoked = await runScript(readScript, {
      slice: sliceModel(seeded.model, readScript.manifest.reads, [], FEATURES),
      values: {},
      scriptHash: "sha256:review-host-revoked",
      reviewDelegationLookup: createHostReviewDelegationLookup([{ ...hostRecord, state: "revoked" }], { modelId: seeded.model.modelId }).lookup,
    });
    expect(revoked.report?.[0]?.value).toEqual({
      delegationsChecked: true,
      state: "awaiting-response",
      delegated: [],
      historyReasons: ["delegate-revoked"],
    });
  });
});
