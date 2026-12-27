import { PDFDocument, StandardFonts, concatTransformationMatrix, lineTo, moveTo, popGraphicsState, pushGraphicsState, setLineWidth, stroke } from "pdf-lib";

/**
 * A synthetic vector PDF plan of four rooms at 1:100 with 200 mm walls, with
 * three planted cases (issue #2260). Nothing here comes from a real project.
 *
 * Centrelines run on x = 0, 4000, 8000 and y = 0, 3000, 6000 (model mm).
 *
 * - The south wall's west half has a 200 mm break in both faces (x 1500 to
 *   1700) and no door: read as one `gap_closed` wall.
 * - The north wall over room 104 is drawn as one line on its centreline:
 *   read as a `single_face` wall.
 * - Room 102 holds a 1000 mm square hatched at 45 degrees: a note, not a wall.
 *
 * Text: OFFICE 101 (south-west), OFFICE 102 (south-east), STORE 103
 * (north-west), STORE 104 (north-east).
 */

/** 1:100: model mm per sheet point. */
export const FOUR_ROOM_MM_PER_POINT = (25.4 / 72) * 100;
/** Where the plan's (0,0) sits on the sheet, in points. */
export const FOUR_ROOM_ORIGIN_PT = { x: 120, y: 120 } as const;

type P = readonly [number, number];

export const FOUR_ROOM_WALL_LINES: ReadonlyArray<readonly [P, P]> = [
  // South: outer face and inner face, both broken at x 1500 to 1700; inner face broken where the middle wall meets it.
  [[-100, -100], [1500, -100]],
  [[1700, -100], [8100, -100]],
  [[100, 100], [1500, 100]],
  [[1700, 100], [3900, 100]],
  [[4100, 100], [7900, 100]],
  // West.
  [[-100, -100], [-100, 6100]],
  [[100, 100], [100, 2900]],
  [[100, 3100], [100, 5900]],
  // East: stops at the north line, which is a single line over room 104.
  [[8100, -100], [8100, 6000]],
  [[7900, 100], [7900, 2900]],
  [[7900, 3100], [7900, 6000]],
  // North over room 103: both faces.
  [[-100, 6100], [4000, 6100]],
  [[100, 5900], [3900, 5900]],
  // North over room 104: one line on the centreline.
  [[4000, 6000], [8000, 6000]],
  // Middle walls.
  [[3900, 100], [3900, 2900]],
  [[4100, 100], [4100, 2900]],
  [[3900, 3100], [3900, 5900]],
  [[4100, 3100], [4100, 5900]],
  [[100, 2900], [3900, 2900]],
  [[100, 3100], [3900, 3100]],
  [[4100, 2900], [7900, 2900]],
  [[4100, 3100], [7900, 3100]],
];

/** The hatched square in room 102: its outline, then nine 45 degree lines 141 mm apart. */
export const FOUR_ROOM_HATCH_LINES: ReadonlyArray<readonly [P, P]> = [
  [[5000, 1000], [6000, 1000]],
  [[6000, 1000], [6000, 2000]],
  [[6000, 2000], [5000, 2000]],
  [[5000, 2000], [5000, 1000]],
  ...[-800, -600, -400, -200, 0, 200, 400, 600, 800].map((c): readonly [P, P] => [
    [5000 + Math.max(0, c), 1000 + Math.max(0, -c)],
    [5000 + Math.min(1000, 1000 + c), 1000 + Math.min(1000, 1000 - c)],
  ]),
];

export const FOUR_ROOM_LABELS: ReadonlyArray<readonly [string, P]> = [
  ["OFFICE 101", [1500, 1500]],
  ["OFFICE 102", [4600, 2400]],
  ["STORE 103", [1500, 4500]],
  ["STORE 104", [5500, 4500]],
];

export async function buildFourRoomPlanPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setCreator("MutinyBIM synthetic test fixture");
  doc.setCreationDate(new Date(Date.UTC(2026, 0, 1)));
  doc.setModificationDate(new Date(Date.UTC(2026, 0, 1)));
  const page = doc.addPage([842, 595]);
  const k = 1 / FOUR_ROOM_MM_PER_POINT;
  const ops = [pushGraphicsState(), concatTransformationMatrix(k, 0, 0, k, FOUR_ROOM_ORIGIN_PT.x, FOUR_ROOM_ORIGIN_PT.y), setLineWidth(10)];
  for (const [a, b] of [...FOUR_ROOM_WALL_LINES, ...FOUR_ROOM_HATCH_LINES]) ops.push(moveTo(a[0], a[1]), lineTo(b[0], b[1]), stroke());
  ops.push(popGraphicsState());
  page.pushOperators(...ops);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const [text, [x, y]] of FOUR_ROOM_LABELS) page.drawText(text, { x: FOUR_ROOM_ORIGIN_PT.x + x * k, y: FOUR_ROOM_ORIGIN_PT.y + y * k, size: 6, font });
  page.drawText("A-1260 FOUR ROOMS 1:100", { x: 500, y: 40, size: 10, font });
  return doc.save({ useObjectStreams: false });
}
