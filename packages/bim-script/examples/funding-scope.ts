// SPDX-License-Identifier: Apache-2.0
// Synthetic report only. Review does not determine legal eligibility or create model records.
import { cost, defineScript, type CostReport, type FundingMap } from "@permitzip/bim-script";

const estimate: CostReport = { id: "fixture-estimate", revision: "01", kind: "detail_estimate",
  scope: { projectId: "example-project", scopeId: "phase-1", basis: "direct costs", currency: "USD" }, lines: [
    { sourceLine: "Costs!17", category: "Procurement", line: "Factory testing", amount: { minor: 13000, currency: "USD" } },
    { sourceLine: "Costs!18", category: "Site works", line: "Finishing", amount: { minor: 21000, currency: "USD" } },
  ] };

const budget: CostReport = { id: "fixture-budget", revision: "approved-01", kind: "approved_budget",
  scope: estimate.scope, lines: [
    { sourceLine: "Budget!6", category: "Procurement", line: "Factory testing", amount: { minor: 15000, currency: "USD" } },
    { sourceLine: "Budget!7", category: "Site works", line: "Finishing", amount: { minor: 20000, currency: "USD" } },
  ] };

export default defineScript({
  kind: "layout",
  reads: {},
  parameters: {},
  run(ctx) {
    // A real comparison opens separately retained pins, not freshly hashed replacements.
    const estimateDigest = cost.reportDigest(estimate);
    const map: FundingMap = { format: "mutiny-funding-map/v1", estimateDigest, model: cost.fundingBasis(ctx), assignments: [
      { sourceLine: "Costs!17", workBreakdown: ["Delivery", "Factory testing"], fundingScope: null, eligibility: "unreviewed",
        evidence: null, basis: { kind: "procurement", itemKey: "factory-test" } },
    ] };
    const result = cost.reviewFunding(ctx, { report: estimate, digest: estimateDigest }, { map, digest: cost.fundingMapDigest(map) },
      { report: budget, digest: cost.reportDigest(budget) });
    ctx.report("Funding scope review", { counts: result.counts, declaredEstimateTotals: result.declaredEstimateTotals,
      exactBudget: result.budgetComparison?.overall, receiptId: result.receiptId });
  },
});
