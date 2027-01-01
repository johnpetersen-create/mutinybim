// SPDX-License-Identifier: Apache-2.0
import type { BimElement, ModelState } from "@permitzip/bim-kernel";
import type { RuleParamValue } from "./rules/registry";
import type { LintConfig } from "./types";

/**
 * Per-target/per-connection verification coverage outcome, evaluated before any
 * finding or severity filtering so zero findings never silently certifies an
 * unmeasured, unbound, disabled, or unsupported check.
 */
export type VerificationStatus = "pass" | "fail" | "unknown" | "not_applicable";

export interface VerificationPoint {
  readonly x: number;
  readonly y: number;
  readonly zMm?: number;
}

export interface VerificationCoverageItem {
  /** Rule id that produced this coverage row. */
  readonly rule: string;
  /** Primary element id being verified. */
  readonly elementId: string;
  /** Partner or target element id when explicitly bound. */
  readonly targetId?: string;
  /** Connection end or sub-location on the element (e.g. "entry", "exit", "base", "top"). */
  readonly end: string;
  /** Measured verification status for this expected check. */
  readonly status: VerificationStatus;
  /** Plain-language explanation of the outcome or why it could not be verified. */
  readonly reason?: string;
  /** Plan and optional elevation marker in millimetres. */
  readonly point?: VerificationPoint;
  /** Structured measured values (e.g. gapMm, usableWidthMm, elevationDeltaMm). */
  readonly measured?: Readonly<Record<string, number | string | boolean>>;
  /** Structured requirement values (e.g. minUsableWidthMm, expectedElevationMm, offsetMm). */
  readonly requirement?: Readonly<Record<string, number | string | boolean>>;
  /** Tolerance in millimetres applied to this measurement. */
  readonly toleranceMm?: number;
  /** Element ids whose edits affect this coverage row. */
  readonly dependencyIds?: readonly string[];
}

export interface VerificationCoverageContext {
  readonly model: ModelState;
  readonly config: LintConfig;
  readonly params: Readonly<Record<string, RuleParamValue>>;
  readonly readIssue?: (element: BimElement, end?: string) => string | undefined;
  readonly partial?: boolean;
}

export interface VerificationRuleCoverageCounts {
  readonly total: number;
  readonly pass: number;
  readonly fail: number;
  readonly unknown: number;
  readonly not_applicable: number;
}

export interface VerificationCoverageSummary extends VerificationRuleCoverageCounts {
  /** True when no expected check was unknown, no requested coverage rule was disabled, every rule named by the caller has coverage here, and the read was complete. */
  readonly complete: boolean;
  /** True only when coverage is complete, fail === 0, and at least one applicable check passed. */
  readonly certified: boolean;
}

/** How many names `uncovered_rules` lists; `count` counts them all. */
const UNCOVERED_NAMES = 10;

export interface UncoveredRules {
  readonly count: number;
  /** The first ten rule ids, in order. */
  readonly rules: readonly string[];
}

export interface VerificationCoverageReport {
  readonly summary: VerificationCoverageSummary;
  readonly by_rule: Readonly<Record<string, VerificationRuleCoverageCounts>>;
  readonly items: readonly VerificationCoverageItem[];
  readonly disabled_rules?: readonly string[];
  /** Rules the caller named that have no coverage here, so nothing in the report verifies them. */
  readonly uncovered_rules?: UncoveredRules;
  readonly partial?: boolean;
  readonly note?: string;
}

export interface LintCoverageOptions {
  readonly config: LintConfig;
  readonly onlyRules?: readonly string[];
  /**
   * The rules the caller asked for by name, when `onlyRules` came from a wider filter such as a clash type
   * (none: `[]`). Absent: every rule in `onlyRules` was named. A named rule with no coverage stops the report
   * being complete; one that a filter brought in is only counted in the note.
   */
  readonly namedRules?: readonly string[];
  readonly level?: string;
  /** Omit to check the model. An explicit empty scope has no candidates. */
  readonly ids?: readonly string[];
  readonly previous?: ModelState | null;
  readonly partial?: boolean;
  readonly readIssue?: (element: BimElement, end?: string) => string | undefined;
}

function emptyCounts(): { total: number; pass: number; fail: number; unknown: number; not_applicable: number } {
  return { total: 0, pass: 0, fail: 0, unknown: 0, not_applicable: 0 };
}

export function summarizeVerificationCoverage(
  rawItems: readonly VerificationCoverageItem[],
  disabledRules: readonly string[] = [],
  partial = false,
  /** Rules named by the caller that have no coverage here, and how many more a filter brought in. */
  uncovered: { readonly named: readonly string[]; readonly filtered: number } = { named: [], filtered: 0 },
): VerificationCoverageReport {
  const items = [...rawItems].sort((a, b) =>
    (a.rule < b.rule ? -1 : a.rule > b.rule ? 1 : 0) ||
    (a.elementId < b.elementId ? -1 : a.elementId > b.elementId ? 1 : 0) ||
    (a.end < b.end ? -1 : a.end > b.end ? 1 : 0) ||
    ((a.targetId ?? "") < (b.targetId ?? "") ? -1 : (a.targetId ?? "") > (b.targetId ?? "") ? 1 : 0),
  );
  const totalCounts = emptyCounts();
  const byRule: Record<string, ReturnType<typeof emptyCounts>> = {};
  for (const item of items) {
    totalCounts.total += 1;
    totalCounts[item.status] += 1;
    const row = (byRule[item.rule] ??= emptyCounts());
    row.total += 1;
    row[item.status] += 1;
  }
  const disabled = [...new Set(disabledRules)].sort();
  const named = [...new Set(uncovered.named)].sort();
  const uncoveredRules: UncoveredRules = { count: named.length, rules: named.slice(0, UNCOVERED_NAMES) };
  const complete = totalCounts.unknown === 0 && !partial && disabled.length === 0 && named.length === 0;
  const certified = complete && totalCounts.fail === 0 && totalCounts.pass > 0;
  const notes: string[] = [];
  if (partial) notes.push("Partial model read: omitted elements or dependencies may leave connections unverified.");
  if (disabled.length > 0) notes.push(`Disabled coverage rules (${disabled.join(", ")}): zero findings cannot certify skipped checks.`);
  if (named.length > 0) {
    const more = named.length - uncoveredRules.rules.length;
    notes.push(`Named rules with no coverage here (${uncoveredRules.rules.join(", ")}${more > 0 ? ` and ${more} more` : ""}): nothing in this report verifies them, so it cannot be certified.`);
  }
  if (uncovered.filtered > 0) notes.push(`${uncovered.filtered} rule${uncovered.filtered === 1 ? "" : "s"} of the chosen types can't report coverage and ${uncovered.filtered === 1 ? "is" : "are"} not part of this verdict.`);
  if (totalCounts.unknown > 0) notes.push(`${totalCounts.unknown} check${totalCounts.unknown === 1 ? " is" : "s are"} unknown and cannot be certified from zero findings.`);
  if (totalCounts.total === 0) notes.push("No bound or profile-required connections were in scope to verify.");
  else if (totalCounts.pass === 0 && totalCounts.fail === 0 && totalCounts.unknown === 0) {
    notes.push("All in-scope connections are explicitly marked not applicable.");
  }
  return {
    summary: { ...totalCounts, complete, certified },
    by_rule: byRule,
    items,
    ...(disabled.length > 0 ? { disabled_rules: disabled } : {}),
    ...(named.length > 0 ? { uncovered_rules: uncoveredRules } : {}),
    ...(partial ? { partial: true } : {}),
    ...(notes.length > 0 ? { note: notes.join(" ") } : {}),
  };
}
