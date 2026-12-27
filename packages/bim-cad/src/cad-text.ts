import { TextEntity, TextHorizontalAlignment, TextVerticalAlignmentType, XYZ } from "@node-projects/acad-ts";
import { baselineDropMm, paperTextWidth, type Primitive, type Vec2 } from "@permitzip/bim-kernel";

const ALIGNMENT = { start: TextHorizontalAlignment.Left, middle: TextHorizontalAlignment.Center, end: TextHorizontalAlignment.Right } as const;
/** The share of the text's width before its anchor. */
const BEFORE = { start: 0, middle: 0.5, end: 1 } as const;

/**
 * A drawn line of text as a CAD TEXT on the same anchor: left, centred or right, on its baseline or its middle, and
 * turned about that point. CAD programs place it by the alignment point and work out the insertion point from their own
 * font. The insertion point written is where the text starts in the print's font, for readers that only look at that.
 */
export function cadText(prim: Extract<Primitive, { kind: "text" }>, mapPt: (p: Vec2) => Vec2, sizeScale: number): TextEntity {
  const text = new TextEntity(prim.text);
  text.height = Math.max(1e-3, prim.size * sizeScale);
  if (prim.rotate) text.rotation = (-prim.rotate * Math.PI) / 180;
  text.horizontalAlignment = ALIGNMENT[prim.anchor];
  if (prim.vAlign === "middle") text.verticalAlignment = TextVerticalAlignmentType.Middle;

  const turn = ((prim.rotate ?? 0) * Math.PI) / 180;
  const back = paperTextWidth(prim.text, prim.size, prim.bold) * BEFORE[prim.anchor];
  const down = baselineDropMm(prim);
  const start = mapPt({ x: prim.at.x - Math.cos(turn) * back - Math.sin(turn) * down, y: prim.at.y - Math.sin(turn) * back + Math.cos(turn) * down });
  text.insertPoint = new XYZ(start.x, start.y, 0);
  if (prim.anchor !== "start" || prim.vAlign === "middle") {
    const at = mapPt(prim.at);
    text.alignmentPoint = new XYZ(at.x, at.y, 0);
  }
  return text;
}
