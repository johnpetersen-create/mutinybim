// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";
import { TRIM_STOCK_SHEET_ID } from "@permitzip/bim-pack-architecture";
import { ROOM_TRIM_SIZES } from "./showcase-room-trim";

const FT = 304.8;
const at = (xFt: number, yFt: number) => ({ x: Math.round(xFt * FT), y: Math.round(yFt * FT) });

export const TRIM_STOCK_SHOWCASE_SHEET = "sheet-a1134";
/** The whole office. Its two halves are not listed too, or the trim would count twice. */
export const TRIM_STOCK_ROOM = "sp-219";
export const TRIM_STOCK_BLOCK = "calc-a1134-trim";
const PLAN = "view-a1134-plan";
/** Examples, and the sheet says so. */
const STOCK_FT = [8, 12, 16];
const SAW_MM = 3.175;
const EACH_MM = 25.4;

/** A-1134: office 219's baseboard and crown cut from 8, 12 and 16 ft lengths, live. Only a plan and the sheet are added. */
export function showcaseTrimStock(): readonly Command[] {
  return [
    {
      type: "create_view", viewId: PLAN, name: "Office 219 trim", viewType: "floor_plan", crop: { min: at(211.5, -5.5), max: at(235, 26) },
      props: { level: "Level 1", scale: 48, discipline: "architecture", phaseId: "phase-2-data-center", phaseFilterId: "pf-complete", hiddenCategories: ["grids", "lighting_fixtures", "part_marks"] },
    },
    { type: "create_sheet", sheetId: TRIM_STOCK_SHOWCASE_SHEET, number: "A-1134", name: "TRIM TO BUY AND CUT", discipline: "architecture", group: "Architectural", sortOrder: 1134, titleBlock: "ansi_b_mutinybim" },
    { type: "place_viewport", viewportId: "vp-a1134-plan", sheetId: TRIM_STOCK_SHOWCASE_SHEET, viewId: PLAN, center: { x: 96, y: 126 } },
    {
      type: "create_text_note", itemId: "note-a1134-trim", ownerId: TRIM_STOCK_SHOWCASE_SHEET, at: { x: 182, y: 155 }, width: 145, textSize: 2.2,
      paragraphs: [
        { runs: [{ text: "OFFICE 219'S TRIM, CUT FROM LENGTHS YOU CAN BUY", bold: true }] },
        { runs: [{ text: "The table reads the room, its walls and its openings each time this sheet draws. Widen a door and it changes." }] },
        { runs: [{ text: "Pieces are numbered round the room from where its edges start. One piece runs past walls that stand in one line." }] },
        { runs: [{ text: "The stock lengths, saw cut and the bit added to each piece are examples. Use your supplier's lengths and your own saw." }] },
        { runs: [{ text: "Casing, corner blocks, fixings and spare lengths are not included." }] },
        { runs: [{ text: "Run the example trim-stock, or call cost.trimStock(ctx, spec)." }] },
      ],
    },
    {
      type: "add_field_block", itemId: TRIM_STOCK_BLOCK, sheetId: TRIM_STOCK_SHOWCASE_SHEET, at: { x: 182, y: 20 }, textSize: 1.8,
      block: {
        template: "Trim to buy and cut", subjectId: TRIM_STOCK_ROOM, title: "OFFICE 219: TRIM TO BUY AND CUT (LIVE)",
        calc: {
          template: TRIM_STOCK_SHEET_ID,
          options: {
            baseboardHeightMm: ROOM_TRIM_SIZES.baseboardHeightMm, crownTopMm: ROOM_TRIM_SIZES.crown.topMm, crownHeightMm: ROOM_TRIM_SIZES.crown.heightMm,
            stockMm: STOCK_FT.map((ft) => ft * FT).join(", "), kerfMm: SAW_MM, allowanceMm: EACH_MM, shortestJoinedMm: 4 * FT,
          },
        },
      },
    },
  ];
}
