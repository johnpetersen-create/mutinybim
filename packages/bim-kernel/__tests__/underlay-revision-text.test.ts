// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "@jest/globals";
import {
  asRevision,
  classifyUnderlayText,
  compareUnderlayLinework,
  crossCheckUnderlayPair,
  DEFAULT_SETTINGS,
  executeCommand,
  UNDERLAY_VECTORS_KIND,
  underlayVectorsRecord,
  withUpgradePolicy,
  type Command,
  type ModelState,
  type UnderlayVectorData,
  type UnderlayVectorText,
} from "../src";

type Seg = readonly [number, number, number, number, number];

const ROOM_SEGS: readonly Seg[] = [
  [0, 0, 6000, 0, 0],
  [6000, 0, 6000, 4000, 0],
  [6000, 4000, 0, 4000, 0],
  [0, 4000, 0, 0, 0],
];

function vectorsOf(
  texts: readonly UnderlayVectorText[] | undefined,
  opts?: { readonly scale?: number; readonly layers?: readonly string[]; readonly segments?: readonly Seg[] },
): UnderlayVectorData {
  const scale = opts?.scale ?? 1;
  const layerNames = opts?.layers ?? ["A-WALL", "A-ANNO"];
  const segs = (opts?.segments ?? ROOM_SEGS).map(
    ([x1, y1, x2, y2, li]): Seg => [x1 * scale, y1 * scale, x2 * scale, y2 * scale, li],
  );
  return {
    layers: layerNames.map((name) => ({ name, visible: true })),
    segments: segs,
    ...(texts !== undefined
      ? {
          texts: texts.map((t) => ({
            ...t,
            x: t.x * scale,
            y: t.y * scale,
            height: t.height * scale,
          })),
        }
      : {}),
    bounds: { minX: 0, minY: 0, maxX: 6000 * scale, maxY: 4000 * scale },
  };
}

function place(
  id: string,
  name: string,
  format: "dxf" | "dwg" | "pdf",
  vectors: UnderlayVectorData,
  levelId = "L1",
): Command {
  return {
    type: "place_underlay",
    underlayId: id,
    levelId,
    source: { format, provider: "local.cad", ref: name, name, ...(format === "pdf" ? { page: 1 } : {}) },
    placement: { kind: "level", levelId },
    calibration: format === "pdf" ? { method: "stated_scale", scale: "1:100" } : { method: "cad_units", unit: "mm" },
    vectors,
  };
}

function buildModel(commands: readonly Command[]): ModelState {
  const start: ModelState = {
    modelId: "underlay-text-diff",
    revision: asRevision(0),
    elements: {},
    connections: [],
    settings: { ...DEFAULT_SETTINGS, unitSystem: "metric" },
  };
  return withUpgradePolicy(() => true, () => {
    let model = start;
    for (const cmd of [{ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 } as Command, ...commands]) {
      const res = executeCommand(model, cmd);
      if (!res.ok) throw new Error(`${cmd.type} failed: ${res.error.message}`);
      model = { ...res.model, revision: asRevision(model.revision + 1) };
    }
    return model;
  });
}

// 1:100 PDF scale: mm -> PDF points
const PDF_SCALE = 72 / 2540;

describe("classifyUnderlayText", () => {
  it("classifies dimensions, revision tags, callouts, and general notes deterministically", () => {
    expect(classifyUnderlayText("10'-0\"")).toBe("dimension");
    expect(classifyUnderlayText("12'-6\"")).toBe("dimension");
    expect(classifyUnderlayText("12'-6 1/2\"")).toBe("dimension");
    expect(classifyUnderlayText("3200 mm")).toBe("dimension");
    expect(classifyUnderlayText("3.20 m")).toBe("dimension");
    expect(classifyUnderlayText("45°")).toBe("dimension");
    expect(classifyUnderlayText("REV 2")).toBe("revision_tag");
    expect(classifyUnderlayText("REV. B")).toBe("revision_tag");
    expect(classifyUnderlayText("Δ1")).toBe("revision_tag");
    expect(classifyUnderlayText("A-201")).toBe("callout");
    expect(classifyUnderlayText("3/A-501")).toBe("callout");
    expect(classifyUnderlayText("SEE A-202")).toBe("callout");
    expect(classifyUnderlayText("SECTION A-A")).toBe("callout");
    expect(classifyUnderlayText("STORAGE ROOM")).toBe("note");
    expect(classifyUnderlayText("VERIFY IN FIELD")).toBe("note");
  });
});

describe("compareUnderlayLinework text changes", () => {
  it("reports changed dimension, added revision tag, removed callout, and unchanged note", () => {
    const beforeTexts: UnderlayVectorText[] = [
      { x: 3000, y: 500, text: "10'-0\"", height: 200, layerIndex: 1 },
      { x: 4500, y: 2000, text: "A-201", height: 200, layerIndex: 1 },
      { x: 1500, y: 2000, text: "STORAGE", height: 200, layerIndex: 1 },
    ];
    const afterTexts: UnderlayVectorText[] = [
      { x: 3000, y: 500, text: "10'-6\"", height: 200, layerIndex: 1 },
      { x: 5200, y: 3500, text: "REV 2", height: 200, layerIndex: 1 },
      { x: 1500, y: 2000, text: "STORAGE", height: 200, layerIndex: 1 },
    ];
    const model = buildModel([
      place("cad-r1", "Plan R1.dxf", "dxf", vectorsOf(beforeTexts)),
      place("cad-r2", "Plan R2.dxf", "dxf", vectorsOf(afterTexts)),
    ]);

    const report = compareUnderlayLinework(model, "cad-r1", "cad-r2", 1);
    expect(report.textChanges).toEqual({
      status: "compared",
      toleranceMm: 1,
      unchangedCount: 1,
      addedCount: 1,
      removedCount: 1,
      changedCount: 1,
      added: [{ layer: "A-ANNO", text: "REV 2", kind: "revision_tag", atMm: { x: 5200, y: 3500, z: 0 } }],
      removed: [{ layer: "A-ANNO", text: "A-201", kind: "callout", atMm: { x: 4500, y: 2000, z: 0 } }],
      changed: [
        {
          layer: "A-ANNO",
          beforeLayer: "A-ANNO",
          beforeText: "10'-0\"",
          afterText: "10'-6\"",
          kind: "dimension",
          atMm: { x: 3000, y: 500, z: 0 },
        },
      ],
      truncated: false,
    });
  });

  it("matches content-addressed underlay_vectors records identically to inline vectors", () => {
    const beforeVec = vectorsOf([{ x: 1000, y: 1000, text: "3200 mm", height: 200, layerIndex: 1 }]);
    const afterVec = vectorsOf([{ x: 1000, y: 1000, text: "3450 mm", height: 200, layerIndex: 1 }]);
    const inlineModel = buildModel([
      place("r1", "R1.dxf", "dxf", beforeVec),
      place("r2", "R2.dxf", "dxf", afterVec),
    ]);
    const rec1 = underlayVectorsRecord(beforeVec);
    const rec2 = underlayVectorsRecord(afterVec);
    const u1 = inlineModel.elements["r1"];
    const u2 = inlineModel.elements["r2"];
    if (u1?.kind !== "drawing_underlay" || u2?.kind !== "drawing_underlay") throw new Error("Missing underlays");
    const { vectors: _v1, ...u1Rest } = u1;
    const { vectors: _v2, ...u2Rest } = u2;
    const recordModel: ModelState = {
      ...inlineModel,
      elements: {
        ...inlineModel.elements,
        [rec1.id]: rec1,
        [rec2.id]: rec2,
        r1: { ...u1Rest, vectorsDigest: rec1.digest },
        r2: { ...u2Rest, vectorsDigest: rec2.digest },
      },
    };
    expect(recordModel.elements[rec1.id]?.kind).toBe(UNDERLAY_VECTORS_KIND);
    expect(compareUnderlayLinework(recordModel, "r1", "r2", 1)).toEqual(
      compareUnderlayLinework(inlineModel, "r1", "r2", 1),
    );
  });

  it("fails closed to unavailable when either underlay lacks stored vector text", () => {
    const withText = vectorsOf([{ x: 1000, y: 1000, text: "10'-0\"", height: 200, layerIndex: 1 }]);
    const withoutText = vectorsOf(undefined);
    const emptyText = vectorsOf([]);
    const model = buildModel([
      place("a-text", "Rev A.dxf", "dxf", withText),
      place("b-none", "Rev B.dxf", "dxf", withoutText),
      place("c-empty", "Rev C.dxf", "dxf", emptyText),
    ]);

    const oneMissing = compareUnderlayLinework(model, "a-text", "b-none", 1);
    expect(oneMissing.textChanges).toEqual({
      status: "unavailable",
      reason: '"Rev B.dxf" has no stored vector text layer (raster or text-free vectors).',
    });

    const bothMissing = compareUnderlayLinework(model, "b-none", "c-empty", 1);
    expect(bothMissing.textChanges).toEqual({
      status: "unavailable",
      reason: 'Neither "Rev B.dxf" nor "Rev C.dxf" has a stored vector text layer (raster or text-free vectors).',
    });
  });

  it("skips text comparison when includeText is false and caps lists while keeping full counts", () => {
    const beforeTexts: UnderlayVectorText[] = [
      { x: 1000, y: 500, text: "10'-0\"", height: 200, layerIndex: 1 },
      { x: 2000, y: 500, text: "12'-0\"", height: 200, layerIndex: 1 },
    ];
    const afterTexts: UnderlayVectorText[] = [
      { x: 1000, y: 500, text: "10'-6\"", height: 200, layerIndex: 1 },
      { x: 2000, y: 500, text: "12'-6\"", height: 200, layerIndex: 1 },
    ];
    const model = buildModel([
      place("r1", "R1.dxf", "dxf", vectorsOf(beforeTexts)),
      place("r2", "R2.dxf", "dxf", vectorsOf(afterTexts)),
    ]);

    const skipped = compareUnderlayLinework(model, "r1", "r2", 1, 30, { includeText: false });
    expect(skipped).not.toHaveProperty("textChanges");

    const capped = compareUnderlayLinework(model, "r1", "r2", 1, 1);
    expect(capped.textChanges).toMatchObject({
      status: "compared",
      changedCount: 2,
      truncated: true,
    });
    if (capped.textChanges?.status === "compared") {
      expect(capped.textChanges.changed).toHaveLength(1);
    }
  });
});

describe("crossCheckUnderlayPair text cross-check", () => {
  const pair = {
    before: { cad: "cad-a", sheet: "pdf-a" },
    after: { cad: "cad-b", sheet: "pdf-b" },
  };

  it("reports shared edits in inBoth, PDF-only dimension edit in onlyInPdf, and CAD-only callout in onlyInCad", () => {
    const baseTexts: UnderlayVectorText[] = [
      { x: 3000, y: 500, text: "10'-0\"", height: 200, layerIndex: 1 },
      { x: 3000, y: 3500, text: "12'-0\"", height: 200, layerIndex: 1 },
      { x: 1500, y: 2000, text: "STORAGE", height: 200, layerIndex: 1 },
    ];
    // CAD Rev B updates the 10'-0" dimension to 10'-6" and adds callout A-202,
    // but forgets to update 12'-0".
    const cadAfterTexts: UnderlayVectorText[] = [
      { x: 3000, y: 500, text: "10'-6\"", height: 200, layerIndex: 1 },
      { x: 3000, y: 3500, text: "12'-0\"", height: 200, layerIndex: 1 },
      { x: 1500, y: 2000, text: "STORAGE", height: 200, layerIndex: 1 },
      { x: 5000, y: 2500, text: "A-202", height: 200, layerIndex: 1 },
    ];
    // PDF Rev B updates 10'-0" -> 10'-6" (with typographic quotes and 12 mm anchor shift),
    // also updates 12'-0" -> 12'-6" (PDF-only), and omits callout A-202.
    const pdfBeforeTexts: UnderlayVectorText[] = baseTexts.map((t) => ({ ...t, layerIndex: 0 }));
    const pdfAfterTexts: UnderlayVectorText[] = [
      { x: 3012, y: 504, text: "10\u2019-6\u201D", height: 200, layerIndex: 0 },
      { x: 3000, y: 3500, text: "12'-6\"", height: 200, layerIndex: 0 },
      { x: 1500, y: 2000, text: "STORAGE", height: 200, layerIndex: 0 },
    ];

    const model = buildModel([
      place("cad-a", "A-101 Rev A.dxf", "dxf", vectorsOf(baseTexts)),
      place("pdf-a", "A-101 Rev A.pdf", "pdf", vectorsOf(pdfBeforeTexts, { scale: PDF_SCALE, layers: ["PDF"] })),
      place("cad-b", "A-101 Rev B.dxf", "dxf", vectorsOf(cadAfterTexts)),
      place("pdf-b", "A-101 Rev B.pdf", "pdf", vectorsOf(pdfAfterTexts, { scale: PDF_SCALE, layers: ["PDF"] })),
    ]);

    const result = crossCheckUnderlayPair(model, pair, 1, 50);
    expect(result.textCrossCheck).toBeDefined();
    expect(result.textCrossCheck?.status).toBe("compared");
    if (result.textCrossCheck?.status !== "compared") throw new Error("Expected compared textCrossCheck");

    expect(result.textCrossCheck.inBothCount).toBe(1);
    expect(result.textCrossCheck.inBoth[0]?.cad).toMatchObject({
      change: "changed",
      beforeText: "10'-0\"",
      afterText: "10'-6\"",
      kind: "dimension",
    });
    expect(result.textCrossCheck.onlyInPdfCount).toBe(1);
    expect(result.textCrossCheck.onlyInPdf[0]).toMatchObject({
      change: "changed",
      beforeText: "12'-0\"",
      afterText: "12'-6\"",
      kind: "dimension",
    });
    expect(result.textCrossCheck.onlyInCadCount).toBe(1);
    expect(result.textCrossCheck.onlyInCad[0]).toMatchObject({
      change: "added",
      text: "A-202",
      kind: "callout",
    });
    expect(result.summary).toContain("1 CAD text change in A-101 Rev B.dxf is not shown on the sheet A-101 Rev B.pdf.");
    expect(result.summary).toContain("1 sheet text change in A-101 Rev B.pdf is not shown in the CAD file A-101 Rev B.dxf.");
  });

  it("matches an in-place CAD edit when PDF shifts the anchor slightly beyond single-file grid", () => {
    const baseTexts: UnderlayVectorText[] = [
      { x: 3000, y: 500, text: "10'-0\"", height: 200, layerIndex: 1 },
    ];
    const cadAfterTexts: UnderlayVectorText[] = [
      { x: 3000, y: 500, text: "10'-6\"", height: 200, layerIndex: 1 },
    ];
    // PDF anchor shifts by 15 mm (> gridMm = 1, <= pairToleranceMm = 50).
    const pdfAfterTexts: UnderlayVectorText[] = [
      { x: 3015, y: 500, text: "10'-6\"", height: 200, layerIndex: 0 },
    ];

    const model = buildModel([
      place("cad-a", "A.dxf", "dxf", vectorsOf(baseTexts)),
      place("pdf-a", "A.pdf", "pdf", vectorsOf(baseTexts.map((t) => ({ ...t, layerIndex: 0 })), { scale: PDF_SCALE, layers: ["PDF"] })),
      place("cad-b", "B.dxf", "dxf", vectorsOf(cadAfterTexts)),
      place("pdf-b", "B.pdf", "pdf", vectorsOf(pdfAfterTexts, { scale: PDF_SCALE, layers: ["PDF"] })),
    ]);

    const result = crossCheckUnderlayPair(model, pair, 1, 50);
    expect(result.textCrossCheck).toMatchObject({
      status: "compared",
      inBothCount: 1,
      onlyInCadCount: 0,
      onlyInPdfCount: 0,
    });
  });

  it("fails closed to unavailable when the PDF sheet has no vector text layer", () => {
    const cadBefore: UnderlayVectorText[] = [{ x: 3000, y: 500, text: "10'-0\"", height: 200, layerIndex: 1 }];
    const cadAfter: UnderlayVectorText[] = [{ x: 3000, y: 500, text: "10'-6\"", height: 200, layerIndex: 1 }];

    const model = buildModel([
      place("cad-a", "A.dxf", "dxf", vectorsOf(cadBefore)),
      place("pdf-a", "A.pdf", "pdf", vectorsOf(undefined, { scale: PDF_SCALE, layers: ["PDF"] })),
      place("cad-b", "B.dxf", "dxf", vectorsOf(cadAfter)),
      place("pdf-b", "B.pdf", "pdf", vectorsOf(undefined, { scale: PDF_SCALE, layers: ["PDF"] })),
    ]);

    const result = crossCheckUnderlayPair(model, pair, 1, 50);
    expect(result.cad.textChanges).toMatchObject({ status: "compared", changedCount: 1 });
    expect(result.sheet.textChanges).toEqual({
      status: "unavailable",
      reason: 'Neither "A.pdf" nor "B.pdf" has a stored vector text layer (raster or text-free vectors).',
    });
    expect(result.textCrossCheck).toEqual({
      status: "unavailable",
      reason: 'Neither "A.pdf" nor "B.pdf" has a stored vector text layer (raster or text-free vectors).',
    });
  });
});
