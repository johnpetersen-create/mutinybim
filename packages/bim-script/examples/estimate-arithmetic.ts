// SPDX-License-Identifier: Apache-2.0
// Check a supplied bill of quantities adds up before it is pinned. No model, no rates, no edits.
// npm run example -- estimate-arithmetic
import { cost, defineScript, type CostReport } from "@permitzip/bim-script";

const usd = (minor: number) => ({ minor, currency: "USD" });
const scope = { projectId: "sample-building", scopeId: "phase-1", basis: "direct-costs-before-tax", currency: "USD" };
// A synthetic estimate as structured lines (a script never reads the spreadsheet itself).
const estimate: CostReport = { id: "est-07", revision: "B", kind: "detail_estimate", scope, lines: [
  // 412 m3 at $185.00 is $76,220.00; the sheet printed $72,620.00 (two digits transposed).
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

export default defineScript({
  kind: "layout",
  reads: {},
  parameters: {},
  run(ctx) {
    const check = cost.checkReport(estimate, {
      roundingTolerance: usd(100),
      // The sheet's own printed totals, passed apart from the lines. The concrete one has a typo ($71,600.00 for
      // $76,100.00); the metals one is right, but the copied-in total row makes its lines add up to twice as much.
      subtotals: [
        { category: "03 Concrete", sourceLine: "BOQ!F16", amount: usd(7_160_000) },
        { category: "05 Metals", sourceLine: "BOQ!F24", amount: usd(15_840_000) },
      ],
    });
    ctx.report("Estimate arithmetic", {
      status: check.status,
      counts: check.counts,
      findings: check.findings.map((finding) => ({ kind: finding.kind, severity: finding.severity, sourceLine: finding.sourceLine })),
      subtotals: check.subtotals.map(({ category, sourceLine, status }) => ({ category, sourceLine, status })),
    });
  },
});
