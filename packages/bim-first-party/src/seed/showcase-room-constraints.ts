// SPDX-License-Identifier: Apache-2.0
import { builtinFormTemplate, polygonBounds, spaceOutlines, type Command, type ModelState } from "@permitzip/bim-kernel";
import { ROOM_CONSTRAINTS_FORM_KIND } from "@permitzip/bim-pack-architecture";

export const ROOM_CONSTRAINTS_SHEET = "sheet-a1130-room-constraints";
export const ROOM_CONSTRAINTS_PLAN = "view-a1130-room-constraints-plan";
export const ROOM_CONSTRAINTS_TABLE = "view-a1130-room-constraints";
/** The room read: Level 1's design studio, with its doors, storefront windows, columns, tables and wall base. */
export const ROOM_CONSTRAINTS_SPACE = "sp-104";

/**
 * A-1130 (#2289): what an assistant reads before it suggests a layout for the design studio. The plan and the table
 * are both drawn from the model each time the sheet prints: move a table into a door's swing and the table names it.
 * A script gets the same read from `building.roomConstraints` (example assistant-desk-layout).
 */
export function showcaseRoomConstraintsSheet(model: ModelState): Command[] {
  const space = model.elements[ROOM_CONSTRAINTS_SPACE];
  if (space?.kind !== "space") return [];
  const bounds = polygonBounds(spaceOutlines(model.elements, space).flat());
  if (!bounds) return [];
  const SHEET = ROOM_CONSTRAINTS_SHEET;
  return [
    {
      type: "create_view", viewId: ROOM_CONSTRAINTS_PLAN, name: "104 Design studio - layout constraints", viewType: "floor_plan",
      crop: { min: { x: bounds.min.x - 900, y: bounds.min.y - 900 }, max: { x: bounds.max.x + 900, y: bounds.max.y + 900 } },
      props: { level: "Level 1", discipline: "architecture", scale: 128, showReferenceDisciplines: [], hiddenCategories: ["grids", "run_labels", "part_marks"], showClearanceLabels: false },
    },
    {
      type: "create_view", viewId: ROOM_CONSTRAINTS_TABLE, name: "104 Design studio - room constraints", viewType: "schedule",
      props: { discipline: "architecture", formSchedule: { kind: ROOM_CONSTRAINTS_FORM_KIND, elementId: ROOM_CONSTRAINTS_SPACE, template: builtinFormTemplate(ROOM_CONSTRAINTS_FORM_KIND), textSizeMm: 1.8 } },
    },
    { type: "create_sheet", sheetId: SHEET, number: "A-1130", name: "ROOM CONSTRAINTS", discipline: "architecture", group: "Architectural", sortOrder: 1130, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: "note-a1130-room-constraints", ownerId: SHEET, at: { x: 19, y: 21 }, width: 300, textSize: 2.2,
      paragraphs: [
        { runs: [{ text: "ROOM CONSTRAINTS FOR A LAYOUT: WHAT AN ASSISTANT READS BEFORE IT SUGGESTS FURNITURE FOR 104 DESIGN STUDIO.", bold: true }] },
        { runs: [{ text: "One read of the room: its doors with the swing the plan draws and a clear path in from each, its windows, what stands on its floor between 50 mm and 2 m, and the zones new furniture keeps out of (door swings into the room, door clear paths, placed parts' clearances), each with what stands in it now. A zone lists what stands in it; it does not judge it." }] },
        { runs: [{ text: "An assistant writes the layout as a script that reads this, places round it and checks its own result (a wheelchair-wide route from every seat to a door, nothing new in a keep-clear zone) before a person approves it: building.roomConstraints, example assistant-desk-layout. Layout check only, not a code determination." }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-a1130-plan", sheetId: SHEET, viewId: ROOM_CONSTRAINTS_PLAN, center: { x: 75, y: 192 } },
    { type: "place_viewport", viewportId: "vp-a1130-table", sheetId: SHEET, viewId: ROOM_CONSTRAINTS_TABLE, center: { x: 176, y: 97 }, title: "none" },
  ];
}
