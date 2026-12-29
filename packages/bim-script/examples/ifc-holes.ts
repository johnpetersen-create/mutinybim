// SPDX-License-Identifier: Apache-2.0
/**
 * Run with npm run example -- ifc-holes --showcase
 *
 * Lists the holes an imported wall and slab came in with. Showcase sheet G-914
 * has a wall and a floor slab from another tool's IFC file whose openings
 * nothing fills: a pass-through, a services hole, a doorway and a niche in the
 * wall, and a shaft and an L-shaped stair hole in the slab. The wall's openings
 * come in as its own (a plain `opening`, each with the GlobalId of the file's
 * opening element), except the niche: it stops part way through, so it is a
 * recess in one face. So does a rebate along the wall's foot, which the file
 * cuts out of the wall's own shape. The slab's come in as holes in it.
 *
 * `ifc.holes` reads both: a wall's holes along it and above its base, a slab's
 * as corners in plan. `building.wallRecesses` reads the niche and rebate; their lengths are
 * reported here in mm, like the holes. On an empty model they aren't there, so
 * the script reports that and stops. Makes no edits.
 */
import { building, defineScript, ifc } from "@permitzip/bim-script";

const WALL = "imp.showcase-ifc-holes.3hOlEsWaLl0dQX3x8vUa1L";
const SLAB = "imp.showcase-ifc-holes.3hOlEsSlAb0dQX3x8vUa1L";

export default defineScript({
  kind: "layout",
  reads: { kinds: ["wall", "opening", "slab", "element_type"] },
  parameters: {},
  run(ctx) {
    if (!ctx.model.find(WALL) || !ctx.model.find(SLAB)) {
      ctx.report("No imported wall or slab", "This model has no imported wall W-IFC-2 or floor F-IFC-1. Run with --showcase.");
      return;
    }
    const wall = ifc.holes(ctx, WALL);
    ctx.report("Wall openings", wall.holes.map((h) => ({ kind: h.openingType, globalId: h.ifcGlobalId, from: h.from, to: h.to, bottom: h.bottom, top: h.top })));
    const mm = (m: { readonly value: number } | undefined) => (m ? Math.round(m.value * 1e4) / 10 : null);
    const cuts = building.wallRecesses(ctx, WALL);
    ctx.report("Wall recesses", cuts.recesses.map((r) => ({ id: r.id, face: r.face, from: mm(r.from), to: mm(r.to), bottom: mm(r.bottom), top: mm(r.top), depth: mm(r.depth) })));
    const slab = ifc.holes(ctx, SLAB);
    ctx.report("Slab holes", slab.holes.map((h) => ({ corners: h.corners?.length, areaM2: h.areaM2 })));
  },
});
