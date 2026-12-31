// SPDX-License-Identifier: Apache-2.0
import {
  asElementId,
  measureReferencePoints,
  searchUnderlayText,
  traceUnderlayPolyline,
  underlayVectorsRecord,
  UNDERLAY_TEXT_SEARCH_MAX_LIMIT,
  UNDERLAY_TRACE_MAX_SEGMENTS,
  type DrawingUnderlay,
  type ModelState,
  type ReferenceRegion,
  type UnderlayCalibration,
  type UnderlayVectorData,
  type UnderlayVectorSegment,
  type UnderlayVectorText,
} from "../src";

const LEVEL_ID = asElementId("L1");
const UNDERLAY_ID = asElementId("u-pdf");

const CAL_1_50: UnderlayCalibration = {
  sourceOrigin: { x: 0, y: 0 },
  modelOrigin: { x: 1000, y: 2000 },
  mmPerUnit: (25.4 / 72) * 50,
  rotationDeg: 0,
  method: "stated_scale",
};

const CAL_STRETCHED: UnderlayCalibration = {
  sourceOrigin: { x: 0, y: 0 },
  modelOrigin: { x: 0, y: 0 },
  mmPerUnit: 20,
  mmPerUnitY: 25,
  rotationDeg: 0,
  method: "two_points",
};

function makeModel(opts: {
  readonly segments?: readonly UnderlayVectorSegment[];
  readonly texts?: readonly UnderlayVectorText[];
  readonly layers?: readonly { readonly name: string; readonly visible?: boolean }[];
  readonly calibration?: UnderlayCalibration;
  readonly referenceRegions?: readonly ReferenceRegion[];
  readonly format?: "pdf" | "image" | "dxf";
  readonly useRecord?: boolean;
  readonly omitVectors?: boolean;
  readonly brokenDigest?: string;
  readonly hiddenLayers?: readonly string[];
}): Pick<ModelState, "elements"> {
  const vectors: UnderlayVectorData = {
    layers: opts.layers ?? [{ name: "PLAN" }, { name: "TEXT" }],
    segments: opts.segments ?? [],
    ...(opts.texts ? { texts: opts.texts } : {}),
    bounds: { minX: 0, minY: 0, maxX: 600, maxY: 600 },
  };
  const record = opts.useRecord ? underlayVectorsRecord(vectors) : null;
  const underlay: DrawingUnderlay = {
    id: UNDERLAY_ID,
    kind: "drawing_underlay",
    version: 0,
    authoredRev: {},
    levelId: LEVEL_ID,
    source: {
      format: opts.format ?? "pdf",
      provider: "test",
      ref: "plan.pdf",
      page: 1,
      name: "A-101.pdf",
    },
    ...(opts.calibration ? { calibration: opts.calibration } : {}),
    ...(opts.referenceRegions ? { referenceRegions: opts.referenceRegions } : {}),
    ...(opts.hiddenLayers ? { hiddenLayers: opts.hiddenLayers } : {}),
    ...(opts.brokenDigest
      ? { vectorsDigest: opts.brokenDigest }
      : opts.omitVectors
        ? {}
        : record
          ? { vectorsDigest: record.digest }
          : { vectors }),
  };
  const elements: Record<string, unknown> = {
    [LEVEL_ID]: { id: LEVEL_ID, kind: "level", version: 0, authoredRev: {}, name: "Level 1", elevationMm: 0 },
    [UNDERLAY_ID]: underlay,
  };
  if (record) elements[record.id] = record;
  return { elements } as unknown as Pick<ModelState, "elements">;
}

describe("traceUnderlayPolyline (#2344)", () => {
  it("merges collinear consecutive segments in straight mode and stops at a 90-degree corner", () => {
    // 3 collinear horizontal strokes (with a 0.2 pt gap between seg 1 and seg 2) followed by a 90° vertical turn.
    const segments: UnderlayVectorSegment[] = [
      [10, 20, 60, 20, 0],
      [60, 20, 110, 20, 0],
      [110.2, 20, 160, 20, 0],
      [160, 20, 160, 80, 0],
    ];
    const model = makeModel({ segments, calibration: { ...CAL_1_50, mmPerUnit: 10 }, useRecord: true });
    const res = traceUnderlayPolyline(model, {
      underlayId: UNDERLAY_ID,
      seed: { x: 80, y: 20.3 },
      mode: "straight",
      snapToleranceMm: 10,
      gapToleranceMm: 5,
    }, "metric");

    expect(res.status).toBe("traced");
    if (res.status !== "traced") return;
    expect(res.found).toBe(true);
    expect(res.mode).toBe("straight");
    expect(res.segmentCount).toBe(3);
    expect(res.segments).toEqual([0, 1, 2]);
    // Collinear interior vertices merged down to just the two ends.
    expect(res.points).toEqual([{ x: 10, y: 20 }, { x: 160, y: 20 }]);
    expect(res.stoppedAt).toEqual({ start: "endpoint", end: "angle" });
    expect(res.closedLoopDetected).toBe(false);
    expect(res.measurement.status).toBe("calibrated");
    if (res.measurement.status !== "calibrated") return;
    expect(res.measurement.lengthMm).toBeCloseTo(1500, 6);
    expect(res.measurement.lengthText).toBe("1 500 mm");
    expect(res.modelPoints).toHaveLength(2);
    expect(res.modelPoints?.[0]).toEqual({ x: 1100, y: 2200, z: 0 });
    expect(res.modelPoints?.[1]).toEqual({ x: 2600, y: 2200, z: 0 });
  });

  it("traces an open polyline around corners in both directions and respects from/to direction hint", () => {
    // Open U-shaped polyline: (10,10) -> (110,10) -> (110,60) -> (60,60)
    const segments: UnderlayVectorSegment[] = [
      [10, 10, 110, 10, 0],
      [110, 10, 110, 60, 0],
      [110, 60, 60, 60, 0],
    ];
    const model = makeModel({ segments, calibration: { ...CAL_1_50, mmPerUnit: 10 } });
    // Seed on the middle vertical segment, oriented downward via `to` hint.
    const res = traceUnderlayPolyline(model, {
      underlayId: UNDERLAY_ID,
      from: { x: 110, y: 35 },
      to: { x: 110, y: 10 },
      mode: "polyline",
    }, "imperial");

    expect(res.status).toBe("traced");
    if (res.status !== "traced") return;
    expect(res.segmentCount).toBe(3);
    expect(res.points).toEqual([
      { x: 60, y: 60 },
      { x: 110, y: 60 },
      { x: 110, y: 10 },
      { x: 10, y: 10 },
    ]);
    expect(res.stoppedAt).toEqual({ start: "endpoint", end: "endpoint" });
    expect(res.measurement.status).toBe("calibrated");
    if (res.measurement.status !== "calibrated") return;
    // 50 + 50 + 100 = 200 units * 10 mm/unit = 2000 mm
    expect(res.measurement.lengthMm).toBeCloseTo(2000, 6);
    expect(res.measurement.lengthText).toContain("'");
  });

  it("stops cleanly at vertex T-junctions and mid-segment T-junctions without guessing", () => {
    // Vertex T-junction at (50, 0): seg 0 meets seg 1 (straight) and seg 2 (branch up).
    const vertexT: UnderlayVectorSegment[] = [
      [0, 0, 50, 0, 0],
      [50, 0, 100, 0, 0],
      [50, 0, 50, 40, 0],
    ];
    const m1 = makeModel({ segments: vertexT, calibration: { ...CAL_1_50, mmPerUnit: 10 } });
    const r1 = traceUnderlayPolyline(m1, { underlayId: UNDERLAY_ID, seed: { x: 25, y: 0 }, mode: "polyline" });
    expect(r1.status).toBe("traced");
    if (r1.status !== "traced") return;
    expect(r1.points).toEqual([{ x: 0, y: 0 }, { x: 50, y: 0 }]);
    expect(r1.stoppedAt).toEqual({ start: "endpoint", end: "junction" });

    // Mid-segment T-junction: seg 1 meets the interior of continuous seg 0 at (50, 0).
    const midT: UnderlayVectorSegment[] = [
      [0, 0, 100, 0, 0],
      [50, 0, 50, 40, 0],
    ];
    const m2 = makeModel({ segments: midT, calibration: { ...CAL_1_50, mmPerUnit: 10 } });
    const r2 = traceUnderlayPolyline(m2, { underlayId: UNDERLAY_ID, seed: { x: 50, y: 20 }, mode: "polyline" });
    expect(r2.status).toBe("traced");
    if (r2.status !== "traced") return;
    expect(r2.points).toEqual([{ x: 50, y: 0 }, { x: 50, y: 40 }]);
    expect(r2.stoppedAt).toEqual({ start: "junction", end: "endpoint" });
  });

  it("ignores exact duplicate overlay strokes without falsely triggering a junction", () => {
    const segments: UnderlayVectorSegment[] = [
      [0, 0, 50, 0, 0],
      [0, 0, 50, 0, 0], // duplicate print stroke
      [50, 0, 100, 0, 0],
    ];
    const model = makeModel({ segments, calibration: { ...CAL_1_50, mmPerUnit: 10 } });
    const res = traceUnderlayPolyline(model, { underlayId: UNDERLAY_ID, seed: { x: 20, y: 0 }, mode: "straight" });
    expect(res.status).toBe("traced");
    if (res.status !== "traced") return;
    expect(res.points).toEqual([{ x: 0, y: 0 }, { x: 100, y: 0 }]);
    expect(res.stoppedAt).toEqual({ start: "endpoint", end: "endpoint" });
  });

  it("detects closed loops and keeps the traced polyline open with unique vertices", () => {
    const rect: UnderlayVectorSegment[] = [
      [0, 0, 80, 0, 0],
      [80, 0, 80, 40, 0],
      [80, 40, 0, 40, 0],
      [0, 40, 0, 0, 0],
    ];
    const model = makeModel({ segments: rect, calibration: { ...CAL_1_50, mmPerUnit: 10 } });
    const res = traceUnderlayPolyline(model, { underlayId: UNDERLAY_ID, seed: { x: 40, y: 0 }, mode: "polyline" });
    expect(res.status).toBe("traced");
    if (res.status !== "traced") return;
    expect(res.closedLoopDetected).toBe(true);
    expect(res.stoppedAt).toEqual({ start: "loop", end: "loop" });
    // Distinct vertices so measureReferencePoints("length") succeeds cleanly.
    expect(new Set(res.points.map((p) => `${p.x},${p.y}`)).size).toBe(res.points.length);
    expect(res.points).toHaveLength(4);
    expect(res.measurement.status).toBe("calibrated");
    if (res.measurement.status === "calibrated") {
      expect(res.measurement.lengthMm).toBeCloseTo((80 + 40 + 80) * 10, 6);
    }
  });

  it("honestly stops at maxSegments cap", () => {
    // 6-segment zigzag chain so collinear merge won't collapse them.
    const segments: UnderlayVectorSegment[] = [
      [0, 0, 20, 0, 0],
      [20, 0, 20, 20, 0],
      [20, 20, 40, 20, 0],
      [40, 20, 40, 40, 0],
      [40, 40, 60, 40, 0],
      [60, 40, 60, 60, 0],
    ];
    const model = makeModel({ segments, calibration: { ...CAL_1_50, mmPerUnit: 10 } });
    const res = traceUnderlayPolyline(model, {
      underlayId: UNDERLAY_ID,
      seed: { x: 10, y: 0 },
      mode: "polyline",
      maxSegments: 3,
    });
    expect(res.status).toBe("traced");
    if (res.status !== "traced") return;
    expect(res.segmentCount).toBe(3);
    expect(res.stoppedAt).toEqual({ start: "endpoint", end: "cap" });
  });

  it("returns not_found when seed is outside snapToleranceMm", () => {
    const segments: UnderlayVectorSegment[] = [[0, 0, 100, 0, 0]];
    const model = makeModel({ segments, calibration: { ...CAL_1_50, mmPerUnit: 10 } });
    const res = traceUnderlayPolyline(model, {
      underlayId: UNDERLAY_ID,
      seed: { x: 50, y: 10 }, // 100 mm away
      snapToleranceMm: 20,
    });
    expect(res.status).toBe("not_found");
    expect(res.found).toBe(false);
  });

  it("reports uncalibrated honestly when the underlay has no calibration", () => {
    const segments: UnderlayVectorSegment[] = [
      [10, 10, 110, 10, 0],
      [110, 10, 110, 50, 0],
    ];
    const model = makeModel({ segments });
    const res = traceUnderlayPolyline(model, { underlayId: UNDERLAY_ID, seed: { x: 50, y: 10.5 }, mode: "polyline" });
    expect(res.status).toBe("traced");
    if (res.status !== "traced") return;
    expect(res.toleranceSpace).toBe("paper_mm");
    expect(res.measurement.status).toBe("uncalibrated");
    expect(res.modelPoints).toBeUndefined();
  });

  it("honors mixed-scale reference regions and refuses lengths that cross a region boundary", () => {
    const detailRegion: ReferenceRegion = {
      id: "reg-detail",
      name: "Detail 1:20",
      rect: { min: { x: 200, y: 0 }, max: { x: 400, y: 200 } },
      mmPerUnit: 5,
      a: { x: 210, y: 10 },
      b: { x: 310, y: 10 },
      distanceMm: 500,
    };
    const segments: UnderlayVectorSegment[] = [
      // Wholly inside detail region (length = 100 pt * 5 mm/pt = 500 mm)
      [220, 50, 320, 50, 0],
      // Crosses out of detail region across x = 200
      [150, 120, 250, 120, 0],
    ];
    const model = makeModel({ segments, calibration: { ...CAL_1_50, mmPerUnit: 25 }, referenceRegions: [detailRegion] });

    const inside = traceUnderlayPolyline(model, { underlayId: UNDERLAY_ID, seed: { x: 260, y: 50 }, regionId: "reg-detail" });
    expect(inside.status).toBe("traced");
    if (inside.status !== "traced") return;
    expect(inside.measurement.status).toBe("calibrated");
    if (inside.measurement.status === "calibrated") {
      expect(inside.measurement.lengthMm).toBeCloseTo(500, 6);
      expect(inside.measurement.region).toEqual({ id: "reg-detail", name: "Detail 1:20" });
    }

    const crossing = traceUnderlayPolyline(model, { underlayId: UNDERLAY_ID, seed: { x: 180, y: 120 } });
    expect(crossing.status).toBe("traced");
    if (crossing.status !== "traced") return;
    expect(crossing.measurement.status).toBe("crosses_region");
  });

  it("matches measureReferencePoints exactly on stretched anisotropic X/Y calibration", () => {
    // 3-4-5 right triangle legs + diagonal: (0,0)->(30,0)->(30,40)
    // With sx=20, sy=25: horizontal = 600 mm, vertical = 1000 mm -> total = 1600 mm.
    // Diagonal (10,10)->(40,50): dx=30*20=600, dy=40*25=1000 -> hypot(600, 1000) = 1166.190378969 mm.
    const segments: UnderlayVectorSegment[] = [
      [10, 10, 40, 50, 0],
    ];
    const model = makeModel({ segments, calibration: CAL_STRETCHED });
    const res = traceUnderlayPolyline(model, { underlayId: UNDERLAY_ID, seed: { x: 25, y: 30 }, mode: "straight" });
    expect(res.status).toBe("traced");
    if (res.status !== "traced") return;
    expect(res.measurement.status).toBe("calibrated");
    if (res.measurement.status !== "calibrated") return;
    expect(res.measurement.stretched).toBe(true);
    expect(res.measurement.mmPerUnit).toBe(20);
    expect(res.measurement.mmPerUnitY).toBe(25);
    const direct = measureReferencePoints("length", res.points, { x: 600, y: 600 }, 20, 25);
    expect(typeof direct).not.toBe("string");
    if (typeof direct !== "string") {
      expect(res.measurement.quantity.value).toBeCloseTo(direct.value, 9);
    }
    expect(res.measurement.lengthMm).toBeCloseTo(Math.hypot(600, 1000), 6);
  });

  it("fails closed on raster images, missing records, and invalid parameters", () => {
    expect(traceUnderlayPolyline(makeModel({ format: "image", segments: [[0, 0, 10, 0, 0]] }), {
      underlayId: UNDERLAY_ID,
      seed: { x: 5, y: 0 },
    })).toMatchObject({ status: "unavailable", found: false });

    expect(traceUnderlayPolyline(makeModel({ omitVectors: true }), {
      underlayId: UNDERLAY_ID,
      seed: { x: 5, y: 0 },
    })).toMatchObject({ status: "unavailable", found: false });

    expect(traceUnderlayPolyline(makeModel({ brokenDigest: "sha384:" + "a".repeat(96) }), {
      underlayId: UNDERLAY_ID,
      seed: { x: 5, y: 0 },
    })).toMatchObject({ status: "unavailable", found: false });

    const valid = makeModel({ segments: [[0, 0, 10, 0, 0]] });
    expect(traceUnderlayPolyline(valid, {
      underlayId: UNDERLAY_ID,
      seed: { x: 5, y: 0 },
      from: { x: 5, y: 0 },
    })).toMatchObject({ status: "unavailable", found: false });
    expect(traceUnderlayPolyline(valid, {
      underlayId: UNDERLAY_ID,
      seed: { x: 5, y: 0 },
      maxSegments: UNDERLAY_TRACE_MAX_SEGMENTS + 1,
    })).toMatchObject({ status: "unavailable", found: false });
    expect(traceUnderlayPolyline(valid, {
      underlayId: UNDERLAY_ID,
      seed: { x: 5, y: 0 },
      maxTurnDeg: 200,
    })).toMatchObject({ status: "unavailable", found: false });
  });
});

describe("searchUnderlayText (#2344)", () => {
  const detailRegion: ReferenceRegion = {
    id: "reg-a",
    name: "Region A",
    rect: { min: { x: 200, y: 0 }, max: { x: 400, y: 200 } },
    mmPerUnit: 5,
    a: { x: 210, y: 10 },
    b: { x: 310, y: 10 },
    distanceMm: 500,
  };

  const texts: UnderlayVectorText[] = [
    { x: 20, y: 100, text: "ZONE 101", height: 8, layerIndex: 1 },
    { x: 240, y: 150, text: "ZONE 102", height: 8, layerIndex: 1 },
    { x: 50, y: 150, text: "SUBZONE 103", height: 8, layerIndex: 1 },
    { x: 240, y: 60, text: "see tag-102 for detail", height: 6, rotationDeg: 90, layerIndex: 1 },
    { x: 10, y: 20, text: "  ZONE 102  ", height: 8, layerIndex: 0 },
  ];

  it("supports substring, word, exact, and caseSensitive modes in deterministic reading order", () => {
    const model = makeModel({ segments: [[0, 0, 10, 0, 0]], texts, calibration: CAL_1_50, referenceRegions: [detailRegion] });

    const sub = searchUnderlayText(model, { underlayId: UNDERLAY_ID, query: "zone" });
    expect(sub.status).toBe("searched");
    if (sub.status !== "searched") return;
    expect(sub.hasTextLayer).toBe(true);
    expect(sub.totalMatches).toBe(4);
    expect(sub.truncated).toBe(false);
    // Reading order: y=150 x=50, y=150 x=240, y=100 x=20, y=20 x=10
    expect(sub.matches.map((m) => m.text)).toEqual(["SUBZONE 103", "ZONE 102", "ZONE 101", "  ZONE 102  "]);
    expect(sub.matches[1]?.regionId).toBe("reg-a");
    expect(sub.matches[1]?.regionName).toBe("Region A");
    expect(sub.matches[1]?.modelAt).toBeDefined();

    // Word mode excludes "SUBZONE 103".
    const word = searchUnderlayText(model, { underlayId: UNDERLAY_ID, query: "zone", match: "word" });
    expect(word.status).toBe("searched");
    if (word.status === "searched") {
      expect(word.matches.map((m) => m.text)).toEqual(["ZONE 102", "ZONE 101", "  ZONE 102  "]);
    }

    // Word mode handles hyphenated tags like "tag-102".
    const tag = searchUnderlayText(model, { underlayId: UNDERLAY_ID, query: "TAG-102", match: "word" });
    expect(tag.status).toBe("searched");
    if (tag.status === "searched") {
      expect(tag.totalMatches).toBe(1);
      expect(tag.matches[0]?.matchIndex).toBe(4);
      expect(tag.matches[0]?.rotationDeg).toBe(90);
      expect(tag.matches[0]?.bounds.maxY).toBeGreaterThan(tag.matches[0]!.origin.y);
    }

    // Exact mode trims surrounding spaces on stored text runs.
    const exact = searchUnderlayText(model, { underlayId: UNDERLAY_ID, query: "ZONE 102", match: "exact" });
    expect(exact.status).toBe("searched");
    if (exact.status === "searched") {
      expect(exact.totalMatches).toBe(2);
    }

    // Case-sensitive mode excludes lowercase "tag-102".
    const cs = searchUnderlayText(model, { underlayId: UNDERLAY_ID, query: "TAG-102", caseSensitive: true });
    expect(cs.status).toBe("searched");
    if (cs.status === "searched") {
      expect(cs.totalMatches).toBe(0);
    }
  });

  it("filters by regionId, bounds, layer, and truncates cleanly at limit", () => {
    const model = makeModel({ segments: [[0, 0, 10, 0, 0]], texts, calibration: CAL_1_50, referenceRegions: [detailRegion] });

    const byRegion = searchUnderlayText(model, { underlayId: UNDERLAY_ID, query: "102", regionId: "reg-a" });
    expect(byRegion.status).toBe("searched");
    if (byRegion.status === "searched") {
      expect(byRegion.totalMatches).toBe(2);
      expect(byRegion.matches.every((m) => m.regionId === "reg-a")).toBe(true);
    }

    const byBounds = searchUnderlayText(model, {
      underlayId: UNDERLAY_ID,
      query: "zone",
      bounds: { minX: 0, minY: 90, maxX: 100, maxY: 160 },
    });
    expect(byBounds.status).toBe("searched");
    if (byBounds.status === "searched") {
      expect(byBounds.matches.map((m) => m.text)).toEqual(["SUBZONE 103", "ZONE 101"]);
    }

    const byLayer = searchUnderlayText(model, { underlayId: UNDERLAY_ID, query: "102", layer: "PLAN" });
    expect(byLayer.status).toBe("searched");
    if (byLayer.status === "searched") {
      expect(byLayer.totalMatches).toBe(1);
      expect(byLayer.matches[0]?.layer).toBe("PLAN");
    }

    const limited = searchUnderlayText(model, { underlayId: UNDERLAY_ID, query: "zone", limit: 2 });
    expect(limited.status).toBe("searched");
    if (limited.status === "searched") {
      expect(limited.totalMatches).toBe(4);
      expect(limited.matches).toHaveLength(2);
      expect(limited.truncated).toBe(true);
    }
  });

  it("reports hasTextLayer: false when underlay has no text runs and fails closed on bad inputs", () => {
    const noTextModel = makeModel({ segments: [[0, 0, 100, 0, 0]] });
    const empty = searchUnderlayText(noTextModel, { underlayId: UNDERLAY_ID, query: "anything" });
    expect(empty).toMatchObject({
      status: "searched",
      hasTextLayer: false,
      matches: [],
      totalMatches: 0,
      truncated: false,
    });

    const withText = makeModel({ segments: [[0, 0, 10, 0, 0]], texts });
    expect(searchUnderlayText(withText, { underlayId: UNDERLAY_ID, query: "   " })).toMatchObject({
      status: "unavailable",
      hasTextLayer: false,
    });
    expect(searchUnderlayText(withText, { underlayId: UNDERLAY_ID, query: "a".repeat(201) })).toMatchObject({
      status: "unavailable",
      hasTextLayer: false,
    });
    expect(searchUnderlayText(withText, {
      underlayId: UNDERLAY_ID,
      query: "zone",
      limit: UNDERLAY_TEXT_SEARCH_MAX_LIMIT + 1,
    })).toMatchObject({ status: "unavailable", hasTextLayer: false });
    expect(searchUnderlayText(withText, {
      underlayId: UNDERLAY_ID,
      query: "zone",
      regionId: "missing-region",
    })).toMatchObject({ status: "unavailable", hasTextLayer: false });
  });
});
