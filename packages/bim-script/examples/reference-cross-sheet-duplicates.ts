/**
 * Cross-sheet duplicate detection across two registered PDFs on the same level: an overall floor plan at 100 mm/pt
 * and a 4x enlarged plan at 25 mm/pt registered over the same room and partition. Both sheets measure the same room
 * area (with a shaft deduction) and the same partition length. `documents.referenceMeasurementDuplicates` flags both
 * overlapping pairs without silently dropping either measurement. The script then records the reviewer's explicit
 * decision (`documents.decideReferenceDuplicate`) to keep the enlarged plan's room area and keep both linear runs as
 * distinct scopes, and reads the updated `documents.quantityHandoff` totals. Native model quantities never change.
 */
import { building, defineScript, documents, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true },
  parameters: {},
  run(ctx) {
    const overallDigest = "sha256:" + "1b2c".repeat(16);
    const enlargedDigest = "sha256:" + "3d4e".repeat(16);
    const levelId = ctx.model.levels()[0]?.id ?? building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
    const overallId = ctx.id("overall-plan");
    const enlargedId = ctx.id("enlarged-plan");

    ctx.label("Detect and decide overlapping PDF takeoff measurements across overall and enlarged plans");
    ctx.note({
      publicNote:
        "Linked synthetic overall and enlarged PDF plans on the same level, flagged overlapping room area and partition length measurements, and recorded reviewed duplicate decisions for quantity handoff.",
    });

    // Place and register the overall plan (100 mm/pt, origin at model (0, 0))
    ctx.edit({
      type: "place_underlay",
      underlayId: overallId,
      levelId,
      opacityPct: 0,
      source: {
        format: "pdf",
        provider: "example.synthetic",
        ref: "overall-plan-l1",
        name: "A-101 Overall Floor Plan",
        page: 1,
        sourceDigest: overallDigest,
      },
    });
    documents.calibrateUnderlay(ctx, {
      underlayId: overallId,
      expectedDigest: overallDigest,
      calibration: { method: "two_points", a: { x: 0, y: 0 }, b: { x: 100, y: 0 }, distanceMm: 10_000 },
      modelAt: { x: 0, y: 0 },
    });

    // Place and register the enlarged plan (25 mm/pt = 4x larger, origin at model (2000, 1000))
    ctx.edit({
      type: "place_underlay",
      underlayId: enlargedId,
      levelId,
      opacityPct: 0,
      source: {
        format: "pdf",
        provider: "example.synthetic",
        ref: "enlarged-plan-l1",
        name: "A-401 Enlarged Room Plan",
        page: 1,
        sourceDigest: enlargedDigest,
      },
    });
    documents.calibrateUnderlay(ctx, {
      underlayId: enlargedId,
      expectedDigest: enlargedDigest,
      calibration: { method: "two_points", a: { x: 0, y: 0 }, b: { x: 100, y: 0 }, distanceMm: 2_500 },
      modelAt: { x: 2_000, y: 1_000 },
    });

    const rect = (x0: number, y0: number, x1: number, y1: number) => [
      { x: x0, y: y0 },
      { x: x1, y: y0 },
      { x: x1, y: y1 },
      { x: x0, y: y1 },
    ];

    // Measure the same 5m x 4m room minus a 1m x 1m shaft (19 m² net) on both sheets
    const overallRoomId = documents.recordReferenceMeasurement(ctx, {
      underlayId: overallId,
      expectedDigest: overallDigest,
      expectedMmPerUnit: 100,
      pageSize: { x: 400, y: 300 },
      kind: "area",
      label: "Room 101 floor less shaft (A-101)",
      outlines: [rect(20, 10, 70, 50)],
      deductions: [rect(30, 20, 40, 30)],
    });
    const enlargedRoomId = documents.recordReferenceMeasurement(ctx, {
      underlayId: enlargedId,
      expectedDigest: enlargedDigest,
      expectedMmPerUnit: 25,
      pageSize: { x: 400, y: 300 },
      kind: "area",
      label: "Room 101 floor less shaft (A-401)",
      outlines: [rect(0, 0, 200, 160)],
      deductions: [rect(40, 40, 80, 80)],
    });

    // Measure the same 5m north partition wall on both sheets
    const overallWallId = documents.recordReferenceMeasurement(ctx, {
      underlayId: overallId,
      expectedDigest: overallDigest,
      expectedMmPerUnit: 100,
      pageSize: { x: 400, y: 300 },
      kind: "length",
      label: "Room 101 north wall (A-101)",
      points: [{ x: 20, y: 50 }, { x: 70, y: 50 }],
    });
    const enlargedWallId = documents.recordReferenceMeasurement(ctx, {
      underlayId: enlargedId,
      expectedDigest: enlargedDigest,
      expectedMmPerUnit: 25,
      pageSize: { x: 400, y: 300 },
      kind: "length",
      label: "Room 101 north wall base trim (A-401)",
      points: [{ x: 0, y: 160 }, { x: 200, y: 160 }],
    });

    // Step 1: Detect cross-sheet overlaps before deciding (neither measurement is auto-dropped)
    const before = documents.referenceMeasurementDuplicates(ctx, {
      lengthLateralTolerance: units.mm(150),
    });
    const handoffBefore = documents.quantityHandoff(ctx);
    ctx.report("Duplicates before decision", {
      unresolvedCount: before.unresolvedCount,
      complete: before.complete,
      activeAreaM2: Math.round(handoffBefore.referenceSummary.active.areaM2 * 100) / 100,
      activeLengthM: Math.round(handoffBefore.referenceSummary.active.lengthM * 100) / 100,
      pairs: before.pairs.map((p) => ({
        kind: p.kind,
        overlap: Math.round(p.overlap.value * 100) / 100,
        overlapRatio: Math.round(p.overlapRatio * 100) / 100,
        status: p.status,
      })),
    });

    // Step 2: Record explicit human decisions for both overlapping pairs
    const areaPair = before.pairs.find((p) => p.kind === "area");
    const lengthPair = before.pairs.find((p) => p.kind === "length");
    if (!areaPair || !lengthPair) throw new Error("Expected overlapping area and length pairs.");

    documents.decideReferenceDuplicate(ctx, {
      first: { underlayId: overallId, measurementId: overallRoomId },
      second: { underlayId: enlargedId, measurementId: enlargedRoomId },
      decision: "count_primary",
      primary: { underlayId: enlargedId, measurementId: enlargedRoomId },
      reason: "A-401 enlarged plan supersedes A-101 overall plan for Room 101 floor area.",
      decidedBy: "Lead Estimator",
      citation: "Sheet A-401 callout 1/A-101",
      expectedBasisDigest: areaPair.basisDigest,
    });

    documents.decideReferenceDuplicate(ctx, {
      first: { underlayId: overallId, measurementId: overallWallId },
      second: { underlayId: enlargedId, measurementId: enlargedWallId },
      decision: "keep_both",
      reason: "A-101 measures partition framing length while A-401 measures finish base trim on the same line.",
      decidedBy: "Lead Estimator",
      expectedBasisDigest: lengthPair.basisDigest,
    });

    // Step 3: Read updated quantity handoff — excluded area is omitted from active totals with full audit trail
    const handoffAfter = documents.quantityHandoff(ctx);
    ctx.report("Quantity handoff after decisions", {
      unresolvedCount: handoffAfter.referenceDuplicates.unresolvedCount,
      resolvedCount: handoffAfter.referenceDuplicates.resolvedCount,
      activeAreaM2: Math.round(handoffAfter.referenceSummary.active.areaM2 * 100) / 100,
      activeLengthM: Math.round(handoffAfter.referenceSummary.active.lengthM * 100) / 100,
      excludedCount: handoffAfter.referenceSummary.excludedByDuplicateDecision.count,
      excludedAreaM2: Math.round(handoffAfter.referenceSummary.excludedByDuplicateDecision.areaM2 * 100) / 100,
    });
  },
});
