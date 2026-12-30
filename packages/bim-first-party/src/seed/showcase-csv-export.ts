// SPDX-License-Identifier: Apache-2.0
import type { Command, ModelState } from "@permitzip/bim-kernel";
import { checkScheduleCsv, openScheduleWithFallback, scheduleCsvFillMap, writeScheduleCsv, type ScheduleCsvCheck, type ScheduleCsvExport } from "@permitzip/bim-kernel/schedules";
import { SHOWCASE_CSV_FILL_SCHEDULE } from "./showcase-csv-fill";

export const CSV_EXPORT_SHEET = "sheet-g475-csv-export";
export const CSV_EXPORT_VIEW = "view-sched-g475-csv-export";

/** The G-467 equipment schedule again, on its own view, as the file is written from it. */
export const SHOWCASE_CSV_EXPORT_SCHEDULE = { ...SHOWCASE_CSV_FILL_SCHEDULE, name: "EQUIPMENT, AS WRITTEN TO CSV" };

/** The file the `csv` export target writes from the G-475 schedule, and the same file read back by MARK. */
export function showcaseCsvExport(model: ModelState): { readonly file: ScheduleCsvExport; readonly readBack: ScheduleCsvCheck } {
  const file = writeScheduleCsv(model, SHOWCASE_CSV_EXPORT_SCHEDULE, { viewId: CSV_EXPORT_VIEW });
  const session = openScheduleWithFallback(model, SHOWCASE_CSV_EXPORT_SCHEDULE, { viewId: CSV_EXPORT_VIEW, revision: model.revision });
  return { file, readBack: checkScheduleCsv(session, { csv: file.text, ...scheduleCsvFillMap(file, "mark") }) };
}

/** Cells the read-back would change: none, when the file reads back as written. */
export function changedOnReadBack(check: ScheduleCsvCheck): readonly string[] {
  return check.lines.flatMap((line) => line.cells
    .filter((c) => c.status === "applies" && (typeof c.priorValue === "number" && typeof c.value === "number" ? Math.abs(c.value - c.priorValue) > 1e-9 * Math.max(1, Math.abs(c.priorValue)) : c.value !== c.priorValue))
    .map((c) => `${line.key} ${c.column}`));
}

/**
 * G-475: the G-467 equipment schedule written as CSV by `writeScheduleCsv`, the
 * writer behind the `csv` export target and `documents.scheduleCsv`. The note
 * prints the file as written, then the same file read back through the CSV
 * fill's dry run, matched by MARK: every line finds its row and nothing would
 * change. Run after the G-467 fill.
 */
export function showcaseCsvExportSheet(model: ModelState): readonly Command[] {
  const { file, readBack } = showcaseCsvExport(model);
  const changed = changedOnReadBack(readBack);
  const unmatched = readBack.lines.filter((l) => l.status !== "ready" && l.status !== "nothing_to_apply");
  if (file.rows !== 4 || changed.length || unmatched.length) throw new Error(`showcase: G-475 expected 4 rows reading back unchanged, got ${file.rows} rows, changed ${JSON.stringify(changed)}, ${JSON.stringify(readBack.counts)}`);
  const length = file.columns.find((c) => c.id === "run_length");
  return [
    { type: "create_view", viewId: CSV_EXPORT_VIEW, name: "Equipment As Written To CSV", viewType: "schedule", props: { discipline: "general", scheduleV2: SHOWCASE_CSV_EXPORT_SCHEDULE } },
    {
      type: "create_sheet",
      sheetId: CSV_EXPORT_SHEET,
      number: "G-475",
      name: "CSV EXPORT OF A SCHEDULE",
      discipline: "general",
      group: "Coordination",
      sortOrder: 8475,
      titleBlock: "ansi_b_mutinybim",
    },
    {
      type: "create_text_note",
      itemId: "note-g475-csv-export",
      ownerId: CSV_EXPORT_SHEET,
      at: { x: 22, y: 22 },
      width: 190,
      textSize: 2.5,
      paragraphs: [
        { runs: [{ text: "THE SCHEDULE AS A CSV FILE", bold: true }] },
        { runs: [{ text: `The schedule beside this note, written by the CSV export: a heading line from its columns, then one line per row in the order the schedule shows them. ${length?.heading ?? "Run length"} is a plain number in ${length?.unit ?? "the unit in its heading"}, the unit named in its heading, not the rounded text printed here.` }] },
        { runs: [{ text: "THE FILE", bold: true }] },
        ...file.text.split("\r\n").filter((line) => line.length > 0).map((text) => ({ runs: [{ text }] })),
        { runs: [{ text: "READ BACK BY MARK", bold: true }] },
        { runs: [{ text: `The same file read back through the CSV fill's dry run, matched by MARK: ${readBack.lines.length} of ${readBack.lines.length} lines find their row, and no value would change.` }] },
        { runs: [{ text: "UTF-8 with no byte-order mark, comma separated, CRLF line ends. A value with a comma, quote or line break is quoted. Text a spreadsheet would run as a formula (starting =, +, - or @) gets a leading apostrophe and runs nothing. A script asks for the file with documents.exportModel(ctx, { format: \"csv\", scope: { view } })." }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-g475-csv-export", sheetId: CSV_EXPORT_SHEET, viewId: CSV_EXPORT_VIEW, center: { x: 275, y: 110 } },
  ];
}
