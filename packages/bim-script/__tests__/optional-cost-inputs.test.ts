// SPDX-License-Identifier: Apache-2.0
import { asRevision, DEFAULT_SETTINGS } from "@permitzip/bim-kernel";
import { cost, defineScript, runScript, sliceModel, type CostReport, type FundingMap, type ProcurementPlan } from "../src";

const pin = (kind: CostReport["kind"]) => {
  const report: CostReport = {
    kind, id: kind, revision: "01",
    scope: { projectId: "sample", scopeId: "works", basis: "direct", currency: "USD" },
    lines: [{ category: "Testing", line: "Inspection", sourceLine: "Row-1", amount: { minor: 100, currency: "USD" } }],
  };
  return { report, digest: cost.reportDigest(report) };
};

test("the first procurement review needs no previous ledger, but a revision must supply one", () => {
  const budget = pin("approved_budget"), estimate = pin("detail_estimate");
  const plan: ProcurementPlan = {
    format: "mutiny-procurement-plan/v1", id: "plan", revision: "01", priorReceiptId: null,
    budgetDigest: budget.digest, estimateDigest: estimate.digest, entries: [],
    schedule: { id: "schedule", revision: "01", digest: "sha256:" + "1".repeat(64) },
  };
  const pinned = (p: ProcurementPlan) => ({ plan: p, digest: cost.procurementPlanDigest(p) });
  const first = cost.reviewProcurement(budget, estimate, pinned(plan));
  expect(first.priorReceiptId).toBeNull();
  const next = pinned({ ...plan, revision: "02", priorReceiptId: first.receiptId });
  expect(() => cost.reviewProcurement(budget, estimate, next)).toThrow("previous procurement ledger");
  expect(cost.reviewProcurement(budget, estimate, next, first).priorReceiptId).toBe(first.receiptId);
});

test("the funding review can omit the approved budget", async () => {
  const model = { modelId: "sample", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const script = defineScript({
    kind: "layout", reads: {}, parameters: {},
    run(ctx) {
      const estimate = pin("detail_estimate");
      const map: FundingMap = {
        format: "mutiny-funding-map/v1", estimateDigest: estimate.digest, model: cost.fundingBasis(ctx),
        assignments: [{ sourceLine: "Row-1", workBreakdown: ["Testing"], fundingScope: null,
          eligibility: "unreviewed", evidence: null, basis: { kind: "procurement", itemKey: "inspection" } }],
      };
      const review = cost.reviewFunding(ctx, estimate, { map, digest: cost.fundingMapDigest(map) });
      ctx.report("Review", { comparison: review.budgetComparison, rows: review.counts.procurementOnly });
    },
  });
  const out = await runScript(script, { slice: sliceModel(model, {}), values: {}, scriptHash: "sha256:optional-cost-inputs" });
  expect(out).toMatchObject({ steps: 0, report: [{ label: "Review", value: { comparison: null, rows: 1 } }] });
});
