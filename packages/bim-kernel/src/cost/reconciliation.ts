// SPDX-License-Identifier: Apache-2.0
import { addMoney, isCurrencyCode, money, zeroMoney, type MoneyAmount } from "@permitzip/bim-units";
import { z } from "zod";
import { canonicalBytes, payloadDigest } from "../authorship/canonical";
import { documentEvidenceSchema, SHA256_DIGEST_RE, type DocumentEvidenceAnchor, type SourceDocumentPin } from "../graph/document-evidence";
import type { ClassificationAssignment } from "../qto/types";
import type { PricedTakeoff } from "./price";

/** The same reporting perimeter on both inputs, not an inference from names or amounts. */
export interface CostReportScope {
  readonly projectId: string;
  readonly scopeId: string;
  /** A shared amount basis, e.g. tax-exclusive direct costs. Not the report's role. */
  readonly basis: string;
  readonly currency: string;
}

export interface CostReportLine {
  readonly category: string;
  /** A stable, explicitly mapped line key within this category. */
  readonly line: string;
  /** Exact row, cell, or structured record ID in this report revision. */
  readonly sourceLine: string;
  readonly amount: MoneyAmount;
  /** Native object IDs carried by the estimate. Never expanded from a hidden model or price book. */
  readonly objectIds?: readonly string[];
  /** Optional verified source-document anchor (PDF page region, image region, or worksheet cells). */
  readonly evidence?: DocumentEvidenceAnchor;
  /** Optional quantity printed on the row. `checkCostReport` reads it; reconciliation ignores it. */
  readonly quantity?: number;
  /** Optional unit of `quantity`, a bim-units code such as `m3`, `ft` or `ea`. */
  readonly unit?: string;
  /** Optional unit rate printed on the row, in the report's currency. */
  readonly unitRate?: MoneyAmount;
  /** Marks a row that is meant to be negative (a credit or deduction). */
  readonly deduction?: true;
  /** Optional classification code carried by the row (canonical `{ system, code }` shape). `checkCostReport` validates it; reconciliation compares amounts as given. */
  readonly classification?: ClassificationAssignment;
}

export interface CostReport {
  readonly id: string;
  readonly revision: string;
  readonly kind: "approved_budget" | "detail_estimate";
  readonly scope: CostReportScope;
  /** Only additive leaf rows. Do not mix in imported subtotals or totals. */
  readonly lines: readonly CostReportLine[];
}

export interface PinnedCostReport {
  readonly report: CostReport;
  /** Expected SHA-256 of the canonical structured report from the retained copy. */
  readonly digest: string;
}

export type CostComparisonStatus = "match" | "within_rounding" | "material_difference";

export interface CostLineComparison {
  readonly category: string;
  readonly line: string;
  readonly status: CostComparisonStatus | "missing_budget" | "missing_estimate";
  readonly budget: CostReportLine | null;
  readonly estimate: { readonly amount: MoneyAmount; readonly rows: readonly CostReportLine[] } | null;
  /** Estimate minus budget, or null when either side is absent. */
  readonly difference: MoneyAmount | null;
}

export interface CostRollup {
  /** Totals of available rows, not equivalent scopes when any line is absent. */
  readonly budget: MoneyAmount;
  readonly estimate: MoneyAmount;
  readonly difference: MoneyAmount | null;
  readonly netStatus: CostComparisonStatus | "incomplete";
  readonly missingLines: number;
  /** Count even if those items net to zero at this level. */
  readonly materialLines: number;
}

export interface CostReconciliation {
  readonly scope: CostReportScope;
  readonly budget: SourceDocumentPin;
  readonly estimate: SourceDocumentPin;
  readonly roundingTolerance: MoneyAmount;
  readonly lines: readonly CostLineComparison[];
  readonly categories: readonly (CostRollup & { readonly category: string })[];
  readonly overall: CostRollup;
}

const identifier = z.string().min(1).max(240).refine((value) => value === value.trim() && !/\p{Cc}/u.test(value));
const currency = z.string().refine(isCurrencyCode);
const amountSchema = z.strictObject({ minor: z.number().int(), currency });
const classificationSchema = z.strictObject({ system: z.string().max(240), code: z.string().max(240) });
const reportSchema = z.strictObject({
  id: identifier, revision: identifier, kind: z.enum(["approved_budget", "detail_estimate"]),
  scope: z.strictObject({ projectId: identifier, scopeId: identifier, basis: identifier, currency }),
  lines: z.array(z.strictObject({ category: identifier, line: identifier, sourceLine: identifier, amount: amountSchema, objectIds: z.array(identifier).optional(), evidence: documentEvidenceSchema.optional(),
    quantity: z.number().finite().optional(), unit: identifier.optional(), unitRate: amountSchema.optional(), deduction: z.literal(true).optional(), classification: classificationSchema.optional() })),
});

const keyOf = ({ category, line }: CostReportLine) => JSON.stringify([category, line]);
const byId = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;

function validatedReport(report: CostReport): CostReport {
  const valid = reportSchema.safeParse(report);
  if (!valid.success) {
    const field = valid.error.issues[0]?.path.join(".") || "report";
    throw new Error(`Check the structured cost report at ${field}. Use named fields and whole currency minor units.`);
  }
  return valid.data;
}

/** Calculate a structured report's content digest when pinning a retained copy. Does not approve it. */
export function costReportDigest(report: CostReport): string {
  return payloadDigest(canonicalBytes(validatedReport(report)));
}

function verifiedReport(input: PinnedCostReport, kind: CostReport["kind"]): CostReport {
  const report = validatedReport(input.report);
  if (report.kind !== kind) throw new Error(kind === "approved_budget" ? "The first report must be the approved budget." : "The second report must be the detailed estimate.");
  if (!SHA256_DIGEST_RE.test(input.digest) || payloadDigest(canonicalBytes(report)) !== input.digest) {
    throw new Error(kind === "approved_budget" ? "The budget no longer matches its pinned report. Obtain the exact approved copy." :
      "The estimate no longer matches its pinned report. Obtain the exact detail copy.");
  }
  return report;
}

function indexed(report: CostReport): Map<string, CostReportLine[]> {
  const groups = new Map<string, CostReportLine[]>();
  const evidence = new Set<string>();
  for (const row of report.lines) {
    if (row.amount.currency !== report.scope.currency) throw new Error(`The amount at ${row.sourceLine} is not in the report's currency. Compare reports in the same currency.`);
    if (evidence.has(row.sourceLine)) throw new Error(`The report cites ${row.sourceLine} more than once. Give each additive row its exact source location once.`);
    evidence.add(row.sourceLine);
    const key = keyOf(row);
    const rows = groups.get(key);
    if (!rows) groups.set(key, [row]);
    else if (report.kind === "approved_budget") throw new Error(`The approved budget has two rows for ${row.category} / ${row.line}. Select one approved amount per line.`);
    else rows.push(row);
  }
  return groups;
}

/** Validate one structured report before it is pinned and enforce the additive-row invariants (currency, one citation per row). */
export function readCostReport(report: CostReport): CostReport {
  const valid = validatedReport(report);
  indexed(valid);
  return valid;
}

/** Read one retained report and enforce the additive-row invariants used for reconciliation. */
export function readPinnedCostReport(input: PinnedCostReport, kind: CostReport["kind"]): CostReport {
  const report = verifiedReport(input, kind);
  indexed(report);
  return report;
}

function total(amounts: readonly MoneyAmount[], currencyCode: string): MoneyAmount {
  return amounts.reduce(addMoney, zeroMoney(currencyCode));
}

function difference(budget: MoneyAmount, estimate: MoneyAmount): MoneyAmount {
  return addMoney(estimate, money(-budget.minor, budget.currency));
}

function standing(delta: MoneyAmount, tolerance: MoneyAmount): CostComparisonStatus {
  return delta.minor === 0 ? "match" : Math.abs(delta.minor) <= tolerance.minor ? "within_rounding" : "material_difference";
}

function rollup(lines: readonly CostLineComparison[], tolerance: MoneyAmount): CostRollup {
  const budget = total(lines.flatMap((line) => line.budget ? [line.budget.amount] : []), tolerance.currency);
  const estimate = total(lines.flatMap((line) => line.estimate ? [line.estimate.amount] : []), tolerance.currency);
  const missingLines = lines.filter((line) => line.difference === null).length;
  const delta = missingLines > 0 ? null : difference(budget, estimate);
  return { budget, estimate, difference: delta, netStatus: delta ? standing(delta, tolerance) : "incomplete", missingLines,
    materialLines: lines.filter((line) => line.status === "material_difference").length };
}

/** Read the tolerance once so both standings and arithmetic use the checked amount. */
export function readCostTolerance(tolerance: MoneyAmount | undefined, code: string, context: "report" | "comparison"): MoneyAmount {
  const minor = tolerance?.minor;
  if (minor === undefined || tolerance?.currency !== code || !Number.isSafeInteger(minor) || minor < 0) {
    const whose = context === "report" ? "the report's" : "both reports'";
    throw new Error(`Choose an explicit non-negative tolerance in whole minor units of ${whose} currency. Use zero for exact comparison.`);
  }
  return money(minor, code);
}

/**
 * Compare independently pinned structured reports without editing a model,
 * writing private money records, finding rates, or converting currencies.
 * The caller supplies approved source standing and access; a hash is not an approval.
 */
export function reconcileCostReports(
  budgetInput: PinnedCostReport,
  estimateInput: PinnedCostReport,
  options: { readonly roundingTolerance: MoneyAmount },
): CostReconciliation {
  return reconcileReportPair(budgetInput, estimateInput, options).reconciliation;
}

/** Keep the validated inputs in source order for arithmetic checks beside their sorted standings. */
export function reconcileReportPair(
  budgetInput: PinnedCostReport,
  estimateInput: PinnedCostReport,
  options: { readonly roundingTolerance: MoneyAmount },
): { budget: CostReport; estimate: CostReport; reconciliation: CostReconciliation } {
  const budgetDigest = budgetInput.digest;
  const budget = verifiedReport({ report: budgetInput.report, digest: budgetDigest }, "approved_budget");
  const estimateDigest = estimateInput.digest;
  const estimate = verifiedReport({ report: estimateInput.report, digest: estimateDigest }, "detail_estimate");
  const { currency: code, projectId, scopeId, basis } = budget.scope;
  const same = estimate.scope;
  if (code !== same.currency) throw new Error("Budget and estimate use different currencies. No exchange rate is applied.");
  if (projectId !== same.projectId || scopeId !== same.scopeId || basis !== same.basis) {
    throw new Error("Budget and estimate cover different projects, scopes, or amount bases. Choose comparable reports before reconciling.");
  }
  const roundingTolerance = readCostTolerance(options?.roundingTolerance, code, "comparison");
  const budgetRows = indexed(budget);
  const estimateRows = indexed(estimate);
  if (budgetRows.size === 0 && estimateRows.size === 0) throw new Error("Neither cost report has additive lines. Check the reporting scope and the source exports.");
  const categories = new Map<string, CostLineComparison[]>();
  const lines: CostLineComparison[] = [];

  for (const key of [...new Set([...budgetRows.keys(), ...estimateRows.keys()])].sort(byId)) {
    const approved = budgetRows.get(key)?.[0] ?? null;
    const rows = estimateRows.get(key)?.sort((a, b) => byId(a.sourceLine, b.sourceLine)) ?? [];
    const detail = rows.length > 0 ? { amount: total(rows.map((row) => row.amount), code), rows } : null;
    const source = approved ?? rows[0];
    if (!source) throw new Error("A cost line is in neither the budget nor the estimate. Check both reports.");
    const { category, line } = source;
    const delta = approved && detail ? difference(approved.amount, detail.amount) : null;
    const status = delta ? standing(delta, roundingTolerance) : approved ? "missing_estimate" : "missing_budget";
    const comparison = { category, line, status, budget: approved, estimate: detail, difference: delta } satisfies CostLineComparison;
    lines.push(comparison);
    const group = categories.get(category);
    if (group) group.push(comparison);
    else categories.set(category, [comparison]);
  }
  const reconciliation = {
    scope: budget.scope, budget: { id: budget.id, revision: budget.revision, digest: budgetDigest },
    estimate: { id: estimate.id, revision: estimate.revision, digest: estimateDigest }, roundingTolerance,
    lines, categories: [...categories].map(([category, items]) => ({ category, ...rollup(items, roundingTolerance) })),
    overall: rollup(lines, roundingTolerance),
  };
  return { budget, estimate, reconciliation };
}

export interface PricedTakeoffLineMapping {
  readonly category: string;
  readonly line: string;
  readonly evidence?: DocumentEvidenceAnchor;
}

export interface PricedTakeoffReportInput {
  readonly id: string;
  readonly revision: string;
  readonly scope: CostReportScope;
  /** Optional map from `system:code` or bare `code` to `{ category, line }` so live priced QTO rows roll directly into budget lines. */
  readonly lineMap?: Readonly<Record<string, PricedTakeoffLineMapping>>;
  /** Optional model element IDs per `takeoffKey` or `code` so every priced line cites exact model elements. */
  readonly objectIdsByTakeoffKey?: Readonly<Record<string, readonly string[]>>;
}

/**
 * Unifying 5D kernel bridge: turns a live `PricedTakeoff` (computed in-memory by
 * `priceTakeoff(model, priceBook)`) into a canonical, digest-pinned `detail_estimate`
 * `PinnedCostReport` ready to pass directly into `reconcileCostReports()`.
 */
export function pricedTakeoffToCostReport(priced: PricedTakeoff, input: PricedTakeoffReportInput): PinnedCostReport {
  if (priced.source.currency !== input.scope.currency) {
    throw new Error(`Priced takeoff is in ${priced.source.currency}, not ${input.scope.currency}. Match currencies before converting to a cost report.`);
  }
  const seenLine = new Map<string, number>();
  const lines: CostReportLine[] = priced.lines.map((row) => {
    const mapped = input.lineMap?.[`${row.system}:${row.code}`] ?? input.lineMap?.[row.code];
    const objectIds = input.objectIdsByTakeoffKey?.[row.takeoffKey] ?? input.objectIdsByTakeoffKey?.[row.code];
    const cleanKey = row.takeoffKey.replace(/[\u0000-\u001f]+/g, "|");
    const qualifier = [row.work, row.measure, row.stageId, row.typeId ?? row.quantityFrom.from].filter(Boolean).join(", ");
    const category = mapped?.category ?? `${row.system} ${row.code}`;
    const baseLine = mapped?.line ?? `${row.code} (${qualifier})`;
    const pairKey = `${category}\u0000${baseLine}`;
    const occ = (seenLine.get(pairKey) ?? 0) + 1;
    seenLine.set(pairKey, occ);
    const line = mapped?.line ? baseLine : occ === 1 ? baseLine : `${baseLine} #${occ}`;
    return {
      category,
      line,
      sourceLine: `${priced.source.id}:${cleanKey}`,
      amount: money(row.amount.minor, row.amount.currency),
      ...(objectIds && objectIds.length > 0 ? { objectIds: [...new Set(objectIds)].sort(byId) } : {}),
      ...(mapped?.evidence ? { evidence: mapped.evidence } : {}),
      ...(row.system !== "native" ? { classification: { system: row.system, code: row.code } } : {}),
    };
  });
  const report: CostReport = {
    id: input.id,
    revision: input.revision,
    kind: "detail_estimate",
    scope: input.scope,
    lines,
  };
  return { report, digest: costReportDigest(report) };
}
