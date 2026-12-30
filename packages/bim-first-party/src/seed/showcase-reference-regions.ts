// SPDX-License-Identifier: Apache-2.0
import { REFERENCE_AREA_SHEET_ID } from "@permitzip/bim-kernel/calc-sheets";
import type { Command, DrawingUnderlay, ModelState } from "@permitzip/bim-kernel";

/**
 * G-956: one PDF page carrying a plan and a detail drawn five times larger (#2344).
 *
 * A synthetic page is linked on Level 2 south of G-929's page and shown only in the sheet's own plan. The page is
 * calibrated from the plan's 10 m scale bar (100 mm a page unit). The detail in its right part is named as a region,
 * "Detail 3", and calibrated from its own 1 m bar (20 mm a page unit), with `calibrate_reference_region` (the script
 * kit's `documents.calibrateReferenceRegion`). Room 101 is measured on the plan at the page's scale; shaft S1's
 * opening, inside the detail, at the detail's. At the page's scale the opening would read 42 m², not 1.68 m². A
 * measurement that crossed the detail's edge would be refused. Both tables are the quantity handoff's own rows,
 * read afresh on every draw. Reference evidence never adds to the model's takeoff.
 */
export const REFERENCE_REGIONS_SHEET = "sheet-g956-reference-regions";
export const REFERENCE_REGIONS_PLAN = "view-g956-reference-page";
export const REFERENCE_REGIONS_UNDERLAY = "underlay-g956-plan-and-detail";
export const REFERENCE_REGIONS_DETAIL = "g956-detail-3";
export const REFERENCE_REGIONS_ROOM = "g956-room-101";
export const REFERENCE_REGIONS_SHAFT = "g956-shaft-s1";
export const REFERENCE_REGIONS_ROOM_TABLE = "block-g956-room-101";
export const REFERENCE_REGIONS_SHAFT_TABLE = "block-g956-shaft-s1";
/** The saved digest of the linked page. */
export const REFERENCE_REGIONS_DIGEST = `sha256:${"5e1c".repeat(16)}`;
/** Where the page's PDF origin lands in the model, in millimetres. */
const AT = { x: 1_180_000, y: -1_100_000 } as const;
/** The plan: 100 page units measure 10 m. */
const PLAN_MM_PER_UNIT = 100;
/** The detail: 50 page units measure 1 m. */
const DETAIL_MM_PER_UNIT = 20;
export const REFERENCE_REGIONS_PAGE = { x: 320, y: 160 } as const;
const PAGE = REFERENCE_REGIONS_PAGE;

type Pt = { readonly x: number; readonly y: number };
const rect = (x0: number, y0: number, x1: number, y1: number): Pt[] => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];

/** The detail's rectangle and its 1 m bar, in page units from the lower left. */
export const REFERENCE_REGIONS_DETAIL_RECT = { min: { x: 200, y: 10 }, max: { x: 310, y: 140 } } as const;
const DETAIL_BAR = { a: { x: 215, y: 22 }, b: { x: 265, y: 22 } } as const;
/** Room 101 on the plan (150 m²) and shaft S1's opening in the detail (1.68 m²). */
export const REFERENCE_REGIONS_ROOM_OUTLINE: readonly Pt[] = rect(20, 20, 170, 120);
export const REFERENCE_REGIONS_SHAFT_OUTLINE: readonly Pt[] = rect(215, 40, 285, 100);

const ring = (pts: readonly Pt[]) => pts.map((p, i): [number, number, number, number, number] => {
  const q = pts[(i + 1) % pts.length] ?? p;
  return [p.x, p.y, q.x, q.y, 0];
});

const TEXTS = [
  { text: "PLAN AND DETAIL ON ONE PAGE (SYNTHETIC, FOR THE SHOWCASE)", x: 20, y: 146, height: 5 },
  { text: "ROOM 101", x: 75, y: 70, height: 4 },
  { text: "10 M", x: 20, y: 6, height: 3 },
  { text: "DETAIL 3, FIVE TIMES LARGER", x: 205, y: 128, height: 3.5 },
  { text: "SHAFT S1", x: 232, y: 104, height: 3.5 },
  { text: "1 M", x: 215, y: 14, height: 3 },
];

/** Sheet G-956: the linked page in its own plan, the detail region, and the two measurements as the handoff reads them. */
export function showcaseReferenceRegionsPlate(model: ModelState, run: (m: ModelState, commands: readonly Command[]) => ModelState): ModelState {
  const linked = run(model, [
    {
      type: "create_view", viewId: REFERENCE_REGIONS_PLAN, name: "Linked plan and detail page", viewType: "floor_plan",
      crop: { min: { x: AT.x - 500, y: AT.y - 500 }, max: { x: AT.x + PAGE.x * PLAN_MM_PER_UNIT + 500, y: AT.y + PAGE.y * PLAN_MM_PER_UNIT + 500 } },
      props: { level: "Level 2", discipline: "architecture", scale: 192 },
    },
    {
      type: "place_underlay", underlayId: REFERENCE_REGIONS_UNDERLAY, levelId: "L2",
      source: { format: "pdf", provider: "local.cad", ref: "showcase/G-956 Plan and detail (synthetic).pdf", page: 1, name: "G-956 Plan and detail (synthetic).pdf", sourceDigest: REFERENCE_REGIONS_DIGEST },
      placement: { kind: "level", levelId: "L2" }, viewOnlyId: REFERENCE_REGIONS_PLAN, displayMode: "background", colorMode: "preserve",
      calibration: { method: "two_points", a: { x: 20, y: 10 }, b: { x: 120, y: 10 }, distanceMm: 100 * PLAN_MM_PER_UNIT }, modelAt: { ...AT },
      vectors: {
        layers: [{ name: "A-PLAN" }],
        segments: [
          [0, 0, PAGE.x, 0, 0], [PAGE.x, 0, PAGE.x, PAGE.y, 0], [PAGE.x, PAGE.y, 0, PAGE.y, 0], [0, PAGE.y, 0, 0, 0],
          ...ring(REFERENCE_REGIONS_ROOM_OUTLINE), ...ring(REFERENCE_REGIONS_SHAFT_OUTLINE),
          ...ring(rect(REFERENCE_REGIONS_DETAIL_RECT.min.x, REFERENCE_REGIONS_DETAIL_RECT.min.y, REFERENCE_REGIONS_DETAIL_RECT.max.x, REFERENCE_REGIONS_DETAIL_RECT.max.y)),
          [20, 10, 120, 10, 0], [DETAIL_BAR.a.x, DETAIL_BAR.a.y, DETAIL_BAR.b.x, DETAIL_BAR.b.y, 0],
          [215, 40, 285, 100, 0], [285, 40, 215, 100, 0],
        ],
        texts: TEXTS.map((t) => ({ ...t, layerIndex: 0 })),
        bounds: { minX: 0, minY: 0, maxX: PAGE.x, maxY: PAGE.y },
      },
      opacityPct: 90,
    },
    {
      type: "calibrate_reference_region", underlayId: REFERENCE_REGIONS_UNDERLAY, regionId: REFERENCE_REGIONS_DETAIL, name: "Detail 3",
      expectedDigest: REFERENCE_REGIONS_DIGEST, pageSize: PAGE, rect: REFERENCE_REGIONS_DETAIL_RECT, ...DETAIL_BAR, distanceMm: 50 * DETAIL_MM_PER_UNIT,
    },
    // Locked once its regions are set, so it can't slide while someone traces over it.
    { type: "edit_underlay", underlayId: REFERENCE_REGIONS_UNDERLAY, locked: true },
  ] as Command[]);
  const underlay = linked.elements[REFERENCE_REGIONS_UNDERLAY] as DrawingUnderlay | undefined;
  const pageScale = underlay?.calibration?.mmPerUnit;
  const detailScale = underlay?.referenceRegions?.find((r) => r.id === REFERENCE_REGIONS_DETAIL)?.mmPerUnit;
  if (pageScale !== PLAN_MM_PER_UNIT || detailScale !== DETAIL_MM_PER_UNIT)
    throw new Error(`showcase: the G-956 page should measure ${PLAN_MM_PER_UNIT} and ${DETAIL_MM_PER_UNIT} mm a unit, not ${pageScale} and ${detailScale}`);
  const evidence = { underlayId: REFERENCE_REGIONS_UNDERLAY, expectedDigest: REFERENCE_REGIONS_DIGEST, kind: "area", pageSize: PAGE } as const;
  const measured = run(linked, [
    { type: "record_reference_measurement", ...evidence, measurementId: REFERENCE_REGIONS_ROOM, label: "Room 101 floor, on the plan", expectedMmPerUnit: pageScale, points: REFERENCE_REGIONS_ROOM_OUTLINE },
    { type: "record_reference_measurement", ...evidence, measurementId: REFERENCE_REGIONS_SHAFT, label: "Shaft S1 opening, in Detail 3", expectedMmPerUnit: detailScale, points: REFERENCE_REGIONS_SHAFT_OUTLINE },
    ...[REFERENCE_REGIONS_ROOM, REFERENCE_REGIONS_SHAFT].map((measurementId) => ({
      type: "review_reference_measurement", underlayId: REFERENCE_REGIONS_UNDERLAY, measurementId,
      review: "accepted", observedDigest: REFERENCE_REGIONS_DIGEST, note: "Checked against the scale bar it was drawn with.",
    })),
  ] as Command[]);
  const table = (itemId: string, measurementId: string, title: string, x: number): Command => ({
    type: "add_field_block", itemId, sheetId: REFERENCE_REGIONS_SHEET, at: { x, y: 120 }, textSize: 2.6,
    block: { template: "Reference area", title, subjectId: REFERENCE_REGIONS_UNDERLAY, calc: { template: REFERENCE_AREA_SHEET_ID, options: { measurementId } } },
  } as Command);
  return run(measured, [
    { type: "create_sheet", sheetId: REFERENCE_REGIONS_SHEET, number: "G-956", name: "REFERENCE PAGE AT TWO SCALES", discipline: "general", group: "Coordination", sortOrder: 956 },
    {
      type: "create_text_note", itemId: "note-g956-reference-regions", ownerId: REFERENCE_REGIONS_SHEET, at: { x: 45, y: 55 }, width: 600,
      paragraphs: [
        { runs: [{ text: "ONE PDF PAGE, A PLAN AND A DETAIL AT ITS OWN SCALE", bold: true }] },
        { runs: [{ text: "The linked page (plan, left) is synthetic. It is calibrated from the plan's 10 m bar. Detail 3, drawn five times larger, is a named region calibrated from its own 1 m bar. Room 101 is measured at the page's scale and shaft S1's opening at the detail's: 1.68 m², where the page's scale would give 42 m². A measurement that crosses the detail's edge is refused." }] },
        { runs: [{ text: "Run the reference-region-scale script example to name the region and measure inside it. The tables read the saved review. Verify the current PDF separately. Reference measurements never change the model's quantities." }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-g956-reference-page", sheetId: REFERENCE_REGIONS_SHEET, viewId: REFERENCE_REGIONS_PLAN, center: { x: 140, y: 200 }, scale: 192 },
    table(REFERENCE_REGIONS_ROOM_TABLE, REFERENCE_REGIONS_ROOM, "ROOM 101, AT THE PAGE'S SCALE", 270),
    table(REFERENCE_REGIONS_SHAFT_TABLE, REFERENCE_REGIONS_SHAFT, "SHAFT S1, AT DETAIL 3'S SCALE", 400),
  ] as Command[]);
}
