// SPDX-License-Identifier: Apache-2.0
import { REFERENCE_AREA_SHEET_ID } from "@permitzip/bim-kernel/calc-sheets";
import type { Command, DrawingUnderlay, ModelState } from "@permitzip/bim-kernel";

/**
 * G-929: an area taken from a calibrated PDF page as several outlines less the holes in them (#2344).
 *
 * A synthetic floor plate page is linked on Level 2 well east of the building and shown only in the sheet's own plan.
 * Its two wings are drawn as two outlines and the shaft in the west wing as a deduction, in one
 * `record_reference_measurement` (the script kit's `documents.recordReferenceMeasurement` with `outlines` and
 * `deductions`). The kernel measures it: 120 m² + 80 m² gross, 6 m² deducted, 194 m² net. The review accepts it
 * against the page's saved digest. The table is the quantity handoff's own row for it, read afresh on every draw.
 * Reference evidence never adds to the model's takeoff.
 */
export const REFERENCE_AREA_SHEET = "sheet-g929-reference-area";
export const REFERENCE_AREA_PLAN = "view-g929-reference-page";
export const REFERENCE_AREA_TABLE = "block-g929-reference-area";
export const REFERENCE_AREA_UNDERLAY = "underlay-g929-floor-plate";
export const REFERENCE_AREA_MEASUREMENT = "g929-floor-plate-net";
/** The saved digest of the linked floor plate page. */
export const REFERENCE_AREA_DIGEST = `sha256:${"7d3a".repeat(16)}`;
/** Where the page's PDF origin lands in the model, in millimetres. */
const AT = { x: 1_180_000, y: -900_000 } as const;
/** 100 page units measure 10 m: one unit is 100 mm. */
const MM_PER_UNIT = 100;
const PAGE = { x: 300, y: 160 } as const;

type Pt = { readonly x: number; readonly y: number };
const rect = (x0: number, y0: number, x1: number, y1: number): Pt[] => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];

/** The west wing, the east wing and the shaft, in page units from the lower left. */
export const REFERENCE_AREA_OUTLINES: readonly (readonly Pt[])[] = [rect(20, 20, 140, 120), rect(160, 20, 260, 100)];
export const REFERENCE_AREA_DEDUCTIONS: readonly (readonly Pt[])[] = [rect(40, 40, 60, 70)];

const ring = (pts: readonly Pt[]) => pts.map((p, i): [number, number, number, number, number] => {
  const q = pts[(i + 1) % pts.length] ?? p;
  return [p.x, p.y, q.x, q.y, 0];
});

const TEXTS = [
  { text: "FLOOR PLATE (SYNTHETIC, FOR THE SHOWCASE)", x: 20, y: 140, height: 6 },
  { text: "WEST WING", x: 80, y: 100, height: 4 },
  { text: "SHAFT", x: 42, y: 54, height: 3 },
  { text: "EAST WING", x: 200, y: 80, height: 4 },
  { text: "10 M", x: 20, y: 8, height: 3 },
];

/** Sheet G-929: the linked page in its own plan, the measurement recorded on it, and the handoff row that comes back. */
export function showcaseReferenceAreaPlate(model: ModelState, run: (m: ModelState, commands: readonly Command[]) => ModelState): ModelState {
  const linked = run(model, [
    {
      type: "create_view", viewId: REFERENCE_AREA_PLAN, name: "Linked floor plate page", viewType: "floor_plan",
      crop: { min: { x: AT.x - 500, y: AT.y - 500 }, max: { x: AT.x + PAGE.x * MM_PER_UNIT + 500, y: AT.y + PAGE.y * MM_PER_UNIT + 500 } },
      props: { level: "Level 2", discipline: "architecture", scale: 192 },
    },
    {
      type: "place_underlay", underlayId: REFERENCE_AREA_UNDERLAY, levelId: "L2",
      source: { format: "pdf", provider: "local.cad", ref: "showcase/G-929 Floor plate (synthetic).pdf", page: 1, name: "G-929 Floor plate (synthetic).pdf", sourceDigest: REFERENCE_AREA_DIGEST },
      placement: { kind: "level", levelId: "L2" }, viewOnlyId: REFERENCE_AREA_PLAN, displayMode: "background", colorMode: "preserve",
      calibration: { method: "two_points", a: { x: 20, y: 8 }, b: { x: 120, y: 8 }, distanceMm: 100 * MM_PER_UNIT }, modelAt: { ...AT },
      vectors: {
        layers: [{ name: "A-FLOR" }],
        segments: [
          [0, 0, PAGE.x, 0, 0], [PAGE.x, 0, PAGE.x, PAGE.y, 0], [PAGE.x, PAGE.y, 0, PAGE.y, 0], [0, PAGE.y, 0, 0, 0],
          ...REFERENCE_AREA_OUTLINES.flatMap(ring), ...REFERENCE_AREA_DEDUCTIONS.flatMap(ring),
          [40, 40, 60, 70, 0], [60, 40, 40, 70, 0], [20, 12, 120, 12, 0],
        ],
        texts: TEXTS.map((t) => ({ ...t, layerIndex: 0 })),
        bounds: { minX: 0, minY: 0, maxX: PAGE.x, maxY: PAGE.y },
      },
      opacityPct: 90, locked: true,
    },
  ] as Command[]);
  const underlay = linked.elements[REFERENCE_AREA_UNDERLAY] as DrawingUnderlay | undefined;
  const mmPerUnit = underlay?.calibration?.mmPerUnit;
  if (mmPerUnit !== MM_PER_UNIT) throw new Error(`showcase: the G-929 page should measure ${MM_PER_UNIT} mm a unit, not ${mmPerUnit}`);
  const measured = run(linked, [
    {
      type: "record_reference_measurement", underlayId: REFERENCE_AREA_UNDERLAY, measurementId: REFERENCE_AREA_MEASUREMENT,
      label: "Level 2 floor plate less the shaft", expectedDigest: REFERENCE_AREA_DIGEST, expectedMmPerUnit: mmPerUnit, kind: "area", pageSize: PAGE,
      outlines: REFERENCE_AREA_OUTLINES, deductions: REFERENCE_AREA_DEDUCTIONS,
    },
    {
      type: "review_reference_measurement", underlayId: REFERENCE_AREA_UNDERLAY, measurementId: REFERENCE_AREA_MEASUREMENT,
      review: "accepted", observedDigest: REFERENCE_AREA_DIGEST, note: "Wings and shaft checked against the page's dimensions.",
    },
  ] as Command[]);
  return run(measured, [
    { type: "create_sheet", sheetId: REFERENCE_AREA_SHEET, number: "G-929", name: "REFERENCE AREA LESS DEDUCTIONS", discipline: "general", group: "Coordination", sortOrder: 929 },
    {
      type: "create_text_note", itemId: "note-g929-reference-area", ownerId: REFERENCE_AREA_SHEET, at: { x: 45, y: 55 }, width: 600,
      paragraphs: [
        { runs: [{ text: "AN AREA FROM A PDF PAGE, IN PIECES AND LESS ITS HOLES", bold: true }] },
        { runs: [{ text: "The linked floor plate page (plan, left) is synthetic. Its two wings are recorded as two outlines and the shaft as a deduction, in one reference measurement. The table reads the current quantity handoff, showing the outlines' area, what was cut out and the net." }] },
        { runs: [{ text: "Run the reference-area-deductions script example to record the same measurement. This sheet reads the saved review. Verify the current PDF separately. Reference measurements never change the model's quantities." }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-g929-reference-page", sheetId: REFERENCE_AREA_SHEET, viewId: REFERENCE_AREA_PLAN, center: { x: 140, y: 200 }, scale: 192 },
    {
      type: "add_field_block", itemId: REFERENCE_AREA_TABLE, sheetId: REFERENCE_AREA_SHEET, at: { x: 270, y: 140 }, textSize: 2.6,
      block: {
        template: "Reference area", title: "REFERENCE AREA FROM THE PAGE", subjectId: REFERENCE_AREA_UNDERLAY,
        calc: { template: REFERENCE_AREA_SHEET_ID, options: { measurementId: REFERENCE_AREA_MEASUREMENT } },
      },
    },
  ] as Command[]);
}
