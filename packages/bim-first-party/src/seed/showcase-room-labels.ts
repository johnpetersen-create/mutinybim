// SPDX-License-Identifier: Apache-2.0
import type { Command, RoomLabelFormat, ViewCategory } from "@permitzip/bim-kernel";

/** A-1191 (#426): the building's conference room and restroom on four plans, labelled in each format. */
export const ROOM_LABELS_SHEET = "sheet-a1191-room-labels";

const FT = 304.8;
/** Leaves the walls, doors, windows and room labels. */
const HIDDEN: readonly ViewCategory[] = [
  "duct", "duct_fitting", "pipe", "air_terminal", "equipment", "grids", "structure", "dimensions", "electrical_devices",
  "lighting_fixtures", "electrical_equipment", "insulation", "opening_tags", "run_labels", "part_marks", "explicit_tags",
];

export function showcaseRoomLabels(): readonly Command[] {
  const plans: ReadonlyArray<{ readonly id: string; readonly name: string; readonly format?: RoomLabelFormat; readonly x: number }> = [
    { id: "two-lines", name: "Two lines", x: 62 },
    { id: "one-line", name: "One line", format: "one_line", x: 138 },
    { id: "name-only", name: "Name only", format: "name_only", x: 214 },
    { id: "number-only", name: "Number only", format: "number_only", x: 290 },
  ];
  return [
    { type: "create_sheet", sheetId: ROOM_LABELS_SHEET, number: "A-1191", name: "ROOM LABELS", discipline: "architecture", group: "Architectural", sortOrder: 1191, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: "note-a1191-room-labels", ownerId: ROOM_LABELS_SHEET, at: { x: 22, y: 20 }, width: 310, textSize: 3.4,
      paragraphs: [
        { runs: [{ text: "TWO ROOMS, FOUR PLANS", bold: true }] },
        { runs: [{ text: "Each plan has its own Room labels setting. The rooms' names and numbers are the same in all four, and the first plan prints them as every plan did before." }] },
        { runs: [{ text: "In a script, set roomLabelFormat on documents.planView or documents.setView. In the app, use a plan's properties." }] },
      ],
    },
    ...plans.flatMap(({ id, name, format, x }): Command[] => {
      const viewId = `view-a1191-${id}`;
      return [
        {
          type: "create_view", viewId, name, viewType: "floor_plan", crop: { min: { x: -1.5 * FT, y: -1.5 * FT }, max: { x: 19 * FT, y: 29.5 * FT } },
          props: { level: "L2", scale: 96, discipline: "architecture", hiddenCategories: [...HIDDEN], showReferenceDisciplines: [], ...(format ? { roomLabelFormat: format } : {}) },
        },
        { type: "place_viewport", viewportId: `vp-a1191-${id}`, sheetId: ROOM_LABELS_SHEET, viewId, center: { x, y: 130 }, scale: 96 },
        { type: "set_viewport_north_arrow", viewportId: `vp-a1191-${id}`, show: false },
      ];
    }),
  ];
}
