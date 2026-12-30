import {
  calibrateReferenceRegionAxes,
  calibrateTwoPoints,
  measureReferenceArea,
  measureReferencePoints,
  modelToSource,
  quantityHandoff,
  REFERENCE_STRETCHED_SCALE_FEATURE,
  referenceRegionScaleText,
  solveAnisotropicScale,
  sourceToModel,
  type Command,
  type DrawingUnderlay,
} from "../src";
import { commit, threeOffices, tryCommit } from "./q7-fixtures";

const digest = `sha256:${"e".repeat(64)}`;
const underlayId = "ref-stretched";
const source = {
  format: "pdf",
  provider: "demo",
  ref: "stretched-scan",
  page: 1,
  name: "Stretched scan sheet",
  sourceDigest: digest,
} as const;
const pageSize = { x: 400, y: 300 };

// X: 100 units = 10,000 mm -> 100 mm/unit.
// Y: 100 units = 10,400 mm -> 104 mm/unit (4% vertical stretch).
// Diagonal from (0,0) to (100,100): hypot(10000, 10400) = 14427.7510... mm.
const stretchedCalibration = {
  method: "two_points" as const,
  a: { x: 0, y: 0 },
  b: { x: 100, y: 0 },
  distanceMm: 10_000,
  calibrationY: { a: { x: 0, y: 0 }, b: { x: 0, y: 100 }, distanceMm: 10_400 },
  diagonal: { a: { x: 0, y: 0 }, b: { x: 100, y: 100 }, distanceMm: 14_428, toleranceMm: 1 },
};

const rectPoly = (x0: number, y0: number, x1: number, y1: number) => [
  { x: x0, y: y0 },
  { x: x1, y: y0 },
  { x: x1, y: y1 },
  { x: x0, y: y1 },
];

function placed() {
  const m = threeOffices();
  const level = Object.values(m.elements).find((e) => e.kind === "level")!;
  return commit(m, { type: "place_underlay", underlayId, levelId: level.id, source });
}

function calibratedStretched() {
  return commit(placed(), {
    type: "calibrate_underlay",
    underlayId,
    calibration: stretchedCalibration,
    expectedDigest: digest,
  });
}

const page = (m: ReturnType<typeof placed>) => m.elements[underlayId] as DrawingUnderlay;
const message = (r: ReturnType<typeof tryCommit>) => (r.ok ? "" : r.message);

describe("anisotropic X/Y scale for stretched scans", () => {
  it("computes exact lengths and areas (including multi-part areas & holes) with independent X and Y scales", () => {
    // Diagonal length: dx=30 (3000 mm), dy=40 (4160 mm) -> hypot(3000, 4160) = 5128.8985... mm = 5.1288985... m
    const len = measureReferencePoints("length", [{ x: 10, y: 20 }, { x: 40, y: 60 }], pageSize, 100, 104);
    expect(typeof len).not.toBe("string");
    if (typeof len === "string") return;
    expect(len.value).toBeCloseTo(Math.hypot(3000, 4160) / 1000, 6);

    // Single rectangle 100x50 units -> (100*100) * (50*104) mm2 = 52,000,000 mm2 = 52 m2.
    const single = measureReferencePoints("area", rectPoly(0, 0, 100, 50), pageSize, 100, 104);
    expect(typeof single).not.toBe("string");
    if (typeof single === "string") return;
    expect(single.value).toBeCloseTo(52, 6);

    // Multi-part area + hole: two 100x50 rectangles (52 m2 each = 104 m2) minus a 20x10 hole (2000*1040 mm2 = 2.08 m2) = 101.92 m2.
    const multi = measureReferenceArea(
      [rectPoly(0, 0, 100, 50), rectPoly(120, 0, 220, 50)],
      [rectPoly(10, 10, 30, 20)],
      pageSize,
      100,
      104,
    );
    expect(typeof multi).not.toBe("string");
    if (typeof multi === "string") return;
    expect(multi.gross.value).toBeCloseTo(104, 6);
    expect(multi.deducted.value).toBeCloseTo(2.08, 6);
    expect(multi.quantity.value).toBeCloseTo(101.92, 6);

    // Omitting mmPerUnitY preserves isotropic behavior (100x50 at 100 mm/u = 50 m2).
    const iso = measureReferencePoints("area", rectPoly(0, 0, 100, 50), pageSize, 100);
    expect(typeof iso).not.toBe("string");
    if (typeof iso !== "string") expect(iso.value).toBeCloseTo(50, 6);
  });

  it("solves slightly tilted X and Y reference segments accurately and maps sourceToModel / modelToSource round-trip", () => {
    const sx = 100;
    const sy = 105;
    const d1 = Math.hypot(100 * sx, 2 * sy);
    const d2 = Math.hypot(3 * sx, 100 * sy);
    const solved = solveAnisotropicScale(
      { a: { x: 0, y: 0 }, b: { x: 100, y: 2 }, distanceMm: d1 },
      { a: { x: 0, y: 0 }, b: { x: 3, y: 100 }, distanceMm: d2 },
    );
    expect(typeof solved).not.toBe("string");
    if (typeof solved === "string") return;
    expect(solved.mmPerUnit).toBeCloseTo(sx, 6);
    expect(solved.mmPerUnitY).toBeCloseTo(sy, 6);

    const cal = calibrateTwoPoints({ x: 10, y: 20 }, { x: 110, y: 20 }, 10_000, {
      modelAt: { x: 500, y: 1000 },
      rotationDeg: 30,
      calibrationY: { a: { x: 10, y: 20 }, b: { x: 10, y: 120 }, distanceMm: 10_500 },
    });
    expect(typeof cal).not.toBe("string");
    if (typeof cal === "string") return;
    expect(cal.mmPerUnit).toBeCloseTo(100, 6);
    expect(cal.mmPerUnitY).toBeCloseTo(105, 6);
    const pt = { x: 45, y: 75 };
    const world = sourceToModel(cal, pt);
    const back = modelToSource(cal, world);
    expect(back.x).toBeCloseTo(pt.x, 6);
    expect(back.y).toBeCloseTo(pt.y, 6);
  });

  it("refuses wildly degenerate stretch ratios, non-orthogonal axes, and failing diagonal checks", () => {
    // 3x stretch ratio exceeds limit (2:1)
    expect(
      solveAnisotropicScale(
        { a: { x: 0, y: 0 }, b: { x: 100, y: 0 }, distanceMm: 10_000 },
        { a: { x: 0, y: 0 }, b: { x: 0, y: 100 }, distanceMm: 30_000 },
      ),
    ).toMatch(/differ by a factor of 3\.00 \(limit 2:1\)/);

    // Parallel / swapped axes
    expect(
      solveAnisotropicScale(
        { a: { x: 0, y: 0 }, b: { x: 100, y: 0 }, distanceMm: 10_000 },
        { a: { x: 0, y: 10 }, b: { x: 100, y: 10 }, distanceMm: 10_400 },
      ),
    ).toMatch(/mostly horizontal \(X\) and the second mostly vertical \(Y\)/);

    // Diagonal check disagrees by > tolerance (metric formatting)
    expect(
      solveAnisotropicScale(
        { a: { x: 0, y: 0 }, b: { x: 100, y: 0 }, distanceMm: 10_000 },
        { a: { x: 0, y: 0 }, b: { x: 0, y: 100 }, distanceMm: 10_400 },
        { a: { x: 0, y: 0 }, b: { x: 100, y: 100 }, distanceMm: 14_142, toleranceMm: 5 },
        "metric",
      ),
    ).toMatch(/diagonal check gives 14[\s\u00a0,]?428\s*mm.*differs from 14[\s\u00a0,]?142\s*mm/i);

    // Axis-aligned diagonal rejected
    expect(
      solveAnisotropicScale(
        { a: { x: 0, y: 0 }, b: { x: 100, y: 0 }, distanceMm: 10_000 },
        { a: { x: 0, y: 0 }, b: { x: 0, y: 100 }, distanceMm: 10_400 },
        { a: { x: 0, y: 0 }, b: { x: 100, y: 0 }, distanceMm: 10_000, toleranceMm: 5 },
      ),
    ).toMatch(/cross both X and Y/);

    // Direct measureReferencePoints refuses wildly degenerate Y scale
    expect(measureReferencePoints("length", [{ x: 0, y: 0 }, { x: 10, y: 10 }], pageSize, 100, 350)).toMatch(/differ by a factor of 3\.50/);
    expect(measureReferencePoints("length", [{ x: 0, y: 0 }, { x: 10, y: 10 }], pageSize, 100, -5)).toMatch(/calibrated page/);
  });

  it("records stretched-page measurements, enforces expectedMmPerUnitY, and marks stale when Y scale changes", () => {
    const m0 = calibratedStretched();
    expect(page(m0).calibration?.mmPerUnit).toBeCloseTo(100, 6);
    expect(page(m0).calibration?.mmPerUnitY).toBeCloseTo(104, 6);

    // Omitting expectedMmPerUnitY on a stretched page is refused
    const missingY = tryCommit(m0, {
      type: "record_reference_measurement",
      underlayId,
      measurementId: "m-missing-y",
      label: "Missing Y",
      expectedDigest: digest,
      expectedMmPerUnit: 100,
      kind: "length",
      pageSize,
      points: [{ x: 10, y: 10 }, { x: 10, y: 60 }],
    });
    expect(message(missingY)).toMatch(/stretched scan.*Check both X and Y scales/);

    // Recording with both expectedMmPerUnit and expectedMmPerUnitY succeeds with exact stretched math
    const m1 = commit(m0, {
      type: "record_reference_measurement",
      underlayId,
      measurementId: "m-diag",
      label: "Diagonal brace",
      expectedDigest: digest,
      expectedMmPerUnit: 100,
      expectedMmPerUnitY: 104,
      kind: "length",
      pageSize,
      points: [{ x: 0, y: 0 }, { x: 30, y: 40 }],
    });
    const m2 = commit(m1, {
      type: "record_reference_measurement",
      underlayId,
      measurementId: "m-slab",
      label: "Slab less opening",
      expectedDigest: digest,
      expectedMmPerUnit: 100,
      expectedMmPerUnitY: 104,
      kind: "area",
      pageSize,
      outlines: [rectPoly(0, 0, 100, 50)],
      deductions: [rectPoly(10, 10, 30, 20)],
    });

    const rows = page(m2).referenceMeasurements!;
    expect(rows[0]!.quantity.value).toBeCloseTo(Math.hypot(3000, 4160) / 1000, 6);
    expect(rows[1]!.gross?.value).toBeCloseTo(52, 6);
    expect(rows[1]!.deducted?.value).toBeCloseTo(2.08, 6);
    expect(rows[1]!.quantity.value).toBeCloseTo(49.92, 6);

    const handoff = quantityHandoff(m2).pdfMeasurements;
    expect(handoff[0]!.calibration.mmPerUnitY).toBeCloseTo(104, 6);
    expect(handoff[0]!.status).toBe("pending");

    // Recalibrating back to isotropic (same X=100, Y now 100) marks the stretched readings stale!
    const m3 = commit(m2, {
      type: "calibrate_underlay",
      underlayId,
      calibration: { method: "two_points", a: { x: 0, y: 0 }, b: { x: 100, y: 0 }, distanceMm: 10_000 },
      expectedDigest: digest,
    });
    expect(quantityHandoff(m3).pdfMeasurements.map((r) => [r.id, r.status])).toEqual([
      ["m-diag", "stale"],
      ["m-slab", "stale"],
    ]);
  });

  it("supports stretched X/Y scales on named calibration regions and keeps page measurements independent", () => {
    const m0 = calibratedStretched();
    // Detail region at X=20 mm/unit, Y=21 mm/unit (5% vertical stretch)
    const detailCmd: Command = {
      type: "calibrate_reference_region",
      underlayId,
      regionId: "detail-stretched",
      name: "Detail 4",
      expectedDigest: digest,
      pageSize,
      rect: { min: { x: 200, y: 120 }, max: { x: 380, y: 280 } },
      a: { x: 210, y: 130 },
      b: { x: 260, y: 130 },
      distanceMm: 1000,
      calibrationY: { a: { x: 210, y: 130 }, b: { x: 210, y: 180 }, distanceMm: 1050 },
      diagonal: { a: { x: 210, y: 130 }, b: { x: 260, y: 180 }, distanceMm: Math.hypot(1000, 1050), toleranceMm: 1 },
    };
    const m1 = commit(m0, detailCmd);
    const region = page(m1).referenceRegions![0]!;
    expect(region.mmPerUnit).toBeCloseTo(20, 6);
    expect(region.mmPerUnitY).toBeCloseTo(21, 6);
    expect(referenceRegionScaleText(region.mmPerUnit, region.mmPerUnitY)).toBe("1:57 X / 1:60 Y");

    // Wrong Y scale inside region is refused
    const wrongY = tryCommit(m1, {
      type: "record_reference_measurement",
      underlayId,
      measurementId: "r-bad",
      label: "Wrong Y",
      expectedDigest: digest,
      expectedMmPerUnit: 20,
      expectedMmPerUnitY: 20,
      kind: "area",
      pageSize,
      points: rectPoly(220, 140, 270, 190),
    });
    expect(message(wrongY)).toMatch(/inside Detail 4, drawn at 1:57 X \/ 1:60 Y/);

    // Correct region measurement: 50x50 units -> (50*20)*(50*21) = 1,050,000 mm2 = 1.05 m2
    const m2 = commit(m1, {
      type: "record_reference_measurement",
      underlayId,
      measurementId: "r-area",
      label: "Detail opening",
      expectedDigest: digest,
      expectedMmPerUnit: 20,
      expectedMmPerUnitY: 21,
      kind: "area",
      pageSize,
      points: rectPoly(220, 140, 270, 190),
    });
    const m3 = commit(m2, {
      type: "record_reference_measurement",
      underlayId,
      measurementId: "p-len",
      label: "Page span",
      expectedDigest: digest,
      expectedMmPerUnit: 100,
      expectedMmPerUnitY: 104,
      kind: "length",
      pageSize,
      points: [{ x: 10, y: 10 }, { x: 10, y: 60 }],
    });
    const handed = quantityHandoff(m3).pdfMeasurements;
    const regRow = handed.find((r) => r.id === "r-area")!;
    const pageRow = handed.find((r) => r.id === "p-len")!;
    expect(regRow.value).toBeCloseTo(1.05, 6);
    expect(regRow.region).toMatchObject({ id: "detail-stretched", name: "Detail 4", mmPerUnit: 20, mmPerUnitY: 21 });
    expect(pageRow.value).toBeCloseTo(5.2, 6);
    expect(pageRow).not.toHaveProperty("region");

    // Recalibrating Detail 4's Y scale only marks Detail 4's row stale, not the page's row
    const m4 = commit(m3, {
      ...detailCmd,
      calibrationY: { a: { x: 210, y: 130 }, b: { x: 210, y: 180 }, distanceMm: 1100 },
      diagonal: undefined,
    });
    expect(quantityHandoff(m4).pdfMeasurements.map((r) => [r.id, r.status])).toEqual([
      ["p-len", "pending"],
      ["r-area", "stale"],
    ]);

    // Points of calibrationY outside region rect are refused
    expect(
      calibrateReferenceRegionAxes(
        {
          id: "bad-y",
          name: "Bad Y",
          rect: { min: { x: 10, y: 10 }, max: { x: 100, y: 100 } },
          a: { x: 20, y: 20 },
          b: { x: 70, y: 20 },
          distanceMm: 1000,
          calibrationY: { a: { x: 20, y: 20 }, b: { x: 20, y: 120 }, distanceMm: 1000 },
        },
        pageSize,
        [],
      ),
    ).toMatch(/vertical \(Y\) distance inside it/);
  });

  it("gates stretched scale writes behind spaces:reference-stretched-scale on older peers", () => {
    const older = (feature: string) => feature !== REFERENCE_STRETCHED_SCALE_FEATURE;
    expect(
      message(
        tryCommit(
          placed(),
          {
            type: "calibrate_underlay",
            underlayId,
            calibration: stretchedCalibration,
            expectedDigest: digest,
          },
          older,
        ),
      ),
    ).toMatch(/does not store stretched X\/Y scan scales/);

    // Isotropic calibration still succeeds on an older peer
    expect(
      tryCommit(
        placed(),
        {
          type: "calibrate_underlay",
          underlayId,
          calibration: { method: "two_points", a: { x: 0, y: 0 }, b: { x: 100, y: 0 }, distanceMm: 10_000 },
          expectedDigest: digest,
        },
        older,
      ).ok,
    ).toBe(true);

    const localDetail = commit(calibratedStretched(), {
      type: "calibrate_reference_region", underlayId, regionId: "detail-uniform", name: "Uniform detail",
      expectedDigest: digest, pageSize,
      rect: { min: { x: 200, y: 120 }, max: { x: 380, y: 280 } },
      a: { x: 210, y: 130 }, b: { x: 260, y: 130 }, distanceMm: 1000,
    });
    const inDetail: Command = {
      type: "record_reference_measurement", underlayId, measurementId: "inside-detail", label: "Local measurement",
      expectedDigest: digest, expectedMmPerUnit: 20, kind: "length", pageSize,
      points: [{ x: 210, y: 130 }, { x: 260, y: 130 }],
    };
    expect(message(tryCommit(localDetail, inDetail, older))).toMatch(/does not store stretched X\/Y scan scales/);
    const detailRow = page(commit(localDetail, inDetail)).referenceMeasurements![0]!;
    expect(detailRow.calibration.mmPerUnitY).toBe(104);
    expect(detailRow.region?.mmPerUnit).toBe(20);

    // Recording against an already-stretched underlay on an older peer is refused
    expect(
      message(
        tryCommit(
          calibratedStretched(),
          {
            type: "record_reference_measurement",
            underlayId,
            measurementId: "m-old",
            label: "Stretched on old peer",
            expectedDigest: digest,
            expectedMmPerUnit: 100,
            expectedMmPerUnitY: 104,
            kind: "length",
            pageSize,
            points: [{ x: 0, y: 0 }, { x: 10, y: 10 }],
          },
          older,
        ),
      ),
    ).toMatch(/does not store stretched X\/Y scan scales/);
  });
});
