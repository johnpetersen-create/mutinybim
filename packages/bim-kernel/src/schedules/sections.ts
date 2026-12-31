import { drawingCaps, measuringCapitals } from "../annotation/drawing-caps";
import { documentIndex } from "../commands/views";
import { paperLengthText, unitSystemOf } from "../display-units";
import { inSectionOrder, type Viewport } from "../documents";
import type { Primitive } from "../drawing/sheet";
import { fieldProviderRegistry } from "../fields/providers";
import { sheetDrawingArea } from "../layout/drawing-area";
import { activePackSet } from "../packs/scope";
import type { ModelState, Vec2, ViewElement } from "../types";
import { drawScheduleV2, type ScheduleV2Paper } from "./paper";
import { measureScheduleText, scheduleCellPadding, wrapCellText, type ScheduleTable } from "./schedule";
import { scheduleColumnEdges, scheduleViewColumns, scheduleViewPaper, type ScheduleViewColumn } from "./view";

/**
 * One live schedule printed in several places. Each section is a viewport of the same schedule view, and holds only
 * where it sits and how tall it may be (`Viewport.scheduleSection`). The rows are evaluated and laid out once, as if
 * the schedule were whole, then handed out in order. So columns, widths, units and totals are the whole schedule's
 * in every section, and adding a row never edits a viewport.
 */

/** Paper mm two heights may differ by and still count as the same: sizes are stored to a hundredth. */
const SAME_MM = 0.05;
/** The most rows of a section's room left blank to break at a tidier row: a split schedule fills its sheet. */
const TIDY_ROWS = 3;

/** The rows one section prints: `from` up to, not including, `to`. */
export interface ScheduleSectionRows {
  readonly from: number;
  readonly to: number;
  /** Group headings printed again above them, by row in the whole schedule. */
  readonly repeats: readonly number[];
  /** The schedule's footer notes print here, under its last row. */
  readonly notes: boolean;
  /** False when it was too short for its headings and one row, or no rows were left for it. */
  readonly prints: boolean;
}

const sum = (heights: readonly number[], from: number, to: number): number => {
  let total = 0;
  for (let r = from; r < to; r++) total += heights[r] ?? 0;
  return total;
};

const continuedLabel = (table: ScheduleTable, row: number): string => `${table.evaluated.rows[row]?.[0] ?? ""}${drawingCaps(" (Continued)")}`;
const LINE_LEAD = 1.38;

function continuedHeading(table: ScheduleTable, row: number): { readonly lines: string[]; readonly height: number } {
  const lines = wrapCellText(continuedLabel(table, row), sum(table.columnWidths, 0, table.columnWidths.length), table.textSize, true, undefined, scheduleCellPadding(table.graphics));
  return { lines, height: table.rowHeight + (lines.length - 1) * table.textSize * LINE_LEAD };
}

/**
 * Hand a laid-out schedule's rows to sections of the given heights (paper mm), in order. Every row goes to exactly
 * one section. Only the last may run past its height, with whatever is left, so nothing is ever dropped.
 *
 * A break prefers to fall above an ordinary row: never under a lone group heading, and not between a row and its
 * sub-rows or its group's total unless that would leave more than a few rows of the section blank.
 */
export function flowScheduleRows(table: ScheduleTable, heightsMm: readonly number[]): ScheduleSectionRows[] {
  const { rowHeights } = table;
  const count = rowHeights.length;
  const styles = table.evaluated.rowStyles;
  const chrome = table.titleHeight + table.headingHeight;
  const notesMm = table.footerNotesHeight ?? 0;
  const out: ScheduleSectionRows[] = [];
  let from = 0;
  let done = false;
  for (const [s, height] of heightsMm.entries()) {
    const none = { from, to: from, repeats: [], notes: false, prints: false };
    if (done) {
      out.push(none);
      continue;
    }
    const repeats = s === 0 || from === 0 ? [] : (table.evaluated.groupRows?.[from] ?? []);
    if (count === 0 || s === heightsMm.length - 1) {
      done = true;
      out.push({ from, to: count, repeats, notes: true, prints: true });
      continue;
    }
    const room = height - chrome - repeats.reduce((mm, row) => mm + continuedHeading(table, row).height, 0) + SAME_MM;
    let end = from;
    for (let used = 0; end < count; end++) {
      used += rowHeights[end] ?? table.rowHeight;
      if (used + (end === count - 1 ? notesMm : 0) > room) break;
    }
    if (end < count) {
      const tidy = (row: number): boolean => {
        const style = styles?.[row];
        return style !== "footer" && style !== "total" && style !== "child" && styles?.[row - 1] !== "group";
      };
      let best = end;
      while (best > from && !tidy(best)) best--;
      if (best > from && end - best <= TIDY_ROWS) end = best;
      else while (end > from && styles?.[end - 1] === "group") end--;
      if (end === from) {
        out.push(none);
        continue;
      }
    } else done = true;
    out.push({ from, to: end, repeats, notes: done, prints: true });
    from = end;
  }
  return out;
}

/** One section's table: the whole schedule's columns and headings over its own rows. */
function sectionTable(whole: ScheduleTable, rows: ScheduleSectionRows, title: string, before: NonNullable<ScheduleTable["before"]>): ScheduleTable {
  const { from, to, repeats } = rows;
  const { evaluated } = whole;
  const cut = <T>(list: readonly T[], again: readonly T[]): T[] => [...again, ...list.slice(from, to)];
  const headings = repeats.map((row) => continuedHeading(whole, row));
  const rowHeights = cut(whole.rowHeights, headings.map((h) => h.height));
  const styles = evaluated.rowStyles;
  const { footerNoteLines, footerNotesHeight, titleSize: _whole, ...rest } = whole;
  const notes = rows.notes && footerNoteLines ? { footerNoteLines, footerNotesHeight: footerNotesHeight ?? 0 } : {};
  const { groupRows: _groups, ...printed } = evaluated;
  const height = whole.titleHeight + whole.headingHeight + sum(rowHeights, 0, rowHeights.length) + (whole.placeholder ? whole.rowHeight : 0) + (notes.footerNotesHeight ?? 0);
  // A schedule with a set maximum width can't widen for its longer title, so the title is lettered smaller.
  const titleSize = whole.textSize * 1.2;
  const titleRoom = sum(whole.columnWidths, 0, whole.columnWidths.length) - 2 * scheduleCellPadding(whole.graphics);
  const titleWidth = measureScheduleText(title, titleSize, true);
  return {
    ...rest,
    evaluated: {
      ...printed,
      title,
      rows: cut(evaluated.rows, repeats.map((row) => [continuedLabel(whole, row)])),
      elementIds: cut(evaluated.elementIds, repeats.map(() => [])),
      ...(styles ? { rowStyles: cut(styles, repeats.map(() => "group" as const)) } : {}),
    },
    rowHeights,
    cellLines: cut(whole.cellLines, headings.map((h) => [h.lines])),
    ...(whole.cellHrefs && whole.cellHrefs.length > 0 ? { cellHrefs: cut(whole.cellHrefs, repeats.map(() => [])) } : {}),
    ...notes,
    ...(titleWidth > titleRoom ? { titleSize: (titleSize * titleRoom) / titleWidth } : {}),
    before,
    size: { x: whole.size.x, y: Math.round(Math.max(25.4, height) * 100) / 100 },
  };
}

/** One of a split schedule's sections, as it prints now. */
export interface ScheduleSection {
  readonly viewport: Viewport;
  /** Its place among the sections, from 1, counting the ones that print nothing. */
  readonly number: number;
  /** What it prints; null when it prints nothing now. Its place on the sheet is kept for when rows reach it. */
  readonly paper: ScheduleV2Paper | null;
  readonly rows: ScheduleSectionRows;
  /** The tallest it may print, paper mm: its own limit or the bottom of the sheet's drawing area, whichever comes first. */
  readonly roomMm: number;
  /** How far past that it prints, paper mm (0: it fits). Only the last section that prints can. */
  readonly overMm: number;
  /** Rows were left for it, but it was too short for the headings and one of them. */
  readonly tooShort: boolean;
}

/** A schedule split across columns or sheets, as it prints on this state of the model. */
export interface ScheduleSectionPlan {
  readonly viewId: string;
  readonly sections: readonly ScheduleSection[];
  /** The size it would print at in one piece, paper mm. Every section is this wide. */
  readonly size: Vec2;
  /** A form prints whole, in its first section: its cells are fixed by its template, so there are no rows to continue. */
  readonly form: boolean;
}

interface Entry {
  /** View and ambient rendering contexts in addition to the snapshot. */
  readonly on: readonly unknown[];
  readonly plan: ScheduleSectionPlan | null;
}

// Two reads can share elements and connections while differing in revision
// or completeness. A form may depend on either, including on a split sheet.
const bySnapshot = new WeakMap<ModelState, Map<string, Entry>>();

/** How a schedule view's sections print, or null when the schedule isn't split (or isn't placed). */
export function scheduleSectionPlan(model: ModelState, view: ViewElement): ScheduleSectionPlan | null {
  if (view.viewType !== "schedule") return null;
  const placements = documentIndex(model).placementsByView.get(view.id) ?? [];
  if (!placements.some((vp) => vp.scheduleSection)) return null;
  const on = [view, activePackSet(), fieldProviderRegistry(), measuringCapitals()];
  let plans = bySnapshot.get(model);
  if (!plans) bySnapshot.set(model, (plans = new Map<string, Entry>()));
  const hit = plans.get(view.id);
  if (hit?.on.every((v, i) => v === on[i])) return hit.plan;
  const plan = planSections(model, view, inSectionOrder(placements));
  plans.set(view.id, { on, plan });
  return plan;
}

const continuedTitle = (n: number, of: number): string => drawingCaps(` (Continued, ${n} of ${of})`);

/** How wide a schedule's sections print once it has one more than now, paper mm; null when the view holds no schedule. */
export function scheduleSplitWidth(model: ModelState, view: ViewElement): number | null {
  const next = Math.max(2, (documentIndex(model).placementsByView.get(view.id)?.length ?? 0) + 1);
  return scheduleViewPaper(model, view.props, { titleSuffix: continuedTitle(next, next) })?.table.size.x ?? null;
}

function planSections(model: ModelState, view: ViewElement, chain: readonly Viewport[]): ScheduleSectionPlan | null {
  const whole = scheduleViewPaper(model, view.props, chain.length > 1 ? { titleSuffix: continuedTitle(chain.length, chain.length) } : undefined);
  if (!whole) return null;
  const rooms = chain.map((vp) => {
    const sheet = model.elements[vp.sheetId];
    const toBottom = sheet?.kind === "sheet" ? sheetDrawingArea(sheet).max.y - (vp.center.y - vp.size.y / 2) : Infinity;
    return Math.max(0, Math.min(vp.scheduleSection?.maxHeightMm ?? Infinity, toBottom));
  });
  const flow: readonly ScheduleSectionRows[] = whole.kind === "form"
    ? chain.map((_, i) => ({ from: 0, to: 0, repeats: [], notes: i === 0, prints: i === 0 }))
    : flowScheduleRows(whole.table, rooms);
  const printing = flow.filter((rows) => rows.prints).length;
  const rowCount = whole.kind === "form" ? 0 : whole.table.rowHeights.length;
  // Carry row numbering and stripes forward in one pass, even across skipped sections.
  let itemRows = 0;
  let stripedRows = 0;
  let nth = 0;
  const sections = chain.map((viewport, i): ScheduleSection => {
    const rows = flow[i] ?? { from: rowCount, to: rowCount, repeats: [], notes: false, prints: false };
    const roomMm = rooms[i] ?? 0;
    if (!rows.prints) return { viewport, number: i + 1, paper: null, rows, roomMm, overMm: 0, tooShort: rows.from < rowCount };
    nth++;
    let paper: ScheduleV2Paper = whole;
    if (whole.kind === "list") {
      const { title } = whole.table.evaluated;
      paper = { ...whole, table: sectionTable(whole.table, rows, nth === 1 ? title : `${title}${continuedTitle(nth, printing)}`, { itemRows, stripedRows }) };
      for (let r = rows.from; r < rows.to; r++) {
        const style = whole.table.evaluated.rowStyles?.[r] ?? "item";
        if (style === "item") itemRows++;
        if (style === "item" || style === "child") stripedRows++;
      }
    }
    const over = paper.table.size.y - roomMm;
    return { viewport, number: i + 1, paper, rows, roomMm, overMm: over > SAME_MM ? over : 0, tooShort: false };
  });
  return { viewId: view.id, sections, size: whole.table.size, form: whole.kind === "form" };
}

/** The section a viewport prints, or null when its schedule isn't split. */
export function scheduleSectionOf(model: ModelState, view: ViewElement, viewportId: string): ScheduleSection | null {
  return scheduleSectionPlan(model, view)?.sections.find((s) => s.viewport.id === viewportId) ?? null;
}

/** What a schedule's viewport prints: its section of a split schedule, else the whole one. Null when it prints nothing. */
export function scheduleViewportPaper(model: ModelState, view: ViewElement, viewportId: string): ScheduleV2Paper | null {
  const plan = scheduleSectionPlan(model, view);
  if (!plan) return scheduleViewPaper(model, view.props);
  return plan.sections.find((s) => s.viewport.id === viewportId)?.paper ?? null;
}

/** Why a split schedule doesn't fit the room its sections have, in words that say what to do. */
export interface ScheduleSectionProblem {
  readonly viewportId: string;
  readonly sheetId: string;
  readonly message: string;
}

/** What is wrong with how a split schedule fits its sections. Empty when it fits, and for a schedule that isn't split. */
export function scheduleSectionProblems(model: ModelState, view: ViewElement): ScheduleSectionProblem[] {
  const plan = scheduleSectionPlan(model, view);
  if (!plan) return [];
  const units = unitSystemOf(model);
  const out: ScheduleSectionProblem[] = [];
  const { sections } = plan;
  for (const s of sections) {
    const sheet = model.elements[s.viewport.sheetId];
    const on = `on sheet ${sheet?.kind === "sheet" ? sheet.number : s.viewport.sheetId}`;
    const where = `section ${s.number} of schedule "${view.name}" ${on}`;
    const add = (message: string) => out.push({ viewportId: s.viewport.id, sheetId: s.viewport.sheetId, message });
    if (s.tooShort) {
      add(`${capitalized(where)} is only ${paperLengthText(s.roomMm, units)} tall, too short for the headings and one row, so it prints nothing. Make it taller, or move it up.`);
    } else if (s.overMm > 0 && plan.form) {
      add(`${capitalized(where)} is a form, which prints whole, and it is ${paperLengthText(s.overMm, units)} taller than its room. Use a bigger sheet.`);
    } else if (s.overMm > 0) {
      add(`There isn't enough room for schedule "${view.name}": section ${s.number} ${on} holds all the rows left and runs ${paperLengthText(s.overMm, units)} past its ${paperLengthText(s.roomMm, units)} height. Add another section, or make a section taller.`);
    }
  }
  return out;
}

const capitalized = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/** Draw what a schedule's viewport prints with its top-left corner at `topLeft` (paper mm). */
export function drawScheduleViewport(prims: Primitive[], model: ModelState, view: ViewElement, viewportId: string, topLeft: Vec2): void {
  const paper = scheduleViewportPaper(model, view, viewportId);
  if (paper) drawScheduleV2(prims, paper, topLeft);
}

/** The column edges of what a schedule's viewport prints. Null for a form, and for a section that prints nothing. */
export function scheduleViewportColumns(model: ModelState, view: ViewElement, viewportId: string): readonly ScheduleViewColumn[] | null {
  const columns = scheduleViewColumns(model, view.props);
  if (!columns || !scheduleSectionPlan(model, view)) return columns;
  const paper = scheduleViewportPaper(model, view, viewportId);
  return paper?.kind === "list" ? scheduleColumnEdges(paper.table, columns.map((column) => column.columnId)) : null;
}
