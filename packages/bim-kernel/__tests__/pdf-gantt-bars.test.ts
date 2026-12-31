/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import {
  asElementId,
  underlayVectorsRecord,
  type BimElement,
  type DrawingUnderlay,
  type UnderlayVectorData,
} from "@permitzip/bim-kernel";
import { reviewPdfGantt, suggestPdfGanttBands } from "@permitzip/bim-kernel/schedules";

const DIGEST = `sha256:${"4c2a".repeat(16)}`;
const rect = (x0: number, y0: number, x1: number, y1: number, layer = 1): [number, number, number, number, number][] => [
  [x0, y0, x1, y0, layer],
  [x1, y0, x1, y1, layer],
  [x1, y1, x0, y1, layer],
  [x0, y1, x0, y0, layer],
];

function makePdfUnderlay(overrides: Omit<Partial<DrawingUnderlay>, "id"> & { id?: string } = {}): DrawingUnderlay {
  const { id: rawId, ...rest } = overrides;
  const id = asElementId(rawId ?? "programme-pdf-01");
  return {
    id,
    kind: "drawing_underlay",
    version: 1,
    authoredRev: {},
    levelId: asElementId("L1"),
    source: {
      format: "pdf",
      provider: "local.cad",
      ref: "docs/Programme.pdf",
      page: 2,
      name: "Programme.pdf",
      sourceDigest: DIGEST,
    },
    ...rest,
  };
}

function sampleVectors(): UnderlayVectorData {
  // Page 480x160 pt (PDF Y up): border + header divider + vertical week lines + 3 rectangular Gantt bars + labels.
  const segments: [number, number, number, number, number][] = [
    ...rect(0, 0, 480, 160, 0),
    [0, 128, 480, 128, 0],
    [120, 20, 120, 128, 0],
    [200, 20, 200, 128, 0],
    [280, 20, 280, 128, 0],
    [360, 20, 360, 128, 0],
    [440, 20, 440, 128, 0],
    ...rect(120, 89, 200, 101, 1),
    ...rect(200, 64, 360, 76, 1),
    ...rect(280, 39, 450, 51, 1),
    // Square legend swatch (aspect ratio = 1) must be rejected.
    ...rect(15, 10, 25, 20, 1),
    // Tall vertical box (aspect ratio < 1) must be rejected.
    ...rect(40, 10, 48, 30, 1),
  ];
  return {
    layers: [
      { name: "G-GRID", color: "#64748b" },
      { name: "G-BAR", color: "#0f172a" },
      { name: "G-ANNO", color: "#334155" },
    ],
    segments,
    texts: [
      { x: 10, y: 140, text: "PROGRAMME ISSUE 1", height: 9, layerIndex: 2 },
      { x: 123, y: 116, text: "02 FEB", height: 7, layerIndex: 2 },
      { x: 203, y: 116, text: "09 FEB", height: 7, layerIndex: 2 },
      { x: 10, y: 92, text: "SURVEY", height: 7, layerIndex: 2 },
      { x: 10, y: 67, text: "SLAB POUR", height: 7, layerIndex: 2 },
      { x: 10, y: 42, text: "EQUIPMENT DELIVERY", height: 7, layerIndex: 2 },
      // Vertical rotated margin note must be ignored for horizontal row label matching.
      { x: 2, y: 90, text: "MARGIN", height: 7, rotationDeg: 90, layerIndex: 2 },
    ],
    bounds: { minX: 0, minY: 0, maxX: 480, maxY: 160 },
  };
}

describe("suggestPdfGanttBands", () => {
  it("detects rectangular vector Gantt bars, matches left-column labels, and keeps every endpoint pending with no dates", () => {
    const page = makePdfUnderlay({ vectors: sampleVectors() });
    const result = suggestPdfGanttBands({ [page.id]: page }, page);
    expect(result.status).toBe("ready");
    if (result.status !== "ready") throw new Error("expected ready");

    expect(result.scope).toBe("unconfirmed_bar_geometry_only");
    expect(result.source).toEqual({
      underlayId: "programme-pdf-01",
      name: "Programme.pdf",
      page: 2,
      sourceDigest: DIGEST,
    });
    expect(result.bands).toHaveLength(3);
    expect(result.bands.map((b) => [b.index, b.id, b.label, b.rowBand, b.geometry, b.layer])).toEqual([
      [1, "survey", "SURVEY", 1, "rectangle", "G-BAR"],
      [2, "slab-pour", "SLAB POUR", 2, "rectangle", "G-BAR"],
      [3, "equipment-delivery", "EQUIPMENT DELIVERY", 3, "rectangle", "G-BAR"],
    ]);

    // Normalized top-left 0..1 coordinates for Survey: x=120..200/480, y=89..101/160 -> top=1-101/160=0.3688, bottom=1-89/160=0.4438.
    expect(result.bands[0]!.bar).toEqual({
      kind: "pdf_page",
      page: 2,
      region: { left: 0.25, top: 0.3688, right: 0.4167, bottom: 0.4438 },
    });

    // Every endpoint is strictly pending with zero guessed dates and valid non-empty regions.
    for (const band of result.bands) {
      expect(band.start.state).toBe("pending");
      expect(band.endExclusive.state).toBe("pending");
      expect("date" in band.start).toBe(false);
      expect("date" in band.endExclusive).toBe(false);
      for (const loc of [band.bar, band.start.locator, band.endExclusive.locator]) {
        expect(loc.kind).toBe("pdf_page");
        expect(loc.page).toBe(2);
        expect(loc.region.left).toBeGreaterThanOrEqual(0);
        expect(loc.region.right).toBeLessThanOrEqual(1);
        expect(loc.region.left).toBeLessThan(loc.region.right);
        expect(loc.region.top).toBeGreaterThanOrEqual(0);
        expect(loc.region.bottom).toBeLessThanOrEqual(1);
        expect(loc.region.top).toBeLessThan(loc.region.bottom);
      }
    }

    // Suggested bands feed straight into reviewPdfGantt as valid all-pending rows.
    const pendingReview = reviewPdfGantt(
      { rows: result.bands.map((b) => ({ id: b.id, label: b.label ?? b.id, start: b.start, endExclusive: b.endExclusive })) },
      result.source,
    );
    expect([pendingReview.confirmedCount, pendingReview.pendingCount, pendingReview.invalidCount]).toEqual([0, 3, 0]);
  });

  it("resolves content-addressed underlay_vectors records via vectorsDigest", () => {
    const vectors = sampleVectors();
    const record = underlayVectorsRecord(vectors);
    const page = makePdfUnderlay({ vectorsDigest: record.digest });
    const elements: Record<string, BimElement> = { [page.id]: page, [record.id]: record };

    const result = suggestPdfGanttBands(elements, page);
    expect(result.status).toBe("ready");
    if (result.status !== "ready") throw new Error("expected ready");
    expect(result.bands.map((b) => b.id)).toEqual(["survey", "slab-pour", "equipment-delivery"]);
  });

  it("detects paired parallel horizontal edges and stacked thick-stroke bars while ignoring uniform table gridlines", () => {
    const vectors: UnderlayVectorData = {
      layers: [{ name: "BARS" }, { name: "GRID" }, { name: "TEXT" }],
      segments: [
        // Paired open horizontal bar (no vertical end caps) on row 1.
        [100, 120, 240, 120, 0],
        [100, 130, 240, 130, 0],
        // Tightly stacked horizontal strokes (thick fill) on row 2.
        [240, 80, 380, 80, 0],
        [240, 82, 380, 82, 0],
        [240, 84, 380, 84, 0],
        [240, 86, 380, 86, 0],
        // Evenly spaced horizontal table gridlines across 4 rows (must NOT be suggested as bars).
        [50, 20, 420, 20, 1],
        [50, 50, 420, 50, 1],
        [50, 80, 420, 80, 1],
        [50, 110, 420, 110, 1],
        [50, 140, 420, 140, 1],
      ],
      texts: [
        { x: 10, y: 122, text: "PHASE A", height: 7, layerIndex: 2 },
        { x: 10, y: 80, text: "PHASE B", height: 7, layerIndex: 2 },
      ],
      bounds: { minX: 0, minY: 0, maxX: 500, maxY: 160 },
    };
    const page = makePdfUnderlay({ vectors });
    const result = suggestPdfGanttBands({ [page.id]: page }, page);
    expect(result.status).toBe("ready");
    if (result.status !== "ready") throw new Error("expected ready");
    expect(result.bands.map((b) => [b.id, b.label, b.geometry, b.rowBand])).toEqual([
      ["phase-a", "PHASE A", "parallel_edges", 1],
      ["phase-b", "PHASE B", "parallel_edges", 2],
    ]);
  });

  it("groups multiple bars in the same row Y band left-to-right and disambiguates duplicate ids", () => {
    const vectors: UnderlayVectorData = {
      layers: [{ name: "G-BAR" }, { name: "G-TEXT" }],
      segments: [
        ...rect(260, 89, 360, 101, 0),
        ...rect(120, 90, 200, 100, 0),
        ...rect(160, 40, 300, 52, 0),
      ],
      texts: [
        { x: 10, y: 92, text: "A10", height: 7, layerIndex: 1 },
        { x: 35, y: 92, text: "POUR", height: 7, layerIndex: 1 },
        // Unlabeled second row -> fallback band-3 id.
      ],
      bounds: { minX: 0, minY: 0, maxX: 480, maxY: 160 },
    };
    const page = makePdfUnderlay({ vectors });
    const result = suggestPdfGanttBands({ [page.id]: page }, page);
    expect(result.status).toBe("ready");
    if (result.status !== "ready") throw new Error("expected ready");
    expect(result.bands.map((b) => [b.id, b.label, b.rowBand, b.bar.region.left])).toEqual([
      ["a10-pour", "A10 POUR", 1, 0.25],
      ["a10-pour-2", "A10 POUR", 1, 0.5417],
      ["band-3", null, 2, 0.3333],
    ]);
  });

  it("supports layer filtering while preserving row labels on visible annotation layers, and respects maxBands", () => {
    const vectors = sampleVectors();
    const page = makePdfUnderlay({ vectors });
    const filtered = suggestPdfGanttBands({ [page.id]: page }, page, { layers: ["g-bar"], maxBands: 2 });
    expect(filtered.status).toBe("ready");
    if (filtered.status !== "ready") throw new Error("expected ready");
    expect(filtered.bands.map((b) => [b.id, b.label])).toEqual([
      ["survey", "SURVEY"],
      ["slab-pour", "SLAB POUR"],
    ]);
    expect(filtered.truncated).toBe(true);
    expect(filtered.truncationNote).toContain("first 2 of 3");
  });

  it("fails closed (status: unavailable) on non-PDF underlays, raster/vectorless PDFs, missing records, and invalid bounds", () => {
    // 1. Missing element
    expect(suggestPdfGanttBands({}, undefined)).toMatchObject({ status: "unavailable", source: null, bands: [] });

    // 2. Non-PDF underlay (DWG)
    const dwg = makePdfUnderlay({
      id: "dwg-01",
      source: { format: "dwg", provider: "local.cad", ref: "plan.dwg", name: "plan.dwg" },
      vectors: sampleVectors(),
    });
    const dwgResult = suggestPdfGanttBands({ [dwg.id]: dwg }, dwg);
    expect(dwgResult).toMatchObject({ status: "unavailable", source: null, bands: [] });
    if (dwgResult.status === "unavailable") expect(dwgResult.reason).toContain("DWG");

    // 3. Raster / vectorless PDF (no vectors)
    const raster = makePdfUnderlay({ id: "raster-01" });
    const rasterResult = suggestPdfGanttBands({ [raster.id]: raster }, raster);
    expect(rasterResult).toMatchObject({ status: "unavailable", bands: [] });
    if (rasterResult.status === "unavailable") expect(rasterResult.reason).toContain("no extracted vector linework");

    // 4. Missing content-addressed underlay_vectors record
    const missingVec = makePdfUnderlay({ id: "missing-vec", vectorsDigest: `sha384:${"12".repeat(48)}` });
    const missingResult = suggestPdfGanttBands({ [missingVec.id]: missingVec }, missingVec);
    expect(missingResult).toMatchObject({ status: "unavailable", bands: [] });
    if (missingResult.status === "unavailable") expect(missingResult.reason).toContain("Missing vector linework");

    // 5. Degenerate / missing page bounds
    const badBounds = makePdfUnderlay({
      id: "bad-bounds",
      vectors: { ...sampleVectors(), bounds: { minX: 100, minY: 0, maxX: 100, maxY: 160 } },
    });
    const boundsResult = suggestPdfGanttBands({ [badBounds.id]: badBounds }, badBounds);
    expect(boundsResult).toMatchObject({ status: "unavailable", bands: [] });
    if (boundsResult.status === "unavailable") expect(boundsResult.reason).toContain("missing valid page bounds");
  });
});
