/**
 * @jest-environment node
 *
 * Issue #2539 Step 1: CAD and PDF readers record the exact count of valid
 * vector segments and text items dropped when hitting the reader cap.
 */
import { ACadVersion, CadDocument, DxfWriter, Line, TextEntity, XYZ } from "@node-projects/acad-ts";
import { extractPdfVectorsFromOps, parseCadFile, type PdfOpsTable } from "../src";

const PDF_OPS: PdfOpsTable = {
  save: 10,
  restore: 11,
  transform: 12,
  constructPath: 91,
  moveTo: 13,
  lineTo: 14,
  curveTo: 15,
  curveTo2: 16,
  curveTo3: 17,
  closePath: 18,
  rectangle: 19,
};

describe("Issue #2539 Step 1: reader truncation counts", () => {
  it("records exact droppedSegments and droppedTexts when DXF exceeds limits, and omits them when complete", () => {
    const doc = new CadDocument(ACadVersion.AC1018);
    for (let i = 0; i < 150; i++) {
      const line = new Line();
      line.startPoint = new XYZ(i * 10, 0, 0);
      line.endPoint = new XYZ(i * 10, 100, 0);
      doc.entities?.add(line);
    }
    for (let i = 0; i < 70; i++) {
      const txt = new TextEntity();
      txt.insertPoint = new XYZ(i * 10, 50, 0);
      txt.value = `ROOM ${i + 1}`;
      txt.height = 10;
      doc.entities?.add(txt);
    }
    const chunks: string[] = [];
    DxfWriter.writeToStream({ write: (chunk: string) => { chunks.push(chunk); } }, doc, false);
    const bytes = new TextEncoder().encode(chunks.join(""));

    const truncated = parseCadFile(bytes, { format: "dxf", maxSegments: 100, maxTexts: 50 });
    expect(truncated.vectors.segments).toHaveLength(100);
    expect(truncated.vectors.droppedSegments).toBe(50);
    expect(truncated.vectors.texts).toHaveLength(50);
    expect(truncated.vectors.droppedTexts).toBe(20);
    expect(truncated.warnings.join(" ")).toContain("50 remaining segments were truncated");
    expect(truncated.warnings.join(" ")).toContain("20 remaining texts were truncated");

    const complete = parseCadFile(bytes, { format: "dxf" });
    expect(complete.vectors.segments).toHaveLength(150);
    expect(complete.vectors.droppedSegments).toBeUndefined();
    expect(complete.vectors.texts).toHaveLength(70);
    expect(complete.vectors.droppedTexts).toBeUndefined();
  });

  it("records exact droppedSegments and droppedTexts when PDF operator stream exceeds limits", () => {
    const fnArray: number[] = [];
    const argsArray: unknown[] = [];
    for (let i = 0; i < 140; i++) {
      fnArray.push(PDF_OPS.moveTo, PDF_OPS.lineTo);
      argsArray.push([i * 5, 0], [i * 5, 50]);
    }
    const textItems = Array.from({ length: 65 }, (_, i) => ({
      str: `LABEL ${i + 1}`,
      transform: [1, 0, 0, 1, i * 10, 20],
      height: 10,
    }));

    const truncated = extractPdfVectorsFromOps({ fnArray, argsArray }, PDF_OPS, textItems, 612, 792, {
      maxSegments: 100,
      maxTexts: 50,
    });
    expect(truncated.vectors.segments).toHaveLength(100);
    expect(truncated.vectors.droppedSegments).toBe(40);
    expect(truncated.vectors.texts).toHaveLength(50);
    expect(truncated.vectors.droppedTexts).toBe(15);
    expect(truncated.warnings.join(" ")).toContain("40 remaining segments were truncated");
    expect(truncated.warnings.join(" ")).toContain("15 remaining text items were truncated");

    const complete = extractPdfVectorsFromOps({ fnArray, argsArray }, PDF_OPS, textItems, 612, 792);
    expect(complete.vectors.segments).toHaveLength(140);
    expect(complete.vectors.droppedSegments).toBeUndefined();
    expect(complete.vectors.texts).toHaveLength(65);
    expect(complete.vectors.droppedTexts).toBeUndefined();
  });
});
