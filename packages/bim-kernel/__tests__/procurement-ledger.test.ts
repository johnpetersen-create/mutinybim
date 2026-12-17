/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { costReportDigest, procurementPlanDigest, reviewProcurementLedger, reviewProcurementScopeSet, type CostReport, type ProcurementLedger, type ProcurementPlan } from "../src";

const scope = { projectId: "example-project", scopeId: "scope-A", basis: "direct", currency: "USD" };
const budget: CostReport = { id: "approved", revision: "01", kind: "approved_budget", scope, lines: [
  { sourceLine: "Budget!8", category: "Testing", line: "Factory testing", amount: { minor: 13000, currency: "USD" } },
  { sourceLine: "Budget!9", category: "Fabrication", line: "Prefabrication", amount: { minor: 35000, currency: "USD" } },
] };
const estimate: CostReport = { ...budget, id: "estimate", revision: "02", kind: "detail_estimate", lines: [
  { ...budget.lines[0]!, sourceLine: "Estimate!14", amount: { minor: 12450, currency: "USD" } },
  { ...budget.lines[1]!, sourceLine: "Estimate!15", objectIds: ["native-beam-1"] },
] };
const pinned = (report: CostReport) => ({ report, digest: costReportDigest(report) });
const b = pinned(budget), e = pinned(estimate);
const plan: ProcurementPlan = {
  format: "mutiny-procurement-plan/v1", id: "ledger-A", revision: "01", priorReceiptId: null, budgetDigest: b.digest, estimateDigest: e.digest,
  schedule: { id: "example-calendar", revision: "01", digest: e.digest }, entries: [{
    itemKey: "factory-test", name: "Factory testing", category: "Testing", budgetLine: "Factory testing", estimateLine: "Estimate!14",
    source: { id: "example-offer", revision: "01", digest: e.digest, sourceLine: "Offer!6" }, exclusionReason: "Workshop only.",
    plannedEvent: { eventId: "workshop-01", sourceLine: "Schedule!4", description: "Witness factory testing", date: { timing: "planned", date: "2027-01-21" } },
  }],
};
const review = (input: ProcurementPlan, previous?: ProcurementLedger) => reviewProcurementLedger(b, e, { plan: input, digest: procurementPlanDigest(input) }, previous);

test("keeps the stable budget, event and exclusion identity through revised source rows, omission and restoration", () => {
  const first = review(plan);
  expect(first).toMatchObject({ rows: [{
    itemKey: "factory-test", standing: "new", scope: { geometry: false, design: false, sheets: false },
    budget: { sourceLine: "Budget!8", amount: { minor: 13000 } }, estimate: { sourceLine: "Estimate!14", amount: { minor: 12450 } },
    event: { eventId: "workshop-01", date: { timing: "planned", date: "2027-01-21" } },
  }], omitted: [] });
  const changedEstimate = pinned({ ...estimate, revision: "03", lines: [{ ...estimate.lines[0]!, sourceLine: "Estimate!28" }, estimate.lines[1]!] });
  const nextPlan: ProcurementPlan = { ...plan, revision: "02", priorReceiptId: first.receiptId, estimateDigest: changedEstimate.digest,
    entries: [{ ...plan.entries[0]!, estimateLine: "Estimate!28", plannedEvent: { ...plan.entries[0]!.plannedEvent,
      sourceLine: "Schedule!7", date: { timing: "estimated_window", earliest: "2027-02-02", latest: "2027-02-06" } } }] };
  const refreshed = reviewProcurementLedger(b, changedEstimate, { plan: nextPlan, digest: procurementPlanDigest(nextPlan) }, first);
  expect(refreshed).toMatchObject({ priorReceiptId: first.receiptId, rows: [{
    itemKey: "factory-test", standing: "retained", estimate: { sourceLine: "Estimate!28" }, event: { eventId: "workshop-01", sourceLine: "Schedule!7" },
  }] });
  expect(first.rows[0]?.estimate.sourceLine).toBe("Estimate!14");
  expect(refreshed.identity).toEqual(first.identity);
  const omitted = review({ ...plan, revision: "03", priorReceiptId: refreshed.receiptId, entries: [] }, refreshed);
  expect(omitted).toMatchObject({ rows: [], omitted: ["factory-test"], identity: [{ itemKey: "factory-test", omitted: true }] });
  const restored = review({ ...plan, revision: "04", priorReceiptId: omitted.receiptId }, omitted);
  expect(restored).toMatchObject({ rows: [{ itemKey: "factory-test", standing: "restored" }], omitted: [] });
  expect(restored.limits.join(" ")).toContain("not completed milestones or payable obligations");
});

test("refuses a stale, fabricated, geometric or backdated-looking substitution for the same procurement identity", () => {
  const first = review(plan), entry = plan.entries[0]!;
  const next = { ...plan, revision: "02", priorReceiptId: first.receiptId };
  expect(() => review(next)).toThrow("exact previous procurement ledger");
  expect(() => review(next, { ...first, omitted: ["fake"] })).toThrow("previous ledger changed");
  expect(() => review({ ...next, entries: [{ ...entry, plannedEvent: { ...entry.plannedEvent, eventId: "different-event" } }] }, first)).toThrow("silently switch");
  expect(() => review({ ...plan, entries: [{ ...entry, category: "Fabrication", budgetLine: "Prefabrication", estimateLine: "Estimate!15" }] })).toThrow("native model record");
  expect(() => reviewProcurementLedger(b, e, { plan: { ...plan, revision: "99" }, digest: procurementPlanDigest(plan) })).toThrow("retained pin");
  expect(() => review({ ...plan, entries: [{ ...entry, plannedEvent: { ...entry.plannedEvent, date: { timing: "estimated_window", earliest: "2027-02-02", latest: "2027-01-28" } } }] })).toThrow("ends before it starts");
  expect(() => review({ ...plan, entries: [entry, { ...entry, itemKey: "unexpected-duplicate" }] })).toThrow("distinct stable item keys");
  expect(() => review({ ...plan, entries: [{ ...entry, plannedEvent: { ...entry.plannedEvent, date: { timing: "planned", date: "2027-02-30" } } }] })).toThrow();
});

test("keeps procurement quantities and inclusive phase bounds separate from native takeoff and fixed budget", () => {
  const entry = plan.entries[0]!;
  const phase = { id: "shop", firstDate: "2027-01-21", lastDate: "2027-01-28", source: { ...entry.source, sourceLine: "Schedule!8" } };
  const quantity = { value: 3, unit: "assembly", source: { ...entry.source, sourceLine: "Offer!8" } } as const;
  const detailed: ProcurementPlan = { ...plan, phases: [phase], entries: [{ ...entry, phaseId: phase.id, quantity }] };
  const first = review(detailed);
  expect(first.rows[0]).toMatchObject({ purchasedQuantity: quantity, phase, phaseStanding: "inside_phase", scope: { geometry: false } });
  const supplierUpdate: ProcurementPlan = { ...detailed, revision: "02", priorReceiptId: first.receiptId,
    entries: [{ ...entry, phaseId: phase.id, source: { ...entry.source, revision: "02" },
      quantity: { ...quantity, value: 7, source: { ...quantity.source, revision: "02" } },
      plannedEvent: { ...entry.plannedEvent, date: { timing: "estimated_window", earliest: "2027-01-28", latest: "2027-01-29" } } }],
  };
  const second = review(supplierUpdate, first);
  expect(second.rows[0]).toMatchObject({ standing: "retained", purchasedQuantity: { value: 7 }, phaseStanding: "crosses_phase_boundary" });
  expect(second.rows[0]?.budget).toEqual(first.rows[0]?.budget);
  expect(second.identity).toEqual(first.identity);
  expect(first.rows[0]?.purchasedQuantity?.value).toBe(3);
  expect(e.report.lines[1]?.objectIds).toEqual(["native-beam-1"]);
  expect(() => review({ ...supplierUpdate, phases: [{ ...phase, id: "unrelated" }] }, first)).toThrow("named phase");
  expect(() => review({ ...supplierUpdate, phases: [{ ...phase, id: "unrelated" }],
    entries: [{ ...supplierUpdate.entries[0]!, phaseId: "unrelated" }] }, first)).toThrow("silently switch");
  expect(() => review({ ...detailed, entries: [{ ...detailed.entries[0]!, quantity: { ...quantity, value: 2.5 } }] })).toThrow("whole counts");
});

test("matching local keys from separate scopes never become a single item", () => {
  const a = review(plan);
  const scopeB = { ...scope, scopeId: "scope-B" };
  const bb = pinned({ ...budget, id: "approved-B", scope: scopeB });
  const ea = pinned({ ...estimate, id: "estimate-B", scope: scopeB });
  const otherPlan: ProcurementPlan = { ...plan, id: "ledger-B", budgetDigest: bb.digest, estimateDigest: ea.digest };
  const other = reviewProcurementLedger(bb, ea, { plan: otherPlan, digest: procurementPlanDigest(otherPlan) });
  const set = reviewProcurementScopeSet([other, a]);
  expect(set.partitions.map((row) => row.items.map((item) => item.identity))).toEqual([
    [{ projectId: scope.projectId, scopeId: "scope-A", itemKey: "factory-test" }],
    [{ projectId: scope.projectId, scopeId: "scope-B", itemKey: "factory-test" }],
  ]);
  expect(reviewProcurementScopeSet([a, other])).toEqual(set);
  expect(() => reviewProcurementScopeSet([a, a])).toThrow("one retained ledger");
  expect(() => reviewProcurementScopeSet([a, { ...other, rows: [] }])).toThrow("retained receipt");
});

test("reserves event IDs for their original item even across an omitted revision", () => {
  const first = review(plan);
  const second = { ...plan, revision: "02", priorReceiptId: first.receiptId };
  const renamed = { ...plan.entries[0]!, itemKey: "other" };
  expect(() => review({ ...second, entries: [renamed] }, first)).toThrow(/event ID/);
  const omitted = review({ ...second, entries: [] }, first);
  const third = { ...plan, revision: "03", priorReceiptId: omitted.receiptId };
  expect(() => review({ ...third, entries: [renamed] }, omitted)).toThrow(/event ID/);
  expect(review(third, omitted).rows[0]?.standing).toBe("restored");
  const other = { ...renamed, plannedEvent: { ...renamed.plannedEvent, eventId: "other-event" } };
  expect(review({ ...third, entries: [other] }, omitted).rows[0]?.standing).toBe("new");
});
