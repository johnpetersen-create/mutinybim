import { elementsOfKind, sha256HexOf, type ModelState } from "@permitzip/bim-kernel";
import { LintDeadline, LintEngine } from "./engine";
import { activeLintRules } from "./rules";
import { isNotChecked } from "./rules/not-checked";
import { inspectLintRules, type RuleDef } from "./rules/registry";
import type { Ruleset } from "./rulesets";
import { effectiveLintConfig } from "./settings";
import { readLintConfig, type Finding, type Severity } from "./types";

/**
 * Lint findings grouped by rule and level, with a page of one group's (or every
 * group's) findings. Read by `checks.groupedClashReport` in scripts and by the
 * live grouped-findings sheet block, so both show the same rows in the same order.
 */
export interface GroupedLintOptions {
  readonly ruleset?: Ruleset;
  readonly skipRules?: readonly string[];
  /**
   * Stop the lint pass after this many milliseconds (above 0, at most 10,000).
   * A cut-off says so (`evaluation: "time_budget_exceeded"`, no total, no page),
   * never a short list that looks complete. Absent: no time limit.
   */
  readonly budgetMs?: number;
  /** A page of findings, for every group or one rule and level. */
  readonly page?: LintFindingPageRequest;
}

/**
 * Where the next page starts. Pass the page's `next` back as `after`. It holds
 * the revision, group, ordered list digest and last finding read, so a model or list that
 * changed since is refused (`stale_cursor`) instead of giving a shifted page.
 */
export interface LintFindingPageCursor {
  readonly revision: number;
  /** Findings already read: the next page starts at this one. */
  readonly offset: number;
  /** The id of the last finding read (the one just before `offset`). */
  readonly lastId: string;
  /** Identifies the group and ordered finding IDs. Pass the cursor back unchanged. */
  readonly listDigest: string;
}

export interface LintFindingPageRequest {
  /** One rule on one level, as `groups` names them. Absent: every finding, in the same order. */
  readonly group?: { readonly rule: string; readonly level: string };
  /** Findings per page, 1 to 50 (default 20). A page also stops early when its rows would pass about 4 KB; `next` then carries on. */
  readonly limit?: number;
  /** The `next` of the page before. Absent: the first page. */
  readonly after?: LintFindingPageCursor;
  /** Also return nextPage when both full pages fit the existing limit on rows and bytes. */
  readonly includeNext?: boolean;
}

export interface LintFindingRow {
  readonly id: string;
  readonly rule: string;
  readonly level: string;
  readonly severity: Severity;
  readonly elements: readonly string[];
  readonly message: string;
}

export type LintFindingPage =
  | {
      readonly status: "available";
      /** Findings in the group (or in all), the same on every page. */
      readonly total: number;
      /** How many come before the first one listed. */
      readonly offset: number;
      /** The revision the page was read at. */
      readonly revision: number;
      readonly findings: readonly LintFindingRow[];
      /** More remain: ask again with `after: next`. Absent: this page reaches the last one. */
      readonly next?: LintFindingPageCursor;
    }
  | {
      readonly status: "stale_cursor";
      /**
       * model_changed: the cursor is from another revision. list_changed: same revision, but the finding
       * before `offset` is another one (the script edited the model, or the ruleset, skipped rules or group
       * differ). past_end: nothing is left at `offset`. Start again from the first page.
       */
      readonly reason: "model_changed" | "list_changed" | "past_end";
      readonly revision: number;
    }
  | { readonly status: "time_budget_exceeded" }
  | {
      /** The finding at `offset` alone is too large to list. It is named, never stepped over; `next` skips it. */
      readonly status: "oversized_finding";
      readonly findingId: string;
      readonly total: number;
      readonly offset: number;
      readonly revision: number;
      readonly next?: LintFindingPageCursor;
    };

export interface LintFindingSample {
  readonly id: string;
  readonly severity: Severity;
  readonly elements: readonly string[];
  readonly message: string;
}

export interface LintFindingGroup {
  readonly rule: string;
  readonly level: string;
  readonly count: number;
  readonly bySeverity: Readonly<Record<Severity, number>>;
  readonly sample?: LintFindingSample;
}

export type LintRuleCheck =
  | { readonly rule: string; readonly status: "checked"; readonly subjects: number }
  | { readonly rule: string; readonly status: "partial"; readonly subjects: number }
  | { readonly rule: string; readonly status: "skipped"; readonly reason: "disabled" | "outside_ruleset" | "no_targets" | "time_budget_exceeded" }
  | { readonly rule: string; readonly status: "unsupported"; readonly reason: string };

export interface GroupedLintReport {
  readonly ruleset: Ruleset;
  readonly modelCoverage: "complete_native_model" | "script_slice_only";
  readonly linkedModels: "excluded";
  /** finished, or time_budget_exceeded: the pass was cut off, so there is no total, no groups and no page. */
  readonly evaluation: "finished" | "time_budget_exceeded";
  /** Every finding. Null when the pass was cut off. */
  readonly total: number | null;
  readonly groups: readonly LintFindingGroup[];
  readonly omittedGroups: number;
  /** Findings in the omitted groups. Counts on shown groups include their entire group, not only the sample. */
  readonly omittedFindings: number;
  /** Only when `page` was asked for. */
  readonly page?: LintFindingPage;
  /** Next page from this pass, when requested and it fits. Otherwise use page.next as page.after. */
  readonly nextPage?: LintFindingPage;
  readonly coverage: {
    readonly checked: number;
    readonly skipped: number;
    readonly unsupported: number;
    /** Rules the cut-off stopped part way. */
    readonly partial: number;
    readonly rules: readonly LintRuleCheck[];
    readonly omittedRules: number;
  };
}

/** Leave ample room below the script report's 16 KiB limit, including its wrapper and label. */
const GROUP_BYTES = 7_000;
const COVERAGE_BYTES = 4_000;
const SAMPLE_BYTES = 1_000;
const PAGE_BYTES = 4_000;
const MAX_GROUPS = 16;
const MAX_RULE_DETAILS = 30;
/** Findings on a page when `limit` is absent, and the most a page takes. */
export const LINT_PAGE_DEFAULT = 20;
export const LINT_PAGE_MAX = 50;
const MAX_BUDGET_MS = 10_000;

/** A `checks.groupedClashReport` option that is refused (a wrong limit, cursor, rule or level). */
export class GroupedLintOptionsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GroupedLintOptionsError";
  }
}

/** The UTF-8 size of a value's JSON. */
const jsonBytes = (value: unknown): number => new TextEncoder().encode(JSON.stringify(value) ?? "").length;

/** Keep exact stable IDs, never truncated ones. Unusually large rows can be left out instead. */
function bounded<T>(items: Iterable<T>, limit: number, maxBytes: number): T[] {
  const out: T[] = [];
  let bytes = 2; // JSON array brackets.
  for (const item of items) {
    if (out.length >= limit) break;
    const rowBytes = jsonBytes(item) + (out.length ? 1 : 0);
    if (bytes + rowBytes > maxBytes) continue;
    out.push(item);
    bytes += rowBytes;
  }
  return out;
}

function groupFindings(findings: readonly Finding[]) {
  const groups = new Map<string, {
    rule: string; level: string; count: number; bySeverity: Record<Severity, number>; sample?: LintFindingSample;
  }>();
  for (const f of findings) {
    // A failed check gets its own group: its count is not a count of problems.
    const key = JSON.stringify([f.rule, f.at.level, isNotChecked(f)]);
    let group = groups.get(key);
    if (!group) {
      const sample = { id: f.id, severity: f.severity, elements: f.elementIds, message: f.message };
      group = {
        rule: f.rule, level: f.at.level, count: 0, bySeverity: { error: 0, warning: 0, info: 0 },
        ...(jsonBytes(sample) <= SAMPLE_BYTES ? { sample } : {}),
      };
      groups.set(key, group);
    }
    group.count++;
    group.bySeverity[f.severity]++;
  }
  // The engine orders findings worst first, then by stable ID. A group's first
  // instance determines both its rank and its representative sample.
  const visible = bounded(groups.values(), MAX_GROUPS, GROUP_BYTES);
  return {
    total: findings.length,
    groups: visible,
    omittedGroups: groups.size - visible.length,
    omittedFindings: findings.length - visible.reduce((n, group) => n + group.count, 0),
  };
}

const rowOf = (f: Finding): LintFindingRow => ({ id: f.id, rule: f.rule, level: f.at.level, severity: f.severity, elements: f.elementIds, message: f.message });

/**
 * One page, in the engine's order (worst first, then by finding id): the same on
 * every call with the same model and options. Every listed finding keeps all its
 * element ids. A page stops before a row that would not fit, and a single row too
 * large for any page is named instead of being stepped over in silence.
 */
function findingPage(findings: readonly Finding[], request: LintFindingPageRequest, revision: number, modelId: string): LintFindingPage {
  const group = request.group;
  const rows = group ? findings.filter((f) => f.rule === group.rule && f.at.level === group.level) : findings;
  const after = request.after;
  // Multiple rule sets can produce different results at the same revision.
  // Only hash when issuing or checking a cursor, and at most once per page.
  let digest: string | undefined;
  const listDigest = () => digest ??= sha256HexOf(JSON.stringify([modelId, group?.rule, group?.level, rows.map((f) => f.id)]));
  if (after) {
    if (after.revision !== revision) return { status: "stale_cursor", reason: "model_changed", revision };
    if (after.offset > rows.length || rows[after.offset - 1]?.id !== after.lastId || after.listDigest !== listDigest()) return { status: "stale_cursor", reason: "list_changed", revision };
    if (after.offset === rows.length) return { status: "stale_cursor", reason: "past_end", revision };
  }
  const offset = after?.offset ?? 0;
  const limit = request.limit ?? LINT_PAGE_DEFAULT;
  const cursor = (at: number) => {
    const last = rows[at - 1];
    return last && at < rows.length ? { next: { revision, offset: at, lastId: last.id, listDigest: listDigest() } } : {};
  };
  const first = rows[offset];
  if (first && jsonBytes([rowOf(first)]) > PAGE_BYTES) {
    return { status: "oversized_finding", findingId: first.id, total: rows.length, offset, revision, ...cursor(offset + 1) };
  }
  const page: LintFindingRow[] = [];
  let bytes = 2;
  for (let i = offset; i < rows.length && page.length < limit; i++) {
    const finding = rows[i];
    if (!finding) throw new Error("Missing finding in page");
    const row = rowOf(finding);
    const size = jsonBytes(row) + (page.length ? 1 : 0);
    if (bytes + size > PAGE_BYTES) break;
    page.push(row);
    bytes += size;
  }
  return { status: "available", total: rows.length, offset, revision, findings: page, ...cursor(offset + page.length) };
}

/** A wrong option is refused by name before the pass, so it is never read as "no findings". */
function optionsProblem(options: GroupedLintOptions, rules: readonly RuleDef[]): string | null {
  const { budgetMs, page } = options;
  if (budgetMs !== undefined && !(typeof budgetMs === "number" && Number.isFinite(budgetMs) && budgetMs > 0 && budgetMs <= MAX_BUDGET_MS)) {
    return `budgetMs is a time in milliseconds above 0 and at most ${MAX_BUDGET_MS.toLocaleString("en-US")}; ${JSON.stringify(budgetMs)} isn't one.`;
  }
  if (page === undefined) return null;
  if (typeof page !== "object" || page === null || Array.isArray(page)) return "page is { group?, limit?, after?, includeNext? }.";
  const unknown = Object.keys(page).filter((k) => k !== "group" && k !== "limit" && k !== "after" && k !== "includeNext");
  if (unknown.length > 0) return `page takes group, limit, after and includeNext. ${unknown.join(", ")} isn't one of them.`;
  if (page.includeNext !== undefined && typeof page.includeNext !== "boolean") return "page.includeNext must be true or false.";
  const { limit, group, after } = page;
  if (limit !== undefined && !(Number.isInteger(limit) && limit >= 1 && limit <= LINT_PAGE_MAX)) {
    return `page.limit is a whole number from 1 to ${LINT_PAGE_MAX}; ${JSON.stringify(limit)} isn't one.`;
  }
  if (after !== undefined && !(after && typeof after === "object" && Number.isSafeInteger(after.revision) &&
      Number.isSafeInteger(after.offset) && after.offset >= 1 && typeof after.lastId === "string" && after.lastId.length > 0 &&
      typeof after.listDigest === "string" && /^[a-f0-9]{64}$/.test(after.listDigest))) {
    return "page.after is the `next` of the page before, as it was given: { revision, offset, lastId, listDigest }.";
  }
  if (group !== undefined) {
    if (!group || typeof group !== "object" || typeof group.rule !== "string" || typeof group.level !== "string") return "page.group is { rule, level }, as a group names them.";
    if (!rules.some((r) => r.id === group.rule)) return `No lint rule is called ${JSON.stringify(group.rule)}. Use a rule id as the groups and coverage name it.`;
  }
  return null;
}

/** A level no finding and no level record names is refused, so a misspelt one is never read as an empty group. */
function levelProblem(model: ModelState, findings: readonly Finding[], level: string): string | null {
  if (findings.some((f) => f.at.level === level)) return null;
  const levels = elementsOfKind(model.elements, "level");
  if (levels.some((l) => l.name === level || l.id === level)) return null;
  const names = [...new Set(levels.map((l) => l.name))].sort();
  return `No level is called ${JSON.stringify(level)}${names.length > 0 ? `; the levels are ${names.map((n) => JSON.stringify(n)).join(", ")}` : ""}.`;
}

/**
 * Same lint engine and rules as the existing report, with an instrumented
 * rule list in this opt-in read only. Availability and invocation counters
 * come from that very execution, not from assumptions about what a rule ran on.
 * `complete` says whether `model` is the whole native model or a script's slice.
 */
export function evaluateGroupedLint(model: ModelState, options: GroupedLintOptions, complete: boolean, sourceRules: readonly RuleDef[] = activeLintRules()): GroupedLintReport {
  const problem = optionsProblem(options, sourceRules);
  if (problem) throw new GroupedLintOptionsError(problem);
  const config = readLintConfig({
    ruleset: options.ruleset ?? "coordination",
    include_linked: false,
    ...(options.skipRules ? { disabled_rules: [...options.skipRules] } : {}),
  });
  const ran = new Map<string, number>();
  const unavailable = new Map<string, string>();
  const tracked: RuleDef[] = sourceRules.map((rule) => ({
    ...rule,
    available(ctx) {
      const reason = rule.available?.(ctx) ?? null;
      if (reason !== null) unavailable.set(rule.id, reason);
      return reason;
    },
    run(ctx, el) {
      ran.set(rule.id, (ran.get(rule.id) ?? 0) + 1);
      rule.run(ctx, el);
    },
  }));
  const engine = new LintEngine(tracked);
  const deadline = options.budgetMs === undefined ? undefined : performance.now() + options.budgetMs;
  let findings: readonly Finding[] = [];
  let timedOut = false;
  try {
    engine.build(model);
    if (deadline !== undefined && performance.now() > deadline) throw new LintDeadline();
    findings = engine.check({ config, partial: !complete, ...(deadline === undefined ? {} : { deadline }) });
    if (deadline !== undefined && performance.now() > deadline) throw new LintDeadline();
  } catch (error) {
    // not skipped: a deadline returns an explicit incomplete result.
    if (!(error instanceof LintDeadline)) throw error;
    timedOut = true;
    findings = [];
  }
  const group = options.page?.group;
  const wrongLevel = !timedOut && group ? levelProblem(model, findings, group.level) : null;
  if (wrongLevel) throw new GroupedLintOptionsError(wrongLevel);
  const summary = timedOut ? { total: null, groups: [], omittedGroups: 0, omittedFindings: 0 } : groupFindings(findings);
  // Printed names are the group keys. Resolve an id only if it is not
  // itself a displayed group, so copying a reported group always works.
  const level = group && !timedOut && !findings.some(f => f.rule === group.rule && f.at.level === group.level)
    ? elementsOfKind(model.elements, "level").find(l => l.id === group.level)?.name : undefined;
  const selection = options.page && group && level ? { ...options.page, group: { ...group, level } } : options.page;
  const page = selection && (timedOut ? { status: "time_budget_exceeded" as const } : findingPage(findings, selection, model.revision, model.modelId));
  // Reuse only this pass. Go through the same cursor check and never truncate a
  // continuation to make it fit. Callers can always continue from the first page.
  let nextPage: LintFindingPage | undefined;
  if (selection?.includeNext === true && page?.status === "available" && page.next) {
    const next = findingPage(findings, { ...selection, after: page.next }, model.revision, model.modelId);
    if (next.status === "available" && page.findings.length + next.findings.length <= LINT_PAGE_MAX && jsonBytes({ page, nextPage: next }) <= PAGE_BYTES) {
      nextPage = next;
    }
  }
  const failed = new Map<string, number>();
  for (const f of findings) if (isNotChecked(f)) failed.set(f.rule, (failed.get(f.rule) ?? 0) + 1);

  const checked: LintRuleCheck[] = [], partial: LintRuleCheck[] = [], skipped: LintRuleCheck[] = [], disabledChecks: LintRuleCheck[] = [], unsupported: LintRuleCheck[] = [];
  const disabled = new Set(config.disabled_rules);
  // Inspect the same firm, project and session settings that the engine ran.
  for (const { id, inRuleset, enabled } of inspectLintRules(sourceRules, effectiveLintConfig(model, config))) {
    const reason = unavailable.get(id);
    const subjects = ran.get(id);
    const failures = failed.get(id) ?? 0;
    if (reason !== undefined) unsupported.push({ rule: id, status: "unsupported", reason });
    else if (subjects && timedOut) partial.push({ rule: id, status: "partial", subjects });
    else if (subjects && subjects === failures) unsupported.push({ rule: id, status: "unsupported", reason: "The check failed on everything it read" });
    else if (subjects) checked.push({ rule: id, status: "checked", subjects: subjects - failures });
    else if (!enabled && (inRuleset || disabled.has(id))) disabledChecks.push({ rule: id, status: "skipped", reason: "disabled" });
    else skipped.push({ rule: id, status: "skipped", reason: !enabled ? "outside_ruleset" : timedOut ? "time_budget_exceeded" : "no_targets" });
  }
  const rules = bounded([...unsupported, ...partial, ...disabledChecks, ...checked, ...skipped], MAX_RULE_DETAILS, COVERAGE_BYTES);
  const skippedCount = skipped.length + disabledChecks.length;

  return {
    ruleset: config.ruleset, modelCoverage: complete ? "complete_native_model" : "script_slice_only", linkedModels: "excluded",
    evaluation: timedOut ? "time_budget_exceeded" : "finished",
    ...summary,
    ...(page ? { page } : {}),
    ...(nextPage ? { nextPage } : {}),
    coverage: {
      checked: checked.length, skipped: skippedCount, unsupported: unsupported.length, partial: partial.length, rules,
      omittedRules: checked.length + partial.length + skippedCount + unsupported.length - rules.length,
    },
  };
}
