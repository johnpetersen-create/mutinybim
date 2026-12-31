// SPDX-License-Identifier: Apache-2.0
import { scheduleSectionPlan, scheduleSectionProblems, type Command, type ModelState, type ScheduleDefinitionV2 } from "@permitzip/bim-kernel";

const FIRST = "sheet-a601";
const SECOND = "sheet-a602";
/** The top of the drawing area: 6 mm inside the border, as the bottom margin is. */
const TOP = 18.7;
const VIEW = "view-a601-openings";

/** Every marked door, window and opening in the Showcase, by level: longer than a sheet is tall. */
const openings: ScheduleDefinitionV2 = {
  name: "Door, window and opening schedule",
  source: { kind: "classes", classes: ["arch.door", "arch.window", "arch.plain_opening", "arch.cased_opening"], includeSubclasses: true },
  columns: [
    { id: "mark", kind: "field", path: "mark", heading: "MARK", widthMm: 40 },
    { id: "width", kind: "field", path: "width", heading: "WIDTH", widthMm: 30 },
    { id: "height", kind: "field", path: "height", heading: "HEIGHT", widthMm: 32 },
    { id: "operation", kind: "field", path: "architecture.door_operation", heading: "OPERATION", widthMm: 92 },
    { id: "handing", kind: "field", path: "architecture.door_handing", heading: "HANDING", widthMm: 28 },
    { id: "count", kind: "field", path: "count", heading: "QTY", total: true, widthMm: 24 },
  ],
  filters: [{ path: "mark", op: "present" }],
  sort: [{ path: "level", direction: "asc" }, { path: "mark", direction: "asc" }],
  groups: [{ path: "level", header: true, footer: true, totals: true }],
  grandTotals: true,
  itemize: true,
  presentation: { kind: "list" },
  footerNotes: ["Synthetic openings from the Showcase campus. This note prints once, under the last row."],
  display: { textSizeMm: 3, emptyText: "NONE", graphics: { headerFill: "light", zebraStripe: true } },
};

/**
 * A-601 and A-602: one live schedule too long for a sheet. The first section runs from the sheet's top margin to its
 * bottom margin, the second does the same beside it, and the last takes the rows left on the next sheet.
 */
export function showcaseSplitSchedule(): readonly Command[] {
  const column = (id: string, sheetId: string, x: number): Command => ({ type: "add_schedule_section", viewportId: `vp-a601-${id}`, viewId: VIEW, sheetId, topLeft: { x, y: TOP } });
  return [
    { type: "create_view", viewId: VIEW, name: "Door, window and opening schedule", viewType: "schedule", props: { discipline: "architecture", scheduleV2: openings } },
    { type: "create_sheet", sheetId: FIRST, number: "A-601", name: "DOORS, WINDOWS & OPENINGS (1 OF 2)", discipline: "architecture", group: "Architectural", sortOrder: 601 },
    { type: "create_sheet", sheetId: SECOND, number: "A-602", name: "DOORS, WINDOWS & OPENINGS (2 OF 2)", discipline: "architecture", group: "Architectural", sortOrder: 602 },
    column("1", FIRST, 25),
    column("2", FIRST, 290),
    column("3", SECOND, 25),
  ];
}

/** The words on both sheets, with the row counts the sections print. Run after `showcaseSplitSchedule`. */
export function showcaseSplitScheduleNotes(model: ModelState): readonly Command[] {
  const view = model.elements[VIEW];
  const plan = view?.kind === "view" ? scheduleSectionPlan(model, view) : null;
  if (!plan || view?.kind !== "view" || plan.sections.length !== 3 || plan.sections.some((s) => !s.paper)) throw new Error("showcase: A-601 should print in three sections");
  const [problem] = scheduleSectionProblems(model, view);
  if (problem) throw new Error(`showcase: ${problem.message}`);
  const note = (itemId: string, ownerId: string, title: string, lines: readonly string[]): Command => ({
    type: "create_text_note", itemId, ownerId, at: { x: 565, y: 25 }, width: 145,
    paragraphs: [{ runs: [{ text: title, bold: true }] }, ...lines.map((text) => ({ runs: [{ text }] }))],
  });
  return [
    note("note-a601", FIRST, "SHOWCASE: ONE LONG SCHEDULE IN LINKED SECTIONS", [
      "One live schedule, too long for a sheet. Section 1 fills this sheet from its top margin to its bottom margin. Only then do rows carry on in section 2 beside it, and what is still left goes to A-602.",
      "Every section reads the same schedule, so an edit in any of them is an edit to the schedule. The headings repeat, and a level that carries on is named again.",
      "Add or delete a door or window and the rows move along. The sections stay where they were put.",
      "To try it: pick a section, then Split across columns or sheets in Properties. In a script: documents.continueSchedule.",
    ]),
    note("note-a602", SECOND, "SECTION 3 OF THE SCHEDULE ON A-601", [
      "The rows left once both columns of A-601 are full print here. The grand total and the footer note cover the whole schedule and print once, at the end.",
    ]),
  ];
}
