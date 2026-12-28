// SPDX-License-Identifier: Apache-2.0
/**
 * Lay out the structural drawing set in its reading order: general notes, a
 * structure-only 3D view, plans from the foundation to the roof, elevations,
 * foundation details, masonry and cold-formed steel, then steel from the base
 * plates up. A sheet whose number is taken is left as it is.
 *
 * The building here is synthetic. The detail sheets start empty.
 *
 * Run it: `npm run example -- structural-sheet-set`.
 */
import { building, defineScript, structural, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["view", "sheet", "viewport"] },
  parameters: {},
  run(ctx) {
    const ground = building.level(ctx, { name: "Sheet set foundation", elevation: units.ft(0) });
    const roof = building.level(ctx, { name: "Sheet set roof", elevation: units.ft(14) });
    building.column(ctx, { level: ground, at: { x: units.ft(0), y: units.ft(0) }, section: "W10X33", height: units.ft(14) });

    const set = structural.sheetSet(ctx, { levels: [ground, roof], materials: ["cmu", "cfs", "steel"] });
    ctx.report("Structural sheet set", set.sheets.map((s) => `${s.number} ${s.name}${s.created ? "" : " (already there)"}`));
    ctx.label("Lay out the structural sheet set");
  },
});
