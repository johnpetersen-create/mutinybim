// SPDX-License-Identifier: Apache-2.0
import { checkCostReport, costReportDigest, pricedDeltaToCostReport, priceQuantityDeltas, reconcileCheckedCostReports, type CheckedCostReconciliation, type Command, type CostReport, type CostReportCheck, type CostReportFinding, type CostSourceDef, type PricedDeltaReport, type QuantityDelta } from "@permitzip/bim-kernel";
import { PackSet } from "@permitzip/bim-kernel/packs";

/**
 * G-906: a supplied estimate's own arithmetic, checked before it is pinned (#2302).
 *
 * The synthetic bill of quantities below is the one the estimate-arithmetic example
 * checks: one line whose quantity times rate doesn't match its amount (two digits
 * transposed), one negative line not marked as a deduction, one subtotal passed as a
 * line, and a printed concrete subtotal with a typo. The sheet prints finding kinds
 * and source rows only. No amount prints and no money is stored in the model; the
 * report stays the caller's own data, as on G-901.
 *
 * Below it, the same estimate reconciled with a synthetic approved budget, with
 * `checkReport` on: the line standings and each report's arithmetic side by side, so
 * the two lines that differ from the budget are seen next to the findings that explain them.
 *
 * Last, a change order quote: the owner prices the change order's shared quantity lines with
 * its own book (priceQuantityDeltas), turns them into a report (pricedDeltaToCostReport) and
 * reconciles it with the contractor's quote, checkReport on. The change-order-quote-check example
 * runs the same synthetic data.
 */
export const ESTIMATE_ARITHMETIC_SHEET = "sheet-g906-estimate-arithmetic";

const usd = (minor: number) => ({ minor, currency: "USD" });

/** The synthetic estimate G-906 checks, as structured lines. */
export const ESTIMATE_ARITHMETIC_REPORT: CostReport = {
  id: "est-07", revision: "B", kind: "detail_estimate",
  scope: { projectId: "sample-building", scopeId: "phase-1", basis: "direct-costs-before-tax", currency: "USD" },
  lines: [
    { category: "03 Concrete", line: "slab-on-grade", sourceLine: "BOQ!A12:F12", quantity: 412, unit: "m3", unitRate: usd(18_500), amount: usd(7_262_000) },
    { category: "03 Concrete", line: "footings", sourceLine: "BOQ!A13:F13", quantity: 38, unit: "m3", unitRate: usd(21_000), amount: usd(798_000) },
    { category: "03 Concrete", line: "credit-rebar", sourceLine: "BOQ!A14:F14", amount: usd(-150_000), deduction: true },
    { category: "03 Concrete", line: "formwork", sourceLine: "BOQ!A15:F15", quantity: 120, unit: "m2", unitRate: usd(-2_500), amount: usd(-300_000) },
    { category: "05 Metals", line: "columns", sourceLine: "BOQ!A21:F21", quantity: 640, unit: "ft", unitRate: usd(14_500), amount: usd(9_280_000) },
    { category: "05 Metals", line: "girders", sourceLine: "BOQ!A22:F22", quantity: 410, unit: "ft", unitRate: usd(16_000), amount: usd(6_560_000) },
    { category: "05 Metals", line: "metals-total", sourceLine: "BOQ!A23:F23", amount: usd(15_840_000) },
  ],
};

/** The sheet's own printed subtotals, passed apart from the lines. */
export const ESTIMATE_ARITHMETIC_SUBTOTALS = [
  { category: "03 Concrete", sourceLine: "BOQ!F16", amount: usd(7_160_000) },
  { category: "05 Metals", sourceLine: "BOQ!F24", amount: usd(15_840_000) },
] as const;

/** A synthetic approved budget for the same lines. It has no line for the copied-in metals total. */
export const ESTIMATE_ARITHMETIC_BUDGET: CostReport = {
  id: "budget-03", revision: "R2", kind: "approved_budget", scope: ESTIMATE_ARITHMETIC_REPORT.scope,
  lines: [
    { category: "03 Concrete", line: "slab-on-grade", sourceLine: "Budget!B12:F12", quantity: 412, unit: "m3", unitRate: usd(18_500), amount: usd(7_622_000) },
    { category: "03 Concrete", line: "footings", sourceLine: "Budget!B13:F13", quantity: 38, unit: "m3", unitRate: usd(21_000), amount: usd(798_000) },
    { category: "03 Concrete", line: "credit-rebar", sourceLine: "Budget!B14:F14", amount: usd(-150_000), deduction: true },
    { category: "03 Concrete", line: "formwork", sourceLine: "Budget!B15:F15", quantity: 120, unit: "m2", unitRate: usd(2_500), amount: usd(300_000) },
    { category: "05 Metals", line: "columns", sourceLine: "Budget!B21:F21", quantity: 640, unit: "ft", unitRate: usd(14_500), amount: usd(9_280_000) },
    { category: "05 Metals", line: "girders", sourceLine: "Budget!B22:F22", quantity: 410, unit: "ft", unitRate: usd(16_000), amount: usd(6_560_000) },
  ],
};

/** The estimate reconciled with the budget, with each report's arithmetic checked beside the standings. */
export function showcaseEstimateReconciliation(): CheckedCostReconciliation {
  const pin = (report: CostReport) => ({ report, digest: costReportDigest(report) });
  return reconcileCheckedCostReports(pin(ESTIMATE_ARITHMETIC_BUDGET), pin(ESTIMATE_ARITHMETIC_REPORT), {
    roundingTolerance: usd(100), checkReport: { estimateSubtotals: ESTIMATE_ARITHMETIC_SUBTOTALS },
  });
}

const csi = (code: string) => ({ group: `code:firm:csi_2018:${code}`, classification: { system: "firm:csi_2018", code } });

/** The change order's shared quantity lines. The last takes cable tray off, so it is a credit. */
export const CHANGE_ORDER_QUOTE_DELTAS: readonly QuantityDelta[] = [
  { ...csi("26 25 00"), measure: "qto.length", unit: "ft", delta: 184, label: "+184 ft of 26 25 00 (2N overhead busway)" },
  { ...csi("23 64 26"), measure: "qto.count", unit: "ea", delta: 2, label: "+2 ea of 23 64 26 (300 kW CRAH units)" },
  { ...csi("23 21 13"), measure: "qto.length", unit: "ft", delta: 140, label: "+140 ft of 23 21 13 (CHW header piping)" },
  { ...csi("26 05 36"), measure: "qto.length", unit: "ft", delta: -60, label: "-60 ft of 26 05 36 (cable tray taken off)" },
];

/** The owner's own synthetic book. It has no rate for the CHW piping. */
const CHANGE_ORDER_OWNER_BOOK: CostSourceDef = {
  id: "owner-estimate", party: { kind: "owner", id: "owner-1", label: "Campus Owner" }, basis: "estimate", currency: "USD",
  effectiveDate: "2026-12-01", visibility: { kind: "party_only" },
  rates: () => ([["26 25 00", "qto.length", "ft", 40_500], ["23 64 26", "qto.count", "ea", 6_650_000], ["26 05 36", "qto.length", "ft", 9_000]] as const)
    .map(([code, measure, per, minor]) => ({ classification: { system: "firm:csi_2018", code }, measure, per, unitRate: usd(minor),
      provenance: { ownedBy: { party: "owner-1" }, source: "owner-estimate", date: "2026-12-01" } })),
};

const CHANGE_ORDER_SCOPE = { projectId: "sample-campus", scopeId: "pco-001", basis: "direct-costs-before-tax", currency: "USD" };

/** The contractor's quote for the same change order: one transposed amount and one credit not marked as a deduction. */
export const CHANGE_ORDER_QUOTE: CostReport = { id: "pco-001-quote", revision: "A", kind: "detail_estimate", scope: CHANGE_ORDER_SCOPE, lines: [
  { category: "26 Electrical", line: "busway", sourceLine: "Quote!A4:F4", quantity: 184, unit: "ft", unitRate: usd(40_500), amount: usd(7_542_000) },
  { category: "23 HVAC", line: "crah-units", sourceLine: "Quote!A5:F5", quantity: 2, unit: "ea", unitRate: usd(6_650_000), amount: usd(13_300_000) },
  { category: "23 HVAC", line: "chw-piping", sourceLine: "Quote!A6:F6", quantity: 140, unit: "ft", unitRate: usd(19_200), amount: usd(2_688_000) },
  { category: "26 Electrical", line: "cable-tray-credit", sourceLine: "Quote!A7:F7", quantity: -60, unit: "ft", unitRate: usd(9_000), amount: usd(-540_000) },
] };

const CHANGE_ORDER_LINE_MAP = {
  "+184 ft of 26 25 00 (2N overhead busway)": { category: "26 Electrical", line: "busway" },
  "+2 ea of 23 64 26 (300 kW CRAH units)": { category: "23 HVAC", line: "crah-units" },
  "+140 ft of 23 21 13 (CHW header piping)": { category: "23 HVAC", line: "chw-piping" },
  "-60 ft of 26 05 36 (cable tray taken off)": { category: "26 Electrical", line: "cable-tray-credit" },
};

/** The owner's pricing of the change order as a report, reconciled with the contractor's quote with checkReport on. */
export function showcaseChangeOrderQuoteCheck(): { readonly owner: PricedDeltaReport; readonly reconciled: CheckedCostReconciliation } {
  const priced = priceQuantityDeltas(CHANGE_ORDER_QUOTE_DELTAS, PackSet.create([]), CHANGE_ORDER_OWNER_BOOK.id, "owner-1", [CHANGE_ORDER_OWNER_BOOK]);
  const owner = pricedDeltaToCostReport(priced, { id: "pco-001-owner", revision: "1", kind: "approved_budget", scope: CHANGE_ORDER_SCOPE, lineMap: CHANGE_ORDER_LINE_MAP });
  const reconciled = reconcileCheckedCostReports(owner, { report: CHANGE_ORDER_QUOTE, digest: costReportDigest(CHANGE_ORDER_QUOTE) }, { roundingTolerance: usd(100), checkReport: true });
  return { owner, reconciled };
}

/** What G-906 prints: the check of the synthetic estimate, worked when the Showcase is built. */
export function showcaseEstimateArithmetic(): CostReportCheck {
  return checkCostReport(ESTIMATE_ARITHMETIC_REPORT, { roundingTolerance: usd(100), subtotals: ESTIMATE_ARITHMETIC_SUBTOTALS });
}

function lineOf(finding: CostReportFinding): string {
  if (finding.kind === "subtotal_mismatch") return `${finding.category ?? "whole report"} subtotal`;
  return `${finding.category} / ${finding.line}`;
}

/** What the check saw, in words, without any amount. */
function sawOf(finding: CostReportFinding): string {
  switch (finding.kind) {
    case "amount_mismatch": return "quantity x unit rate is not the amount";
    case "unit_missing": return finding.reason === "no_unit" ? "quantity with no unit" : `unit ${finding.unit ?? ""} is not known`;
    case "negative_not_deduction": return `negative ${finding.fields.join(" and ")}, not marked as a deduction`;
    case "possible_subtotal": return "categoryIndex" in finding.matches
      ? `equals all other rows in ${finding.category} (warning)`
      : `equals ${finding.matches.join(" + ")} (warning)`;
    case "subtotal_mismatch": return "printed subtotal is not the sum of its rows";
    case "malformed_classification":
    case "missing_classification":
    case "mixed_classification_system":
    case "unknown_classification_code": return finding.reason;
  }
}

/** One report's arithmetic in words: clean, or how many findings. */
function arithmeticOf(check: CostReportCheck): string {
  return check.status === "clean" ? "clean" : `${check.findings.length} findings`;
}

/** Sheet G-906: the check's findings by source row, and the printed subtotals' standings. */
export function showcaseEstimateArithmeticSheet(): Command[] {
  const check = showcaseEstimateArithmetic();
  const reconciled = showcaseEstimateReconciliation();
  const changeOrder = showcaseChangeOrderQuoteCheck();
  const findingsIn = (result: CheckedCostReconciliation) => (sourceLines: readonly string[]) => result.reportChecks.estimate.findings
    .filter((f) => sourceLines.includes(f.sourceLine)).map((f) => f.kind).join(", ") || "none";
  const findingsOn = findingsIn(reconciled);
  const quoteFindingsOn = findingsIn(changeOrder.reconciled);
  return [
    { type: "create_sheet", sheetId: ESTIMATE_ARITHMETIC_SHEET, number: "G-906", name: "ESTIMATE ARITHMETIC CHECK", discipline: "general", group: "General", sortOrder: 906, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: "note-g906-estimate-arithmetic", ownerId: ESTIMATE_ARITHMETIC_SHEET, at: { x: 19, y: 21 }, width: 300, textSize: 2.5,
      paragraphs: [
        { runs: [{ text: `DOES THE SUPPLIED ESTIMATE ADD UP?   ${check.report.id} REV ${check.report.revision}   (SYNTHETIC)`, bold: true }] },
        { runs: [{ text: "A bill of quantities from someone else, checked before it is pinned and compared with the budget on G-901. Each line may carry a quantity, a unit and a unit rate; a negative line may be marked as a deduction. The sheet's printed subtotals are passed apart from its lines." }] },
        { runs: [{ text: `${check.checked.lines} lines checked, ${check.checked.withRateAndQuantity} with a quantity and a rate. ${check.findings.length} findings. The check reports only: it does not change, approve or fix the estimate. Kinds and source rows only; no amount is printed.` }] },
        { runs: [{ text: "A script runs the same check with cost.checkReport (the estimate-arithmetic example), or with cost.reconcile and checkReport, which carries it beside the budget standings (the reconcile-check-report example). A change order quote is checked against your own cost.priceDelta pricing through cost.fromPricedDelta (the change-order-quote-check example)." }] },
      ],
    },
    {
      type: "add_field_block", itemId: "block-g906-findings", sheetId: ESTIMATE_ARITHMETIC_SHEET, at: { x: 19, y: 62 }, textSize: 2.4,
      block: {
        title: "FINDINGS BY SOURCE ROW", graphics: { maxWidthMm: 300 },
        template: [
          "Source row | Line | Finding | What the check saw",
          ...check.findings.map((finding) => `${finding.sourceLine} | ${lineOf(finding)} | ${finding.kind} | ${sawOf(finding)}`),
          "Section: The sheet's printed subtotals against the sum of their rows",
          "Printed subtotal | Category | Rows | Standing",
          ...check.subtotals.map((subtotal) => `${subtotal.sourceLine} | ${subtotal.category ?? "whole report"} | ${subtotal.rows} | ${subtotal.status.replace(/_/g, " ")}`),
          `Section: Reconciled with ${reconciled.budget.id} rev ${reconciled.budget.revision}, with checkReport: each line's standing and the estimate's findings on its rows`,
          "Line | Standing | Estimate rows | Findings on those rows",
          ...reconciled.lines.map((line) => {
            const rows = line.estimate?.rows.map((row) => row.sourceLine) ?? [];
            return `${line.category} / ${line.line} | ${line.status.replace(/_/g, " ")} | ${rows.join(", ") || "none"} | ${findingsOn(rows)}`;
          }),
          `Section: Change order ${changeOrder.reconciled.estimate.id} rev ${changeOrder.reconciled.estimate.revision}, checked against the owner's own pricing of the same lines (priceDelta, fromPricedDelta)`,
          "Line | Standing | Quote rows | Findings on those rows",
          ...changeOrder.reconciled.lines.map((line) => {
            const rows = line.estimate?.rows.map((row) => row.sourceLine) ?? [];
            return `${line.category} / ${line.line} | ${line.status.replace(/_/g, " ")} | ${rows.join(", ") || "none"} | ${quoteFindingsOn(rows)}`;
          }),
          `Result: budget arithmetic ${arithmeticOf(reconciled.reportChecks.budget)}; estimate arithmetic ${arithmeticOf(reconciled.reportChecks.estimate)}.`,
          `Result: owner pricing ${arithmeticOf(changeOrder.reconciled.reportChecks.budget)}, its credit a marked deduction; quote ${arithmeticOf(changeOrder.reconciled.reportChecks.estimate)}. Not priced by the owner's book: ${changeOrder.owner.notPriced.map((l) => `${l.label} (${l.reason.replace(/_/g, " ")})`).join("; ") || "none"}.`,
        ].join("\n"),
      },
    },
  ];
}
