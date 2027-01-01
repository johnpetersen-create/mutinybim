// SPDX-License-Identifier: Apache-2.0
import type { Command, ScheduleDefinitionV2 } from "@permitzip/bim-kernel";

/**
 * G-063: a live index of the set's G-0 sheets, its titles lined up on the
 * left (`align` on the column). Adding, renaming or renumbering a sheet
 * changes the list. Beside it, the plans of the set in the order they print,
 * under a heading for each discipline (`set_order` and `discipline`), as the
 * `drawing-index` example lists them.
 */
export const SHOWCASE_DRAWING_INDEX_SHEET_ID = "sheet-g063-drawing-index";

const SHEET = SHOWCASE_DRAWING_INDEX_SHEET_ID;
const LIST = "view-g063-drawing-index";

const index: ScheduleDefinitionV2 = {
  name: "Drawing index (G-063)",
  source: { kind: "classes", classes: ["doc.sheet"], includeSubclasses: true },
  columns: [
    { id: "number", kind: "field", path: "number", heading: "SHEET", widthMm: 24 },
    { id: "name", kind: "field", path: "name", heading: "TITLE", widthMm: 110, align: "left" },
  ],
  filters: [{ path: "number", op: "contains", value: "G-0" }],
  sort: [{ path: "number", direction: "asc" }],
  groups: [],
  grandTotals: false,
  itemize: true,
  presentation: { kind: "list" },
  display: { textSizeMm: 2.5, emptyText: "NONE" },
};

const BY_DISCIPLINE = "view-g063-plans-by-discipline";
const plans: ScheduleDefinitionV2 = {
  ...index,
  name: "Plans by discipline (G-063)",
  filters: [{ path: "number", op: "contains", value: "-10" }, { path: "name", op: "contains", value: "PLAN" }],
  sort: [{ path: "set_order", direction: "asc" }],
  groups: [{ path: "discipline", header: true, footer: false, totals: false }],
};

export function showcaseDrawingIndex(): readonly Command[] {
  return [
    { type: "create_sheet", sheetId: SHEET, number: "G-063", name: "LIVE DRAWING INDEX", discipline: "general", group: "Coordination", titleBlock: "ansi_b_mutinybim" },
    { type: "create_view", viewId: LIST, name: index.name, viewType: "schedule", props: { discipline: "general", scheduleV2: index } },
    { type: "place_viewport", viewportId: "vp-g063-drawing-index", sheetId: SHEET, viewId: LIST, center: { x: 100, y: 85 } },
    { type: "create_view", viewId: BY_DISCIPLINE, name: plans.name, viewType: "schedule", props: { discipline: "general", scheduleV2: plans } },
    { type: "place_viewport", viewportId: "vp-g063-plans-by-discipline", sheetId: SHEET, viewId: BY_DISCIPLINE, center: { x: 250, y: 115 } },
    {
      type: "create_text_note",
      itemId: "note-g063-drawing-index",
      ownerId: SHEET,
      at: { x: 34, y: 215 },
      width: 130,
      textSize: 2.4,
      paragraphs: [
        { runs: [{ text: "THIS LIST FOLLOWS THE SHEETS", bold: true }] },
        { runs: [{ text: "Add, rename or renumber a G-0 sheet and the list changes." }] },
        { runs: [{ text: "The titles line up on the left. A column with no setting prints centered, as SHEET does." }] },
        { runs: [{ text: "To change it, open the schedule, then Columns, and pick Left, Centered or Right beside the column. In a script, set align on the column. See the drawing-index example." }] },
        { runs: [{ text: "The list on the right sorts by SET ORDER and groups by DISCIPLINE, so it runs as the set prints." }] },
      ],
    },
  ];
}
