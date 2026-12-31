// SPDX-License-Identifier: Apache-2.0
import { builtinFormTemplate, polygonAreaAndCentroid, type Command, type ModelState, type Vec2 } from "@permitzip/bim-kernel";
import { evaluateDaylightStudy } from "@permitzip/bim-pack-electrical";

export const DAYLIGHT_STUDY_SHOWCASE_SHEET = "sheet-a1125-daylight-study";
export const DAYLIGHT_STUDY_SHOWCASE_VIEW = "view-a1125-daylight-study";
export const DAYLIGHT_STUDY_SHOWCASE_PLAN = "view-a1125-daylight-plan";
export const DAYLIGHT_STUDY_LEGEND_PREFIX = "a1125-df-legend";
export const DAYLIGHT_STUDY_FILL_PREFIX = "a1125-df-fill-";
const FT = 304.8;
const HIDDEN_PLAN_IDS = new Set(["rm-stair-1", "grid-4"]);

export interface DaylightHatchBand {
  readonly id: "high" | "medium" | "low";
  readonly label: string;
  readonly minDf: number;
  readonly maxDf: number | null;
  readonly pattern: "crosshatch" | "diagonal" | "dots";
  readonly spacingMm: number;
}

/**
 * Monochrome hatch bands for mean daylight factor on paper (legible in light, dark, and print):
 * denser patterns represent higher mean daylight factor; unstudied rooms remain unhatched.
 * Study comparison bands only — not a rating-scheme or code compliance threshold.
 */
export const DAYLIGHT_STUDY_HATCH_BANDS: readonly DaylightHatchBand[] = [
  { id: "high", label: "6.0% DF and above", minDf: 0.06, maxDf: null, pattern: "crosshatch", spacingMm: 2.2 },
  { id: "medium", label: "2.0% to 6.0% DF", minDf: 0.02, maxDf: 0.06, pattern: "diagonal", spacingMm: 2.2 },
  { id: "low", label: "Under 2.0% DF", minDf: 0, maxDf: 0.02, pattern: "dots", spacingMm: 2.0 },
] as const;

export function daylightHatchBandFor(meanDf: number): DaylightHatchBand {
  for (const band of DAYLIGHT_STUDY_HATCH_BANDS) {
    if (meanDf >= band.minDf) return band;
  }
  return { id: "low", label: "Under 2.0% DF", minDf: 0, maxDf: 0.02, pattern: "dots", spacingMm: 2.0 };
}

function roomOutlineOf(model: ModelState, roomId: string): readonly Vec2[] | null {
  const el = model.elements[roomId];
  if (!el) return null;
  if (el.kind === "room" && el.outline.length >= 3) return el.outline;
  if (el.kind === "space") {
    if ((el.bounds.kind === "outline" || el.bounds.kind === "bounded") && el.bounds.outline.length >= 3) {
      return el.bounds.outline;
    }
  }
  return null;
}

/** A-1125 (#2292): Level 1's rooms in a live daylight study, with the plan hatched by mean DF band on paper and the rooms it can't study listed with why. */
export function showcaseDaylightStudySheet(model?: ModelState): Command[] {
  const kind = "electrical.daylight_study";
  const SHEET = DAYLIGHT_STUDY_SHOWCASE_SHEET;

  // Compute Level 1 room hatch bands and crisp labels from the live daylight solver when the Showcase model is supplied.
  const roomFills: Command[] = [];
  const roomLabels: Command[] = [];
  const PLAN_CROP_MIN = { x: -11 * FT, y: -11 * FT };
  const PLAN_CROP_MAX = { x: 67 * FT, y: 39 * FT };
  if (model) {
    const study = evaluateDaylightStudy(model, { level: "L1" });
    for (const r of study.rooms) {
      if (!r.roomId || HIDDEN_PLAN_IDS.has(r.roomId)) continue;
      const outline = roomOutlineOf(model, r.roomId);
      if (!outline) continue;
      const c = polygonAreaAndCentroid(outline).centroid;
      const inCrop = c !== null && c.x >= PLAN_CROP_MIN.x && c.x <= PLAN_CROP_MAX.x && c.y >= PLAN_CROP_MIN.y && c.y <= PLAN_CROP_MAX.y;
      if (r.state === "checked" && r.meanDaylightFactor !== null) {
        const band = daylightHatchBandFor(r.meanDaylightFactor);
        roomFills.push({
          type: "add_drawing_item",
          itemId: `${DAYLIGHT_STUDY_FILL_PREFIX}${r.roomId}`,
          ownerId: DAYLIGHT_STUDY_SHOWCASE_PLAN,
          shape: "region",
          points: outline.map((p) => ({ x: p.x, y: p.y })),
          fill: { pattern: band.pattern, spacingMm: band.spacingMm, tone: "halftone" },
        });
      }
      if (inCrop && c) {
        const tag =
          r.state === "checked" && r.meanDaylightFactor !== null
            ? `${r.number} (${(r.meanDaylightFactor * 100).toFixed(1)}%)`
            : r.number;
        roomLabels.push({
          type: "add_drawing_item",
          itemId: `a1125-df-label-${r.roomId}`,
          ownerId: DAYLIGHT_STUDY_SHOWCASE_PLAN,
          shape: "text",
          points: [{ x: c.x, y: c.y }],
          text: tag,
          textSize: 1.9,
        });
      }
    }
  }

  // Band legend on paper cleanly below the Level 1 shaded plan and North arrow (x: 216..340 mm, y: 201..250 mm).
  const lx = 216;
  const ly = 201;
  const lw = 124;
  const lh = 49;
  const swX = lx + 4;
  const swW = 11;
  const swH = 4.4;
  const rowStep = 7.0;
  const firstRowY = ly + 9.5;

  const legendCommands: Command[] = [
    {
      type: "add_drawing_item",
      itemId: `${DAYLIGHT_STUDY_LEGEND_PREFIX}-frame`,
      ownerId: SHEET,
      shape: "rect",
      points: [{ x: lx, y: ly }, { x: lx + lw, y: ly + lh }],
      lineStyle: { weight: "thin" },
    },
    {
      type: "create_text_note",
      itemId: `${DAYLIGHT_STUDY_LEGEND_PREFIX}-title`,
      ownerId: SHEET,
      at: { x: lx + 4, y: ly + 3 },
      width: lw - 8,
      textSize: 2.1,
      paragraphs: [{ runs: [{ text: "PLAN HATCH BANDS — MEAN DAYLIGHT FACTOR (STUDY ONLY)", bold: true }] }],
    },
    ...DAYLIGHT_STUDY_HATCH_BANDS.flatMap((band, idx): Command[] => {
      const ry = firstRowY + idx * rowStep;
      return [
        {
          type: "add_drawing_item",
          itemId: `${DAYLIGHT_STUDY_LEGEND_PREFIX}-swatch-${band.id}`,
          ownerId: SHEET,
          shape: "region",
          points: [
            { x: swX, y: ry },
            { x: swX + swW, y: ry },
            { x: swX + swW, y: ry + swH },
            { x: swX, y: ry + swH },
          ],
          fill: { pattern: band.pattern, spacingMm: band.spacingMm, tone: "halftone" },
          lineStyle: { weight: "thin" },
        },
        {
          type: "create_text_note",
          itemId: `${DAYLIGHT_STUDY_LEGEND_PREFIX}-label-${band.id}`,
          ownerId: SHEET,
          at: { x: swX + swW + 3.5, y: ry + 0.4 },
          width: lw - swW - 12,
          textSize: 2.0,
          paragraphs: [{ runs: [{ text: band.label }] }],
        },
      ];
    }),
    // Unhatched swatch for unstudied rooms.
    {
      type: "add_drawing_item",
      itemId: `${DAYLIGHT_STUDY_LEGEND_PREFIX}-swatch-none`,
      ownerId: SHEET,
      shape: "rect",
      points: [
        { x: swX, y: firstRowY + DAYLIGHT_STUDY_HATCH_BANDS.length * rowStep },
        { x: swX + swW, y: firstRowY + DAYLIGHT_STUDY_HATCH_BANDS.length * rowStep + swH },
      ],
      lineStyle: { weight: "thin" },
    },
    {
      type: "create_text_note",
      itemId: `${DAYLIGHT_STUDY_LEGEND_PREFIX}-label-none`,
      ownerId: SHEET,
      at: { x: swX + swW + 3.5, y: firstRowY + DAYLIGHT_STUDY_HATCH_BANDS.length * rowStep + 0.4 },
      width: lw - swW - 12,
      textSize: 2.0,
      paragraphs: [{ runs: [{ text: "Unhatched: Not checked (no glazing / open to sky)" }] }],
    },
    {
      type: "create_text_note",
      itemId: `${DAYLIGHT_STUDY_LEGEND_PREFIX}-disclaimer`,
      ownerId: SHEET,
      at: { x: lx + 4, y: ly + lh - 7.5 },
      width: lw - 8,
      textSize: 1.75,
      paragraphs: [{ runs: [{ text: "Hatch bands visualize CIE overcast study results only — not a compliance certification." }] }],
    },
  ];

  return [
    {
      type: "create_view", viewId: DAYLIGHT_STUDY_SHOWCASE_VIEW, name: "Daylight study: Level 1", viewType: "schedule",
      props: { discipline: "architecture", formSchedule: { kind, elementId: "L1", template: builtinFormTemplate(kind), textSizeMm: 1.7 } },
    },
    {
      // The main building's Level 1, where the studied rooms' windows are, shaded by DF hatch band.
      type: "create_view", viewId: DAYLIGHT_STUDY_SHOWCASE_PLAN, name: "Level 1, main building", viewType: "floor_plan",
      crop: { min: { x: -11 * FT, y: -11 * FT }, max: { x: 67 * FT, y: 39 * FT } },
      // Keep the room hatches and DF labels legible at 1:192 without overlapping elevation/section markers.
      props: { level: "Level 1", discipline: "architecture", scale: 192, viewTemplateId: "vt-arch-plan",
        hiddenCategories: ["opening_tags", "dimensions", "grids", "part_marks", "space_labels"], hiddenElementIds: ["rm-stair-1", "grid-4"] },
    },
    ...roomFills,
    ...roomLabels,
    { type: "create_sheet", sheetId: SHEET, number: "A-1125", name: "DAYLIGHT STUDY", discipline: "architecture", group: "Architectural", sortOrder: 1125, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: "note-a1125-daylight-study", ownerId: SHEET, at: { x: 19, y: 19 }, width: 320, textSize: 2.35,
      paragraphs: [
        { runs: [{ text: "SHOWCASE: LEVEL 1 DAYLIGHT STUDY, ROOM BY ROOM", bold: true }] },
        { runs: [{ text: "Each room on Level 1 under a CIE overcast sky with electric light off: mean and minimum daylight factor and mean illuminance on a 30 in. workplane, 2 ft grid, through exterior windows, glazed walls, sloped roof glazing/skylights and borrowed light through open or glazed doorways. Rooms it can't study are listed with why." }] },
        { runs: [{ text: "The Level 1 plan hatches checked rooms by mean daylight factor band on paper (crosshatch, diagonal, dots; unhatched = not checked). The table reads live from the model every revision: add, move or delete a window and the rows change. Metric models print m² and lx. A study, not a certification." }] },
        { runs: [{ text: "Run it: building.daylight(ctx, { level: \"Level 1\", threshold: { daylightFactor: 0.02 } }) gives the same rooms as measures, and a sunny sky placed from the site at a date and time (the daylight-study example)." }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-a1125-daylight-study", sheetId: SHEET, viewId: DAYLIGHT_STUDY_SHOWCASE_VIEW, center: { x: 112, y: 158 }, title: "none" },
    { type: "place_viewport", viewportId: "vp-a1125-daylight-plan", sheetId: SHEET, viewId: DAYLIGHT_STUDY_SHOWCASE_PLAN, center: { x: 278, y: 128 }, northArrowOffsetMm: { x: -16, y: 0 } },
    ...legendCommands,
  ];
}
