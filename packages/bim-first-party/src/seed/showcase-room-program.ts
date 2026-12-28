// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";

export const ROOM_PROGRAM_SHOWCASE_SHEET = "sheet-a1165-room-program";
const PLAN = "view-a1165-room-program";

/** The pairs sheet A-1165 checks on the Level 1 rooms. The brief is made up. */
export const ROOM_PROGRAM_SHOWCASE_PAIRS = [
  { a: "sp-103", b: "sp-104", relation: "required" },
  { a: "sp-101", b: "sp-102", relation: "required" },
  { a: "sp-104", b: "sp-105", relation: "preferred" },
  { a: "sp-101", b: "sp-103", relation: "prohibited" },
] as const;

/** The made-up brief A-1165 compares the same rooms with, per space use, area per room in m². */
export const ROOM_PROGRAM_SHOWCASE_BRIEF = {
  name: "Level 1 brief (made up)",
  targets: [
    { useId: "office_space", requiredCount: 3, m2: 40 },
    { useId: "toilet_public", requiredCount: 2, m2: 12 },
    { useId: "storage", requiredCount: 1, m2: 30 },
  ],
  spaceIds: ["sp-101", "sp-102", "sp-103", "sp-104", "sp-105"],
} as const;

/**
 * A-1165: the Level 1 rooms of Building A checked against a made-up brief, for which rooms connect
 * (building.spaceAdjacency) and for counts and areas (building.roomProgramComparison). The note states
 * what both reads return on this model; showcase-room-program-a1165.test.ts runs them and holds the note to it.
 */
export function showcaseRoomProgramSheet(): readonly Command[] {
  const SHEET = ROOM_PROGRAM_SHOWCASE_SHEET;
  return [
    {
      type: "create_view", viewId: PLAN, name: "Level 1 rooms against a brief", viewType: "floor_plan",
      crop: { min: { x: -900, y: -900 }, max: { x: 18000, y: 9500 } },
      props: { level: "Level 1", scale: 64, viewTemplateId: "vt-arch-plan", hiddenCategories: ["part_marks"], showClearanceLabels: false },
    },
    { type: "create_sheet", sheetId: SHEET, number: "A-1165", name: "ROOM PROGRAM CHECK", discipline: "architecture", group: "Architectural", sortOrder: 1165, titleBlock: "ansi_b_mutinybim" },
    { type: "place_viewport", viewportId: "vp-a1165-plan", sheetId: SHEET, viewId: PLAN, center: { x: 170, y: 158 }, scale: 64 },
    {
      type: "create_text_note", itemId: "note-a1165", ownerId: SHEET, at: { x: 22, y: 20 }, width: 300, textSize: 2.2,
      paragraphs: [
        { runs: [{ text: "DO THE LEVEL 1 ROOMS MEET THE BRIEF?", bold: true }] },
        { runs: [{ text: "A made-up brief for rooms 101 to 105. Two rooms connect only through a door or an empty opening from the floor up in the wall they share. A shared wall alone, a window or a duct hole is no connection." }] },
        { runs: [{ text: "Required: 103 Reception to 104 Design Studio is met, through door d-104. 101 MEP / Electrical to 102 Restroom is not met: they share wall w-l1-wet, but no door or opening crosses it. Add a door or opening in that wall." }] },
        { runs: [{ text: "Preferred: 104 to 105 Print / Plotter is met, through door d-106. Prohibited: 101 to 103 is violated, through door d-102. Remove the connection, or move one of them." }] },
        { runs: [{ text: "Program: 3 offices of 40 m² asked, 3 found (103, 104 and 105, 105 at 6.3 m²). 2 public toilets of 12 m² asked, 1 found (102, 11.7 m²): one short. 1 storage room of 30 m² asked, 1 found (101, 35.1 m²)." }] },
        { runs: [{ text: "Run the examples space-adjacency and room-program with showcase on, or call building.spaceAdjacency(ctx, pairs) and building.roomProgramComparison(ctx, brief). Both are read-only." }] },
      ],
    },
  ] as readonly Command[];
}
