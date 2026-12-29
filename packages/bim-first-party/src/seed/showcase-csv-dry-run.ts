// SPDX-License-Identifier: Apache-2.0
import type { Command, ModelState } from "@permitzip/bim-kernel";
import { checkScheduleCsv, openScheduleWithFallback, type ScheduleCsvCheckLine, type ScheduleCsvCheckSpec } from "@permitzip/bim-kernel/schedules";
import { CSV_FILL_VIEW, SHOWCASE_CSV_FILL_SCHEDULE } from "./showcase-csv-fill";

export const CSV_DRY_RUN_SHEET = "sheet-g470-csv-dry-run";
export const CSV_DRY_RUN_VIEW = "view-sched-g470-csv-dry-run";

/**
 * The supplier's follow-up list for the G-467 markers, checked before any line
 * is chosen: two lines would write, one length has no unit, one mark has no
 * row, one line has no mark and one has nothing filled in.
 */
export const SHOWCASE_CSV_DRY_RUN_TEXT = [
  "Mark,Length,Unit,Note",
  "CSV-2,1.8,m,Measured on second visit",
  "CSV-4,3.1,m,Duplicate resolved",
  "CSV-1,2.6,,Unit left out",
  "CSV-8,1,m,No such mark",
  ",2,m,Mark left out",
  "CSV-3,,,",
].join("\n");

export const SHOWCASE_CSV_DRY_RUN_SPEC: ScheduleCsvCheckSpec = {
  csv: SHOWCASE_CSV_DRY_RUN_TEXT,
  match: { csv: "Mark", column: "mark" },
  columns: [{ csv: "Length", column: "run_length", unitFrom: "Unit" }, { csv: "Note", column: "supplier_note" }],
};

const STATUS_WORDS: Readonly<Record<ScheduleCsvCheckLine["status"], string>> = {
  ready: "READY TO APPLY",
  blank_key: "NO MARK",
  duplicate_key: "MARK ON TWO LINES",
  no_row: "NO ROW WITH THIS MARK",
  several_rows: "SEVERAL ROWS",
  invalid: "NOT READABLE",
  nothing_to_apply: "ALL BLANK",
};

function lineWords(line: ScheduleCsvCheckLine): string {
  const why = line.status === "invalid" ? line.cells.find((c) => c.status === "invalid")?.reason ?? line.reason : undefined;
  return `Line ${line.line}, ${line.key || "no mark"}: ${STATUS_WORDS[line.status]}.${why ? ` ${why}` : ""}`;
}

/**
 * G-470: a dry run of the CSV fill on the G-467 markers. The follow-up list is
 * read and matched with the same `checkScheduleCsv` documents.previewScheduleCsv
 * uses, and nothing is written: the schedule on the sheet keeps the values
 * G-467 left. The note prints each line's status and the lines to choose.
 * Run after the G-467 fill.
 */
export function showcaseCsvDryRunSheet(model: ModelState): readonly Command[] {
  const session = openScheduleWithFallback(model, SHOWCASE_CSV_FILL_SCHEDULE, { viewId: CSV_FILL_VIEW, revision: model.revision });
  const check = checkScheduleCsv(session, SHOWCASE_CSV_DRY_RUN_SPEC);
  if (check.ready.join(",") !== "2,3") throw new Error(`showcase: G-470 expected lines 2 and 3 ready, got ${JSON.stringify(check.counts)}`);
  return [
    { type: "create_view", viewId: CSV_DRY_RUN_VIEW, name: "Equipment Before Choosing CSV Lines", viewType: "schedule", props: { discipline: "general", scheduleV2: { ...SHOWCASE_CSV_FILL_SCHEDULE, name: "EQUIPMENT, UNCHANGED BY THE DRY RUN" } } },
    {
      type: "create_sheet",
      sheetId: CSV_DRY_RUN_SHEET,
      number: "G-470",
      name: "CSV DRY RUN",
      discipline: "general",
      group: "Coordination",
      sortOrder: 8470,
      titleBlock: "ansi_b_mutinybim",
    },
    {
      type: "create_text_note",
      itemId: "note-g470-csv-dry-run",
      ownerId: CSV_DRY_RUN_SHEET,
      at: { x: 22, y: 22 },
      width: 190,
      textSize: 2.5,
      paragraphs: [
        { runs: [{ text: "A CSV DRY RUN BEFORE CHOOSING LINES", bold: true }] },
        { runs: [{ text: "The supplier's follow-up list for the G-467 markers, checked with no lines chosen. Each line is matched by MARK and read exactly as the fill would read it. Nothing is written: the schedule here still shows what G-467 left." }] },
        { runs: [{ text: "THE CSV", bold: true }] },
        ...SHOWCASE_CSV_DRY_RUN_TEXT.split("\n").map((text) => ({ runs: [{ text }] })),
        { runs: [{ text: "WHAT EACH LINE WOULD DO", bold: true }] },
        ...check.lines.map((line) => ({ runs: [{ text: lineWords(line) }] })),
        { runs: [{ text: `Ready to apply: lines ${check.ready.join(" and ")}. Choose any of them for the fill; no other line can write.` }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-g470-csv-dry-run", sheetId: CSV_DRY_RUN_SHEET, viewId: CSV_DRY_RUN_VIEW, center: { x: 275, y: 110 } },
  ];
}
