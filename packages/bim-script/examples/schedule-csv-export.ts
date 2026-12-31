// SPDX-License-Identifier: Apache-2.0
/**
 * A schedule's rows as a CSV file, and the same file read back (#2307, #2320).
 *
 * documents.scheduleCsv gives the text the `csv` export target writes: a
 * heading line from the schedule's columns, with the unit in brackets for a
 * quantity, then one line per row in the schedule's order. Values with a
 * comma, quote or line break are quoted (RFC 4180). The file is UTF-8 with no
 * byte-order mark. Quantities are plain numbers in the heading's unit. A text
 * value a spreadsheet would run as a formula (=, +, -, @) gets a leading
 * apostrophe and is listed in `protectedCells`.
 *
 * With `{ key: "mark" }` it also gives `fill`, the map that reads the file back
 * through documents.previewScheduleCsv. Read straight back, every line matches
 * its row by mark and no value changes, which this script checks before it asks
 * the host to write the file with documents.exportModel.
 *
 * On Showcase it writes sheet G-467's schedule (G-475 prints the same file).
 * On a new model it first places four markers and their schedule.
 * Run it: `npm run example -- schedule-csv-export --showcase`.
 */
import { building, defineScript, documents, equipment, parts, units } from "@permitzip/bim-script";

const SHOWCASE_SCHEDULE = "view-sched-g467-csv-fill";

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    ctx.note({ publicNote: "Write the equipment schedule as a CSV file, after checking it reads back unchanged." });
    let schedule = SHOWCASE_SCHEDULE;
    if (!ctx.model.find(SHOWCASE_SCHEDULE)) {
      // A new model: four proof markers with a run length and a note, listed by mark.
      const marker = parts.part("CSV export equipment marker", { type: "CSV equipment marker", category: "generic" });
      marker.box({ length: units.mm(600), width: units.mm(600), height: units.mm(200) });
      marker.instanceParam("run_length", { label: "Run length", kind: "length", min: 0 });
      marker.instanceParam("supplier_note", { label: "Supplier note", kind: "text" });
      const typeId = "example.csv-export.marker";
      ctx.edit({ type: "save_part_types", label: "CSV equipment marker", types: [{ typeId, definition: marker.build() }] });
      const level = building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
      const rows: readonly (readonly [string, number | null, string])[] = [
        ["CSV-1", 2_500, "Checked, on site"],
        ["CSV-2", null, "Length to follow"],
        ["CSV-3", 2_438.4, 'Marked "hold"'],
        ["CSV-4", 3_000, "From supplier list"],
      ];
      rows.forEach(([mark, length, note], i) => equipment.place(ctx, {
        id: mark.toLowerCase(), level, type: typeId, at: { x: units.mm(3_000 + i * 3_000), y: units.mm(3_000) }, mark,
        // Stored values take plain millimetres for a length.
        values: { supplier_note: note, ...(length === null ? {} : { run_length: length }) },
      }));
      schedule = documents.schedule(ctx, {
        id: "sched-csv-export-markers", name: "Equipment From The Supplier's CSV",
        classes: ["gen.generic_model"], columns: ["mark", "run_length", "supplier_note"], sort: ["mark"],
        filters: [{ path: "type_name", op: "equals", value: "CSV equipment marker" }],
      });
    }
    const file = documents.scheduleCsv(ctx, schedule, { key: "mark" });
    ctx.report("Headings", file.columns.map((c) => c.csv));
    ctx.report("CSV", file.text);
    if (file.protectedCells.length) ctx.report("Formula text made inert", file.protectedCells);

    // Read the file straight back, matched by mark and pinned to file.csvHash: nothing should change.
    if (!file.fill) throw new Error("documents.scheduleCsv gives fill when a key is named.");
    const check = documents.previewScheduleCsv(ctx, schedule, { csv: file.text, expectedCsvHash: file.csvHash, ...file.fill });
    const changed = check.lines.flatMap((line) => line.cells
      .filter((c) => c.status === "applies" && (typeof c.priorValue === "number" && typeof c.value === "number" ? Math.abs(c.value - c.priorValue) > 1e-9 * Math.max(1, Math.abs(c.priorValue)) : c.value !== c.priorValue))
      .map((c) => `line ${line.line} ${line.key}: ${c.column}`));
    const unmatched = check.lines.filter((l) => l.status !== "ready" && l.status !== "nothing_to_apply").map((l) => `line ${l.line}: ${l.status}`);
    ctx.report("Read back", { lines: check.lines.length, counts: check.counts, changed, unmatched });
    if (changed.length || unmatched.length) {
      ctx.label("The CSV does not read back unchanged, so no file was written");
      return;
    }
    documents.exportModel(ctx, { format: "csv", scope: { view: schedule }, fileName: "equipment-schedule.csv", label: "Equipment schedule (CSV)" });
    ctx.label(`${file.rows} schedule rows written as CSV; read back by mark, nothing changes`);
  },
});
