import { PAPER_SIZES } from "../documents";
import { titleBlockDrawingArea } from "../drawing/title-block-definition";
import type { Rect } from "../crop";
import type { Sheet } from "../types";

/** Border inset, mm (the drawn border sits 1/2" in). */
const BORDER_MM = 12.7;

/** The printable frame inside the border, excluding the title strip. */
export function sheetDrawingBounds(sheet: Pick<Sheet, "props">): Rect {
  const row = sheet.props?.titleBlockRow;
  if (row) return titleBlockDrawingArea(row.definition);
  const paper = PAPER_SIZES[sheet.props?.titleBlock ?? "arch_d_mutinybim"];
  const titleBlockW = paper.x < 600 ? 70 : 100;
  return { min: { x: BORDER_MM, y: BORDER_MM }, max: { x: paper.x - BORDER_MM - titleBlockW, y: paper.y - BORDER_MM } };
}

/** Leave a 6 mm gap for viewport placement inside the printable frame. */
export function sheetDrawingArea(sheet: Pick<Sheet, "props">): Rect {
  const pad = 6;
  const area = sheetDrawingBounds(sheet);
  return { min: { x: area.min.x + pad, y: area.min.y + pad }, max: { x: area.max.x - pad, y: area.max.y - pad } };
}
