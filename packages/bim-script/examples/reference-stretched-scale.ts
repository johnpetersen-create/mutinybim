/**
 * Calibrate a stretched PDF scan with independent X and Y scales and an independent diagonal check, then calibrate a
 * stretched mixed-scale detail region on the same page and measure both a diagonal length and a multi-part area with a
 * shaft deduction. Measurements stay pending until reviewed and never add to model quantities.
 */
import { building, defineScript, documents, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true },
  parameters: {},
  run(ctx) {
    const digest = "sha256:" + "9a4c".repeat(16);
    const pageSize = { x: 400, y: 300 };
    const levelId = ctx.model.levels()[0]?.id ?? building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
    const underlayId = ctx.id("stretched-scan");

    ctx.edit({
      type: "place_underlay", underlayId, levelId, opacityPct: 0,
      source: { format: "pdf", provider: "example.synthetic", ref: "stretched-scan", name: "Stretched scan sheet", page: 1, sourceDigest: digest },
    });

    // Main plan: X = 100 mm/unit (10 m over 100 pt), Y = 104 mm/unit (10.4 m over 100 pt), verified on the diagonal.
    documents.calibrateUnderlay(ctx, {
      underlayId, expectedDigest: digest,
      calibration: {
        method: "two_points",
        a: { x: 10, y: 10 }, b: { x: 110, y: 10 }, distanceMm: 10_000,
        calibrationY: { a: { x: 10, y: 10 }, b: { x: 10, y: 110 }, distanceMm: 10_400 },
        diagonal: { a: { x: 10, y: 10 }, b: { x: 110, y: 110 }, distanceMm: 14_428, toleranceMm: 1 },
      },
    });

    // Inset detail on the same scanned sheet: 5x larger, also stretched 5% vertically (X = 20, Y = 21 mm/unit).
    documents.calibrateReferenceRegion(ctx, {
      underlayId, regionId: "detail-inset", name: "Detail 4", expectedDigest: digest, pageSize,
      rect: { min: { x: 220, y: 120 }, max: { x: 380, y: 280 } },
      a: { x: 230, y: 130 }, b: { x: 280, y: 130 }, distanceMm: 1000,
      calibrationY: { a: { x: 230, y: 130 }, b: { x: 230, y: 180 }, distanceMm: 1050 },
      diagonal: { a: { x: 230, y: 130 }, b: { x: 280, y: 180 }, distanceMm: 1450, toleranceMm: 1 },
    });

    const rect = (x0: number, y0: number, x1: number, y1: number) => [
      { x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 },
    ];
    ctx.label("Calibrate a stretched scan and record corrected takeoff measurements");
    ctx.note({ publicNote: "Calibrated X and Y scales with a diagonal check and recorded corrected PDF takeoff measurements for review." });

    // On the main plan: 100 x 50 pt slab minus a 20 x 10 pt shaft -> (52 - 2.08) = 49.92 m2.
    const slabId = documents.recordReferenceMeasurement(ctx, {
      underlayId, expectedDigest: digest, expectedMmPerUnit: 100, expectedMmPerUnitY: 104, pageSize,
      kind: "area", label: "Stretched slab less shaft",
      outlines: [rect(10, 20, 110, 70)], deductions: [rect(20, 30, 40, 40)],
    });

    // Inside Detail 4: 30 x 40 pt diagonal -> hypot(30*20, 40*21) = hypot(600, 840) = 1.032 m.
    const detail = documents.referenceRegions(ctx, underlayId).find((r) => r.name === "Detail 4");
    if (!detail || detail.mmPerUnitY === null) throw new Error("Detail 4 stretched region is missing.");
    const braceId = documents.recordReferenceMeasurement(ctx, {
      underlayId, expectedDigest: digest, expectedMmPerUnit: detail.mmPerUnit, expectedMmPerUnitY: detail.mmPerUnitY, pageSize,
      kind: "length", label: "Detail 4 diagonal brace",
      points: [{ x: 240, y: 160 }, { x: 270, y: 200 }],
    });

    const slab = documents.referenceMeasurement(ctx, underlayId, slabId);
    const brace = documents.referenceMeasurement(ctx, underlayId, braceId);
    if (!slab || !brace) throw new Error("Measurements were not recorded.");
    ctx.report("Stretched scan takeoff", {
      slabNetM2: Math.round(units.in_(slab.quantity, "m2") * 100) / 100,
      slabGrossM2: slab.gross ? Math.round(units.in_(slab.gross, "m2") * 100) / 100 : null,
      slabDeductedM2: slab.deducted ? Math.round(units.in_(slab.deducted, "m2") * 100) / 100 : null,
      detailRegion: brace.region?.name ?? null,
      detailScale: detail.scale,
      detailBraceM: Math.round(units.in_(brace.quantity, "m") * 1000) / 1000,
      review: slab.review,
    });
  },
});
