// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";
import { HOT_WATER_LOOP_SHEET_ID } from "@permitzip/bim-pack-plumbing";

const FT = 304.8;
const at = (xFt: number, yFt: number) => ({ x: Math.round(xFt * FT), y: Math.round(yFt * FT) });

export const HOT_WATER_LOOP_SHOWCASE_SHEET = "sheet-p134";
/** WH-1, its return and pump RP-1 are the building's own. */
export const HOT_WATER_LOOP_SHOWCASE_HEATER = "wh-1";
/** Made up for the demo. */
export const HOT_WATER_LOOP_SHOWCASE_LIMIT = { source: "Example limit only", maxLengthFt: 10 } as const;
const PLAN = "view-p134-plan";

/** P-134: the building's hot water return, followed live. Only a plan and the sheet are added. */
export function showcaseHotWaterLoop(): readonly Command[] {
  return [
    {
      type: "create_view", viewId: PLAN, name: "Hot water return", viewType: "floor_plan", crop: { min: at(9.5, 13), max: at(22, 23) },
      props: { level: "Level 1", scale: 24, discipline: "plumbing", hiddenCategories: ["grids", "lighting_fixtures", "electrical_devices", "run_labels"] },
    },
    { type: "create_sheet", sheetId: HOT_WATER_LOOP_SHOWCASE_SHEET, number: "P-134", name: "HOT WATER LOOP", discipline: "plumbing", group: "Plumbing", sortOrder: 734, titleBlock: "ansi_b_mutinybim" },
    { type: "place_viewport", viewportId: "vp-p134-plan", sheetId: HOT_WATER_LOOP_SHOWCASE_SHEET, viewId: PLAN, center: { x: 100, y: 100 } },
    {
      type: "create_text_note", itemId: "note-p134", ownerId: HOT_WATER_LOOP_SHOWCASE_SHEET, at: { x: 182, y: 185 }, width: 145, textSize: 2.2,
      paragraphs: [
        { runs: [{ text: "THE HOT WATER RETURN, FOLLOWED THROUGH THE PIPE", bold: true }] },
        { runs: [{ text: "The table follows WH-1's hot pipe to every outlet and its return back through RP-1. The length to each outlet is counted from the nearest water that keeps moving." }] },
        { runs: [{ text: "The limit is made up. Yours is in the plumbing or energy code you use, or set by the owner." }] },
        { runs: [{ text: "Run the example hot-water-loop-review, or call plumbing.reviewHotWaterLoop(ctx, spec)." }] },
      ],
    },
    {
      type: "add_field_block", itemId: "calc-p134-loop", sheetId: HOT_WATER_LOOP_SHOWCASE_SHEET, at: { x: 182, y: 20 }, textSize: 1.8,
      block: {
        template: "Hot water loop", subjectId: HOT_WATER_LOOP_SHOWCASE_HEATER, title: "WH-1: HOT WATER LOOP (LIVE)",
        calc: { template: HOT_WATER_LOOP_SHEET_ID, options: HOT_WATER_LOOP_SHOWCASE_LIMIT },
      },
    },
  ];
}
