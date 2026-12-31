/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
// #2302: the change order lines a book prices, read by the estimate arithmetic check and the reconciliation.
import { checkCostReport, costReportDigest, pricedDeltaToCostReport, priceQuantityDeltas, reconcileCheckedCostReports, type CostRate, type CostReport, type CostSourceDef, type QuantityDelta, type QuantityDeltaEvidence } from "../src";
import { PackSet } from "../src/packs";

const usd = (minor: number) => ({ minor, currency: "USD" });
const SYSTEM = "firm:csi_2018";
const scope = { projectId: "sample-building", scopeId: "pco-001", basis: "direct-costs-before-tax", currency: "USD" };

const rate = (code: string, measure: string, per: string, minor: number, work?: "demolition"): CostRate => ({
  ...(work ? { work } : {}), classification: { system: SYSTEM, code }, unitRate: usd(minor), measure, per,
  provenance: { ownedBy: { party: "owner-1" }, source: "test rates", date: "2026-12-01" },
});
const book: CostSourceDef = {
  id: "owner-estimate", party: { kind: "owner", id: "owner-1", label: "Owner" }, basis: "estimate", currency: "USD",
  effectiveDate: "2026-12-01", visibility: { kind: "party_only" },
  rates: () => [rate("26 25 00", "qto.length", "ft", 42_000), rate("23 64 26", "qto.count", "ea", 6_800_000), rate("26 24 00", "qto.count", "ea", 450_000, "demolition")],
};
const delta = (code: string, measure: string, unit: string, value: number, label: string, work?: "demolition" | "existing"): QuantityDelta =>
  ({ group: `code:${SYSTEM}:${code}`, classification: { system: SYSTEM, code }, measure, unit, delta: value, label, ...(work ? { work } : {}) });

const deltas = [
  delta("26 25 00", "qto.length", "m", 184 * 0.3048, "+184 ft of busway"),
  delta("23 64 26", "qto.count", "ea", -1, "-1 ea CRAH unit"),
  delta("26 24 00", "qto.count", "ea", 1, "+1 ea switchboard to demolish", "demolition"),
  delta("23 21 13", "qto.length", "ft", 140, "+140 ft CHW piping"),
  delta("08 11 13", "qto.count", "ea", 3, "3 ea doors that stay", "existing"),
];
const priced = priceQuantityDeltas(deltas, PackSet.create([]), book.id, "owner-1", [book]);

describe("pricedDeltaToCostReport", () => {
  it("keeps each priced line's quantity, unit and rate, marks credits as deductions, and names the lines with no amount", () => {
    const pinned = pricedDeltaToCostReport(priced, { id: "pco-001-owner", revision: "1", kind: "approved_budget", scope });
    expect(pinned.digest).toBe(costReportDigest(pinned.report));
    expect(pinned.report.lines).toEqual([
      { category: `code:${SYSTEM}:26 25 00`, line: "+184 ft of busway", sourceLine: "owner-estimate:line 1", quantity: expect.closeTo(184, 9), unit: "ft", unitRate: usd(42_000), amount: usd(7_728_000), classification: { system: SYSTEM, code: "26 25 00" } },
      { category: `code:${SYSTEM}:23 64 26`, line: "-1 ea CRAH unit", sourceLine: "owner-estimate:line 2", quantity: -1, unit: "ea", unitRate: usd(6_800_000), amount: usd(-6_800_000), deduction: true, classification: { system: SYSTEM, code: "23 64 26" } },
      { category: `code:${SYSTEM}:26 24 00`, line: "+1 ea switchboard to demolish", sourceLine: "owner-estimate:line 3", quantity: 1, unit: "ea", unitRate: usd(450_000), amount: usd(450_000), classification: { system: SYSTEM, code: "26 24 00" } },
    ]);
    expect(pinned.notPriced).toEqual([
      { reason: "no_rate", group: `code:${SYSTEM}:23 21 13`, label: "+140 ft CHW piping" },
      { reason: "existing", group: `code:${SYSTEM}:08 11 13`, label: "3 ea doors that stay" },
    ]);
    // The book's own arithmetic adds up, and the credit is not flagged as an unmarked negative.
    expect(checkCostReport(pinned.report, { roundingTolerance: usd(0) })).toMatchObject({ status: "clean", checked: { lines: 3, withQuantity: 3, withRateAndQuantity: 3 } });
  });

  it("lines up with a supplied quote through lineMap, so the quote's arithmetic is checked beside each line's standing", () => {
    const lineMap = {
      "+184 ft of busway": { category: "26 Electrical", line: "busway" },
      "-1 ea CRAH unit": { category: "23 HVAC", line: "crah-credit" },
      "+1 ea switchboard to demolish": { category: "02 Demolition", line: "switchboard" },
    };
    const owner = pricedDeltaToCostReport(priced, { id: "pco-001-owner", revision: "1", kind: "approved_budget", scope, lineMap });
    const quote: CostReport = { id: "pco-001-gc", revision: "A", kind: "detail_estimate", scope, lines: [
      { category: "26 Electrical", line: "busway", sourceLine: "Quote!A4:F4", quantity: 184, unit: "ft", unitRate: usd(42_000), amount: usd(7_278_000) },
      { category: "23 HVAC", line: "crah-credit", sourceLine: "Quote!A5:F5", quantity: -1, unit: "ea", unitRate: usd(6_800_000), amount: usd(-6_800_000) },
      { category: "02 Demolition", line: "switchboard", sourceLine: "Quote!A6:F6", quantity: 1, unit: "ea", unitRate: usd(450_000), amount: usd(450_000) },
      { category: "23 HVAC", line: "chw-piping", sourceLine: "Quote!A7:F7", quantity: 140, unit: "ft", unitRate: usd(19_200), amount: usd(2_688_000) },
    ] };
    const result = reconcileCheckedCostReports(owner, { report: quote, digest: costReportDigest(quote) }, { roundingTolerance: usd(100), checkReport: true });
    expect(result.reportChecks.budget.status).toBe("clean");
    expect(result.reportChecks.estimate.findings.map((f) => [f.kind, f.sourceLine])).toEqual([
      ["amount_mismatch", "Quote!A4:F4"],
      ["negative_not_deduction", "Quote!A5:F5"],
    ]);
    expect(result.lines.map((l) => [l.line, l.status])).toEqual([
      ["switchboard", "match"], ["chw-piping", "missing_budget"], ["crah-credit", "match"], ["busway", "material_difference"],
    ]);
  });

  it("keeps a detailed estimate's explicit lineMap keys, so two lines mapped to one budget line add up against it", () => {
    const lineMap = {
      "+184 ft of busway": { category: "26 Electrical", line: "power distribution" },
      "+1 ea switchboard to demolish": { category: "26 Electrical", line: "power distribution" },
    };
    const estimate = pricedDeltaToCostReport(priced, { id: "pco-001-owner", revision: "1", kind: "detail_estimate", scope, lineMap });
    expect(estimate.report.lines.filter((l) => l.category === "26 Electrical").map((l) => l.line)).toEqual(["power distribution", "power distribution"]);
    const budget: CostReport = { id: "pco-001-budget", revision: "1", kind: "approved_budget", scope, lines: [
      { category: "26 Electrical", line: "power distribution", sourceLine: "Budget!A2", amount: usd(7_728_000 + 450_000) },
    ] };
    const result = reconcileCheckedCostReports({ report: budget, digest: costReportDigest(budget) }, estimate, { roundingTolerance: usd(0) });
    expect(result.lines.filter((l) => l.category === "26 Electrical").map((l) => [l.line, l.status])).toEqual([["power distribution", "match"]]);
  });

  it("numbers a repeated label past one the change order already uses, so every budget row keys once", () => {
    const slabs = priceQuantityDeltas(
      ["slabs", "slabs", "slabs #2"].map((label, i) => delta("26 25 00", "qto.length", "ft", 10 + i, label)),
      PackSet.create([]), book.id, "owner-1", [book],
    );
    const pinned = pricedDeltaToCostReport(slabs, { id: "pco", revision: "1", kind: "approved_budget", scope });
    expect(pinned.report.lines.map((l) => [l.line, l.sourceLine])).toEqual([
      ["slabs", "owner-estimate:line 1"], ["slabs #3", "owner-estimate:line 2"], ["slabs #2", "owner-estimate:line 3"],
    ]);
    expect(checkCostReport(pinned.report, { roundingTolerance: usd(0) }).status).toBe("clean");
    const estimate = pricedDeltaToCostReport(slabs, { id: "pco-gc", revision: "A", kind: "detail_estimate", scope });
    expect(reconcileCheckedCostReports(pinned, estimate, { roundingTolerance: usd(0) }).lines.map((l) => [l.line, l.status]))
      .toEqual(expect.arrayContaining([["slabs", "match"], ["slabs #2", "match"], ["slabs #3", "match"]]));
  });

  it("numbers repeated labels apart, and refuses a currency the report doesn't use", () => {
    const twice = priceQuantityDeltas([deltas[2]!, { ...deltas[2]!, delta: 2 }], PackSet.create([]), book.id, "owner-1", [book]);
    const pinned = pricedDeltaToCostReport(twice, { id: "pco", revision: "1", kind: "detail_estimate", scope });
    expect(pinned.report.lines.map((l) => [l.line, l.sourceLine])).toEqual([
      ["+1 ea switchboard to demolish", "owner-estimate:line 1"], ["+1 ea switchboard to demolish #2", "owner-estimate:line 2"],
    ]);
    expect(() => pricedDeltaToCostReport(priced, { id: "pco", revision: "1", kind: "detail_estimate", scope: { ...scope, currency: "EUR" } }))
      .toThrow("The change order is priced in USD, not EUR. Match currencies before converting it to a cost report.");
  });

  it.each(["approved_budget", "detail_estimate"] as const)("reserves an explicit %s key before naming unmapped rows in either order", (kind) => {
    const category = `code:${SYSTEM}:26 25 00`;
    const lineMap = { quoted: { category, line: "slabs" } };
    const rows = ["slabs", "quoted", "slabs #2"].map((label, i) => delta("26 25 00", "qto.length", "ft", 10 + i, label));
    for (const order of [rows, [...rows].reverse()]) {
      const pricing = priceQuantityDeltas(order, PackSet.create([]), book.id, "owner-1", [book]);
      const pinned = pricedDeltaToCostReport(pricing, { id: "pco", revision: "1", kind, scope, lineMap });
      expect(pinned.report.lines.map(l => [l.quantity, l.line])).toEqual(expect.arrayContaining([
        [10, "slabs #3"], [11, "slabs"], [12, "slabs #2"],
      ]));
      expect(checkCostReport(pinned.report, { roundingTolerance: usd(0) }).status).toBe("clean");
    }
  });

  it("keeps empty and entirely unpriced changes out of the report, with reasons for skipped rows", () => {
    const convert = (rows: QuantityDeltaEvidence[]) => pricedDeltaToCostReport(
      priceQuantityDeltas(rows, PackSet.create([]), book.id, "owner-1", [book]),
      { id: "pco", revision: "1", kind: "approved_budget", scope },
    );
    const empty = convert([]);
    expect(empty.report.lines).toEqual([]);
    expect(empty.notPriced).toEqual([]);
    const skipped = convert([
      delta("23 21 13", "qto.length", "ft", 4, "pipe"),
      { ...delta("26 25 00", "qto.count", "ea", 1, "busway"), alsoMeasured: ["qto.length"] },
      delta("08 11 13", "qto.count", "ea", 1, "door", "existing"),
    ]);
    expect(skipped.report.lines).toEqual([]);
    expect(skipped.notPriced.map(row => [row.label, row.reason])).toEqual([
      ["pipe", "no_rate"], ["busway", "unchanged"], ["door", "existing"],
    ]);
  });

  it("carries classification from priceQuantityDeltas through pricedDeltaToCostReport into checkCostReport and reconcileCheckedCostReports", () => {
    const lineMap = {
      "+184 ft of busway": { category: "26 Electrical", line: "busway" },
      "-1 ea CRAH unit": { category: "23 HVAC", line: "crah-credit" },
      "+1 ea switchboard to demolish": { category: "02 Demolition", line: "switchboard" },
    };
    const owner = pricedDeltaToCostReport(priced, { id: "pco-001-owner", revision: "1", kind: "approved_budget", scope, lineMap });
    expect(owner.report.lines.map((l) => [l.line, l.classification])).toEqual([
      ["busway", { system: SYSTEM, code: "26 25 00" }],
      ["crah-credit", { system: SYSTEM, code: "23 64 26" }],
      ["switchboard", { system: SYSTEM, code: "26 24 00" }],
    ]);
    expect(checkCostReport(owner.report, {
      roundingTolerance: usd(0),
      classification: { expectedSystem: SYSTEM, tables: [{ system: SYSTEM, codes: ["26 25 00", "23 64 26", "26 24 00"] }] },
    })).toMatchObject({ status: "clean", checked: { lines: 3, withClassification: 3 } });

    // Reconcile against a contractor quote where one line has a mismatched code and another has an unknown code.
    const quote: CostReport = {
      id: "pco-001-gc", revision: "A", kind: "detail_estimate", scope, lines: [
        { category: "26 Electrical", line: "busway", sourceLine: "Quote!A4", quantity: 184, unit: "ft", unitRate: usd(42_000), amount: usd(7_728_000), classification: { system: SYSTEM, code: "26 25 00" } },
        { category: "23 HVAC", line: "crah-credit", sourceLine: "Quote!A5", quantity: -1, unit: "ea", unitRate: usd(6_800_000), amount: usd(-6_800_000), deduction: true, classification: { system: SYSTEM, code: "23 99 99" } },
        { category: "02 Demolition", line: "switchboard", sourceLine: "Quote!A6", quantity: 1, unit: "ea", unitRate: usd(450_000), amount: usd(450_000), classification: { system: SYSTEM, code: "26 24 00" } },
      ],
    };
    const reconciled = reconcileCheckedCostReports(owner, { report: quote, digest: costReportDigest(quote) }, {
      roundingTolerance: usd(0),
      checkReport: { classification: { expectedSystem: SYSTEM, tables: [{ system: SYSTEM, codes: ["26 25 00", "23 64 26", "26 24 00"] }] } },
    });
    expect(reconciled.overall.netStatus).toBe("match");
    expect(reconciled.reportChecks.budget.status).toBe("clean");
    expect(reconciled.reportChecks.estimate.findings).toEqual([expect.objectContaining({
      kind: "unknown_classification_code",
      sourceLine: "Quote!A5",
      system: SYSTEM,
      code: "23 99 99",
    })]);
    expect(reconciled.reportChecks.classificationMismatches).toEqual([expect.objectContaining({
      kind: "classification_mismatch",
      line: "crah-credit",
      sourceLine: "Quote!A5",
      budgetSourceLine: "owner-estimate:line 2",
      budgetClassification: { system: SYSTEM, code: "23 64 26" },
      estimateClassification: { system: SYSTEM, code: "23 99 99" },
    })]);

    // Unclassified native-selector delta lines omit classification.
    const nativeBook: CostSourceDef = {
      ...book, id: "native-book",
      rates: () => [{ classId: "test.wall", measure: "qto.length", per: "ft", unitRate: usd(1_000), provenance: { ownedBy: { party: "owner-1" }, source: "native", date: "2026-12-01" } }],
    };
    const nativePriced = priceQuantityDeltas([{ group: "class:test.wall", classId: "test.wall", measure: "qto.length", unit: "ft", delta: 10, label: "+10 ft wall" }], PackSet.create([]), nativeBook.id, "owner-1", [nativeBook]);
    const nativeReport = pricedDeltaToCostReport(nativePriced, { id: "native-pco", revision: "1", kind: "approved_budget", scope });
    expect(nativeReport.report.lines[0]?.classification).toBeUndefined();
  });
});
