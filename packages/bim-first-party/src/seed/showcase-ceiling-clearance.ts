// SPDX-License-Identifier: Apache-2.0
import { measuredRuns, type Command } from "@permitzip/bim-kernel";

/**
 * M-316: ducts under ceilings that slope and step. Four bays side by side, an
 * 18 x 10 in. duct in each, and what `checks.clashes` says of its clearance
 * (`duct-ceiling-clearance`, 2 in. unless a design limit says otherwise):
 *
 * - SA-1 runs level under a ceiling that falls 2 ft. It starts well under it
 *   and goes out through its low end. Reported where it is furthest through.
 * - SA-2 falls 4 ft with a steeper ceiling, 4 in. under it. Clear.
 * - SA-3 runs level like SA-1, through an opening marked open to structure. Clear.
 * - SA-4 runs under a flat ceiling with a step in it that is 1 in. over the
 *   duct. Reported at the step.
 *
 * Synthetic, far from the campus and hidden in every other view.
 */

const FT = 304.8;
const IN = 25.4;
const X0 = 700_000;
const Y0 = 520_000;
const BAY_FT = 16;
const PITCH_FT = 18;
/** Half the bay's depth. */
const HALF_FT = 4;
const HIGH_FT = 11;
const PITCH = 1.5 / 12;
const TOP_FT = 10;
const DEPTH_IN = 10;

export const CEILING_CLEARANCE_SHEET = "sheet-m316-ceilings";
export const CEILING_CLEARANCE_GROUP = "group-m316-ceilings";
/** Runs with no equipment, kept off the building's air schematics. */
export const CEILING_CLEARANCE_SYSTEM = "sys-m316-sa";
const CEILINGS = ["m316-ceiling-1", "m316-ceiling-2", "m316-ceiling-3", "m316-ceiling-4", "m316-step-4", "m316-exposed-3"] as const;
const DUCTS = ["m316-duct-1-s1", "m316-duct-2-s1", "m316-duct-2-s2", "m316-duct-2-s3", "m316-duct-2-f1", "m316-duct-2-f2", "m316-duct-3-s1", "m316-duct-4-s1"] as const;
export const CEILING_CLEARANCE_IDS: { readonly ceilings: readonly string[]; readonly ducts: readonly string[] } = { ceilings: CEILINGS, ducts: DUCTS };
/** What the clearance check reports on the strip: the duct, then the ceiling. */
export const CEILING_CLEARANCE_FINDINGS: readonly (readonly [duct: string, ceiling: string])[] = [["m316-duct-1-s1", CEILINGS[0]], ["m316-duct-4-s1", CEILINGS[4]]];

const at = (bay: number, xFt: number, yFt = 0) => ({ x: Math.round(X0 + (bay * PITCH_FT + xFt) * FT), y: Math.round(Y0 + yFt * FT) });
const rect = (bay: number, x0: number, x1: number, half = HALF_FT) => [at(bay, x0, -half), at(bay, x1, -half), at(bay, x1, half), at(bay, x0, half)];

export function showcaseCeilingClearance(): readonly Command[] {
  const groupId = CEILING_CLEARANCE_GROUP, sheetId = CEILING_CLEARANCE_SHEET;
  const sectionId = "view-m316-section", threeDId = "view-m316-3d", ceilingPlanId = "view-m316-ceilings";
  /** Falls east from 11 ft to 9 ft. */
  const sloped = (bay: number, hole?: readonly [number, number]) => ({
    ceilingId: CEILINGS[bay] ?? "", levelId: "L1", form: "sloped" as const, heightMm: Math.round(HIGH_FT * FT), slope: { directionDeg: 180, pitch: PITCH },
    outline: rect(bay, 0, BAY_FT), ...(hole ? { holes: [rect(bay, hole[0], hole[1], 1.25)] } : {}),
  });
  const flat = (ceilingId: string, x0: number, x1: number, heightFt: number) => ({ ceilingId, levelId: "L1", form: "flat" as const, heightMm: Math.round(heightFt * FT), outline: rect(3, x0, x1) });
  /** From 1 ft in to 1 ft short of the far edge. */
  const duct = (bay: number, centreFt: number, fall?: { readonly atFt: number; readonly toFt: number }): Command => ({
    type: "route_run", idPrefix: `m316-duct-${bay + 1}`, levelId: "L1", domain: "duct", size: { shape: "rect", width: Math.round(18 * IN), height: Math.round(DEPTH_IN * IN) },
    elevationMm: Math.round(centreFt * FT), system: { id: CEILING_CLEARANCE_SYSTEM, kind: "supply_air", name: "M-316 supply" },
    ...(fall ? { riseStyle: "22.5" as const } : {}),
    points: [at(bay, 1), ...(fall ? [{ ...at(bay, fall.atFt), elevationMm: Math.round(fall.toFt * FT) }] : []), at(bay, BAY_FT - 1)],
  });
  const level = TOP_FT - DEPTH_IN / 24;
  // SA-2 falls 4 ft at 22 1/2 degrees from 3 ft in, and its ceiling with it, 4 in. over its top.
  const steep = Math.tan(Math.PI / 8), highFt = 10.5, fallFromFt = 3, steepFt = [2, 12.5] as const;
  const steepCeilingFt = highFt + (4 + (DEPTH_IN / 2) / Math.cos(Math.PI / 8)) / 12 + (fallFromFt - steepFt[0]) * steep;
  const end = 3 * PITCH_FT + BAY_FT;
  const line = (text: string, bold = false) => ({ runs: [{ text, ...(bold ? { bold } : {}) }] });
  return [
    { type: "create_ceiling", ceilings: [sloped(0), {
      ceilingId: CEILINGS[1], levelId: "L1", form: "sloped", heightMm: Math.round(steepCeilingFt * FT), slope: { directionDeg: 180, pitch: steep }, outline: rect(1, ...steepFt),
    }, sloped(2, [6, 15.5]), flat(CEILINGS[3], 0, 10, 10.5), flat(CEILINGS[4], 10, BAY_FT, TOP_FT + 1 / 12),
      { ceilingId: CEILINGS[5], levelId: "L1", form: "open_to_structure", heightMm: Math.round(level * FT), outline: rect(2, 6, 15.5, 1.25) },
    ] },
    duct(0, level),
    duct(1, highFt, { atFt: fallFromFt, toFt: highFt - 4 }),
    duct(2, level),
    duct(3, level),
    { type: "create_group", groupId, name: "M-316 Ceiling Clearance", description: "Ducts under sloped, open and stepped ceilings, checked for clearance along their whole length; shown only on M-316.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", groupId, ids: [...CEILINGS, ...DUCTS] },
    // Along the four bays down the middle of the ducts, looking north.
    {
      type: "create_view", viewId: sectionId, name: "Section Along the Ducts", viewType: "section",
      crop: { min: { x: 0, y: 5 * FT }, max: { x: (end + 4) * FT, y: 13 * FT } },
      props: { scale: 32, discipline: "mechanical", groupDisplay: { [groupId]: "show" }, section: { start: at(0, -2), end: at(0, end + 2), depthMm: Math.round(5 * FT), direction: 1 } },
    },
    // The first two bays from above: a sloped ceiling prints its lowest and highest height, and the rise of its slope.
    {
      type: "create_view", viewId: ceilingPlanId, name: "Sloped Ceilings", viewType: "ceiling_plan", crop: { min: at(0, -1, -HALF_FT - 1), max: at(1, BAY_FT + 1, HALF_FT + 1) },
      props: { level: "Level 1", scale: 48, discipline: "architecture", hiddenCategories: ["duct", "run_labels"], showReferenceDisciplines: ["architecture"], groupDisplay: { [groupId]: "show" } },
    },
    // At the low end. A tag stands in for the plan's own words, which the second bay keeps.
    { type: "add_drawing_item", itemId: "tag-m316-ceiling-1", ownerId: ceilingPlanId, shape: "tag", points: [at(0, 12.5, -2.8)], tag: { elementId: CEILINGS[0], template: "mark", leader: false } },
    {
      type: "create_view", viewId: threeDId, name: "Ducts and Ceilings, 3D", viewType: "three_d", crop: { min: at(0, -3, -7), max: at(0, end + 3, 7) },
      props: { scale: 64, discipline: "mechanical", groupDisplay: { [groupId]: "show" } },
    },
    { type: "set_3d_crop_box", viewId: threeDId, box: { center: { ...at(0, end / 2), z: 9 * FT }, halfSize: { x: (end / 2 + 2) * FT, y: 6 * FT, z: 4 * FT }, rotationDeg: 0 } },
    ...([["SA-1", 0, 3], ["SA-2", 1, 3], ["SA-3", 2, 3], ["SA-4", 3, 3]] as const).map(([text, bay, x]): Command => ({
      type: "add_drawing_item", itemId: `tag-m316-section-${bay + 1}`, ownerId: sectionId, shape: "text", points: [{ x: (bay * PITCH_FT + x + 2) * FT, y: 5.6 * FT }], text, textSize: 2.4,
    })),
    { type: "create_sheet", sheetId, number: "M-316", name: "DUCTS UNDER SLOPED AND STEPPED CEILINGS", discipline: "mechanical", group: "Mechanical", sortOrder: 316 },
    { type: "place_viewport", viewportId: "vp-m316-section", sheetId, viewId: sectionId, center: { x: 400, y: 120 } },
    { type: "place_viewport", viewportId: "vp-m316-ceilings", sheetId, viewId: ceilingPlanId, center: { x: 220, y: 470 } },
    { type: "place_viewport", viewportId: "vp-m316-3d", sheetId, viewId: threeDId, center: { x: 610, y: 340 } },
    {
      type: "create_text_note", itemId: "note-m316-ceilings", ownerId: sheetId, at: { x: 50, y: 270 }, width: 340, textSize: 3,
      paragraphs: [
        { runs: [{ text: "DUCTS UNDER SLOPED AND STEPPED CEILINGS", bold: true, size: 4.5 }] },
        { runs: measuredRuns`SA-1   WARNING   LEVEL, UNDER A CEILING THAT FALLS ${2 * FT}. IT STARTS WELL UNDER IT AND GOES OUT THROUGH THE LOW END. THE FINDING NAMES THE WORST PLACE AND HOW FAR.` },
        { runs: measuredRuns`SA-2   CLEAR   FALLS WITH ITS CEILING, ${{ sizeMm: 4 * IN }} UNDER IT.` },
        line("SA-3   CLEAR   LEVEL LIKE SA-1, THROUGH AN OPENING MARKED OPEN TO STRUCTURE."),
        { runs: measuredRuns`SA-4   WARNING   ${{ sizeMm: IN }} UNDER THE STEP IN A FLAT CEILING.` },
        line("COORDINATION CHECK", true),
        { runs: measuredRuns`A duct's top keeps ${{ sizeMm: 2 * IN }} under a ceiling unless a design limit says otherwise. It is measured over the duct's whole length and width, wherever the ceiling is over it. Each ceiling is reported once, at the worst place.` },
        line("SLOPED CEILINGS", true),
        line("A sloped ceiling prints its lowest and highest height above the level, on the ceiling plan and in a tag, so the words are true wherever they sit."),
        line("The BIMScript example duct-under-sloped-ceiling finds a duct like SA-1 and clears it two ways."),
      ],
    },
  ];
}
