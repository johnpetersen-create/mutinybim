// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";

/** Explicitly request table layout. Ordinary notes can contain the same separators. */
export function showcaseTable(sheetId: string, itemId: string, textSize: number, x: number, y: number, maxWidthMm: number, title: string, lines: readonly string[]): Command {
  return {
    type: "add_field_block",
    sheetId,
    itemId,
    at: { x, y },
    textSize,
    block: { title, graphics: { maxWidthMm }, template: lines.join("\n") },
  };
}
