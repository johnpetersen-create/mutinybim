// SPDX-License-Identifier: Apache-2.0
/**
 * A live drawing index for a cover sheet, with its titles lined up on the left.
 *
 * The rows are the model's sheets, so a sheet added or renamed later changes
 * the list. `align` puts a column's text "left", "center" or "right" in its
 * cells; a column without it prints centered. It works on every schedule.
 *
 * Run it: `npm run example -- drawing-index`.
 */
import { defineScript, documents, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { kinds: ["view", "sheet", "viewport"] },
  parameters: {},
  run(ctx) {
    ctx.note({ publicNote: "Add a cover sheet with a live index of the drawings." });
    const cover = documents.sheet(ctx, { number: "G-001", name: "Cover and drawing index", discipline: "general" });
    documents.sheet(ctx, { number: "A-901", name: "First floor plan", discipline: "architecture" });
    documents.sheet(ctx, { number: "A-902", name: "North and south exterior elevations", discipline: "architecture" });

    const index = documents.schedule(ctx, {
      id: "sched-drawing-index",
      name: "Drawing index",
      classes: ["doc.sheet"],
      columns: [
        { id: "number", kind: "field", path: "number", heading: "SHEET" },
        { id: "name", kind: "field", path: "name", heading: "TITLE", align: "left" },
        { id: "revision", kind: "field", path: "revision", heading: "REV" },
      ],
      sort: ["number"],
    });
    documents.place(ctx, cover, index, { x: units.mm(150), y: units.mm(120) });

    // The same setting on a schedule that already exists. `null` centers it again.
    documents.editSchedule(ctx, index, [{ op: "align_column", columnId: "number", align: "left" }]);

    ctx.report("Drawing index", documents.scheduleRows(ctx, index).rows.map((r) => [r.display.number, r.display.name]));
    ctx.label("Live drawing index with left-aligned titles");
  },
});
