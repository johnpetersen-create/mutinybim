// SPDX-License-Identifier: Apache-2.0
import { commandSchema, type Command } from "@permitzip/bim-kernel";
import { ROAD_QUANTITIES_SHEET_ID } from "@permitzip/bim-pack-civil";

/** C-123: a street laid along one centreline, with its section and live quantities. The widths and falls are made up for the drawing. */
const FT = 304.8;
const at = (x: number, y: number) => ({ x: Math.round(x * FT), y: Math.round(y * FT) });
const ft = (n: number) => n * FT;

export const ROAD_SHOWCASE = { sheet: "sheet-c123-road", alignment: "c123-centreline", road: "c123-road", station: ft(150) } as const;
const PLAN = "view-c123-plan", SECTION = "view-c123-section";
/** Annotations of other trades. */
const HIDDEN = ["grids", "electrical_devices", "electrical_equipment", "lighting_fixtures", "air_terminal", "run_labels", "part_marks"] as const;

const LANE = { use: "lane", widthMm: ft(11), fallPct: 2, depthMm: ft(0.75), materialId: "civil.asphalt_paving" };
const EDGE = [
  { use: "gutter", widthMm: ft(1.5), fallPct: 6, depthMm: ft(0.75), materialId: "civil.concrete_sidewalk" },
  { use: "curb", widthMm: ft(0.5), stepMm: ft(0.5), depthMm: ft(1.5), materialId: "civil.concrete_sidewalk" },
];
const PARKING = { use: "parking", widthMm: ft(8), fallPct: 2, depthMm: ft(0.5), materialId: "civil.asphalt_paving" };
const VERGE = { use: "verge", widthMm: ft(5), fallPct: -2, depthMm: ft(0.5), materialId: "civil.turf_lawn" };
const WALK = { use: "sidewalk", widthMm: ft(6), fallPct: -1.5, depthMm: ft(4 / 12), materialId: "civil.concrete_sidewalk" };

export function showcaseRoad(): readonly Command[] {
  return [
    commandSchema.parse({
      type: "civil.create_alignment", id: ROAD_SHOWCASE.alignment, name: "Showcase Way", levelId: "L1",
      points: [at(60, -2230), { ...at(380, -2230), radiusMm: ft(120) }, at(380, -2030)],
      profile: [{ stationMm: 0, elevationMm: 0 }, { stationMm: ft(200), elevationMm: ft(4) }, { stationMm: ft(480), elevationMm: ft(1) }],
    }),
    commandSchema.parse({ type: "civil.layout_road", roadId: ROAD_SHOWCASE.road, name: "Showcase Way", alignmentId: ROAD_SHOWCASE.alignment, left: [LANE, ...EDGE, VERGE, WALK], right: [LANE, PARKING, ...EDGE, WALK] }),
    {
      type: "create_view", viewId: PLAN, name: "Showcase Way plan", viewType: "floor_plan", crop: { min: at(50, -2275), max: at(420, -2020) },
      props: { level: "Level 1", scale: 960, discipline: "civil", phaseId: "phase-2-data-center", phaseFilterId: "pf-complete", hiddenCategories: [...HIDDEN] },
    },
    {
      type: "create_view", viewId: SECTION, name: "Showcase Way at 1+50", viewType: "section", crop: { min: { x: 0, y: ft(0.5) }, max: { x: ft(60), y: ft(6) } },
      props: {
        scale: 128, detailLevel: "fine", cutFill: "material", discipline: "civil", phaseId: "phase-2-data-center", phaseFilterId: "pf-complete", hiddenCategories: [...HIDDEN],
        section: { start: at(210, -2200), end: at(210, -2260), direction: 1, depthMm: ft(1) },
      },
    },
    { type: "create_sheet", sheetId: ROAD_SHOWCASE.sheet, number: "C-123", name: "ROAD ALONG A CENTRELINE", discipline: "civil", group: "Civil", sortOrder: 123, titleBlock: "ansi_b_mutinybim" },
    { type: "place_viewport", viewportId: "vp-c123-plan", sheetId: ROAD_SHOWCASE.sheet, viewId: PLAN, center: { x: 95, y: 70 } },
    { type: "place_viewport", viewportId: "vp-c123-section", sheetId: ROAD_SHOWCASE.sheet, viewId: SECTION, center: { x: 98, y: 150 } },
    {
      type: "create_text_note", itemId: "note-c123", ownerId: ROAD_SHOWCASE.sheet, at: { x: 24, y: 185 }, width: 145, textSize: 2.2,
      paragraphs: [
        { runs: [{ text: "ONE CENTRELINE, TEN STRIPS", bold: true }] },
        { runs: [{ text: "Each lane, gutter, curb, verge and sidewalk is its own element, swept along the centreline. Its length and area are measured along its own line, so the inside of the curve is shorter than the outside." }] },
        { runs: [{ text: "Move the centreline or change a strip and the drawing and table follow." }] },
        { runs: [{ text: "Widths and falls are made up. No road standard is checked. Run the example road-corridor, or call civil.road(ctx, spec)." }] },
      ],
    },
    {
      type: "add_field_block", itemId: "calc-c123-road", sheetId: ROAD_SHOWCASE.sheet, at: { x: 182, y: 20 }, textSize: 1.8,
      block: {
        template: "Road quantities", subjectId: ROAD_SHOWCASE.alignment, title: "SHOWCASE WAY QUANTITIES (LIVE)",
        calc: { template: ROAD_QUANTITIES_SHEET_ID, options: { road: ROAD_SHOWCASE.road, station: ROAD_SHOWCASE.station } },
      },
    },
  ];
}
