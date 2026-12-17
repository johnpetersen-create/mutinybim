/**
 * Precast framing tags: one tag per piece on a parking-deck framing plan.
 *
 * The script models one bay of a precast parking deck. Two lines of
 * inverted tee (IT) girders sit on columns, and double tees (DT) span 60 ft
 * between them. Each DT is three model elements that share its piece mark:
 * a 12 ft flange (a slab) and two stems (beams) 5 ft apart. Then it tags
 * every DT, IT and column on a framing plan with documents.autoTag:
 *
 * - members print their piece mark (`values.mark`);
 * - `dedupeBy: "mark"` gives each piece one tag, so a DT is labelled once,
 *   not once per stem and once more for its flange;
 * - a beam's tag sits at midspan, clear of the stems beside it, the grid
 *   lines and the other tags.
 *
 * Piece marks must be unique per piece for `dedupeBy: "mark"`. If your
 * marks repeat for typical pieces, keep a unique value (say `piece`) on
 * each element and pass `dedupeBy: "piece"` instead.
 *
 * Run it: paste it to an assistant connected to the MutinyBIM tool server
 * ("run this script"), or `npm run example -- precast-framing-tags`.
 */
import { defineScript, units, building, documents } from "@permitzip/bim-script";

const ft = units.ft;
const at = (x: number, y: number) => ({ x: ft(x), y: ft(y) });

/** Double tees: 12 ft wide, spanning 60 ft east-west, four of them side by side. */
const DT_WIDTH = 12;
const SPAN = 60;
const DTS = 4;
/** Stems sit 2'-6" each side of the tee's centreline. */
const STEM_OFFSET = 2.5;

export default defineScript({
  kind: "layout",
  reads: { levels: true },
  parameters: {},
  run(ctx) {
    const level = building.level(ctx, { name: "Level 2", elevation: ft(10.5) });
    const bay = DT_WIDTH * DTS;

    // Grid lines along the girders (1, 2) and across the bay (A, B, C).
    building.grid(ctx, { level, from: at(0, -6), to: at(0, bay + 6), label: "1" });
    building.grid(ctx, { level, from: at(SPAN, -6), to: at(SPAN, bay + 6), label: "2" });
    for (const [i, y] of [0, bay / 2, bay].entries()) building.grid(ctx, { level, from: at(-6, y), to: at(SPAN + 6, y), label: "ABC"[i] });

    // Columns at the grid intersections, and IT girders between them on both lines.
    for (const [line, x] of [[1, 0], [2, SPAN]] as const) {
      for (const [i, y] of [0, bay / 2, bay].entries()) {
        building.column(ctx, { level, at: at(x, y), width: units.in(24), depth: units.in(24), height: ft(10), mark: `C${line}${"ABC"[i]}` });
      }
      for (const [i, [y0, y1]] of ([[0, bay / 2], [bay / 2, bay]] as const).entries()) {
        building.beam(ctx, { level, from: at(x, y0), to: at(x, y1), width: units.in(24), depth: units.in(34), mark: `IT-${line}${i + 1}` });
      }
    }

    // Double tees: a flange and two stems, all three with the tee's piece mark.
    for (let i = 0; i < DTS; i++) {
      const mark = `DT-${101 + i}`;
      const y0 = i * DT_WIDTH;
      const centre = y0 + DT_WIDTH / 2;
      building.floor(ctx, { level, points: [at(1, y0), at(SPAN - 1, y0), at(SPAN - 1, y0 + DT_WIDTH), at(1, y0 + DT_WIDTH)], thickness: units.in(4), spanDirectionDeg: 0, mark });
      for (const dy of [-STEM_OFFSET, STEM_OFFSET]) {
        building.beam(ctx, { level, from: at(1, centre + dy), to: at(SPAN - 1, centre + dy), width: units.in(8), depth: units.in(30), mark });
      }
    }

    // The framing plan, every DT, IT and column tagged once by its piece mark.
    const plan = documents.planView(ctx, { level, name: "Level 2 - Precast Framing", scale: 96, discipline: "structure" });
    const done = documents.autoTag(ctx, { view: plan, categories: ["beam", "column", "slab"], dedupeBy: "mark", leaders: "never" });
    const samePiece = done.skipped.filter((s) => s.code === "same_piece").length;
    const unplaced = done.skipped.filter((s) => s.code === undefined);
    ctx.report("Tags", { tagged: done.tagged, samePiece, unplaced: unplaced.map((s) => `${s.elementId}: ${s.reason}`) });

    const sheet = documents.sheet(ctx, { number: "S-201", name: "Level 2 precast framing plan" });
    documents.place(ctx, sheet, plan, { x: units.mm(300), y: units.mm(280) });

    ctx.label(`${done.tagged} piece marks on the Level 2 framing plan (${samePiece} elements share a tagged piece)`);
  },
});
