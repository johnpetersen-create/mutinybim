/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { checkCostReport, CLASSIFICATION_POINT, costReportDigest, reconcileCheckedCostReports, reconcileCostReports, type CostReport, type CostReportLine } from "../src";
import { contribute, definePack, PackSet, withPackSet } from "../src/packs";

const usd = (minor: number) => ({ minor, currency: "USD" });
const scope = { projectId: "sample-warehouse", scopeId: "phase-1", basis: "direct-before-tax", currency: "USD" };
const estimate = (lines: readonly CostReportLine[]): CostReport => ({ id: "detail", revision: "R5", kind: "detail_estimate", scope, lines });
const row = (sourceLine: string, line: string, minor: number, extra: Partial<CostReportLine> = {}, category = "03"): CostReportLine =>
  ({ category, line, sourceLine, amount: usd(minor), ...extra });
const check = (report: CostReport, minor = 100, subtotals?: Parameters<typeof checkCostReport>[1]["subtotals"]) =>
  checkCostReport(report, { roundingTolerance: usd(minor), ...(subtotals ? { subtotals } : {}) });

it("finds no problem in a report without quantity fields, and its digest is the one it had before", () => {
  const lines = [row("BOQ!A12", "slab", 7_622_000), row("BOQ!A13", "rebar", 1_500_000)];
  const report = estimate(lines);
  const result = check(report);
  expect(result).toMatchObject({ status: "clean", findings: [], subtotals: [], checked: { lines: 2, withQuantity: 0, withRateAndQuantity: 0 } });
  // The budget-reconciliation example's pin, fixed before the optional fields existed: an old report pins as it did.
  const retained: CostReport = { id: "approved-budget", revision: "R2", kind: "approved_budget",
    scope: { projectId: "sample-building", scopeId: "phase-1", basis: "direct-costs-before-tax", currency: "USD" }, lines: [
      { category: "Shell", line: "Framing", sourceLine: "Budget!B12:F12", amount: usd(10000) },
      { category: "Shell", line: "Lining", sourceLine: "Budget!B13:F13", amount: usd(1000) },
      { category: "Services", line: "Equipment", sourceLine: "Budget!B17:F17", amount: usd(2000) },
    ] };
  expect(costReportDigest(retained)).toBe("sha256:f8c4ad76c3749f0aaebc68f126f2e6fc623c24dcc1f9406c271d0462ca0bbef6");
  expect(check(retained).status).toBe("clean");
});

it("flags quantity times rate that differs from the amount beyond the tolerance, and accepts it inside", () => {
  const transposed = row("BOQ!A12", "slab", 7_262_000, { quantity: 412, unit: "m3", unitRate: usd(18_500) });
  const close = row("BOQ!A14", "topping", 50_050, { quantity: 2.5, unit: "m3", unitRate: usd(20_000) });
  const result = check(estimate([transposed, close]));
  expect(result.findings).toEqual([{
    kind: "amount_mismatch", severity: "error", sourceLine: "BOQ!A12", category: "03", line: "slab",
    expected: usd(7_622_000), stated: usd(7_262_000), difference: usd(-360_000),
  }]);
  expect(result.checked).toEqual({ lines: 2, withQuantity: 2, withRateAndQuantity: 2 });
  expect(check(estimate([close]), 0).findings.map((f) => f.kind)).toEqual(["amount_mismatch"]);
  // Without a rate the product is not checked.
  expect(check(estimate([row("BOQ!A15", "fill", 999, { quantity: 3, unit: "m3" })])).status).toBe("clean");
});

it("names a quantity without a unit, or with a unit bim-units does not know", () => {
  const result = check(estimate([row("r1", "a", 100, { quantity: 1 }), row("r2", "b", 2_000, { quantity: 1, unit: "cubes" }), row("r3", "c", 50_000, { quantity: 1, unit: "yd3" })]));
  expect(result.findings).toEqual([
    expect.objectContaining({ kind: "unit_missing", sourceLine: "r1", reason: "no_unit" }),
    expect.objectContaining({ kind: "unit_missing", sourceLine: "r2", reason: "unknown_unit", unit: "cubes" }),
  ]);
});

it("accepts a marked deduction and flags an unmarked negative amount or quantity", () => {
  const result = check(estimate([
    row("r1", "slab", 500_000),
    row("r2", "credit-rebar", -150_000, { deduction: true }),
    row("r3", "typo", -20_000),
    row("r4", "returned", 1_000, { quantity: -2, unit: "ea" }),
  ]));
  expect(result.findings).toEqual([
    expect.objectContaining({ kind: "negative_not_deduction", sourceLine: "r3", fields: ["amount"] }),
    expect.objectContaining({ kind: "negative_not_deduction", sourceLine: "r4", fields: ["quantity"] }),
  ]);
});

it("warns about a row equal to the sum of the other rows in its category and names them", () => {
  const result = check(estimate([row("r1", "a", 1_000), row("r2", "b", 2_000), row("r9", "sub", 3_050), row("s1", "other", 3_000, {}, "05")]));
  expect(result.findings).toEqual([{
    kind: "possible_subtotal", severity: "warning", sourceLine: "r9", category: "03", line: "sub", matches: ["r1", "r2"], sumOfMatches: usd(3_000),
  }]);
  expect(result.status).toBe("findings");
  // Two equal rows are not a subtotal of one row.
  expect(check(estimate([row("r1", "a", 1_000), row("r2", "b", 1_000)])).status).toBe("clean");
});

it("checks printed subtotals against their rows, and keeps offsetting category errors visible under a balanced total", () => {
  const report = estimate([row("r1", "a", 1_000), row("r2", "b", 2_000), row("s1", "c", 4_000, {}, "05"), row("s2", "d", 5_000, {}, "05")]);
  const result = check(report, 1, [
    { category: "03", sourceLine: "BOQ!F20", amount: usd(3_100) },
    { category: "05", sourceLine: "BOQ!F30", amount: usd(8_900) },
    { sourceLine: "BOQ!F40", amount: usd(12_000) },
  ]);
  expect(result.subtotals.map((s) => [s.sourceLine, s.status, s.computed.minor, s.difference.minor])).toEqual([
    ["BOQ!F20", "material_difference", 3_000, 100], ["BOQ!F30", "material_difference", 9_000, -100], ["BOQ!F40", "match", 12_000, 0],
  ]);
  expect(result.findings.map((f) => [f.kind, f.sourceLine])).toEqual([["subtotal_mismatch", "BOQ!F20"], ["subtotal_mismatch", "BOQ!F30"]]);
  expect(check(report, 1, [{ category: "03", sourceLine: "BOQ!F20", amount: usd(3_001) }]).subtotals[0]?.status).toBe("within_rounding");
});

it("refuses a source row used as a leaf and a subtotal, a repeated subtotal, other currencies and an unclear tolerance", () => {
  const report = estimate([row("r1", "a", 1_000), row("r2", "b", 2_000)]);
  expect(() => check(report, 1, [{ category: "03", sourceLine: "r2", amount: usd(3_000) }])).toThrow(/leaf row and as a printed subtotal/);
  expect(() => check(report, 1, [{ category: "03", sourceLine: "F1", amount: usd(3_000) }, { sourceLine: "F1", amount: usd(3_000) }])).toThrow(/more than once/);
  expect(() => check(report, 1, [{ category: "03", sourceLine: "F1", amount: usd(3_000) }, { category: "03", sourceLine: "F2", amount: usd(3_000) }])).toThrow(/one printed subtotal for 03/);
  expect(() => check(report, 1, [{ sourceLine: "F1", amount: { minor: 3_000, currency: "EUR" } }])).toThrow(/report's currency/);
  expect(() => check(estimate([row("r1", "a", 100, { quantity: 1, unit: "ea", unitRate: { minor: 100, currency: "EUR" } })]))).toThrow(/unit rate at r1/);
  expect(() => checkCostReport(report, { roundingTolerance: { minor: 1, currency: "EUR" } })).toThrow(/tolerance/);
  expect(() => check(estimate([row("r1", "a", 1), row("r1", "b", 2)]))).toThrow(/more than once/);
});

it("leaves the report unchanged and reconciliation still reads lines with quantity fields", () => {
  const lines = [row("r1", "slab", 7_622_000, { quantity: 412, unit: "m3", unitRate: usd(18_500) }), row("r2", "credit", -150_000, { deduction: true })];
  const detail = estimate(lines);
  const before = JSON.stringify(detail);
  check(detail);
  expect(JSON.stringify(detail)).toBe(before);
  const budget: CostReport = { ...detail, id: "approved", kind: "approved_budget", lines: [row("b1", "slab", 7_622_000), row("b2", "credit", -150_000)] };
  const result = reconcileCostReports({ report: budget, digest: costReportDigest(budget) }, { report: detail, digest: costReportDigest(detail) }, { roundingTolerance: usd(0) });
  expect(result.overall.netStatus).toBe("match");
  expect(costReportDigest(detail)).not.toBe(costReportDigest(estimate([row("r1", "slab", 7_622_000), row("r2", "credit", -150_000)])));
});

it("uses decimal half-cent rounding consistently for charges and credits", () => {
  const lines = [1, -1].map((sign) => row(String(sign), String(sign), 101 * sign,
    { quantity: 1.005 * sign, unitRate: usd(100), unit: "m", deduction: true }));
  expect(check(estimate(lines), 0).findings).toEqual([]);
});

it("checks a large single category without repeatedly adding its rows", () => {
  const lines = Array.from({ length: 10_000 }, (_, i) => row(String(i), String(i), i + 1));
  expect(check(estimate(lines), 0).findings).toEqual([]);
});

it("keeps complete subtotal evidence linear even when all 10,000 zero rows match", () => {
  const lines = Array.from({ length: 10_000 }, (_, i) => row(`r${i}`, `item ${i}`, 0));
  const result = check(estimate(lines), 0);
  expect(result.counts.possible_subtotal).toBe(10_000);
  expect(result.subtotalSources).toEqual([{ category: "03", sourceLines: lines.map((r) => r.sourceLine) }]);
  expect(result.findings[0]).toMatchObject({ matches: { categoryIndex: 0, exclude: "r0" } });
  expect(result.findings.at(-1)).toMatchObject({ matches: { categoryIndex: 0, exclude: "r9999" } });
  expect(JSON.stringify(result).length).toBeLessThan(3_000_000);
});

describe("checkReport on a reconciliation (#2302)", () => {
  const budgetReport: CostReport = { id: "budget", revision: "R2", kind: "approved_budget", scope, lines: [
    row("Budget!B12", "slab", 7_700_000), row("Budget!B13", "rebar", 1_500_000),
  ] };
  // The estimate's slab amount has two digits transposed, and its rebar credit is not marked as one.
  const estimateReport = estimate([
    row("BOQ!A12", "slab", 7_262_000, { quantity: 412, unit: "m3", unitRate: usd(18_500) }),
    row("BOQ!A13", "rebar", 1_650_000), row("BOQ!A14", "rebar", -150_000),
  ]);
  const pin = (report: CostReport) => ({ report, digest: costReportDigest(report) });
  const tolerance = usd(100);

  it("carries each report's arithmetic beside standings that are the same as without it", () => {
    const misspelled = { roundingTolerance: tolerance, checkReports: true };
    expect(() => reconcileCheckedCostReports(pin(budgetReport), pin(estimateReport), misspelled)).toThrow(/checkReports.*checkReport/);
    const plain = reconcileCostReports(pin(budgetReport), pin(estimateReport), { roundingTolerance: tolerance });
    const checked = reconcileCheckedCostReports(pin(budgetReport), pin(estimateReport), { roundingTolerance: tolerance, checkReport: true });
    const { reportChecks, ...standings } = checked;
    expect(standings).toEqual(plain);
    expect(reportChecks.status).toBe("findings");
    expect(reportChecks.budget).toEqual(checkCostReport(budgetReport, { roundingTolerance: tolerance }));
    expect(reportChecks.estimate).toEqual(checkCostReport(estimateReport, { roundingTolerance: tolerance }));
    expect(reportChecks.estimate.findings.map((f) => [f.kind, f.sourceLine])).toEqual([["amount_mismatch", "BOQ!A12"], ["negative_not_deduction", "BOQ!A14"]]);
    expect(reportChecks.budget.status).toBe("clean");
  });

  it("returns the plain reconciliation without the option, and checks each report's printed subtotals with it", () => {
    expect(reconcileCheckedCostReports(pin(budgetReport), pin(estimateReport), { roundingTolerance: tolerance })).not.toHaveProperty("reportChecks");
    const { reportChecks } = reconcileCheckedCostReports(pin(budgetReport), pin(estimateReport), { roundingTolerance: tolerance, checkReport: {
      budgetSubtotals: [{ sourceLine: "Budget!B20", amount: usd(9_200_000) }],
      estimateSubtotals: [{ category: "03", sourceLine: "BOQ!F20", amount: usd(9_000_000) }],
    } });
    expect(reportChecks.budget.subtotals).toEqual([expect.objectContaining({ sourceLine: "Budget!B20", status: "match" })]);
    expect(reportChecks.estimate.findings.at(-1)).toMatchObject({ kind: "subtotal_mismatch", sourceLine: "BOQ!F20", difference: usd(238_000) });
    const clean = reconcileCheckedCostReports(pin(budgetReport), pin(estimate(budgetReport.lines)), { roundingTolerance: tolerance, checkReport: true });
    expect(clean.reportChecks.status).toBe("clean");
  });

  it("reads a caller's pinned report, digest and subtotal list only once", () => {
    let reports = 0, pins = 0, lists = 0, amounts = 0;
    const digest = costReportDigest(estimateReport);
    const result = reconcileCheckedCostReports(pin(budgetReport), {
      get report() { return ++reports === 1 ? estimateReport : estimate(budgetReport.lines); },
      get digest() { return ++pins <= 2 ? digest : costReportDigest(budgetReport); },
    }, { roundingTolerance: { currency: "USD", get minor() { return ++amounts === 1 ? 100 : 1_000_000; } }, checkReport: {
      get estimateSubtotals() { return ++lists === 1 ? [{ sourceLine: "BOQ!F20", amount: usd(9_000_000) }] : []; },
    } });
    expect(result.reportChecks.estimate.findings.map((f) => f.kind)).toEqual(["amount_mismatch", "negative_not_deduction", "subtotal_mismatch"]);
    expect(result.estimate.digest).toBe(digest);
    expect(result.roundingTolerance).toEqual(tolerance);
    expect([reports, pins, lists, amounts]).toEqual([1, 1, 1, 1]);
  });

  it("refuses an unclear option, and says which report a check refused", () => {
    // JavaScript callers can omit the options object entirely.
    for (const options of [undefined, null]) {
      expect(() => reconcileCheckedCostReports(pin(budgetReport), pin(estimateReport), options as unknown as Parameters<typeof reconcileCheckedCostReports>[2]))
        .toThrow(/explicit non-negative tolerance/);
    }
    const bad = { roundingTolerance: tolerance, checkReport: "yes" } as unknown as Parameters<typeof reconcileCheckedCostReports>[2];
    expect(() => reconcileCheckedCostReports(pin(budgetReport), pin(estimateReport), bad)).toThrow(/Give checkReport as true/);
    expect(() => reconcileCheckedCostReports(pin(budgetReport), pin(estimateReport), { roundingTolerance: tolerance, checkReport: {
      estimateSubtotals: [{ sourceLine: "BOQ!A13", amount: usd(1) }],
    } })).toThrow(/^Checking the detailed estimate: BOQ!A13 is cited as a leaf row and as a printed subtotal/);
    // A report that no longer matches its pin is refused by the reconciliation before any check.
    expect(() => reconcileCheckedCostReports(pin(budgetReport), { report: estimateReport, digest: costReportDigest(budgetReport) }, { roundingTolerance: tolerance, checkReport: true }))
      .toThrow(/no longer matches its pinned report/);
  });
});

describe("classification check on cost report lines (#2302)", () => {
  const CSI = "firm:csi_2018";
  const UF = "firm:uniformat_ii";
  const pin = (report: CostReport) => ({ report, digest: costReportDigest(report) });
  const csiTable = {
    system: CSI,
    codes: [
      { code: "03 30 00", label: "Cast-in-Place Concrete" },
      { code: "05 12 00", label: "Structural Steel Framing" },
      "26 25 00",
    ],
  };

  it("passes cleanly when every line carries a valid classification code in the expected system and table", () => {
    const report = estimate([
      row("BOQ!A12", "slab", 7_622_000, { quantity: 412, unit: "m3", unitRate: usd(18_500), classification: { system: CSI, code: "03 30 00" } }),
      row("BOQ!A21", "columns", 9_280_000, { quantity: 640, unit: "ft", unitRate: usd(14_500), classification: { system: CSI, code: "05 12 00" } }, "05"),
    ]);
    const result = checkCostReport(report, {
      roundingTolerance: usd(0),
      classification: { expectedSystem: CSI, tables: [csiTable] },
    });
    expect(result.status).toBe("clean");
    expect(result.findings).toEqual([]);
    expect(result.checked).toEqual({ lines: 2, withQuantity: 2, withRateAndQuantity: 2, withClassification: 2 });
    expect(result.counts).toMatchObject({
      malformed_classification: 0,
      missing_classification: 0,
      mixed_classification_system: 0,
      unknown_classification_code: 0,
    });
    // Canonical digest changes when a classification code is added or changed, while uncoded reports remain identical.
    const uncoded = estimate(report.lines.map(({ classification: _c, ...rest }) => rest));
    expect(costReportDigest(report)).not.toBe(costReportDigest(uncoded));
  });

  it("flags missing_classification when required, and skips uncoded rows when required is false", () => {
    const report = estimate([
      row("BOQ!A12", "slab", 100_000, { classification: { system: CSI, code: "03 30 00" } }),
      row("BOQ!A13", "rebar", 50_000),
    ]);
    const withTrue = checkCostReport(report, { roundingTolerance: usd(0), classification: true });
    expect(withTrue.status).toBe("findings");
    expect(withTrue.counts.missing_classification).toBe(1);
    expect(withTrue.findings).toEqual([expect.objectContaining({
      kind: "missing_classification",
      severity: "error",
      sourceLine: "BOQ!A13",
      category: "03",
      line: "rebar",
      system: null,
      code: null,
    })]);

    const withExpected = checkCostReport(report, { roundingTolerance: usd(0), classification: { expectedSystem: CSI } });
    expect(withExpected.findings).toEqual([expect.objectContaining({
      kind: "missing_classification",
      sourceLine: "BOQ!A13",
      system: CSI,
      code: null,
    })]);

    const optional = checkCostReport(report, { roundingTolerance: usd(0), classification: { required: false, expectedSystem: CSI, tables: [csiTable] } });
    expect(optional.status).toBe("clean");
    expect(optional.checked.withClassification).toBe(1);
  });

  it("flags malformed_classification using the kernel's canonical system and code rules", () => {
    const report = estimate([
      row("r1", "empty-system", 100, { classification: { system: "", code: "03 30 00" } }),
      row("r2", "empty-code", 200, { classification: { system: CSI, code: "   " } }),
      row("r3", "bad-system-id", 300, { classification: { system: "CSI 2018!", code: "03 30 00" } }),
      row("r4", "padded", 400, { classification: { system: ` ${CSI}`, code: "03 30 00 " } }),
      row("r5", "too-long-code", 500, { classification: { system: CSI, code: "X".repeat(65) } }),
    ]);
    // Checked automatically whenever classification refs are present on lines.
    const result = check(report, 0);
    expect(result.status).toBe("findings");
    expect(result.counts.malformed_classification).toBe(5);
    expect(result.findings.map((f) => [f.kind, f.sourceLine])).toEqual([
      ["malformed_classification", "r1"],
      ["malformed_classification", "r2"],
      ["malformed_classification", "r3"],
      ["malformed_classification", "r4"],
      ["malformed_classification", "r5"],
    ]);
    for (const f of result.findings) {
      if (f.kind === "malformed_classification") {
        expect(f.reason.length).toBeGreaterThan(0);
      }
    }
  });

  it("flags mixed_classification_system across lines and against expectedSystem, and allows opt-out via singleSystem: false", () => {
    const report = estimate([
      row("r1", "slab", 100, { classification: { system: CSI, code: "03 30 00" } }),
      row("r2", "footing", 200, { classification: { system: UF, code: "A1010" } }),
    ]);
    const implicit = check(report, 0);
    expect(implicit.findings).toEqual([expect.objectContaining({
      kind: "mixed_classification_system",
      severity: "error",
      sourceLine: "r2",
      category: "03",
      line: "footing",
      system: UF,
      code: "A1010",
      expectedSystem: CSI,
    })]);

    const explicit = checkCostReport(report, { roundingTolerance: usd(0), classification: { expectedSystem: UF } });
    expect(explicit.findings).toEqual([expect.objectContaining({
      kind: "mixed_classification_system",
      sourceLine: "r1",
      system: CSI,
      code: "03 30 00",
      expectedSystem: UF,
    })]);

    const allowed = checkCostReport(report, { roundingTolerance: usd(0), classification: { singleSystem: false } });
    expect(allowed.status).toBe("clean");
  });

  it("flags unknown_classification_code against a caller-supplied table and against a loaded closed model system", () => {
    const report = estimate([
      row("r1", "slab", 100, { classification: { system: CSI, code: "03 30 00" } }),
      row("r2", "mystery", 200, { classification: { system: CSI, code: "99 99 99" } }),
    ]);
    const result = checkCostReport(report, {
      roundingTolerance: usd(0),
      classification: { expectedSystem: CSI, tables: [csiTable] },
    });
    expect(result.counts.unknown_classification_code).toBe(1);
    expect(result.findings).toEqual([expect.objectContaining({
      kind: "unknown_classification_code",
      severity: "error",
      sourceLine: "r2",
      category: "03",
      line: "mystery",
      system: CSI,
      code: "99 99 99",
    })]);

    // Loaded closed pack classification system via activePackSet() / readCode()
    const closedPack = PackSet.create([definePack({ id: "acme", name: "Acme codes", version: "1.0.0", kernel: "^1.0.0" }, [
      contribute(CLASSIFICATION_POINT, [{
        id: "acme.codes",
        label: "Acme Cost Codes",
        version: "2026",
        licenceNote: "Test fixture",
        codes: [{ code: "A-100", label: "Site" }],
      }]),
    ])]);
    const modelChecked = withPackSet(closedPack, () => checkCostReport(estimate([
      row("m1", "site", 100, { classification: { system: "acme.codes", code: "A-100" } }),
      row("m2", "bad", 200, { classification: { system: "acme.codes", code: "Z-999" } }),
    ]), { roundingTolerance: usd(0) }));
    expect(modelChecked.counts.unknown_classification_code).toBe(1);
    expect(modelChecked.findings[0]).toMatchObject({
      kind: "unknown_classification_code",
      sourceLine: "m2",
      system: "acme.codes",
      code: "Z-999",
    });
  });

  it("refuses unknown options and invalid classification configuration", () => {
    const report = estimate([row("r1", "slab", 100)]);
    expect(() => checkCostReport(report, { roundingTolerance: usd(0), classifcation: true } as unknown as Parameters<typeof checkCostReport>[1]))
      .toThrow(/Unknown cost\.checkReport option "classifcation"/);
    expect(() => checkCostReport(report, { roundingTolerance: usd(0), classification: { expectedSystem: "Not A System!" } }))
      .toThrow(/classification option/);
    expect(() => checkCostReport(report, { roundingTolerance: usd(0), classification: { tables: [csiTable, csiTable] } }))
      .toThrow(/more than once/);
  });

  it("surfaces classification findings and matched-line classificationMismatches in reconcileCheckedCostReports without altering standings", () => {
    const budgetReport: CostReport = {
      id: "budget-c", revision: "R1", kind: "approved_budget", scope, lines: [
        row("Budget!B12", "slab", 7_622_000, { classification: { system: CSI, code: "03 30 00" } }),
        row("Budget!B21", "columns", 9_280_000, { classification: { system: CSI, code: "05 12 00" } }, "05"),
      ],
    };
    const estimateReport = estimate([
      row("BOQ!A12", "slab", 7_622_000, { classification: { system: CSI, code: "03 30 00" } }),
      // Same line key and matching amount, but conflicting classification code!
      row("BOQ!A21", "columns", 9_280_000, { classification: { system: CSI, code: "26 25 00" } }, "05"),
    ]);
    const plain = reconcileCostReports(pin(budgetReport), pin(estimateReport), { roundingTolerance: usd(0) });
    const checked = reconcileCheckedCostReports(pin(budgetReport), pin(estimateReport), {
      roundingTolerance: usd(0),
      checkReport: { classification: { expectedSystem: CSI, tables: [csiTable] } },
    });
    const { reportChecks, ...standings } = checked;
    expect(standings).toEqual(plain);
    expect(standings.overall.netStatus).toBe("match");
    expect(reportChecks.budget.status).toBe("clean");
    expect(reportChecks.estimate.status).toBe("clean");
    expect(reportChecks.status).toBe("findings");
    expect(reportChecks.classificationMismatches).toEqual([expect.objectContaining({
      kind: "classification_mismatch",
      severity: "error",
      category: "05",
      line: "columns",
      sourceLine: "BOQ!A21",
      budgetSourceLine: "Budget!B21",
      system: CSI,
      code: "26 25 00",
      budgetClassification: { system: CSI, code: "05 12 00" },
      estimateClassification: { system: CSI, code: "26 25 00" },
    })]);

    // When both sides carry matching codes, reportChecks is clean and classificationMismatches is empty.
    const matchingEstimate = estimate([
      row("BOQ!A12", "slab", 7_622_000, { classification: { system: CSI, code: "03 30 00" } }),
      row("BOQ!A21", "columns", 9_280_000, { classification: { system: CSI, code: "05 12 00" } }, "05"),
    ]);
    const clean = reconcileCheckedCostReports(pin(budgetReport), pin(matchingEstimate), {
      roundingTolerance: usd(0),
      checkReport: { classification: { expectedSystem: CSI, tables: [csiTable] } },
    });
    expect(clean.reportChecks.status).toBe("clean");
    expect(clean.reportChecks.classificationMismatches).toEqual([]);

    // One-sided uncoded estimate is ignored under plain checkReport: true, but flagged under classification: true.
    const uncodedEstimate = estimate([
      row("BOQ!A12", "slab", 7_622_000),
      row("BOQ!A21", "columns", 9_280_000, {}, "05"),
    ]);
    const lenient = reconcileCheckedCostReports(pin(budgetReport), pin(uncodedEstimate), { roundingTolerance: usd(0), checkReport: true });
    expect(lenient.reportChecks.status).toBe("clean");
    expect(lenient.reportChecks.classificationMismatches).toEqual([]);
    const strict = reconcileCheckedCostReports(pin(budgetReport), pin(uncodedEstimate), { roundingTolerance: usd(0), checkReport: { classification: true } });
    expect(strict.reportChecks.status).toBe("findings");
    expect(strict.reportChecks.estimate.counts.missing_classification).toBe(2);
    expect(strict.reportChecks.classificationMismatches).toHaveLength(2);
    expect(strict.reportChecks.classificationMismatches[0]).toMatchObject({
      kind: "classification_mismatch",
      line: "slab",
      sourceLine: "BOQ!A12",
      budgetSourceLine: "Budget!B12",
      code: null,
      budgetClassification: { system: CSI, code: "03 30 00" },
      estimateClassification: null,
    });
  });
});
