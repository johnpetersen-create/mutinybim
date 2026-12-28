/**
 * Structural details under graphic styles: a pad footing, a wall on a strip footing, and a slab on grade, each drawn as
 * native regions that name a stored graphic style, placed on sheet S-501.
 *
 * `drafting.graphicStyle` stores two styles once: cast-in-place concrete (opaque white under a heavy cut outline)
 * and earth fill (a hatch under a medium outline). Items name a style with `style`. An item's own `weight`, `pattern`,
 * `tone` or fill still wins over the style; an item that names no style draws as it always did. The projection pen
 * styles the grade line and the centerline. Run with `npm run example -- structural-detail-styles`.
 */
import { defineScript, units, documents, drafting } from "@permitzip/bim-script";

const inch = units.in;
const pt = (x: number, y: number) => ({ x: inch(x), y: inch(y) });

export default defineScript({
  kind: "layout",
  reads: {},
  parameters: {},
  run(ctx) {
    const concrete = drafting.graphicStyle(ctx, { name: "Cast-in-place concrete", fill: "opaque", cutPen: "heavy" });
    const earth = drafting.graphicStyle(ctx, { name: "Earth", fill: "hatch", hatch: "earth", cutPen: "medium", tone: "halftone" });
    const grade = drafting.graphicStyle(ctx, { name: "Grade line", projectionPen: "wide" });
    const center = drafting.graphicStyle(ctx, { name: "Centerline", projectionPen: "thin", linePattern: "center" });

    // 1. Pad footing with a pedestal: two regions, each its own outline.
    const pad = drafting.view(ctx, { name: "PAD FOOTING WITH PEDESTAL", scale: 24, discipline: "structure" });
    drafting.region(ctx, { view: pad, rect: { at: pt(-30, -30), width: inch(60), height: inch(30) }, style: earth });
    drafting.region(ctx, { view: pad, rect: { at: pt(-24, -18), width: inch(48), height: inch(18) }, style: concrete });
    drafting.region(ctx, { view: pad, rect: { at: pt(-9, 0), width: inch(18), height: inch(30) }, style: concrete });
    drafting.line(ctx, { view: pad, from: pt(-40, 0), to: pt(-9, 0), style: grade });
    drafting.line(ctx, { view: pad, from: pt(0, -34), to: pt(0, 36), style: center });

    // 2. Wall on a strip footing: the wall and footing keep their own outlines at the interface.
    const wall = drafting.view(ctx, { name: "WALL ON STRIP FOOTING", scale: 24, discipline: "structure" });
    drafting.region(ctx, { view: wall, rect: { at: pt(-18, -12), width: inch(36), height: inch(12) }, style: concrete });
    drafting.region(ctx, { view: wall, rect: { at: pt(-6, 0), width: inch(12), height: inch(36) }, style: concrete });
    drafting.line(ctx, { view: wall, from: pt(-30, 0), to: pt(-6, 0), style: grade });
    drafting.line(ctx, { view: wall, from: pt(6, 0), to: pt(30, 0), style: grade });

    // 3. Slab on grade over compacted fill, with one explicit override: this slab edge is drawn at the item's own weight.
    const slab = drafting.view(ctx, { name: "SLAB ON GRADE", scale: 12, discipline: "structure" });
    drafting.region(ctx, { view: slab, rect: { at: pt(-36, -12), width: inch(72), height: inch(8) }, style: earth });
    drafting.region(ctx, { view: slab, rect: { at: pt(-36, -4), width: inch(72), height: inch(5) }, style: concrete, weight: "wide" });

    for (const view of [pad, wall, slab]) drafting.fitCrop(ctx, view, { margin: inch(0.35) });

    const sheet = documents.sheet(ctx, { number: "S-501", name: "STRUCTURAL DETAILS", discipline: "structure" });
    documents.place(ctx, sheet, pad, { x: inch(8), y: inch(15) });
    documents.place(ctx, sheet, wall, { x: inch(20), y: inch(15) });
    documents.place(ctx, sheet, slab, { x: inch(14), y: inch(6) });
    ctx.label("Structural details S-501 under graphic styles");
  },
});
