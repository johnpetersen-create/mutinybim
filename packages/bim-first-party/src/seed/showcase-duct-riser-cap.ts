// SPDX-License-Identifier: Apache-2.0
import { levelElevationOf, type Command, type ModelState } from "@permitzip/bim-kernel";

const pt = (x: number, y: number) => ({ x, y });
const FT = 304.8;
const IN = 25.4;
// Far outside the campus, east of the M-205 typical floors.
const X0 = 380_000;
const Y0 = 250_000;

export const RISER_CAP_SYSTEM = "sys-m206-riser-cap";
export const RISER_CAP_SHEET = "sheet-m206";
export const RISER_CAP_PLAN = "view-m206-riser-cap";
export const RISER_CAP_ELEVATION = "view-m206-riser-cap-elev";
/** Riser A: its open foot capped where it is (`routes.capEnd`). */
export const RISER_CAP_IN_PLACE = "m206-oa-a";
/** Riser B: its dead leg trimmed back to the tap's end clearance and capped there (`closeWith: "cap"`). */
export const RISER_CAP_AT_CLEARANCE = "m206-oa-b";
/** Riser C: its dead leg trimmed to 2 ft and capped in the same step (`toHeight` with `cap: true`). */
export const RISER_CAP_AT_HEIGHT = "m206-oa-c";
/** Heights above Level 1: the riser top, its open foot as found, the tap, and riser C's new foot. */
export const RISER_CAP_TOP_MM = 11 * FT;
export const RISER_CAP_FOOT_MM = 1 * FT;
export const RISER_CAP_TAP_MM = 3 * FT;
export const RISER_CAP_C_FOOT_MM = 2 * FT;

const OA = { id: RISER_CAP_SYSTEM, kind: "outside_air" as const, name: "Outside Air (M-206 demo)" };
const rect = (w: number, h: number) => ({ shape: "rect" as const, width: w * IN, height: h * IN });
/** Each riser: its id prefix and its station east of the first (ft). */
const RISERS: readonly (readonly [string, number])[] = [
  [RISER_CAP_IN_PLACE, 0],
  [RISER_CAP_AT_CLEARANCE, 10],
  [RISER_CAP_AT_HEIGHT, 20],
];
const riserAt = (stationFt: number) => pt(X0 + stationFt * FT, Y0);

/**
 * M-206 (#1345): three 8"x8" outside air risers on Level 1, each feeding a
 * side branch east through a straight 8"x3" tap 3 ft up. As found, each
 * riser runs on below its tap to an open foot at 1 ft, left open when its
 * branches were rerouted. Synthetic, on its own system, far outside the campus
 * and hidden in every other view. This step draws them as found;
 * `showcaseDuctRiserCap` closes them in the next edit, so the Showcase only
 * shows the capped result.
 */
export function showcaseDuctRiserCapRuns(): readonly Command[] {
  return RISERS.flatMap(([prefix, station]): Command[] => {
    const at = riserAt(station);
    return [
      { type: "route_run", idPrefix: prefix, levelId: "L1", domain: "duct", size: rect(8, 8), system: OA, elevationMm: RISER_CAP_TOP_MM, insulation: null, points: [{ ...at, elevationMm: RISER_CAP_TOP_MM }, { ...at, elevationMm: RISER_CAP_FOOT_MM }] },
      { type: "route_run", idPrefix: `${prefix}-tap`, levelId: "L1", domain: "duct", size: rect(8, 3), system: OA, elevationMm: RISER_CAP_TAP_MM, insulation: null, from: { kind: "run_branch", segmentId: `${prefix}-s1` }, points: [at, pt(at.x + 6 * FT, at.y)], capEnd: true },
    ];
  });
}

/**
 * The fix, with the kernel's own command (what `routes.capEnd` and
 * `routes.trimExtend` send): A is capped where it is (`byMm: 0, cap: true`),
 * B is trimmed back to its tap's end clearance and capped there
 * (`toFittingId` with `closeWith: "cap"`), and C is trimmed to 2 ft and capped in
 * the same step (`toHeightMm` with `cap: true`). Run after `showcaseDuctRiserCapRuns`.
 */
export function showcaseDuctRiserCap(model: ModelState): readonly Command[] {
  const tapOf = (prefix: string) => {
    const riser = model.elements[`${prefix}-s1`];
    const tap = riser?.kind === "run_segment" ? riser.branches[0] : undefined;
    if (!tap) throw new Error(`showcase: ${prefix} has no tap`);
    return tap;
  };
  return [
    { type: "trim_extend_runs", mode: "axis", primaryId: `${RISER_CAP_IN_PLACE}-s1`, end: "bottom", byMm: 0, cap: true, idPrefix: `${RISER_CAP_IN_PLACE}-cap` },
    { type: "trim_extend_runs", mode: "axis", primaryId: `${RISER_CAP_AT_CLEARANCE}-s1`, end: "bottom", toFittingId: tapOf(RISER_CAP_AT_CLEARANCE), closeWith: "cap", idPrefix: `${RISER_CAP_AT_CLEARANCE}-cap` },
    { type: "trim_extend_runs", mode: "axis", primaryId: `${RISER_CAP_AT_HEIGHT}-s1`, end: "bottom", toHeightMm: RISER_CAP_C_FOOT_MM, cap: true, idPrefix: `${RISER_CAP_AT_HEIGHT}-cap` },
  ];
}

/** The sheet, its elevation and plan, and its note, with every piece kept to those views. Run after `showcaseDuctRiserCap`. */
export function showcaseDuctRiserCapSheet(model: ModelState): readonly Command[] {
  const groupId = "group-m206-riser-cap";
  const ids = Object.values(model.elements)
    .filter((el) => (el.kind === "run_segment" || el.kind === "run_fitting") && /^m206-/.test(el.id))
    .map((el) => el.id);
  const l1 = levelElevationOf(model.elements, "L1");
  return [
    { type: "create_group", groupId, name: "M-206 Riser Open Ends Capped", description: "Three outside air risers whose open feet were capped in place, at the tap's end clearance and at a chosen height; shown only on M-206.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", ids, groupId },
    // Looking north at the risers: each foot's cap, and how far below the tap it sits, reads in elevation.
    {
      type: "create_view",
      viewId: RISER_CAP_ELEVATION,
      name: "Outside air risers, looking north",
      viewType: "elevation",
      crop: { min: pt(FT, l1 - FT), max: pt(33 * FT, l1 + 12 * FT) },
      props: {
        scale: 24,
        discipline: "mechanical",
        groupDisplay: { [groupId]: "show" },
        section: { start: pt(X0 - 4 * FT, Y0 - 4 * FT), end: pt(X0 + 30 * FT, Y0 - 4 * FT), depthMm: Math.round(8 * FT), direction: 1 },
      },
    },
    {
      type: "create_view",
      viewId: RISER_CAP_PLAN,
      name: "Outside air risers and taps",
      viewType: "floor_plan",
      crop: { min: pt(X0 - 3 * FT, Y0 - 4 * FT), max: pt(X0 + 29 * FT, Y0 + 4 * FT) },
      props: { level: "Level 1", discipline: "mechanical", scale: 24, showLineCodes: false, groupDisplay: { [groupId]: "show" } },
    },
    { type: "create_sheet", sheetId: RISER_CAP_SHEET, number: "M-206", name: "DUCT RISER OPEN ENDS CAPPED", discipline: "mechanical", group: "Mechanical", sortOrder: 408 },
    { type: "place_viewport", viewportId: "vp-m206-riser-cap-elev", sheetId: RISER_CAP_SHEET, viewId: RISER_CAP_ELEVATION, center: { x: 330, y: 270 }, scale: 24 },
    { type: "place_viewport", viewportId: "vp-m206-riser-cap", sheetId: RISER_CAP_SHEET, viewId: RISER_CAP_PLAN, center: { x: 330, y: 480 }, scale: 24 },
    {
      type: "create_text_note",
      itemId: "note-m206-riser-cap",
      ownerId: RISER_CAP_SHEET,
      at: { x: 45, y: 55 },
      width: 520,
      paragraphs: [
        { runs: [{ text: "SHOWCASE: DUCT RISER OPEN ENDS CAPPED (ELEVATION AND PLAN BELOW)", bold: true }] },
        { runs: [{ text: "Three 8\"x8\" outside air risers on Level 1. Each feeds a branch east through a straight 8\"x3\" tap 3 ft up. As found, each ran on below its tap to an open foot at 1 ft, left open when its branches were rerouted, and the open-end check listed it." }] },
        { runs: [{ text: "Left (A): capped where it is (routes.capEnd). The riser keeps its length and its tap. Middle (B): trimmed back to the tap and capped at the tap's end clearance, 0'-11 13/16\" below it (routes.trimExtend, mode \"axis\", toFitting, closeWith \"cap\"). Right (C): trimmed to 2 ft and capped in the same step (toHeight with cap: true)." }] },
        { runs: [{ text: "Each is one edit and one undo step. None of the three feet is an open end now. A height inside the tap's clearance is refused, and the refusal says how far to stop. The cap-open-duct-riser script demonstrates the edits." }] },
      ],
    },
  ];
}
