// SPDX-License-Identifier: Apache-2.0
// A precast piece-mark schedule: one row per mark with its count, and the summed length and volume of its pieces.
import { building, defineScript, documents, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["column", "view"] },
  run(ctx) {
    ctx.note({ publicNote: "Schedule precast columns by piece mark with the summed volume on each grouped row." });
    const level = building.level(ctx, { name: "Level 1", elevation: units.ft(0) });
    const side = units.in(24);
    // PC-1: three 12 ft pieces and one cast 1 in. taller, so its members differ only slightly. PC-2: two 10 ft pieces.
    const pieces = [
      { mark: "PC-1", x: 0, height: units.ft(12) },
      { mark: "PC-1", x: 30, height: units.ft(12) },
      { mark: "PC-1", x: 60, height: units.ft(12) },
      { mark: "PC-1", x: 90, height: units.in(145) },
      { mark: "PC-2", x: 0, height: units.ft(10) },
      { mark: "PC-2", x: 30, height: units.ft(10) },
    ];
    for (const [i, p] of pieces.entries()) {
      building.column(ctx, { level, at: { x: units.ft(p.x), y: units.ft(p.mark === "PC-1" ? 0 : 30) }, width: side, depth: side, height: p.height,
        mark: p.mark, columnMaterial: "concrete", id: `pc-${i + 1}` });
    }
    // itemize: false + groups: one row per mark. totals: true gives every field that adds (length, volume) a total,
    // and a total column shows the aggregate of its pieces on each grouped row instead of <varies>.
    const schedule = documents.schedule(ctx, { name: "Precast Piece Marks", classes: ["struct.column"], columns: ["mark", "qto.length", "qto.volume"],
      groups: ["mark"], sort: ["mark"], itemize: false, totals: true });
    const { rows, totals } = documents.scheduleRows(ctx, schedule);
    const byMark = Object.fromEntries(rows.map((row) => [row.cells.mark, row]));
    // Each grouped row sums its own pieces: PC-1 is 3 × 12 ft + 145 in. of 2 ft × 2 ft section.
    const expected = { "PC-1": (units.ft(36).value + units.in(145).value) * side.value * side.value, "PC-2": units.ft(20).value * side.value * side.value };
    for (const [mark, volume] of Object.entries(expected)) {
      const got = byMark[mark]?.cells.qto_volume;
      if (typeof got !== "number" || Math.abs(got - volume) > 1e-9) throw new Error(`${mark}: expected the summed volume ${volume} m3 on its grouped row, got ${String(got)}.`);
    }
    ctx.label("Create a precast piece-mark schedule");
    ctx.report("Piece marks", {
      rows: rows.map((row) => ({ mark: row.cells.mark, count: row.cells.count, length: row.display.qto_length, volume: row.display.qto_volume })),
      totalVolume: totals.qto_volume,
    });
  },
});
