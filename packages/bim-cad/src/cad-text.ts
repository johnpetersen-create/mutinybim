import { AttachmentPointType, BackgroundFillFlags, Color, LineSpacingStyleType, MText, TextEntity, TextHorizontalAlignment, TextVerticalAlignmentType, XYZ } from "@node-projects/acad-ts";
import { baselineDropMm, drawingText, textWidth, type Primitive, type Vec2 } from "@permitzip/bim-kernel";

const ALIGNMENT = { start: TextHorizontalAlignment.Left, middle: TextHorizontalAlignment.Center, end: TextHorizontalAlignment.Right } as const;
const TOP = { start: AttachmentPointType.TopLeft, middle: AttachmentPointType.TopCenter, end: AttachmentPointType.TopRight } as const;
/** Arial's capital height as a share of its font size. */
export const CAP_PER_EM = 0.716;
/** Baseline to baseline at a line spacing of 1, in text heights. */
export const CAD_LINE_PITCH = 5 / 3;
/** The share of the text's width before its anchor. */
const BEFORE = { start: 0, middle: 0.5, end: 1 } as const;
/** How far a mask reaches past its text, as the multiple of the text height CAD programs store. */
const MASK_SCALE = 1.2;

type TextPrimitive = Extract<Primitive, { kind: "text" }>;

/**
 * Words for a paragraph in capitals, as every drawing prints them. What a paragraph would read as formatting is written so it shows. A typed `%%c` is left alone: CAD software
 * shows a diameter sign however it is written, and that is what a drafter who types it wants.
 */
export function mtextWords(words: string): string {
  return mtextPrinted(drawingText(words));
}

/** The same for words that are already as they print. */
export function mtextPrinted(printed: string): string {
  return printed.replace(/[\\{}]/g, "\\$&");
}

/**
 * A drawn line of text as a CAD TEXT on the same anchor: left, centred or right, on its baseline or its middle, and
 * turned about that point. CAD programs place it by the alignment point and work out the insertion point from their own
 * font. The insertion point written is where the text starts in the print's font, for readers that only look at that.
 */
export function cadText(prim: TextPrimitive, mapPt: (p: Vec2) => Vec2, sizeScale: number): TextEntity {
  const text = new TextEntity(drawingText(prim.text));
  text.height = Math.max(1e-3, prim.size * sizeScale);
  text.rotation = directionOf(mapPt, prim.at, prim.rotate ?? 0).angle;
  text.horizontalAlignment = ALIGNMENT[prim.anchor];
  if (prim.vAlign === "middle") text.verticalAlignment = TextVerticalAlignmentType.Middle;

  const turn = ((prim.rotate ?? 0) * Math.PI) / 180;
  const back = textWidth(prim.bold ? "bold" : "regular", prim.text, prim.size / CAP_PER_EM) * BEFORE[prim.anchor];
  const down = baselineDropMm(prim);
  const start = mapPt({ x: prim.at.x - Math.cos(turn) * back - Math.sin(turn) * down, y: prim.at.y - Math.sin(turn) * back + Math.cos(turn) * down });
  text.insertPoint = new XYZ(start.x, start.y, 0);
  if (prim.anchor !== "start" || prim.vAlign === "middle") {
    const at = mapPt(prim.at);
    text.alignmentPoint = new XYZ(at.x, at.y, 0);
  }
  return text;
}

/** The direction in the drawing of a line of text turned `degrees` clockwise on paper. */
export function directionOf(mapPt: (p: Vec2) => Vec2, at: Vec2, degrees: number): { readonly x: number; readonly y: number; readonly angle: number } {
  const turn = (degrees * Math.PI) / 180;
  const from = mapPt(at);
  const to = mapPt({ x: at.x + Math.cos(turn), y: at.y + Math.sin(turn) });
  const angle = Math.atan2(to.y - from.y, to.x - from.x);
  return { x: Math.cos(angle), y: Math.sin(angle), angle: Math.abs(angle) < 1e-12 ? 0 : angle };
}

/** Hide what is under a paragraph, in the color of whatever it is seen on: paper, or a dark screen. */
export function maskBehind(text: MText): void {
  text.backgroundFillFlags = BackgroundFillFlags.UseBackgroundFillColor | BackgroundFillFlags.UseDrawingWindowColor;
  text.backgroundScale = MASK_SCALE;
  text.backgroundColor = new Color(7);
}

/** A paragraph object with fixed baselines: the first sits one text height below `top`. */
export function paragraphAt(value: string, top: Vec2, direction: { readonly x: number; readonly y: number }, height: number): MText {
  const text = new MText(value);
  text.height = height;
  text.insertPoint = new XYZ(top.x, top.y, 0);
  // The direction its lines run. Left at zero, a drawing audit reports the object as damaged.
  text.alignmentPoint = new XYZ(direction.x, direction.y, 0);
  text.lineSpacingStyle = LineSpacingStyleType.Exact;
  return text;
}

/** A label that hides the lines it crosses, as a one-line paragraph: the mask is its own, so it moves with the words. */
export function maskedCadText(prim: TextPrimitive, mapPt: (p: Vec2) => Vec2, sizeScale: number): MText {
  const turn = ((prim.rotate ?? 0) * Math.PI) / 180;
  const up = prim.size - baselineDropMm(prim);
  const top = mapPt({ x: prim.at.x + Math.sin(turn) * up, y: prim.at.y - Math.cos(turn) * up });
  const text = paragraphAt(mtextWords(prim.text), top, directionOf(mapPt, prim.at, prim.rotate ?? 0), Math.max(1e-3, prim.size * sizeScale));
  text.attachmentPoint = TOP[prim.anchor];
  maskBehind(text);
  return text;
}
