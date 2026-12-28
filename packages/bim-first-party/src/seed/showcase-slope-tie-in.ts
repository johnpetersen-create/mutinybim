// SPDX-License-Identifier: Apache-2.0
import { commandSchema, type Command, type ModelState } from "@permitzip/bim-kernel";
import { BUILD_GRADING_SURFACE, CREATE_FEATURE_LINE, slopeTieIn, SLOPE_TIE_IN_SHEET_ID } from "@permitzip/bim-pack-civil";

/** C-126: a pad on sloping ground, cut on one side and filled on the other. Its own hidden group, east of the campus. */
export const SLOPE_TIE_IN_SHEET_KEY = "sheet-c126";
export const SLOPE_TIE_IN_IDS = { ground: "gs-c126-ground", pad: "fl-c126-pad", daylight: "fl-c126-daylight" } as const;
/** The slopes and reach are examples, and the sheet says so. */
export const SLOPE_TIE_IN_ASK = { side: "right", cutRun: 2, fillRun: 3, maxDistanceMm: 12_000, everyMm: 5000 } as const;
const PLAN = "view-c126-plan", GROUP = "group-c126";
const EAST = 1_000_000, NORTH = 440_000;
const p = (x: number, y: number, z: number) => ({ xMm: EAST + x * 1000, yMm: NORTH + y * 1000, elevationMm: z * 1000 });

export function showcaseSlopeTieIn(): readonly Command[] {
  return [
    { type: "create_group", groupId: GROUP, name: "C-126 Slope tie-in", defaultVisibility: "hide" },
    // The ground climbs 1 in 20 to the east.
    commandSchema.parse({ type: BUILD_GRADING_SURFACE, id: SLOPE_TIE_IN_IDS.ground, name: "C126 Ground", role: "existing", linearUnit: "m", levelId: "L1", featureLineIds: [], spotPoints: [p(0, 0, 0), p(40, 0, 2), p(40, 30, 2), p(0, 30, 0)] }),
    commandSchema.parse({ type: CREATE_FEATURE_LINE, id: SLOPE_TIE_IN_IDS.pad, name: "Pad edge", role: "building_pad", closed: true, levelId: "L1", vertices: [p(10, 10, 1), p(30, 10, 1), p(30, 20, 1), p(10, 20, 1)] }),
    { type: "assign_elements_to_group", ids: [SLOPE_TIE_IN_IDS.ground, SLOPE_TIE_IN_IDS.pad], groupId: GROUP },
    {
      type: "create_view", viewId: PLAN, name: "Slope tie-in plan", viewType: "floor_plan", crop: { min: { x: EAST + 4000, y: NORTH + 3000 }, max: { x: EAST + 36_000, y: NORTH + 27_000 } },
      props: { level: "Level 1", discipline: "civil", scale: 240, groupDisplay: { [GROUP]: "show" }, hiddenCategories: ["grids"], civilSite: { mode: "grading", maskBuildingInterior: false, showLegend: false } },
    },
    { type: "create_sheet", sheetId: SLOPE_TIE_IN_SHEET_KEY, number: "C-126", name: "SLOPE TIE-IN", discipline: "civil", group: "Civil", sortOrder: 126, titleBlock: "ansi_b_mutinybim" },
    { type: "place_viewport", viewportId: "vp-c126-plan", sheetId: SLOPE_TIE_IN_SHEET_KEY, viewId: PLAN, center: { x: 95, y: 82 }, scale: 240 },
    {
      type: "create_text_note", itemId: "note-c126", ownerId: SLOPE_TIE_IN_SHEET_KEY, at: { x: 22, y: 150 }, width: 145, textSize: 2.2,
      paragraphs: [
        { runs: [{ text: "WHERE A PAD'S SLOPES MEET THE GROUND", bold: true }] },
        { runs: [{ text: "The outer line on the plan is where the slopes land. The table works it out again each time this sheet draws. Raise the pad or change the ground, and it says the line no longer fits." }] },
        { runs: [{ text: "The ground climbs to the east, so the pad is filled on the west and cut on the east." }] },
        { runs: [{ text: "The 2:1 cut and 3:1 fill are examples. Whether the soil stands at them isn't checked." }] },
        { runs: [{ text: "Run the example slope-tie-in, or call civil.slopeTieIn(ctx, spec) to draw the daylight line and count the fill." }] },
      ],
    },
    {
      type: "add_field_block", itemId: "calc-c126", sheetId: SLOPE_TIE_IN_SHEET_KEY, at: { x: 182, y: 20 }, textSize: 1.8,
      block: { template: "Slope tie-in", title: "PAD EDGE: SLOPES (LIVE)", subjectId: SLOPE_TIE_IN_IDS.pad, calc: { template: SLOPE_TIE_IN_SHEET_ID, options: { surfaceId: SLOPE_TIE_IN_IDS.ground, ...SLOPE_TIE_IN_ASK } } },
    },
  ];
}

/** The daylight line, drawn where the slopes land in `m`. */
export function showcaseSlopeTieInLine(m: ModelState): readonly Command[] {
  const tie = slopeTieIn(m, { lineId: SLOPE_TIE_IN_IDS.pad, surfaceId: SLOPE_TIE_IN_IDS.ground, ...SLOPE_TIE_IN_ASK });
  if ("refused" in tie) throw new Error(tie.refused);
  const [run] = tie.runs;
  if (!run) throw new Error("No slope on C-126 lands.");
  return [
    commandSchema.parse({
      type: CREATE_FEATURE_LINE, id: SLOPE_TIE_IN_IDS.daylight, name: "Pad daylight", role: "daylight", closed: run.closed, levelId: "L1", parentFeatureLineId: SLOPE_TIE_IN_IDS.pad, targetSurfaceId: SLOPE_TIE_IN_IDS.ground,
      vertices: run.points.map((q) => ({ xMm: q.x, yMm: q.y, elevationMm: q.z })),
    }),
    { type: "assign_elements_to_group", ids: [SLOPE_TIE_IN_IDS.daylight], groupId: GROUP },
  ];
}
