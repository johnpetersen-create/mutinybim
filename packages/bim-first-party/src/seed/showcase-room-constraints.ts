// SPDX-License-Identifier: Apache-2.0
import { builtinFormTemplate, polygonBounds, spaceOutlines, type Command, type ModelState } from "@permitzip/bim-kernel";
import { ROOM_CONSTRAINTS_FORM_KIND } from "@permitzip/bim-pack-architecture";

export const ROOM_CONSTRAINTS_SHEET = "sheet-a1130-room-constraints";
export const ROOM_CONSTRAINTS_PLAN = "view-a1130-room-constraints-plan";
export const ROOM_CONSTRAINTS_TABLE = "view-a1130-room-constraints";
/** The office read: Level 1's design studio, with its doors, storefront windows, columns, tables and wall base. */
export const ROOM_CONSTRAINTS_SPACE = "sp-104";
export const ROOM_CONSTRAINTS_WASHROOM_PLAN = "view-a1130-washroom-plan";
export const ROOM_CONSTRAINTS_WASHROOM_TABLE = "view-a1130-washroom-constraints";
/** The washroom read: Level 1's restroom, with its door, high windows, fixtures, vanity and clear floor zones. */
export const ROOM_CONSTRAINTS_WASHROOM_SPACE = "sp-102";

/**
 * A-1130 (#2289): what an assistant reads before it suggests a layout for 104 Design Studio or 102 Restroom.
 * Both plans and both tables are drawn live from the model each time the sheet prints: move a table or fixture
 * into a door's swing and the table names it. Scripts get the same read from `building.roomConstraints`
 * (examples `assistant-desk-layout`, `assistant-washroom-layout`, `assistant-plant-room-layout`,
 * `assistant-layout-compare`).
 */
export function showcaseRoomConstraintsSheet(model: ModelState): Command[] {
  const space = model.elements[ROOM_CONSTRAINTS_SPACE];
  if (space?.kind !== "space") return [];
  const bounds = polygonBounds(spaceOutlines(model.elements, space).flat());
  if (!bounds) return [];
  const washroom = model.elements[ROOM_CONSTRAINTS_WASHROOM_SPACE];
  const washBounds = washroom?.kind === "space" ? polygonBounds(spaceOutlines(model.elements, washroom).flat()) : null;
  const SHEET = ROOM_CONSTRAINTS_SHEET;
  const commands: Command[] = [
    {
      type: "create_view", viewId: ROOM_CONSTRAINTS_PLAN, name: "104 Design studio - layout constraints", viewType: "floor_plan",
      crop: { min: { x: bounds.min.x - 450, y: bounds.min.y - 450 }, max: { x: bounds.max.x + 450, y: bounds.max.y + 450 } },
      props: { level: "Level 1", discipline: "architecture", scale: 128, showReferenceDisciplines: [], hiddenCategories: ["grids", "run_labels", "part_marks"], showClearanceLabels: false },
    },
    {
      type: "create_view", viewId: ROOM_CONSTRAINTS_TABLE, name: "104 Design studio - room constraints", viewType: "schedule",
      props: { discipline: "architecture", formSchedule: { kind: ROOM_CONSTRAINTS_FORM_KIND, elementId: ROOM_CONSTRAINTS_SPACE, template: builtinFormTemplate(ROOM_CONSTRAINTS_FORM_KIND), textSizeMm: 1.5 } },
    },
    { type: "create_sheet", sheetId: SHEET, number: "A-1130", name: "ROOM CONSTRAINTS", discipline: "architecture", group: "Architectural", sortOrder: 1130, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: "note-a1130-room-constraints", ownerId: SHEET, at: { x: 19, y: 16 }, width: 312, textSize: 1.85,
      paragraphs: [
        { runs: [{ text: "ROOM CONSTRAINTS FOR A LAYOUT: WHAT AN ASSISTANT READS FOR 104 DESIGN STUDIO AND 102 RESTROOM.", bold: true }] },
        { runs: [{ text: "One live read per room: doors with leaf swings and clear paths, windows, floor obstructions (50 mm to 2 m), and keep-clear zones (door swings, door clear paths, placed part clearances) with what stands in each now. Zones report what stands in them; they do not judge compliance." }] },
        { runs: [{ text: "Assistant scripts read building.roomConstraints, place round it, and run post-layout checks (building.roomConstraints, building.pathOfTravel, checks.doorClearance, checks.clashes, documents.technicalRoomFit) before approval: examples assistant-desk-layout, assistant-washroom-layout, assistant-plant-room-layout, assistant-layout-compare." }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-a1130-table", sheetId: SHEET, viewId: ROOM_CONSTRAINTS_TABLE, center: { x: 176, y: 73 }, title: "none" },
    { type: "place_viewport", viewportId: "vp-a1130-plan", sheetId: SHEET, viewId: ROOM_CONSTRAINTS_PLAN, center: { x: 82, y: 206 } },
    { type: "set_viewport_north_arrow", viewportId: "vp-a1130-plan", offsetMm: { x: -23, y: -32 } },
  ];
  if (washBounds) {
    commands.push(
      {
        type: "create_view", viewId: ROOM_CONSTRAINTS_WASHROOM_PLAN, name: "102 Restroom - layout constraints", viewType: "floor_plan",
        crop: { min: { x: washBounds.min.x - 450, y: washBounds.min.y - 450 }, max: { x: washBounds.max.x + 450, y: washBounds.max.y + 450 } },
        props: { level: "Level 1", discipline: "architecture", scale: 96, showReferenceDisciplines: ["plumbing_gas"], hiddenCategories: ["grids", "run_labels", "part_marks"], showClearanceLabels: false },
      },
      {
        type: "create_view", viewId: ROOM_CONSTRAINTS_WASHROOM_TABLE, name: "102 Restroom - room constraints", viewType: "schedule",
        props: { discipline: "architecture", formSchedule: { kind: ROOM_CONSTRAINTS_FORM_KIND, elementId: ROOM_CONSTRAINTS_WASHROOM_SPACE, template: builtinFormTemplate(ROOM_CONSTRAINTS_FORM_KIND), textSizeMm: 1.5 } },
      },
      { type: "place_viewport", viewportId: "vp-a1130-washroom-table", sheetId: SHEET, viewId: ROOM_CONSTRAINTS_WASHROOM_TABLE, center: { x: 176, y: 139 }, title: "none" },
      { type: "place_viewport", viewportId: "vp-a1130-washroom-plan", sheetId: SHEET, viewId: ROOM_CONSTRAINTS_WASHROOM_PLAN, center: { x: 235, y: 206 } },
      { type: "set_viewport_north_arrow", viewportId: "vp-a1130-washroom-plan", show: false },
    );
  }
  return commands;
}
