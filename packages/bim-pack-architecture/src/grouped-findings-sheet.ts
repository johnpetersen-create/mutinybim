// SPDX-License-Identifier: Apache-2.0
import type { ModelState } from "@permitzip/bim-kernel";
import type { CalcSheetBuildRequest, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import { activePackSet, withDefaultModelStatePacks, type PackSet } from "@permitzip/bim-kernel/packs";
import { GroupedLintOptionsError, LINT_PAGE_MAX, evaluateGroupedLint, type GroupedLintReport, RULESETS, type Ruleset } from "@permitzip/bim-lint";

/**
 * `architecture.grouped_findings` as a live block: the lint findings of a rule
 * set over the whole model, grouped by rule and level, and under the groups the
 * first page of one rule's findings on one level with the line that says how
 * many more remain. The same read as `checks.groupedClashReport` with `page`
 * (bim-lint's evaluateGroupedLint), worked out on every read, so it follows the
 * model; a sheet holding it redraws on any model edit.
 */

export const GROUPED_FINDINGS_SHEET_ID = "architecture.grouped_findings";

const DEFAULT_LIMIT = 5;

/** Plain characters a printed sheet's font has. */
const printable = (text: string) => text.replace(/…/g, "...").replace(/[–—]/g, "-").replace(/[“”]/g, '"').replace(/[‘’]/g, "'");
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

interface SheetOptions { readonly ruleset: Ruleset; readonly rule?: string; readonly level?: string; readonly limit: number }

function optionsOf(raw: Readonly<Record<string, unknown>> | undefined): SheetOptions | { readonly refused: string } {
  const o = raw ?? {};
  const known = new Set(["ruleset", "rule", "level", "limit"]);
  const unknown = Object.keys(o).filter((k) => !known.has(k));
  if (unknown.length > 0) return { refused: `The grouped findings block takes ruleset, rule, level and limit; ${unknown.join(", ")} is not one of them.` };
  const ruleset = o.ruleset ?? "coordination";
  if (typeof ruleset !== "string" || !(RULESETS as readonly string[]).includes(ruleset)) return { refused: `ruleset is one of ${RULESETS.join(", ")}.` };
  if (o.rule !== undefined && typeof o.rule !== "string") return { refused: "rule is a lint rule id." };
  if (o.level !== undefined && typeof o.level !== "string") return { refused: "level is a level name." };
  if ((o.rule === undefined) !== (o.level === undefined)) return { refused: "Give rule and level together, or neither for the first group." };
  const limit = o.limit ?? DEFAULT_LIMIT;
  if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > LINT_PAGE_MAX) return { refused: `limit is a whole number from 1 to ${LINT_PAGE_MAX}.` };
  return { ruleset: ruleset as Ruleset, limit, ...(o.rule !== undefined ? { rule: o.rule as string, level: o.level as string } : {}) };
}

/** One lint pass per model, rule set and page: a redraw of an unchanged model reads it again. */
const memo = new WeakMap<ModelState, Map<string, { readonly packs: PackSet; readonly report: GroupedLintReport }>>();

function report(model: ModelState, options: SheetOptions): GroupedLintReport {
  return withDefaultModelStatePacks(model, () => {
    const packs = activePackSet();
    const key = JSON.stringify([options.ruleset, options.rule ?? null, options.level ?? null, options.limit]);
    const hit = memo.get(model)?.get(key);
    if (hit && hit.packs === packs) return hit.report;
    const whole = evaluateGroupedLint(model, { ruleset: options.ruleset }, true);
    const group = options.rule !== undefined && options.level !== undefined ? { rule: options.rule, level: options.level } : whole.groups[0] && { rule: whole.groups[0].rule, level: whole.groups[0].level };
    const value = group ? evaluateGroupedLint(model, { ruleset: options.ruleset, page: { group, limit: options.limit } }, true) : whole;
    let byKey = memo.get(model);
    if (!byKey) memo.set(model, byKey = new Map<string, { readonly packs: PackSet; readonly report: GroupedLintReport }>());
    const oldest = byKey.keys().next();
    if (byKey.size >= 4 && !oldest.done) byKey.delete(oldest.value);
    byKey.set(key, { packs, report: value });
    return value;
  });
}

// Document checks draw sheets synchronously. A report reached during that
// draw must not launch another whole-model pass, even on a projected copy.
let drawingReport = false;

export function groupedFindingsSheetSpec(model: ModelState, request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const parsed = optionsOf(request.options);
  if ("refused" in parsed) return parsed;
  if (drawingReport) return { refused: "The grouped report is already checking the sheets. Open it separately to read its findings." };
  let read: GroupedLintReport;
  drawingReport = true;
  try {
    read = report(model, parsed);
  } catch (error) {
    // not skipped: invalid settings are reported on the sheet.
    if (error instanceof GroupedLintOptionsError) return { refused: error.message };
    throw error;
  } finally {
    drawingReport = false;
  }
  const total = read.total ?? 0;
  const page = read.page?.status === "available" ? read.page : undefined;
  const first = page?.findings[0];
  const named = parsed.rule !== undefined && parsed.level !== undefined ? { rule: parsed.rule, level: parsed.level } : first ? { rule: first.rule, level: first.level } : undefined;
  const pageRows = page ? page.findings.map((f, i) => [String(page.offset + i + 1), f.severity, f.elements.slice(0, 3).join(", ") + (f.elements.length > 3 ? " ..." : ""), printable(f.message)]) : [];
  const remaining = page ? page.total - page.offset - page.findings.length : 0;
  const unsupported = read.coverage.rules.filter((r) => r.status === "unsupported");
  return {
    template: GROUPED_FINDINGS_SHEET_ID,
    title: `Grouped ${read.ruleset} findings, whole model: ${plural(total, "finding")} in ${plural(read.groups.length + read.omittedGroups, "group")}`,
    inputs: [{ key: "total", label: "Findings in all", unit: "1", bind: { from: "typed", value: total }, basis: "each counted once, under its rule and its level" }],
    lookups: [],
    steps: [],
    checks: [],
    citations: [
      { section: "Same rows as the script read", note: "checks.groupedClashReport with page: { group: { rule, level }, limit } lists these findings in this order; its next carries on where this page stops." },
      { section: "A zero is not a pass", note: "Read the rules that did not run before relying on a count. Linked models are not checked." },
    ],
    sections: [
      {
        title: read.omittedGroups > 0 ? `By rule and level (first ${read.groups.length} of ${read.groups.length + read.omittedGroups} groups)` : "By rule and level",
        headers: ["Rule", "Level", "Findings", "Errors", "Warnings", "Info"],
        rows: read.groups.map((g) => [g.rule, printable(g.level), String(g.count), String(g.bySeverity.error), String(g.bySeverity.warning), String(g.bySeverity.info)]),
      },
      ...(read.omittedGroups > 0 ? [{ title: "Groups not listed", headers: ["Groups", "Findings"], rows: [[String(read.omittedGroups), String(read.omittedFindings)]] }] : []),
      ...(named && page ? [{
        title: `${named.rule} on ${printable(named.level)}: findings ${page.findings.length > 0 ? `${page.offset + 1} to ${page.offset + page.findings.length}` : "none"} of ${page.total}`,
        headers: ["#", "Severity", "Elements", "Finding"],
        rows: pageRows.length > 0 ? pageRows : [["-", "-", "-", "(no findings of this rule on this level)"]],
      }, {
        title: "Next page",
        headers: ["More remain", "How to read them"],
        rows: [remaining > 0 ? [String(remaining), "pass the page's next back as page.after"] : ["0", "this page reaches the last one"]],
      }] : []),
      {
        title: "Rules",
        headers: ["Checked", "Skipped", "Could not run"],
        rows: [[String(read.coverage.checked), String(read.coverage.skipped), String(read.coverage.unsupported)]],
      },
      ...(unsupported.length > 0 ? [{ title: "Could not run", headers: ["Rule", "Why"], rows: unsupported.map((r) => [r.rule, printable(r.status === "unsupported" ? r.reason : "")]) }] : []),
    ],
    result: { key: "total", label: "Lint findings, grouped by rule and level" },
  };
}

export const GROUPED_FINDINGS_SHEET: CalcSheetTemplateRow = {
  id: GROUPED_FINDINGS_SHEET_ID,
  label: "Grouped lint findings: by rule and level, with one rule's findings a page at a time",
  discipline: "architecture",
  readsWholeModel: true,
  build: (model, request) => groupedFindingsSheetSpec(model, request),
};
