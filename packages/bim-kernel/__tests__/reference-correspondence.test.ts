/**
 * @jest-environment node
 */
import {
  alignReferenceRevision,
  applyReferenceTransform,
  asElementId,
  checkReferenceMatchLine,
  invertReferenceTransform,
  mapReferenceMeasurementToRevision,
  mapReferencePoints,
  quantityHandoff,
  type Command,
  type DrawingUnderlay,
  type ModelState,
} from "../src";
import { commit, threeOffices } from "./q7-fixtures";

function commitAll(head: ModelState, cmds: readonly Command[]): ModelState {
  return cmds.reduce((m, c) => commit(m, c), head);
}

const DIGEST_A = `sha256:${"a1".repeat(32)}`;
const DIGEST_B = `sha256:${"b2".repeat(32)}`;
const DIGEST_W = `sha256:${"c3".repeat(32)}`;
const DIGEST_E = `sha256:${"d4".repeat(32)}`;
const PAGE_SIZE = { x: 400, y: 300 };

function baseModelWithLevels(): { model: ModelState; level1Id: string; level2Id: string } {
  let model = threeOffices();
  const level1 = Object.values(model.elements).find((e) => e.kind === "level")!;
  const level2Id = "level-2-correspondence";
  model = commitAll(model, [
    { type: "create_level", levelId: level2Id, name: "Level 2", elevationMm: 3658 },
  ]);
  return { model, level1Id: level1.id, level2Id };
}

function addPdfUnderlay(
  model: ModelState,
  opts: {
    id: string;
    name: string;
    levelId: string;
    digest: string;
    calibrate?: {
      mmPerUnit: number;
      mmPerUnitY?: number;
      modelAt?: { x: number; y: number };
      rotationDeg?: number;
    };
  },
): ModelState {
  const cmds: Command[] = [
    {
      type: "place_underlay",
      underlayId: opts.id,
      levelId: opts.levelId,
      source: {
        format: "pdf",
        provider: "test",
        ref: opts.id,
        page: 1,
        name: opts.name,
        sourceDigest: opts.digest,
      },
    },
  ];
  if (opts.calibrate) {
    const { mmPerUnit, mmPerUnitY, modelAt, rotationDeg } = opts.calibrate;
    cmds.push({
      type: "calibrate_underlay",
      underlayId: opts.id,
      expectedDigest: opts.digest,
      ...(modelAt ? { modelAt } : {}),
      ...(rotationDeg !== undefined ? { rotationDeg } : {}),
      calibration: {
        method: "two_points",
        a: { x: 0, y: 0 },
        b: { x: 100, y: 0 },
        distanceMm: 100 * mmPerUnit,
        ...(mmPerUnitY !== undefined
          ? { calibrationY: { a: { x: 0, y: 0 }, b: { x: 0, y: 100 }, distanceMm: 100 * mmPerUnitY } }
          : {}),
      },
    });
  }
  return commitAll(model, cmds);
}

describe("alignReferenceRevision", () => {
  it("computes an exact rigid alignment (rotation + translation) with zero residual", () => {
    const { model: m0, level1Id } = baseModelWithLevels();
    let model = addPdfUnderlay(m0, { id: "rev-a", name: "Sheet Rev A", levelId: level1Id, digest: DIGEST_A, calibrate: { mmPerUnit: 50 } });
    model = addPdfUnderlay(model, { id: "rev-b", name: "Sheet Rev B", levelId: level1Id, digest: DIGEST_B, calibrate: { mmPerUnit: 50 } });

    // 90 deg CCW rotation + translation (25, 10)
    const rot90 = (p: { x: number; y: number }) => ({ x: -p.y + 25, y: p.x + 10 });
    const basePts = [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 80 },
      { x: 0, y: 80 },
    ];
    const landmarks = basePts.map((base, i) => ({ label: `Grid ${i + 1}`, base, revised: rot90(base) }));

    const result = alignReferenceRevision(model, asElementId("rev-a"), asElementId("rev-b"), landmarks, {
      mode: "rigid",
      toleranceMm: 10,
    });

    expect(result.status).toBe("pass");
    expect(result.readOnly).toBe(true);
    expect(result.mode).toBe("rigid");
    expect(result.scaleX).toBe(1);
    expect(result.scaleY).toBe(1);
    expect(result.isotropicScale).toBe(1);
    expect(result.scaleDriftPct).toBe(0);
    expect(result.rotationDeg).toBeCloseTo(90, 4);
    expect(result.translation.x).toBeCloseTo(25, 4);
    expect(result.translation.y).toBeCloseTo(10, 4);
    expect(result.rmsResidualMm).toBe(0);
    expect(result.maxResidualMm).toBe(0);
    expect(result.anisotropicStretch).toBe(false);
    expect(result.warnings).toEqual([]);
    expect(result.degreesOfFreedom).toBe(5);
    expect(result.landmarks.every((l) => l.withinTolerance && l.residualMm === 0)).toBe(true);

    // Transform & inverse round-trip
    const probe = { x: 42, y: 17 };
    const forward = applyReferenceTransform(result.transform, probe);
    expect(forward.x).toBeCloseTo(8, 6);
    expect(forward.y).toBeCloseTo(52, 6);
    const back = applyReferenceTransform(result.inverseTransform, forward);
    expect(back.x).toBeCloseTo(probe.x, 6);
    expect(back.y).toBeCloseTo(probe.y, 6);
    expect(mapReferencePoints(invertReferenceTransform(result.transform), [forward])[0]?.x).toBeCloseTo(probe.x, 6);
  });

  it("detects uniform scale drift in similarity mode and respects warn vs fail thresholds", () => {
    const { model: m0, level1Id } = baseModelWithLevels();
    let model = addPdfUnderlay(m0, { id: "rev-a", name: "Sheet Rev A", levelId: level1Id, digest: DIGEST_A, calibrate: { mmPerUnit: 50 } });
    model = addPdfUnderlay(model, { id: "rev-b", name: "Sheet Rev B", levelId: level1Id, digest: DIGEST_B, calibrate: { mmPerUnit: 50 } });

    // Uniform 1.02x scale (+2% drift) + shift (5, -3)
    const landmarks = [
      { label: "A-1", base: { x: 0, y: 0 }, revised: { x: 5, y: -3 } },
      { label: "B-1", base: { x: 200, y: 0 }, revised: { x: 209, y: -3 } },
      { label: "B-2", base: { x: 200, y: 100 }, revised: { x: 209, y: 99 } },
    ];

    const warnRes = alignReferenceRevision(model, asElementId("rev-a"), asElementId("rev-b"), landmarks, {
      mode: "similarity",
      toleranceMm: 10,
    });
    expect(warnRes.status).toBe("warn");
    expect(warnRes.isotropicScale).toBeCloseTo(1.02, 4);
    expect(warnRes.scaleDriftPct).toBeCloseTo(2, 3);
    expect(warnRes.maxResidualMm).toBe(0);
    expect(warnRes.warnings.some((w) => w.includes("Scale drift"))).toBe(true);

    const failRes = alignReferenceRevision(model, asElementId("rev-a"), asElementId("rev-b"), landmarks, {
      mode: "similarity",
      toleranceMm: 10,
      maxScaleDriftPct: 1,
    });
    expect(failRes.status).toBe("fail");
  });

  it("recovers anisotropic X/Y stretch in affine mode and flags stretch in similarity mode", () => {
    const { model: m0, level1Id } = baseModelWithLevels();
    let model = addPdfUnderlay(m0, { id: "rev-a", name: "Sheet Rev A", levelId: level1Id, digest: DIGEST_A, calibrate: { mmPerUnit: 50 } });
    model = addPdfUnderlay(model, { id: "rev-b", name: "Sheet Rev B", levelId: level1Id, digest: DIGEST_B, calibrate: { mmPerUnit: 50 } });

    // scaleX = 1.0, scaleY = 1.03 (3% vertical stretch), translation (10, 5)
    const landmarks = [
      { label: "SW", base: { x: 0, y: 0 }, revised: { x: 10, y: 5 } },
      { label: "SE", base: { x: 200, y: 0 }, revised: { x: 210, y: 5 } },
      { label: "NE", base: { x: 200, y: 100 }, revised: { x: 210, y: 108 } },
      { label: "NW", base: { x: 0, y: 100 }, revised: { x: 10, y: 108 } },
    ];

    const affine = alignReferenceRevision(model, asElementId("rev-a"), asElementId("rev-b"), landmarks, {
      mode: "affine",
      toleranceMm: 10,
    });
    expect(affine.status).toBe("warn");
    expect(affine.scaleX).toBeCloseTo(1.0, 5);
    expect(affine.scaleY).toBeCloseTo(1.03, 5);
    expect(affine.stretchRatio).toBeCloseTo(1.03, 5);
    expect(affine.stretchPct).toBeCloseTo(3, 3);
    expect(affine.anisotropicStretch).toBe(true);
    expect(affine.shearDeg).toBeCloseTo(0, 4);
    expect(affine.maxResidualMm).toBe(0);
    expect(affine.warnings.some((w) => w.includes("Anisotropic stretch"))).toBe(true);

    // In similarity mode, the 3% stretch causes significant residual (> 10 mm) AND surfaces stretch warning.
    const sim = alignReferenceRevision(model, asElementId("rev-a"), asElementId("rev-b"), landmarks, {
      mode: "similarity",
      toleranceMm: 10,
    });
    expect(sim.status).toBe("fail");
    expect(sim.anisotropicStretch).toBe(true);
    expect(sim.stretchPct).toBeCloseTo(3, 3);
    expect(sim.maxResidualMm).toBeGreaterThan(10);
    expect(sim.warnings.some((w) => w.includes('mode "affine"'))).toBe(true);
  });

  it("reports per-landmark residuals and RMS/max residual in mm accurately", () => {
    const { model: m0, level1Id } = baseModelWithLevels();
    let model = addPdfUnderlay(m0, { id: "rev-a", name: "Sheet Rev A", levelId: level1Id, digest: DIGEST_A, calibrate: { mmPerUnit: 50 } });
    model = addPdfUnderlay(model, { id: "rev-b", name: "Sheet Rev B", levelId: level1Id, digest: DIGEST_B, calibrate: { mmPerUnit: 50 } });

    // 4th landmark shifted by +0.4 page units in X (= +20 mm), below stretch warning threshold
    const landmarks = [
      { label: "L1", base: { x: 0, y: 0 }, revised: { x: 0, y: 0 } },
      { label: "L2", base: { x: 100, y: 0 }, revised: { x: 100, y: 0 } },
      { label: "L3", base: { x: 100, y: 100 }, revised: { x: 100, y: 100 } },
      { label: "L4", base: { x: 0, y: 100 }, revised: { x: 0.4, y: 100 } },
    ];

    const strict = alignReferenceRevision(model, asElementId("rev-a"), asElementId("rev-b"), landmarks, {
      mode: "rigid",
      toleranceMm: 5,
    });
    expect(strict.status).toBe("fail");
    expect(strict.maxResidualMm).toBeGreaterThan(5);
    expect(strict.rmsResidualMm).toBeGreaterThan(0);
    expect(strict.landmarks.some((l) => !l.withinTolerance)).toBe(true);

    const relaxed = alignReferenceRevision(model, asElementId("rev-a"), asElementId("rev-b"), landmarks, {
      mode: "rigid",
      toleranceMm: 25,
    });
    expect(relaxed.status).toBe("pass");
    expect(relaxed.landmarks.every((l) => l.withinTolerance)).toBe(true);
  });

  it("projects points and reference measurement outlines (with deductions) without mutating stored records or model totals", () => {
    const { model: m0, level1Id } = baseModelWithLevels();
    let model = addPdfUnderlay(m0, { id: "rev-a", name: "Sheet Rev A", levelId: level1Id, digest: DIGEST_A, calibrate: { mmPerUnit: 50 } });
    model = addPdfUnderlay(model, { id: "rev-b", name: "Sheet Rev B", levelId: level1Id, digest: DIGEST_B, calibrate: { mmPerUnit: 50 } });

    model = commitAll(model, [
      {
        type: "record_reference_measurement",
        underlayId: "rev-a",
        measurementId: "m-area-1",
        label: "Zone A less shaft",
        expectedDigest: DIGEST_A,
        expectedMmPerUnit: 50,
        kind: "area",
        pageSize: PAGE_SIZE,
        outlines: [
          [{ x: 10, y: 10 }, { x: 110, y: 10 }, { x: 110, y: 90 }, { x: 10, y: 90 }],
        ],
        deductions: [
          [{ x: 30, y: 30 }, { x: 50, y: 30 }, { x: 50, y: 50 }, { x: 30, y: 50 }],
        ],
      },
    ]);

    const handoffBefore = quantityHandoff(model);
    const storedBefore = JSON.stringify((model.elements["rev-a"] as DrawingUnderlay).referenceMeasurements);

    // Pure shift (+10, +20) page units
    const landmarks = [
      { base: { x: 0, y: 0 }, revised: { x: 10, y: 20 } },
      { base: { x: 100, y: 0 }, revised: { x: 110, y: 20 } },
      { base: { x: 0, y: 100 }, revised: { x: 10, y: 120 } },
    ];

    const res = alignReferenceRevision(model, asElementId("rev-a"), asElementId("rev-b"), landmarks, {
      mode: "rigid",
      mapPoints: [{ label: "Corner", x: 10, y: 10 }],
      includeMeasurements: true,
    });

    expect(res.mappedPoints).toHaveLength(1);
    expect(res.mappedPoints[0]).toMatchObject({
      label: "Corner",
      source: { x: 10, y: 10 },
      mapped: { x: 20, y: 30 },
      shift: { x: 10, y: 20 },
    });
    expect(res.mappedPoints[0]?.shiftMm).toBeCloseTo(Math.hypot(500, 1000), 2);

    expect(res.mappedMeasurements).toHaveLength(1);
    const mappedM = res.mappedMeasurements[0]!;
    expect(mappedM.id).toBe("m-area-1");
    expect(mappedM.points[0]).toEqual({ x: 20, y: 30 });
    expect(mappedM.deductions?.[0]?.[0]).toEqual({ x: 40, y: 50 });
    expect(mappedM.preservedSourceReview).toBe("pending");

    // Helper direct reverse projection back onto base
    const original = (model.elements["rev-a"] as DrawingUnderlay).referenceMeasurements![0]!;
    const mappedReverse = mapReferenceMeasurementToRevision(res, { ...original, points: mappedM.points }, "revised_to_base");
    expect(mappedReverse.points[0]?.x).toBeCloseTo(10, 6);
    expect(mappedReverse.points[0]?.y).toBeCloseTo(10, 6);

    // Zero mutation guarantee
    expect(JSON.stringify((model.elements["rev-a"] as DrawingUnderlay).referenceMeasurements)).toBe(storedBefore);
    expect(quantityHandoff(model)).toEqual(handoffBefore);
  });

  it("supports direct mm coordinates without calibration and base-only calibration in page mode", () => {
    const { model: m0, level1Id } = baseModelWithLevels();
    let model = addPdfUnderlay(m0, { id: "rev-a", name: "Sheet Rev A", levelId: level1Id, digest: DIGEST_A });
    model = addPdfUnderlay(model, { id: "rev-b", name: "Sheet Rev B", levelId: level1Id, digest: DIGEST_B });

    const landmarks = [
      { base: { x: 0, y: 0 }, revised: { x: 100, y: 0 } },
      { base: { x: 1000, y: 0 }, revised: { x: 1100, y: 0 } },
    ];

    // Neither calibrated -> page mode refuses cleanly
    expect(() => alignReferenceRevision(model, asElementId("rev-a"), asElementId("rev-b"), landmarks)).toThrow(/neither reference sheet is calibrated/i);

    // Direct mm mode works cleanly without calibration
    const directMm = alignReferenceRevision(model, asElementId("rev-a"), asElementId("rev-b"), landmarks, {
      coordinateUnit: "mm",
      mode: "rigid",
    });
    expect(directMm.status).toBe("pass");
    expect(directMm.mmPerUnitSource).toBe("direct_mm");
    expect(directMm.translation.x).toBeCloseTo(100, 4);

    // Calibrate only base -> page mode succeeds using base calibration
    model = addPdfUnderlay(m0, { id: "rev-a-cal", name: "Rev A Cal", levelId: level1Id, digest: DIGEST_A, calibrate: { mmPerUnit: 50 } });
    model = addPdfUnderlay(model, { id: "rev-b-uncal", name: "Rev B Uncal", levelId: level1Id, digest: DIGEST_B });
    const baseCal = alignReferenceRevision(model, asElementId("rev-a-cal"), asElementId("rev-b-uncal"), landmarks);
    expect(baseCal.status).toBe("pass");
    expect(baseCal.mmPerUnitSource).toBe("base");
  });

  it("refuses degenerate, collinear, duplicate, mirrored, or invalid inputs cleanly", () => {
    const { model: m0, level1Id } = baseModelWithLevels();
    let model = addPdfUnderlay(m0, { id: "rev-a", name: "Sheet Rev A", levelId: level1Id, digest: DIGEST_A, calibrate: { mmPerUnit: 50 } });
    model = addPdfUnderlay(model, { id: "rev-b", name: "Sheet Rev B", levelId: level1Id, digest: DIGEST_B, calibrate: { mmPerUnit: 50 } });

    const validPair = [
      { base: { x: 0, y: 0 }, revised: { x: 0, y: 0 } },
      { base: { x: 100, y: 0 }, revised: { x: 100, y: 0 } },
    ];

    // Identical underlay IDs
    expect(() => alignReferenceRevision(model, asElementId("rev-a"), asElementId("rev-a"), validPair)).toThrow(/two different/i);
    // Missing underlay ID
    expect(() => alignReferenceRevision(model, asElementId("missing"), asElementId("rev-b"), validPair)).toThrow(/not found/i);
    // < 2 landmarks
    expect(() => alignReferenceRevision(model, asElementId("rev-a"), asElementId("rev-b"), [validPair[0]!])).toThrow(/At least 2/i);
    // Duplicate / zero-length baseline on base
    expect(() =>
      alignReferenceRevision(model, asElementId("rev-a"), asElementId("rev-b"), [
        { base: { x: 10, y: 10 }, revised: { x: 10, y: 10 } },
        { base: { x: 10, y: 10 }, revised: { x: 50, y: 10 } },
      ]),
    ).toThrow(/coincide on the base sheet/i);
    // Duplicate on revised
    expect(() =>
      alignReferenceRevision(model, asElementId("rev-a"), asElementId("rev-b"), [
        { base: { x: 10, y: 10 }, revised: { x: 20, y: 20 } },
        { base: { x: 50, y: 10 }, revised: { x: 20, y: 20 } },
      ]),
    ).toThrow(/coincide on the revised sheet/i);
    // Affine with only 2 landmarks
    expect(() => alignReferenceRevision(model, asElementId("rev-a"), asElementId("rev-b"), validPair, { mode: "affine" })).toThrow(/at least 3/i);
    // Affine with 3 collinear landmarks
    expect(() =>
      alignReferenceRevision(
        model,
        asElementId("rev-a"),
        asElementId("rev-b"),
        [
          { base: { x: 0, y: 0 }, revised: { x: 0, y: 0 } },
          { base: { x: 50, y: 50 }, revised: { x: 50, y: 50 } },
          { base: { x: 100, y: 100 }, revised: { x: 100, y: 100 } },
        ],
        { mode: "affine" },
      ),
    ).toThrow(/collinear/i);
    // Affine with mirrored (negative determinant) landmarks
    expect(() =>
      alignReferenceRevision(
        model,
        asElementId("rev-a"),
        asElementId("rev-b"),
        [
          { base: { x: 0, y: 0 }, revised: { x: 0, y: 0 } },
          { base: { x: 100, y: 0 }, revised: { x: 100, y: 0 } },
          { base: { x: 0, y: 100 }, revised: { x: 0, y: -100 } },
        ],
        { mode: "affine" },
      ),
    ).toThrow(/mirrored or collapsed/i);
    // Affine with stretch > 2:1
    expect(() =>
      alignReferenceRevision(
        model,
        asElementId("rev-a"),
        asElementId("rev-b"),
        [
          { base: { x: 0, y: 0 }, revised: { x: 0, y: 0 } },
          { base: { x: 100, y: 0 }, revised: { x: 100, y: 0 } },
          { base: { x: 0, y: 100 }, revised: { x: 0, y: 250 } },
        ],
        { mode: "affine" },
      ),
    ).toThrow(/stretch ratio/i);
    // Non-finite coordinates
    expect(() =>
      alignReferenceRevision(model, asElementId("rev-a"), asElementId("rev-b"), [
        { base: { x: Number.NaN, y: 0 }, revised: { x: 0, y: 0 } },
        { base: { x: 100, y: 0 }, revised: { x: 100, y: 0 } },
      ]),
    ).toThrow(/finite/i);
  });
});

describe("checkReferenceMatchLine", () => {
  const matchLineA = { start: { x: 200, y: 0 }, end: { x: 200, y: 160 } };
  const matchLineB = { start: { x: 0, y: 0 }, end: { x: 0, y: 160 } };

  it("passes on a flush match line with tie points and works on rotated coplanar sheets", () => {
    const { model: m0, level1Id } = baseModelWithLevels();
    let model = addPdfUnderlay(m0, {
      id: "sheet-w", name: "Sheet West", levelId: level1Id, digest: DIGEST_W,
      calibrate: { mmPerUnit: 50, modelAt: { x: 0, y: 0 } },
    });
    model = addPdfUnderlay(model, {
      id: "sheet-e", name: "Sheet East", levelId: level1Id, digest: DIGEST_E,
      calibrate: { mmPerUnit: 50, modelAt: { x: 10_000, y: 0 } },
    });

    const report = checkReferenceMatchLine(model, asElementId("sheet-w"), asElementId("sheet-e"), matchLineA, matchLineB, {
      sheetAInterior: { x: 100, y: 80 },
      sheetBInterior: { x: 100, y: 80 },
      tiePoints: [
        { label: "Grid 1", sheetA: { x: 200, y: 40 }, sheetB: { x: 0, y: 40 } },
        { label: "Grid 2", sheetA: { x: 200, y: 120 }, sheetB: { x: 0, y: 120 } },
      ],
      gapOverlapToleranceMm: 10,
      angleToleranceDeg: 0.25,
      tiePointToleranceMm: 10,
    });

    expect(report.status).toBe("pass");
    expect(report.complete).toBe(true);
    expect(report.planeCompatible).toBe(true);
    expect(report.readOnly).toBe(true);
    expect(report.metrics).toMatchObject({
      lateralOffsetMm: 0,
      maxLateralOffsetMm: 0,
      signedLateralOffsetMm: 0,
      longitudinalShiftMm: 0,
      angularDiscrepancyDeg: 0,
      seamKind: "flush",
      gapMm: 0,
      overlapMm: 0,
      bandMm: 0,
      rmsTiePointOffsetMm: 0,
      maxTiePointOffsetMm: 0,
    });
    expect(report.tiePoints).toHaveLength(2);
    expect(report.tiePoints.every((tp) => tp.withinTolerance && tp.offsetMm === 0)).toBe(true);

    // Rotated 30 degrees together: still flush!
    const rad = (30 * Math.PI) / 180;
    let rotated = addPdfUnderlay(m0, {
      id: "rot-w", name: "Rotated West", levelId: level1Id, digest: DIGEST_W,
      calibrate: { mmPerUnit: 50, modelAt: { x: 0, y: 0 }, rotationDeg: 30 },
    });
    rotated = addPdfUnderlay(rotated, {
      id: "rot-e", name: "Rotated East", levelId: level1Id, digest: DIGEST_E,
      calibrate: { mmPerUnit: 50, modelAt: { x: 10_000 * Math.cos(rad), y: 10_000 * Math.sin(rad) }, rotationDeg: 30 },
    });
    const rotReport = checkReferenceMatchLine(rotated, asElementId("rot-w"), asElementId("rot-e"), matchLineA, matchLineB, {
      sheetAInterior: { x: 100, y: 80 },
      sheetBInterior: { x: 100, y: 80 },
    });
    expect(rotReport.status).toBe("pass");
    expect(rotReport.metrics?.seamKind).toBe("flush");
    expect(rotReport.metrics?.bandMm).toBeCloseTo(0, 2);
    expect(rotReport.metrics?.angularDiscrepancyDeg).toBeCloseTo(0, 3);
  });

  it("detects gap, overlap, longitudinal shift, angular skew (crossed seam), and tie-point residuals", () => {
    const { model: m0, level1Id } = baseModelWithLevels();
    let model = addPdfUnderlay(m0, {
      id: "sheet-w", name: "Sheet West", levelId: level1Id, digest: DIGEST_W,
      calibrate: { mmPerUnit: 50, modelAt: { x: 0, y: 0 } },
    });
    // Gap: East starts 60 mm past West's seam and shifted +20 mm along Y
    model = addPdfUnderlay(model, {
      id: "sheet-e-gap", name: "Sheet East Gap", levelId: level1Id, digest: DIGEST_E,
      calibrate: { mmPerUnit: 50, modelAt: { x: 10_060, y: 20 } },
    });
    // Overlap: East starts 45 mm inside West's seam
    model = addPdfUnderlay(model, {
      id: "sheet-e-overlap", name: "Sheet East Overlap", levelId: level1Id, digest: DIGEST_E,
      calibrate: { mmPerUnit: 50, modelAt: { x: 9_955, y: 0 } },
    });
    // Crossed seam: East tilted by 2 deg around midpoint of match line
    const tiltDeg = 2;
    const tiltRad = (tiltDeg * Math.PI) / 180;
    // Place origin so midpoint (0, 80) in page units -> (0, 4000) mm stays at (10000, 4000)
    const originX = 10_000 + 4000 * Math.sin(tiltRad);
    const originY = 4000 - 4000 * Math.cos(tiltRad);
    model = addPdfUnderlay(model, {
      id: "sheet-e-tilt", name: "Sheet East Tilt", levelId: level1Id, digest: DIGEST_E,
      calibrate: { mmPerUnit: 50, modelAt: { x: originX, y: originY }, rotationDeg: tiltDeg },
    });

    const gapReport = checkReferenceMatchLine(model, asElementId("sheet-w"), asElementId("sheet-e-gap"), matchLineA, matchLineB, {
      sheetAInterior: { x: 100, y: 80 },
      sheetBInterior: { x: 100, y: 80 },
      tiePoints: [{ label: "Tie 1", sheetA: { x: 200, y: 80 }, sheetB: { x: 0, y: 80 } }],
      gapOverlapToleranceMm: 25,
      longitudinalToleranceMm: 10,
      tiePointToleranceMm: 25,
    });
    expect(gapReport.status).toBe("fail");
    expect(gapReport.metrics?.seamKind).toBe("gap");
    expect(gapReport.metrics?.gapMm).toBeCloseTo(60, 2);
    expect(gapReport.metrics?.overlapMm).toBe(0);
    expect(gapReport.metrics?.longitudinalShiftMm).toBeCloseTo(20, 2);
    expect(gapReport.metrics?.checks.lateral.passed).toBe(false);
    expect(gapReport.metrics?.checks.longitudinal.passed).toBe(false);
    expect(gapReport.metrics?.checks.tiePoints?.passed).toBe(false);
    expect(gapReport.tiePoints[0]?.offsetMm).toBeCloseTo(Math.hypot(60, 20), 2);
    expect(gapReport.tiePoints[0]?.withinTolerance).toBe(false);

    const overlapReport = checkReferenceMatchLine(model, asElementId("sheet-w"), asElementId("sheet-e-overlap"), matchLineA, matchLineB, {
      sheetAInterior: { x: 100, y: 80 },
      sheetBInterior: { x: 100, y: 80 },
      gapOverlapToleranceMm: 25,
    });
    expect(overlapReport.status).toBe("fail");
    expect(overlapReport.metrics?.seamKind).toBe("overlap");
    expect(overlapReport.metrics?.overlapMm).toBeCloseTo(45, 2);
    expect(overlapReport.metrics?.gapMm).toBe(0);
    expect(overlapReport.metrics?.signedLateralOffsetMm).toBeCloseTo(-45, 2);

    const tiltReport = checkReferenceMatchLine(model, asElementId("sheet-w"), asElementId("sheet-e-tilt"), matchLineA, matchLineB, {
      sheetAInterior: { x: 100, y: 80 },
      sheetBInterior: { x: 100, y: 80 },
      gapOverlapToleranceMm: 25,
      angleToleranceDeg: 0.5,
    });
    expect(tiltReport.status).toBe("fail");
    expect(tiltReport.metrics?.seamKind).toBe("crossed");
    expect(tiltReport.metrics?.angularDiscrepancyDeg).toBeCloseTo(2, 2);
    expect(tiltReport.metrics?.gapMm).toBeGreaterThan(100);
    expect(tiltReport.metrics?.overlapMm).toBeGreaterThan(100);
    expect(tiltReport.metrics?.checks.angle.passed).toBe(false);
  });

  it("handles unknown interior side honestly and warns when both interiors fall on the same side", () => {
    const { model: m0, level1Id } = baseModelWithLevels();
    let model = addPdfUnderlay(m0, {
      id: "sheet-w", name: "Sheet West", levelId: level1Id, digest: DIGEST_W,
      calibrate: { mmPerUnit: 50, modelAt: { x: 0, y: 0 } },
    });
    model = addPdfUnderlay(model, {
      id: "sheet-e", name: "Sheet East", levelId: level1Id, digest: DIGEST_E,
      calibrate: { mmPerUnit: 50, modelAt: { x: 10_040, y: 0 } },
    });

    const noSide = checkReferenceMatchLine(model, asElementId("sheet-w"), asElementId("sheet-e"), matchLineA, matchLineB, {
      gapOverlapToleranceMm: 25,
    });
    expect(noSide.status).toBe("fail");
    expect(noSide.metrics?.seamKind).toBe("offset_unknown_side");
    expect(noSide.metrics?.gapMm).toBeNull();
    expect(noSide.metrics?.overlapMm).toBeNull();
    expect(noSide.metrics?.bandMm).toBeCloseTo(40, 2);

    // Flush seam but both interiors placed on the west side -> warning
    model = addPdfUnderlay(model, {
      id: "sheet-e-flush", name: "Sheet East Flush", levelId: level1Id, digest: DIGEST_E,
      calibrate: { mmPerUnit: 50, modelAt: { x: 10_000, y: 0 } },
    });
    const sameSide = checkReferenceMatchLine(model, asElementId("sheet-w"), asElementId("sheet-e-flush"), matchLineA, matchLineB, {
      sheetAInterior: { x: 100, y: 80 },
      sheetBInterior: { x: -50, y: 80 },
    });
    expect(sameSide.status).toBe("warn");
    expect(sameSide.warnings.some((w) => w.includes("same side"))).toBe(true);
  });

  it("returns explicit incomplete warnings when either sheet is uncalibrated or sits on a different host plane", () => {
    const { model: m0, level1Id, level2Id } = baseModelWithLevels();
    let model = addPdfUnderlay(m0, {
      id: "sheet-w", name: "Sheet West", levelId: level1Id, digest: DIGEST_W,
      calibrate: { mmPerUnit: 50, modelAt: { x: 0, y: 0 } },
    });
    model = addPdfUnderlay(model, {
      id: "sheet-uncal", name: "Sheet Uncalibrated", levelId: level1Id, digest: DIGEST_E,
    });
    model = addPdfUnderlay(model, {
      id: "sheet-l2", name: "Sheet Level 2", levelId: level2Id, digest: DIGEST_E,
      calibrate: { mmPerUnit: 50, modelAt: { x: 10_000, y: 0 } },
    });

    const uncalReport = checkReferenceMatchLine(model, asElementId("sheet-w"), asElementId("sheet-uncal"), matchLineA, matchLineB);
    expect(uncalReport.status).toBe("incomplete");
    expect(uncalReport.complete).toBe(false);
    expect(uncalReport.sheetACalibrated).toBe(true);
    expect(uncalReport.sheetBCalibrated).toBe(false);
    expect(uncalReport.metrics).toBeNull();
    expect(uncalReport.incompleteReasons.some((r) => r.includes("not calibrated"))).toBe(true);

    const diffLevelReport = checkReferenceMatchLine(model, asElementId("sheet-w"), asElementId("sheet-l2"), matchLineA, matchLineB);
    expect(diffLevelReport.status).toBe("incomplete");
    expect(diffLevelReport.complete).toBe(false);
    expect(diffLevelReport.planeCompatible).toBe(false);
    expect(diffLevelReport.planeSeparationMm).toBeCloseTo(3658, 1);
    expect(diffLevelReport.metrics).toBeNull();
    expect(diffLevelReport.incompleteReasons.some((r) => r.includes("different levels"))).toBe(true);
  });

  it("refuses identical sheet IDs, missing sheets, and degenerate match lines", () => {
    const { model: m0, level1Id } = baseModelWithLevels();
    let model = addPdfUnderlay(m0, {
      id: "sheet-w", name: "Sheet West", levelId: level1Id, digest: DIGEST_W,
      calibrate: { mmPerUnit: 50, modelAt: { x: 0, y: 0 } },
    });
    model = addPdfUnderlay(model, {
      id: "sheet-e", name: "Sheet East", levelId: level1Id, digest: DIGEST_E,
      calibrate: { mmPerUnit: 50, modelAt: { x: 10_000, y: 0 } },
    });

    expect(() => checkReferenceMatchLine(model, asElementId("sheet-w"), asElementId("sheet-w"), matchLineA, matchLineB)).toThrow(/two different/i);
    expect(() => checkReferenceMatchLine(model, asElementId("missing"), asElementId("sheet-e"), matchLineA, matchLineB)).toThrow(/not found/i);
    expect(() =>
      checkReferenceMatchLine(model, asElementId("sheet-w"), asElementId("sheet-e"), { start: { x: 5, y: 5 }, end: { x: 5, y: 5 } }, matchLineB),
    ).toThrow(/zero length/i);
    expect(() =>
      checkReferenceMatchLine(model, asElementId("sheet-w"), asElementId("sheet-e"), matchLineA, matchLineB, { gapOverlapToleranceMm: -1 }),
    ).toThrow(/zero or a positive/i);
  });
});
