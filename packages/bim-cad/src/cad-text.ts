import { AttachmentPointType, BackgroundFillFlags, MText, TextEntity, TextHorizontalAlignment, TextVerticalAlignmentType, XYZ } from "@node-projects/acad-ts";
import { baselineDropMm, paperTextWidth, type Primitive, type Vec2 } from "@permitzip/bim-kernel";

const ALIGNMENT = { start: TextHorizontalAlignment.Left, middle: TextHorizontalAlignment.Center, end: TextHorizontalAlignment.Right } as const;
const ATTACHMENT = {
  baseline: { start: AttachmentPointType.BottomLeft, middle: AttachmentPointType.BottomCenter, end: AttachmentPointType.BottomRight },
  middle: { start: AttachmentPointType.MiddleLeft, middle: AttachmentPointType.MiddleCenter, end: AttachmentPointType.MiddleRight },
} as const;
/** The share of the text's width before its anchor. */
const BEFORE = { start: 0, middle: 0.5, end: 1 } as const;

/**
 * A drawn line of text as a CAD TEXT on the same anchor: left, centred or right, on its baseline or its middle, and
 * turned about that point. CAD programs place it by the alignment point and work out the insertion point from their own
 * font. The insertion point written is where the text starts in the print's font, for readers that only look at that.
 *
 * Text with an opaque background is an MTEXT filled with the drawing's own background, since a TEXT can't hide what is
 * behind it.
 */
export function cadText(prim: Extract<Primitive, { kind: "text" }>, mapPt: (p: Vec2) => Vec2, sizeScale: number): TextEntity | MText {
  if (prim.mask) return maskedText(prim, mapPt, sizeScale);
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

function maskedText(prim: Extract<Primitive, { kind: "text" }>, mapPt: (p: Vec2) => Vec2, sizeScale: number): MText {
  // MTEXT reads backslashes and braces as formatting.
  const text = new MText(prim.text.replace(/[\\{}]/g, "\\$&"));
  const at = mapPt(prim.at);
  text.insertPoint = new XYZ(at.x, at.y, 0);
  text.height = Math.max(1e-3, prim.size * sizeScale);
  if (prim.rotate) text.rotation = (-prim.rotate * Math.PI) / 180;
  text.attachmentPoint = ATTACHMENT[prim.vAlign === "middle" ? "middle" : "baseline"][prim.anchor];
  text.backgroundFillFlags = BackgroundFillFlags.UseDrawingWindowColor;
  text.backgroundScale = 1.25;
  return text;
}
