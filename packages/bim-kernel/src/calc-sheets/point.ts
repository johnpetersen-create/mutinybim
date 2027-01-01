import { defineExtensionPoint } from "../packs/contract";
import type { PackRefusal } from "../packs/points";
import { activePackSet } from "../packs/scope";
import type { PackSet } from "../packs/set";
import type { BimElement, ElementId, ModelState } from "../types";
import type { DesignLimitSources } from "../policy/design-limits";
import { evaluateSheet } from "./evaluate";
import type { CalcSheetEvaluation, CalcSheetSpec, CalcTableSource } from "./types";
import { QUANTITY_CHANGE_SHEET } from "./quantity-change";
import { CHECKLIST_ROLLUP_SHEET } from "./checklist-rollup";
import { COMMISSIONING_CHECKLIST_SHEET } from "./commissioning-checklist";
import { COMMISSIONING_SUMMARY_SHEET } from "./commissioning-summary";
import { INSTALL_PROGRESS_SHEET } from "./install-progress";
import { INSTALL_STATUS_KEY_SHEET } from "./install-status-key";
import { BID_PACKAGES_SHEET } from "./bid-packages";
import { BID_PACKAGE_SCOPE_SHEET } from "./bid-package-scope";
import { STAGE_MEMBERSHIP_SHEET } from "./stage-membership";
import { INSTALL_SEQUENCE_SHEET } from "./install-sequence";
import { REFERENCE_AREA_SHEET } from "./reference-area";
import { GATE_COMPARISON_SHEET } from "./gate-comparison";
import { FEEDBACK_LOG_SHEET } from "./feedback-log-schedule";

/**
 * Calculation sheet templates (contract 1.10.0, `kernel.calc_sheet` v1).
 * An add-on registers a template that builds a sheet spec for a subject (a
 * system, a beam, a tank); Insert › Calculation lists them.
 */

export interface CalcSheetBuildRequest {
  /** What the sheet is about (a system, an element); absent for a project-wide sheet. */
  readonly subjectId?: ElementId;
  /** The template's own options (an edition label, a table slot). */
  readonly options?: Readonly<Record<string, unknown>>;
}

export interface CalcSheetTemplateRow {
  /** `<pack>.<name>`; a first-party row keeps its bare id. Stored on placed sheets, so frozen. */
  readonly id: string;
  /** What a person picks ("Beam check"). */
  readonly label: string;
  /** The discipline it belongs to (`DISCIPLINE_POINT` id), for grouping in the Insert menu. */
  readonly discipline?: string;
  /** The subject kinds it can be placed for; absent: project-wide. */
  readonly subjectKinds?: readonly string[];
  /** Optional model-independent encoder. The owning add-on validates its inputs
   * and supplies the same scalar options to script and interactive callers. */
  optionsFromInputs?(inputs: unknown): { readonly options: Readonly<Record<string, string | number>> } | PackRefusal;
  build(model: ModelState, request: CalcSheetBuildRequest): CalcSheetSpec | PackRefusal;
  /**
   * Whether the sheet reads the whole model rather than its bound inputs and
   * subject (a comparison of design options over every space and window).
   * A sheet placing it then redraws on any change, as one with a live chart does.
   */
  readonly readsWholeModel?: boolean;
  /**
   * For a calculation with a bounded read set, build the test for edits that
   * can add a dependency beyond the IDs in the rendered block. Without one,
   * a calculation with no subject continues to watch the project.
   */
  additionalReads?(model: ModelState, request: CalcSheetBuildRequest): (element: BimElement) => boolean;
  /** Optional fallback table source used only when the request opts in (`options.useBuiltinFallback === true`) and the host provides no table for a slot. */
  fallbackTables?(model: ModelState, request: CalcSheetBuildRequest): CalcTableSource | undefined;
}

export const CALC_SHEET_POINT = defineExtensionPoint<CalcSheetTemplateRow>({
  id: "kernel.calc_sheet",
  version: 1,
  label: "Calculation sheets",
  idOf: (row) => row.id,
});

/** Problems with calculation sheet template rows (pack conformance), in words. */
export function calcSheetRowProblems(rows: readonly CalcSheetTemplateRow[]): string[] {
  const out: string[] = [];
  for (const row of rows) {
    if (row.label.trim().length === 0) out.push(`calculation sheet ${row.id} has no label`);
    if (typeof row.build !== "function") out.push(`calculation sheet ${row.id}: build must be a function`);
  }
  return out;
}

/** Problems with one built spec (keys unique, every reference names a key defined before it), in words. */
export function calcSheetSpecProblems(spec: CalcSheetSpec): string[] {
  const out: string[] = [];
  const known = new Set<string>();
  const define = (key: string, what: string) => {
    if (known.has(key)) out.push(`${spec.title}: ${what} ${key} is defined twice`);
    known.add(key);
  };
  const precision = (kind: string, key: string, digits: number | undefined) => {
    if (digits !== undefined && (!Number.isInteger(digits) || digits < 0 || digits > 20)) {
      out.push(`${spec.title}: ${kind} ${key} needs an integer from 0 to 20 for maximumFractionDigits`);
    }
  };
  for (const i of spec.inputs) {
    define(i.key, "input");
    precision("input", i.key, i.maximumFractionDigits);
  }
  for (const l of spec.lookups) {
    for (const ref of [l.row.input, l.column.input]) if (!known.has(ref)) out.push(`${spec.title}: lookup ${l.key} reads ${ref}, which isn't an input`);
    define(l.key, "lookup");
  }
  for (const s of spec.steps) {
    define(s.key, "step");
    precision("step", s.key, s.maximumFractionDigits);
  }
  for (const c of spec.checks) if (!known.has(c.value)) out.push(`${spec.title}: check ${c.key} compares ${c.value}, which isn't defined`);
  if (!known.has(spec.result.key)) out.push(`${spec.title}: the result ${spec.result.key} isn't defined`);
  return out;
}

const tableOf = (set: PackSet): ReadonlyMap<string, CalcSheetTemplateRow> => new Map(set.items(CALC_SHEET_POINT).map((r) => [r.id, r] as const));

/** The kernel's own templates (every trade's), found without an add-on. Placed by scripts with their options, so not listed in Insert › Calculation. */
const KERNEL_CALC_SHEETS: ReadonlyMap<string, CalcSheetTemplateRow> = new Map([
  [QUANTITY_CHANGE_SHEET.id, QUANTITY_CHANGE_SHEET],
  [CHECKLIST_ROLLUP_SHEET.id, CHECKLIST_ROLLUP_SHEET],
  [COMMISSIONING_CHECKLIST_SHEET.id, COMMISSIONING_CHECKLIST_SHEET],
  [COMMISSIONING_SUMMARY_SHEET.id, COMMISSIONING_SUMMARY_SHEET],
  [INSTALL_PROGRESS_SHEET.id, INSTALL_PROGRESS_SHEET],
  [INSTALL_STATUS_KEY_SHEET.id, INSTALL_STATUS_KEY_SHEET],
  [BID_PACKAGES_SHEET.id, BID_PACKAGES_SHEET],
  [BID_PACKAGE_SCOPE_SHEET.id, BID_PACKAGE_SCOPE_SHEET],
  [INSTALL_SEQUENCE_SHEET.id, INSTALL_SEQUENCE_SHEET],
  [STAGE_MEMBERSHIP_SHEET.id, STAGE_MEMBERSHIP_SHEET],
  [REFERENCE_AREA_SHEET.id, REFERENCE_AREA_SHEET],
  [GATE_COMPARISON_SHEET.id, GATE_COMPARISON_SHEET],
  [FEEDBACK_LOG_SHEET.id, FEEDBACK_LOG_SHEET],
]);

export function calcSheetTemplate(id: string): CalcSheetTemplateRow | null {
  return activePackSet().memo("kernel.calc_sheet#table", tableOf).get(id) ?? KERNEL_CALC_SHEETS.get(id) ?? null;
}

export function calcSheetTemplates(): readonly CalcSheetTemplateRow[] {
  return activePackSet().items(CALC_SHEET_POINT);
}

export interface CalcSheetContext {
  readonly tables: CalcTableSource;
  readonly limits: DesignLimitSources;
  /** The stage the project is at (`LIFECYCLE_STAGE_POINT` id), for stage-bound limits. */
  readonly stage?: string;
  /** Other sheets' results, for an input bound `from: "sheet"` (S12, additive). Absent: those inputs read as missing. */
  readonly sheets?: { result(sheetId: string, key: string): number | null };
}

/**
 * Work a sheet out against the model (S12). Refuses only a spec that is wrong
 * in itself (`calcSheetSpecProblems`); a missing input, table or limit is an
 * evaluation that says what to add.
 */
export function evaluateCalcSheet(model: Pick<ModelState, "elements">, spec: CalcSheetSpec, ctx: CalcSheetContext): CalcSheetEvaluation | PackRefusal {
  const problems = calcSheetSpecProblems(spec);
  if (problems.length > 0) return { refused: problems.join("; ") };
  return evaluateSheet(model, spec, ctx);
}

/** Build a template's sheet for a subject and work it out; refuses when the template isn't in this model's add-ons or can't build. */
export function placeCalcSheet(model: ModelState, templateId: string, request: CalcSheetBuildRequest, ctx: CalcSheetContext): { readonly spec: CalcSheetSpec; readonly evaluation: CalcSheetEvaluation } | PackRefusal {
  const row = calcSheetTemplate(templateId);
  if (!row) return { refused: `No add-on in this model has the ${templateId} calculation` };
  const spec = row.build(model, request);
  if ("refused" in spec) return spec;
  let effectiveCtx = ctx;
  if (request.options?.useBuiltinFallback === true && typeof row.fallbackTables === "function") {
    const fallback = row.fallbackTables(model, request);
    if (fallback) {
      effectiveCtx = {
        ...ctx,
        tables: { table: (slot) => ctx.tables.table(slot) ?? fallback.table(slot) },
      };
    }
  }
  const evaluation = evaluateCalcSheet(model, spec, effectiveCtx);
  if ("refused" in evaluation) return evaluation;
  return { spec, evaluation };
}
