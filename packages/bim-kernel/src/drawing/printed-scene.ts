// SPDX-License-Identifier: Apache-2.0
import { drawingCaps } from "../annotation/drawing-caps";
import { printedPiece } from "../annotation/text-layout";
import type { TextBlock } from "../annotation/text-note";
import type { Primitive, SheetScene } from "./sheet";

/** A primitive with its words in capitals, including a review mark's label. */
export function printedPrimitive(p: Primitive): Primitive {
  if (p.kind === "text") {
    const text = drawingCaps(p.text);
    return text === p.text ? p : { ...p, text };
  }
  if (p.kind === "stroke" && p.markupLabel) return { ...p, markupLabel: { ...p.markupLabel, lines: p.markupLabel.lines.map(drawingCaps) } };
  return p;
}

/** A laid-out note with its words as they print. The layout already measured them that way, so no line moves. */
export function printedTextBlock(block: TextBlock): TextBlock {
  const lines = block.layout.lines.map((line) => ({ ...line, pieces: line.pieces.map(printedPiece) }));
  return { ...block, layout: { ...block.layout, lines } };
}

/**
 * The scene as it prints. Every writer starts here, so the screen, the PDF and
 * the print hash say the same words. The scene itself keeps the words as they
 * were typed, so checks can match them to the model.
 */
export function printedScene(scene: SheetScene): SheetScene {
  if (!scene.printCapitals) return scene;
  return {
    ...scene,
    primitives: scene.primitives.map(printedPrimitive),
    ...(scene.textBlocks ? { textBlocks: scene.textBlocks.map(printedTextBlock) } : {}),
  };
}
