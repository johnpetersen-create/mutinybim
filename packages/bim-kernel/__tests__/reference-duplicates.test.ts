// SPDX-License-Identifier: Apache-2.0
import {
  commandSchema,
  detectReferenceMeasurementDuplicates,
  freezeQuantityHandoff,
  planCommit,
  quantityHandoff,
  REFERENCE_DUPLICATES_FEATURE,
  takeoffTotals,
  withUpgradePolicy,
  type Changeset,
  type Command,
  type DrawingUnderlay,
  type ModelState,
} from "../src";
import { commit, threeOffices, tryCommit } from "./q7-fixtures";

const digestOverall = `sha256:${"1a".repeat(32)}`;
const digestEnlarged = `sha256:${"2b".repeat(32)}`;
const digestUnreg = `sha256:${"3c".repeat(32)}`;
const digestRevised = `sha256:${"4d".repeat(32)}`;

const overallId = "pdf-overall";
const enlargedId = "pdf-enlarged";
const unregId = "pdf-unregistered";

const pageOverall = { x: 500, y: 400 };
const pageEnlarged = { x: 400, y: 300 };

const rect = (x0: number, y0: number, x1: number, y1: number) => [
  { x: x0, y: y0 },
  { x: x1, y: y0 },
  { x: x1, y: y1 },
  { x: x0, y: y1 },
];

/**
 * Sets up two registered PDF sheets on the first level:
 * - `pdf-overall`: 100 mm / page unit, source (0,0) -> model (0,0)
 * - `pdf-enlarged`: 25 mm / page unit (4x enlarged), source (0,0) -> model (2000, 1000)
 * So model box [2000..7000] x [1000..5000] (5m x 4m = 20 m²) corresponds to:
 * - on `pdf-overall`: [20..70] x [10..50]
 * - on `pdf-enlarged`: [0..200] x [0..160]
 */
function twoRegisteredSheets(): ModelState {
  let m = threeOffices();
  const level = Object.values(m.elements).find((e) => e.kind === "level")!;
  m = commit(m, {
    type: "place_underlay",
    underlayId: overallId,
    levelId: level.id,
    source: { format: "pdf", provider: "demo", ref: "overall-l1", page: 1, name: "A-101 Overall Plan", sourceDigest: digestOverall },
  });
  m = commit(m, {
    type: "calibrate_underlay",
    underlayId: overallId,
    expectedDigest: digestOverall,
    calibration: { method: "two_points", a: { x: 0, y: 0 }, b: { x: 100, y: 0 }, distanceMm: 10_000 },
    modelAt: { x: 0, y: 0 },
  });
  m = commit(m, {
    type: "place_underlay",
    underlayId: enlargedId,
    levelId: level.id,
    source: { format: "pdf", provider: "demo", ref: "enlarged-l1", page: 1, name: "A-401 Enlarged Plan", sourceDigest: digestEnlarged },
  });
  m = commit(m, {
    type: "calibrate_underlay",
    underlayId: enlargedId,
    expectedDigest: digestEnlarged,
    calibration: { method: "two_points", a: { x: 0, y: 0 }, b: { x: 100, y: 0 }, distanceMm: 2_500 },
    modelAt: { x: 2_000, y: 1_000 },
  });
  return m;
}

describe("cross-sheet reference measurement duplicates", () => {
  it("detects overlapping areas across two registered sheets at different scales and handles holes accurately", () => {
    let m = twoRegisteredSheets();
    // Overall sheet: 5m x 4m room (20 m²) minus 1m x 1m shaft at model [3000..4000] x [2000..3000] -> 19 m² net
    m = commit(m, {
      type: "record_reference_measurement",
      underlayId: overallId,
      measurementId: "m-room-overall",
      label: "Room 101 floor (overall)",
      expectedDigest: digestOverall,
      expectedMmPerUnit: 100,
      kind: "area",
      pageSize: pageOverall,
      outlines: [rect(20, 10, 70, 50)],
      deductions: [rect(30, 20, 40, 30)],
    });
    // Enlarged sheet: exact same room + same shaft (model [3000..4000] x [2000..3000] -> enlarged [40..80] x [40..80]) -> 19 m² net
    m = commit(m, {
      type: "record_reference_measurement",
      underlayId: enlargedId,
      measurementId: "m-room-enlarged",
      label: "Room 101 floor (enlarged)",
      expectedDigest: digestEnlarged,
      expectedMmPerUnit: 25,
      kind: "area",
      pageSize: pageEnlarged,
      outlines: [rect(0, 0, 200, 160)],
      deductions: [rect(40, 40, 80, 80)],
    });
    // Enlarged sheet: measurement strictly inside the shaft hole [40..80] x [40..80] -> 1 m² — must NOT overlap the room!
    m = commit(m, {
      type: "record_reference_measurement",
      underlayId: enlargedId,
      measurementId: "m-shaft-only",
      label: "Shaft opening inside hole",
      expectedDigest: digestEnlarged,
      expectedMmPerUnit: 25,
      kind: "area",
      pageSize: pageEnlarged,
      points: rect(42, 42, 78, 78),
    });

    const report = detectReferenceMeasurementDuplicates(m.elements);
    expect(report.complete).toBe(true);
    expect(report.unregisteredUnderlays).toEqual([]);
    expect(report.notComparedMeasurements).toEqual([]);
    expect(report.pairs).toHaveLength(1);
    const pair = report.pairs[0]!;
    expect(pair.kind).toBe("area");
    expect(pair.status).toBe("unresolved");
    expect(pair.overlap.value).toBeCloseTo(19, 4);
    expect(pair.overlapRatioFirst).toBeCloseTo(1, 4);
    expect(pair.overlapRatioSecond).toBeCloseTo(1, 4);
    expect(pair.overlapRatio).toBeCloseTo(1, 4);
    // m-shaft-only did NOT falsely overlap m-room-overall because of the hole!
    expect(report.pairs.some((p) => p.first.measurementId === "m-shaft-only" || p.second.measurementId === "m-shaft-only")).toBe(false);
  });

  it("detects overlapping lengths across registered sheets (including rotated/offset sheets) without flagging crossing or parallel-far runs", () => {
    let m = twoRegisteredSheets();
    // Rotate enlarged sheet 90° CCW around model (2000, 1000):
    // source (sx, sy) -> local (25*sx, 25*sy) -> rotated (-25*sy, +25*sx) + (2000, 1000)
    m = commit(m, { type: "edit_underlay", underlayId: enlargedId, rotationDeg: 90 });

    // Overall sheet: vertical run at x = 2000 mm, y = [1000..6000] (5 m) -> page (20, 10) to (20, 60)
    m = commit(m, {
      type: "record_reference_measurement",
      underlayId: overallId,
      measurementId: "len-overall",
      label: "North partition (overall)",
      expectedDigest: digestOverall,
      expectedMmPerUnit: 100,
      kind: "length",
      pageSize: pageOverall,
      points: [{ x: 20, y: 10 }, { x: 20, y: 60 }],
    });
    // Enlarged sheet (rotated 90°): source (0,0)->(120,0) maps to model (2000, 1000)->(2000, 4000) (3 m overlapping the 5 m run!)
    // Offset laterally by 50 mm (sy = -2 -> x = 2050 mm), within default 150 mm tolerance.
    m = commit(m, {
      type: "record_reference_measurement",
      underlayId: enlargedId,
      measurementId: "len-enlarged-overlap",
      label: "North partition segment (enlarged)",
      expectedDigest: digestEnlarged,
      expectedMmPerUnit: 25,
      kind: "length",
      pageSize: pageEnlarged,
      points: [{ x: 0, y: 2 }, { x: 120, y: 2 }],
    });
    // Enlarged sheet: perpendicular crossing line (sy = 0..80 at sx = 40 -> model y=2000, x=2000..0) -> MUST NOT flag
    m = commit(m, {
      type: "record_reference_measurement",
      underlayId: enlargedId,
      measurementId: "len-crossing",
      label: "Perpendicular crossing run",
      expectedDigest: digestEnlarged,
      expectedMmPerUnit: 25,
      kind: "length",
      pageSize: pageEnlarged,
      points: [{ x: 40, y: 0 }, { x: 40, y: 80 }],
    });
    // Enlarged sheet: parallel run 500 mm away (sy = 20 -> x = 1500 mm, > 150 mm tol) -> MUST NOT flag
    m = commit(m, {
      type: "record_reference_measurement",
      underlayId: enlargedId,
      measurementId: "len-parallel-far",
      label: "Parallel run 500mm away",
      expectedDigest: digestEnlarged,
      expectedMmPerUnit: 25,
      kind: "length",
      pageSize: pageEnlarged,
      points: [{ x: 0, y: 20 }, { x: 120, y: 20 }],
    });

    const report = detectReferenceMeasurementDuplicates(m.elements);
    expect(report.pairs).toHaveLength(1);
    const pair = report.pairs[0]!;
    expect(pair.kind).toBe("length");
    expect(pair.overlap.value).toBeCloseTo(3, 3);
    expect(pair.overlapRatio).toBeCloseTo(1, 3); // 3m / 3m
    expect(Math.min(pair.overlapRatioFirst, pair.overlapRatioSecond)).toBeCloseTo(0.6, 3); // 3m / 5m
  });

  it("does not report false positives for non-overlapping measurements or measurements on different levels", () => {
    let m = twoRegisteredSheets();
    // Create a second level at z = 3600 mm and place a sheet directly above overallId
    m = commit(m, { type: "create_level", levelId: "L2-dup-test", name: "Level 2", elevationMm: 3600 });
    m = commit(m, {
      type: "place_underlay",
      underlayId: "pdf-l2",
      levelId: "L2-dup-test",
      source: { format: "pdf", provider: "demo", ref: "overall-l2", page: 1, name: "A-102 Level 2 Plan", sourceDigest: digestOverall },
    });
    m = commit(m, {
      type: "calibrate_underlay",
      underlayId: "pdf-l2",
      expectedDigest: digestOverall,
      calibration: { method: "two_points", a: { x: 0, y: 0 }, b: { x: 100, y: 0 }, distanceMm: 10_000 },
      modelAt: { x: 0, y: 0 },
    });
    // Record identical XY polygon on L1 overall and L2 overall, plus a disjoint room on L1 enlarged
    m = commit(m, {
      type: "record_reference_measurement",
      underlayId: overallId,
      measurementId: "m-l1",
      label: "L1 West area",
      expectedDigest: digestOverall,
      expectedMmPerUnit: 100,
      kind: "area",
      pageSize: pageOverall,
      points: rect(20, 10, 50, 40),
    });
    m = commit(m, {
      type: "record_reference_measurement",
      underlayId: "pdf-l2",
      measurementId: "m-l2",
      label: "L2 West area",
      expectedDigest: digestOverall,
      expectedMmPerUnit: 100,
      kind: "area",
      pageSize: pageOverall,
      points: rect(20, 10, 50, 40),
    });
    // Disjoint room on L1 enlarged (model x = 6000..9000, overall was x = 2000..5000)
    m = commit(m, {
      type: "record_reference_measurement",
      underlayId: enlargedId,
      measurementId: "m-l1-east",
      label: "L1 East area",
      expectedDigest: digestEnlarged,
      expectedMmPerUnit: 25,
      kind: "area",
      pageSize: pageEnlarged,
      points: rect(160, 0, 280, 120),
    });

    const report = detectReferenceMeasurementDuplicates(m.elements);
    expect(report.pairs).toEqual([]);
    expect(report.complete).toBe(true);
  });

  it("surfaces unregistered underlays and inset-region measurements explicitly instead of claiming zero duplicates", () => {
    let m = twoRegisteredSheets();
    const level = Object.values(m.elements).find((e) => e.kind === "level")!;
    // Uncalibrated PDF sheet
    m = commit(m, {
      type: "place_underlay",
      underlayId: unregId,
      levelId: level.id,
      source: { format: "pdf", provider: "demo", ref: "unreg", page: 1, name: "Unregistered sketch", sourceDigest: digestUnreg },
    });
    // Named inset region on overallId
    m = commit(m, {
      type: "calibrate_reference_region",
      underlayId: overallId,
      regionId: "detail-inset",
      name: "Inset 1",
      expectedDigest: digestOverall,
      pageSize: pageOverall,
      rect: { min: { x: 300, y: 200 }, max: { x: 480, y: 380 } },
      a: { x: 310, y: 210 },
      b: { x: 360, y: 210 },
      distanceMm: 1000,
    });
    m = commit(m, {
      type: "record_reference_measurement",
      underlayId: overallId,
      measurementId: "m-inset",
      label: "Inset area",
      expectedDigest: digestOverall,
      expectedMmPerUnit: 20,
      kind: "area",
      pageSize: pageOverall,
      points: rect(320, 220, 420, 320),
    });

    const report = detectReferenceMeasurementDuplicates(m.elements);
    expect(report.complete).toBe(false);
    expect(report.unregisteredUnderlays).toEqual([
      { underlayId: unregId, name: "Unregistered sketch", page: 1, reason: "uncalibrated", measurementCount: 0 },
    ]);
    expect(report.notComparedMeasurements).toEqual([
      { underlayId: overallId, underlayName: "A-101 Overall Plan", measurementId: "m-inset", label: "Inset area", kind: "area", reason: "inset_region" },
    ]);
    const handoff = quantityHandoff(m);
    expect(handoff.referenceDuplicates.complete).toBe(false);
    expect(handoff.referenceSummary.hasUnregisteredUnderlays).toBe(true);
  });

  it("persists human duplicate decisions, updates quantityHandoff totals without touching native totals, invalidates when moved, and supports undo/redo", () => {
    const baseline = twoRegisteredSheets();
    const nativeBefore = takeoffTotals(baseline.elements);
    let m = commit(baseline, {
      type: "record_reference_measurement",
      underlayId: overallId,
      measurementId: "m-ov",
      label: "Area A (overall)",
      expectedDigest: digestOverall,
      expectedMmPerUnit: 100,
      kind: "area",
      pageSize: pageOverall,
      points: rect(20, 10, 70, 50), // 20 m²
    });
    m = commit(m, {
      type: "record_reference_measurement",
      underlayId: enlargedId,
      measurementId: "m-en",
      label: "Area A (enlarged)",
      expectedDigest: digestEnlarged,
      expectedMmPerUnit: 25,
      kind: "area",
      pageSize: pageEnlarged,
      points: rect(0, 0, 200, 160), // 20 m²
    });
    // Accept both measurements against their digests
    m = commit(m, {
      type: "review_reference_measurement",
      underlayId: overallId,
      measurementId: "m-ov",
      review: "accepted",
      observedDigest: digestOverall,
      note: "Checked overall sheet.",
    });
    m = commit(m, {
      type: "review_reference_measurement",
      underlayId: enlargedId,
      measurementId: "m-en",
      review: "accepted",
      observedDigest: digestEnlarged,
      note: "Checked enlarged sheet.",
    });

    const digests = new Map([
      [overallId, digestOverall],
      [enlargedId, digestEnlarged],
    ]);

    // Before human decision: unresolved warning flagged, neither measurement auto-dropped
    const before = quantityHandoff(m, { observedDigests: digests });
    expect(before.referenceDuplicates.unresolvedCount).toBe(1);
    expect(before.referenceSummary.hasUnresolvedDuplicates).toBe(true);
    expect(before.referenceSummary.active.areaM2).toBeCloseTo(40, 4);
    expect(before.referenceSummary.accepted.areaM2).toBeCloseTo(40, 4);
    expect(before.referenceSummary.excludedByDuplicateDecision.count).toBe(0);
    expect(before.pdfMeasurements.every((r) => (r.duplicateWarnings?.length ?? 0) === 1)).toBe(true);
    expect(takeoffTotals(m.elements)).toEqual(nativeBefore);

    const pair = before.referenceDuplicates.pairs[0]!;
    // Wrong expectedBasisDigest is refused
    const wrongDigest = tryCommit(m, {
      type: "decide_reference_duplicate",
      first: { underlayId: overallId, measurementId: "m-ov" },
      second: { underlayId: enlargedId, measurementId: "m-en" },
      decision: "count_primary",
      primary: { underlayId: enlargedId, measurementId: "m-en" },
      reason: "Enlarged sheet governs.",
      expectedBasisDigest: digestRevised,
    });
    expect(wrongDigest.ok ? "" : wrongDigest.message).toMatch(/registration or measurement geometry changed/i);

    // Record human decision: count enlarged as primary, exclude overall
    const actor = { id: "reviewer-1", name: "R. Reviewer", kind: "human" } as const;
    const planStep = (head: ModelState, cmd: Command, key: string, history: readonly Changeset[] = []) =>
      withUpgradePolicy(() => true, () =>
        planCommit(
          head,
          [],
          { idempotencyKey: key, baseRevision: head.revision, actor, command: commandSchema.parse(cmd) },
          () => "2026-12-30T12:00:00.000Z",
          history,
        ),
      );
    const decidedRes = planStep(
      m,
      {
        type: "decide_reference_duplicate",
        first: { underlayId: overallId, measurementId: "m-ov" },
        second: { underlayId: enlargedId, measurementId: "m-en" },
        decision: "count_primary",
        primary: { underlayId: enlargedId, measurementId: "m-en" },
        reason: "Enlarged plan A-401 has higher detail and supersedes A-101.",
        decidedBy: "R. Reviewer",
        citation: "Review note #42",
        expectedBasisDigest: pair.basisDigest,
      },
      "dup-decide-0001",
    );
    expect(decidedRes.ok).toBe(true);
    if (!decidedRes.ok) return;
    const decidedModel = decidedRes.model;

    // Decision stored canonically on lexicographically first underlay (`pdf-enlarged` < `pdf-overall`)
    const storedOnEnlarged = (decidedModel.elements[enlargedId] as DrawingUnderlay).referenceDuplicateDecisions;
    expect(storedOnEnlarged).toHaveLength(1);
    expect(storedOnEnlarged?.[0]).toMatchObject({
      decision: "count_primary",
      primary: { underlayId: enlargedId, measurementId: "m-en" },
      excluded: { underlayId: overallId, measurementId: "m-ov" },
      decidedBy: "R. Reviewer",
      citation: "Review note #42",
    });

    // Handoff omits excluded measurement from active/accepted totals while keeping audit trail
    const after = quantityHandoff(decidedModel, {
      observedDigests: digests,
      scope: [
        { label: "Excluded overall row", reference: { underlayId: overallId, measurementId: "m-ov" } },
        { label: "Primary enlarged row", reference: { underlayId: enlargedId, measurementId: "m-en" } },
      ],
    });
    expect(after.referenceDuplicates.unresolvedCount).toBe(0);
    expect(after.referenceDuplicates.resolvedCount).toBe(1);
    expect(after.referenceSummary.hasUnresolvedDuplicates).toBe(false);
    expect(after.referenceSummary.active.areaM2).toBeCloseTo(20, 4);
    expect(after.referenceSummary.accepted.areaM2).toBeCloseTo(20, 4);
    expect(after.referenceSummary.excludedByDuplicateDecision).toEqual({ count: 1, lengthM: 0, areaM2: 20 });
    const overallRow = after.pdfMeasurements.find((r) => r.id === "m-ov")!;
    expect(overallRow.duplicateExcluded).toBe(true);
    expect(overallRow.duplicateExclusion).toMatchObject({
      decision: "count_primary",
      primary: { underlayId: enlargedId, measurementId: "m-en" },
      reason: "Enlarged plan A-401 has higher detail and supersedes A-101.",
      decidedBy: "R. Reviewer",
      citation: "Review note #42",
    });
    expect(after.scope.map((s) => s.status)).toEqual(["uncovered", "covered"]);
    expect(JSON.parse(freezeQuantityHandoff(after))).toEqual(after);
    expect(takeoffTotals(decidedModel.elements)).toEqual(nativeBefore);

    // Undo restores unresolved state cleanly; redo (undo of undo) restores the decision
    const undoRes = planStep(decidedModel, { type: "undo", revision: decidedRes.changeset.revision }, "dup-undo-0002", [decidedRes.changeset]);
    expect(undoRes.ok).toBe(true);
    if (!undoRes.ok) return;
    expect(quantityHandoff(undoRes.model, { observedDigests: digests }).referenceDuplicates.unresolvedCount).toBe(1);
    expect(quantityHandoff(undoRes.model, { observedDigests: digests }).referenceSummary.active.areaM2).toBeCloseTo(40, 4);

    const redoRes = planStep(undoRes.model, { type: "undo", revision: undoRes.changeset.revision }, "dup-redo-0003", [decidedRes.changeset, undoRes.changeset]);
    expect(redoRes.ok).toBe(true);
    if (!redoRes.ok) return;
    expect(quantityHandoff(redoRes.model, { observedDigests: digests }).referenceDuplicates.resolvedCount).toBe(1);
    expect(quantityHandoff(redoRes.model, { observedDigests: digests }).referenceSummary.active.areaM2).toBeCloseTo(20, 4);

    // Moving the enlarged sheet slightly (still overlapping!) invalidates the decision -> stale!
    const moved = commit(decidedModel, { type: "edit_underlay", underlayId: enlargedId, modelAt: { x: 2_200, y: 1_000 } });
    const staleHandoff = quantityHandoff(moved, { observedDigests: digests });
    expect(staleHandoff.referenceDuplicates.staleDecisionCount).toBe(1);
    expect(staleHandoff.referenceDuplicates.resolvedCount).toBe(0);
    expect(staleHandoff.referenceSummary.hasStaleDuplicateDecisions).toBe(true);
    // Stale decision does NOT silently exclude overall anymore
    expect(staleHandoff.referenceSummary.active.areaM2).toBeCloseTo(40, 4);
    expect(staleHandoff.pdfMeasurements.find((r) => r.id === "m-ov")?.duplicateExcluded).toBeUndefined();
    expect(staleHandoff.pdfMeasurements.find((r) => r.id === "m-ov")?.duplicateWarnings?.[0]?.status).toBe("stale");

    // Reopening removes the decision cleanly
    const reopened = commit(moved, {
      type: "decide_reference_duplicate",
      first: { underlayId: overallId, measurementId: "m-ov" },
      second: { underlayId: enlargedId, measurementId: "m-en" },
      decision: "reopen",
      reason: "Sheet registration shifted; re-review needed.",
    });
    expect(quantityHandoff(reopened, { observedDigests: digests }).referenceDuplicates.unresolvedCount).toBe(1);
    expect(quantityHandoff(reopened, { observedDigests: digests }).referenceDuplicates.staleDecisionCount).toBe(0);

    // "keep_both" resolves the pair while counting both measurements
    const keptBoth = commit(decidedModel, {
      type: "decide_reference_duplicate",
      first: { underlayId: overallId, measurementId: "m-ov" },
      second: { underlayId: enlargedId, measurementId: "m-en" },
      decision: "keep_both",
      reason: "Separate floor and ceiling finishes measured on different sheets.",
    });
    const bothHandoff = quantityHandoff(keptBoth, { observedDigests: digests });
    expect(bothHandoff.referenceDuplicates.resolvedCount).toBe(1);
    expect(bothHandoff.referenceDuplicates.unresolvedCount).toBe(0);
    expect(bothHandoff.referenceSummary.active.areaM2).toBeCloseTo(40, 4);
    expect(bothHandoff.referenceSummary.excludedByDuplicateDecision.count).toBe(0);
  });

  it("refuses duplicate decisions on older peers without spaces:reference-duplicates and rejects invalid arguments", () => {
    let m = twoRegisteredSheets();
    m = commit(m, {
      type: "record_reference_measurement",
      underlayId: overallId,
      measurementId: "m-ov",
      label: "Area A",
      expectedDigest: digestOverall,
      expectedMmPerUnit: 100,
      kind: "area",
      pageSize: pageOverall,
      points: rect(20, 10, 70, 50),
    });
    m = commit(m, {
      type: "record_reference_measurement",
      underlayId: enlargedId,
      measurementId: "m-en",
      label: "Area B",
      expectedDigest: digestEnlarged,
      expectedMmPerUnit: 25,
      kind: "area",
      pageSize: pageEnlarged,
      points: rect(0, 0, 200, 160),
    });

    const older = (feature: string) => feature !== REFERENCE_DUPLICATES_FEATURE;
    const cmd: Command = {
      type: "decide_reference_duplicate",
      first: { underlayId: overallId, measurementId: "m-ov" },
      second: { underlayId: enlargedId, measurementId: "m-en" },
      decision: "exclude_duplicate",
      excluded: { underlayId: overallId, measurementId: "m-ov" },
      reason: "Duplicate of enlarged sheet.",
    };
    const r = tryCommit(m, cmd, older);
    expect(r.ok ? "" : r.message).toMatch(/does not store cross-sheet duplicate decisions/);

    // Same-sheet pair refused
    const sameSheet = tryCommit(m, {
      ...cmd,
      second: { underlayId: overallId, measurementId: "m-ov" },
    });
    expect(sameSheet.ok ? "" : sameSheet.message).toMatch(/different registered sheets/);

    // Missing primary/excluded refused
    const missingPrimary = tryCommit(m, {
      type: "decide_reference_duplicate",
      first: { underlayId: overallId, measurementId: "m-ov" },
      second: { underlayId: enlargedId, measurementId: "m-en" },
      decision: "count_primary",
      reason: "No primary given",
    });
    expect(missingPrimary.ok ? "" : missingPrimary.message).toMatch(/Specify "primary"/);
  });
});
