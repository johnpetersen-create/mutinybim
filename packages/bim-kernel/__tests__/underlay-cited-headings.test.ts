// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 * @mutinybim-bare-kernel
 */
import {
  DEFAULT_SETTINGS,
  asElementId,
  asRevision,
  proposeCitedScheduleAndLegend,
  underlayVectorsRecord,
  type BimElement,
  type DrawingUnderlay,
  type ModelState,
  type UnderlayVectorData,
} from "../src";

function makeModel(elements: readonly BimElement[]): ModelState {
  return {
    modelId: "cited-pdf-test",
    revision: asRevision(1),
    connections: [],
    settings: DEFAULT_SETTINGS,
    elements: Object.fromEntries(elements.map((e) => [e.id, e])),
  };
}

function pdfUnderlay(
  id: string,
  opts: {
    name?: string;
    ref?: string;
    page?: number;
    format?: "pdf" | "dxf" | "dwg" | "image";
    sourceDigest?: string;
    sourceFileDigest?: string;
    vectors?: UnderlayVectorData;
    vectorsDigest?: string;
  } = {},
): DrawingUnderlay {
  return {
    id: asElementId(id),
    kind: "drawing_underlay",
    version: 1,
    authoredRev: {},
    levelId: asElementId("L1"),
    source: {
      format: opts.format ?? "pdf",
      provider: "local.cad",
      ref: opts.ref ?? `${id}.pdf`,
      ...(opts.format === undefined || opts.format === "pdf" ? { page: opts.page ?? 1 } : {}),
      name: opts.name ?? "S-601.pdf",
      ...(opts.sourceDigest !== undefined ? { sourceDigest: opts.sourceDigest } : {}),
      ...(opts.sourceFileDigest !== undefined ? { sourceFileDigest: opts.sourceFileDigest } : {}),
    },
    ...(opts.vectors !== undefined ? { vectors: opts.vectors } : {}),
    ...(opts.vectorsDigest !== undefined ? { vectorsDigest: opts.vectorsDigest } : {}),
  };
}

describe("proposeCitedScheduleAndLegend", () => {
  it("extracts ordered multi-column schedule headings and two-column/inline legend entries with exact citations", () => {
    const vectors: UnderlayVectorData = {
      layers: [{ name: "TEXT" }, { name: "GRID" }],
      segments: [
        // Horizontal rule below schedule headers
        [35, 452, 540, 452, 1],
        // Vertical dividers between 4 columns
        [110, 452, 110, 490, 1],
        [270, 452, 270, 490, 1],
        [390, 452, 390, 490, 1],
      ],
      texts: [
        // Title banner
        { x: 40, y: 505, text: "COMPONENT SCHEDULE", height: 12, layerIndex: 0 },
        // Header row (intentionally out of x-order in raw array to verify sorting!)
        { x: 400, y: 468, text: "REMARKS", height: 9, layerIndex: 0 },
        { x: 44, y: 468, text: "MARK", height: 9, layerIndex: 0 },
        { x: 280, y: 474, text: "RATED", height: 8, layerIndex: 0 },
        { x: 280, y: 462, text: "OUTPUT", height: 8, layerIndex: 0 },
        { x: 118, y: 468, text: "DESCRIPTION", height: 9, layerIndex: 0 },
        // Body row (must NOT be mistaken for headings)
        { x: 44, y: 432, text: "C-1", height: 8, layerIndex: 0 },
        { x: 118, y: 432, text: "Primary Module", height: 8, layerIndex: 0 },
        { x: 280, y: 432, text: "250", height: 8, layerIndex: 0 },
        { x: 400, y: 432, text: "Standard", height: 8, layerIndex: 0 },
        // Legend block
        { x: 40, y: 260, text: "SYMBOL LEGEND", height: 11, layerIndex: 0 },
        { x: 40, y: 238, text: "CODE", height: 8, layerIndex: 0 },
        { x: 125, y: 238, text: "DESCRIPTION", height: 8, layerIndex: 0 },
        { x: 40, y: 218, text: "A1", height: 8, layerIndex: 0 },
        { x: 125, y: 218, text: "Primary Assembly", height: 8, layerIndex: 0 },
        { x: 40, y: 198, text: "B2", height: 8, layerIndex: 0 },
        { x: 125, y: 198, text: "Secondary Assembly", height: 8, layerIndex: 0 },
        { x: 40, y: 178, text: "C3 — Control Module", height: 8, layerIndex: 0 },
      ],
      bounds: { minX: 35, minY: 160, maxX: 540, maxY: 520 },
    };

    const rec = underlayVectorsRecord(vectors);
    const u = pdfUnderlay("u-pdf-1", {
      name: "Sheet-601.pdf",
      ref: "file-601",
      page: 3,
      sourceDigest: "sha256:0123456789abcdef0123456789abcdef",
      vectorsDigest: rec.digest,
    });
    const model = makeModel([u, rec]);
    const beforeSnapshot = JSON.stringify(model);

    const result = proposeCitedScheduleAndLegend(model, {
      underlayId: "u-pdf-1",
      scheduleRegion: { minX: 35, minY: 420, maxX: 540, maxY: 520 },
      legendRegion: { minX: 35, minY: 165, maxX: 360, maxY: 275 },
    });

    // Pure read-only: model unchanged.
    expect(JSON.stringify(model)).toBe(beforeSnapshot);
    expect(result.status).toBe("proposed");
    if (result.status !== "proposed") return;

    expect(result.citation).toMatchObject({
      underlayId: "u-pdf-1",
      sourceName: "Sheet-601.pdf",
      sourceRef: "file-601",
      page: 3,
      sourceDigest: "sha256:0123456789abcdef0123456789abcdef",
      vectorsDigest: rec.digest,
      sourceUnit: "pdf-point",
    });

    expect(result.schedule.detected).toBe(true);
    expect(result.schedule.headings.map((h) => h.label)).toEqual(["MARK", "DESCRIPTION", "RATED OUTPUT", "REMARKS"]);
    expect(result.schedule.headings.map((h) => h.key)).toEqual(["mark", "description", "rated_output", "remarks"]);
    expect(result.schedule.headings.map((h) => h.index)).toEqual([0, 1, 2, 3]);
    expect(result.schedule.headings[0]?.citation).toMatchObject({
      underlayId: "u-pdf-1",
      sourceName: "Sheet-601.pdf",
      page: 3,
    });
    expect(result.schedule.citationLine).toContain("Sheet-601.pdf");
    expect(result.schedule.citationLine).toContain("p. 3");

    expect(result.legend.detected).toBe(true);
    expect(result.legend.entries.map((e) => [e.code, e.description])).toEqual([
      ["A1", "Primary Assembly"],
      ["B2", "Secondary Assembly"],
      ["C3", "Control Module"],
    ]);
    expect(result.legend.entries[0]?.citation.page).toBe(3);
    expect(result.legend.citationLine).toContain("Sheet-601.pdf");
  });

  it("auto-detects schedule header band and legend block without explicit regions", () => {
    const u = pdfUnderlay("u-auto", {
      name: "Auto.pdf",
      page: 1,
      vectors: {
        layers: [{ name: "0" }],
        segments: [],
        texts: [
          { x: 40, y: 500, text: "ID", height: 9, layerIndex: 0 },
          { x: 140, y: 500, text: "NAME", height: 9, layerIndex: 0 },
          { x: 280, y: 500, text: "VALUE", height: 9, layerIndex: 0 },
          { x: 40, y: 470, text: "1", height: 8, layerIndex: 0 },
          { x: 140, y: 470, text: "Alpha", height: 8, layerIndex: 0 },
          { x: 280, y: 470, text: "10", height: 8, layerIndex: 0 },
          { x: 40, y: 240, text: "ABBREVIATIONS", height: 10, layerIndex: 0 },
          { x: 40, y: 215, text: "TYP: Typical", height: 8, layerIndex: 0 },
          { x: 40, y: 195, text: "NTS - Not To Scale", height: 8, layerIndex: 0 },
        ],
        bounds: { minX: 40, minY: 180, maxX: 360, maxY: 510 },
      },
    });
    const res = proposeCitedScheduleAndLegend(makeModel([u]), { underlayId: "Auto.pdf" });
    expect(res.status).toBe("proposed");
    if (res.status !== "proposed") return;
    expect(res.schedule.headings.map((h) => h.label)).toEqual(["ID", "NAME", "VALUE"]);
    expect(res.legend.entries.map((e) => [e.code, e.description])).toEqual([
      ["TYP", "Typical"],
      ["NTS", "Not To Scale"],
    ]);
  });

  it("reports warnings for duplicate/short headings, duplicate/orphan legend codes, and truncated vectors", () => {
    const u = pdfUnderlay("u-warn", {
      vectors: {
        layers: [{ name: "TEXT" }],
        segments: [],
        droppedTexts: 12,
        texts: [
          { x: 40, y: 460, text: "X", height: 8, layerIndex: 0 },
          { x: 120, y: 460, text: "NOTE", height: 8, layerIndex: 0 },
          { x: 240, y: 460, text: "NOTE", height: 8, layerIndex: 0 },
          { x: 40, y: 240, text: "LEGEND", height: 9, layerIndex: 0 },
          { x: 40, y: 215, text: "K1 — First item", height: 8, layerIndex: 0 },
          { x: 40, y: 195, text: "K1 — Duplicate item", height: 8, layerIndex: 0 },
          { x: 40, y: 175, text: "ORPHAN9", height: 8, layerIndex: 0 },
          { x: 40, y: 155, text: "This is a freeform unparsed paragraph line", height: 8, layerIndex: 0 },
        ],
        bounds: { minX: 40, minY: 150, maxX: 360, maxY: 470 },
      },
    });
    const res = proposeCitedScheduleAndLegend(makeModel([u]), {
      underlayId: "u-warn",
      scheduleRegion: { minX: 30, minY: 445, maxX: 320, maxY: 480 },
      legendRegion: { minX: 30, minY: 145, maxX: 360, maxY: 255 },
    });
    expect(res.status).toBe("proposed");
    if (res.status !== "proposed") return;

    expect(res.schedule.headings.map((h) => h.key)).toEqual(["x", "note", "note_2"]);
    expect(res.schedule.headings[1]?.confidence).toBe("low");
    const codes = res.warnings.map((w) => w.code);
    expect(codes).toContain("truncated_vectors");
    expect(codes).toContain("short_heading");
    expect(codes).toContain("duplicate_heading");
    expect(codes).toContain("duplicate_legend_code");
    expect(codes).toContain("orphan_legend_code");
    expect(codes).toContain("unparsed_legend_line");
    // Orphan code is never fabricated into a legend entry.
    expect(res.legend.entries.map((e) => e.code)).toEqual(["K1", "K1"]);
  });

  it("fails closed on raster PDF, text-less PDF, non-PDF underlay, missing underlay, bad region, and empty region", () => {
    const raster = pdfUnderlay("u-raster");
    const noText = pdfUnderlay("u-notext", {
      vectors: { layers: [{ name: "0" }], segments: [[0, 0, 100, 0, 0]], texts: [], bounds: { minX: 0, minY: 0, maxX: 100, maxY: 10 } },
    });
    const dxf = pdfUnderlay("u-dxf", { format: "dxf", name: "plan.dxf" });
    const missingVec = pdfUnderlay("u-missing-vec", {
      vectorsDigest: "sha384:000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000",
    });
    const withText = pdfUnderlay("u-ok", {
      vectors: {
        layers: [{ name: "TEXT" }],
        segments: [],
        texts: [{ x: 40, y: 400, text: "MARK", height: 8, layerIndex: 0 }],
        bounds: { minX: 40, minY: 400, maxX: 80, maxY: 410 },
      },
    });
    const model = makeModel([raster, noText, dxf, missingVec, withText]);

    expect(proposeCitedScheduleAndLegend(model, { underlayId: "nope" })).toMatchObject({ status: "unavailable", code: "missing_underlay" });
    expect(proposeCitedScheduleAndLegend(model, { underlayId: "u-dxf" })).toMatchObject({ status: "unavailable", code: "not_pdf" });
    expect(proposeCitedScheduleAndLegend(model, { underlayId: "u-raster" })).toMatchObject({ status: "unavailable", code: "no_vectors" });
    expect(proposeCitedScheduleAndLegend(model, { underlayId: "u-missing-vec" })).toMatchObject({ status: "unavailable", code: "missing_vectors" });
    expect(proposeCitedScheduleAndLegend(model, { underlayId: "u-notext" })).toMatchObject({ status: "unavailable", code: "no_text" });
    expect(
      proposeCitedScheduleAndLegend(model, { underlayId: "u-ok", scheduleRegion: { minX: 100, minY: 0, maxX: 50, maxY: 100 } }),
    ).toMatchObject({ status: "unavailable", code: "invalid_region" });
    expect(
      proposeCitedScheduleAndLegend(model, { underlayId: "u-ok", layers: ["NO_SUCH_LAYER"] }),
    ).toMatchObject({ status: "unavailable", code: "invalid_layers" });
    expect(
      proposeCitedScheduleAndLegend(model, { underlayId: "u-ok", scheduleRegion: { minX: 500, minY: 500, maxX: 600, maxY: 600 } }),
    ).toMatchObject({ status: "unavailable", code: "empty_region" });
  });
});
