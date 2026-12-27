import { textWidth } from "../annotation/text-layout";
import { boxToPaper, type TextBlock } from "../annotation/text-note";
import type { Rect } from "../crop";
import type { DrawingItem } from "../documents";
import type { ModelState, Sheet } from "../types";
import type { SheetScene } from "./sheet";

/** One of a sheet's own notes, lists, tables or blocks, and the paper its print covers (mm from the top-left corner, y down). */
export interface PrintedSheetItem {
  readonly item: DrawingItem;
  readonly box: Rect;
  /** Set when it prints as text rather than as a ruled table. */
  readonly text?: TextBlock;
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
      const box = inkOf(text);
      if (box) out.push({ item, box, text });
    } else if (b) out.push({ item, box: { min: { x: b.x, y: b.y }, max: { x: b.x + b.w, y: b.y + b.h } } });
  }
  return out;
}

/** The paper a text box's printed lines cover. Null: it prints nothing. */
function inkOf(block: TextBlock): Rect | null {
  const min = { x: Infinity, y: Infinity };
  const max = { x: -Infinity, y: -Infinity };
  for (const line of block.layout.lines) {
    const first = line.pieces.find((piece) => piece.text.trim());
    if (!first) continue;
    const leading = first.text.slice(0, first.text.length - first.text.trimStart().length);
    for (const x of [first.x + textWidth(first.face, leading, first.em), line.right]) {
      for (const y of [line.top, line.top + line.height]) {
        const p = boxToPaper(block, { x, y });
        min.x = Math.min(min.x, p.x);
        min.y = Math.min(min.y, p.y);
        max.x = Math.max(max.x, p.x);
        max.y = Math.max(max.y, p.y);
      }
    }
  }
  return min.x <= max.x ? { min, max } : null;
}
