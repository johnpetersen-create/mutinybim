/**
 * @jest-environment node
 *
 * Issue #2539 script-layer verification:
 * - `sliceModel` auto-hydrates referenced `underlay_vectors` records for `reads: { kinds: ["drawing_underlay"] }`.
 * - `documents.underlays` surfaces `truncated`, `droppedSegments`, `droppedTexts`, `truncationNote`,
 *   and `vectorsMissing` / `vectorsMissingReason`.
 * - `documents.editUnderlay` and `documents.checkUnderlayAlignment` work seamlessly with record-backed vectors.
 */
import {
  asElementId,
  asRevision,
  DEFAULT_SETTINGS,
  executeCommand,
  gatedRecordFeatures,
  underlayVectorsIdOf,
  withUpgradePolicy,
  type DrawingUnderlay,
  type ModelState,
} from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { defineScript, documents, runScript, sliceModel } from "../src";

const FEATURES = [...new Set([...Object.values(PROTOCOL_FEATURES), ...gatedRecordFeatures()])];

function baseModel(): ModelState {
  return {
    modelId: "script-2539",
    revision: asRevision(0),
    elements: {
      [asElementId("L1")]: {
        id: asElementId("L1"),
        kind: "level",
        version: 1,
        authoredRev: {},
        name: "Level 1",
        elevationMm: 0,
      },
      [asElementId("w1")]: {
        id: asElementId("w1"),
        kind: "wall",
        wallType: "interior",
        version: 1,
        authoredRev: {},
        partition: { level: "L1", zone: "Z1", discipline: "architecture" },
        start: { x: 0, y: 0 },
        end: { x: 4000, y: 0 },
        thickness: 200,
        height: 3000,
      },
    },
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
}

describe("Issue #2539: bim-script underlay vector records & truncation", () => {
  it("hydrates underlay_vectors in sliceModel and reports truncation fields via documents.underlays", async () => {
    const placed = withUpgradePolicy(
      (f) => FEATURES.includes(f),
      () =>
        executeCommand(baseModel(), {
          type: "place_underlay",
          underlayId: "partial-dxf",
          levelId: "L1",
          source: { format: "dxf", provider: "local.cad", ref: "big.dxf", name: "Big Sheet.dxf" },
          calibration: { method: "cad_units", unit: "mm" },
          vectors: {
            layers: [{ name: "A-WALL" }, { name: "A-DOOR" }],
            segments: [[0, 100, 4000, 100, 0]],
            texts: [{ x: 2000, y: 300, text: "OFFICE", height: 150, layerIndex: 0 }],
            bounds: { minX: 0, minY: 0, maxX: 4000, maxY: 400 },
            cadUnit: "mm",
            droppedSegments: 10_000,
            droppedTexts: 250,
          },
        }),
    );
    expect(placed.ok).toBe(true);
    if (!placed.ok) return;
    const u = placed.model.elements["partial-dxf"] as DrawingUnderlay;
    expect(u.vectors).toBeUndefined();
    const vecId = underlayVectorsIdOf(u);
    expect(vecId).not.toBeNull();

    // Only requesting `drawing_underlay` automatically brings its `underlay_vectors` record into the slice.
    const slice = sliceModel(placed.model, { levels: true, kinds: ["drawing_underlay", "wall"] }, [], FEATURES);
    expect(slice.elements[vecId as string]).toBeDefined();

    const script = defineScript({
      kind: "layout",
      reads: { levels: true, kinds: ["drawing_underlay", "wall"] },
      parameters: {},
      run(ctx) {
        const list = documents.underlays(ctx);
        const align = documents.checkUnderlayAlignment(ctx, "partial-dxf");
        documents.editUnderlay(ctx, "partial-dxf", { opacityPct: 30, hiddenLayers: ["A-DOOR"] });
        const after = documents.underlays(ctx);
        ctx.report("underlays", { before: list, after, align });
      },
    });
    const res = await runScript(script, { slice, values: {}, scriptHash: "sha256:test2539a" });
    expect(res.kind).toBe("edits");
    if (res.kind !== "edits") return;
    const report = res.report?.[0]?.value as {
      before: ReturnType<typeof documents.underlays>;
      after: ReturnType<typeof documents.underlays>;
      align: ReturnType<typeof documents.checkUnderlayAlignment>;
    };
    expect(report.before[0]).toMatchObject({
      id: "partial-dxf",
      segmentCount: 1,
      textCount: 1,
      truncated: true,
      droppedSegments: 10_000,
      droppedTexts: 250,
    });
    expect(report.before[0]?.truncationNote).toContain("10,000 lines");
    expect(report.before[0]?.truncationNote).toContain("250 text items");
    expect(report.after[0]).toMatchObject({
      opacityPct: 30,
      hiddenLayers: ["A-DOOR"],
      segmentCount: 1,
      truncated: true,
    });
    expect(report.align.truncated).toBe(true);
    expect(report.align.droppedSegments).toBe(10_000);
    expect(report.align.summary).toContain("Partial drawing");
  });

  it("reports a missing underlay_vectors record honestly in documents.underlays", async () => {
    const placed = withUpgradePolicy(
      (f) => FEATURES.includes(f),
      () =>
        executeCommand(baseModel(), {
          type: "place_underlay",
          underlayId: "missing-dxf",
          levelId: "L1",
          source: { format: "dxf", provider: "local.cad", ref: "gone.dxf", name: "Gone.dxf" },
          calibration: { method: "cad_units", unit: "mm" },
          vectors: {
            layers: [{ name: "A-WALL" }],
            segments: [[0, 100, 4000, 100, 0]],
            bounds: { minX: 0, minY: 0, maxX: 4000, maxY: 400 },
            cadUnit: "mm",
          },
        }),
    );
    if (!placed.ok) throw new Error("setup failed");
    const u = placed.model.elements["missing-dxf"] as DrawingUnderlay;
    const vecId = underlayVectorsIdOf(u);
    if (!vecId) throw new Error("Expected vecId");
    const corrupted: ModelState = {
      ...placed.model,
      elements: Object.fromEntries(Object.entries(placed.model.elements).filter(([k]) => k !== vecId)),
    };

    const slice = sliceModel(corrupted, { levels: true, kinds: ["drawing_underlay"] }, [], FEATURES);
    const script = defineScript({
      kind: "layout",
      reads: { levels: true, kinds: ["drawing_underlay"] },
      parameters: {},
      run(ctx) {
        ctx.report("list", documents.underlays(ctx));
      },
    });
    const res = await runScript(script, { slice, values: {}, scriptHash: "sha256:test2539b" });
    expect(res.kind).toBe("edits");
    if (res.kind !== "edits") return;
    const rows = res.report?.[0]?.value as ReturnType<typeof documents.underlays>;
    expect(rows[0]).toMatchObject({
      id: "missing-dxf",
      vectorsMissing: true,
      segmentCount: 0,
    });
    expect(rows[0]?.vectorsMissingReason).toContain("Gone.dxf");
  });
});
