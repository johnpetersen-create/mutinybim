// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";
import { RECORDED_IFC_WORK_SCHEDULE } from "./showcase-ifc-work-schedule.recorded";

/**
 * C-116 (#2306): the Showcase construction stages as an IFC work schedule. A read-only script exports the Showcase
 * with `documents.exportModel(ctx, { format: "ifc", include4d: true })`; the file holds one IfcWorkSchedule, an
 * IfcTask per stage with its planned dates, the stage links as IfcRelSequence and the elements built in each stage
 * through IfcRelAssignsToProcess.
 *
 * The rows are the file read back: each IfcTask with its task time, the IfcRelSequence links that end on it and the
 * products assigned to it. They are recorded in `showcase-ifc-work-schedule.recorded.ts` by
 * `ifc-work-schedule-showcase.test.ts` (bim-ifc), which exports the Showcase again and fails if the file differs from
 * the recording. The seed only reads the recording; it never runs the writer.
 */
const SHEET = "sheet-c116-ifc-work-schedule";
const TABLE = "view-c116-ifc-work-schedule";
export const IFC_WORK_SCHEDULE_SHOWCASE_SHEET = SHEET;
export const IFC_WORK_SCHEDULE_SHOWCASE_TABLE = TABLE;

/** A recorded task row, in words for the sheet. */
export function showcaseIfcWorkScheduleRows(): { stageId: string; name: string; kind: string; start: string; finish: string; duration: string; links: string; products: number }[] {
  return RECORDED_IFC_WORK_SCHEDULE.rows.map((row) => ({
    stageId: row.stageId,
    name: row.name,
    kind: row.milestone ? "Milestone" : "Task",
    start: row.start ?? "—",
    finish: row.finish ?? "—",
    duration: row.duration ?? "—",
    links: row.links.length > 0 ? row.links.join("; ") : "—",
    products: row.products,
  }));
}

/** Sheet C-116: the work schedule an IFC export of the Showcase wrote, task by task. */
export function showcaseIfcWorkScheduleSheet(): Command[] {
  const columns = [
    { key: "stageId", label: "STAGE ID" },
    { key: "name", label: "IFCTASK NAME" },
    { key: "kind", label: "KIND" },
    { key: "start", label: "SCHEDULE START" },
    { key: "finish", label: "SCHEDULE FINISH" },
    { key: "duration", label: "DURATION" },
    { key: "links", label: "LINKS IN (FROM, TYPE, LAG)" },
    { key: "products", label: "PRODUCTS" },
  ];
  const { project, modelId, revision, totals, undated } = RECORDED_IFC_WORK_SCHEDULE;
  const from = `Recorded from an IFC 4.3 export of model ${modelId} at revision ${revision}, project ${project.id}.`;
  const counted = `${totals.workSchedules} IfcWorkSchedule, ${totals.tasks} IfcTask (${totals.milestones} milestones), ${totals.sequences} IfcRelSequence, ${totals.assignments} products assigned through IfcRelAssignsToProcess.`;
  return [
    {
      type: "create_view", viewId: TABLE, name: "IFC work schedule", viewType: "schedule",
      props: {
        discipline: "civil",
        scheduleV2: {
          name: "IFC work schedule",
          source: { kind: "static", columns: columns.map((c) => ({ ...c })), rows: showcaseIfcWorkScheduleRows() },
          columns: columns.map((c) => ({ id: c.key, kind: "field" as const, path: c.key, heading: c.label })),
          filters: [], sort: [], groups: [], grandTotals: false, itemize: true,
          presentation: { kind: "list" },
          display: { textSizeMm: 1.8, emptyText: "—" },
          footerNotes: [`${from} Dates are calendar days; a lag is in calendar days, negative for a lead.`],
        },
      },
    },
    { type: "create_sheet", sheetId: SHEET, number: "C-116", name: "IFC WORK SCHEDULE", discipline: "civil", group: "Civil", sortOrder: 116, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: "note-c116-ifc-work-schedule", ownerId: SHEET, at: { x: 19, y: 21 }, width: 320, textSize: 2.5,
      paragraphs: [
        { runs: [{ text: "THE 4D SCHEDULE GOES OUT WITH THE MODEL: CONSTRUCTION STAGES AS AN IFC WORK SCHEDULE.", bold: true }] },
        { runs: [{ text: 'A read-only script asks for it: documents.exportModel(ctx, { format: "ifc", include4d: true }). Without include4d the file holds no 4D.' }] },
        { runs: [{ text: `The file holds ${counted} The table is the file read back, one IfcTask per stage. ${from}` }] },
        ...(undated.length > 0
          ? [{ runs: [{ text: `Written with no task time, because they have no planned dates: ${undated.join(", ")}. The export lists them in its warnings.` }] }]
          : []),
        { runs: [{ text: "Baseline dates, percent complete and split segments are not written yet." }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-c116-ifc-work-schedule", sheetId: SHEET, viewId: TABLE, center: { x: 180, y: 150 }, title: "none" },
  ];
}
