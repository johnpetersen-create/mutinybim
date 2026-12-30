/**
 * Structural details under graphic styles: a pad footing, a wall on a strip footing, and a slab on grade, placed on
 * sheet S-501. Each item names a style that says what it is, and no line width is given.
 *
 * The built-in structural styles (`struct.cut-outline`, `struct.finished-grade`, `struct.secondary`, ...) need no
 * `drafting.graphicStyle` call. Store a style only for a look they don't have, such as the centerline here, and give
 * it a `lineRole` so it still takes a profile width. An item's own `weight`, `pattern`, `tone` or fill wins over its
 * style. Run with `npm run example -- structural-detail-styles`.
 */
import { defineScript, units, documents, drafting } from "@permitzip/bim-script";

const inch = units.in;
const pt = (x: number, y: number) => ({ x: inch(x), y: inch(y) });

export default defineScript({
  kind: "layout",
  reads: {},
  parameters: {},
  run(ctx) {
    const center = drafting.graphicStyle(ctx, { name: "Centerline", projectionPen: "thin", linePattern: "center", lineRole: "annotation" });
    // Cast-in-place concrete: the built-in cut outline over an opaque white fill the region states itself.
    const concrete = { style: "struct.cut-outline", hatch: "solid", grey: 1 } as const;
    const earth = { style: "struct.secondary", hatch: "earth", tone: "halftone" } as const;
    const grade = "struct.finished-grade";

    // 1. Pad footing with a pedestal: two regions, each its own outline.
    const pad = drafting.view(ctx, { name: "PAD FOOTING WITH PEDESTAL", scale: 24, discipline: "structure" });
    drafting.region(ctx, { view: pad, rect: { at: pt(-30, -30), width: inch(60), height: inch(30) }, ...earth });
    drafting.region(ctx, { view: pad, rect: { at: pt(-24, -18), width: inch(48), height: inch(18) }, ...concrete });
    drafting.region(ctx, { view: pad, rect: { at: pt(-9, 0), width: inch(18), height: inch(30) }, ...concrete });
    drafting.line(ctx, { view: pad, from: pt(-40, 0), to: pt(-9, 0), style: grade });
    drafting.line(ctx, { view: pad, from: pt(0, -34), to: pt(0, 36), style: center });

    // 2. Wall on a strip footing: the wall and footing keep their own outlines at the interface.
    const wall = drafting.view(ctx, { name: "WALL ON STRIP FOOTING", scale: 24, discipline: "structure" });
    drafting.region(ctx, { view: wall, rect: { at: pt(-18, -12), width: inch(36), height: inch(12) }, ...concrete });
    drafting.region(ctx, { view: wall, rect: { at: pt(-6, 0), width: inch(12), height: inch(36) }, ...concrete });
    drafting.line(ctx, { view: wall, from: pt(-30, 0), to: pt(-6, 0), style: grade });
    drafting.line(ctx, { view: wall, from: pt(6, 0), to: pt(30, 0), style: grade });

    // 3. Slab on grade over compacted fill, with one explicit override: this slab edge is drawn at the item's own weight.
    const slab = drafting.view(ctx, { name: "SLAB ON GRADE", scale: 12, discipline: "structure" });
    drafting.region(ctx, { view: slab, rect: { at: pt(-36, -12), width: inch(72), height: inch(8) }, ...earth });
    drafting.region(ctx, { view: slab, rect: { at: pt(-36, -4), width: inch(72), height: inch(5) }, ...concrete, weight: "wide" });

    for (const view of [pad, wall, slab]) drafting.fitCrop(ctx, view, { margin: inch(0.35) });

    const sheet = documents.sheet(ctx, { number: "S-501", name: "STRUCTURAL DETAILS", discipline: "structure" });
    documents.place(ctx, sheet, pad, { x: inch(8), y: inch(15) });
    documents.place(ctx, sheet, wall, { x: inch(20), y: inch(15) });
    documents.place(ctx, sheet, slab, { x: inch(14), y: inch(6) });
    ctx.label("Structural details S-501 under graphic styles");
  },
});
