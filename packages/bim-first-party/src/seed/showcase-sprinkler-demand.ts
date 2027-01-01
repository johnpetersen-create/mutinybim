// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";
import { FIRE_HYDRAULICS_EXAMPLE, FIRE_HYDRAULICS_SHEET_ID, fireHydraulicsSheetOptions, type FireHydraulicsInput } from "@permitzip/bim-pack-plumbing";

const SHEET = "sheet-fp614";
/** The same branch and supply, with H3 covering 180 ft2 instead of 130. */
const WIDER: FireHydraulicsInput = {
  ...FIRE_HYDRAULICS_EXAMPLE,
  branch_heads: FIRE_HYDRAULICS_EXAMPLE.branch_heads.map((h) => (h.id === "H3" ? { ...h, coverage_area_sqft: 180 } : h)),
};

const block = (itemId: string, x: number, title: string, input: FireHydraulicsInput): Command => ({
  type: "add_field_block", itemId, sheetId: SHEET, at: { x, y: 20 }, textSize: 1.5,
  block: { template: "NFPA 13 fire sprinkler hydraulics", title, calc: { template: FIRE_HYDRAULICS_SHEET_ID, options: fireHydraulicsSheetOptions(input) }, graphics: { maxWidthMm: 150 } },
});

/** FP-614: one supply, two answers. The margin is the same, and the branch with a short head fails. Synthetic, and tied to no pipe in the model. */
export function showcaseSprinklerDemand(): readonly Command[] {
  return [
    { type: "create_sheet", sheetId: SHEET, number: "FP-614", name: "SPRINKLER DEMAND CHECK", discipline: "fire_protection", group: "Fire protection", titleBlock: "ansi_b_mutinybim" },
    block("calc-fp614-met", 20, "EQUAL HEAD COVERAGE (LIVE)", FIRE_HYDRAULICS_EXAMPLE),
    block("calc-fp614-short", 176, "LARGER AREA AT H3 (LIVE)", WIDER),
    { type: "create_text_note", itemId: "note-fp614", ownerId: SHEET, at: { x: 20, y: 208 }, width: 306, textSize: 2.2,
      paragraphs: [
        { runs: [{ text: "A GOOD SUPPLY MARGIN DOES NOT PASS A SHORT HEAD", bold: true }] },
        { runs: [{ text: "Both tables have the same supply margin. On the right, H3 covers more floor and gets less water than its design density needs, so the answer is FAIL." }] },
        { runs: [{ text: "Synthetic inputs typed into the block, not read from the model's pipe. Compare with the project's own hydraulic calculation." }] },
      ] },
  ];
}
