/**
 * An area taken from a linked PDF page in pieces, less its holes (Showcase sheet G-929). The synthetic floor plate
 * page on Level 2 has two wings and a shaft. One measurement records both wings as outlines and the shaft as a
 * deduction; the kernel measures it and keeps the gross and deducted areas beside the net. It stays pending until a
 * person reviews it, and it never changes the model's own quantities. On a model without that page, the script links
 * the same synthetic page to the first level first.
 */
import { building, defineScript, documents, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, ids: ["underlay-g929-floor-plate"] },
  parameters: {},
  run(ctx) {
    // The page's saved digest and its calibrated scale (one page unit is 100 mm). Points are page units from the lower left.
    const digest = "sha256:" + "7d3a".repeat(16);
    let underlayId = "underlay-g929-floor-plate";
    if (ctx.model.find(underlayId)?.kind !== "drawing_underlay") {
      const levelId = ctx.model.levels()[0]?.id ?? building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
      underlayId = ctx.id("floor-plate");
      ctx.edit({
        type: "place_underlay", underlayId, levelId, opacityPct: 0,
        source: { format: "pdf", provider: "example.synthetic", ref: "floor-plate", name: "Synthetic floor plate", page: 1, sourceDigest: digest },
      });
      ctx.edit({ type: "calibrate_underlay", underlayId, expectedDigest: digest, calibration: { method: "two_points", a: { x: 20, y: 8 }, b: { x: 120, y: 8 }, distanceMm: 10_000 } });
    }
    const rect = (x0: number, y0: number, x1: number, y1: number) => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
    ctx.label("Measure the floor plate from the linked page, less the shaft");
    ctx.note({ publicNote: "Recorded the floor plate area from the linked page, less the shaft, for review." });
    const id = documents.recordReferenceMeasurement(ctx, {
      underlayId, expectedDigest: digest, expectedMmPerUnit: 100, pageSize: { x: 300, y: 160 },
      kind: "area", label: "Floor plate less the shaft (script)",
      outlines: [rect(20, 20, 140, 120), rect(160, 20, 260, 100)],
      deductions: [rect(40, 40, 60, 70)],
    });
    const row = documents.referenceMeasurement(ctx, underlayId, id);
    if (!row) throw new Error("The measurement was not recorded.");
    const m2 = (m: typeof row.quantity | null) => m ? Math.round(units.in_(m, "m2") * 100) / 100 : null;
    ctx.report("Floor plate from the page", {
      outlines: row.outlines, deductions: row.deductions,
      grossM2: m2(row.gross), deductedM2: m2(row.deducted), netM2: m2(row.quantity), review: row.review,
    });
  },
});
