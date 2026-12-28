import { PDFDocument, StandardFonts, appendBezierCurve, concatTransformationMatrix, lineTo, moveTo, popGraphicsState, pushGraphicsState, setLineWidth, stroke } from "pdf-lib";

/**
 * A synthetic one-sheet vector PDF: one 6 x 4 m room at 1:50 with 200 mm
 * walls and two 900 mm doors, drawn the way a CAD plot draws them (each wall
 * as its two face lines, broken at the openings with jamb lines; each door as
 * a leaf line and a swing arc). Nothing here comes from a real project.
 *
 * The drawing is written in model millimetres under one `cm` transform, so the
 * expected read is the numbers below plus the sheet origin.
 *
 * - Walls (centrelines): (0,0)-(6000,0), (6000,0)-(6000,4000),
 *   (0,4000)-(6000,4000), (0,0)-(0,4000), all 200 mm thick.
 * - Door 1, bottom wall: opening x 1000 to 1900, hinged at (1000,100) on the
 *   inside face, leaf standing fully open (90 degrees) to (1000,1000).
 * - Door 2, right wall: opening y 1500 to 2400, hinged at (6100,2400) on the
 *   outside face, leaf drawn 83.5 degrees open.
 */

/** 1:50: model mm per sheet point. */
export const PLAN_MM_PER_POINT = (25.4 / 72) * 50;
/** Where the plan's (0,0) sits on the sheet, in points. */
export const PLAN_ORIGIN_PT = { x: 100, y: 100 } as const;
/** The plan's (0,0) in the reader's model millimetres. */
export const PLAN_ORIGIN_MM = { x: PLAN_ORIGIN_PT.x * PLAN_MM_PER_POINT, y: PLAN_ORIGIN_PT.y * PLAN_MM_PER_POINT } as const;

type P = readonly [number, number];

/** Door 2's leaf tip, 83.5 degrees open from closed (pointing down the wall to the strike). */
export const DOOR2_HINGE: P = [6100, 2400];
export const DOOR2_STRIKE: P = [6100, 1500];
const DOOR2_OPEN_DEG = 83.5;
const d2a = ((-90 + DOOR2_OPEN_DEG) * Math.PI) / 180;
export const DOOR2_TIP: P = [DOOR2_HINGE[0] + 900 * Math.cos(d2a), DOOR2_HINGE[1] + 900 * Math.sin(d2a)];

/** Cubic Bezier control points for a counter-clockwise circular arc. */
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

const LINES: ReadonlyArray<readonly [P, P]> = [
  // Bottom wall faces, broken at door 1 (x 1000 to 1900), and its jambs.
  [[-100, -100], [1000, -100]],
  [[1900, -100], [6100, -100]],
  [[100, 100], [1000, 100]],
  [[1900, 100], [5900, 100]],
  [[1000, -100], [1000, 100]],
  [[1900, -100], [1900, 100]],
  // Right wall faces, broken at door 2 (y 1500 to 2400), and its jambs.
  [[6100, -100], [6100, 1500]],
  [[6100, 2400], [6100, 4100]],
  [[5900, 100], [5900, 1500]],
  [[5900, 2400], [5900, 3900]],
  [[5900, 1500], [6100, 1500]],
  [[5900, 2400], [6100, 2400]],
  // Top and left walls, unbroken.
  [[-100, 4100], [6100, 4100]],
  [[100, 3900], [5900, 3900]],
  [[-100, -100], [-100, 4100]],
  [[100, 100], [100, 3900]],
];

export async function buildOneSheetPlanPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setCreator("MutinyBIM synthetic test fixture");
  doc.setCreationDate(new Date(Date.UTC(2026, 0, 1)));
  doc.setModificationDate(new Date(Date.UTC(2026, 0, 1)));
  const page = doc.addPage([842, 595]);
  const k = 1 / PLAN_MM_PER_POINT;
  const ops = [pushGraphicsState(), concatTransformationMatrix(k, 0, 0, k, PLAN_ORIGIN_PT.x, PLAN_ORIGIN_PT.y), setLineWidth(10)];
  for (const [a, b] of LINES) ops.push(moveTo(a[0], a[1]), lineTo(b[0], b[1]), stroke());
  // Door 1: leaf fully open, then its quarter swing from the strike to the leaf tip.
  ops.push(moveTo(1000, 100), lineTo(1000, 1000), stroke());
  const s1 = arcCurve([1000, 100], 900, 0, 90);
  ops.push(moveTo(...s1.start), appendBezierCurve(...s1.c1, ...s1.c2, ...s1.end), stroke());
  // Door 2: leaf drawn 83.5 degrees open, with its swing in the same path (leaf, then arc back to the strike).
  const s2 = arcCurve(DOOR2_HINGE, 900, -90, -90 + DOOR2_OPEN_DEG);
  ops.push(moveTo(...DOOR2_HINGE), lineTo(...DOOR2_TIP), appendBezierCurve(...s2.c2, ...s2.c1, ...s2.start), stroke());
  ops.push(popGraphicsState());
  page.pushOperators(...ops);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  page.drawText("OFFICE 101", { x: PLAN_ORIGIN_PT.x + 140, y: PLAN_ORIGIN_PT.y + 110, size: 9, font });
  page.drawText("A-101 GROUND FLOOR PLAN 1:50", { x: 500, y: 40, size: 10, font });
  return doc.save({ useObjectStreams: false });
}
