// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";
import { ROOM_LAYOUT_SHEET_ID } from "@permitzip/bim-pack-architecture";

export const ROOM_LAYOUT_SHOWCASE_SHEET = "sheet-a1154";
const PLAN = "view-a1154-plan";
/** The design studio's furniture is placed from the part library, so each piece is named. */
export const ROOM_LAYOUT_OPTIONS = {
  spaceId: "sp-104",
  also: "tbl-studio-1, tbl-studio-2, tbl-studio-3, tbl-studio-4, sofa-studio-l1, chair-studio-l1, coffee-studio-l1, tree-studio-l1",
};

export function showcaseRoomLayout(): readonly Command[] {
  return [
    {
      type: "create_view", viewId: PLAN, name: "104 Design studio - layout check", viewType: "floor_plan", crop: { min: { x: 9900, y: -500 }, max: { x: 17_800, y: 9200 } },
      props: { level: "Level 1", discipline: "architecture", scale: 64, showReferenceDisciplines: [], hiddenCategories: ["grids", "run_labels", "part_marks", "electrical_devices", "electrical_equipment", "lighting_fixtures", "air_terminal", "explicit_tags"], showClearanceLabels: false },
    },
    { type: "create_sheet", sheetId: ROOM_LAYOUT_SHOWCASE_SHEET, number: "A-1154", name: "ROOM LAYOUT CHECK", discipline: "architecture", group: "Architectural", sortOrder: 1154, titleBlock: "ansi_b_mutinybim" },
    { type: "place_viewport", viewportId: "vp-a1154-plan", sheetId: ROOM_LAYOUT_SHOWCASE_SHEET, viewId: PLAN, center: { x: 95, y: 110 }, scale: 64 },
    {
      type: "create_text_note", itemId: "note-a1154", ownerId: ROOM_LAYOUT_SHOWCASE_SHEET, at: { x: 182, y: 185 }, width: 150, textSize: 2.2,
      paragraphs: [
        { runs: [{ text: "DOES THE FURNITURE FIT?", bold: true }] },
        { runs: [{ text: "Each piece is checked against the room's outline, what stands at the same height, door swings and paths, and the clear zones of placed parts. The table is worked out again each time this sheet draws." }] },
        { runs: [{ text: "One worktable stands in the clear path from door D106. The lounge pieces stand in each other's access zones, as a sofa and its coffee table do. A person decides which of these matter." }] },
        { runs: [{ text: "The depth of a door path is a layout default. No code is applied. Try pieces before placing them with building.checkLayout(ctx, spec), example room-layout." }] },
      ],
    },
    {
      type: "add_field_block", itemId: "calc-a1154", sheetId: ROOM_LAYOUT_SHOWCASE_SHEET, at: { x: 182, y: 20 }, textSize: 1.8,
      block: { template: "Room layout", title: "ROOM LAYOUT (LIVE)", calc: { template: ROOM_LAYOUT_SHEET_ID, options: ROOM_LAYOUT_OPTIONS } },
    },
  ] as readonly Command[];
}
