/**
 * @jest-environment node
 *
 * Script-kit tests for documents.compareUnderlayLinework text change reporting
 * and CAD/PDF text cross-checking (#2321).
 */
import { describe, expect, it } from "@jest/globals";
import { DEFAULT_SETTINGS, asRevision, type ModelState } from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES, serverProtocol } from "@permitzip/bim-sync";
import { building, defineScript, documents, runScript, sliceModel, units, type ScriptContext } from "../src";

const EMPTY: ModelState = { modelId: "underlay-text-kit-test", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const FEATURES = [...new Set([...Object.values(PROTOCOL_FEATURES), ...serverProtocol().features])];

type Line = { readonly x1: number; readonly y1: number; readonly x2: number; readonly y2: number; readonly layer?: string };
type TextSpec = { readonly x: number; readonly y: number; readonly text: string; readonly height?: number; readonly layer?: string };

const WALL: Line = { x1: 0, y1: 0, x2: 6000, y2: 0, layer: "A-WALL" };
const PDF_SCALE = 72 / 2540;
const onSheetLine = (l: Line): Line => ({
  x1: l.x1 * PDF_SCALE,
  y1: l.y1 * PDF_SCALE,
  x2: l.x2 * PDF_SCALE,
  y2: l.y2 * PDF_SCALE,
  layer: "PDF",
});
const onSheetText = (t: TextSpec): TextSpec => ({
  x: t.x * PDF_SCALE,
  y: t.y * PDF_SCALE,
  text: t.text,
  height: (t.height ?? 200) * PDF_SCALE,
  layer: "PDF",
});

async function runCompare(run: (ctx: ScriptContext) => void) {
  const script = defineScript({ kind: "layout", reads: { levels: true, kinds: ["drawing_underlay"] }, parameters: {}, run });
  const out = await runScript(script, { slice: sliceModel(EMPTY, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:underlay-text" });
  if (out.kind !== "edits") throw new Error(`Expected edits output, got ${out.kind}.`);
  return out.report?.[0]?.value as Record<string, unknown>;
}

describe("documents.compareUnderlayLinework text changes", () => {
  it("surfaces textChanges and textCrossCheck for CAD and PDF revision pairs", async () => {
    const result = await runCompare((ctx) => {
      const level = building.level(ctx, { id: "L1", name: "Level 1", elevation: units.mm(0) });
      const host = { kind: "level", level } as const;
      const dxf = (name: string, texts: readonly TextSpec[]) =>
        documents.linkCad(ctx, {
          name,
          format: "dxf",
          host,
          vectors: { unit: "mm", layers: [{ name: "A-WALL" }, { name: "A-ANNO" }], segments: [WALL], texts },
        });
      const pdf = (name: string, texts: readonly TextSpec[]) =>
        documents.linkCad(ctx, {
          name,
          format: "pdf",
          page: 1,
          host,
          paperScale: "1:100",
          vectors: { layers: [{ name: "PDF" }], segments: [onSheetLine(WALL)], texts: texts.map(onSheetText) },
        });

      const baseTexts: TextSpec[] = [
        { x: 3000, y: 500, text: "10'-0\"", layer: "A-ANNO" },
        { x: 3000, y: 2500, text: "12'-0\"", layer: "A-ANNO" },
        { x: 1000, y: 1500, text: "OFFICE", layer: "A-ANNO" },
      ];
      const cadBefore = dxf("A-101 R1.dxf", baseTexts);
      const cadAfter = dxf("A-101 R2.dxf", [
        { x: 3000, y: 500, text: "10'-6\"", layer: "A-ANNO" },
        { x: 3000, y: 2500, text: "12'-0\"", layer: "A-ANNO" },
        { x: 1000, y: 1500, text: "OFFICE", layer: "A-ANNO" },
        { x: 4500, y: 1500, text: "REV 2", layer: "A-ANNO" },
      ]);
      const pdfBefore = pdf("A-101 R1.pdf", baseTexts);
      const pdfAfter = pdf("A-101 R2.pdf", [
        { x: 3000, y: 500, text: "10'-6\"", layer: "A-ANNO" },
        { x: 3000, y: 2500, text: "12'-6\"", layer: "A-ANNO" },
        { x: 1000, y: 1500, text: "OFFICE", layer: "A-ANNO" },
      ]);

      ctx.report(
        "Compare",
        documents.compareUnderlayLinework(ctx, cadBefore, cadAfter, {
          grid: units.mm(1),
          pairTolerance: units.mm(50),
          sheets: { before: pdfBefore, after: pdfAfter },
        }),
      );
    });

    expect(result.textChanges).toMatchObject({
      status: "compared",
      unchangedCount: 2,
      changedCount: 1,
      addedCount: 1,
      removedCount: 0,
      changed: [{ beforeText: "10'-0\"", afterText: "10'-6\"", kind: "dimension" }],
      added: [{ text: "REV 2", kind: "revision_tag" }],
    });
    expect(result.textCrossCheck).toMatchObject({
      status: "compared",
      inBothCount: 1,
      onlyInPdfCount: 1,
      onlyInCadCount: 1,
      onlyInPdf: [{ change: "changed", beforeText: "12'-0\"", afterText: "12'-6\"", kind: "dimension" }],
      onlyInCad: [{ change: "added", text: "REV 2", kind: "revision_tag" }],
    });
    expect((result.sheetCheck as Record<string, unknown>).textCrossCheck).toEqual(result.textCrossCheck);
  });

  it("supports includeText: false and textTolerance overrides", async () => {
    const skipped = await runCompare((ctx) => {
      const level = building.level(ctx, { id: "L1", name: "Level 1", elevation: units.mm(0) });
      const host = { kind: "level", level } as const;
      const a = documents.linkCad(ctx, {
        name: "R1.dxf",
        format: "dxf",
        host,
        vectors: { unit: "mm", layers: [{ name: "A-WALL" }], segments: [WALL], texts: [{ x: 1000, y: 500, text: "A-201" }] },
      });
      const b = documents.linkCad(ctx, {
        name: "R2.dxf",
        format: "dxf",
        host,
        vectors: { unit: "mm", layers: [{ name: "A-WALL" }], segments: [WALL], texts: [{ x: 1010, y: 500, text: "A-202" }] },
      });
      ctx.report("Both", {
        withoutText: documents.compareUnderlayLinework(ctx, a, b, { grid: units.mm(1), includeText: false }),
        withTolerance: documents.compareUnderlayLinework(ctx, a, b, { grid: units.mm(1), textTolerance: units.mm(20) }),
      });
    });

    expect(skipped.withoutText).not.toHaveProperty("textChanges");
    expect((skipped.withTolerance as Record<string, unknown>).textChanges).toMatchObject({
      status: "compared",
      changedCount: 1,
      addedCount: 0,
      removedCount: 0,
      changed: [{ beforeText: "A-201", afterText: "A-202", kind: "callout" }],
    });
  });

  it("rejects misspelled options and nested sheets typos via assertKnownOptions", () => {
    const fakeCtx = { edit: () => undefined, id: () => "x", report: () => undefined } as unknown as ScriptContext;
    expect(() =>
      documents.compareUnderlayLinework(fakeCtx, "a", "b", { grid: units.mm(1), includText: true } as never),
    ).toThrow(/"includText".*"includeText"/);
    expect(() =>
      documents.compareUnderlayLinework(fakeCtx, "a", "b", { grid: units.mm(1), sheets: { befor: "p1", after: "p2" } as never }),
    ).toThrow(/"befor".*"before"/);
  });
});
