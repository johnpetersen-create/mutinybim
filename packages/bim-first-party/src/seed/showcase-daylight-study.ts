// SPDX-License-Identifier: Apache-2.0
import { builtinFormTemplate, type Command } from "@permitzip/bim-kernel";

export const DAYLIGHT_STUDY_SHOWCASE_SHEET = "sheet-a1125-daylight-study";
export const DAYLIGHT_STUDY_SHOWCASE_VIEW = "view-a1125-daylight-study";
export const DAYLIGHT_STUDY_SHOWCASE_PLAN = "view-a1125-daylight-plan";
const FT = 304.8;

/** A-1125 (#2292): Level 1's rooms in a live daylight study, the rooms it can't study listed with why. */
export function showcaseDaylightStudySheet(): Command[] {
  const kind = "electrical.daylight_study";
  const SHEET = DAYLIGHT_STUDY_SHOWCASE_SHEET;
  return [
    {
      type: "create_view", viewId: DAYLIGHT_STUDY_SHOWCASE_VIEW, name: "Daylight study: Level 1", viewType: "schedule",
      props: { discipline: "architecture", formSchedule: { kind, elementId: "L1", template: builtinFormTemplate(kind), textSizeMm: 1.7 } },
    },
    {
      // The main building's Level 1, where the studied rooms' windows are.
      type: "create_view", viewId: DAYLIGHT_STUDY_SHOWCASE_PLAN, name: "Level 1, main building", viewType: "floor_plan",
      crop: { min: { x: -11 * FT, y: -11 * FT }, max: { x: 67 * FT, y: 39 * FT } },
      // Keep the room names legible at 1:192. The legacy stair-room tag
      // sits over reception. The stair geometry and its study row remain.
      props: { level: "Level 1", discipline: "architecture", scale: 192, viewTemplateId: "vt-arch-plan",
        hiddenCategories: ["opening_tags", "dimensions", "grids", "part_marks"], hiddenElementIds: ["rm-stair-1", "grid-4"] },
    },
    { type: "create_sheet", sheetId: SHEET, number: "A-1125", name: "DAYLIGHT STUDY", discipline: "architecture", group: "Architectural", sortOrder: 1125, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: "note-a1125-daylight-study", ownerId: SHEET, at: { x: 19, y: 21 }, width: 310, textSize: 2.5,
      paragraphs: [
        { runs: [{ text: "SHOWCASE: LEVEL 1 DAYLIGHT STUDY, ROOM BY ROOM", bold: true }] },
        { runs: [{ text: "Each room on Level 1 under a CIE overcast sky with electric light off: mean and minimum daylight factor and mean illuminance on a 30 in. workplane, 2 ft grid, through the windows, glazed walls and roof lights that open into it. Rooms it can't study are listed with why: no glazing, open to the sky, no workplane." }] },
        { runs: [{ text: "Read from the model every time the sheet is drawn: add, move or delete a window and the rows change. Metric models print m² and lx. No rating threshold is built in. A study, not a certification." }] },
        { runs: [{ text: "Run it: building.daylight(ctx, { level: \"Level 1\", threshold: { daylightFactor: 0.02 } }) gives the same rooms as measures, and a sunny sky placed from the site at a date and time (the daylight-study example)." }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-a1125-daylight-study", sheetId: SHEET, viewId: DAYLIGHT_STUDY_SHOWCASE_VIEW, center: { x: 112, y: 160 }, title: "none" },
    { type: "place_viewport", viewportId: "vp-a1125-daylight-plan", sheetId: SHEET, viewId: DAYLIGHT_STUDY_SHOWCASE_PLAN, center: { x: 278, y: 150 }, northArrowOffsetMm: { x: -24, y: 0 } },
  ];
}
