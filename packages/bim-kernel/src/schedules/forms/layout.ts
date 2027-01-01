import { paperTextWidth as measure } from "../../annotation/text-layout";
import { DEFAULT_FORM_PADDING_MM as PAD_MM, formPadding, templateColumnKeys } from "./support";
import type { Primitive } from "../../drawing/sheet";
import {
  pushTableFillRect,
  pushTableOuterBorder,
  resolveTableDividerPen,
  resolveTableHeaderGrey,
  type SheetTableBorder,
  type SheetTableDivider,
  type SheetTableGraphics,
  type SheetTableHeaderFill,
  type SheetTableTitleAlign,
} from "../../drawing/table-graphics";
import type { ModelState, Vec2 } from "../../types";
import { evaluateFormSchedule, type EvaluatedForm, type FormAlign, type FormGrid } from "./evaluate";
import type { FormScheduleDefinition } from "./types";
import { formatScheduleCell, isCutSheetColumn, type DocumentUrlResolver } from "../cell-links";
import { scheduleEmptyRow } from "../schedule";

export interface FormTableOptions {
  /** Host-neutral resolver for logical cut-sheet / document refs carried in form schedule cells. */
  readonly resolveDocumentUrl?: DocumentUrlResolver;
}

/**
 * A form schedule on paper: stacked sections the full width of the widest
 * one. Its paper size is its window at scale 1, like a list schedule, so it
 * places, follows and prints through the same viewport path (crop.ts,
 * drawing/views.ts).
 */

const DEFAULT_TEXT_MM = 2.0;
const MIN_COL_MM = 5;
const MAX_COL_MM = 70;
/** Columns are sized to exactly their longest text; the slack absorbs float rounding so that text is never clipped. */
const FIT_SLACK_MM = 0.01;

function fit(text: string, width: number, size: number, bold: boolean, pad: number): string {
  const room = width - pad * 2 + FIT_SLACK_MM;
  if (measure(text, size, bold) <= room) return text;
  let out = text;
  while (out.length > 1 && measure(`${out}…`, size, bold) > room) out = out.slice(0, -1);
  return `${out}…`;
}

function widthsFor(
  headings: readonly string[],
  rows: readonly (readonly string[])[],
  fixed: readonly (number | undefined)[],
  size: number,
  pad: number,
  columnKeys?: readonly (string | null)[],
  resolveDocumentUrl?: DocumentUrlResolver,
): number[] {
  return headings.map((h, i) => {
    const f = fixed[i];
    if (f !== undefined) return f;
    const seen = new Set<string>();
    const columnKey = columnKeys?.[i];
    const isCutSheetCol = isCutSheetColumn(columnKey, h);
    let longest = measure(h, size, true);
    for (const r of rows) {
      const raw = r[i] ?? "";
      const c = raw ? formatScheduleCell(raw, { columnKey, heading: h, resolveDocumentUrl, isCutSheetCol }).text : "";
      if (seen.has(c)) continue;
      seen.add(c);
      longest = Math.max(longest, measure(c, size, false));
    }
    return Math.min(MAX_COL_MM, Math.max(MIN_COL_MM, longest + pad * 2));
  });
}

/** A panel's grid is reused while its circuits are unchanged (evaluate.ts), and so are its measured widths. */
const measuredGrids = new WeakMap<FormGrid, { readonly size: number; readonly pad: number; readonly keysSig: string; readonly widths: readonly number[] }>();

function columnKeysSignature(columnKeys?: readonly (string | null)[]): string {
  if (!columnKeys || columnKeys.length === 0) return "";
  return columnKeys.map((k) => k ?? "").join("\u0001");
}

function measuredGridWidths(grid: FormGrid, size: number, pad: number, columnKeys?: readonly (string | null)[], resolveDocumentUrl?: DocumentUrlResolver): readonly number[] {
  const keysSig = columnKeysSignature(columnKeys);
  if (!resolveDocumentUrl) {
    const known = measuredGrids.get(grid);
    if (known && known.pad === pad && known.size === size && known.keysSig === keysSig) return known.widths;
  }
  const widths = widthsFor(grid.headings, grid.rows, grid.widths, size, pad, columnKeys, resolveDocumentUrl);
  if (!resolveDocumentUrl) measuredGrids.set(grid, { size, pad, keysSig, widths });
  return widths;
}

const sum = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0);

function stretch(widths: readonly number[], to: number): number[] {
  const s = sum(widths);
  return s > 0 && s < to ? widths.map((w) => (w * to) / s) : [...widths];
}

/** Word-wrap form cell text to fit column width without ellipsis truncation (up to 4 lines). */
function wrapFormCell(shown: string, width: number, size: number, bold: boolean, pad: number): string[] {
  const room = width - pad * 2 + FIT_SLACK_MM;
  if (!shown || measure(shown, size, bold) <= room) return [shown];
  const words = shown.split(/\s+/).filter(Boolean);
  if (words.length <= 1) return [shown];
  const lines: string[] = [];
  let line = "";
  for (const w of words) {
    const next = line ? `${line} ${w}` : w;
    if (line && measure(next, size, bold) > room && lines.length < 3) {
      lines.push(line);
      line = w;
    } else line = next;
  }
  if (line) lines.push(line);
  return lines;
}

function rowHeightsFor(
  headings: readonly string[],
  rows: readonly (readonly string[])[],
  widths: readonly number[],
  rowH: number,
  t: number,
  pad: number,
  columnKeys?: readonly (string | null)[],
  resolveDocumentUrl?: DocumentUrlResolver,
): readonly number[] {
  const lead = t * 1.38;
  const cutSheetCols = headings.map((h, j) => isCutSheetColumn(columnKeys?.[j], h));
  const all = [headings, ...rows];
  return all.map((cells, i) => {
    const bold = i === 0;
    let maxL = 1;
    cells.forEach((c, j) => {
      if (!c) return;
      const shown = i === 0 ? c : formatScheduleCell(c, { columnKey: columnKeys?.[j], heading: headings[j], resolveDocumentUrl, isCutSheetCol: cutSheetCols[j] ?? false }).text;
      if (!shown) return;
      const lines = wrapFormCell(shown, widths[j] ?? MIN_COL_MM, t, bold, pad);
      if (lines.length > maxL) maxL = lines.length;
    });
    return rowH + (maxL - 1) * lead;
  });
}

/** Unchanged form grids reuse their measured row heights across edits. */
const measuredGridHeights = new WeakMap<
  FormGrid,
  { readonly rowH: number; readonly t: number; readonly pad: number; readonly keysSig: string; readonly widthsSig: string; readonly heights: readonly number[] }
>();

function measuredGridRowHeights(
  grid: FormGrid,
  widths: readonly number[],
  rowH: number,
  t: number,
  pad: number,
  columnKeys?: readonly (string | null)[],
  resolveDocumentUrl?: DocumentUrlResolver,
): readonly number[] {
  const keysSig = columnKeysSignature(columnKeys);
  const widthsSig = widths.join(",");
  if (!resolveDocumentUrl) {
    const known = measuredGridHeights.get(grid);
    if (known && known.pad === pad && known.rowH === rowH && known.t === t && known.keysSig === keysSig && known.widthsSig === widthsSig) return known.heights;
  }
  const heights = rowHeightsFor(grid.headings, grid.rows, widths, rowH, t, pad, columnKeys, resolveDocumentUrl);
  if (!resolveDocumentUrl) measuredGridHeights.set(grid, { rowH, t, pad, keysSig, widthsSig, heights });
  return heights;
}

export interface FormTable {
  readonly form: EvaluatedForm;
  readonly textSize: number;
  readonly rowHeight: number;
  readonly titleHeight: number;
  readonly width: number;
  readonly gridWidths: readonly number[];
  /** The row printed under the headings of a list with no rows (null: none). */
  readonly placeholder: string | null;
  readonly summaryWidths: readonly number[];
  readonly totalsLabelWidth: number;
  /** Summary and totals side by side (else totals under the summary). */
  readonly sideBySide: boolean;
  /** Section heights, top to bottom. */
  readonly heights: { readonly title: number; readonly problem: number; readonly header: number; readonly grid: number; readonly summary: number; readonly notes: number; readonly footer: number };
  /** Paper mm. */
  readonly size: Vec2;
  /** Field path keys extracted from row-template columns, for link/cut-sheet detection. */
  readonly gridColumnKeys?: readonly (string | null)[];
  /** Optional host document URL resolver carried from `formTable` to `drawFormTable`. */
  readonly resolveDocumentUrl?: DocumentUrlResolver;
  /** Optional shared sheet table graphics overrides. */
  readonly graphics?: SheetTableGraphics;
}

export function formTable(model: Pick<ModelState, "elements">, def: FormScheduleDefinition, opts?: FormTableOptions): FormTable {
  const form = evaluateFormSchedule(model, def);
  const g = def.graphics;
  const t = g?.textSizeMm ?? def.textSizeMm ?? DEFAULT_TEXT_MM;
  const pad = formPadding(g?.cellPaddingMm);
  const rowHeight = Math.max(3.2, t * 2.2 + Math.max(0, pad - PAD_MM) * 0.7);
  const titleHeight = rowHeight * 1.5;
  const cols = Math.max(1, form.headerColumns);
  const resolveDocumentUrl = opts?.resolveDocumentUrl;
  const gridColumnKeys = templateColumnKeys(def);
  const headerCellWidths = form.header.map((f) => {
    const shown = f.value ? formatScheduleCell(f.value, { heading: f.label, resolveDocumentUrl }).text : "";
    return measure(`${f.label}:`, t, true) + measure(shown, t, false) + pad * 3;
  });
  const headerWidth = cols * Math.max(0, ...headerCellWidths);
  const gridNatural = measuredGridWidths(form.grid, t, pad, gridColumnKeys, resolveDocumentUrl);
  const summaryNatural = form.summary ? widthsFor(form.summary.headings, form.summary.rows, [], t, pad, undefined, resolveDocumentUrl) : [];
  const totalsLabelWidth = Math.max(0, ...form.totals.map((x) => measure(x.label, t, true))) + pad * 2;
  const totalsValueWidth = Math.max(0, ...form.totals.map((x) => measure(x.value, t, false))) + pad * 2;
  const totalsWidth = form.totals.length > 0 ? totalsLabelWidth + totalsValueWidth : 0;
  const notesWidth = Math.max(0, ...form.notes.map((n, i) => measure(form.provenance?.[i] ?? n, t, false) + pad * 2));
  const footerWidth = form.footer ? measure(form.footer, t * 0.85, false) + pad * 2 : 0;
  const problemWidth = form.problem ? measure(form.problem, t, false) + pad * 2 : 0;
  const titleWidth = measure(form.title, t * 1.4, true) + pad * 2;
  const natural = Math.max(25.4, titleWidth, headerWidth, sum(gridNatural), notesWidth, footerWidth, problemWidth);
  const sideBySide = sum(summaryNatural) + totalsWidth <= natural || sum(summaryNatural) === 0 || totalsWidth === 0;
  let width = Math.max(natural, sideBySide ? sum(summaryNatural) + totalsWidth : Math.max(sum(summaryNatural), totalsWidth));
  if (g?.maxWidthMm !== undefined && width > g.maxWidthMm) {
    width = Math.max(40, g.maxWidthMm);
  }
  const gridSum = sum(gridNatural);
  const gridWidths = gridSum > 0 && Math.abs(gridSum - width) > 0.01 ? gridNatural.map((w) => (w * width) / gridSum) : stretch(gridNatural, width);
  const summaryWidths = sideBySide ? summaryNatural : stretch(summaryNatural, width);
  // A list with nothing to list says so; a panel's slot grid always has its slots.
  const placeholder = def.template.body.layout === "rows" && form.grid.headings.length > 0 && form.grid.rows.length === 0 && !form.problem ? scheduleEmptyRow(def.emptyText) : null;
  const totalsRows = form.totals.length;
  const gridRowHeights = form.grid.headings.length > 0 ? measuredGridRowHeights(form.grid, gridWidths, rowHeight, t, pad, gridColumnKeys, resolveDocumentUrl) : [];
  const summaryRowHeights = form.summary ? rowHeightsFor(form.summary.headings, form.summary.rows, summaryWidths, rowHeight, t, pad, undefined, resolveDocumentUrl) : [];
  const summaryH = sum(summaryRowHeights);
  const totalsH = totalsRows * rowHeight;
  const heights = {
    title: titleHeight,
    problem: form.problem ? rowHeight * 1.2 : 0,
    header: form.header.length > 0 ? Math.ceil(form.header.length / cols) * rowHeight : 0,
    grid: form.grid.headings.length > 0 ? sum(gridRowHeights) + (placeholder ? rowHeight : 0) : 0,
    summary: sideBySide ? Math.max(summaryH, totalsH) : summaryH + totalsH,
    notes: form.notes.length * rowHeight * 0.85,
    footer: form.footer ? rowHeight : 0,
  };
  const height = Math.max(25.4, sum(Object.values(heights)) + (heights.notes > 0 ? pad : 0));
  return {
    form,
    textSize: t,
    rowHeight,
    titleHeight,
    width,
    gridWidths,
    placeholder,
    summaryWidths,
    totalsLabelWidth,
    sideBySide,
    heights,
    size: { x: Math.round(width * 100) / 100, y: Math.round(height * 100) / 100 },
    ...(gridColumnKeys.some(Boolean) ? { gridColumnKeys } : {}),
    ...(resolveDocumentUrl ? { resolveDocumentUrl } : {}),
    ...(g ? { graphics: g } : {}),
  };
}

function textAt(prims: Primitive[], text: string, x: number, w: number, y: number, size: number, align: FormAlign, bold: boolean, pad = PAD_MM): void {
  const shown = fit(text, w, size, bold, pad);
  const at = align === "left" ? { x: x + pad, y } : align === "right" ? { x: x + w - pad, y } : { x: x + w / 2, y };
  prims.push({ kind: "text", at, text: shown, size, anchor: align === "left" ? "start" : align === "right" ? "end" : "middle", bold });
}

function table(
  prims: Primitive[],
  x0: number,
  y0: number,
  widths: readonly number[],
  headings: readonly string[],
  rows: readonly (readonly string[])[],
  aligns: readonly FormAlign[],
  rowH: number,
  t: number,
  splitAt: number | null,
  columnKeys?: readonly (string | null)[],
  resolveDocumentUrl?: DocumentUrlResolver,
  graphics?: SheetTableGraphics,
): number {
  const rowDivider: SheetTableDivider = graphics?.rowDivider ?? "hairline";
  const columnDivider: SheetTableDivider = graphics?.columnDivider ?? "hairline";
  const headerFill: SheetTableHeaderFill = graphics?.headerFill ?? "none";
  const zebraStripe = graphics?.zebraStripe === true;
  const pad = formPadding(graphics?.cellPaddingMm);
  const rowPen = resolveTableDividerPen(rowDivider);
  const colPen = resolveTableDividerPen(columnDivider);
  const hdrGrey = resolveTableHeaderGrey(headerFill, "header");

  const w = sum(widths);
  const lines = [headings, ...rows];
  const rowHs = rowHeightsFor(headings, rows, widths, rowH, t, pad, columnKeys, resolveDocumentUrl);
  const cutSheetCols = headings.map((h, j) => isCutSheetColumn(columnKeys?.[j], h));
  const lead = t * 1.38;
  let y = y0;
  lines.forEach((cells, i) => {
    const rh = rowHs[i] ?? rowH;
    if (i === 0 && hdrGrey !== null) {
      pushTableFillRect(prims, x0, y, w, rh, hdrGrey);
    } else if (i > 0 && zebraStripe && (i - 1) % 2 === 1) {
      pushTableFillRect(prims, x0, y, w, rh, 0.975);
    }
    if (i === 1) {
      if ((graphics?.border ?? "box") !== "none" || rowDivider !== "none") {
        prims.push({ kind: "line", a: { x: x0, y }, b: { x: x0 + w, y }, pen: "medium" });
      }
    } else if (i > 1 && rowPen) {
      prims.push({ kind: "line", a: { x: x0, y }, b: { x: x0 + w, y }, pen: rowPen });
    }
    let x = x0;
    cells.forEach((c, j) => {
      const cw = widths[j] ?? MIN_COL_MM;
      if (c) {
        const align: FormAlign = i === 0 ? "center" : (aligns[j] ?? "center");
        const bold = i === 0;
        const formatted = i === 0 ? { text: c } : formatScheduleCell(c, { columnKey: columnKeys?.[j], heading: headings[j], resolveDocumentUrl, isCutSheetCol: cutSheetCols[j] ?? false });
        const wrapped = formatted.text ? wrapFormCell(formatted.text, cw, t, bold, pad) : [];
        const firstY = y + rh / 2 + t / 2 - ((wrapped.length - 1) * lead) / 2;
        const anchor = align === "left" ? "start" : align === "right" ? "end" : "middle";
        const tx = align === "left" ? x + pad : align === "right" ? x + cw - pad : x + cw / 2;
        wrapped.forEach((ln, k) => {
          if (!ln) return;
          prims.push({
            kind: "text",
            at: { x: tx, y: firstY + k * lead },
            text: fit(ln, cw, t, bold, pad),
            size: t,
            anchor,
            bold,
            ...(formatted.href ? { href: formatted.href } : {}),
          });
        });
      }
      x += cw;
    });
    y += rh;
  });
  const bottom = y;
  if (colPen) {
    let x = x0;
    widths.slice(0, -1).forEach((cw, j) => {
      x += cw;
      prims.push({ kind: "line", a: { x, y: y0 }, b: { x, y: bottom }, pen: splitAt !== null && j + 1 === splitAt ? "wide" : colPen });
    });
  } else if (splitAt !== null) {
    let x = x0;
    widths.slice(0, -1).forEach((cw, j) => {
      x += cw;
      if (j + 1 === splitAt) prims.push({ kind: "line", a: { x, y: y0 }, b: { x, y: bottom }, pen: "wide" });
    });
  }
  return bottom;
}

/** Draw the form with its top-left corner at `topLeft` (paper mm). */
export function drawFormTable(prims: Primitive[], ft: FormTable, topLeft: Vec2): void {
  const { form, textSize: t, rowHeight: rowH, width: W, heights, graphics } = ft;
  const border: SheetTableBorder = graphics?.border ?? "box";
  const headerFill: SheetTableHeaderFill = graphics?.headerFill ?? "none";
  const titleAlign: SheetTableTitleAlign = graphics?.titleAlign ?? "center";
  const pad = formPadding(graphics?.cellPaddingMm);
  const titleGrey = resolveTableHeaderGrey(headerFill, "title");
  const showRules = border !== "none" || (graphics?.rowDivider ?? "hairline") !== "none";

  const x0 = topLeft.x;
  let y = topLeft.y;
  const top = y;
  if (titleGrey !== null) pushTableFillRect(prims, x0, y, W, heights.title, titleGrey);
  const titleAnchor = titleAlign === "left" ? "start" : "middle";
  const titleX = titleAlign === "left" ? x0 + pad : x0 + W / 2;
  prims.push({ kind: "text", at: { x: titleX, y: y + heights.title * 0.68 }, text: fit(form.title, W, t * 1.4, true, pad), size: t * 1.4, anchor: titleAnchor, bold: true });
  y += heights.title;
  const titleBottomY = y;
  if (showRules) prims.push({ kind: "line", a: { x: x0, y }, b: { x: x0 + W, y }, pen: "medium" });
  if (form.problem) {
    textAt(prims, form.problem, x0, W, y + heights.problem / 2 + t / 2, t, "left", false, pad);
    y += heights.problem;
  }
  if (heights.header > 0) {
    const cols = Math.max(1, form.headerColumns);
    const cw = W / cols;
    form.header.forEach((f, i) => {
      const r = Math.floor(i / cols);
      const c = i % cols;
      const cx = x0 + c * cw;
      const cy = y + r * rowH + rowH / 2 + t / 2;
      const label = `${f.label}:`;
      const lw = measure(label, t, true);
      prims.push({ kind: "text", at: { x: cx + pad, y: cy }, text: label, size: t, anchor: "start", bold: true });
      if (f.value) {
        const formatted = formatScheduleCell(f.value, { heading: f.label, resolveDocumentUrl: ft.resolveDocumentUrl });
        if (formatted.text) {
          prims.push({
            kind: "text",
            at: { x: cx + pad * 2 + lw, y: cy },
            text: fit(formatted.text, cw - lw - pad, t, false, pad),
            size: t,
            anchor: "start",
            ...(formatted.href ? { href: formatted.href } : {}),
          });
        }
      }
    });
    y += heights.header;
    if (showRules) prims.push({ kind: "line", a: { x: x0, y }, b: { x: x0 + W, y }, pen: "medium" });
  }
  if (heights.grid > 0) {
    y = table(prims, x0, y, ft.gridWidths, form.grid.headings, form.grid.rows, form.grid.aligns, rowH, t, form.grid.splitAt, ft.gridColumnKeys, ft.resolveDocumentUrl, graphics);
    if (ft.placeholder) {
      if (showRules) prims.push({ kind: "line", a: { x: x0, y }, b: { x: x0 + W, y }, pen: "medium" });
      textAt(prims, ft.placeholder, x0, W, y + rowH / 2 + t / 2, t, "center", false, pad);
      y += rowH;
    }
    if (showRules) prims.push({ kind: "line", a: { x: x0, y }, b: { x: x0 + W, y }, pen: "medium" });
  }
  if (heights.summary > 0) {
    const sy = y;
    let summaryBottom = sy;
    if (form.summary) {
      const aligns: FormAlign[] = form.summary.headings.map((_h, i) => (i === 0 ? "left" : "right"));
      summaryBottom = table(prims, x0, sy, ft.summaryWidths, form.summary.headings, form.summary.rows, aligns, rowH, t, null, undefined, ft.resolveDocumentUrl, graphics);
    }
    const tx = ft.sideBySide && form.summary ? x0 + sum(ft.summaryWidths) : x0;
    const ty = ft.sideBySide ? sy : summaryBottom;
    if (ft.sideBySide && form.summary && form.totals.length > 0) prims.push({ kind: "line", a: { x: tx, y: sy }, b: { x: tx, y: sy + heights.summary }, pen: "medium" });
    form.totals.forEach((r, i) => {
      const ry = ty + rowH * i + rowH / 2 + t / 2;
      prims.push({ kind: "text", at: { x: tx + pad, y: ry }, text: r.label, size: t, anchor: "start", bold: true });
      prims.push({ kind: "text", at: { x: tx + ft.totalsLabelWidth + pad, y: ry }, text: fit(r.value, W - (tx - x0) - ft.totalsLabelWidth, t, false, pad), size: t, anchor: "start" });
    });
    y += heights.summary;
    if (showRules) prims.push({ kind: "line", a: { x: x0, y }, b: { x: x0 + W, y }, pen: "medium" });
  }
  if (heights.notes > 0) {
    y += pad / 2;
    form.notes.forEach((n, i) => {
      prims.push({ kind: "text", at: { x: x0 + pad, y: y + rowH * 0.85 * i + rowH * 0.6 }, text: fit(n, W, t, false, pad), size: t, anchor: "start", ...(form.provenance?.[i] === undefined ? {} : { comparedAs: form.provenance[i] }) });
    });
    y += heights.notes + pad / 2;
  }
  if (form.footer) {
    prims.push({ kind: "text", at: { x: x0 + pad, y: y + rowH * 0.65 }, text: fit(form.footer, W, t * 0.85, false, pad), size: t * 0.85, anchor: "start" });
    y += heights.footer;
  }
  pushTableOuterBorder(prims, x0, top, W, Math.max(y - top, ft.size.y), border, { pen: "wide", headerBottomY: titleBottomY });
}
