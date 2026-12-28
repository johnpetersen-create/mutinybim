// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";
import { COMBUSTION_AIR_SHEET_ID } from "@permitzip/bim-pack-plumbing";

/** P-135: the air room 101 gives its gas water heater, read from the building. The ratio is made up, and the sheet says so. */
const FT = 304.8;
const at = (x: number, y: number) => ({ x: Math.round(x * FT), y: Math.round(y * FT) });

export const COMBUSTION_AIR_SHOWCASE_SHEET = "sheet-p135";
export const COMBUSTION_AIR_SHOWCASE_SPACE = "sp-101";
export const COMBUSTION_AIR_SHOWCASE_HEATER = "wh-2";
export const COMBUSTION_AIR_SHOWCASE_OPTIONS = { source: "Example ratio only", roomFt3PerMbh: 20 } as const;
const PLAN = "view-p135-plan";

export function showcaseCombustionAir(): readonly Command[] {
  return [
    {
      type: "create_view", viewId: PLAN, name: "Room 101 combustion air", viewType: "floor_plan", crop: { min: at(-1.5, 11), max: at(18, 24) },
      props: { level: "Level 1", scale: 48, discipline: "mechanical", hiddenCategories: ["grids", "lighting_fixtures", "electrical_devices", "run_labels"] },
    },
    { type: "create_sheet", sheetId: COMBUSTION_AIR_SHOWCASE_SHEET, number: "P-135", name: "COMBUSTION AIR", discipline: "plumbing", group: "Plumbing", sortOrder: 735, titleBlock: "ansi_b_mutinybim" },
    { type: "place_viewport", viewportId: "vp-p135-plan", sheetId: COMBUSTION_AIR_SHOWCASE_SHEET, viewId: PLAN, center: { x: 98, y: 100 } },
    {
      type: "create_text_note", itemId: "note-p135", ownerId: COMBUSTION_AIR_SHOWCASE_SHEET, at: { x: 182, y: 150 }, width: 145, textSize: 2.2,
      paragraphs: [
        { runs: [{ text: "AIR FOR A GAS HEATER TO BURN", bold: true }] },
        { runs: [{ text: "WH-2 takes its air through its own pipe, so it needs none from the room. Take that pipe off and the table counts it: the room is then too small." }] },
        { runs: [{ text: "The ratio is made up. Yours is in the fuel gas code you use." }] },
        { runs: [{ text: "The example combustion-air-review shows a heater that burns the room's air, with two louvers. Or call plumbing.reviewCombustionAir(ctx, spec)." }] },
      ],
    },
    {
      type: "add_field_block", itemId: "calc-p135-air", sheetId: COMBUSTION_AIR_SHOWCASE_SHEET, at: { x: 182, y: 20 }, textSize: 1.8,
      block: {
        template: "Combustion air", subjectId: COMBUSTION_AIR_SHOWCASE_SPACE, title: "ROOM 101: COMBUSTION AIR (LIVE)",
        calc: { template: COMBUSTION_AIR_SHEET_ID, options: COMBUSTION_AIR_SHOWCASE_OPTIONS },
      },
    },
  ];
}
