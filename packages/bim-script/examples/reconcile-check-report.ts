// SPDX-License-Identifier: Apache-2.0
// Reconcile a supplied estimate with the approved budget, and check each one's own arithmetic in the same call.
// No model, no rates, no edits. The reports are the synthetic ones on Showcase G-906.
// npm run example -- reconcile-check-report
import { cost, defineScript, type CostReport } from "@permitzip/bim-script";

const usd = (minor: number) => ({ minor, currency: "USD" });
const scope = { projectId: "sample-building", scopeId: "phase-1", basis: "direct-costs-before-tax", currency: "USD" };
const budget: CostReport = { id: "budget-03", revision: "R2", kind: "approved_budget", scope, lines: [
  { category: "03 Concrete", line: "slab-on-grade", sourceLine: "Budget!B12:F12", quantity: 412, unit: "m3", unitRate: usd(18_500), amount: usd(7_622_000) },
  { category: "03 Concrete", line: "footings", sourceLine: "Budget!B13:F13", quantity: 38, unit: "m3", unitRate: usd(21_000), amount: usd(798_000) },
  { category: "03 Concrete", line: "credit-rebar", sourceLine: "Budget!B14:F14", amount: usd(-150_000), deduction: true },
  { category: "03 Concrete", line: "formwork", sourceLine: "Budget!B15:F15", quantity: 120, unit: "m2", unitRate: usd(2_500), amount: usd(300_000) },
  { category: "05 Metals", line: "columns", sourceLine: "Budget!B21:F21", quantity: 640, unit: "ft", unitRate: usd(14_500), amount: usd(9_280_000) },
  { category: "05 Metals", line: "girders", sourceLine: "Budget!B22:F22", quantity: 410, unit: "ft", unitRate: usd(16_000), amount: usd(6_560_000) },
] };
const estimate: CostReport = { id: "est-07", revision: "B", kind: "detail_estimate", scope, lines: [
  // Two digits transposed: 412 m3 at $185.00 is $76,220.00, not $72,620.00.
  { category: "03 Concrete", line: "slab-on-grade", sourceLine: "BOQ!A12:F12", quantity: 412, unit: "m3", unitRate: usd(18_500), amount: usd(7_262_000) },
  { category: "03 Concrete", line: "footings", sourceLine: "BOQ!A13:F13", quantity: 38, unit: "m3", unitRate: usd(21_000), amount: usd(798_000) },
  { category: "03 Concrete", line: "credit-rebar", sourceLine: "BOQ!A14:F14", amount: usd(-150_000), deduction: true },
  // A negative line nobody marked as a deduction.
  { category: "03 Concrete", line: "formwork", sourceLine: "BOQ!A15:F15", quantity: 120, unit: "m2", unitRate: usd(-2_500), amount: usd(-300_000) },
  { category: "05 Metals", line: "columns", sourceLine: "BOQ!A21:F21", quantity: 640, unit: "ft", unitRate: usd(14_500), amount: usd(9_280_000) },
  { category: "05 Metals", line: "girders", sourceLine: "BOQ!A22:F22", quantity: 410, unit: "ft", unitRate: usd(16_000), amount: usd(6_560_000) },
  // The metals subtotal copied in as if it were a line.
  { category: "05 Metals", line: "metals-total", sourceLine: "BOQ!A23:F23", amount: usd(15_840_000) },
] };

// These pins came from the retained structured inputs, not the current comparison run.
const budgetDigest = "sha256:83e33d7f42064da0c3c60ef3b61fd4f5932e68a6b1340fa47fb10c71fdde956f";
const estimateDigest = "sha256:b6b5fce86f0fc75a7717a02c122c640e6a25648fa9bf9a6ba0a9ee9f534951c5";

export default defineScript({
  kind: "layout",
  reads: {},
  parameters: {},
  run(ctx) {
    const result = cost.reconcile({ report: budget, digest: budgetDigest }, { report: estimate, digest: estimateDigest }, {
      roundingTolerance: usd(100),
      // The estimate sheet's own printed subtotals, passed apart from its lines. The concrete one has a typo.
      checkReport: { estimateSubtotals: [
        { category: "03 Concrete", sourceLine: "BOQ!F16", amount: usd(7_160_000) },
        { category: "05 Metals", sourceLine: "BOQ!F24", amount: usd(15_840_000) },
      ] },
    });
    const findings = result.reportChecks.estimate.findings;
    ctx.report("Reconciled, with each report's arithmetic", {
      overall: result.overall.netStatus,
      // Each line's standing beside the estimate's findings on its rows: the arithmetic explains the differences.
      lines: result.lines.map((line) => {
        const rows = line.estimate?.rows.map((row) => row.sourceLine) ?? [];
        return { line: `${line.category} / ${line.line}`, status: line.status, findings: findings.filter((f) => rows.includes(f.sourceLine)).map((f) => f.kind) };
      }),
      arithmetic: { status: result.reportChecks.status, budget: result.reportChecks.budget.status, estimate: result.reportChecks.estimate.counts },
    });
  },
});
