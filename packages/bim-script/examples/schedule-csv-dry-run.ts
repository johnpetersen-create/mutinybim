// SPDX-License-Identifier: Apache-2.0
/**
 * Check a pasted CSV against a schedule before choosing lines (#2320).
 *
 * documents.previewScheduleCsv takes the same `{ csv, match, columns }` as the
 * CSV form of documents.editScheduleCells, with no `apply` list. It reads and
 * matches every line exactly as the fill would and writes nothing. Each line
 * gets a status: ready, blank_key, duplicate_key, no_row, several_rows,
 * invalid or nothing_to_apply. `ready` lists the lines that would write.
 *
 * This script checks the supplier's list first, then fills only the ready
 * lines, so a line with a missing unit or an unknown mark is reported and
 * never chosen.
 *
 * On Showcase it uses sheet G-467's schedule (G-470 prints the same kind of
 * dry run). On a new model it first places four markers and their schedule.
 * Run it: `npm run example -- schedule-csv-dry-run --showcase`.
 */
import { building, defineScript, documents, parts, units } from "@permitzip/bim-script";

const SHOWCASE_SCHEDULE = "view-sched-g467-csv-fill";

/** The supplier's list: two lines would write, one length has no unit, one mark has no row. */
const csv = [
  "Mark,Length,Unit,Note",
  "CSV-2,1.8,m,Measured on second visit",
  "CSV-1,2.6,,Unit left out",
  "CSV-4,3.1,m,Duplicate resolved",
  "CSV-8,1,m,No such mark",
].join("\n");

const match = { csv: "Mark", column: "mark" };
const columns = [{ csv: "Length", column: "run_length", unitFrom: "Unit" }, { csv: "Note", column: "supplier_note" }];

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    ctx.note({ publicNote: "Check the supplier's CSV against the schedule, then fill only the lines that read cleanly. Values are supplied, not measured." });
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
    // The dry run: every line's status and csvHash, nothing written.
    const check = documents.previewScheduleCsv(ctx, schedule, { csv, match, columns });
    // An unreadable line says why on the cell that failed: here, the length with no unit.
    const why = (l: (typeof check.lines)[number]) => l.cells.find((c) => c.reason)?.reason ?? l.reason;
    ctx.report("Dry run", check.lines.map((l) => `${l.line} ${l.key || "(no mark)"}: ${l.status}${why(l) ? ` (${why(l)})` : ""}`));
    ctx.report("Ready lines", check.ready);
    ctx.report("CSV hash", check.csvHash);
    // Choose from the ready lines and pin to the reviewed copy's csvHash.
    const result = documents.editScheduleCells(ctx, schedule, { csv, expectedCsvHash: check.csvHash, match, columns, apply: check.ready });
    ctx.report("Counts", result.csv?.counts);
    ctx.label(`${result.edited} of ${check.lines.length} CSV lines filled after a dry run`);
  },
});
