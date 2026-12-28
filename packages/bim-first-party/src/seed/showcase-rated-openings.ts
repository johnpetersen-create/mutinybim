// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";
import { RATED_OPENINGS_SHEET_ID } from "@permitzip/bim-pack-architecture";

/** A-1136: the doors in Level 1's 2-hour block walls, read from the building. The ratings asked for are made up, and the sheet says so. */
const FT = 304.8;
const at = (x: number, y: number) => ({ x: Math.round(x * FT), y: Math.round(y * FT) });

export const RATED_OPENINGS_SHOWCASE_SHEET = "sheet-a1136-rated";
export const RATED_OPENINGS_SHOWCASE_OPTIONS = { source: "Example ratings only", rows: "1 hr/45 min/45 min; 2 hr/90 min/not allowed", maxWidthPercent: 50 } as const;
const PLAN = "view-a1136-plan";

export function showcaseRatedOpenings(): readonly Command[] {
  return [
    {
      type: "create_view", viewId: PLAN, name: "Core wall doors", viewType: "floor_plan", crop: { min: at(9, -1.5), max: at(33, 29.5) },
      props: { level: "Level 1", scale: 64, discipline: "architecture", hiddenCategories: ["grids", "equipment", "electrical_devices", "electrical_equipment", "lighting_fixtures", "air_terminal"] },
    },
    { type: "create_sheet", sheetId: RATED_OPENINGS_SHOWCASE_SHEET, number: "A-1136", name: "OPENINGS IN RATED WALLS", discipline: "architecture", group: "Architectural", sortOrder: 1136, titleBlock: "ansi_b_mutinybim" },
    { type: "place_viewport", viewportId: "vp-a1136-plan", sheetId: RATED_OPENINGS_SHOWCASE_SHEET, viewId: PLAN, center: { x: 98, y: 102 } },
    {
      type: "create_text_note", itemId: "note-a1136", ownerId: RATED_OPENINGS_SHOWCASE_SHEET, at: { x: 182, y: 212 }, width: 145, textSize: 2.2,
      paragraphs: [
        { runs: [{ text: "EVERY OPENING IN A RATED WALL, CHECKED", bold: true }] },
        { runs: [{ text: "The table finds Level 1's fire-rated walls and holds each door and window in them to a rating. No door in a 2-hour wall has one written yet. The plan shows two of them, D102 and D103." }] },
        { runs: [{ text: "The ratings asked for are made up. Yours are in the building code you use." }] },
        { runs: [{ text: "Run the example rated-openings, or call building.ratedOpenings(ctx, spec)." }] },
      ],
    },
    {
      type: "add_field_block", itemId: "calc-a1136-rated", sheetId: RATED_OPENINGS_SHOWCASE_SHEET, at: { x: 182, y: 20 }, textSize: 1.8,
      block: {
        template: "Openings in rated walls", subjectId: "L1", title: "LEVEL 1: OPENINGS IN RATED WALLS (LIVE)",
        calc: { template: RATED_OPENINGS_SHEET_ID, options: RATED_OPENINGS_SHOWCASE_OPTIONS },
      },
    },
  ];
}
