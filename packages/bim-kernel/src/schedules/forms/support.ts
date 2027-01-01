import { isReadonlyArray } from "../../is-readonly-array";
import { drawingCaps, withDrawingCapitals } from "../../annotation/drawing-caps";
import { paperTextWidth } from "../../annotation/text-layout";
import { isCutSheetColumn, isLiteralScheduleCell } from "../cell-links";
import { fieldProviderRegistry } from "../../fields/providers";
import { fieldText, type FieldOptions } from "../../fields/resolver";
import { fillTemplate, parseFieldTemplate } from "../../fields/template";
import { livePartType } from "../../parts";
import type { BimElement, ModelState, PartInstance, PartTypeElement } from "../../types";
import type { FormColumn, FormScheduleDefinition } from "./types";

/**
 * What every form schedule shares: the evaluated shape, the header and title
 * from the template, list grids, and the empty form that says why. A trade's
 * form kinds (rows of `FORM_SCHEDULE_POINT`) build on these.
 */

type Elements = Readonly<Record<string, BimElement>>;
export type FormAlign = "left" | "center" | "right";

export interface FormGrid {
  readonly headings: readonly string[];
  readonly aligns: readonly FormAlign[];
  readonly widths: readonly (number | undefined)[];
  readonly rows: readonly (readonly string[])[];
  /** The circuits or parts behind each row (selection and click-through). */
  readonly rowIds: readonly (readonly string[])[];
  /** Slot grids: the column where the even (right) half starts, drawn with a heavier rule. */
  readonly splitAt: number | null;
}

export interface EvaluatedForm {
  readonly title: string;
  readonly header: readonly { readonly label: string; readonly value: string }[];
  readonly headerColumns: number;
  readonly grid: FormGrid;
  readonly summary: { readonly headings: readonly string[]; readonly rows: readonly (readonly string[])[] } | null;
  readonly totals: readonly { readonly label: string; readonly value: string }[];
  readonly notes: readonly string[];
  /**
   * The notes that say which model state the form was solved from (a receipt),
   * keyed by row index so identical authored text stays literal. Each has fixed text at least as wide, which keeps whatever names the
   * subject. They print as they are. A comparison reads the fixed text, and so
   * does the table's width.
   */
  readonly provenance?: Readonly<Partial<Record<number, string>>>;
  /** What the demand figures rest on ("Demand: NEC 2023 Article 220"), or that they are connected loads only. */
  readonly footer: string;
  /** Why the schedule can't show its element (deleted, no longer a panel), in plain words. */
  readonly problem: string | null;
}

export const COLLATOR = new Intl.Collator("en", { numeric: true, sensitivity: "base" });

export function cell(template: string, value: (path: string) => string): string {
  const parsed = parseFieldTemplate(template);
  if (!parsed.ok) return template;
  return fillTemplate(parsed.parts, value).text.trim();
}

export function partOf(elements: Elements, id: string): PartInstance | null {
  const el = elements[id];
  return el?.kind === "part" ? el : null;
}

export function typeOf(elements: Elements, part: PartInstance): PartTypeElement | null {
  return livePartType(elements, part) ?? null;
}

export function options(def: FormScheduleDefinition): FieldOptions {
  return { rules: def.rules ?? null, ...(def.template.supplyFrom ? { supplyFrom: def.template.supplyFrom } : {}) };
}

/** A system's identity fields belong to its schedule provider. Tags on its pipes use different paths. */
function subjectText(elements: Elements, id: string, path: string, opts: FieldOptions): string {
  const subject = elements[id];
  if (subject?.kind === "mep_system") {
    const field = fieldProviderRegistry().field("mep.system", path);
    if (field?.valueType === "text" && field.read) {
      const value = field.read(subject, { elements });
      if (typeof value === "string") return value;
    }
  }
  return fieldText(elements, id, path, opts);
}

/**
 * Live display label of the element a form schedule is bound to (`def.elementId`),
 * resolved through the same subject field path the live
 * form renders. Works for every element-bound form schedule kind.
 */
export function boundElementLabel(model: Pick<ModelState, "elements">, def: FormScheduleDefinition): string | null {
  if (!def.elementId) return null;
  const el = model.elements[def.elementId];
  if (!el || ("deleted" in el && el.deleted)) return null;
  const name = subjectText(model.elements, def.elementId, "name", options(def)).trim();
  return name || null;
}

export function headerOf(model: Pick<ModelState, "elements">, def: FormScheduleDefinition, subjectId: string | null, opts: FieldOptions) {
  return def.template.header.fields.map((f) => ({ label: f.label, value: subjectId ? cell(f.value, (p) => subjectText(model.elements, subjectId, p, opts)) : cell(f.value, () => "") }));
}

export function titleOf(model: Pick<ModelState, "elements">, def: FormScheduleDefinition, subjectId: string | null, opts: FieldOptions): string {
  const t = subjectId ? cell(def.template.title, (p) => subjectText(model.elements, subjectId, p, opts)) : cell(def.template.title, () => "");
  return drawingCaps(t || def.template.name);
}

const EMPTY_GRID: FormGrid = { headings: [], aligns: [], widths: [], rows: [], rowIds: [], splitAt: null };

export function empty(def: FormScheduleDefinition, title: string, problem: string): EvaluatedForm {
  return { title, header: [], headerColumns: def.template.header.columns, grid: EMPTY_GRID, summary: null, totals: [], notes: [], footer: "", problem };
}


/** Fields that distinguish rows before aggregation. Parse each column once,
 * including fields in optional groups, and keep the form's identity fields
 * even if the user hides those columns. Totals are calculated after grouping. */
export function listGroupingFields(columns: readonly FormColumn[], required: readonly string[], aggregates: readonly string[]): readonly string[] {
  const fields = new Set(required);
  for (const column of columns) {
    const parsed = parseFieldTemplate(column.value);
    if (parsed.ok) for (const path of parsed.fields) fields.add(path);
  }
  for (const path of aggregates) fields.delete(path);
  return [...fields];
}

export function listGrid(cols: readonly FormColumn[], rows: Array<{ ids: readonly string[]; value: (path: string) => string }>): FormGrid {
  return {
    headings: cols.map((c) => c.heading),
    aligns: cols.map((c) => c.align ?? "center"),
    widths: cols.map((c) => c.widthMm),
    rows: rows.map((r) => cols.map((c) => cell(c.value, r.value))),
    rowIds: rows.map((r) => r.ids),
    splitAt: null,
  };
}

export function listForm(model: Pick<ModelState, "elements">, def: FormScheduleDefinition, rows: Array<{ ids: readonly string[]; value: (path: string) => string }>, subjectId: string | null = null): EvaluatedForm {
  const opts = options(def);
  return {
    title: titleOf(model, def, subjectId, opts),
    header: headerOf(model, def, subjectId, opts),
    headerColumns: def.template.header.columns,
    grid: listGrid(def.template.body.columns, rows),
    summary: null,
    totals: [],
    notes: def.template.notes.map((n) => `[${n.mark}] ${n.text}`),
    footer: "",
    problem: null,
  };
}

/** Flow a long list down two equal-width halves, retaining the source IDs
 * for selection and the original field widths. An odd last row ends blank. */
export function twoColumnList(grid: FormGrid): FormGrid {
  const half = Math.ceil(grid.rows.length / 2);
  const blank = grid.headings.map(() => "");
  return {
    headings: [...grid.headings, ...grid.headings],
    widths: [...grid.widths, ...grid.widths],
    aligns: [...grid.aligns, ...grid.aligns],
    rows: grid.rows.slice(0, half).map((row, i) => [...row, ...(grid.rows[i + half] ?? blank)]),
    rowIds: grid.rowIds.slice(0, half).map((ids, i) => [...ids, ...(grid.rowIds[i + half] ?? [])]),
    splitAt: grid.headings.length,
  };
}

/** Paper padding in mm, shared by form validation, layout and drawing. */
export const DEFAULT_FORM_PADDING_MM = 1.2;
export function formPadding(value?: number): number {
  return value === undefined ? DEFAULT_FORM_PADDING_MM : Math.max(0.4, Math.min(6, value));
}

const SINGLE_PLACEHOLDER_RE = /^\{\s*([A-Za-z0-9_.-]+)\s*\}$/;

export function templateColumnKeys(def: FormScheduleDefinition): readonly (string | null)[] {
  if (def.template.body.layout !== "rows") return [];
  return def.template.body.columns.map((col) => {
    const m = SINGLE_PLACEHOLDER_RE.exec(col.value.trim());
    return m?.[1] ?? null;
  });
}

/** Keep identifiers, units and evidence on one line per record.
 * Size only the evaluated copy. Leave the stored template unchanged. */
export function fitSingleLineList(form: EvaluatedForm, def: FormScheduleDefinition): EvaluatedForm {
  if (form.problem) return form;
  if (def.template.body.layout !== "rows" || form.summary || form.totals.length || form.footer)
    return empty(def, form.title, "A single-line list requires a plain row grid");
  const t = def.graphics?.textSizeMm ?? def.textSizeMm ?? 2;
  const pad = formPadding(def.graphics?.cellPaddingMm);
  const g = form.grid;
  const fail = (reason: string) => empty(def, "WIDEN TABLE", reason);
  const control = /[\x00-\x1f\x7f-\x9f\u2028\u2029]/;
  const text = (value: string) => !control.test(value);
  const limit = def.graphics?.maxWidthMm;
  const padding = def.graphics?.cellPaddingMm;
  if (!Number.isFinite(t) || t < 1.2 || t > 6 ||
      (padding !== undefined && (!Number.isFinite(padding) || padding < 0.4 || padding > 6)) ||
      (limit !== undefined && (!Number.isFinite(limit) || limit < 40 || limit > 900)) ||
      !Number.isInteger(form.headerColumns) || form.headerColumns < 1 || form.headerColumns > 4)
    return fail("Invalid schedule graphics");
  if (![form.title, ...form.notes, ...form.header.flatMap(f => [f.label,f.value]), ...g.headings].every(text))
    return fail("Use one line for all schedule text");
  for (const field of form.header) {
    if (isCutSheetColumn(null,field.label) || !isLiteralScheduleCell(field.value))
      return fail("Use plain text for schedule header");
  }
  // A form can be cached before the drawing writer sets its capitals scope.
  // Fit both actual drawing modes to keep that evaluation safe in either order.
  const width = (value: string, size: number, bold = false) => Math.max(
    withDrawingCapitals(false, () => paperTextWidth(value,size,bold)),
    withDrawingCapitals(true, () => paperTextWidth(value,size,bold)));
  const keys = templateColumnKeys(def);
  const widths: number[] = [];
  for (const [j, heading] of g.headings.entries()) {
    const columnKey = keys[j];
    if (isCutSheetColumn(columnKey,heading)) return fail("Use plain text for " + heading);
    let need = width(heading, t, true);
    for (const row of g.rows) {
      const value = row[j] ?? "";
      if (!text(value)) return fail("Use one line for " + heading);
      // The shared paper renderer interprets some stored cells as hyperlinks;
      // these IDs and provenance text must print literally, never as Cut Sheet.
      if (!isLiteralScheduleCell(value)) return fail("Use plain text for " + heading);
      need = Math.max(need, width(value, t));
    }
    need = Math.ceil((need + 2 * pad) * 100) / 100;
    const fixed = g.widths[j];
    if (fixed !== undefined && (!Number.isFinite(fixed) || fixed < need))
      return fail("Widen " + heading + " to " + need + " mm");
    widths.push(fixed ?? Math.max(5, need));
  }
  let total = Math.max(25.4, widths.reduce((a,b) => a + b, 0),
    width(form.title,t * 1.4,true) + 2 * pad);
  for (const [i, note] of form.notes.entries()) total = Math.max(total, width(form.provenance?.[i] ?? note,t) + 2 * pad);
  for (const field of form.header) total = Math.max(total,form.headerColumns *
    (width(field.label + ":",t,true) + width(field.value,t) + 3 * pad));
  if (!Number.isFinite(total)) return fail("Invalid schedule size");
  if (limit !== undefined && total > limit)
    return fail("Allow " + Math.ceil(total) + " mm or reduce text size");
  return { ...form,grid:{ ...g,widths } };
}

/** What a form that needs the whole model says of a partial copy. */
export const INCOMPLETE_SCOPE = "INCOMPLETE_SCOPE Complete model and connections required";

/** A native snapshot includes all connections. A projection cannot certify absence of an incoming link. */
export function completeModel(model: Pick<ModelState, "elements"> & Partial<ModelState>): model is ModelState {
  return typeof model.modelId === "string" && model.modelId.length > 0
    && Number.isSafeInteger(model.revision) && !!model.settings && isReadonlyArray(model.connections)
    && model.storedFlows === undefined && model.partialRead === undefined
    && !("areaOnly" in model && model.areaOnly)
    && (!("reads" in model) && !("complete" in model) || "complete" in model && model.complete === true);
}
