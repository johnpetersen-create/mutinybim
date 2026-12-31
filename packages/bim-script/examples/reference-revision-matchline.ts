/**
 * Align two revisions of a linked PDF sheet using landmarks (detecting shift, scale drift, and anisotropic stretch
 * while projecting existing reference measurements without mutating them), then verify the world-space match line
 * between two adjacent registered plan sheets (both a clean seam and a shifted seam with gap and tie-point residuals).
 */
import { building, defineScript, documents, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true },
  parameters: {},
  run(ctx) {
    const digestA = "sha256:" + "1a2b".repeat(16);
    const digestB = "sha256:" + "3c4d".repeat(16);
    const digestWest = "sha256:" + "5e6f".repeat(16);
    const digestEast = "sha256:" + "7081".repeat(16);
    const pageSize = { x: 400, y: 300 };
    const levelId = ctx.model.levels()[0]?.id ?? building.level(ctx, { name: "Level 1", elevation: units.mm(0) });

    // 1. Place and calibrate Rev A and Rev B of a reference PDF sheet (50 mm per page point).
    const revA = ctx.id("plan-rev-a");
    const revB = ctx.id("plan-rev-b");
    ctx.edit({
      type: "place_underlay", underlayId: revA, levelId, opacityPct: 0,
      source: { format: "pdf", provider: "example.synthetic", ref: "plan-rev-a", name: "Plan Sheet Rev A", page: 1, sourceDigest: digestA },
    });
    ctx.edit({
      type: "place_underlay", underlayId: revB, levelId, opacityPct: 0,
      source: { format: "pdf", provider: "example.synthetic", ref: "plan-rev-b", name: "Plan Sheet Rev B", page: 1, sourceDigest: digestB },
    });
    documents.calibrateUnderlay(ctx, {
      underlayId: revA, expectedDigest: digestA,
      calibration: { method: "two_points", a: { x: 0, y: 0 }, b: { x: 100, y: 0 }, distanceMm: 5000 },
    });
    documents.calibrateUnderlay(ctx, {
      underlayId: revB, expectedDigest: digestB,
      calibration: { method: "two_points", a: { x: 0, y: 0 }, b: { x: 100, y: 0 }, distanceMm: 5000 },
    });

    // Record a pending reference measurement on Rev A (never altered by alignment).
    const measId = documents.recordReferenceMeasurement(ctx, {
      underlayId: revA, expectedDigest: digestA, expectedMmPerUnit: 50, pageSize,
      kind: "area", label: "Zone 1 slab on Rev A",
      points: [{ x: 20, y: 20 }, { x: 120, y: 20 }, { x: 120, y: 100 }, { x: 20, y: 100 }],
    });

    // Rev B shifted by (+12, +8) page points and stretched 2% vertically (scaleY = 1.02).
    const revisionAlign = documents.alignReferenceRevision(ctx, {
      baseUnderlayId: revA,
      revisedUnderlayId: revB,
      mode: "affine",
      tolerance: units.mm(25),
      landmarks: [
        { label: "A-1", base: { x: 0, y: 0 }, revised: { x: 12, y: 8 } },
        { label: "B-1", base: { x: 200, y: 0 }, revised: { x: 212, y: 8 } },
        { label: "B-2", base: { x: 200, y: 150 }, revised: { x: 212, y: 161 } },
        { label: "A-2", base: { x: 0, y: 150 }, revised: { x: 12, y: 161 } },
      ],
      measurementIds: [measId],
    });

    // 2. Place two adjacent registered sheets (West and East) meeting at world x = 10,000 mm.
    const west = ctx.id("sheet-west");
    const eastClean = ctx.id("sheet-east-clean");
    const eastShifted = ctx.id("sheet-east-shifted");
    ctx.edit({
      type: "place_underlay", underlayId: west, levelId, opacityPct: 0,
      source: { format: "pdf", provider: "example.synthetic", ref: "sheet-west", name: "Plan West", page: 1, sourceDigest: digestWest },
    });
    ctx.edit({
      type: "place_underlay", underlayId: eastClean, levelId, opacityPct: 0,
      source: { format: "pdf", provider: "example.synthetic", ref: "sheet-east-clean", name: "Plan East (Aligned)", page: 1, sourceDigest: digestEast },
    });
    ctx.edit({
      type: "place_underlay", underlayId: eastShifted, levelId, opacityPct: 0,
      source: { format: "pdf", provider: "example.synthetic", ref: "sheet-east-shifted", name: "Plan East (Shifted)", page: 1, sourceDigest: digestEast },
    });

    // West covers x = [0..10,000 mm] via 200 page units at 50 mm/unit.
    documents.calibrateUnderlay(ctx, {
      underlayId: west, expectedDigest: digestWest, modelAt: { x: 0, y: 0 },
      calibration: { method: "two_points", a: { x: 0, y: 0 }, b: { x: 200, y: 0 }, distanceMm: 10_000 },
    });
    // Clean East starts flush at world x = 10,000 mm.
    documents.calibrateUnderlay(ctx, {
      underlayId: eastClean, expectedDigest: digestEast, modelAt: { x: 10_000, y: 0 },
      calibration: { method: "two_points", a: { x: 0, y: 0 }, b: { x: 200, y: 0 }, distanceMm: 10_000 },
    });
    // Shifted East starts at world x = 10,060 mm (60 mm gap) and y = 15 mm (15 mm longitudinal shift).
    documents.calibrateUnderlay(ctx, {
      underlayId: eastShifted, expectedDigest: digestEast, modelAt: { x: 10_060, y: 15 },
      calibration: { method: "two_points", a: { x: 0, y: 0 }, b: { x: 200, y: 0 }, distanceMm: 10_000 },
    });

    const matchLineA = { start: { x: 200, y: 0 }, end: { x: 200, y: 160 } };
    const matchLineB = { start: { x: 0, y: 0 }, end: { x: 0, y: 160 } };
    const tiePoints = [
      { label: "Grid 1", sheetA: { x: 200, y: 40 }, sheetB: { x: 0, y: 40 } },
      { label: "Grid 2", sheetA: { x: 200, y: 120 }, sheetB: { x: 0, y: 120 } },
    ];

    const cleanMatch = documents.checkReferenceMatchLine(ctx, {
      sheetAId: west, sheetBId: eastClean,
      matchLineA, matchLineB,
      sheetAInterior: { x: 100, y: 80 }, sheetBInterior: { x: 100, y: 80 },
      tiePoints,
      gapOverlapTolerance: units.mm(25), angleToleranceDeg: 0.5, tiePointTolerance: units.mm(25),
    });

    const shiftedMatch = documents.checkReferenceMatchLine(ctx, {
      sheetAId: west, sheetBId: eastShifted,
      matchLineA, matchLineB,
      sheetAInterior: { x: 100, y: 80 }, sheetBInterior: { x: 100, y: 80 },
      tiePoints,
      gapOverlapTolerance: units.mm(25), angleToleranceDeg: 0.5, tiePointTolerance: units.mm(25),
    });

    ctx.label("Align PDF revisions and check adjacent sheet match lines");
    ctx.note({ publicNote: "Aligned two PDF sheet revisions with affine landmarks and checked adjacent sheet match lines." });

    ctx.report("Revision alignment", {
      status: revisionAlign.status,
      scaleX: revisionAlign.scaleX,
      scaleY: revisionAlign.scaleY,
      stretchPct: revisionAlign.stretchPct,
      anisotropicStretch: revisionAlign.anisotropicStretch,
      maxResidualMm: revisionAlign.maxResidualMm,
      mappedMeasurementCount: revisionAlign.mappedMeasurements.length,
    });
    ctx.report("Match-line checks", {
      cleanStatus: cleanMatch.status,
      cleanSeamKind: cleanMatch.metrics?.seamKind ?? null,
      cleanBandMm: cleanMatch.metrics?.bandMm ?? null,
      shiftedStatus: shiftedMatch.status,
      shiftedSeamKind: shiftedMatch.metrics?.seamKind ?? null,
      shiftedGapMm: shiftedMatch.metrics?.gapMm ?? null,
      shiftedLongitudinalMm: shiftedMatch.metrics?.longitudinalShiftMm ?? null,
    });
  },
});
