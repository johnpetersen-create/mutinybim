// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";
import { ROOM_FINISHES_SHEET_ID } from "@permitzip/bim-pack-architecture";

/** A-1137: the finishes of six of the building's own rooms, read from what is drawn. It leaves what is missing as it is and lists it. */
const FT = 304.8;
const at = (x: number, y: number) => ({ x: Math.round(x * FT), y: Math.round(y * FT) });

export const FINISH_SCHEDULE_SHOWCASE_SHEET = "sheet-a1137-finishes";
export const FINISH_SCHEDULE_SHOWCASE_OPTIONS = { rooms: "101, 102, 103, 104, 219A, 219B" } as const;
const PLAN = "view-a1137-plan";

export function showcaseFinishSchedule(): readonly Command[] {
  return [
    {
      type: "create_view", viewId: PLAN, name: "Office 219 and its two halves", viewType: "floor_plan", crop: { min: at(208, -7), max: at(236, 27) },
      props: { level: "Level 1", scale: 64, discipline: "architecture", phaseId: "phase-2-data-center", phaseFilterId: "pf-complete", hiddenCategories: ["grids", "lighting_fixtures", "part_marks"] },
    },
    { type: "create_sheet", sheetId: FINISH_SCHEDULE_SHOWCASE_SHEET, number: "A-1137", name: "ROOM FINISH SCHEDULE", discipline: "architecture", group: "Architectural", sortOrder: 1137, titleBlock: "ansi_b_mutinybim" },
    { type: "place_viewport", viewportId: "vp-a1137-plan", sheetId: FINISH_SCHEDULE_SHOWCASE_SHEET, viewId: PLAN, center: { x: 98, y: 106 } },
    {
      type: "create_text_note", itemId: "note-a1137", ownerId: FINISH_SCHEDULE_SHOWCASE_SHEET, at: { x: 182, y: 205 }, width: 145, textSize: 2.2,
      paragraphs: [
        { runs: [{ text: "A FINISH SCHEDULE NOBODY TYPED", bold: true }] },
        { runs: [{ text: "Each row is read from the floor, walls and ceiling drawn in that room. Rooms 219A and 219B were found from their walls, so their wall finishes are listed too." }] },
        { runs: [{ text: "What the model doesn't say is listed under the table and left as it is." }] },
        { runs: [{ text: "Run the example room-finish-schedule, or call building.roomFinishSchedule(ctx, spec)." }] },
      ],
    },
    {
      type: "add_field_block", itemId: "calc-a1137-finishes", sheetId: FINISH_SCHEDULE_SHOWCASE_SHEET, at: { x: 182, y: 20 }, textSize: 1.8,
      block: {
        template: "Room finishes", subjectId: "L1", title: "LEVEL 1 ROOM FINISHES (LIVE)",
        calc: { template: ROOM_FINISHES_SHEET_ID, options: FINISH_SCHEDULE_SHOWCASE_OPTIONS },
      },
    },
  ];
}
