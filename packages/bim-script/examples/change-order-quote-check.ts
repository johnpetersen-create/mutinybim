// SPDX-License-Identifier: Apache-2.0
// Check a contractor's priced change order quote against the owner's own pricing of the same change order lines.
// The owner prices the shared quantity lines with cost.priceDelta, turns them into a report with cost.fromPricedDelta,
// and reconciles it with the quote with checkReport on. Synthetic books and quote; nothing is stored in the model.
// npm run example -- change-order-quote-check
import { cost, defineScript, type CostReport, type CostSourceDef } from "@permitzip/bim-script";

const usd = (minor: number) => ({ minor, currency: "USD" });
const code = (c: string) => ({ group: `code:firm:csi_2018:${c}`, classification: { system: "firm:csi_2018", code: c } });

// The change order's shared lines: quantities only. The last one takes cable tray off, so it is a credit.
const deltas = [
  { ...code("26 25 00"), measure: "qto.length", unit: "ft", delta: 184, label: "+184 ft of 26 25 00 (2N overhead busway)" },
  { ...code("23 64 26"), measure: "qto.count", unit: "ea", delta: 2, label: "+2 ea of 23 64 26 (300 kW CRAH units)" },
  { ...code("23 21 13"), measure: "qto.length", unit: "ft", delta: 140, label: "+140 ft of 23 21 13 (CHW header piping)" },
  { ...code("26 05 36"), measure: "qto.length", unit: "ft", delta: -60, label: "-60 ft of 26 05 36 (cable tray taken off)" },
];

// The owner's own synthetic book. It has no rate for the CHW piping.
const ownerBook: CostSourceDef = {
  id: "owner-estimate", party: { kind: "owner", id: "owner-1", label: "Campus Owner" }, basis: "estimate", currency: "USD",
  effectiveDate: "2026-12-01", visibility: { kind: "party_only" },
  rates: () => ([["26 25 00", "qto.length", "ft", 40_500], ["23 64 26", "qto.count", "ea", 6_650_000], ["26 05 36", "qto.length", "ft", 9_000]] as const)
    .map(([c, measure, per, minor]) => ({ classification: { system: "firm:csi_2018", code: c }, measure, per, unitRate: usd(minor),
      provenance: { ownedBy: { party: "owner-1" }, source: "owner-estimate", date: "2026-12-01" } })),
};

const scope = { projectId: "sample-campus", scopeId: "pco-001", basis: "direct-costs-before-tax", currency: "USD" };
// The contractor's quote for the same change order, as structured lines.
const quote: CostReport = { id: "pco-001-quote", revision: "A", kind: "detail_estimate", scope, lines: [
  // Two digits transposed: 184 ft at $405.00 is $74,520.00, not $75,420.00.
  { category: "26 Electrical", line: "busway", sourceLine: "Quote!A4:F4", quantity: 184, unit: "ft", unitRate: usd(40_500), amount: usd(7_542_000) },
  { category: "23 HVAC", line: "crah-units", sourceLine: "Quote!A5:F5", quantity: 2, unit: "ea", unitRate: usd(6_650_000), amount: usd(13_300_000) },
  { category: "23 HVAC", line: "chw-piping", sourceLine: "Quote!A6:F6", quantity: 140, unit: "ft", unitRate: usd(19_200), amount: usd(2_688_000) },
  // A credit nobody marked as a deduction.
  { category: "26 Electrical", line: "cable-tray-credit", sourceLine: "Quote!A7:F7", quantity: -60, unit: "ft", unitRate: usd(9_000), amount: usd(-540_000) },
] };
// Pinned from the retained copy of the quote, not from this run.
const quoteDigest = "sha256:38cc930f037fa2701579e3a4d0c4ee9ae2789cc9f3ce510b48d79b5c8b96aaf1";

export default defineScript({
  kind: "layout",
  reads: {},
  parameters: {},
  run(ctx) {
    const priced = cost.priceDelta(ctx, deltas, ownerBook.id, "owner-1", { sources: [ownerBook] });
    // Key the owner's lines as the quote's, so the two line up.
    const owner = cost.fromPricedDelta(priced, { id: "pco-001-owner", revision: "1", kind: "approved_budget", scope, lineMap: {
      [deltas[0]!.label]: { category: "26 Electrical", line: "busway" },
      [deltas[1]!.label]: { category: "23 HVAC", line: "crah-units" },
      [deltas[2]!.label]: { category: "23 HVAC", line: "chw-piping" },
      [deltas[3]!.label]: { category: "26 Electrical", line: "cable-tray-credit" },
    } });
    const result = cost.reconcile(owner, { report: quote, digest: quoteDigest }, { roundingTolerance: usd(100), checkReport: true });
    // With checkReport the result carries each report's arithmetic in reportChecks.
    if (!("reportChecks" in result)) throw new Error("Pass checkReport to cost.reconcile to check the quote's arithmetic.");
    const findings = result.reportChecks.estimate.findings;
    ctx.report("Change order quote, checked", {
      // Each line's standing beside the quote's own arithmetic on its rows.
      lines: result.lines.map((line) => {
        const rows = line.estimate?.rows.map((row) => row.sourceLine) ?? [];
        return { line: `${line.category} / ${line.line}`, status: line.status, findings: findings.filter((f) => rows.includes(f.sourceLine)).map((f) => f.kind) };
      }),
      // The owner's pricing adds up and its credit is a marked deduction; a line its book can't price is named, never $0.
      ownerArithmetic: result.reportChecks.budget.status,
      ownerNotPriced: owner.notPriced.map((l) => `${l.label} (${l.reason})`),
      quoteArithmetic: result.reportChecks.estimate.counts,
    });
  },
});
