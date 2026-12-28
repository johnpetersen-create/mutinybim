// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";
import { LIGHTING_SHEET_CHECK_ID, PHOTOMETRIC_SHEET_RULE_ID } from "@permitzip/bim-pack-electrical";

/**
 * Sheet E-209 (#2389): the lighting sheet check as a live block. Each time
 * the sheet is drawn it draws every sheet that places a plan with normal
 * photometrics (E-203 in the Showcase), with and without each plan's overlay,
 * and reads the photometric summary schedules on the same sheet. Nothing on
 * the sheet is written at seed time: crop the E-203 photometrics plan away
 * from the lit rooms and the block reports it; undo restores the print.
 */

export const LIGHTING_SHEET_CHECK_SHEET = "sheet-e209-lighting-sheet-check";
export const LIGHTING_SHEET_CHECK_BLOCK = "calc-e209-lighting-sheet-check";
export const LIGHTING_SHEET_CHECK_NOTE = "note-e209-lighting-sheet-check";

export function showcaseLightingSheetCheck(): readonly Command[] {
  return [
    { type: "create_sheet", sheetId: LIGHTING_SHEET_CHECK_SHEET, number: "E-209", name: "LIGHTING SHEET CHECK", discipline: "electrical", group: "Electrical", sortOrder: 509.5, titleBlock: "ansi_b_mutinybim" },
    {
      type: "add_field_block", itemId: LIGHTING_SHEET_CHECK_BLOCK, sheetId: LIGHTING_SHEET_CHECK_SHEET, at: { x: 180, y: 18 }, textSize: 1.6,
      block: { template: "Lighting sheet check", title: "LIGHTING SHEETS (LIVE)", calc: { template: LIGHTING_SHEET_CHECK_ID } },
    },
    {
      type: "create_text_note", itemId: LIGHTING_SHEET_CHECK_NOTE, ownerId: LIGHTING_SHEET_CHECK_SHEET, at: { x: 19, y: 20 }, width: 150, textSize: 2.4,
      paragraphs: [
        { runs: [{ text: "SHOWCASE: LIGHTING SHEET CHECK", bold: true }] },
        { runs: [{ text: `The ${PHOTOMETRIC_SHEET_RULE_ID} check looks at a lighting sheet the way it prints. A plan with normal photometrics on must add its grid to the sheet, and the same sheet must place a photometric summary schedule that has rows.` }] },
        { runs: [{ text: "It warns when the overlay draws nothing (the plan's level or crop misses the lit rooms), when no summary schedule is on the sheet, and when the one there has no rows." }] },
        { runs: [{ text: "READ IT ON THE SHEET", bold: true }] },
        { runs: [{ text: "Right: the block draws E-203 each time this sheet is drawn, with and without its overlay, and reads its summary schedule. Crop the E-203 photometrics plan away from the rooms and the block names the plan." }] },
        { runs: [{ text: `Run it: checks.clashes(ctx, { onlyRules: ["${PHOTOMETRIC_SHEET_RULE_ID}"] }) with reads.all gives the same findings. The lighting-sheet-check example runs it. The Coordination panel lists them with the other checks.` }] },
        { runs: [{ text: "Left to other checks: lighting levels (photometrics-normal-illuminance), viewports off the paper or overlapping (viewport-off-sheet). A drawing check, not a lighting code check." }] },
      ],
    },
  ];
}
