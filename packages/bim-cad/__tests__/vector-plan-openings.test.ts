/**
 * @jest-environment node
 *
 * Issue #2260 (Later Steps 1 & 3):
 * - Doors from swing arcs + leaf lines with host-wall placement coordinates
 *   (`wallIndex`, `alongMm`, `widthMm`, `hingeSide`, `swingSide`, `confidence`, `evidence`).
 * - Windows from wall breaks carrying parallel glazing/sill/frame segments
 *   (`glazed_break`) or window-layer spans (`layered_break`).
 * - Ambiguous wall breaks with neither swing arc nor glazing lines reported
 *   honestly in `notes`, never guessed as doors or windows.
 * - Linked DWG/DXF vector plans parsed through `parseCadFile` and read through
 *   the same `readRegisteredPlan` primitive.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { ACadVersion, Arc, CadDocument, Layer, Line, TextEntity, XYZ } from "@node-projects/acad-ts";
import { PDFDocument, StandardFonts, appendBezierCurve, concatTransformationMatrix, lineTo, moveTo, popGraphicsState, pushGraphicsState, setLineWidth, stroke } from "pdf-lib";
import type { UnderlayVectorData } from "@permitzip/bim-kernel";
import { extractPdfVectorsFromOps, parseCadFile, readPlanFromVectors, readRegisteredPlan, type PdfOperatorListLike, type PdfOpsTable, type PdfTextItemLike } from "../src";
import { writeDxfBytes } from "../src/dxf-file";

const ROOT = resolve(__dirname, "../../..");
const MM_PER_PT = (25.4 / 72) * 50; // 1:50
const ORIGIN_PT = { x: 80, y: 80 } as const;
type P = readonly [number, number];

function arcCurve(c: P, r: number, a0Deg: number, a1Deg: number): { start: P; c1: P; c2: P; end: P } {
  const a0 = (a0Deg * Math.PI) / 180;
  const a1 = (a1Deg * Math.PI) / 180;
  const h = (4 / 3) * Math.tan((a1 - a0) / 4) * r;
  const start: P = [c[0] + r * Math.cos(a0), c[1] + r * Math.sin(a0)];
  const end: P = [c[0] + r * Math.cos(a1), c[1] + r * Math.sin(a1)];
  return {
    start,
    c1: [start[0] - h * Math.sin(a0), start[1] + h * Math.cos(a0)],
    c2: [end[0] + h * Math.sin(a1), end[1] - h * Math.cos(a1)],
    end,
  };
}

/**
 * Synthetic 8000 x 5000 mm room at 1:50 with 200 mm walls, 2 swing doors and 2 glazed windows:
 * - South wall (y=0): Door 1 at x=1000..1900 (hinge left at 1000, swings inward +y -> side=1)
 *                     Window 1 at x=4000..5500 (double glazing y=-15,+15 + jambs)
 * - East wall (x=8000): Door 2 at y=2000..2900 (hinge right at 2900, swings outward +x -> side=-1)
 * - North wall (y=5000): Window 2 at x=2500..3700 (3 evenly spaced sill+glass+sill lines at y=4900,5000,5100)
 * - West wall (x=0): unbroken
 */
async function buildOpeningsPlanPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setCreator("MutinyBIM synthetic test fixture");
  doc.setCreationDate(new Date(Date.UTC(2026, 0, 1)));
  doc.setModificationDate(new Date(Date.UTC(2026, 0, 1)));
  const page = doc.addPage([842, 595]);
  const k = 1 / MM_PER_PT;
  const lines: ReadonlyArray<readonly [P, P]> = [
    // South wall faces broken at Door 1 (1000..1900) and Window 1 (4000..5500)
    [[-100, -100], [1000, -100]], [[1900, -100], [4000, -100]], [[5500, -100], [8100, -100]],
    [[100, 100], [1000, 100]], [[1900, 100], [4000, 100]], [[5500, 100], [7900, 100]],
    [[1000, -100], [1000, 100]], [[1900, -100], [1900, 100]],
    // Window 1 jambs and double glazing lines (30 mm apart)
    [[4000, -100], [4000, 100]], [[5500, -100], [5500, 100]],
    [[4000, -15], [5500, -15]], [[4000, 15], [5500, 15]],
    // East wall faces broken at Door 2 (2000..2900)
    [[8100, -100], [8100, 2000]], [[8100, 2900], [8100, 5100]],
    [[7900, 100], [7900, 2000]], [[7900, 2900], [7900, 4900]],
    [[7900, 2000], [8100, 2000]], [[7900, 2900], [8100, 2900]],
    // North wall faces broken at Window 2 (2500..3700) with 3 evenly spaced sill+glass+sill lines
    [[-100, 5100], [2500, 5100]], [[3700, 5100], [8100, 5100]],
    [[100, 4900], [2500, 4900]], [[3700, 4900], [7900, 4900]],
    [[2500, 4900], [2500, 5100]], [[3700, 4900], [3700, 5100]],
    [[2500, 4900], [3700, 4900]], [[2500, 5000], [3700, 5000]], [[2500, 5100], [3700, 5100]],
    // West wall unbroken
    [[-100, -100], [-100, 5100]], [[100, 100], [100, 4900]],
  ];
  const ops = [pushGraphicsState(), concatTransformationMatrix(k, 0, 0, k, ORIGIN_PT.x, ORIGIN_PT.y), setLineWidth(10)];
  for (const [a, b] of lines) ops.push(moveTo(a[0], a[1]), lineTo(b[0], b[1]), stroke());
  // Door 1: hinge (1000,100), strike (1900,100), leaf tip (1000,1000) -> hingeSide "left", swingSide 1
  ops.push(moveTo(1000, 100), lineTo(1000, 1000), stroke());
  const s1 = arcCurve([1000, 100], 900, 0, 90);
  ops.push(moveTo(...s1.start), appendBezierCurve(...s1.c1, ...s1.c2, ...s1.end), stroke());
  // Door 2: hinge (8100,2900), strike (8100,2000), leaf tip (9000,2900) -> hingeSide "right", swingSide -1
  ops.push(moveTo(8100, 2900), lineTo(9000, 2900), stroke());
  const s2 = arcCurve([8100, 2900], 900, -90, 0);
  ops.push(moveTo(...s2.start), appendBezierCurve(...s2.c1, ...s2.c2, ...s2.end), stroke());
  ops.push(popGraphicsState());
  page.pushOperators(...ops);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  page.drawText("STUDIO 201", { x: ORIGIN_PT.x + 3000 * k, y: ORIGIN_PT.y + 2500 * k, size: 9, font });
  return doc.save({ useObjectStreams: false });
}

async function readPdfVectors(build: () => Promise<Uint8Array>): Promise<UnderlayVectorData> {
  const dir = mkdtempSync(join(tmpdir(), "mutiny-openings-pdf-"));
  try {
    const file = join(dir, "plan.pdf");
    writeFileSync(file, await build());
    const out = execFileSync(process.execPath, [join(__dirname, "fixtures", "pdf-operator-list.mjs"), file], { cwd: ROOT, encoding: "utf8", timeout: 60_000 });
    const page = JSON.parse(out) as { OPS: PdfOpsTable; opList: PdfOperatorListLike; textItems: PdfTextItemLike[]; width: number; height: number };
    return extractPdfVectorsFromOps(page.opList, page.OPS, page.textItems, page.width, page.height).vectors;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("vector PDF doors and glazed window breaks (#2260)", () => {
  let vectors: UnderlayVectorData;
  beforeAll(async () => {
    vectors = await readPdfVectors(buildOpeningsPlanPdf);
  }, 90_000);

  const grid = (mx: number, my: number) => ({
    sheet: { x: ORIGIN_PT.x + mx / MM_PER_PT, y: ORIGIN_PT.y + my / MM_PER_PT },
    modelMm: { x: mx, y: my },
  });
  const frame = {
    crop: { minX: ORIGIN_PT.x - 40, minY: ORIGIN_PT.y - 40, maxX: ORIGIN_PT.x + 9500 / MM_PER_PT, maxY: ORIGIN_PT.y + 5500 / MM_PER_PT },
    controls: [grid(0, 0), grid(8000, 0), grid(0, 5000)],
    toleranceMm: 1,
  };

  it("detects both swing doors and both glazed windows on 4 continuous walls with zero spurious notes", () => {
    const read = readRegisteredPlan(vectors, frame, "metric");
    expect(read.walls).toHaveLength(4);
    expect(read.notes).toEqual([]);
    expect(read.labels.map((l) => l.text)).toContain("STUDIO 201");

    // Both swing doors carry host-wall placement coordinates + hingeSide / swingSide.
    expect(read.doors).toHaveLength(2);
    const southDoor = read.doors.find((d) => Math.abs(d.hinge.y - 100) <= 2)!;
    const eastDoor = read.doors.find((d) => Math.abs(d.hinge.x - 8100) <= 2)!;
    expect(southDoor).toMatchObject({
      evidence: "swing_arc",
      confidence: "high",
      hingeSide: "left",
      swingSide: 1,
    });
    expect(southDoor.wallIndex).not.toBeNull();
    expect(southDoor.alongMm).toBeCloseTo(1450, 0);
    expect(southDoor.centerAlongWallMm).toBe(southDoor.alongMm);
    expect(southDoor.widthMm).toBeCloseTo(900, 0);
    expect(read.walls[southDoor.wallIndex!]!.start).toMatchObject({ x: 0, y: 0 });
    expect(read.walls[southDoor.wallIndex!]!.end).toMatchObject({ x: 8000, y: 0 });

    expect(eastDoor).toMatchObject({
      evidence: "swing_arc",
      confidence: "high",
      hingeSide: "right",
      swingSide: -1,
    });
    expect(eastDoor.wallIndex).not.toBeNull();
    expect(eastDoor.alongMm).toBeCloseTo(2450, 0);
    expect(eastDoor.widthMm).toBeCloseTo(900, 0);
    expect(read.walls[eastDoor.wallIndex!]!.start).toMatchObject({ x: 8000, y: 0 });
    expect(read.walls[eastDoor.wallIndex!]!.end).toMatchObject({ x: 8000, y: 5000 });

    // Both windows (double glazing on south wall + 3-line sill/glass/sill on north wall) are read cleanly.
    expect(read.windows).toHaveLength(2);
    const southWin = read.windows.find((w) => Math.abs(w.center.y) <= 2)!;
    const northWin = read.windows.find((w) => Math.abs(w.center.y - 5000) <= 2)!;

    expect(southWin).toMatchObject({ evidence: "glazed_break", confidence: "high", wallIndex: southDoor.wallIndex });
    expect(southWin.alongMm).toBeCloseTo(4750, 0);
    expect(southWin.widthMm).toBeCloseTo(1500, 0);
    expect(southWin.from.x).toBeCloseTo(4000, 0);
    expect(southWin.to.x).toBeCloseTo(5500, 0);
    expect(southWin.segmentIds.length).toBeGreaterThanOrEqual(4);

    expect(northWin).toMatchObject({ evidence: "glazed_break", confidence: "high" });
    expect(northWin.alongMm).toBeCloseTo(3100, 0);
    expect(northWin.widthMm).toBeCloseTo(1200, 0);
    expect(northWin.from.x).toBeCloseTo(2500, 0);
    expect(northWin.to.x).toBeCloseTo(3700, 0);
    expect(northWin.segmentIds.length).toBeGreaterThanOrEqual(5);
  });

  it("preserves door and window host coordinates and swing/hinge orientation under a 90 degree rotated frame", () => {
    const rotGrid = (mx: number, my: number) => ({
      sheet: { x: ORIGIN_PT.x + mx / MM_PER_PT, y: ORIGIN_PT.y + my / MM_PER_PT },
      modelMm: { x: -my + 1000, y: mx + 2000 },
    });
    const read = readRegisteredPlan(vectors, {
      ...frame,
      controls: [rotGrid(0, 0), rotGrid(8000, 0), rotGrid(0, 5000)],
    }, "metric");
    expect(read.walls).toHaveLength(4);
    expect(read.doors).toHaveLength(2);
    expect(read.windows).toHaveLength(2);
    const d1 = read.doors.find((d) => Math.abs((d.alongMm ?? 0) - 1450) <= 2)!;
    const d2 = read.doors.find((d) => Math.abs((d.alongMm ?? 0) - 2450) <= 2)!;
    expect(d1.hingeSide).toBe("left");
    expect(d1.swingSide).toBe(1);
    expect(d2.hingeSide).toBe("right");
    expect(d2.swingSide).toBe(-1);
    const w1 = read.windows.find((w) => Math.abs(w.widthMm - 1500) <= 2)!;
    expect(w1.alongMm).toBeCloseTo(4750, 0);
    expect(w1.center.x).toBeCloseTo(1000, 0);
    expect(w1.center.y).toBeCloseTo(6750, 0);
  });
});

describe("ambiguous wall breaks are reported in notes, never guessed (#2260)", () => {
  it("keeps a bare 1000 mm wall break with jambs unbridged and reports it as a note", () => {
    const vectors: UnderlayVectorData = {
      cadUnit: "mm",
      layers: [{ name: "A-WALL" }],
      bounds: { minX: 0, minY: -100, maxX: 6000, maxY: 100 },
      segments: [
        [0, -100, 2000, -100, 0], [3000, -100, 6000, -100, 0],
        [0, 100, 2000, 100, 0], [3000, 100, 6000, 100, 0],
        [2000, -100, 2000, 100, 0], [3000, -100, 3000, 100, 0],
      ],
    };
    const read = readPlanFromVectors(vectors, { mmPerPoint: 1, units: "metric" });
    expect(read.walls).toHaveLength(2);
    expect(read.doors).toEqual([]);
    expect(read.windows).toEqual([]);
    expect(read.notes).toEqual([
      expect.objectContaining({
        reason: expect.stringMatching(/1 000 mm wall break .* has no door swing or window glazing lines, so it was not read as a door or window\./),
        segmentIds: ["s4", "s5"],
      }),
    ]);
  });

  it("does not misclassify an open passage with a single floor-line threshold as a window", () => {
    const vectors: UnderlayVectorData = {
      cadUnit: "mm",
      layers: [{ name: "A-WALL" }],
      bounds: { minX: 0, minY: -100, maxX: 6000, maxY: 100 },
      segments: [
        [0, -100, 2000, -100, 0], [3200, -100, 6000, -100, 0],
        [0, 100, 2000, 100, 0], [3200, 100, 6000, 100, 0],
        // Single line at the bottom face (threshold) — not interior glazing, no jambs.
        [2000, -100, 3200, -100, 0],
      ],
    };
    const read = readPlanFromVectors(vectors, { mmPerPoint: 1, units: "metric" });
    expect(read.windows).toEqual([]);
    expect(read.doors).toEqual([]);
    expect(read.notes.some((n) => n.reason.includes("wall break"))).toBe(true);
  });
});

describe("DWG/DXF vector plan support through parseCadFile + readRegisteredPlan (#2260)", () => {
  function buildDxfPlan(unitScale: number): Uint8Array {
    const doc = new CadDocument(ACadVersion.AC1018);
    doc.updateCollections(true, true);
    const layer = (name: string) => {
      const l = new Layer(name);
      doc.layers?.add(l);
      return l;
    };
    const wallLayer = layer("A-WALL");
    const doorLayer = layer("A-DOOR");
    const glazLayer = layer("A-GLAZ");
    const annoLayer = layer("A-ANNO");
    const addLine = (x1: number, y1: number, x2: number, y2: number, l: Layer) => {
      const ent = new Line();
      ent.startPoint = new XYZ(x1 / unitScale, y1 / unitScale, 0);
      ent.endPoint = new XYZ(x2 / unitScale, y2 / unitScale, 0);
      ent.layer = l;
      doc.entities?.add(ent);
    };
    // 6000 x 4000 mm room, 200 mm thick walls:
    // South wall (y=0): swing door 1000..1900, glazed window 3200..4600
    addLine(-100, -100, 1000, -100, wallLayer);
    addLine(1900, -100, 3200, -100, wallLayer);
    addLine(4600, -100, 6100, -100, wallLayer);
    addLine(100, 100, 1000, 100, wallLayer);
    addLine(1900, 100, 3200, 100, wallLayer);
    addLine(4600, 100, 5900, 100, wallLayer);
    addLine(1000, -100, 1000, 100, wallLayer);
    addLine(1900, -100, 1900, 100, wallLayer);
    // Swing door on A-DOOR
    const swing = new Arc();
    swing.center = new XYZ(1000 / unitScale, 100 / unitScale, 0);
    swing.radius = 900 / unitScale;
    swing.startAngle = 0;
    swing.endAngle = Math.PI / 2;
    swing.layer = doorLayer;
    doc.entities?.add(swing);
    addLine(1000, 100, 1000, 1000, doorLayer);
    // Glazed window on A-GLAZ (double glass + jambs)
    addLine(3200, -100, 3200, 100, glazLayer);
    addLine(4600, -100, 4600, 100, glazLayer);
    addLine(3200, -15, 4600, -15, glazLayer);
    addLine(3200, 15, 4600, 15, glazLayer);
    // North wall (y=4000): layered-break window 2000..3200 (single sill line on A-GLAZ)
    addLine(-100, 4100, 2000, 4100, wallLayer);
    addLine(3200, 4100, 6100, 4100, wallLayer);
    addLine(100, 3900, 2000, 3900, wallLayer);
    addLine(3200, 3900, 5900, 3900, wallLayer);
    addLine(2000, 4000, 3200, 4000, glazLayer);
    // East wall (x=6000): wall_break door 1500..2400 (sliding/pocket line on A-DOOR, no arc)
    addLine(6100, -100, 6100, 1500, wallLayer);
    addLine(6100, 2400, 6100, 4100, wallLayer);
    addLine(5900, 100, 5900, 1500, wallLayer);
    addLine(5900, 2400, 5900, 3900, wallLayer);
    addLine(6000, 1500, 6000, 2400, doorLayer);
    // West wall unbroken
    addLine(-100, -100, -100, 4100, wallLayer);
    addLine(100, 100, 100, 3900, wallLayer);
    // Unrelated annotation line + room label
    addLine(500, 2000, 1500, 2000, annoLayer);
    const label = new TextEntity("CONF 301");
    label.insertPoint = new XYZ(3000 / unitScale, 2000 / unitScale, 0);
    label.height = 150 / unitScale;
    label.layer = annoLayer;
    doc.entities?.add(label);
    return writeDxfBytes(doc);
  }

  it.each([
    ["mm", 1],
    ["m", 1000],
  ] as const)("reads walls, doors, windows and labels from a real %s DXF file", (cadUnit, unitScale) => {
    const parsed = parseCadFile(buildDxfPlan(unitScale), { format: "dxf" });
    const vectors: UnderlayVectorData = { ...parsed.vectors, cadUnit };
    const grid = (mx: number, my: number) => ({ sheet: { x: mx / unitScale, y: my / unitScale }, modelMm: { x: mx, y: my } });
    const read = readRegisteredPlan(vectors, {
      crop: { minX: -500 / unitScale, minY: -500 / unitScale, maxX: 6500 / unitScale, maxY: 4500 / unitScale },
      controls: [grid(0, 0), grid(6000, 0), grid(0, 4000)],
      toleranceMm: 2,
      layers: ["A-WALL"],
      doorLayers: ["A-DOOR"],
      windowLayers: ["A-GLAZ"],
    }, "metric");

    expect(read.walls).toHaveLength(4);
    expect(read.labels.map((l) => l.text)).toContain("CONF 301");

    expect(read.doors).toHaveLength(2);
    const swingDoor = read.doors.find((d) => d.evidence === "swing_arc")!;
    const breakDoor = read.doors.find((d) => d.evidence === "wall_break")!;
    expect(swingDoor).toMatchObject({ confidence: "high", hingeSide: "left", swingSide: 1 });
    expect(Math.abs((swingDoor.alongMm ?? 0) - 1450)).toBeLessThanOrEqual(1);
    expect(Math.abs(swingDoor.widthMm - 900)).toBeLessThanOrEqual(1);
    expect(breakDoor).toMatchObject({ confidence: "medium", hingeSide: null, swingSide: null });
    expect(breakDoor.alongMm).toBeCloseTo(1950, 0);
    expect(breakDoor.widthMm).toBeCloseTo(900, 0);

    expect(read.windows).toHaveLength(2);
    const glazed = read.windows.find((w) => w.evidence === "glazed_break")!;
    const layered = read.windows.find((w) => w.evidence === "layered_break")!;
    expect(glazed).toMatchObject({ confidence: "high" });
    expect(glazed.alongMm).toBeCloseTo(3900, 0);
    expect(glazed.widthMm).toBeCloseTo(1400, 0);
    expect(layered).toMatchObject({ confidence: "medium" });
    expect(layered.alongMm).toBeCloseTo(2600, 0);
    expect(layered.widthMm).toBeCloseTo(1200, 0);

    // Only the single unrelated A-ANNO line should be reported in the excluded-layers note.
    expect(read.notes).toEqual([
      expect.objectContaining({
        reason: expect.stringMatching(/^1 lines on layers not named as wall layers/),
      }),
    ]);
  });
});
