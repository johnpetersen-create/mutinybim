// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";
import { APPLIANCE_VENT_SHEET_ID } from "@permitzip/bim-pack-plumbing";

const FT = 304.8;
const at = (xFt: number, yFt: number) => ({ x: Math.round(xFt * FT), y: Math.round(yFt * FT) });

export const APPLIANCE_VENT_SHOWCASE_SHEET = "sheet-p133";
/** WH-2, its flue and its air intake are the building's own. */
export const APPLIANCE_VENT_SHOWCASE_HEATER = "wh-2";
const PLAN = "view-p133-plan";
/** Made up for the demo. The real ones come from the heater's instructions. */
export const APPLIANCE_VENT_SHOWCASE_LIMITS = { source: "The example rule", maxLengthFt: 40, diameterIn: 3, elbow90Ft: 5, minRiseInPerFt: 0.25, minSeparationFt: 1 } as const;

/** P-133: the building's tankless heater vent, measured live. Only a plan and the sheet are added. */
export function showcaseApplianceVent(): readonly Command[] {
  return [
    {
      type: "create_view", viewId: PLAN, name: "Tankless heater vent", viewType: "floor_plan", crop: { min: at(-2.5, 13), max: at(10, 23) },
      props: { level: "Level 1", scale: 24, discipline: "mechanical", hiddenCategories: ["grids", "lighting_fixtures", "electrical_devices", "run_labels"] },
    },
    { type: "create_sheet", sheetId: APPLIANCE_VENT_SHOWCASE_SHEET, number: "P-133", name: "APPLIANCE VENT", discipline: "plumbing", group: "Plumbing", sortOrder: 733, titleBlock: "ansi_b_mutinybim" },
    { type: "place_viewport", viewportId: "vp-p133-plan", sheetId: APPLIANCE_VENT_SHOWCASE_SHEET, viewId: PLAN, center: { x: 100, y: 100 } },
    {
      type: "create_text_note", itemId: "note-p133", ownerId: APPLIANCE_VENT_SHOWCASE_SHEET, at: { x: 182, y: 185 }, width: 145, textSize: 2.2,
      paragraphs: [
        { runs: [{ text: "ONE HEATER'S VENT, MEASURED FROM THE MODEL", bold: true }] },
        { runs: [{ text: "The table follows WH-2's exhaust and combustion air from its collars to the west wall. Straight duct is measured between elbows, and each elbow counts for a length." }] },
        { runs: [{ text: "The limits are made up. Yours are in the heater's instructions." }] },
        { runs: [{ text: "Run the example appliance-vent-review, or call plumbing.reviewApplianceVent(ctx, spec)." }] },
      ],
    },
    {
      type: "add_field_block", itemId: "calc-p133-vent", sheetId: APPLIANCE_VENT_SHOWCASE_SHEET, at: { x: 182, y: 20 }, textSize: 1.8,
      block: {
        template: "Appliance vent", subjectId: APPLIANCE_VENT_SHOWCASE_HEATER, title: "WH-2: VENT (LIVE)",
        calc: { template: APPLIANCE_VENT_SHEET_ID, options: APPLIANCE_VENT_SHOWCASE_LIMITS },
      },
    },
  ];
}
