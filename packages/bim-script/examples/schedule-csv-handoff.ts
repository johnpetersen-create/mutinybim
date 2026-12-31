// SPDX-License-Identifier: Apache-2.0
/**
 * Fill schedule cells from a pasted CSV, matched by mark (#2320).
 *
 * A supplier's follow-up list arrives as a spreadsheet. Paste it as text
 * (scripts can't read files) and give documents.editScheduleCells:
 *
 * - `match`: the CSV heading that holds each line's key and the schedule
 *   column it must equal exactly.
 * - `columns`: CSV heading → schedule column. A length needs a unit, from
 *   `unit` or from another CSV column per line (`unitFrom`). A bare number
 *   is refused, never assumed.
 * - `apply`: the lines to write, by line number in the file (the heading is
 *   line 1). Every other line is only reported.
 * - `expectedCsvHash`: optional `sha384:<hex>` (or `sha512:<hex>`) digest from
 *   `documents.previewScheduleCsv` (`csvHash`) that refuses the CSV if even
 *   one byte changed since review.
 *
 * `result.csv.csvHash` records the exact UTF-8 SHA-384 digest, and
 * `result.csv.lines` says what each line did: applied, not_selected,
 * blank_key, duplicate_key, no_row, several_rows, invalid or
 * nothing_to_apply. The text is read strictly and never run as a formula.
 *
 * On Showcase it fills sheet G-467's schedule, where the first CSV left
 * CSV-2's length blank and CSV-4 on two lines. On a new model it first places
 * four markers and their schedule.
 * Run it: `npm run example -- schedule-csv-handoff --showcase`.
 */
import { building, defineScript, documents, parts, units } from "@permitzip/bim-script";

const SHOWCASE_SCHEDULE = "view-sched-g467-csv-fill";

/** The supplier's follow-up: two lines chosen, the third only reported. */
const csv = [
  "Mark,Length,Unit,Note",
  "CSV-2,1.8,m,Measured on second visit",
  "CSV-4,126,in,Duplicate resolved",
  "CSV-1,9,m,Not chosen",
].join("\n");

const match = { csv: "Mark", column: "mark" };
const columns = [{ csv: "Length", column: "run_length", unitFrom: "Unit" }, { csv: "Note", column: "supplier_note" }];

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    ctx.note({ publicNote: "Fill run lengths and notes from the supplier's CSV, matched by mark and pinned to the reviewed copy's hash. Values are supplied, not measured." });
    let schedule = SHOWCASE_SCHEDULE;
    if (!ctx.model.find(SHOWCASE_SCHEDULE)) {
      // A new model: four proof markers with a run length and a note, listed by mark.
      const marker = parts.part("CSV fill equipment marker", { type: "CSV equipment marker", category: "generic" });
      marker.box({ length: units.mm(600), width: units.mm(600), height: units.mm(200) });
      marker.instanceParam("run_length", { label: "Run length", kind: "length", min: 0 });
      marker.instanceParam("supplier_note", { label: "Supplier note", kind: "text" });
      const typeId = "example.csv-fill.marker";
      ctx.edit({ type: "save_part_types", label: "CSV equipment marker", types: [{ typeId, definition: marker.build() }] });
      const level = building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
      ["csv-1", "csv-2", "csv-3", "csv-4"].forEach((partId, i) => ctx.edit({
        // Kernel commands take plain millimetres.
        type: "place_part", partId, typeId, levelId: level, position: { x: 3_000 + i * 3_000, y: 3_000 }, mark: partId.toUpperCase(),
      }));
      schedule = documents.schedule(ctx, {
        id: "sched-csv-fill-markers", name: "Equipment From The Supplier's CSV",
        classes: ["gen.generic_model"], columns: ["mark", "run_length", "supplier_note"],
        filters: [{ path: "type_name", op: "equals", value: "CSV equipment marker" }],
      });
    }
    // Pin the fill to the reviewed copy's exact SHA-384 digest so an altered CSV is refused.
    const reviewed = documents.previewScheduleCsv(ctx, schedule, { csv, match, columns });
    const result = documents.editScheduleCells(ctx, schedule, {
      csv,
      expectedCsvHash: reviewed.csvHash,
      match,
      columns,
      apply: [2, 3],
    });
    ctx.report("CSV hash", result.csv?.csvHash);
    ctx.report("Lines", result.csv?.lines.map((l) => `${l.line} ${l.key}: ${l.status}`));
    ctx.report("Counts", result.csv?.counts);
    ctx.label(`${result.edited} CSV lines filled from the supplier's list`);
  },
});
