/**
 * Read four finish rows from a linked synthetic vector specification page.
 * Match the three new rooms only. Row 105 has no room in this set.
 * Check incomplete source rows before relying on any join.
 */
import { building, documents, defineScript, units } from "@permitzip/bim-script";

const ft = units.ft;
const room = (x: number) => [
  { x: ft(x), y: ft(0) }, { x: ft(x + 14), y: ft(0) },
  { x: ft(x + 14), y: ft(12) }, { x: ft(x), y: ft(12) },
];

/** Section 09 06 00 finish schedule, as printed (synthetic). */
const FINISH_SCHEDULE = [
  { room: "101", name: "Apparatus bay", floor: "Sealed concrete", base: "None", walls: "Painted CMU" },
  { room: "102", name: "Day room", floor: "Resilient sheet", base: "Rubber", walls: "Painted gypsum board" },
  { room: "103", name: "Bunk room", floor: "Carpet tile", base: "Rubber", walls: "Painted gypsum board" },
  { room: "105", name: "Decon", floor: "Epoxy", base: "Integral cove", walls: "Epoxy paint" },
];

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["room", "drawing_underlay"] },
  parameters: {},
  run(ctx) {
    const level = building.level(ctx, { name: "Spec exercise", elevation: ft(100) });
    const bay = building.room(ctx, { level, number: "101", name: "Apparatus bay", outline: room(0) });
    const day = building.room(ctx, { level, number: "102", name: "Day room", outline: room(14) });
    const bunk = building.room(ctx, { level, number: "103", name: "Bunk room", outline: room(28) });

    const page = documents.linkCad(ctx, {
      name: "Section 09 06 00.pdf", format: "pdf", page: 1, host: { kind: "level", level },
      paperScale: "1:50", modelAt: { x: ft(50), y: ft(0) },
      vectors: {
        layers: [{ name: "FINISH" }],
        segments: [{ x1: 0, y1: 0, x2: 600, y2: 0, layer: "FINISH" }],
        texts: FINISH_SCHEDULE.flatMap((r, i) => [r.room, r.name, r.floor, r.base, r.walls].map((text, col) =>
          ({ x: 10 + col * 120, y: 80 - i * 20, height: 6, text, layer: "FINISH" }))),
      },
    });
    const read = documents.readDrawingSchedule(ctx, page, {
      edges: [0, 120, 240, 360, 480, 600], minY: 10, maxY: 90, rowTolerance: 1,
    });
    if (read.notes.length) throw new Error(read.notes.join(" "));
    const rows = read.rows.map(({ cells }) => ({ room: cells[0], floor: cells[2] }));
    const join = building.matchSchedule(ctx, { rows, key: "room", to: "room", elementIds: [bay, day, bunk] });
    ctx.note({ publicNote: "Reconcile a linked finish specification with its rooms." });
    ctx.report("Finish schedule against the rooms", {
      page, summary: join.summary,
      matched: join.matched.map((m) => ({ row: m.row, room: m.mark, floor: rows[m.row - 1]?.floor })),
      unmatchedRows: join.unmatchedRows,
      unscheduled: join.unscheduled,
    });
    ctx.label(`finish schedule: ${join.matched.length} of ${join.rowCount} rows match a room, ${join.unmatchedRows.length} unmatched`);
  },
});
