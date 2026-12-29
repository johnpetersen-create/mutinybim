// SPDX-License-Identifier: Apache-2.0
import { addMoney, isUnitCode, money, multiplyMoney, zeroMoney, type MoneyAmount } from "@permitzip/bim-units";
import { z } from "zod";
import { readCostReport, readCostTolerance, reconcileReportPair, type CostReconciliation, type CostReport, type CostReportLine, type PinnedCostReport } from "./reconciliation";

/** A total the supplied sheet printed for one category, or for the whole report when `category` is omitted. Never a leaf row. */
export interface PrintedCostSubtotal {
  readonly category?: string;
  /** The exact row or cell of the printed total. Must not also be a leaf row's `sourceLine`. */
  readonly sourceLine: string;
  readonly amount: MoneyAmount;
}

export interface CostReportCheckOptions {
  /** Whole minor units of the report's currency. The same tolerance `cost.reconcile` takes. Use zero for exact. */
  readonly roundingTolerance: MoneyAmount;
  /** The sheet's own printed subtotals, kept apart from `lines`. */
  readonly subtotals?: readonly PrintedCostSubtotal[];
}

interface FindingRow { readonly sourceLine: string; readonly category: string; readonly line: string }

export type CostReportFinding =
  | FindingRow & { readonly kind: "amount_mismatch"; readonly severity: "error"; readonly expected: MoneyAmount; readonly stated: MoneyAmount; readonly difference: MoneyAmount }
  | FindingRow & { readonly kind: "unit_missing"; readonly severity: "error"; readonly reason: "no_unit" | "unknown_unit"; readonly unit?: string }
  | FindingRow & { readonly kind: "negative_not_deduction"; readonly severity: "error"; readonly fields: readonly ("amount" | "quantity")[] }
  | FindingRow & { readonly kind: "possible_subtotal"; readonly severity: "warning"; readonly matches: readonly string[] | { readonly categoryIndex: number; readonly exclude: string }; readonly sumOfMatches: MoneyAmount }
  | { readonly kind: "subtotal_mismatch"; readonly severity: "error"; readonly sourceLine: string; readonly category: string | null;
      readonly printed: MoneyAmount; readonly computed: MoneyAmount; readonly difference: MoneyAmount };

export type CostReportFindingKind = CostReportFinding["kind"];

export interface CheckedCostSubtotal {
  readonly category: string | null;
  readonly sourceLine: string;
  readonly printed: MoneyAmount;
  /** Sum of the report's leaf rows in this category (or all rows when category is null). */
  readonly computed: MoneyAmount;
  /** Printed minus computed. */
  readonly difference: MoneyAmount;
  readonly status: "match" | "within_rounding" | "material_difference";
  readonly rows: number;
}

export interface CostReportCheck {
  /** For large groups, matches references this array by zero-based index and excludes the candidate's own source line. */
  readonly subtotalSources: readonly { readonly category: string; readonly sourceLines: readonly string[] }[];
  readonly report: { readonly id: string; readonly revision: string; readonly kind: CostReport["kind"] };
  readonly roundingTolerance: MoneyAmount;
  readonly status: "clean" | "findings";
  /** In report row order, then printed subtotals in the order given. Each cites its source row. */
  readonly findings: readonly CostReportFinding[];
  readonly subtotals: readonly CheckedCostSubtotal[];
  readonly counts: Readonly<Record<CostReportFindingKind, number>>;
  readonly checked: { readonly lines: number; readonly withQuantity: number; readonly withRateAndQuantity: number };
}

const identifier = z.string().min(1).max(240).refine((value) => value === value.trim() && !/\p{Cc}/u.test(value));
const subtotalsSchema = z.array(z.strictObject({
  category: identifier.optional(), sourceLine: identifier, amount: z.strictObject({ minor: z.number().int(), currency: z.string() }),
})).max(10_000);

const KINDS: readonly CostReportFindingKind[] = ["amount_mismatch", "unit_missing", "negative_not_deduction", "possible_subtotal", "subtotal_mismatch"];

const minus = (a: MoneyAmount, b: MoneyAmount) => addMoney(a, money(-b.minor, b.currency));
const sum = (rows: readonly CostReportLine[], currency: string) => rows.reduce((acc, row) => addMoney(acc, row.amount), zeroMoney(currency));
const rowOf = ({ sourceLine, category, line }: CostReportLine): FindingRow => ({ sourceLine, category, line });

/**
 * Check a supplied report's own arithmetic before it is pinned: quantity × unit rate against
 * the amount, units, negative rows not marked as deductions, rows that look like subtotals,
 * and the sheet's printed subtotals against their rows. Reports only: it never changes,
 * approves or fixes the report, and it reads no model, rate or price book.
 */
export function checkCostReport(input: CostReport, options: CostReportCheckOptions): CostReportCheck {
  return checkReadReport(readCostReport(input), options);
}

function checkReadReport(report: CostReport, options: CostReportCheckOptions): CostReportCheck {
  const currency = report.scope.currency;
  const roundingTolerance = readCostTolerance(options?.roundingTolerance, currency, "report");
  const findings: CostReportFinding[] = [];
  const totals = new Map<string, bigint>();
  const byCategory = new Map<string, CostReportLine[]>();
  for (const row of report.lines) {
    totals.set(row.category, (totals.get(row.category) ?? 0n) + BigInt(row.amount.minor));
    const rows = byCategory.get(row.category);
    if (rows) rows.push(row);
    else byCategory.set(row.category, [row]);
  }

  // A category of zero or equal-within-tolerance amounts can flag every row.
  // Keep small citations inline, but never copy a large group into each finding.
  const subtotalSources: { category: string; sourceLines: string[] }[] = [];
  const sourceIndex = new Map<string, number>();
  const maxInlinePeers = 8;
  let withQuantity = 0;
  let withRateAndQuantity = 0;
  for (const row of report.lines) {
    if (row.unitRate && row.unitRate.currency !== currency) {
      throw new Error(`The unit rate at ${row.sourceLine} is not in the report's currency. Give rates in the same currency as the amounts.`);
    }
    if (row.quantity !== undefined) {
      withQuantity++;
      if (row.unit === undefined) findings.push({ kind: "unit_missing", severity: "error", ...rowOf(row), reason: "no_unit" });
      else if (!isUnitCode(row.unit)) findings.push({ kind: "unit_missing", severity: "error", ...rowOf(row), reason: "unknown_unit", unit: row.unit });
      if (row.unitRate) {
        withRateAndQuantity++;
        let expected: MoneyAmount;
        try {
          expected = multiplyMoney(row.unitRate, row.quantity);
        } catch {
          throw new Error(`The quantity times the unit rate at ${row.sourceLine} is too large to hold in whole minor units.`);
        }
        const difference = minus(row.amount, expected);
        if (Math.abs(difference.minor) > roundingTolerance.minor) {
          findings.push({ kind: "amount_mismatch", severity: "error", ...rowOf(row), expected, stated: row.amount, difference });
        }
      }
    }
    if (row.deduction !== true) {
      const fields = [...(row.amount.minor < 0 ? ["amount" as const] : []), ...(row.quantity !== undefined && row.quantity < 0 ? ["quantity" as const] : [])];
      if (fields.length) findings.push({ kind: "negative_not_deduction", severity: "error", ...rowOf(row), fields });
    }
    // Only with two or more other rows: a "subtotal" of a single row is just two equal rows.
    // Avoid summing and copying a whole category for each line. Only materialize citations on a match.
    const peers = byCategory.get(row.category);
    if (peers && peers.length >= 3) {
      const otherMinor = (totals.get(row.category) ?? 0n) - BigInt(row.amount.minor);
      const delta = BigInt(row.amount.minor) - otherMinor;
      if (delta >= -BigInt(roundingTolerance.minor) && delta <= BigInt(roundingTolerance.minor)) {
        let matches: readonly string[] | { categoryIndex: number; exclude: string };
        if (peers.length - 1 <= maxInlinePeers) {
          matches = peers.filter((other) => other !== row).map((other) => other.sourceLine);
        } else {
          let categoryIndex = sourceIndex.get(row.category);
          if (categoryIndex === undefined) {
            categoryIndex = subtotalSources.length;
            sourceIndex.set(row.category, categoryIndex);
            subtotalSources.push({ category: row.category, sourceLines: peers.map((peer) => peer.sourceLine) });
          }
          matches = { categoryIndex, exclude: row.sourceLine };
        }
        findings.push({ kind: "possible_subtotal", severity: "warning", ...rowOf(row), matches, sumOfMatches: money(Number(otherMinor), currency) });
      }
    }
  }

  const leafLines = new Set(report.lines.map((row) => row.sourceLine));
  const printedLines = new Set<string>();
  const printedScopes = new Set<string>();
  const subtotals: CheckedCostSubtotal[] = [];
  const supplied = subtotalsSchema.safeParse(options.subtotals ?? []);
  if (!supplied.success) {
    const field = supplied.error.issues[0]?.path.join(".") || "subtotals";
    throw new Error(`Check the printed subtotals at ${field}. Give each one an exact source row, an optional category and a whole amount in minor units.`);
  }
  for (const printed of supplied.data) {
    const { sourceLine, amount } = printed;
    const category = printed.category ?? null;
    if (leafLines.has(sourceLine)) throw new Error(`${sourceLine} is cited as a leaf row and as a printed subtotal. Keep printed subtotals out of the report's lines.`);
    if (printedLines.has(sourceLine)) throw new Error(`The printed subtotals cite ${sourceLine} more than once.`);
    printedLines.add(sourceLine);
    const scopeKey = category === null ? "\u0000overall" : category;
    if (printedScopes.has(scopeKey)) throw new Error(category === null ? "Give one printed overall total." : `Give one printed subtotal for ${category}.`);
    printedScopes.add(scopeKey);
    if (amount.currency !== currency || !Number.isSafeInteger(amount.minor)) {
      throw new Error(`The printed subtotal at ${sourceLine} is not a whole amount in the report's currency.`);
    }
    const rows = category === null ? report.lines : byCategory.get(category) ?? [];
    const computed = sum(rows, currency);
    const difference = minus(money(amount.minor, currency), computed);
    const status = difference.minor === 0 ? "match" : Math.abs(difference.minor) <= roundingTolerance.minor ? "within_rounding" : "material_difference";
    subtotals.push({ category, sourceLine, printed: money(amount.minor, currency), computed, difference, status, rows: rows.length });
    if (status === "material_difference") {
      findings.push({ kind: "subtotal_mismatch", severity: "error", sourceLine, category, printed: money(amount.minor, currency), computed, difference });
    }
  }

  const counts = Object.fromEntries(KINDS.map((kind) => [kind, findings.filter((finding) => finding.kind === kind).length])) as Record<CostReportFindingKind, number>;
  return {
    report: { id: report.id, revision: report.revision, kind: report.kind }, roundingTolerance,
    status: findings.length ? "findings" : "clean", findings, subtotals, counts, subtotalSources,
    checked: { lines: report.lines.length, withQuantity, withRateAndQuantity },
  };
}

/** What `checkReport` on a reconciliation reads: each report's own printed subtotals, kept apart from its lines. */
export interface CostReconcileReportCheck {
  readonly budgetSubtotals?: readonly PrintedCostSubtotal[];
  readonly estimateSubtotals?: readonly PrintedCostSubtotal[];
}

export interface CostReconcileOptions {
  readonly roundingTolerance: MoneyAmount;
  /** Also check each report's own arithmetic, as `checkCostReport` does, and carry the findings beside the standings. */
  readonly checkReport?: true | CostReconcileReportCheck;
}

/** A reconciliation that also carries each report's arithmetic check. Its standings are the same as without it. */
export interface CheckedCostReconciliation extends CostReconciliation {
  readonly reportChecks: {
    /** "findings" when either report has one. A finding never changes a standing: the amounts are compared as given. */
    readonly status: "clean" | "findings";
    readonly budget: CostReportCheck;
    readonly estimate: CostReportCheck;
  };
}

// Validate each list in checkReadReport so a bad row still names its report.
const printedList = z.custom<readonly PrintedCostSubtotal[]>(Array.isArray).optional();
const reportCheckOptionSchema = z.union([z.literal(true), z.strictObject({ budgetSubtotals: printedList, estimateSubtotals: printedList })]);

/**
 * Reconcile two pinned reports, and with `checkReport` also check each one's own arithmetic with the same tolerance.
 * The reconciliation is the one `reconcileCostReports` gives; the checks only report. Nothing is changed or approved.
 */
export function reconcileCheckedCostReports(budget: PinnedCostReport, estimate: PinnedCostReport, options: CostReconcileOptions & { readonly checkReport: true | CostReconcileReportCheck }): CheckedCostReconciliation;
export function reconcileCheckedCostReports(budget: PinnedCostReport, estimate: PinnedCostReport, options: Omit<CostReconcileOptions, "checkReport">): CostReconciliation;
export function reconcileCheckedCostReports(budget: PinnedCostReport, estimate: PinnedCostReport, options: CostReconcileOptions): CostReconciliation | CheckedCostReconciliation;
export function reconcileCheckedCostReports(budget: PinnedCostReport, estimate: PinnedCostReport, options: CostReconcileOptions): CostReconciliation | CheckedCostReconciliation {
  // A misspelled opt-in would otherwise make an unchecked result look intentional.
  for (const key of Object.keys(options ?? {})) {
    if (key !== "roundingTolerance" && key !== "checkReport") {
      throw new Error(`Unknown cost.reconcile option "${key}". Use roundingTolerance and, for arithmetic checks, checkReport.`);
    }
  }
  const pair = reconcileReportPair(budget, estimate, options);
  const { reconciliation } = pair;
  const { checkReport } = options;
  if (checkReport === undefined) return reconciliation;
  const parsed = reportCheckOptionSchema.safeParse(checkReport);
  if (!parsed.success) {
    throw new Error("Give checkReport as true, or as { budgetSubtotals, estimateSubtotals } with each report's printed subtotals.");
  }
  const sides = parsed.data === true ? {} : parsed.data;
  // Both reports were read and pinned by the reconciliation above, so each check reads the exact pinned copy.
  const check = (report: CostReport, subtotals: readonly PrintedCostSubtotal[] | undefined, which: string) => {
    try {
      return checkReadReport(report, { roundingTolerance: reconciliation.roundingTolerance, ...(subtotals ? { subtotals } : {}) });
    } catch (err) {
      throw new Error(`Checking the ${which}: ${err instanceof Error ? err.message : String(err)}`);
    }
  };
  const budgetCheck = check(pair.budget, sides.budgetSubtotals, "approved budget");
  const estimateCheck = check(pair.estimate, sides.estimateSubtotals, "detailed estimate");
  const status = budgetCheck.status === "clean" && estimateCheck.status === "clean" ? "clean" : "findings";
  return { ...reconciliation, reportChecks: { status, budget: budgetCheck, estimate: estimateCheck } };
}
