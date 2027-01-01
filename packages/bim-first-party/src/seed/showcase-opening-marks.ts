// SPDX-License-Identifier: Apache-2.0
import type { Command, OpeningMarkPlacement } from "@permitzip/bim-kernel";

/** A-1190 (#425): one wall on two plans, with its door and window marks as printed and with them staggered and one hidden. */
export const OPENING_MARKS = {
  sheetId: "sheet-a1190-opening-marks", printedId: "view-a1190-as-printed", staggeredId: "view-a1190-staggered",
  groupId: "group-a1190-opening-marks", doors: ["a1190-d1", "a1190-d2", "a1190-d3"], window: "a1190-w1",
} as const;

/** Keeps this study's doors and window out of the building's schedules. */
export const EXCLUDE_OPENING_MARKS = { path: "group_id", op: "not_equals", value: OPENING_MARKS.groupId } as const;

export function showcaseOpeningMarks(): readonly Command[] {
  const { sheetId, printedId, staggeredId, groupId, doors, window } = OPENING_MARKS;
  const wallId = "a1190-wall";
  // Away from campus plans and schedules.
  const placed = (x: number, y: number) => ({ x: 250_000 + x, y: 330_000 + y });
  const hosted = (elementId: string, openingType: "door" | "window", mark: string, s: number, size: { widthMm: number; heightMm: number }): Command =>
    ({ type: "create_hosted", elementId, kind: "opening", openingType, hostId: wallId, s, side: 1, mark, size });
  const plan = (viewId: string, name: string, openingMarks?: Record<string, OpeningMarkPlacement>): Command => ({
    type: "create_view", viewId, name, viewType: "floor_plan", crop: { min: placed(-600, -1700), max: placed(7600, 1500) },
    props: { level: "L1", scale: 48, discipline: "architecture", groupDisplay: { [groupId]: "show" }, ...(openingMarks ? { openingMarks } : {}) },
  });
  return [
    { type: "create_group", groupId, name: "A-1190 Door and Window Marks", defaultVisibility: "hide" },
    { type: "create_element", elementId: wallId, kind: "wall", levelId: "L1", placement: { kind: "line", start: placed(0, 0), end: placed(7000, 0) }, size: { heightMm: 3000, thicknessMm: 150 } },
    ...doors.map((id, i) => hosted(id, "door", `STORE-10${i + 1}`, 900 + 950 * i, { widthMm: 760, heightMm: 2100 })),
    hosted(window, "window", "WINDOW-A", 5200, { widthMm: 1200, heightMm: 1200 }),
    { type: "assign_elements_to_group", groupId, ids: [wallId, ...doors, window] },
    plan(printedId, "Marks as printed"),
    plan(staggeredId, "Marks staggered, one hidden", { [doors[1]]: { move: { x: 0, y: -4 } }, [doors[2]]: { move: { x: 0, y: -8 } }, [window]: { hidden: true } }),
    { type: "create_sheet", sheetId, number: "A-1190", name: "DOOR AND WINDOW MARKS", discipline: "architecture", group: "Architectural", sortOrder: 1190, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: "note-a1190-opening-marks", ownerId: sheetId, at: { x: 22, y: 20 }, width: 310, textSize: 3.4,
      paragraphs: [
        { runs: [{ text: "ONE WALL, TWO PLANS", bold: true }] },
        { runs: [{ text: "Above, the plan prints each mark in its usual spot. Below, two marks move 4 and 8 mm down on paper and the window's is left off. The doors, the window and their stored marks are the same in both." }] },
        { runs: [{ text: "In a script, use documents.placeOpeningMark. On a printed plan, right-click a door or window." }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-a1190-printed", sheetId, viewId: printedId, center: { x: 178, y: 98 }, scale: 48 },
    { type: "place_viewport", viewportId: "vp-a1190-staggered", sheetId, viewId: staggeredId, center: { x: 178, y: 188 }, scale: 48 },
  ];
}
