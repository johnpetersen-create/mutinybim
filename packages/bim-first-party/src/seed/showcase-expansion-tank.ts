// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";
import { EXPANSION_TANK_SHEET_ID } from "@permitzip/bim-pack-plumbing";

const FT = 304.8;
const at = (xFt: number, yFt: number) => ({ x: Math.round(xFt * FT), y: Math.round(yFt * FT) });

export const EXPANSION_TANK_SHOWCASE_SHEET = "sheet-p132";
/** ET-1, heater WH-1 and the pipe between them are the building's own. */
export const EXPANSION_TANK_SHOWCASE_TANK = "et-1";
const PLAN = "view-p132-plan";

/** P-132: the building's expansion tank against its water heater, live. Only a plan and the sheet are added. */
export function showcaseExpansionTank(): readonly Command[] {
  return [
    {
      type: "create_view", viewId: PLAN, name: "Water heater and expansion tank", viewType: "floor_plan", crop: { min: at(8, 12.5), max: at(18, 22) },
      props: { level: "Level 1", scale: 24, discipline: "plumbing", hiddenCategories: ["grids", "lighting_fixtures", "electrical_devices", "run_labels"] },
    },
    { type: "create_sheet", sheetId: EXPANSION_TANK_SHOWCASE_SHEET, number: "P-132", name: "EXPANSION TANK", discipline: "plumbing", group: "Plumbing", sortOrder: 732, titleBlock: "ansi_b_mutinybim" },
    { type: "place_viewport", viewportId: "vp-p132-plan", sheetId: EXPANSION_TANK_SHOWCASE_SHEET, viewId: PLAN, center: { x: 96, y: 100 } },
    {
      type: "create_text_note", itemId: "note-p132", ownerId: EXPANSION_TANK_SHOWCASE_SHEET, at: { x: 182, y: 165 }, width: 145, textSize: 2.2,
      paragraphs: [
        { runs: [{ text: "THE EXPANSION TANK, CHECKED AGAINST THE WATER HEATER", bold: true }] },
        { runs: [{ text: "The table follows the pipe from ET-1 to WH-1 and adds up the water that heats: the heater and the hot and return pipe drawn from it." }] },
        { runs: [{ text: "ET-1 uses the factory charge. Verify cold static pressure at the tank before matching the charge with the tank empty." }] },
        { runs: [{ text: "50 and 140 °F (10 and 60 °C) and 125 psi (862 kPa) are examples. Use your own." }] },
        { runs: [{ text: "The tank's ratings and the relief valve are not checked." }] },
        { runs: [{ text: "Run the example expansion-tank-review, or call plumbing.reviewExpansionTank(ctx, spec)." }] },
      ],
    },
    {
      type: "add_field_block", itemId: "calc-p132-tank", sheetId: EXPANSION_TANK_SHOWCASE_SHEET, at: { x: 182, y: 20 }, textSize: 1.8,
      block: {
        template: "Expansion tank", subjectId: EXPANSION_TANK_SHOWCASE_TANK, title: "ET-1: EXPANSION TANK (LIVE)",
        calc: { template: EXPANSION_TANK_SHEET_ID, options: { coldF: 50, hotF: 140, maxPressurePsi: 125 } },
      },
    },
  ];
}
