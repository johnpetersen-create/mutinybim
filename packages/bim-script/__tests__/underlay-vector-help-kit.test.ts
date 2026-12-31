/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import {
  asElementId,
  asRevision,
  DEFAULT_SETTINGS,
  REFERENCE_MEASUREMENTS_FEATURE,
  REFERENCE_REGIONS_FEATURE,
  REFERENCE_STRETCHED_SCALE_FEATURE,
  UNDERLAYS_VECTOR_RECORDS_FEATURE,
  underlayVectorsRecord,
  type DrawingUnderlay,
  type ModelState,
  type UnderlayVectorData,
} from "@permitzip/bim-kernel";
import {
  defineScript,
  documents,
  runScript,
  sliceModel,
  type UnderlayPolylineTrace,
  type UnderlayTextSearch,
} from "../src";

const FEATURES = [
  REFERENCE_MEASUREMENTS_FEATURE,
  REFERENCE_REGIONS_FEATURE,
  REFERENCE_STRETCHED_SCALE_FEATURE,
  UNDERLAYS_VECTOR_RECORDS_FEATURE,
];
const LEVEL_ID = asElementId("L1");
const UNDERLAY_ID = asElementId("u-pdf-2344");
const DIGEST = "sha256:" + "1".repeat(64);
const PAGE_SIZE = { x: 600, y: 400 } as const;
const MM_PER_UNIT = 20;

function seedPdfUnderlayModel(): ModelState {
  const vectors: UnderlayVectorData = {
    layers: [{ name: "PLAN" }, { name: "LABELS" }],
    segments: [
      // Open L-shaped run on page scale: (20,20)->(120,20)->(120,100) = 180 pt * 20 = 3600 mm
      [20, 20, 70, 20, 0],
      [70, 20, 120, 20, 0],
      [120, 20, 120, 100, 0],
      // Segment inside enlarged detail region (300..560, 20..260): (320,50)->(420,150)
      [320, 50, 420, 150, 0],
    ],
    texts: [
      { x: 30, y: 120, text: "CORRIDOR 101", height: 8, layerIndex: 1 },
      { x: 330, y: 200, text: "DETAIL A (1:20)", height: 8, layerIndex: 1 },
      { x: 330, y: 170, text: "CORRIDOR 102", height: 8, layerIndex: 1 },
    ],
    bounds: { minX: 0, minY: 0, maxX: PAGE_SIZE.x, maxY: PAGE_SIZE.y },
  };
  const vecRec = underlayVectorsRecord(vectors);
  const underlay: DrawingUnderlay = {
    id: UNDERLAY_ID,
    kind: "drawing_underlay",
    version: 1,
    authoredRev: {},
    levelId: LEVEL_ID,
    source: {
      format: "pdf",
      provider: "test",
      ref: "a101.pdf",
      page: 1,
      name: "A-101.pdf",
      sourceDigest: DIGEST,
    },
    calibration: {
      sourceOrigin: { x: 0, y: 0 },
      modelOrigin: { x: 0, y: 0 },
      mmPerUnit: MM_PER_UNIT,
      rotationDeg: 0,
      method: "stated_scale",
    },
    vectorsDigest: vecRec.digest,
  };
  return {
    modelId: "script-2344",
    revision: asRevision(0),
    elements: {
      [LEVEL_ID]: { id: LEVEL_ID, kind: "level", version: 1, authoredRev: {}, name: "Level 1", elevationMm: 0 },
      [vecRec.id]: vecRec,
      [UNDERLAY_ID]: underlay,
    },
    connections: [],
    settings: { ...DEFAULT_SETTINGS, unitSystem: "metric" },
  };
}

describe("documents.traceUnderlayPolyline and documents.searchUnderlayText (#2344)", () => {
  it("runs strictly read-only with zero commands emitted during trace and text search", async () => {
    const model = seedPdfUnderlayModel();
    let traced: UnderlayPolylineTrace | undefined;
    let found: UnderlayTextSearch | undefined;

    const script = defineScript({
      kind: "layout",
      reads: { levels: true, kinds: ["drawing_underlay"] },
      parameters: {},
      run(ctx) {
        traced = documents.traceUnderlayPolyline(ctx, {
          underlayId: UNDERLAY_ID,
          seed: { x: 45, y: 20.5 },
          mode: "polyline",
          pageSize: PAGE_SIZE,
        });
        found = documents.searchUnderlayText(ctx, {
          underlayId: UNDERLAY_ID,
          query: "corridor",
          match: "word",
        });
        ctx.report("Vector help", { traced, found });
      },
    });

    const out = await runScript(script, {
      slice: sliceModel(model, script.manifest.reads),
      values: {},
      scriptHash: "sha256:2344-ro",
    });

    expect(out.kind).toBe("edits");
    if (out.kind === "edits") {
      expect(out.batches.flatMap((b) => b.commands)).toHaveLength(0);
    }
    expect(traced?.status).toBe("traced");
    if (traced?.status === "traced") {
      expect(traced.points).toEqual([
        { x: 20, y: 20 },
        { x: 120, y: 20 },
        { x: 120, y: 100 },
      ]);
      expect(traced.measurement.status).toBe("calibrated");
      if (traced.measurement.status === "calibrated") {
        expect(traced.measurement.lengthMm).toBeCloseTo(3600, 6);
        expect(traced.measurement.lengthText).toBe("3 600 mm");
      }
    }
    expect(found?.status).toBe("searched");
    if (found?.status === "searched") {
      expect(found.hasTextLayer).toBe(true);
      expect(found.matches.map((m) => m.text)).toEqual(["CORRIDOR 102", "CORRIDOR 101"]);
    }
  });

  it("feeds confirmed traced points into documents.recordReferenceMeasurement for human approval, including stretched named regions", async () => {
    const model = seedPdfUnderlayModel();
    let tracedPage: UnderlayPolylineTrace | undefined;
    let tracedRegion: UnderlayPolylineTrace | undefined;
    let pageMeasurementId = "";
    let regionMeasurementId = "";

    const script = defineScript({
      kind: "layout",
      reads: { levels: true, kinds: ["drawing_underlay"] },
      parameters: {},
      run(ctx) {
        // 1. Calibrate a stretched named region on the right side of the sheet (sx=10, sy=12).
        const regionId = documents.calibrateReferenceRegion(ctx, {
          underlayId: UNDERLAY_ID,
          regionId: "reg-stretched",
          name: "Detail A",
          expectedDigest: DIGEST,
          pageSize: PAGE_SIZE,
          rect: { min: { x: 300, y: 20 }, max: { x: 560, y: 260 } },
          a: { x: 310, y: 30 },
          b: { x: 410, y: 30 },
          distanceMm: 1000,
          calibrationY: { a: { x: 310, y: 30 }, b: { x: 310, y: 130 }, distanceMm: 1200 },
        });

        // 2. Trace page-scale polyline and confirm via recordReferenceMeasurement.
        tracedPage = documents.traceUnderlayPolyline(ctx, {
          underlayId: UNDERLAY_ID,
          seed: { x: 45, y: 20 },
          mode: "polyline",
          pageSize: PAGE_SIZE,
        });
        if (tracedPage.status !== "traced" || tracedPage.measurement.status !== "calibrated") {
          throw new Error("Expected calibrated page trace");
        }
        pageMeasurementId = documents.recordReferenceMeasurement(ctx, {
          underlayId: UNDERLAY_ID,
          label: "Traced run",
          expectedDigest: DIGEST,
          expectedMmPerUnit: tracedPage.measurement.mmPerUnit,
          kind: "length",
          pageSize: PAGE_SIZE,
          points: [...tracedPage.points],
        });

        // 3. Trace stretched region diagonal and confirm via recordReferenceMeasurement.
        tracedRegion = documents.traceUnderlayPolyline(ctx, {
          underlayId: UNDERLAY_ID,
          seed: { x: 370, y: 100 },
          mode: "straight",
          regionId,
          pageSize: PAGE_SIZE,
        });
        if (tracedRegion.status !== "traced" || tracedRegion.measurement.status !== "calibrated") {
          throw new Error("Expected calibrated region trace");
        }
        regionMeasurementId = documents.recordReferenceMeasurement(ctx, {
          underlayId: UNDERLAY_ID,
          label: "Traced detail diagonal",
          expectedDigest: DIGEST,
          expectedMmPerUnit: tracedRegion.measurement.mmPerUnit,
          expectedMmPerUnitY: tracedRegion.measurement.mmPerUnitY,
          kind: "length",
          pageSize: PAGE_SIZE,
          points: [...tracedRegion.points],
        });

        const pageRow = documents.referenceMeasurement(ctx, UNDERLAY_ID, pageMeasurementId);
        const regionRow = documents.referenceMeasurement(ctx, UNDERLAY_ID, regionMeasurementId);
        ctx.report("Confirmed measurements", { pageRow, regionRow });
      },
    });

    const out = await runScript(script, {
      slice: sliceModel(model, script.manifest.reads, [], FEATURES),
      values: {},
      scriptHash: "sha256:2344-confirm",
    });

    expect(out.kind).toBe("edits");
    if (out.kind !== "edits") return;
    expect(out.batches.flatMap((b) => b.commands).map((c) => c.type)).toEqual([
      "calibrate_reference_region",
      "record_reference_measurement",
      "record_reference_measurement",
    ]);

    const report = out.report?.[0]?.value as {
      readonly pageRow: { readonly review: string; readonly quantity: { readonly value: number } } | null;
      readonly regionRow: { readonly review: string; readonly quantity: { readonly value: number }; readonly region: { readonly id: string } | null } | null;
    };
    expect(report.pageRow?.review).toBe("pending");
    expect(report.regionRow?.review).toBe("pending");
    expect(report.regionRow?.region?.id).toBe("reg-stretched");

    if (tracedPage?.status === "traced" && tracedPage.measurement.status === "calibrated") {
      expect(report.pageRow?.quantity.value).toBeCloseTo(tracedPage.measurement.quantity.value, 9);
    }
    if (tracedRegion?.status === "traced" && tracedRegion.measurement.status === "calibrated") {
      expect(tracedRegion.measurement.stretched).toBe(true);
      expect(tracedRegion.measurement.lengthMm).toBeCloseTo(Math.hypot(100 * 10, 100 * 12), 6);
      expect(report.regionRow?.quantity.value).toBeCloseTo(tracedRegion.measurement.quantity.value, 9);
    }
  });

  it("refuses unknown options, misspelled nested fields, and unread drawing_underlay", async () => {
    const model = seedPdfUnderlayModel();
    const runWith = async (fn: (ctx: Parameters<Parameters<typeof defineScript>[0]["run"]>[0]) => void, readsKinds = true) => {
      const script = defineScript({
        kind: "layout",
        reads: { levels: true, ...(readsKinds ? { kinds: ["drawing_underlay"] as const } : {}) },
        parameters: {},
        run: fn,
      });
      return runScript(script, { slice: sliceModel(model, script.manifest.reads), values: {}, scriptHash: "sha256:2344-err" });
    };

    await expect(runWith((ctx) => {
      documents.traceUnderlayPolyline(ctx, { underlayId: UNDERLAY_ID, seed: { x: 10, y: 10 }, mod: "straight" } as never);
    })).rejects.toThrow(/"mod".*"mode"/);

    await expect(runWith((ctx) => {
      documents.traceUnderlayPolyline(ctx, { underlayId: UNDERLAY_ID, seed: { x: 10, y: 10, z: 0 } as never });
    })).rejects.toThrow(/"z"/);

    await expect(runWith((ctx) => {
      documents.traceUnderlayPolyline(ctx, { underlayId: UNDERLAY_ID, seed: { x: 10, y: 10 }, mode: "stright" as never });
    })).rejects.toThrow(/did you mean "straight"/);

    await expect(runWith((ctx) => {
      documents.searchUnderlayText(ctx, { underlayId: UNDERLAY_ID, query: "101", limt: 5 } as never);
    })).rejects.toThrow(/"limt".*"limit"/);

    await expect(runWith((ctx) => {
      documents.searchUnderlayText(ctx, { underlayId: UNDERLAY_ID, query: "101", match: "exct" as never });
    })).rejects.toThrow(/did you mean "exact"/);

    await expect(runWith((ctx) => {
      documents.searchUnderlayText(ctx, { underlayId: UNDERLAY_ID, query: "101", bounds: { minX: 0, minY: 0, maxX: 10, maxY: 10, extra: 1 } as never });
    })).rejects.toThrow(/"extra"/);

    await expect(runWith((ctx) => {
      documents.traceUnderlayPolyline(ctx, { underlayId: UNDERLAY_ID, seed: { x: 10, y: 10 } });
    }, false)).rejects.toThrow(/Add "drawing_underlay" to reads\.kinds/);
  });
});
