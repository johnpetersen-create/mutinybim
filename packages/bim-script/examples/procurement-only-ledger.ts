// SPDX-License-Identifier: Apache-2.0
import { cost, defineScript, type CostReport, type ProcurementPlan } from "@permitzip/bim-script";

const scope = { projectId: "example-project", scopeId: "example-workshop", basis: "direct costs", currency: "USD" };
const budget: CostReport = { id: "sample-budget", revision: "01", kind: "approved_budget", scope, lines: [
  { category: "Testing", line: "Factory testing", sourceLine: "Budget!8", amount: { minor: 13000, currency: "USD" } },
] };
const estimate: CostReport = { ...budget, id: "sample-estimate", revision: "02", kind: "detail_estimate",
  lines: [{ ...budget.lines[0]!, sourceLine: "Estimate!14", amount: { minor: 12500, currency: "USD" } }] };

export default defineScript({
  kind: "layout",
  reads: {},
  parameters: {},
  run(ctx) {
    // These are synthetic inputs. In a real review use pins retained separately.
    const budgetPin = { report: budget, digest: cost.reportDigest(budget) }, estimatePin = { report: estimate, digest: cost.reportDigest(estimate) };
    const plan: ProcurementPlan = {
      format: "mutiny-procurement-plan/v1", id: "example-plan", revision: "01", priorReceiptId: null,
      budgetDigest: budgetPin.digest, estimateDigest: estimatePin.digest,
      schedule: { id: "shop-calendar", revision: "01", digest: "sha256:" + "1".repeat(64) },
      phases: [{ id: "factory", firstDate: "2027-01-21", lastDate: "2027-01-31",
        source: { id: "shop-calendar", revision: "01", digest: "sha256:" + "1".repeat(64), sourceLine: "Schedule!8" } }],
      entries: [{ itemKey: "factory-test", name: "Factory testing", category: "Testing", budgetLine: "Factory testing", estimateLine: "Estimate!14",
        source: { id: "sample-offer", revision: "03", digest: "sha256:" + "2".repeat(64), sourceLine: "Offer!6" },
        exclusionReason: "Workshop activity with no building geometry.", phaseId: "factory",
        quantity: { value: 2, unit: "each", source: { id: "sample-offer", revision: "03", digest: "sha256:" + "2".repeat(64), sourceLine: "Offer!7" } },
        plannedEvent: { eventId: "workshop-test", sourceLine: "Schedule!12", description: "Witness factory testing", date: { timing: "planned", date: "2027-01-28" } } }],
    };
    const ledger = cost.reviewProcurement(budgetPin, estimatePin, { plan, digest: cost.procurementPlanDigest(plan) });
    ctx.report("Procurement-only planning", { rows: ledger.rows.map(({ itemKey, scope: rowScope, event, purchasedQuantity, phaseStanding }) =>
      ({ itemKey, scope: rowScope, event, purchasedQuantity, phaseStanding })), receiptId: ledger.receiptId });
    const anotherScope = { ...scope, scopeId: "another-workshop" };
    const altBudget = { ...budget, id: "alternate-budget", scope: anotherScope };
    const altEstimate = { ...estimate, id: "alternate-estimate", scope: anotherScope };
    const budget2 = { report: altBudget, digest: cost.reportDigest(altBudget) }, estimate2 = { report: altEstimate, digest: cost.reportDigest(altEstimate) };
    const plan2 = { ...plan, id: "alternate-plan", budgetDigest: budget2.digest, estimateDigest: estimate2.digest };
    const other = cost.reviewProcurement(budget2, estimate2, { plan: plan2, digest: cost.procurementPlanDigest(plan2) });
    ctx.report("Independent purchase scopes", cost.reviewProcurementScopeSet([ledger, other]));
  },
});
