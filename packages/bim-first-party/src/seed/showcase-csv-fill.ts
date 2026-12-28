// SPDX-License-Identifier: Apache-2.0
import { partDefinition, type Command, type ModelState, type PartTypeDefinition, type ScheduleDefinitionV2 } from "@permitzip/bim-kernel";
import { openScheduleWithFallback, stageScheduleCsvFill, type ScheduleCsvFillSpec, type ScheduleCsvLine } from "@permitzip/bim-kernel/schedules";

export const CSV_FILL_GROUP = "group-g467-csv-fill";
export const CSV_FILL_SHEET = "sheet-g467-csv-fill";
export const CSV_FILL_VIEW = "view-sched-g467-csv-fill";
export const CSV_FILL_TYPE = "csv-fill-equipment-marker";
export const CSV_FILL_PARTS = ["csv-1", "csv-2", "csv-3", "csv-4"] as const;

/** A proof-only equipment marker with a length and a note a supplier's list fills in. */
export const SHOWCASE_CSV_FILL_MARKER: PartTypeDefinition = partDefinition("CSV fill equipment marker", {
  typeName: "CSV equipment marker",
  typeMark: "CSV",
  category: "generic",
  description: "A proof-only marker whose run length and note are filled from a pasted CSV.",
  typeParams: [],
  typeValues: {},
  instanceParams: [
    { name: "run_length", label: "Run length", kind: "length", min: 0 },
    { name: "supplier_note", label: "Supplier note", kind: "text" },
  ],
  connectors: [],
  geometry: [{ kind: "box", center: [0, 0, 100], size: [600, 600, 200] }],
  symbol: [{ kind: "rect", center: [0, 0], size: [600, 600] }],
  tagFields: ["mark"],
  source: { kind: "builtin", libraryVersion: "csv-fill-equipment-marker-1" },
});

/** One row per marker, keyed by mark: the schedule the CSV fills. */
export const SHOWCASE_CSV_FILL_SCHEDULE: ScheduleDefinitionV2 = {
  name: "EQUIPMENT FROM THE SUPPLIER'S CSV",
  source: { kind: "classes", classes: ["gen.generic_model"], includeSubclasses: true },
  columns: [
    { id: "mark", kind: "field", path: "mark", heading: "MARK" },
    { id: "run_length", kind: "parameter", path: "run_length", heading: "RUN LENGTH" },
    { id: "supplier_note", kind: "parameter", path: "supplier_note", heading: "NOTE" },
  ],
  filters: [{ path: "type_name", op: "equals", value: "CSV equipment marker" }],
  sort: [{ path: "mark", direction: "asc" }],
  groups: [],
  grandTotals: false,
  itemize: true,
  presentation: { kind: "list" },
  display: { textSizeMm: 2.5, emptyText: "" },
};

/**
 * The supplier's list as pasted: one line applies, one has a blank length that
 * stays blank, one is in inches, one names a mark the model doesn't have, and
 * one mark is on two lines, so neither of those writes.
 */
export const SHOWCASE_CSV_FILL_TEXT = [
  "Mark,Length,Unit,Note",
  "CSV-1,2.5,m,Checked on site",
  "CSV-2,,m,Length to follow",
  "CSV-3,96,in,From supplier list",
  "CSV-9,1,m,No such mark",
  "CSV-4,3,m,First copy",
  "CSV-4,3.2,m,Second copy",
].join("\n");

export const SHOWCASE_CSV_FILL_SPEC: ScheduleCsvFillSpec = {
  csv: SHOWCASE_CSV_FILL_TEXT,
  match: { csv: "Mark", column: "mark" },
  columns: [{ csv: "Length", column: "run_length", unitFrom: "Unit" }, { csv: "Note", column: "supplier_note" }],
  apply: [2, 3, 4, 5, 6, 7],
};

/** G-467 setup: the markers, their schedule and the sheet. The fill runs after, on the placed markers. */
export function showcaseCsvFillSetup(): readonly Command[] {
  const groupId = CSV_FILL_GROUP;
  return [
    { type: "save_part_types", label: "Showcase CSV fill equipment marker", types: [{ typeId: CSV_FILL_TYPE, definition: SHOWCASE_CSV_FILL_MARKER }] },
    { type: "create_group", groupId, name: "G-467 CSV Fill Proof", description: "Markers listed only on the G-467 schedule.", defaultVisibility: "hide" },
    ...CSV_FILL_PARTS.map((partId, i): Command => ({
      type: "place_part",
      partId,
      typeId: CSV_FILL_TYPE,
      levelId: "L1",
      position: { x: 262_000 + i * 3_000, y: 256_000 },
      mark: partId.toUpperCase(),
    })),
    { type: "assign_elements_to_group", ids: [...CSV_FILL_PARTS], groupId },
    { type: "create_view", viewId: CSV_FILL_VIEW, name: "Equipment From The Supplier's CSV", viewType: "schedule", props: { discipline: "general", scheduleV2: SHOWCASE_CSV_FILL_SCHEDULE } },
    {
      type: "create_sheet",
      sheetId: CSV_FILL_SHEET,
      number: "G-467",
      name: "CSV SCHEDULE EDITS",
      discipline: "general",
      group: "Coordination",
      sortOrder: 8467,
      titleBlock: "ansi_b_mutinybim",
    },
  ];
}

const STATUS_WORDS: Readonly<Record<ScheduleCsvLine["status"], string>> = {
  applied: "APPLIED",
  not_selected: "NOT CHOSEN",
  blank_key: "NO MARK",
  duplicate_key: "MARK ON TWO LINES, NOT WRITTEN",
  no_row: "NO ROW WITH THIS MARK",
  several_rows: "SEVERAL ROWS",
  invalid: "NOT READABLE, NOT WRITTEN",
  nothing_to_apply: "ALL BLANK",
};

function lineWords(line: ScheduleCsvLine): string {
  const blank = line.cells.filter((c) => c.status === "blank").map((c) => c.column === "run_length" ? "length" : "note");
  const inches = line.cells.some((c) => c.unit === "in" && c.status === "applies");
  const extra = line.status === "applied" ? [blank.length ? `blank ${blank.join(", ")} left as it was` : "", inches ? "inches converted to millimetres" : ""].filter(Boolean).join("; ") : "";
  return `Line ${line.line}, ${line.key || "no mark"}: ${STATUS_WORDS[line.status]}${extra ? ` (${extra})` : ""}.`;
}

/**
 * G-467: the supplier's CSV staged against the live schedule with the same
 * `stageScheduleCsvFill` documents.editScheduleCells uses, its applied lines
 * written through the schedule's column writers, and a note with each line's
 * status. Run after `showcaseCsvFillSetup`.
 */
export function showcaseCsvFillApply(model: ModelState): readonly Command[] {
  const session = openScheduleWithFallback(model, SHOWCASE_CSV_FILL_SCHEDULE, { viewId: CSV_FILL_VIEW, revision: model.revision });
  const staged = stageScheduleCsvFill(session, SHOWCASE_CSV_FILL_SPEC);
  if (staged.receipt.counts.applied !== 3) throw new Error(`showcase: G-467 expected 3 applied CSV lines, got ${JSON.stringify(staged.receipt.counts)}`);
  return [
    ...staged.commands,
    {
      type: "create_text_note",
      itemId: "note-g467-csv-fill",
      ownerId: CSV_FILL_SHEET,
      at: { x: 22, y: 22 },
      width: 190,
      textSize: 2.5,
      paragraphs: [
        { runs: [{ text: "SCHEDULE CELLS FROM A PASTED CSV", bold: true }] },
        { runs: [{ text: "A supplier's list, pasted as text. Each line is matched to a schedule row by MARK. Length and Note go into RUN LENGTH and NOTE; the Unit column says what each length is in. Only the chosen lines write, through the schedule's own cells, as one undo step." }] },
        { runs: [{ text: "THE CSV", bold: true }] },
        ...SHOWCASE_CSV_FILL_TEXT.split("\n").map((text) => ({ runs: [{ text }] })),
        { runs: [{ text: "WHAT EACH LINE DID", bold: true }] },
        ...staged.receipt.lines.map((line) => ({ runs: [{ text: lineWords(line) }] })),
        { runs: [{ text: "A blank cell is left alone, never zero. A length with no unit is refused. A mark on two lines writes on neither. The text is never run as a formula." }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-g467-csv-fill", sheetId: CSV_FILL_SHEET, viewId: CSV_FILL_VIEW, center: { x: 275, y: 110 } },
  ];
}
