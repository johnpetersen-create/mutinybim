// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";
import { ROOF_DRAINAGE_SHEET_ID } from "@permitzip/bim-pack-plumbing";

const FT = 304.8;
const at = (xFt: number, yFt: number) => ({ x: Math.round(xFt * FT), y: Math.round(yFt * FT) });

export const ROOF_DRAINAGE_SHOWCASE_SHEET = "sheet-p131";
export const ROOF_DRAINAGE_BLOCK = "calc-p131-roof";
/** The low-slope east roof, its drain RD-1 and the parapet scupper OFS-1 are the building's own. */
export const ROOF_DRAINAGE_ROOF = "roof-east-flat";
const PLAN = "view-p131-plan";
/** An example, and the sheet says so. */
const RAIN_IN_PER_HR = 3;

/** P-131: the east roof's drain and scupper against the roof, live. Only a plan and the sheet are added. */
export function showcaseRoofDrainage(): readonly Command[] {
  return [
    {
      type: "create_view", viewId: PLAN, name: "East roof drainage", viewType: "floor_plan", crop: { min: at(33.2, -1.5), max: at(63.5, 30) },
      props: { level: "Level 2", scale: 96, discipline: "plumbing", hiddenCategories: ["grids", "lighting_fixtures", "electrical_devices", "run_labels"] },
    },
    { type: "create_sheet", sheetId: ROOF_DRAINAGE_SHOWCASE_SHEET, number: "P-131", name: "ROOF DRAINAGE", discipline: "plumbing", group: "Plumbing", sortOrder: 731, titleBlock: "ansi_b_mutinybim" },
    { type: "place_viewport", viewportId: "vp-p131-plan", sheetId: ROOF_DRAINAGE_SHOWCASE_SHEET, viewId: PLAN, center: { x: 96, y: 100 } },
    {
      type: "create_text_note", itemId: "note-p131", ownerId: ROOF_DRAINAGE_SHOWCASE_SHEET, at: { x: 182, y: 150 }, width: 145, textSize: 2.2,
      paragraphs: [
        { runs: [{ text: "THE EAST ROOF'S DRAIN AND SCUPPER, CHECKED AGAINST THE ROOF", bold: true }] },
        { runs: [{ text: "Storm sizing takes the area entered on each drain. This table compares it with the roof as drawn, each time the sheet draws." }] },
        { runs: [{ text: "The roof falls to the middle, but RD-1 is in the corner. Its offset leaves the inlet height uncertain." }] },
        { runs: [{ text: "Check the inlet against the roof surface and move the drain to the low point." }] },
        { runs: [{ text: "The rainfall, 3 in/h, is an example. Use the rate for your site." }] },
        { runs: [{ text: "With every drain blocked, the table gives water depth and weight or explains why they are unknown. Drain capacity, debris and roof strength are not checked." }] },
        { runs: [{ text: "Run the example roof-drainage-review, or call plumbing.reviewRoofDrainage(ctx, spec)." }] },
      ],
    },
    {
      type: "add_field_block", itemId: ROOF_DRAINAGE_BLOCK, sheetId: ROOF_DRAINAGE_SHOWCASE_SHEET, at: { x: 182, y: 20 }, textSize: 1.8,
      block: {
        template: "Roof drainage", subjectId: ROOF_DRAINAGE_ROOF, title: "EAST ROOF: DRAINAGE (LIVE)",
        calc: { template: ROOF_DRAINAGE_SHEET_ID, options: { scuppers: "scup-1", rainfallInPerHr: RAIN_IN_PER_HR } },
      },
    },
  ];
}
