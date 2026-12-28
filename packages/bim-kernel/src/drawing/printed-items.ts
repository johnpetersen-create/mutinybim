import { textWidth } from "../annotation/text-layout";
import { boxToPaper, type TextBlock } from "../annotation/text-note";
import type { Rect } from "../crop";
import type { DrawingItem } from "../documents";
import type { ModelState, Sheet, Vec2 } from "../types";
import type { SheetScene } from "./sheet";

/** One of a sheet's own notes, lists, tables or blocks, and the paper its print covers (mm from the top-left corner, y down). */
export interface PrintedSheetItem {
  readonly item: DrawingItem;
  readonly box: Rect;
  /** Set when it prints as text rather than as a ruled table. */
  readonly text?: TextBlock;
  /** Rotated paper polygons of the printed lines, excluding unused text-box width. */
  readonly lines?: readonly (readonly Vec2[])[];
}

/**
 * What a sheet prints of its own, for every check of the sheet's layout. A table or legend covers its whole box. Text
 * covers its printed lines, so the empty part of a wide text box counts for nothing. Text inside a viewport is left to
 * the viewport.
 */
export function printedSheetItems(model: Pick<ModelState, "elements">, sheet: Pick<Sheet, "id">, scene: SheetScene): PrintedSheetItem[] {
  const bounds = scene.itemBounds ?? {};
  const texts = new Map((scene.textBlocks ?? []).map((block) => [block.itemId, block]));
  const out: PrintedSheetItem[] = [];
  for (const id of new Set([...Object.keys(bounds), ...texts.keys()])) {
    const item = model.elements[id];
    if (item?.kind !== "drawing_item" || item.ownerId !== sheet.id) continue;
    const text = texts.get(id);
    const b = bounds[id];
    if (text) {
      const ink = printedNoteInk(text);
      if (ink) out.push({ item, text, ...ink });
    } else if (b) out.push({ item, box: { min: { x: b.x, y: b.y }, max: { x: b.x + b.w, y: b.y + b.h } } });
  }
  return out;
}

/** The paper a text box's printed lines cover. Null: it prints nothing. */
export function printedNoteInk(block: TextBlock) {
  const lines: Vec2[][] = [];
  const min = { x: Infinity, y: Infinity };
  const max = { x: -Infinity, y: -Infinity };
  for (const line of block.layout.lines) {
    const first = line.pieces.find((piece) => piece.text.trim());
    if (!first) continue;
    const leading = first.text.slice(0, first.text.length - first.text.trimStart().length);
    const left = first.x + textWidth(first.face, leading, first.em);
    const bottom = line.top + line.height;
    const poly = [
      { x: left, y: line.top }, { x: line.right, y: line.top },
      { x: line.right, y: bottom }, { x: left, y: bottom },
    ].map(pt => boxToPaper(block, pt));
    lines.push(poly);
    for (const p of poly) {
      min.x = Math.min(min.x, p.x);
      min.y = Math.min(min.y, p.y);
      max.x = Math.max(max.x, p.x);
      max.y = Math.max(max.y, p.y);
    }
  }
  return lines.length ? { box: { min, max }, lines } : null;
}
