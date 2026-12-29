import { drawingCaps } from "../annotation/drawing-caps";
import { keynoteListRows, type KeynotesTableSpec } from "../annotation/keynotes";
import type { DrawingItem } from "../documents";
import type { ModelState } from "../types";
import type { Primitive } from "./sheet";
import { estimateTextWidthMm } from "./table-blocks";
import {
  pushKeynoteBadgePrimitives,
  pushTableFillRect,
  pushTableOuterBorder,
  resolveTableDividerPen,
  resolveTableHeaderGrey,
  type KeynoteBadgeShape,
  type SheetTableBorder,
  type SheetTableDivider,
  type SheetTableGraphics,
  type SheetTableHeaderFill,
  type SheetTableTitleAlign,
} from "./table-graphics";

/**
 * Structured vector renderer for `KeynotesTableSpec` (Plan Reference Notes /
 * Keynotes) sheet blocks. Emits `Primitive[]` directly into `buildSheetSceneFor`
 * so browser SVG and vector PDF export draw identical bordered tables with
 * callout-matching key badges, wrapped descriptions, column headers, and group
 * banners.
 */

export interface KeynotesRenderOptions {
  /** Override outer width in paper mm. */
  readonly widthMm?: number;
  /** Override base cap height in paper mm. */
  readonly textSizeMm?: number;
  /** Right boundary of the sheet drawing area in paper mm so the table never collides with viewports or the title block. */
  readonly maxRightXMm?: number;
  /** Frozen rendered text for an issued sheet snapshot (preserves the exact issued rows inside the table layout). */
  readonly frozenText?: string;
}

interface KeynoteDisplayEntry {
  readonly kind: "group" | "item";
  readonly key?: string;
  readonly text: string;
}

function wrapKeynoteText(text: string, maxWidthMm: number, textSizeMm: number, bold = false): string[] {
  const clean = text.trim();
  if (!clean) return [""];
  const maxW = Math.max(10, maxWidthMm);
  if (estimateTextWidthMm(clean, textSizeMm, bold) <= maxW) return [clean];
  const words = clean.split(/\s+/);
  const lines: string[] = [];
  let cur = "";
  const pushHardSplit = (word: string) => {
    let chunk = "";
    for (const ch of word) {
      if (chunk && estimateTextWidthMm(chunk + ch, textSizeMm, bold) > maxW) {
        lines.push(chunk);
        chunk = ch;
      } else {
        chunk += ch;
      }
    }
    cur = chunk;
  };
  for (const w of words) {
    if (!cur) {
      if (estimateTextWidthMm(w, textSizeMm, bold) <= maxW) cur = w;
      else pushHardSplit(w);
      continue;
    }
    const candidate = `${cur} ${w}`;
    if (estimateTextWidthMm(candidate, textSizeMm, bold) <= maxW) {
      cur = candidate;
    } else {
      lines.push(cur);
      if (estimateTextWidthMm(w, textSizeMm, bold) <= maxW) cur = w;
      else pushHardSplit(w);
    }
  }
  if (cur) lines.push(cur);
  return lines.length > 0 ? lines : [""];
}

function entriesFromFrozenText(frozenText: string, showGroups: boolean): KeynoteDisplayEntry[] {
  const out: KeynoteDisplayEntry[] = [];
  for (const raw of frozenText.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    const [, key, text] = /^(\S+)\s{2,}(.+)$/.exec(line) ?? [];
    if (key !== undefined && text !== undefined) {
      out.push({ kind: "item", key, text });
    } else if (showGroups) {
      out.push({ kind: "group", text: line });
    }
  }
  return out;
}

function collectKeynoteEntries(
  model: Pick<ModelState, "elements">,
  spec: KeynotesTableSpec,
  showGroups: boolean,
  frozenText?: string,
): { readonly entries: readonly KeynoteDisplayEntry[]; readonly emptyMessage: string | null } {
  if (frozenText !== undefined) {
    const trimmed = frozenText.trim();
    if (!trimmed || trimmed === "No keynotes on this sheet yet" || trimmed === "This keynote list's sheet no longer exists") {
      return { entries: [], emptyMessage: trimmed || "No keynotes on this sheet yet" };
    }
    const entries = entriesFromFrozenText(trimmed, showGroups);
    return entries.length > 0 ? { entries, emptyMessage: null } : { entries: [], emptyMessage: trimmed };
  }
  const sheet = model.elements[spec.sheetId];
  if (sheet?.kind !== "sheet" || sheet.deleted) {
    return { entries: [], emptyMessage: "This keynote list's sheet no longer exists" };
  }
  const { keys, byKey } = keynoteListRows(model, sheet, spec);
  if (keys.length === 0) {
    return { entries: [], emptyMessage: "No keynotes on this sheet yet" };
  }
  const entries: KeynoteDisplayEntry[] = [];
  let activeGroup: string | undefined;
  for (const key of keys) {
    const row = byKey.get(key);
    if (showGroups && row?.group && row.group !== activeGroup) {
      activeGroup = row.group;
      entries.push({ kind: "group", text: drawingCaps(row.group) });
    }
    entries.push({ kind: "item", key, text: row ? row.text : `(not in ${spec.table.name})` });
  }
  return { entries, emptyMessage: null };
}

export function resolveKeynotesGraphics(item: DrawingItem, spec: KeynotesTableSpec): SheetTableGraphics {
  return { ...(item.block?.graphics ?? {}), ...(spec.graphics ?? {}) };
}

export function renderKeynotesBlockPrimitives(
  model: Pick<ModelState, "elements">,
  item: DrawingItem,
  spec: KeynotesTableSpec,
  opts: KeynotesRenderOptions = {},
): { readonly primitives: Primitive[]; readonly widthMm: number; readonly heightMm: number } {
  const origin = item.points[0] ?? { x: 25, y: 25 };
  const graphics = resolveKeynotesGraphics(item, spec);
  const border: SheetTableBorder = graphics.border ?? "box";
  const rowDivider: SheetTableDivider = graphics.rowDivider ?? "hairline";
  const columnDivider: SheetTableDivider = graphics.columnDivider ?? "hairline";
  const headerFill: SheetTableHeaderFill = graphics.headerFill ?? "light";
  const zebraStripe = graphics.zebraStripe === true;
  const titleAlign: SheetTableTitleAlign = graphics.titleAlign ?? "left";
  const columns: 1 | 2 = graphics.columns ?? 1;
  const keyBadge: KeynoteBadgeShape = spec.keyBadge ?? "box";
  const showGroups = spec.showGroups !== false;
  const showColumnHeaders = spec.showColumnHeaders !== false;

  const baseSize = Math.max(1.2, Math.min(6, opts.textSizeMm ?? graphics.textSizeMm ?? item.textSize ?? 2.0));
  const padX = Math.max(0.6, Math.min(6, graphics.cellPaddingMm ?? 1.8));
  const padY = Math.max(0.6, padX * 0.72);
  const lineStep = baseSize * 1.44;
  const defaultWidth = columns === 2 ? 310 : 155;
  const requestedWidth = opts.widthMm ?? graphics.maxWidthMm ?? item.note?.box.width ?? defaultWidth;
  const minW = columns === 2 ? 150 : 70;
  const maxAllowed = opts.maxRightXMm !== undefined ? Math.max(minW, opts.maxRightXMm - origin.x) : requestedWidth;
  const widthMm = Math.round(Math.min(requestedWidth, maxAllowed) * 100) / 100;

  const { entries, emptyMessage } = collectKeynoteEntries(model, spec, showGroups, opts.frozenText);
  const titleText = drawingCaps(item.block?.title?.trim() || spec.table.name || "PLAN REFERENCE NOTES");
  const owner = { noteId: item.id };
  const prims: Primitive[] = [];

  // 0. White backing card (height updated at the end).
  const cardIdx = prims.length;
  pushTableFillRect(prims, origin.x, origin.y, widthMm, 10, 1, item.id);

  let curY = origin.y;

  // 1. Title Banner
  const titleSize = baseSize * 1.15;
  const titleH = titleSize + padY * 2.5;
  const titleGrey = resolveTableHeaderGrey(headerFill, "title");
  if (titleGrey !== null) pushTableFillRect(prims, origin.x, curY, widthMm, titleH, titleGrey, item.id);
  const titleAnchor = titleAlign === "center" ? "middle" : "start";
  const titleX = titleAlign === "center" ? origin.x + widthMm / 2 : origin.x + padX;
  prims.push({
    kind: "text",
    at: { x: titleX, y: curY + titleH / 2 },
    text: titleText,
    size: titleSize,
    anchor: titleAnchor,
    vAlign: "middle",
    bold: true,
    ...owner,
  });
  curY += titleH;
  if (border !== "none" || rowDivider !== "none") {
    prims.push({ kind: "line", a: { x: origin.x, y: curY }, b: { x: origin.x + widthMm, y: curY }, pen: "medium", ...owner });
  }

  // Compute key column width from the longest key + badge margin
  const badgeTextSize = Math.max(1.2, baseSize * 0.92);
  const badgeH = Math.max(baseSize * 1.9, badgeTextSize + 2.0);
  const longestKeyW = entries.reduce((max, e) => {
    if (e.kind !== "item" || !e.key) return max;
    return Math.max(max, estimateTextWidthMm(e.key, badgeTextSize, true));
  }, estimateTextWidthMm("KEY", baseSize * 0.9, true));
  const badgeW = Math.max(badgeH * 1.15, longestKeyW + (keyBadge === "hex" ? 3.8 : keyBadge === "circle" ? 3.0 : 2.6));
  const colCount = columns === 2 && entries.length >= 2 ? 2 : 1;
  const bandW = colCount === 2 ? Math.round((widthMm / 2) * 100) / 100 : widthMm;
  const keyColW = Math.min(bandW * 0.28, Math.max(12, badgeW + padX * 2));

  const rowPen = resolveTableDividerPen(rowDivider);
  const colPen = resolveTableDividerPen(columnDivider);
  const headerTopY = curY;

  // 2. Optional Column Header Row ("KEY | DESCRIPTION")
  if (showColumnHeaders) {
    const colHeaderSize = baseSize * 0.9;
    const headerH = colHeaderSize + padY * 2.2;
    const hdrGrey = resolveTableHeaderGrey(headerFill, "header");
    if (hdrGrey !== null) pushTableFillRect(prims, origin.x, curY, widthMm, headerH, hdrGrey, item.id);
    for (let p = 0; p < colCount; p++) {
      const px = origin.x + p * bandW;
      prims.push({
        kind: "text",
        at: { x: px + keyColW / 2, y: curY + headerH / 2 },
        text: "KEY",
        size: colHeaderSize,
        anchor: "middle",
        vAlign: "middle",
        bold: true,
        ...owner,
      });
      prims.push({
        kind: "text",
        at: { x: px + keyColW + padX, y: curY + headerH / 2 },
        text: "DESCRIPTION",
        size: colHeaderSize,
        anchor: "start",
        vAlign: "middle",
        bold: true,
        ...owner,
      });
    }
    curY += headerH;
    if (border !== "none" || rowDivider !== "none") {
      prims.push({ kind: "line", a: { x: origin.x, y: curY }, b: { x: origin.x + widthMm, y: curY }, pen: "medium", ...owner });
    }
  }
  const headerBottomY = curY;

  // 3. Body Rows (1 or 2 columns)
  const renderBand = (bandX: number, w: number, startY: number, bandEntries: readonly KeynoteDisplayEntry[]): number => {
    let y = startY;
    const descW = Math.max(20, w - keyColW - padX * 2);
    const colSpans: Array<readonly [number, number]> = [];
    let spanStart = showColumnHeaders ? headerTopY : startY;
    let itemIndex = 0;

    for (const [idx, entry] of bandEntries.entries()) {
      if (entry.kind === "group") {
        if (y > spanStart) colSpans.push([spanStart, y]);
        const groupSize = baseSize * 0.9;
        const groupH = groupSize + padY * 2.0;
        const groupGrey = resolveTableHeaderGrey(headerFill === "none" ? "light" : headerFill, "group");
        if (groupGrey !== null && headerFill !== "none") {
          pushTableFillRect(prims, bandX, y, w, groupH, groupGrey, item.id);
        }
        prims.push({
          kind: "text",
          at: { x: bandX + padX, y: y + groupH / 2 },
          text: entry.text,
          size: groupSize,
          anchor: "start",
          vAlign: "middle",
          bold: true,
          ...owner,
        });
        y += groupH;
        if (rowPen) {
          prims.push({ kind: "line", a: { x: bandX, y }, b: { x: bandX + w, y }, pen: rowPen, ...owner });
        }
        spanStart = y;
        continue;
      }

      const wrapped = wrapKeynoteText(entry.text, descW, baseSize, false);
      const textBlockH = wrapped.length * lineStep;
      const rowH = Math.max(badgeH + padY * 1.4, textBlockH + padY * 1.8);
      if (zebraStripe && itemIndex % 2 === 1) {
        pushTableFillRect(prims, bandX, y, w, rowH, 0.975, item.id);
      }
      itemIndex++;

      // Keynote badge aligned with the first line's vertical center (or row center for 1-line notes)
      const badgeCenterY = wrapped.length === 1 ? y + rowH / 2 : y + padY + Math.max(badgeH / 2, baseSize * 0.6);
      pushKeynoteBadgePrimitives(
        prims,
        { x: bandX + keyColW / 2, y: badgeCenterY },
        entry.key ?? "",
        keyBadge,
        {
          widthMm: Math.min(keyColW - padX * 1.2, badgeW),
          heightMm: badgeH,
          textSizeMm: badgeTextSize,
          noteId: item.id,
        },
      );

      const textStartBaselineY = wrapped.length === 1
        ? y + rowH / 2 + baseSize * 0.36
        : y + padY + baseSize;
      for (const [li, line] of wrapped.entries()) {
        if (!line) continue;
        prims.push({
          kind: "text",
          at: { x: bandX + keyColW + padX, y: textStartBaselineY + li * lineStep },
          text: line,
          size: baseSize,
          anchor: "start",
          ...owner,
        });
      }

      y += rowH;
      if (rowPen && idx < bandEntries.length - 1) {
        prims.push({ kind: "line", a: { x: bandX, y }, b: { x: bandX + w, y }, pen: rowPen, ...owner });
      }
    }

    if (y > spanStart) colSpans.push([spanStart, y]);
    if (colPen) {
      const divX = bandX + keyColW;
      for (const [ya, yb] of colSpans) {
        prims.push({ kind: "line", a: { x: divX, y: ya }, b: { x: divX, y: yb }, pen: colPen, ...owner });
      }
    }
    return y;
  };

  let bottomY: number;
  if (entries.length === 0) {
    const emptyH = baseSize + padY * 3.0;
    prims.push({
      kind: "text",
      at: { x: origin.x + padX, y: curY + emptyH / 2 },
      text: emptyMessage ?? "No keynotes on this sheet yet",
      size: baseSize,
      anchor: "start",
      vAlign: "middle",
      tone: "halftone",
      ...owner,
    });
    bottomY = curY + emptyH;
  } else if (colCount === 2) {
    const mid = Math.ceil(entries.length / 2);
    // Avoid leaving a dangling group header at the very bottom of column 1
    const splitAt = mid > 1 && entries[mid - 1]?.kind === "group" ? mid - 1 : mid;
    const leftEntries = entries.slice(0, splitAt);
    const rightEntries = entries.slice(splitAt);
    const leftBottom = renderBand(origin.x, bandW, curY, leftEntries);
    const rightBottom = renderBand(origin.x + bandW, widthMm - bandW, curY, rightEntries);
    bottomY = Math.max(leftBottom, rightBottom);
    const midDivPen = colPen ?? "thin";
    if (columnDivider !== "none") {
      prims.push({ kind: "line", a: { x: origin.x + bandW, y: headerTopY }, b: { x: origin.x + bandW, y: bottomY }, pen: midDivPen, ...owner });
    }
  } else {
    bottomY = renderBand(origin.x, widthMm, curY, entries);
  }

  const heightMm = Math.round((bottomY - origin.y) * 100) / 100;
  prims[cardIdx] = {
    kind: "fill",
    points: [
      { x: origin.x, y: origin.y },
      { x: origin.x + widthMm, y: origin.y },
      { x: origin.x + widthMm, y: origin.y + heightMm },
      { x: origin.x, y: origin.y + heightMm },
    ],
    grey: 1,
    ...owner,
  };
  pushTableOuterBorder(prims, origin.x, origin.y, widthMm, heightMm, border, {
    pen: "medium",
    headerBottomY,
    noteId: item.id,
  });

  return { primitives: prims, widthMm, heightMm };
}
