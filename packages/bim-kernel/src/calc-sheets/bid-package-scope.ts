// SPDX-License-Identifier: Apache-2.0
import { bidPackageScope, bidPackageScopeProblems, type BidPackageScopeOptions } from "../cost/bid-package-scope";
import { extractBidPackageDef, type BidPackageDef, type BidPackageLine, type BidPackageResult } from "../cost/bid-packages";
import { phasesWithWork } from "../cost/phase-work";
import { unitSystemOf } from "../display-units";
import type { SheetMatchReason } from "../drawing/sheets-showing";
import type { PackRefusal } from "../packs/points";
import { quantityAmountWords } from "../qto/delta";
import type { BimElement, ModelState } from "../types";
import type { CalcSheetBuildRequest, CalcSheetTemplateRow } from "./point";
import { quantityMeasureWord } from "./quantity-change";
import type { CalcSheetSpec, CalcSheetTableSection } from "./types";

/**
 * Live bid package scope cover sheet block (#2284, step 2). Stores only the
 * package definition and scope options; each time the sheet draws or prints it
 * recomputes the package's quantities, matching drawing sheets, unshown
 * elements, and open questions from the live model (`bidPackageScope`).
 * Quantities, drawings and open questions only: never stores or prints money.
 */

export const BID_PACKAGE_SCOPE_SHEET_ID = "kernel.bid_package_scope";

const OPTION_MAX = 400;
const MARKS_SHOWN = 6;
const QUESTION_TEXT_MAX = 90;

const PACKAGE_FIELDS = ["id", "label", "system", "codes", "exclude", "include", "splitRole", "allowSharedWith"] as const;
const OPTION_RE = /^package\.(id|label|system|codes|exclude|include|splitRole|allowSharedWith)$/;

export type BidPackageScopeBlockOptions = Omit<BidPackageScopeOptions, "price">;

export interface BidPackageScopeBlockInput {
  readonly package: BidPackageDef;
  readonly options: BidPackageScopeBlockOptions;
}

/** Flat block options for one bid package scope sheet, or a refusal in words. */
export function bidPackageScopeSheetOptions(
  pkg: BidPackageDef | BidPackageResult,
  options: BidPackageScopeBlockOptions = {},
): Readonly<Record<string, string>> | PackRefusal {
  if ("price" in (options as Record<string, unknown>)) {
    return { refused: "Bid package scope block: price is not allowed on a sheet block (quantities, drawings and open questions only)." };
  }
  const problems = bidPackageScopeProblems(pkg, options);
  if (problems.length > 0) return { refused: `Bid package scope: ${problems.join("; ")}.` };
  const def = extractBidPackageDef(pkg, true);
  const out: Record<string, string> = {};
  const put = (key: string, value: string) => {
    if (value.length > OPTION_MAX) {
      throw new RangeError(`${key} is ${value.length} characters; a block option holds ${OPTION_MAX}. Use fewer codes or ids, or a shorter code prefix.`);
    }
    out[key] = value;
  };
  try {
    for (const c of def.codes ?? []) if (c.includes(";")) throw new RangeError(`package ${def.id}: a code prefix in a block can't contain ";"`);
    for (const id of [...(def.exclude ?? []), ...(def.include ?? [])]) if (id.includes(",")) throw new RangeError(`package ${def.id}: an element id in a block can't contain ","`);
    for (const peerId of def.allowSharedWith ?? []) if (peerId.includes(",")) throw new RangeError(`package ${def.id}: a shared package id in a block can't contain ","`);
    put("package.id", def.id);
    if (def.label !== undefined) put("package.label", def.label);
    if (def.system !== undefined) put("package.system", def.system);
    if (def.codes !== undefined) put("package.codes", def.codes.join(";"));
    if (def.exclude !== undefined) put("package.exclude", def.exclude.join(","));
    if (def.include !== undefined) put("package.include", def.include.join(","));
    if (def.splitRole !== undefined) put("package.splitRole", def.splitRole);
    if (def.allowSharedWith !== undefined) put("package.allowSharedWith", def.allowSharedWith.join(","));
    if (options.system !== undefined) put("system", options.system);
    if (options.phaseId !== undefined) put("phaseId", options.phaseId);
    if (options.discipline !== undefined) put("discipline", options.discipline);
  } catch (err) {
    if (err instanceof RangeError) return { refused: `Bid package scope: ${err.message}.` };
    throw err;
  }
  return out;
}

const splitList = (v: string, sep: string) => (v === "" ? [] : v.split(sep));

/** Decode a bid package scope block's flat options, or refuse in words. */
export function bidPackageScopeInputFromOptions(
  options: Readonly<Record<string, unknown>> | undefined,
): BidPackageScopeBlockInput | PackRefusal {
  const o = options ?? {};
  const row: Partial<Record<(typeof PACKAGE_FIELDS)[number], string>> = {};
  const opts: { system?: string; phaseId?: string; discipline?: string } = {};
  for (const [key, value] of Object.entries(o)) {
    if (typeof value !== "string") return { refused: `Bid package scope block option ${key} must be text.` };
    if (key === "system" || key === "phaseId" || key === "discipline") {
      opts[key] = value;
      continue;
    }
    const m = OPTION_RE.exec(key);
    if (!m) return { refused: `Bid package scope block: unknown option ${key}.` };
    row[m[1] as (typeof PACKAGE_FIELDS)[number]] = value;
  }
  if (row.id === undefined) {
    return { refused: "A bid package scope block names its package (options package.id, package.system, package.codes, ...)." };
  }
  const pkg: BidPackageDef = {
    id: row.id,
    ...(row.label !== undefined ? { label: row.label } : {}),
    ...(row.system !== undefined ? { system: row.system } : {}),
    ...(row.codes !== undefined ? { codes: splitList(row.codes, ";") } : {}),
    ...(row.exclude !== undefined ? { exclude: splitList(row.exclude, ",") } : {}),
    ...(row.include !== undefined ? { include: splitList(row.include, ",") } : {}),
    ...(row.splitRole !== undefined ? { splitRole: row.splitRole } : {}),
    ...(row.allowSharedWith !== undefined ? { allowSharedWith: splitList(row.allowSharedWith, ",") } : {}),
  };
  const problems = bidPackageScopeProblems(pkg, opts);
  if (problems.length > 0) return { refused: `Bid package scope: ${problems.join("; ")}.` };
  return { package: pkg, options: opts };
}

type Elements = Readonly<Record<string, BimElement>>;

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

function markOf(elements: Elements, id: string): string {
  const el = elements[id] as (BimElement & { readonly mark?: unknown }) | undefined;
  return el && typeof el.mark === "string" && el.mark !== "" ? el.mark : id;
}

function marks(elements: Elements, ids: readonly string[]): string {
  const shown = ids.slice(0, MARKS_SHOWN).map((id) => markOf(elements, id)).join(", ");
  return ids.length > MARKS_SHOWN ? `${shown} and ${ids.length - MARKS_SHOWN} more` : shown;
}

function clipText(text: string): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > QUESTION_TEXT_MAX ? `${clean.slice(0, QUESTION_TEXT_MAX - 1)}…` : clean;
}

function reasonWord(reason: SheetMatchReason): string {
  switch (reason) {
    case "direct_anchor": return "Direct";
    case "linked_detail": return "Detail";
    case "viewport_plan": return "Plan";
    case "viewport_section": return "Section";
    case "viewport_3d": return "3D";
  }
}

interface Row {
  readonly label: string;
  readonly line: BidPackageLine;
  value: number;
  readonly ids: Set<string>;
}

function collapse(lines: readonly BidPackageLine[]): Row[] {
  const rows = new Map<string, Row>();
  for (const l of lines) {
    const k = `${l.groupKey}\u0000${l.measure}\u0000${l.work}`;
    let row = rows.get(k);
    if (!row) {
      const what = `${l.groupLabel} — ${quantityMeasureWord(l.measure)}${l.work === "demolition" ? " (demolition)" : ""}`;
      rows.set(k, (row = { label: what, line: l, value: 0, ids: new Set() }));
    }
    row.value += l.value;
    for (const id of l.elementIds) row.ids.add(id);
  }
  return [...rows.values()];
}

function scopeWords(p: BidPackageResult): string {
  const parts: string[] = [];
  if (p.codes.length > 0) parts.push(`${p.system ?? ""} ${p.codes.map((c) => `${c}…`).join(", ")}`);
  if (p.exclude.length > 0) parts.push(`less ${p.exclude.join(", ")}`);
  if (p.include.length > 0) parts.push(`plus ${p.include.join(", ")}`);
  if (p.unmatchedCodes.length > 0) parts.push(`no element coded ${p.unmatchedCodes.join(", ")}`);
  return parts.length > 0 ? parts.join("; ") : "nothing named";
}

/** Build the live calc-sheet spec for one bid package cover sheet (quantities, drawings, open questions; no amounts). */
export function bidPackageScopeSheetSpec(model: ModelState, input: BidPackageScopeBlockInput): CalcSheetSpec {
  const scope = bidPackageScope(model, input.package, input.options);
  const pkg = scope.package;
  const elements = model.elements;
  const display = unitSystemOf(model) === "metric" ? "metric" : "us";
  const amount = (r: Row) => quantityAmountWords({ key: r.line.measure, kind: r.line.measureKind, unit: r.line.unit, from: "" }, r.value, display);

  const phaseId = input.options.phaseId;
  const phase = phaseId === undefined ? "every phase after Existing" : `${phasesWithWork(model).find((p) => p.id === phaseId)?.name ?? phaseId} alone`;
  const headingLabel = pkg.label === pkg.id ? pkg.id : `${pkg.id} ${pkg.label}`;
  const titleSuffix = pkg.splitRole !== null ? `${headingLabel} (${pkg.splitRole})` : headingLabel;
  const shownCount = pkg.elementIds.length - scope.unshownElementIds.length;

  const summaryRows: string[][] = [
    ["Package", headingLabel],
    ["Scope", scopeWords(pkg)],
    ...(pkg.splitRole !== null || pkg.allowSharedWith.length > 0
      ? [[
          "Split role",
          [
            ...(pkg.splitRole !== null ? [pkg.splitRole] : []),
            ...(pkg.allowSharedWith.length > 0 ? [`shared with ${pkg.allowSharedWith.join(", ")}`] : []),
          ].join("; "),
        ]]
      : []),
    ["Phase", phase],
    ...(scope.discipline !== null ? [["Question discipline", scope.discipline]] : []),
    [
      "Drawing coverage",
      pkg.elementIds.length === 0
        ? "No elements in package"
        : `${shownCount} of ${plural(pkg.elementIds.length, "element")} shown across ${plural(scope.sheets.length, "sheet")}`,
    ],
    ["Elements not shown on any sheet", scope.unshownElementIds.length === 0 ? "None" : marks(elements, scope.unshownElementIds)],
    [
      "Open questions",
      scope.openQuestions.length === 0
        ? "None"
        : `${plural(scope.openQuestions.length, "open question")} (${scope.blockingQuestionCount} blocking issue)`,
    ],
  ];
  if (scope.namedProblems.length > 0) {
    summaryRows.push([
      "Named elements not used",
      scope.namedProblems
        .map((n) => `${n.elementId} (${n.list}: ${n.reason === "not_in_model" ? "not in the model" : n.reason === "not_measured" ? "no work measured" : "no code of the package takes it"})`)
        .join("; "),
    ]);
  }

  const quantityRows = collapse(pkg.lines).map((r) => [r.label, amount(r), String(r.ids.size)]);
  const drawingRows = scope.sheets.map((s) => [
    s.sheetNumber,
    s.sheetTitle,
    String(s.matchedElementIds.length),
    s.reasons.map(reasonWord).join(", "),
  ]);
  const questionRows = scope.openQuestions.map((q) => [
    q.number,
    clipText(q.text),
    q.askOf,
    `${q.blocksIssue ? "Blocks issue" : "Open"} (${q.matchedBy.join(", ")})`,
  ]);

  const sections: CalcSheetTableSection[] = [
    { title: "Scope summary", headers: ["Field", "Value"], rows: summaryRows },
    {
      title: "Quantities",
      headers: ["Line", "Quantity", "Elements"],
      rows: quantityRows.length > 0 ? quantityRows : [["No lines in package", "—", "0"]],
    },
    {
      title: "Drawings index",
      headers: ["Sheet", "Title", "Elements shown", "Basis"],
      rows: drawingRows.length > 0 ? drawingRows : [["None", "No drawing sheet shows elements of this package", "0", "—"]],
    },
    {
      title: "Open questions",
      headers: ["Number", "Question", "Ask of", "Status"],
      rows: questionRows.length > 0 ? questionRows : [["None", "No open questions on this package", "—", "—"]],
    },
  ];

  return {
    template: BID_PACKAGE_SCOPE_SHEET_ID,
    title: `Bid package scope — ${titleSuffix}`,
    inputs: [
      {
        key: "elements",
        label: "Elements in scope",
        unit: "1",
        bind: { from: "typed", value: pkg.elementIds.length },
        basis: `${scopeWords(pkg)} (${phase}); worked again from the model each time the sheet draws; quantities, drawings and open questions only, no amounts`,
      },
      {
        key: "drawings",
        label: "Drawing sheets showing work",
        unit: "1",
        bind: { from: "typed", value: scope.sheets.length },
        basis: scope.unshownElementIds.length === 0 ? "all package elements shown on sheets" : `${plural(scope.unshownElementIds.length, "element")} not shown on any sheet`,
      },
      {
        key: "open_questions",
        label: "Open questions",
        unit: "1",
        bind: { from: "typed", value: scope.openQuestions.length },
        basis: scope.blockingQuestionCount > 0 ? `${plural(scope.blockingQuestionCount, "question")} marked blocking issue` : "none blocking issue",
      },
    ],
    lookups: [],
    steps: [],
    checks: [],
    citations: [],
    sections,
    result: { key: "elements", label: "Elements in scope" },
  };
}

export const BID_PACKAGE_SCOPE_SHEET: CalcSheetTemplateRow = {
  id: BID_PACKAGE_SCOPE_SHEET_ID,
  label: "Bid package scope",
  discipline: "general",
  // Elements, classifications, sheets, viewports, and questions can all change this cover sheet.
  readsWholeModel: true,
  build(model: ModelState, request: CalcSheetBuildRequest) {
    const input = bidPackageScopeInputFromOptions(request.options);
    if ("refused" in input) return input;
    try {
      return bidPackageScopeSheetSpec(model, input);
    } catch (err) {
      return { refused: err instanceof Error ? err.message : String(err) };
    }
  },
};
