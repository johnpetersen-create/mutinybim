// SPDX-License-Identifier: Apache-2.0
/**
 * Lay out the structural drawing set in its reading order: general notes, a
 * structure-only 3D view, a plan of each level with structure, elevations,
 * foundation details, masonry and cold-formed steel, then steel from the base
 * plates up. A sheet whose number is taken keeps its saved number and title.
 *
 * The building here is synthetic. Elevation and detail sheets start empty.
 *
 * Run it: `npm run example -- structural-sheet-set`.
 */
import { building, defineScript, structural, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Show grid dimensions and structural member labels on a sample foundation and roof plan." },
  reads: { all: true },
  parameters: {},
  run(ctx) {
    const ground = building.level(ctx, { name: "Sheet set foundation", elevation: units.ft(0) });
    const roof = building.level(ctx, { name: "Sheet set roof", elevation: units.ft(14) });
    // Three 20 ft bays by two 18 ft bays, with a column and pad at every intersection.
    const at = (x: number, y: number) => ({ x: units.ft(x), y: units.ft(y) });
    const xs = [0, 20, 40, 60];
    const ys = [0, 18, 36];
    for (const [i, x] of xs.entries()) {
      building.grid(ctx, { level: ground, from: at(x, -8), to: at(x, 44), label: `X${i + 1}` });
      for (const [j, y] of ys.entries()) {
        if (i === 0) building.grid(ctx, { level: ground, from: at(-8, y), to: at(68, y), label: `Y${j + 1}` });
        const mark = 1 + i * ys.length + j;
        building.footing(ctx, { level: ground, at: at(x, y), width: units.ft(5), depth: units.ft(5), thickness: units.in(18), mark: `F${mark}` });
        building.column(ctx, { level: ground, at: at(x, y), section: "W10X33", height: units.ft(14), mark: `C${mark}` });
        if (i > 0) building.beam(ctx, { level: roof, from: at(x - 20, y), to: at(x, y), section: "W12X26", mark: `BX${mark}` });
        if (j > 0) building.beam(ctx, { level: roof, from: at(x, y - 18), to: at(x, y), section: "W12X26", mark: `BY${mark}` });
      }
    }

    const set = structural.sheetSet(ctx, { levels: [ground, roof], materials: ["cmu", "cfs", "steel"] });
    ctx.report("Structural sheet set", set.sheets.map((s) => `${s.number} ${s.name}${s.created ? "" : " (already there)"}`));
    ctx.label("Lay out the structural sheet set");
  },
});
