/**
 * @jest-environment node
 *
 * Vector drafting quality & parity tests across SVG and PDF:
 * 1. Right-angle corners: solid connected line chains emit continuous miter-joined
 *    paths (`0 j`, `1 J`, `h` on closed boxes) and standalone lines emit round caps
 *    (`1 J`) — eliminating butt-cap V-notches in PDF and browser PDF previews.
 * 2. Junction dots & circular fills: blocky 4-line heavy square junction dots and
 *    faceted circular fill polygons render as true `<circle>` elements in SVG and
 *    true cubic-Bézier circles (`c` curves) in PDF.
 */
import { PDFArray, PDFDocument, PDFRawStream, decodePDFRawStream } from "pdf-lib";
import {
  collectConnectedSolidLineChain,
  detectCircularFill,
  detectSquareJunctionDot,
  sceneToSvg,
  type Primitive,
  type SheetScene,
} from "@permitzip/bim-kernel";
import { renderSheetPdfWith } from "../src/pdf-core";

async function pdfOperators(bytes: Uint8Array): Promise<string> {
  const doc = await PDFDocument.load(bytes);
  const contents = doc.getPage(0).node.Contents();
  const streams: PDFRawStream[] = contents instanceof PDFRawStream ? [contents] : [];
  if (contents instanceof PDFArray) {
    for (const ref of contents.asArray()) {
      const resolved = doc.context.lookup(ref);
      if (resolved instanceof PDFRawStream) streams.push(resolved);
    }
  }
  return streams.map((s) => new TextDecoder().decode(decodePDFRawStream(s).decode())).join("\n");
}

function makeScene(primitives: readonly Primitive[]): SheetScene {
  return {
    paper: { x: 200, y: 150 },
    primitives,
    details: [],
    tags: [],
    dimensions: [],
    schedule: [],
    revision: 1,
  };
}

const META = { title: "Drafting Parity Test", modelRevision: 1, snapshotSha256: "test-sha", renderer: "test" };

describe("vector drafting parity (PDF + SVG corners, caps, and true circles)", () => {
  it("chains consecutive 90-degree box edges into a closed miter-joined PDF path with round caps (zero V-notches)", async () => {
    const box: Primitive[] = [
      { kind: "line", a: { x: 20, y: 20 }, b: { x: 60, y: 20 }, pen: "medium" },
      { kind: "line", a: { x: 60, y: 20 }, b: { x: 60, y: 50 }, pen: "medium" },
      { kind: "line", a: { x: 60, y: 50 }, b: { x: 20, y: 50 }, pen: "medium" },
      { kind: "line", a: { x: 20, y: 50 }, b: { x: 20, y: 20 }, pen: "medium" },
      // Plus a standalone line and a dashed line (must also carry 1 J round cap, never butt cap)
      { kind: "line", a: { x: 80, y: 20 }, b: { x: 120, y: 20 }, pen: "wide" },
      { kind: "line", a: { x: 80, y: 35 }, b: { x: 120, y: 35 }, pen: "medium", dash: [4, 1.5] },
    ];

    const chain = collectConnectedSolidLineChain(box, 0);
    expect(chain).not.toBeNull();
    expect(chain!.closed).toBe(true);
    expect(chain!.count).toBe(4);
    expect(chain!.points).toHaveLength(4);

    const pdf = await renderSheetPdfWith(makeScene(box), META, null);
    const ops = await pdfOperators(pdf.bytes);

    // Closed box emits explicit Round cap (1 J), Miter join (0 j), and closePath (h) before stroke (S)
    expect(ops).toMatch(/\b1 J\b/);
    expect(ops).toMatch(/\b0 j\b/);
    expect(ops).toMatch(/\bh\s+S\b/);
    // No butt cap (0 J) anywhere in the linework stream
    expect(ops).not.toMatch(/\b0 J\b/);
  });

  it("converts tiny closed heavy square junction dots into true filled circles in SVG and cubic-Bezier circles in PDF", async () => {
    const cx = 50;
    const cy = 40;
    const r = 0.75;
    const dotLines: Primitive[] = [
      { kind: "line", a: { x: cx - r, y: cy - r }, b: { x: cx + r, y: cy - r }, pen: "heavy" },
      { kind: "line", a: { x: cx + r, y: cy - r }, b: { x: cx + r, y: cy + r }, pen: "heavy" },
      { kind: "line", a: { x: cx + r, y: cy + r }, b: { x: cx - r, y: cy + r }, pen: "heavy" },
      { kind: "line", a: { x: cx - r, y: cy + r }, b: { x: cx - r, y: cy - r }, pen: "heavy" },
    ];

    const detected = detectSquareJunctionDot(dotLines, 0);
    expect(detected).not.toBeNull();
    expect(detected!.center.x).toBeCloseTo(cx, 4);
    expect(detected!.center.y).toBeCloseTo(cy, 4);
    expect(detected!.radius).toBeCloseTo(0.9, 4);

    const scene = makeScene(dotLines);
    const svg = sceneToSvg(scene);
    // True vector <circle>, zero blocky <line> segments
    expect(svg).toContain(`<circle cx="50.00" cy="40.00" r="0.90" fill="#000" stroke="none"/>`);
    expect(svg).not.toContain("<line ");

    const pdf = await renderSheetPdfWith(scene, META, null);
    const ops = await pdfOperators(pdf.bytes);
    // True PDF cubic Bezier circle (4 `c` curves + fill `f`), zero stroked straight line segments (`l`)
    const bezierCount = (ops.match(/ c\b/g) ?? []).length;
    expect(bezierCount).toBe(4);
    expect(ops).toMatch(/\bf\b/);
    expect(ops).not.toMatch(/ l\b/);
  });

  it("converts faceted circular fill polygons into true circles while preserving non-circular polygons", async () => {
    const circlePts = Array.from({ length: 12 }, (_, i) => {
      const a = (i / 12) * Math.PI * 2;
      return { x: 90 + 1.2 * Math.cos(a), y: 60 + 1.2 * Math.sin(a) };
    });
    const quadPts = [
      { x: 10, y: 10 },
      { x: 30, y: 10 },
      { x: 30, y: 20 },
      { x: 10, y: 20 },
    ];
    // Quarter-circle wedge must NOT be misclassified as a full circle
    const wedgePts = [
      { x: 120, y: 60 },
      ...Array.from({ length: 8 }, (_, i) => {
        const a = (i / 7) * (Math.PI / 2);
        return { x: 120 + 5 * Math.cos(a), y: 60 + 5 * Math.sin(a) };
      }),
    ];

    expect(detectCircularFill(circlePts)).not.toBeNull();
    expect(detectCircularFill(quadPts)).toBeNull();
    expect(detectCircularFill(wedgePts)).toBeNull();

    const scene = makeScene([
      { kind: "fill", points: circlePts, grey: 0 },
      { kind: "fill", points: quadPts, grey: 0.8 },
      { kind: "fill", points: wedgePts, grey: 0 },
    ]);
    const svg = sceneToSvg(scene);
    expect(svg).toContain(`<circle cx="90.00" cy="60.00" r="1.200" fill="#000000" stroke="none"/>`);
    // Quad and wedge stay polygons
    expect((svg.match(/<polygon /g) ?? []).length).toBe(2);

    const pdf = await renderSheetPdfWith(scene, META, null);
    const ops = await pdfOperators(pdf.bytes);
    // Circular fill renders with 4 cubic Bezier segments
    expect((ops.match(/ c\b/g) ?? []).length).toBe(4);
  });

  it("emits round caps on circle primitives so PDF ellipse paths seal cleanly", async () => {
    const scene = makeScene([{ kind: "circle", at: { x: 40, y: 40 }, r: 3.5, pen: "medium" }]);
    const pdf = await renderSheetPdfWith(scene, META, null);
    const ops = await pdfOperators(pdf.bytes);
    expect(ops).toMatch(/\b1 J\b/);
    expect((ops.match(/ c\b/g) ?? []).length).toBe(4);
  });

  it("omits zero, negative, and NaN width stroked primitives in both PDF and SVG while preserving fills", async () => {
    const nonPositive: Primitive[] = [
      { kind: "line", a: { x: 10, y: 10 }, b: { x: 60, y: 10 }, pen: "thin", widthMm: 0 },
      { kind: "line", a: { x: 10, y: 15 }, b: { x: 60, y: 15 }, pen: "thin", widthMm: -0.5 },
      { kind: "line", a: { x: 10, y: 20 }, b: { x: 60, y: 20 }, pen: "thin", widthMm: Number.NaN },
      { kind: "rect", at: { x: 10, y: 25 }, size: { x: 30, y: 15 }, pen: "medium", widthMm: 0 },
      { kind: "rect", at: { x: 50, y: 25 }, size: { x: 30, y: 15 }, pen: "medium", widthMm: -1 },
      { kind: "rect", at: { x: 90, y: 25 }, size: { x: 30, y: 15 }, pen: "medium", widthMm: Number.NaN },
      { kind: "circle", at: { x: 30, y: 60 }, r: 8, pen: "heavy", widthMm: 0 },
      { kind: "circle", at: { x: 60, y: 60 }, r: 8, pen: "heavy", widthMm: -0.25 },
      { kind: "circle", at: { x: 90, y: 60 }, r: 8, pen: "heavy", widthMm: Number.NaN },
      { kind: "stroke", points: [{ x: 10, y: 80 }, { x: 50, y: 80 }], widthMm: 0 },
      { kind: "stroke", points: [{ x: 10, y: 85 }], widthMm: -1 },
      { kind: "stroke", points: [{ x: 10, y: 90 }, { x: 50, y: 90 }], widthMm: Number.NaN },
      { kind: "stroke", points: [{ x: 10, y: 95 }, { x: 50, y: 95 }], widthMm: 0, markupId: "m-zero" },
      { kind: "fill", points: [{ x: 10, y: 105 }, { x: 40, y: 105 }, { x: 40, y: 125 }, { x: 10, y: 125 }], grey: 0.5 },
    ];

    const scene = makeScene(nonPositive);
    const pdf = await renderSheetPdfWith(scene, META, null);
    const ops = await pdfOperators(pdf.bytes);
    // No stroke operators (S, s, B, b) or line-width operators (w) are emitted, and no NaN corrupts the stream.
    expect(ops).not.toMatch(/(?:^|\s)[SsBb](?:\s|$)/);
    expect(ops).not.toMatch(/(?:^|\s)w(?:\s|$)/);
    expect(ops).not.toContain("NaN");
    // The fill primitive is still emitted cleanly.
    expect(ops).toMatch(/(?:^|\s)f\*?(?:\s|$)/);

    const svg = sceneToSvg(scene);
    expect(svg).not.toContain("<line ");
    expect(svg).not.toContain("<circle ");
    expect(svg).not.toContain("<path ");
    expect(svg).not.toContain("NaN");
    expect(svg.match(/<rect /g)).toHaveLength(1);
    expect(svg.match(/<polygon /g)).toHaveLength(1);

    // Positive-width primitives alongside non-positive ones still emit their stroke normally.
    const mixed = makeScene([
      ...nonPositive,
      { kind: "line", a: { x: 10, y: 135 }, b: { x: 60, y: 135 }, pen: "thin", widthMm: 0.5 },
    ]);
    const mixedPdf = await renderSheetPdfWith(mixed, META, null);
    const mixedOps = await pdfOperators(mixedPdf.bytes);
    expect(mixedOps.match(/(?:^|\s)S(?:\s|$)/g)).toHaveLength(1);
    expect(mixedOps).not.toMatch(/(?:^|\s)0\s+w(?:\s|$)/);
    expect(mixedOps).not.toContain("NaN");
  });
});
