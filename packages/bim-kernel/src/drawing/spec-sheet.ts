import { drawingCaps } from "../annotation/drawing-caps";
import { emForCapHeight, textWidth } from "../annotation/text-layout";
import type { SpecSheetTableSpec } from "../blocks/table-spec";
import type { RenderedBlock } from "../blocks/types";
import type { DrawingItem } from "../documents";
import { asElementId, type ElementId, type Vec2 } from "../types";
import type { Pen, Primitive } from "./sheet";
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
} from "./table-graphics";

/**
 * Deterministic multi-column CSI specification and general-notes sheet primitive.
 *
 * Computes exact paper-mm column auto-flow once (`layoutSpecSheet`) and emits
 * standard `DrawingItem[]` (`renderSpecSheetItems`) and sheet scene `Primitive[]`
 * (`renderSpecSheetBlockPrimitives`) from that single geometry source so SVG
 * canvas and vector PDF output remain identical.
 */

const DEFAULT_WIDTH_MM = 760;
const DEFAULT_COLUMN_GAP_MM = 6;
const DEFAULT_TEXT_SIZE_MM = 2.2;
const DEFAULT_PAD_MM = 3;
const WIDTH_SAFETY = 1.06;
const MIN_COLUMN_WIDTH_MM = 12;

export interface SpecSheetLayoutOptions {
  /** Override body text cap height, paper mm. */
  readonly textSizeMm?: number;
  /** Override outer block width, paper mm. */
  readonly widthMm?: number;
  /** Optional sheet right-edge bound in paper mm; clamps width when originXMm is known. */
  readonly maxRightXMm?: number;
  /** Optional origin X in paper mm used with `maxRightXMm`. */
  readonly originXMm?: number;
}

export interface SpecSheetColumnBox {
  readonly colIndex: number;
  readonly xMm: number;
  readonly yMm: number;
  readonly widthMm: number;
  readonly heightMm: number;
}

export interface SpecSheetPlacedLine {
  readonly colIndex: number;
  readonly sectionIndex: number;
  readonly paragraphIndex: number;
  readonly lineIndex: number;
  readonly kind: "heading" | "paragraph";
  readonly code?: string;
  readonly text: string;
  readonly xMm: number;
  readonly yMm: number;
  readonly baselineMm: number;
  readonly sizeMm: number;
  readonly bold: boolean;
  /** Optional thin rule Y coordinate (local paper mm) drawn beneath a section heading. */
  readonly underlineY?: number;
}

export interface SpecSheetOverflow {
  readonly truncated: boolean;
  readonly hiddenLineCount: number;
  readonly hiddenSectionIndices: readonly number[];
}

export interface SpecSheetLayout {
  readonly title: string;
  readonly columns: 2 | 3 | 4;
  readonly widthMm: number;
  readonly heightMm: number;
  readonly titleHeightMm: number;
  readonly titleSizeMm: number;
  readonly textSizeMm: number;
  readonly headingSizeMm: number;
  readonly padMm: number;
  readonly columnGapMm: number;
  readonly columnWidthMm: number;
  readonly columnBoxes: readonly SpecSheetColumnBox[];
  /** Midpoint X coordinates (local paper mm) for vertical column rules between adjacent columns. */
  readonly columnRuleXs: readonly number[];
  readonly lines: readonly SpecSheetPlacedLine[];
  readonly overflow: SpecSheetOverflow;
}

export interface SpecSheetRenderItemsOptions {
  /** Owning sheet or detail view id assigned to emitted `DrawingItem` records. */
  readonly ownerId?: ElementId;
  /** Deterministic id prefix for emitted `DrawingItem` records. */
  readonly idPrefix?: string;
  /** Top-left placement origin in paper mm (default `{ x: 0, y: 0 }`). */
  readonly origin?: Vec2;
  /** Override body text cap height, paper mm. */
  readonly textSizeMm?: number;
  /** Override outer block width, paper mm. */
  readonly widthMm?: number;
  /** Optional pre-computed layout to avoid re-wrapping. */
  readonly layout?: SpecSheetLayout;
}

export interface SpecSheetBlockRenderOptions {
  readonly widthMm?: number;
  readonly textSizeMm?: number;
  readonly maxRightXMm?: number;
}

function measureMm(text: string, capHeightMm: number, bold: boolean): number {
  return textWidth(bold ? "bold" : "regular", text, emForCapHeight(capHeightMm)) * WIDTH_SAFETY;
}

function wrapLines(text: string, maxWidthMm: number, capHeightMm: number, bold: boolean): string[] {
  const clean = text.trim();
  if (!clean) return [""];
  const limit = Math.max(MIN_COLUMN_WIDTH_MM, maxWidthMm);
  // A paragraph keeps the line breaks its author typed. A heading (the bold text) stays on one row when it fits.
  if (measureMm(clean, capHeightMm, bold) <= limit) return bold ? [clean] : clean.split(/\r?\n/).map((line) => line.trim());

  const out: string[] = [];
  for (const rawLine of clean.split(/\r?\n/)) {
    const words = rawLine.trim().split(/\s+/).filter(Boolean);
    if (words.length === 0) {
      out.push("");
      continue;
    }
    let cur = "";
    const pushHardSplit = (token: string) => {
      let chunk = "";
      for (const ch of token) {
        if (chunk && measureMm(chunk + ch, capHeightMm, bold) > limit) {
          out.push(chunk);
          chunk = ch;
        } else {
          chunk += ch;
        }
      }
      cur = chunk;
    };
    for (const w of words) {
      if (!cur) {
        if (measureMm(w, capHeightMm, bold) <= limit) cur = w;
        else pushHardSplit(w);
        continue;
      }
      const next = `${cur} ${w}`;
      if (measureMm(next, capHeightMm, bold) <= limit) {
        cur = next;
      } else {
        out.push(cur);
        if (measureMm(w, capHeightMm, bold) <= limit) cur = w;
        else pushHardSplit(w);
      }
    }
    if (cur) out.push(cur);
  }
  return out.length > 0 ? out : [""];
}

interface FlowAtom {
  readonly sectionIndex: number;
  readonly paragraphIndex: number;
  readonly lineIndex: number;
  readonly kind: "heading" | "paragraph";
  readonly code?: string;
  readonly text: string;
  readonly sizeMm: number;
  readonly bold: boolean;
  readonly heightMm: number;
  readonly gapBeforeMm: number;
  readonly gapAfterMm: number;
  readonly drawUnderline: boolean;
  /** Minimum extra height that must remain after a heading so it is not orphaned alone at column bottom. */
  readonly keepWithNextMm: number;
}

/**
 * Lay out a multi-column specification / general-notes block deterministically
 * in local paper millimetres (origin top-left, y downward).
 */
export function layoutSpecSheet(spec: SpecSheetTableSpec, opts: SpecSheetLayoutOptions = {}): SpecSheetLayout {
  const graphics = spec.graphics;
  const textSizeMm = Math.max(1.4, opts.textSizeMm ?? graphics?.textSizeMm ?? DEFAULT_TEXT_SIZE_MM);
  const headingSizeMm = textSizeMm * 1.15;
  const titleSizeMm = textSizeMm * 1.45;
  const padMm = graphics?.cellPaddingMm !== undefined ? Math.max(1, Math.min(8, graphics.cellPaddingMm)) : DEFAULT_PAD_MM;

  let widthMm = Math.max(80, opts.widthMm ?? spec.widthMm ?? graphics?.maxWidthMm ?? DEFAULT_WIDTH_MM);
  if (opts.maxRightXMm !== undefined && opts.originXMm !== undefined) {
    const available = opts.maxRightXMm - opts.originXMm;
    if (available >= 80) widthMm = Math.min(widthMm, available);
  }

  const columns = spec.columns;
  const innerWidthMm = Math.max(40, widthMm - padMm * 2);
  // Constrain the requested gaps after applying the sheet's right edge. Keep
  // enough room for the wrap limit without extending the last column past the frame.
  const maxGapMm = (innerWidthMm - MIN_COLUMN_WIDTH_MM * columns) / (columns - 1);
  const columnGapMm = Math.min(maxGapMm, Math.max(2, spec.columnGapMm ?? DEFAULT_COLUMN_GAP_MM));
  const columnWidthMm = (innerWidthMm - columnGapMm * (columns - 1)) / columns;
  const titleHeightMm = Math.max(6, titleSizeMm * 2.2 + padMm * 0.8);
  const lineLeadMm = textSizeMm * 1.45;
  const headingLeadMm = headingSizeMm * 1.45;
  const paragraphGapMm = textSizeMm * 0.7;
  const sectionGapMm = textSizeMm * 1.35;

  // Step 1: wrap every section heading and paragraph into deterministic vertical flow atoms.
  const atoms: FlowAtom[] = [];
  for (const [sIdx, section] of spec.sections.entries()) {
    const headerLabel = section.code ? `${section.code.trim()} — ${drawingCaps(section.heading.trim())}` : drawingCaps(section.heading.trim());
    const headerLines = wrapLines(headerLabel, columnWidthMm, headingSizeMm, true);
    const wrappedParagraphs = section.paragraphs.map((p) => wrapLines(p, columnWidthMm, textSizeMm, false));
    const firstParaLineH = wrappedParagraphs[0]?.length ? lineLeadMm : 0;

    for (const [hl, text] of headerLines.entries()) {
      const isFirst = hl === 0;
      const isLast = hl === headerLines.length - 1;
      const remainingHeadingH = (headerLines.length - 1 - hl) * headingLeadMm;
      atoms.push({
        sectionIndex: sIdx,
        paragraphIndex: -1,
        lineIndex: hl,
        kind: "heading",
        ...(section.code ? { code: section.code } : {}),
        text,
        sizeMm: headingSizeMm,
        bold: true,
        heightMm: headingLeadMm,
        gapBeforeMm: isFirst && sIdx > 0 ? sectionGapMm : 0,
        gapAfterMm: isLast ? textSizeMm * 0.55 : 0,
        drawUnderline: isLast,
        keepWithNextMm: isFirst ? remainingHeadingH + textSizeMm * 0.55 + firstParaLineH : 0,
      });
    }

    for (const [pIdx, pLines] of wrappedParagraphs.entries()) {
      for (const [lIdx, text] of pLines.entries()) {
        const isLastLine = lIdx === pLines.length - 1;
        atoms.push({
          sectionIndex: sIdx,
          paragraphIndex: pIdx,
          lineIndex: lIdx,
          kind: "paragraph",
          text,
          sizeMm: textSizeMm,
          bold: false,
          heightMm: lineLeadMm,
          gapBeforeMm: 0,
          gapAfterMm: isLastLine && pIdx < wrappedParagraphs.length - 1 ? paragraphGapMm : 0,
          drawUnderline: false,
          keepWithNextMm: 0,
        });
      }
    }
  }

  // Step 2: compute per-column vertical budget (explicit maxHeightMm or balanced auto-flow).
  const bodyTopMm = titleHeightMm + padMm;
  const totalAtomHeight = atoms.reduce((sum, a) => sum + a.gapBeforeMm + a.heightMm + a.gapAfterMm, 0);
  const maxHeightMm = spec.maxHeightMm;
  const hardLimit = maxHeightMm !== undefined;
  const columnBudgetMm = hardLimit
    ? Math.max(0, maxHeightMm - bodyTopMm - padMm)
    : Math.max(headingLeadMm + lineLeadMm, totalAtomHeight / columns + lineLeadMm * 0.6);

  const colX = (c: number) => padMm + c * (columnWidthMm + columnGapMm);
  const colXs: number[] = [];
  for (let c = 0; c < columns; c++) {
    colXs.push(colX(c));
  }
  const columnRuleXs: number[] = [];
  for (let c = 0; c < columns - 1; c++) {
    columnRuleXs.push(colX(c) + columnWidthMm + columnGapMm / 2);
  }

  // Step 3: flow atoms left-to-right across columns.
  const placed: SpecSheetPlacedLine[] = [];
  let deepestColMm = 0;
  let colIdx = 0;
  let yInCol = 0;
  let hiddenLineCount = 0;
  const hiddenSections = new Set<number>();
  let overflowed = false;

  for (const atom of atoms) {
    if (overflowed) {
      hiddenLineCount++;
      hiddenSections.add(atom.sectionIndex);
      continue;
    }

    const effectiveBefore = yInCol === 0 ? 0 : atom.gapBeforeMm;
    const needed = effectiveBefore + atom.heightMm + (yInCol > 0 ? atom.keepWithNextMm : 0);

    if (yInCol > 0 && yInCol + needed > columnBudgetMm + 1e-4) {
      if (colIdx < columns - 1) {
        colIdx++;
        yInCol = 0;
      } else if (hardLimit) {
        overflowed = true;
        hiddenLineCount++;
        hiddenSections.add(atom.sectionIndex);
        continue;
      }
    }

    const before = yInCol === 0 ? 0 : atom.gapBeforeMm;
    const itemTop = bodyTopMm + yInCol + before;
    const baselineMm = itemTop + atom.sizeMm;
    const nextY = yInCol + before + atom.heightMm + atom.gapAfterMm;

    if (hardLimit && yInCol + before + atom.heightMm > columnBudgetMm + 1e-4) {
      overflowed = true;
      hiddenLineCount++;
      hiddenSections.add(atom.sectionIndex);
      continue;
    }

    placed.push({
      colIndex: colIdx,
      sectionIndex: atom.sectionIndex,
      paragraphIndex: atom.paragraphIndex,
      lineIndex: atom.lineIndex,
      kind: atom.kind,
      ...(atom.code !== undefined ? { code: atom.code } : {}),
      text: atom.text,
      xMm: colX(colIdx),
      yMm: itemTop,
      baselineMm,
      sizeMm: atom.sizeMm,
      bold: atom.bold,
      ...(atom.drawUnderline ? { underlineY: baselineMm + atom.sizeMm * 0.35 } : {}),
    });

    yInCol = nextY;
    if (yInCol > deepestColMm) deepestColMm = yInCol;
  }

  const maxUsedColH = Math.max(lineLeadMm, deepestColMm);
  const rawHeight = bodyTopMm + maxUsedColH + padMm;
  const heightMm = hardLimit ? Math.min(maxHeightMm, Math.max(titleHeightMm + padMm * 2, rawHeight)) : rawHeight;
  const bodyHeightMm = Math.max(0, heightMm - bodyTopMm - padMm);

  const columnBoxes: SpecSheetColumnBox[] = colXs.map((xMm, c) => ({
    colIndex: c,
    xMm,
    yMm: bodyTopMm,
    widthMm: columnWidthMm,
    heightMm: bodyHeightMm,
  }));

  return {
    title: drawingCaps(spec.title.trim()),
    columns,
    widthMm: Math.round(widthMm * 100) / 100,
    heightMm: Math.round(heightMm * 100) / 100,
    titleHeightMm,
    titleSizeMm,
    textSizeMm,
    headingSizeMm,
    padMm,
    columnGapMm,
    columnWidthMm,
    columnBoxes,
    columnRuleXs,
    lines: placed,
    overflow: {
      truncated: hiddenLineCount > 0,
      hiddenLineCount,
      hiddenSectionIndices: [...hiddenSections].sort((a, b) => a - b),
    },
  };
}

function makeLineItem(id: string, ownerId: ElementId, a: Vec2, b: Vec2, weight: Pen): DrawingItem {
  return {
    id: asElementId(id),
    version: 1,
    authoredRev: {},
    kind: "drawing_item",
    ownerId,
    shape: "line",
    points: [a, b],
    lineStyle: { weight, pattern: "solid" },
  };
}

function makeTextItem(id: string, ownerId: ElementId, at: Vec2, text: string, textSize: number): DrawingItem {
  return {
    id: asElementId(id),
    version: 1,
    authoredRev: {},
    kind: "drawing_item",
    ownerId,
    shape: "text",
    points: [at],
    text,
    textSize,
  };
}

/**
 * Produce standard `DrawingItem[]` (frame rules, vertical column dividers,
 * title, CSI section headers with underlines, and wrapped paragraphs) from a
 * `SpecSheetTableSpec` so SVG and PDF render identically from one geometry source.
 */
export function renderSpecSheetItems(
  spec: SpecSheetTableSpec,
  opts: SpecSheetRenderItemsOptions = {},
): readonly DrawingItem[] {
  const layout =
    opts.layout ??
    layoutSpecSheet(spec, {
      ...(opts.textSizeMm !== undefined ? { textSizeMm: opts.textSizeMm } : {}),
      ...(opts.widthMm !== undefined ? { widthMm: opts.widthMm } : {}),
    });
  const ownerId = opts.ownerId ?? asElementId("sheet");
  const prefix = opts.idPrefix ?? "spec";
  const ox = opts.origin?.x ?? 0;
  const oy = opts.origin?.y ?? 0;
  const graphics = spec.graphics;
  const border: SheetTableBorder = graphics?.border ?? "box";
  const colDivider: SheetTableDivider = graphics?.columnDivider ?? "hairline";
  const colPen = resolveTableDividerPen(colDivider);
  const titleAlign: SheetTableTitleAlign = graphics?.titleAlign ?? "left";

  const items: DrawingItem[] = [];
  const x0 = ox;
  const y0 = oy;
  const x1 = ox + layout.widthMm;
  const y1 = oy + layout.heightMm;
  const titleBottomY = oy + layout.titleHeightMm;

  // Outer border frame.
  if (border === "box") {
    items.push(
      makeLineItem(`${prefix}:border:top`, ownerId, { x: x0, y: y0 }, { x: x1, y: y0 }, "wide"),
      makeLineItem(`${prefix}:border:bottom`, ownerId, { x: x0, y: y1 }, { x: x1, y: y1 }, "wide"),
      makeLineItem(`${prefix}:border:left`, ownerId, { x: x0, y: y0 }, { x: x0, y: y1 }, "wide"),
      makeLineItem(`${prefix}:border:right`, ownerId, { x: x1, y: y0 }, { x: x1, y: y1 }, "wide"),
    );
  } else if (border === "header_only") {
    items.push(
      makeLineItem(`${prefix}:border:top`, ownerId, { x: x0, y: y0 }, { x: x1, y: y0 }, "wide"),
    );
  }

  // Title banner divider and title text.
  if (border !== "none") {
    items.push(makeLineItem(`${prefix}:title:rule`, ownerId, { x: x0, y: titleBottomY }, { x: x1, y: titleBottomY }, "medium"));
  }
  const titleX = titleAlign === "center" ? ox + layout.widthMm / 2 : ox + layout.padMm;
  const titleY = oy + layout.titleHeightMm * 0.68;
  // The sheet and PDF consume drawing items without the layout's overflow metadata.
  const title = layout.overflow.truncated ? `[TRUNCATED] ${layout.title}` : layout.title;
  const titleWidth = measureMm(title, layout.titleSizeMm, true);
  const titleSize = layout.titleSizeMm * Math.min(1, (layout.widthMm - 2 * layout.padMm) / titleWidth);
  items.push(makeTextItem(`${prefix}:title`, ownerId, { x: titleX, y: titleY }, title, titleSize));

  // Vertical column rules.
  if (colPen) {
    const ruleTop = titleBottomY + layout.padMm * 0.5;
    const ruleBottom = y1 - layout.padMm * 0.5;
    if (ruleBottom > ruleTop) {
      layout.columnRuleXs.forEach((rx, idx) => {
        items.push(makeLineItem(`${prefix}:col:rule:${idx}`, ownerId, { x: ox + rx, y: ruleTop }, { x: ox + rx, y: ruleBottom }, colPen));
      });
    }
  }

  // Placed CSI section headers and wrapped paragraph lines.
  layout.lines.forEach((line, idx) => {
    const lineId =
      line.kind === "heading"
        ? `${prefix}:s${line.sectionIndex}:h${line.lineIndex}:${idx}`
        : `${prefix}:s${line.sectionIndex}:p${line.paragraphIndex}:l${line.lineIndex}:${idx}`;
    items.push(makeTextItem(lineId, ownerId, { x: ox + line.xMm, y: oy + line.baselineMm }, line.text, line.sizeMm));
    if (line.underlineY !== undefined) {
      const uy = oy + line.underlineY;
      items.push(
        makeLineItem(
          `${prefix}:s${line.sectionIndex}:underline:${idx}`,
          ownerId,
          { x: ox + line.xMm, y: uy },
          { x: ox + line.xMm + layout.columnWidthMm, y: uy },
          "thin",
        ),
      );
    }
  });

  return items;
}

/** Deterministic text snapshot for `RenderedBlock` hashing and freeze-at-issue snapshots. */
export function renderSpecSheetBlock(spec: SpecSheetTableSpec): RenderedBlock {
  const out: string[] = [drawingCaps(spec.title.trim())];
  for (const section of spec.sections) {
    const heading = section.code ? `${section.code.trim()} — ${section.heading.trim()}` : section.heading.trim();
    out.push("", heading);
    for (const para of section.paragraphs) {
      out.push(para.trim());
    }
  }
  return { text: out.join("\n"), unresolved: [], dependsOn: [] };
}

function resolveSpecGraphics(item: DrawingItem, spec: SpecSheetTableSpec): SheetTableGraphics {
  return { ...(item.block?.graphics ?? {}), ...(spec.graphics ?? {}) };
}

/**
 * Structured vector sheet renderer for `SpecSheetTableSpec` field blocks.
 * Builds directly from `layoutSpecSheet` + `renderSpecSheetItems` so browser
 * SVG and vector PDF export share one single geometry source.
 */
export function renderSpecSheetBlockPrimitives(
  item: DrawingItem,
  spec: SpecSheetTableSpec,
  opts: SpecSheetBlockRenderOptions = {},
): {
  readonly primitives: Primitive[];
  readonly widthMm: number;
  readonly heightMm: number;
  readonly layout: SpecSheetLayout;
} {
  const origin = item.points[0] ?? { x: 25, y: 25 };
  const graphics = resolveSpecGraphics(item, spec);
  const specWithGraphics: SpecSheetTableSpec = { ...spec, graphics };
  const resolvedTextSizeMm = opts.textSizeMm ?? (graphics.textSizeMm === undefined ? item.textSize : undefined);
  const layout = layoutSpecSheet(specWithGraphics, {
    ...(resolvedTextSizeMm !== undefined ? { textSizeMm: resolvedTextSizeMm } : {}),
    ...(opts.widthMm !== undefined ? { widthMm: opts.widthMm } : {}),
    ...(opts.maxRightXMm !== undefined ? { maxRightXMm: opts.maxRightXMm, originXMm: origin.x } : {}),
  });

  const border: SheetTableBorder = graphics.border ?? "box";
  const headerFill: SheetTableHeaderFill = graphics.headerFill ?? "light";
  const titleAlign: SheetTableTitleAlign = graphics.titleAlign ?? "left";
  const titleGrey = resolveTableHeaderGrey(headerFill, "title");

  const primitives: Primitive[] = [];
  const ox = origin.x;
  const oy = origin.y;

  // Optional title banner fill.
  if (titleGrey !== null) {
    pushTableFillRect(primitives, ox, oy, layout.widthMm, layout.titleHeightMm, titleGrey);
  }

  // Outer frame via shared table border helper.
  pushTableOuterBorder(primitives, ox, oy, layout.widthMm, layout.heightMm, border, {
    pen: "wide",
    headerBottomY: oy + layout.titleHeightMm,
  });

  // Translate `renderSpecSheetItems` lines and texts into sheet `Primitive[]` from the exact same layout.
  const drawingItems = renderSpecSheetItems(specWithGraphics, {
    ownerId: item.ownerId,
    idPrefix: item.id,
    origin,
    layout,
  });
  const lineMetaById = new Map<string, SpecSheetPlacedLine>();
  layout.lines.forEach((line, idx) => {
    const key =
      line.kind === "heading"
        ? `${item.id}:s${line.sectionIndex}:h${line.lineIndex}:${idx}`
        : `${item.id}:s${line.sectionIndex}:p${line.paragraphIndex}:l${line.lineIndex}:${idx}`;
    lineMetaById.set(key, line);
  });

  for (const di of drawingItems) {
    if (di.id.startsWith(`${item.id}:border:`)) continue;
    const [a, b] = di.points;
    if (di.shape === "line" && a && b) {
      primitives.push({
        kind: "line",
        a,
        b,
        pen: di.lineStyle?.weight ?? "thin",
      });
    } else if (di.shape === "text" && di.points[0] && di.text) {
      const isTitle = di.id === `${item.id}:title`;
      const meta = lineMetaById.get(di.id);
      primitives.push({
        kind: "text",
        at: di.points[0],
        text: di.text,
        size: di.textSize ?? layout.textSizeMm,
        anchor: isTitle && titleAlign === "center" ? "middle" : "start",
        bold: isTitle || meta?.bold === true,
      });
    }
  }

  return {
    primitives,
    widthMm: layout.widthMm,
    heightMm: layout.heightMm,
    layout,
  };
}
