/**
 * A detail drawn at its own scale on a linked PDF page (Showcase sheet G-956). The synthetic page on Level 2 has a
 * plan, calibrated from its 10 m bar, and Detail 3, drawn five times larger and named as a region calibrated from its
 * own 1 m bar. The script reads the page's regions and measures shaft S1's width inside Detail 3 at the detail's
 * scale. A measurement that crossed the detail's edge would be refused. It stays pending until a person reviews it,
 * and it never changes the model's own quantities. On a model without that page, the script links the same synthetic
 * page to the first level and names the region first.
 */
import { building, defineScript, documents, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, ids: ["underlay-g956-plan-and-detail"] },
  parameters: {},
  run(ctx) {
    // The page's saved digest and size. Points are page units from the lower left.
    const digest = "sha256:" + "5e1c".repeat(16);
    const pageSize = { x: 320, y: 160 };
    let underlayId = "underlay-g956-plan-and-detail";
    if (ctx.model.find(underlayId)?.kind !== "drawing_underlay") {
      const levelId = ctx.model.levels()[0]?.id ?? building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
      underlayId = ctx.id("plan-and-detail");
      ctx.edit({
        type: "place_underlay", underlayId, levelId, opacityPct: 0,
        source: { format: "pdf", provider: "example.synthetic", ref: "plan-and-detail", name: "Synthetic plan and detail", page: 1, sourceDigest: digest },
      });
      // The plan's 10 m bar is 100 page units long.
      ctx.edit({ type: "calibrate_underlay", underlayId, expectedDigest: digest, calibration: { method: "two_points", a: { x: 20, y: 10 }, b: { x: 120, y: 10 }, distanceMm: 10_000 } });
      // Detail 3's 1 m bar is 50 page units long.
      documents.calibrateReferenceRegion(ctx, {
        underlayId, regionId: "g956-detail-3", name: "Detail 3", expectedDigest: digest, pageSize,
        rect: { min: { x: 200, y: 10 }, max: { x: 310, y: 140 } }, a: { x: 215, y: 22 }, b: { x: 265, y: 22 }, distanceMm: 1000,
      });
    }
    const detail = documents.referenceRegions(ctx, underlayId).find((r) => r.name === "Detail 3");
    if (!detail) throw new Error("The page has no Detail 3 region.");
    ctx.label("Measure shaft S1's width inside Detail 3, at the detail's scale");
    ctx.note({ publicNote: "Recorded shaft S1's width from Detail 3 of the linked page, at the detail's own scale, for review." });
    const id = documents.recordReferenceMeasurement(ctx, {
      underlayId, expectedDigest: digest, expectedMmPerUnit: detail.mmPerUnit, pageSize,
      kind: "length", label: "Shaft S1 width, in Detail 3 (script)", points: [{ x: 215, y: 40 }, { x: 285, y: 40 }],
    });
    const row = documents.referenceMeasurement(ctx, underlayId, id);
    if (!row) throw new Error("The measurement was not recorded.");
    ctx.report("Shaft S1 width from Detail 3", {
      region: row.region?.name ?? null, scale: detail.scale, mmPerPageUnit: detail.mmPerUnit,
      widthM: Math.round(units.in_(row.quantity, "m") * 1000) / 1000, review: row.review,
    });
  },
});
