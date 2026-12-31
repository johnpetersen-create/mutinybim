// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "@jest/globals";
import {
  asElementId,
  asRevision,
  DEFAULT_SETTINGS,
  underlayControlReview,
  UnderlayControlReviewError,
  type DrawingUnderlay,
  type Level,
  type ModelState,
  type SiteElement,
} from "../src";

const DATUM = { crsCode: "LOCAL:1", horizontalDatum: "Sample grid", verticalDatum: "Sample datum" } as const;

function makeModel(underlay: DrawingUnderlay, extraBenchmarks: NonNullable<NonNullable<SiteElement["crs"]>["benchmarks"]> = []): ModelState {
  const site: SiteElement = {
    id: asElementId("site"),
    kind: "site",
    version: 1,
    authoredRev: {},
    basePoint: { x: 0, y: 0, z: 0 },
    basePointShared: { eastWest: 10_000, northSouth: 20_000, elevation: 3_000 },
    trueNorthDeg: 0,
    surveyPoint: { x: 0, y: 0, z: 0 },
    crs: {
      ...DATUM,
      linearUnit: "m",
      benchmarks: [
        { id: "CP-1", name: "CP-1", eastingMm: 10_000, northingMm: 20_000, elevationMm: 3_000 },
        { id: "CP-2", name: "CP-2", eastingMm: 11_000, northingMm: 20_000, elevationMm: 3_000 },
        { id: "HO-1", name: "HO-1", eastingMm: 10_500, northingMm: 20_500, elevationMm: 3_000 },
        { id: "HO-2", name: "HO-2", eastingMm: 11_000, northingMm: 21_000, elevationMm: 3_000 },
        ...extraBenchmarks,
      ],
    },
  };
  const level: Level = { id: asElementId("L1"), kind: "level", version: 1, authoredRev: {}, name: "Ground", elevationMm: 0 };
  return {
    modelId: "underlay-held-out-kernel",
    revision: asRevision(1),
    elements: { site, L1: level, [underlay.id]: underlay },
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
}

function cadUnderlay(overrides: Partial<DrawingUnderlay> = {}): DrawingUnderlay {
  return {
    id: asElementId("u-cad"),
    kind: "drawing_underlay",
    version: 1,
    authoredRev: {},
    levelId: asElementId("L1"),
    source: { format: "dxf", provider: "local", ref: "site.dxf", name: "site.dxf" },
    calibration: {
      sourceOrigin: { x: 0, y: 0 },
      modelOrigin: { x: 0, y: 0 },
      mmPerUnit: 1,
      rotationDeg: 0,
      method: "cad_units",
    },
    vectors: {
      layers: [{ name: "CTRL" }],
      cadUnit: "mm",
      bounds: { minX: 0, minY: 0, maxX: 1000, maxY: 1000 },
      segments: [
        [0, 0, 1000, 0, 0],
        [500, 500, 1000, 1000, 0],
      ],
    },
    ...overrides,
  };
}

describe("underlayControlReview (kernel primitive + held-out control checks)", () => {
  const controls = [
    { benchmarkId: "CP-1", source: { x: 0, y: 0 } },
    { benchmarkId: "CP-2", source: { x: 1000, y: 0 } },
  ];

  it("evaluates independent held-out check points with exact dx, dy, dz, radial, RMS and max errors without altering calibration", () => {
    const u = cadUnderlay();
    const model = makeModel(u);
    const before = JSON.stringify(model);

    const pass = underlayControlReview(model, {
      underlayId: "u-cad",
      ...DATUM,
      toleranceMm: 2,
      controls,
      heldOut: [
        { benchmarkId: "HO-1", source: { x: 500, y: 500 } },
        { benchmarkId: "HO-2", source: { x: 1000, y: 1000 } },
      ],
    });
    expect(pass.status).toBe("aligned");
    expect(pass.sourceEvidence).toBe("stored_underlay_vectors");
    expect(pass.heldOut).toMatchObject({
      status: "passed",
      toleranceMm: 2,
      count: 2,
      evaluatedCount: 2,
      withinToleranceCount: 2,
      outsideToleranceCount: 0,
      missingCount: 0,
      rmsRadialMm: 0,
      rms3dMm: 0,
      maxRadialMm: 0,
      max3dMm: 0,
    });
    expect(pass.heldOut?.points[0]?.deltaMm).toEqual({ dxMm: 0, dyMm: 0, dzMm: 0, radialMm: 0, distance3dMm: 0 });
    expect(JSON.stringify(model)).toBe(before);
  });

  it("flags mismatch when calibration controls pass but an independent held-out point exceeds tolerance (e.g. Y-stretch distortion)", () => {
    // Stretched along Y (mmPerUnitY = 1.01): x-axis controls CP-1 & CP-2 sit at 0 mm residual,
    // while held-out points at y=500 and y=1000 have dy = +5 mm and +10 mm!
    const stretched = cadUnderlay({
      calibration: {
        sourceOrigin: { x: 0, y: 0 },
        modelOrigin: { x: 0, y: 0 },
        mmPerUnit: 1,
        mmPerUnitY: 1.01,
        rotationDeg: 0,
        method: "two_points",
      },
    });
    const review = underlayControlReview(makeModel(stretched), {
      underlayId: "u-cad",
      ...DATUM,
      toleranceMm: 2,
      controls,
      heldOut: [
        { benchmarkId: "HO-1", source: { x: 500, y: 500 } },
        { benchmarkId: "HO-2", source: { x: 1000, y: 1000 } },
      ],
      heldOutToleranceMm: 6,
    });
    // Calibration controls still pass individually!
    expect(review.controls.every((c) => c.status === "within_tolerance")).toBe(true);
    // Held-out catches the distortion: HO-1 (5 mm) passes <= 6 mm, HO-2 (10 mm) fails > 6 mm.
    expect(review.status).toBe("mismatch");
    expect(review.heldOut?.status).toBe("failed");
    expect(review.heldOut?.withinToleranceCount).toBe(1);
    expect(review.heldOut?.outsideToleranceCount).toBe(1);
    expect(review.heldOut?.points[0]?.deltaMm).toEqual({ dxMm: 0, dyMm: 5, dzMm: 0, radialMm: 5, distance3dMm: 5 });
    expect(review.heldOut?.points[1]?.deltaMm).toEqual({ dxMm: 0, dyMm: 10, dzMm: 0, radialMm: 10, distance3dMm: 10 });
    // RMS of [5, 10] = sqrt((25 + 100)/2) = sqrt(62.5)
    expect(review.heldOut?.rmsRadialMm).toBeCloseTo(Math.sqrt(62.5), 9);
    expect(review.heldOut?.rms3dMm).toBeCloseTo(Math.sqrt(62.5), 9);
    expect(review.heldOut?.maxRadialMm).toBeCloseTo(10, 9);
    expect(review.heldOut?.max3dMm).toBeCloseTo(10, 9);
  });

  it("reports incomplete held-out checks and insufficient_controls when a held-out benchmark or source point is missing", () => {
    const model = makeModel(cadUnderlay());
    const missingPoint = underlayControlReview(model, {
      underlayId: "u-cad",
      ...DATUM,
      toleranceMm: 2,
      controls,
      heldOut: [
        { benchmarkId: "HO-1", source: { x: 500, y: 500 } },
        { benchmarkId: "HO-2", source: { x: 999, y: 999 } }, // not a stored endpoint
      ],
    });
    expect(missingPoint.status).toBe("insufficient_controls");
    expect(missingPoint.heldOut).toMatchObject({
      status: "incomplete",
      count: 2,
      evaluatedCount: 1,
      withinToleranceCount: 1,
      outsideToleranceCount: 0,
      missingCount: 1,
    });
    expect(missingPoint.heldOut?.points[1]?.status).toBe("missing_source_point");

    const missingBench = underlayControlReview(model, {
      underlayId: "u-cad",
      ...DATUM,
      toleranceMm: 2,
      controls,
      heldOut: [{ benchmarkId: "NO-SUCH-BM", source: { x: 500, y: 500 } }],
    });
    expect(missingBench.status).toBe("insufficient_controls");
    expect(missingBench.heldOut).toMatchObject({
      status: "incomplete",
      evaluatedCount: 0,
      missingCount: 1,
      rmsRadialMm: null,
      rms3dMm: null,
      maxRadialMm: null,
      max3dMm: null,
    });
    expect(missingBench.heldOut?.points[0]?.status).toBe("missing_benchmark");
  });

  it("refuses held-out points that overlap calibration controls by benchmarkId or source coordinates, or empty heldOut", () => {
    const model = makeModel(cadUnderlay());
    expect(() => underlayControlReview(model, {
      underlayId: "u-cad", ...DATUM, toleranceMm: 2, controls, heldOut: [],
    })).toThrow(UnderlayControlReviewError);
    expect(() => underlayControlReview(model, {
      underlayId: "u-cad", ...DATUM, toleranceMm: 2, controls,
      heldOut: [{ benchmarkId: "CP-1", source: { x: 500, y: 500 } }],
    })).toThrow(/already listed in controls/);
    expect(() => underlayControlReview(model, {
      underlayId: "u-cad", ...DATUM, toleranceMm: 2, controls,
      heldOut: [{ benchmarkId: "HO-1", source: { x: 0, y: 0 } }],
    })).toThrow(/reuses a source coordinate from controls/);
  });

  it("supports calibrated image underlays honestly with caller_image_pixels source evidence", () => {
    const img: DrawingUnderlay = {
      id: asElementId("u-img"),
      kind: "drawing_underlay",
      version: 1,
      authoredRev: {},
      levelId: asElementId("L1"),
      source: { format: "image", provider: "local", ref: "aerial.png", name: "aerial.png", sourceDigest: "sha256:" + "a".repeat(64) },
      calibration: {
        sourceOrigin: { x: 0, y: 0 },
        modelOrigin: { x: 0, y: 0 },
        mmPerUnit: 10,
        rotationDeg: 0,
        method: "two_points",
      },
    };
    const model = makeModel(img);
    const review = underlayControlReview(model, {
      underlayId: "u-img",
      ...DATUM,
      toleranceMm: 5,
      controls: [
        { benchmarkId: "CP-1", source: { x: 0, y: 0 } },
        { benchmarkId: "CP-2", source: { x: 100, y: 0 } },
      ],
      heldOut: [{ benchmarkId: "HO-1", source: { x: 50.3, y: 50.4 } }], // dx=+3 mm, dy=+4 mm -> radial=5 mm
    });
    expect(review.status).toBe("aligned");
    expect(review.sourceEvidence).toBe("caller_image_pixels");
    expect(review.sourceUnit).toBe("pixel");
    expect(review.heldOut?.status).toBe("passed");
    expect(review.heldOut?.points[0]?.deltaMm?.dxMm).toBeCloseTo(3, 9);
    expect(review.heldOut?.points[0]?.deltaMm?.dyMm).toBeCloseTo(4, 9);
    expect(review.heldOut?.points[0]?.deltaMm?.radialMm).toBeCloseTo(5, 9);
    expect(review.heldOut?.rmsRadialMm).toBeCloseTo(5, 9);

    // Image pixels must sit on z=0.
    expect(() => underlayControlReview(model, {
      underlayId: "u-img", ...DATUM, toleranceMm: 5,
      controls: [{ benchmarkId: "CP-1", source: { x: 0, y: 0, z: 1 } }, { benchmarkId: "CP-2", source: { x: 100, y: 0 } }],
    })).toThrow(/z must be 0/);
  });

  it("pins heldOut points and heldOutToleranceMm into basisDigest while keeping basisDigest identical when omitted", () => {
    const model = makeModel(cadUnderlay());
    const base = underlayControlReview(model, { underlayId: "u-cad", ...DATUM, toleranceMm: 2, controls });
    const withHeldOut = underlayControlReview(model, {
      underlayId: "u-cad", ...DATUM, toleranceMm: 2, controls,
      heldOut: [{ benchmarkId: "HO-1", source: { x: 500, y: 500 } }],
    });
    expect(withHeldOut.basisDigest).not.toBe(base.basisDigest);
    const changedTol = underlayControlReview(model, {
      underlayId: "u-cad", ...DATUM, toleranceMm: 2, controls,
      heldOut: [{ benchmarkId: "HO-1", source: { x: 500, y: 500 } }],
      heldOutToleranceMm: 4,
      expectedBasisDigest: withHeldOut.basisDigest,
    });
    expect(changedTol.status).toBe("stale_basis");
  });
});
