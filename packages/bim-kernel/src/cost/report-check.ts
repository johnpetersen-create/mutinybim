// SPDX-License-Identifier: Apache-2.0
import { addMoney, isUnitCode, money, multiplyMoney, zeroMoney, type MoneyAmount } from "@permitzip/bim-units";
import { z } from "zod";
import { CLASSIFICATION_CODE_MAX, CLASSIFICATION_SYSTEM_ID, CLASSIFICATION_SYSTEM_ID_MAX } from "../classification/commands";
import { readCode } from "../classification/registry";
import type { ClassificationAssignment } from "../qto/types";
import { readCostReport, readCostTolerance, reconcileReportPair, type CostReconciliation, type CostReport, type CostReportLine, type PinnedCostReport } from "./reconciliation";

/** A total the supplied sheet printed for one category, or for the whole report when `category` is omitted. Never a leaf row. */
export interface PrintedCostSubtotal {
  readonly category?: string;
  /** The exact row or cell of the printed total. Must not also be a leaf row's `sourceLine`. */
  readonly sourceLine: string;
  readonly amount: MoneyAmount;
}

/** A caller-supplied classification table for validating report line codes in one system. */
export interface CostReportClassificationTable {
  /** Canonical code list id (e.g. `firm:cost_codes`, `acme.cost_codes`). */
  readonly system: string;
  /** Allowed codes in this system, either bare code strings or `{ code, label? }` entries. */
  readonly codes: readonly (string | { readonly code: string; readonly label?: string })[];
}

/** Rules for checking classification codes carried on cost report lines. */
export interface CostReportClassificationCheckOptions {
  /** Require every line to carry a classification code (`missing_classification` when absent). Defaults to true when `expectedSystem` or `tables` is given, or when `classification: true` is passed. */
  readonly required?: boolean;
  /** Expected classification system id (e.g. `firm:cost_codes`). Lines in another system emit `mixed_classification_system`. */
  readonly expectedSystem?: string;
  /** Enforce that all classified lines use one consistent system (defaults to true). */
  readonly singleSystem?: boolean;
  /** Caller-supplied classification tables to check codes against (`unknown_classification_code` when absent from the table). */
  readonly tables?: readonly CostReportClassificationTable[];
}

export interface CostReportCheckOptions {
  /** Whole minor units of the report's currency. The same tolerance `cost.reconcile` takes. Use zero for exact. */
  readonly roundingTolerance: MoneyAmount;
  /** The sheet's own printed subtotals, kept apart from `lines`. */
  readonly subtotals?: readonly PrintedCostSubtotal[];
  /** Check classification codes on every line: `true` requires a valid code in one consistent system on every row, or pass explicit rules and tables. Present line classifications are always checked for well-formedness, single-system consistency (unless `singleSystem: false`), and loaded closed-system tables. */
  readonly classification?: true | CostReportClassificationCheckOptions;
}

interface FindingRow { readonly sourceLine: string; readonly category: string; readonly line: string }

export type CostReportFinding =
  | FindingRow & { readonly kind: "amount_mismatch"; readonly severity: "error"; readonly expected: MoneyAmount; readonly stated: MoneyAmount; readonly difference: MoneyAmount }
  | FindingRow & { readonly kind: "unit_missing"; readonly severity: "error"; readonly reason: "no_unit" | "unknown_unit"; readonly unit?: string }
  | FindingRow & { readonly kind: "negative_not_deduction"; readonly severity: "error"; readonly fields: readonly ("amount" | "quantity")[] }
  | FindingRow & { readonly kind: "possible_subtotal"; readonly severity: "warning"; readonly matches: readonly string[] | { readonly categoryIndex: number; readonly exclude: string }; readonly sumOfMatches: MoneyAmount }
  | { readonly kind: "subtotal_mismatch"; readonly severity: "error"; readonly sourceLine: string; readonly category: string | null;
      readonly printed: MoneyAmount; readonly computed: MoneyAmount; readonly difference: MoneyAmount }
  | FindingRow & { readonly kind: "malformed_classification"; readonly severity: "error"; readonly system: string; readonly code: string; readonly reason: string }
  | FindingRow & { readonly kind: "missing_classification"; readonly severity: "error"; readonly system: string | null; readonly code: null; readonly reason: string }
  | FindingRow & { readonly kind: "mixed_classification_system"; readonly severity: "error"; readonly system: string; readonly code: string; readonly expectedSystem: string; readonly reason: string }
  | FindingRow & { readonly kind: "unknown_classification_code"; readonly severity: "error"; readonly system: string; readonly code: string; readonly reason: string };

export type CostReportFindingKind = CostReportFinding["kind"];

/** A classification disagreement between matched budget and estimate rows in `reconcileCheckedCostReports`. */
export interface CostReportClassificationMismatch {
  readonly kind: "classification_mismatch";
  readonly severity: "error";
  readonly category: string;
  readonly line: string;
  /** Exact source row in the detailed estimate. */
  readonly sourceLine: string;
  /** Exact source row in the approved budget. */
  readonly budgetSourceLine: string;
  /** Classification system on the estimate row, or the budget row when the estimate row is uncoded. */
  readonly system: string;
  /** Classification code on the estimate row, or null when the estimate row is uncoded. */
  readonly code: string | null;
  readonly budgetClassification: ClassificationAssignment | null;
  readonly estimateClassification: ClassificationAssignment | null;
  readonly reason: string;
}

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
  readonly checked: { readonly lines: number; readonly withQuantity: number; readonly withRateAndQuantity: number; readonly withClassification?: number };
}

const identifier = z.string().min(1).max(240).refine((value) => value === value.trim() && !/\p{Cc}/u.test(value));
const subtotalsSchema = z.array(z.strictObject({
  category: identifier.optional(), sourceLine: identifier, amount: z.strictObject({ minor: z.number().int(), currency: z.string() }),
})).max(10_000);
const classificationSystemOption = z.string().min(1).max(CLASSIFICATION_SYSTEM_ID_MAX)
  .refine((value) => value === value.trim() && CLASSIFICATION_SYSTEM_ID.test(value), "a code list id (firm:cost_codes, acme.cost_codes)");
const classificationCodeOption = z.string().min(1).max(CLASSIFICATION_CODE_MAX)
  .refine((value) => value === value.trim() && !/\p{Cc}/u.test(value), "a non-empty classification code");
const classificationTableEntrySchema = z.union([
  classificationCodeOption,
  z.strictObject({ code: classificationCodeOption, label: z.string().max(240).optional() }),
]);
const classificationTableSchema = z.strictObject({
  system: classificationSystemOption,
  codes: z.array(classificationTableEntrySchema).max(50_000),
});
const classificationOptionSchema = z.union([
  z.literal(true),
  z.strictObject({
    required: z.boolean().optional(),
    expectedSystem: classificationSystemOption.optional(),
    singleSystem: z.boolean().optional(),
    tables: z.array(classificationTableSchema).max(500).optional(),
  }),
]);

const KINDS: readonly CostReportFindingKind[] = [
  "amount_mismatch",
  "unit_missing",
  "negative_not_deduction",
  "possible_subtotal",
  "subtotal_mismatch",
  "malformed_classification",
  "missing_classification",
  "mixed_classification_system",
  "unknown_classification_code",
];

const minus = (a: MoneyAmount, b: MoneyAmount) => addMoney(a, money(-b.minor, b.currency));
const sum = (rows: readonly CostReportLine[], currency: string) => rows.reduce((acc, row) => addMoney(acc, row.amount), zeroMoney(currency));
const rowOf = ({ sourceLine, category, line }: CostReportLine): FindingRow => ({ sourceLine, category, line });

interface ParsedClassificationConfig {
  readonly explicit: boolean;
  readonly required: boolean;
  readonly expectedSystem: string | undefined;
  readonly singleSystem: boolean;
  readonly tablesBySystem: ReadonlyMap<string, ReadonlySet<string>>;
}

function parseClassificationConfig(raw: true | CostReportClassificationCheckOptions | undefined): ParsedClassificationConfig {
  if (raw === undefined) {
    return { explicit: false, required: false, expectedSystem: undefined, singleSystem: true, tablesBySystem: new Map() };
  }
  const parsed = classificationOptionSchema.safeParse(raw);
  if (!parsed.success) {
    const field = parsed.error.issues[0]?.path.join(".") || "classification";
    throw new Error(`Check the classification option at ${field}. Give classification: true, or { required?, expectedSystem?, singleSystem?, tables? } with valid code list ids (e.g. firm:cost_codes).`);
  }
  if (parsed.data === true) {
    return { explicit: true, required: true, expectedSystem: undefined, singleSystem: true, tablesBySystem: new Map() };
  }
  const tablesBySystem = new Map<string, ReadonlySet<string>>();
  for (const table of parsed.data.tables ?? []) {
    if (tablesBySystem.has(table.system)) {
      throw new Error(`The classification tables list system "${table.system}" more than once. Give one table per system.`);
    }
    tablesBySystem.set(table.system, new Set(table.codes.map((entry) => (typeof entry === "string" ? entry : entry.code))));
  }
  const hasExpectation = parsed.data.expectedSystem !== undefined || tablesBySystem.size > 0;
  return {
    explicit: true,
    required: parsed.data.required ?? hasExpectation,
    expectedSystem: parsed.data.expectedSystem,
    singleSystem: parsed.data.singleSystem ?? true,
    tablesBySystem,
  };
}

/** Validate a line's `{ system, code }` against the kernel's canonical classification rules; returns a human-readable reason or null when valid. */
function malformedClassificationReason(ref: ClassificationAssignment): string | null {
  const reasons: string[] = [];
  const { system, code } = ref;
  if (system.trim() === "") {
    reasons.push("Classification system is empty.");
  } else if (system !== system.trim() || /\p{Cc}/u.test(system)) {
    reasons.push("Classification system has leading/trailing whitespace or control characters.");
  } else if (system.length > CLASSIFICATION_SYSTEM_ID_MAX) {
    reasons.push(`Classification system exceeds ${CLASSIFICATION_SYSTEM_ID_MAX} characters.`);
  } else if (!CLASSIFICATION_SYSTEM_ID.test(system)) {
    reasons.push(`Classification system "${system}" is not a valid code list id (expected e.g. firm:cost_codes or acme.cost_codes).`);
  }
  if (code.trim() === "") {
    reasons.push("Classification code is empty.");
  } else if (code !== code.trim() || /\p{Cc}/u.test(code)) {
    reasons.push("Classification code has leading/trailing whitespace or control characters.");
  } else if (code.length > CLASSIFICATION_CODE_MAX) {
    reasons.push(`Classification code exceeds ${CLASSIFICATION_CODE_MAX} characters.`);
  }
  return reasons.length > 0 ? reasons.join(" ") : null;
}

/**
 * Check a supplied report's own arithmetic and classification codes before it is pinned:
 * quantity × unit rate against the amount, units, negative rows not marked as deductions,
 * rows that look like subtotals, the sheet's printed subtotals against their rows, and
 * classification code well-formedness, presence, single-system consistency and table membership.
 * Reports only: it never changes, approves or fixes the report, and it reads no model, rate or price book.
 */
export function checkCostReport(input: CostReport, options: CostReportCheckOptions): CostReportCheck {
  if (options !== undefined && options !== null && typeof options === "object") {
    for (const key of Object.keys(options)) {
      if (key !== "roundingTolerance" && key !== "subtotals" && key !== "classification") {
        throw new Error(`Unknown cost.checkReport option "${key}". Use roundingTolerance, subtotals, and classification.`);
      }
    }
  }
  const classificationConfig = parseClassificationConfig(options?.classification);
  return checkReadReport(readCostReport(input), options, classificationConfig);
}

function checkReadReport(report: CostReport, options: CostReportCheckOptions, classificationConfig: ParsedClassificationConfig): CostReportCheck {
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
  let withClassification = 0;
  let firstSystem: string | null = null;
  let firstSystemSourceLine: string | null = null;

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

    if (row.classification !== undefined) {
      withClassification++;
      const malformed = malformedClassificationReason(row.classification);
      if (malformed !== null) {
        findings.push({
          kind: "malformed_classification",
          severity: "error",
          ...rowOf(row),
          system: row.classification.system,
          code: row.classification.code,
          reason: malformed,
        });
      } else {
        const { system, code } = row.classification;
        if (classificationConfig.expectedSystem !== undefined) {
          if (system !== classificationConfig.expectedSystem) {
            findings.push({
              kind: "mixed_classification_system",
              severity: "error",
              ...rowOf(row),
              system,
              code,
              expectedSystem: classificationConfig.expectedSystem,
              reason: `Line uses classification system "${system}", expected "${classificationConfig.expectedSystem}".`,
            });
          }
        } else if (classificationConfig.singleSystem) {
          if (firstSystem === null) {
            firstSystem = system;
            firstSystemSourceLine = row.sourceLine;
          } else if (system !== firstSystem) {
            findings.push({
              kind: "mixed_classification_system",
              severity: "error",
              ...rowOf(row),
              system,
              code,
              expectedSystem: firstSystem,
              reason: `Line uses classification system "${system}", which mixes with "${firstSystem}" first seen at ${firstSystemSourceLine}.`,
            });
          }
        }
        const suppliedTable = classificationConfig.tablesBySystem.get(system);
        if (suppliedTable !== undefined) {
          if (!suppliedTable.has(code)) {
            findings.push({
              kind: "unknown_classification_code",
              severity: "error",
              ...rowOf(row),
              system,
              code,
              reason: `Code "${code}" is not in the supplied "${system}" classification table.`,
            });
          }
        } else {
          const reading = readCode(system, code);
          if (reading.status === "unknown_code") {
            findings.push({
              kind: "unknown_classification_code",
              severity: "error",
              ...rowOf(row),
              system,
              code,
              reason: reading.warning ?? `Code "${code}" is not in "${system}".`,
            });
          }
        }
      }
    } else if (classificationConfig.required) {
      findings.push({
        kind: "missing_classification",
        severity: "error",
        ...rowOf(row),
        system: classificationConfig.expectedSystem ?? null,
        code: null,
        reason: classificationConfig.expectedSystem
          ? `Line has no classification code; expected a code in "${classificationConfig.expectedSystem}".`
          : "Line has no classification code.",
      });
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
    checked: {
      lines: report.lines.length,
      withQuantity,
      withRateAndQuantity,
      ...(classificationConfig.explicit || withClassification > 0 ? { withClassification } : {}),
    },
  };
}

/** What `checkReport` on a reconciliation reads: each report's own printed subtotals and optional classification rules. */
export interface CostReconcileReportCheck {
  readonly budgetSubtotals?: readonly PrintedCostSubtotal[];
  readonly estimateSubtotals?: readonly PrintedCostSubtotal[];
  readonly classification?: true | CostReportClassificationCheckOptions;
}

export interface CostReconcileOptions {
  readonly roundingTolerance: MoneyAmount;
  /** Also check each report's own arithmetic and classification codes, as `checkCostReport` does, and carry the findings beside the standings. */
  readonly checkReport?: true | CostReconcileReportCheck;
}

/** A reconciliation that also carries each report's arithmetic and classification checks. Its standings are the same as without it. */
export interface CheckedCostReconciliation extends CostReconciliation {
  readonly reportChecks: {
    /** "findings" when either report has one, or when matched budget and estimate lines disagree on classification. A finding never changes a standing: the amounts are compared as given. */
    readonly status: "clean" | "findings";
    readonly budget: CostReportCheck;
    readonly estimate: CostReportCheck;
    /** Matched budget and estimate lines carrying conflicting classification codes (or one-sided absence when classification is required). */
    readonly classificationMismatches: readonly CostReportClassificationMismatch[];
  };
}

// Validate each list in checkReadReport so a bad row still names its report.
const printedList = z.custom<readonly PrintedCostSubtotal[]>(Array.isArray).optional();
const reportCheckOptionSchema = z.union([
  z.literal(true),
  z.strictObject({ budgetSubtotals: printedList, estimateSubtotals: printedList, classification: z.unknown().optional() }),
]);

/**
 * Reconcile two pinned reports, and with `checkReport` also check each one's own arithmetic and classification codes with the same tolerance.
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
    throw new Error("Give checkReport as true, or as { budgetSubtotals, estimateSubtotals, classification } with each report's printed subtotals or classification rules.");
  }
  const sides = parsed.data === true ? {} : parsed.data;
  const classificationConfig = parseClassificationConfig(sides.classification as true | CostReportClassificationCheckOptions | undefined);
  // Both reports were read and pinned by the reconciliation above, so each check reads the exact pinned copy.
  const check = (report: CostReport, subtotals: readonly PrintedCostSubtotal[] | undefined, which: string) => {
    try {
      return checkReadReport(report, { roundingTolerance: reconciliation.roundingTolerance, ...(subtotals ? { subtotals } : {}) }, classificationConfig);
    } catch (err) {
      throw new Error(`Checking the ${which}: ${err instanceof Error ? err.message : String(err)}`);
    }
  };
  const budgetCheck = check(pair.budget, sides.budgetSubtotals, "approved budget");
  const estimateCheck = check(pair.estimate, sides.estimateSubtotals, "detailed estimate");
  const classificationMismatches: CostReportClassificationMismatch[] = [];
  for (const comp of reconciliation.lines) {
    if (!comp.budget || !comp.estimate) continue;
    const bClass = comp.budget.classification;
    for (const estRow of comp.estimate.rows) {
      const eClass = estRow.classification;
      if (bClass && eClass) {
        if (bClass.system !== eClass.system || bClass.code !== eClass.code) {
          classificationMismatches.push({
            kind: "classification_mismatch",
            severity: "error",
            category: comp.category,
            line: comp.line,
            sourceLine: estRow.sourceLine,
            budgetSourceLine: comp.budget.sourceLine,
            system: eClass.system,
            code: eClass.code,
            budgetClassification: bClass,
            estimateClassification: eClass,
            reason: `Matched line "${comp.category} / ${comp.line}" has budget code ${bClass.system}:${bClass.code} at ${comp.budget.sourceLine}, but estimate code ${eClass.system}:${eClass.code} at ${estRow.sourceLine}.`,
          });
        }
      } else if (classificationConfig.required && (bClass || eClass)) {
        const present = eClass ?? bClass;
        if (present) {
          classificationMismatches.push({
            kind: "classification_mismatch",
            severity: "error",
            category: comp.category,
            line: comp.line,
            sourceLine: estRow.sourceLine,
            budgetSourceLine: comp.budget.sourceLine,
            system: present.system,
            code: eClass?.code ?? null,
            budgetClassification: bClass ?? null,
            estimateClassification: eClass ?? null,
            reason: bClass
              ? `Matched line "${comp.category} / ${comp.line}" has budget code ${bClass.system}:${bClass.code} at ${comp.budget.sourceLine}, but estimate row at ${estRow.sourceLine} has no classification code.`
              : `Matched line "${comp.category} / ${comp.line}" has no classification code on budget row at ${comp.budget.sourceLine}, but estimate row at ${estRow.sourceLine} has ${present.system}:${present.code}.`,
          });
        }
      }
    }
  }
  const status = budgetCheck.status === "clean" && estimateCheck.status === "clean" && classificationMismatches.length === 0 ? "clean" : "findings";
  return { ...reconciliation, reportChecks: { status, budget: budgetCheck, estimate: estimateCheck, classificationMismatches } };
}
