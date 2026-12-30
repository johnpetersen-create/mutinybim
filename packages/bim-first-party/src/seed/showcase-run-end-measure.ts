// SPDX-License-Identifier: Apache-2.0
import { measureRunEnds, type Command, type ModelState, type RunEndAnchor } from "@permitzip/bim-kernel";
import { to } from "@permitzip/bim-units";

const FT = 304.8;
const IN = 25.4;
// Far outside the campus, clear of the other demonstration corners.
const X0 = 1_320_000;
const Y0 = 1_320_000;
const pt = (xFt: number, yFt: number) => ({ x: X0 + xFt * FT, y: Y0 + yFt * FT });

export const RUN_END_MEASURE_SYSTEM = "sys-p120-cold-water";
export const RUN_END_MEASURE_SHEET = "sheet-p120";
export const RUN_END_MEASURE_PLAN = "view-p120-run-ends";
export const RUN_END_MEASURE_NOTE = "note-p120-run-ends";
export const RUN_END_MEASURE_ANGLE = "dim-p120-offset-angle";
/** 9 ft up: 6 ft east, a 45 degree offset 4 ft north, then 6 ft east to an open end. */
export const RUN_END_MEASURE_LOW = "p120-cw-a";
/** 11 ft up: starts 2 ft east and 1 ft 6 in north of the low run's open end and runs 6 ft east. */
export const RUN_END_MEASURE_HIGH = "p120-cw-b";
/** The two ends the sheet measures between: the low run's open end and the high run's start. */
export const RUN_END_MEASURE_FROM: RunEndAnchor = { elementId: `${RUN_END_MEASURE_LOW}-s3`, end: "end" };
export const RUN_END_MEASURE_TO: RunEndAnchor = { elementId: `${RUN_END_MEASURE_HIGH}-s1`, end: "start" };
/** The angular dimension: the first elbow, a point on the straight line carried on east, and a point on the offset. */
export const RUN_END_MEASURE_ANGLE_POINTS = [pt(6, 0), pt(9, 0), pt(8, 2)] as const;

/** #277: a main 33 m above Level 1 that still belongs to Level 1, and the branch joined to it, 14 ft north of the other runs. */
export const HIGH_RUN_MAIN = "p120-high-main";
export const HIGH_RUN_BRANCH = "p120-high-branch";
export const HIGH_RUN_MM = 33_000;
export const HIGH_RUN_SECTION = "view-p120-high-branch";

const COLD_WATER = { id: RUN_END_MEASURE_SYSTEM, kind: "domestic_cold_water" as const, name: "Cold water (P-120 run-end demo)" };
const copper = { shape: "pipe" as const, nominalMm: IN, material: "copper" as const };

/**
 * P-120 (#2328): two 1" copper cold water runs on Level 1 that don't meet. The low one, 9 ft up, takes a 45 degree
 * offset; the high one, 11 ft up, starts off its open end. Synthetic, on its own system, far outside the campus and
 * hidden in every other view.
 */
export function showcaseRunEndMeasureRuns(): readonly Command[] {
  return [
    { type: "route_run", idPrefix: RUN_END_MEASURE_LOW, levelId: "L1", domain: "pipe", size: copper, system: COLD_WATER, elevationMm: Math.round(9 * FT), points: [pt(0, 0), pt(6, 0), pt(10, 4), pt(16, 4)] },
    { type: "route_run", idPrefix: RUN_END_MEASURE_HIGH, levelId: "L1", domain: "pipe", size: copper, system: COLD_WATER, elevationMm: Math.round(11 * FT), points: [pt(18, 5.5), pt(24, 5.5)] },
    { type: "route_run", idPrefix: HIGH_RUN_MAIN, levelId: "L1", domain: "pipe", size: { ...copper, nominalMm: 2 * IN }, system: COLD_WATER, elevationMm: HIGH_RUN_MM, points: [pt(0, 20), pt(16, 20)] },
    { type: "route_run", idPrefix: HIGH_RUN_BRANCH, levelId: "L1", domain: "pipe", size: copper, system: COLD_WATER, elevationMm: HIGH_RUN_MM - 6 * FT, from: { kind: "run_branch", segmentId: `${HIGH_RUN_MAIN}-s1`, face: "bottom" }, points: [pt(8, 20), pt(14, 20)] },
  ];
}

/** What `routes.measureEnds` gives for the two ends, in millimetres and degrees, from the model as it stands. */
export function runEndMeasureNumbers(model: ModelState): { readonly distanceMm: number; readonly planMm: number; readonly heightMm: number; readonly angleDeg: number } {
  const r = measureRunEnds(model.elements, RUN_END_MEASURE_FROM, RUN_END_MEASURE_TO);
  if (r.kind !== "measured" || !r.angleIntoRuns) throw new Error(`showcase: P-120 run ends not measured (${r.kind === "unavailable" ? r.reason : "no angle"})`);
  return { distanceMm: to(r.distance, "mm"), planMm: to(r.inPlan, "mm"), heightMm: to(r.elevationDifference, "mm"), angleDeg: to(r.angleIntoRuns, "deg") };
}

const both = (mmValue: number) => `${(mmValue / FT).toFixed(2)} ft (${Math.round(mmValue)} mm)`;

/** The plan, the angular dimension at the offset, the sheet and the note quoting the measurement. Run after `showcaseRunEndMeasureRuns`. */
export function showcaseRunEndMeasureSheet(model: ModelState): readonly Command[] {
  const groupId = "group-p120-run-ends";
  const ids = Object.values(model.elements)
    .filter((el) => (el.kind === "run_segment" || el.kind === "run_fitting") && el.systemId === RUN_END_MEASURE_SYSTEM)
    .map((el) => el.id);
  const n = runEndMeasureNumbers(model);
  const crop = { min: pt(-3, -3), max: pt(27, 9) };
  return [
    { type: "create_group", groupId, name: "P-120 Run Ends And An Offset Angle", description: "Two cold water runs measured end to end and a 45 degree offset dimensioned; shown only on P-120.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", ids, groupId },
    {
      type: "create_view",
      viewId: RUN_END_MEASURE_PLAN,
      name: "Cold water run ends and offset",
      viewType: "floor_plan",
      crop,
      props: { level: "Level 1", discipline: "plumbing", scale: 24, showLineCodes: false, groupDisplay: { [groupId]: "show" } },
    },
    // What drafting.dimension(ctx, { view, kind: "angular", points: [elbow, onLine, onOffset] }) stores: the arc 0.5 in. out on paper.
    {
      type: "add_drawing_item", itemId: RUN_END_MEASURE_ANGLE, ownerId: RUN_END_MEASURE_PLAN, shape: "dimension",
      points: [...RUN_END_MEASURE_ANGLE_POINTS], dim: { kind: "angular", offsetMm: 0.5 * IN },
    },
    ...[
      { id: "low", at: pt(1, -1.6), text: "LOW RUN, 9'-0\" UP: OPEN END AT EAST" },
      { id: "high", at: pt(17, 7), text: "HIGH RUN, 11'-0\" UP: START AT WEST" },
    ].map(({ id, at, text }): Command => ({ type: "add_drawing_item", itemId: `tag-p120-${id}`, ownerId: RUN_END_MEASURE_PLAN, shape: "text", points: [at], text, textSize: 2.2 })),
    // South of the high main, looking north: Level 1 at the bottom, the main and its branch 33 m up.
    {
      type: "create_view",
      viewId: HIGH_RUN_SECTION,
      name: "Branch 33 m above Level 1",
      viewType: "section",
      crop: { min: { x: 0, y: -3 * FT }, max: { x: 24 * FT, y: 115 * FT } },
      props: { scale: 96, discipline: "plumbing", showLineCodes: false, groupDisplay: { [groupId]: "show" }, section: { start: pt(-4, 18), end: pt(20, 18), depthMm: 4 * FT, direction: 1, referencingViewId: RUN_END_MEASURE_PLAN, showInDisciplines: [] } },
    },
    { type: "create_sheet", sheetId: RUN_END_MEASURE_SHEET, number: "P-120", name: "PIPE ENDS & OFFSET ANGLE", discipline: "plumbing", group: "Plumbing", sortOrder: 620 },
    { type: "place_viewport", viewportId: "vp-p120-run-ends", sheetId: RUN_END_MEASURE_SHEET, viewId: RUN_END_MEASURE_PLAN, center: { x: 380, y: 330 }, scale: 24 },
    { type: "place_viewport", viewportId: "vp-p120-high-branch", sheetId: RUN_END_MEASURE_SHEET, viewId: HIGH_RUN_SECTION, center: { x: 720, y: 330 }, scale: 96 },
    {
      type: "create_text_note",
      itemId: RUN_END_MEASURE_NOTE,
      ownerId: RUN_END_MEASURE_SHEET,
      at: { x: 45, y: 55 },
      width: 520,
      paragraphs: [
        { runs: [{ text: "SHOWCASE: MEASURE BETWEEN TWO RUN ENDS FROM A SCRIPT, AND AN ANGULAR PLAN DIMENSION (PLAN BELOW)", bold: true }] },
        { runs: [{ text: "Two 1\" copper cold water runs on Level 1 don't meet. The low run, 9 ft up, runs east, takes a 45 degree offset north and ends open. The high run, 11 ft up, starts off to the north-east of that end." }] },
        { runs: [{ text: `routes.measureEnds from the low run's open end (${RUN_END_MEASURE_FROM.elementId}, end) to the high run's start (${RUN_END_MEASURE_TO.elementId}, start), each end at its own level's height:` }] },
        { runs: [{ text: `3D distance ${both(n.distanceMm)}. In plan ${both(n.planMm)}. Height between them ${both(n.heightMm)}. Angle between the directions into the two runs ${Math.round(n.angleDeg * 10) / 10} degrees: they lie on parallel lines, one going each way.` }] },
        { runs: [{ text: "The dimension at the first elbow is drafting.dimension with kind \"angular\": the elbow, a point on the line carried on east and a point on the offset. It prints the 45 degree turn." }] },
        { runs: [{ text: "These are centreline numbers, not clearance or length along a run. The read uses the saved model: after a script stages an edit it says not measured, as it does for a missing run or level. The run-end-measure script shows both calls." }] },
        { runs: [{ text: "SECTION AT RIGHT: A BRANCH 33 M ABOVE ITS LEVEL. ", bold: true }, { text: "The 2\" main and the 1\" branch under it belong to Level 1, 33,000 mm below. A run height is checked against the building, 30 m past its lowest and highest levels, not against 30 m from the run's own level. The high-pipe-branch script draws one." }] },
      ],
    },
  ];
}
