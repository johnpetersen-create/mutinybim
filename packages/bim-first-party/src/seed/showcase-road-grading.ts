// SPDX-License-Identifier: Apache-2.0
import { commandSchema, type Command } from "@permitzip/bim-kernel";
import { ROAD_GROUND_SHEET_ID } from "@permitzip/bim-pack-civil";

/** C-131: a street graded into a slope, with its cut and fill. In its own hidden group east of the campus. The ground, widths and slopes are made up. */
const FT = 304.8;
const EAST = 3300, NORTH = 1750;
const at = (x: number, y: number) => ({ x: Math.round((EAST + x) * FT), y: Math.round((NORTH + y) * FT) });
const ft = (n: number) => n * FT;

export const ROAD_GRADING_SHOWCASE = { sheet: "sheet-c131-grading", ground: "gs-c131-ground", graded: "gs-c131-subgrade", alignment: "c131-centreline", road: "c131-road" } as const;
export const ROAD_GRADING_SLOPES = { cutRun: 2, fillRun: 3, maxDistanceMm: ft(80) } as const;
const PLAN = "view-c131-plan", GROUP = "group-c131";
const { ground, graded, alignment, road, sheet } = ROAD_GRADING_SHOWCASE;

const LANE = { use: "lane", widthMm: ft(11), fallPct: 2, depthMm: ft(1), materialId: "civil.asphalt_paving" };
const SHOULDER = { use: "shoulder", widthMm: ft(4), fallPct: 4, depthMm: ft(1), materialId: "civil.asphalt_paving" };

export function showcaseRoadGrading(): readonly Command[] {
  const spot = (x: number, y: number, z: number) => ({ xMm: at(x, y).x, yMm: at(x, y).y, elevationMm: ft(z) });
  return [
    { type: "create_group", groupId: GROUP, name: "C-131 Road grading", defaultVisibility: "hide" },
    // The ground climbs to the east.
    commandSchema.parse({ type: "civil.build_grading_surface", id: ground, name: "Hill Street existing ground", role: "existing", linearUnit: "ft", levelId: "L1", featureLineIds: [], spotPoints: [spot(-20, -90, 7.2), spot(260, -90, 14), spot(260, 90, 14), spot(-20, 90, 7.2)] }),
    commandSchema.parse({ type: "civil.create_alignment", id: alignment, name: "Hill Street", levelId: "L1", points: [at(0, 0), at(160, 0)], profile: [{ stationMm: 0, elevationMm: ft(11.5) }, { stationMm: ft(160), elevationMm: ft(11.5) }] }),
    commandSchema.parse({ type: "civil.layout_road", roadId: road, name: "Hill Street", alignmentId: alignment, left: [LANE, SHOULDER], right: [LANE, SHOULDER] }),
    commandSchema.parse({ type: "civil.grade_road", surfaceId: graded, name: "Hill Street subgrade", roadId: road, groundId: ground, everyMm: ft(50), slopes: ROAD_GRADING_SLOPES }),
    { type: "assign_elements_to_group", ids: [ground, graded, alignment, ...["l1", "l2", "r1", "r2"].map((strip) => `${road}-${strip}`)], groupId: GROUP },
    {
      type: "create_view", viewId: PLAN, name: "Hill Street grading plan", viewType: "floor_plan", crop: { min: at(-5, -60), max: at(165, 60) },
      props: { level: "Level 1", discipline: "civil", scale: 360, groupDisplay: { [GROUP]: "show" }, hiddenCategories: ["grids"], civilSite: { mode: "grading", maskBuildingInterior: false, showLegend: false } },
    },
    { type: "create_sheet", sheetId: sheet, number: "C-131", name: "ROAD CUT AND FILL", discipline: "civil", group: "Civil", sortOrder: 131, titleBlock: "ansi_b_mutinybim" },
    { type: "place_viewport", viewportId: "vp-c131-plan", sheetId: sheet, viewId: PLAN, center: { x: 97, y: 70 } },
    {
      type: "create_text_note", itemId: "note-c131", ownerId: sheet, at: { x: 24, y: 150 }, width: 145, textSize: 2.2,
      paragraphs: [
        { runs: [{ text: "A LEVEL STREET THROUGH A HILL", bold: true }] },
        { runs: [{ text: "The ground is graded to the underside of the street's layers, then sloped out until it meets the hill: filled to the west, cut to the east. The table works both volumes out again each time this sheet draws." }] },
        { runs: [{ text: "Move the street or change the ground, and the table says the graded surface no longer fits. A model check finds it too." }] },
        { runs: [{ text: "The 2:1 cut and 3:1 fill are examples. Whether the soil stands at them isn't checked. Run the example road-grading, or call civil.gradeRoad(ctx, spec)." }] },
      ],
    },
    {
      type: "add_field_block", itemId: "calc-c131-ground", sheetId: sheet, at: { x: 182, y: 20 }, textSize: 1.8,
      block: { template: "Road cut and fill", subjectId: alignment, title: "HILL STREET CUT AND FILL (LIVE)", calc: { template: ROAD_GROUND_SHEET_ID, options: { ground, every: ft(50), cutRun: ROAD_GRADING_SLOPES.cutRun, fillRun: ROAD_GRADING_SLOPES.fillRun, maxDistance: ROAD_GRADING_SLOPES.maxDistanceMm } } },
    },
  ];
}
