// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";
import {
  FLOOR_FRAMING_CATEGORY, FLOOR_FRAMING_CLASS, floorSettingValues, GRAVITY_TRANSFER_CATEGORY, GRAVITY_TRANSFER_CLASS, GRAVITY_TRANSFER_SHEET_ID, ROOF_FRAMING_CATEGORY, ROOF_FRAMING_CLASS,
  roofSettingValues, transferSettingValues,
} from "@permitzip/bim-pack-structural";

/**
 * S-611: the gravity load path of a two-story wood house (structural.gravityTransfer in a script), from the roof to
 * the footings. A 24 ft x 24 ft house on 2x6 walls and 24 in. strip footings, a door in the south wall. The second
 * floor is 2x10 joists at 16 in. on the two long walls and a 3-2x10 girder on three 4x4 posts, the middle one on a
 * 30 in. pad; a 4 ft x 7 ft stair hole is framed with headers and trimmers. The upper walls stand on the lower ones, a
 * window in the south wall. The 6/12 gable roof is 2x8 rafters at 16 in. on the long walls and a 3-2x12 ridge beam on
 * three 6x6 posts standing on the second floor. The transfer set stores only the framing it carries and the area
 * loads stated with their sources; every reaction is worked out from the model on every read. Two real findings: the
 * ridge posts at the gables bear on the lower gable walls, which need posts under them. Not reviewed: every bearing is
 * geometric. Synthetic loads; not for construction. Far from the campus, beside S-610.
 */

const FT = 304.8;
const IN = 25.4;
// Beside S-610's roof (x 850 m to 860 m), clear of it.
const X0 = 880_000;
const Y0 = 820_000;
const W = 288;
/** Level 2 is 12 ft up; the 3/4 in. deck sits on 2x10s, so the lower walls stop one 2x10 under the deck. */
const LEVEL2 = 12 * FT;
const JOIST_DEPTH = 9.25 * IN;
const L2_WALL_IN = 96;
/** 2x8 at 6/12: the rafters' bottom 2 in. below the upper walls' top at their outer face, 12 in. in from the eave edge. */
const ROOF_BASE_IN = L2_WALL_IN + 7.25 * Math.sqrt(1.25) - 2 - 6;

export const GRAVITY_TRANSFER_SHEET = "sheet-s611-gravity-transfer";
export const GRAVITY_TRANSFER_GROUP = "group-s611-gravity-transfer";
export const GRAVITY_TRANSFER_IDS = {
  floor: "s611-floor",
  roof: "s611-roof",
  lowerWalls: ["s611-w1-south", "s611-w1-north", "s611-w1-west", "s611-w1-east"],
  upperWalls: ["s611-w2-south", "s611-w2-north", "s611-w2-west", "s611-w2-east"],
  door: "s611-door",
  window: "s611-window",
  footings: ["s611-f1", "s611-f2", "s611-f3", "s611-f4", "s611-p1"],
  floorFraming: "s611-floor-framing",
  roofFraming: "s611-roof-framing",
  transfer: "s611-gravity-transfer",
  planL1: "view-s611-plan-l1",
  threeD: "view-s611-3d",
} as const;

const at = (xIn: number, yIn: number) => ({ x: Math.round(X0 + xIn * IN), y: Math.round(Y0 + yIn * IN) });

/** The house, its floor and roof framing, and its gravity transfer set. */
export function showcaseGravityTransfer(): readonly Command[] {
  const ids = GRAVITY_TRANSFER_IDS;
  const [s1 = "", n1 = "", w1 = "", e1 = ""] = ids.lowerWalls;
  const [s2 = "", n2 = "", w2 = "", e2 = ""] = ids.upperWalls;
  const floor = floorSettingValues({
    floorId: ids.floor, joistSize: "2x10", spacingMm: 16 * IN, directionDeg: 90, supports: [s1, n1],
    girders: [{ id: "G1", x: at(W / 2, W / 2).x, y: at(W / 2, W / 2).y, size: "3-2x10", postsMm: [0, 12 * FT, 24 * FT], postSize: "4x4", postBaseMm: -(LEVEL2 - 0.75 * IN) }],
    headerPlies: 2, trimmerPlies: 2, blockingAtSupports: true,
  });
  if ("refused" in floor) throw new Error(`S-611: ${floor.refused}`);
  const roof = roofSettingValues({
    roofId: ids.roof, rafterSize: "2x8", spacingMm: 16 * IN, supports: [s2, n2],
    ridge: "beam", ridgeSize: "3-2x12", ridgePosts: { postsMm: [2.75 * IN, 12 * FT, (W - 2.75) * IN], postSize: "6x6", postBaseZMm: LEVEL2 },
  });
  if ("refused" in roof) throw new Error(`S-611: ${roof.refused}`);
  const transfer = transferSettingValues({
    framing: [ids.floorFraming, ids.roofFraming],
    floorLoads: { dead: { psf: 10, source: "Synthetic dead load takeoff: deck, joists, finishes" }, floor_live: { psf: 40, source: "Synthetic: residential live load, ASCE 7-22 Table 4.3-1" } },
    roofLoads: { dead: { psf: 15, source: "Synthetic dead load takeoff: shingles, sheathing, rafters" }, roof_live: { psf: 20, source: "Synthetic: ASCE 7-22 Table 4.3-1" }, snow: { psf: 25, source: "Synthetic snow load" } },
  });
  if ("refused" in transfer) throw new Error(`S-611: ${transfer.refused}`);
  const set = (v: Readonly<Record<string, string | number | null>>) => Object.fromEntries(Object.entries(v).filter(([, x]) => x !== null));
  const lower = (elementId: string, from: [number, number], to: [number, number]): Command => ({
    type: "create_element", elementId, levelId: "L1", kind: "wall", placement: { kind: "line", start: at(...from), end: at(...to) },
    // The top follows the deck, one 2x10 under its underside: the joists fill that space.
    topSurface: { to: "structure", elementId: ids.floor, offsetMm: -JOIST_DEPTH },
    size: { thicknessMm: 5.5 * IN },
  });
  const upper = (elementId: string, from: [number, number], to: [number, number]): Command => ({
    type: "create_element", elementId, levelId: "L2", kind: "wall", placement: { kind: "line", start: at(...from), end: at(...to) },
    size: { thicknessMm: 5.5 * IN, heightMm: L2_WALL_IN * IN },
  });
  const footing = (elementId: string, cx: number, cy: number, wIn: number, dIn: number, mark: string, thicknessIn: number): Command => ({
    type: "create_element", elementId, levelId: "L1", kind: "component", category: "footing", classId: "struct.footing_pad",
    placement: { kind: "point", position: at(cx, cy) }, size: { widthMm: Math.round(wIn * IN), depthMm: Math.round(dIn * IN) },
    values: { "struct.footing_thickness_mm": Math.round(thicknessIn * IN), mark },
  } as Command);
  const [f1 = "", f2 = "", f3 = "", f4 = "", p1 = ""] = ids.footings;
  return [
    {
      type: "create_element", elementId: ids.floor, levelId: "L2", kind: "slab",
      placement: { kind: "area", outline: [at(0, 0), at(W, 0), at(W, W), at(0, W)], holes: [[at(192, 36), at(240, 36), at(240, 120), at(192, 120)]] },
      size: { thicknessMm: 0.75 * IN }, values: { mark: "S611 DECK" },
    } as Command,
    lower(s1, [0, 2.75], [W, 2.75]),
    lower(n1, [0, W - 2.75], [W, W - 2.75]),
    lower(w1, [2.75, 5.5], [2.75, W - 5.5]),
    lower(e1, [W - 2.75, 5.5], [W - 2.75, W - 5.5]),
    upper(s2, [0, 2.75], [W, 2.75]),
    upper(n2, [0, W - 2.75], [W, W - 2.75]),
    upper(w2, [2.75, 5.5], [2.75, W - 5.5]),
    upper(e2, [W - 2.75, 5.5], [W - 2.75, W - 5.5]),
    { type: "create_hosted", elementId: ids.door, kind: "opening", openingType: "door", hostId: s1, s: Math.round(4 * FT), side: 1, mark: "S611-D1", size: { widthMm: Math.round(36 * IN), heightMm: Math.round(80 * IN) } } as Command,
    { type: "create_hosted", elementId: ids.window, kind: "opening", openingType: "window", hostId: s2, s: Math.round(18.5 * FT), side: 1, mark: "S611-W1", size: { widthMm: Math.round(48 * IN), heightMm: Math.round(48 * IN) }, values: { "opening.sill_mm": Math.round(36 * IN) } } as Command,
    footing(f1, W / 2, 2.75, W + 24, 24, "S611-F1", 10),
    footing(f2, W / 2, W - 2.75, W + 24, 24, "S611-F2", 10),
    footing(f3, 2.75, W / 2, 24, W - 24, "S611-F3", 10),
    footing(f4, W - 2.75, W / 2, 24, W - 24, "S611-F4", 10),
    footing(p1, W / 2, W / 2, 30, 30, "S611-P1", 12),
    {
      type: "create_element", elementId: ids.roof, kind: "architecture.roof", levelId: "L2",
      placement: { kind: "area", outline: [at(0, -12), at(W, -12), at(W, W + 12), at(0, W + 12)] },
      size: { thicknessMm: Math.round(IN) },
      values: { "architecture.roof_form": "gable", "architecture.slope_direction_deg": 90, "architecture.slope_rise": 0.5, "architecture.base_offset_mm": Math.round(ROOF_BASE_IN * IN * 10) / 10, mark: "S611 ROOF" },
    } as Command,
    {
      type: "create_element", elementId: ids.floorFraming, levelId: "L2", kind: "component", category: FLOOR_FRAMING_CATEGORY, classId: FLOOR_FRAMING_CLASS,
      placement: { kind: "point", position: at(W / 2, W / 2), rotationDeg: 0 }, size: { widthMm: Math.round(24 * FT), depthMm: Math.round(24 * FT) }, values: set(floor.values),
    } as Command,
    {
      type: "create_element", elementId: ids.roofFraming, levelId: "L2", kind: "component", category: ROOF_FRAMING_CATEGORY, classId: ROOF_FRAMING_CLASS,
      placement: { kind: "point", position: at(W / 2, W / 2), rotationDeg: 0 }, size: { widthMm: Math.round(24 * FT), depthMm: Math.round(26 * FT) }, values: set(roof.values),
    } as Command,
    {
      type: "create_element", elementId: ids.transfer, levelId: "L1", kind: "component", category: GRAVITY_TRANSFER_CATEGORY, classId: GRAVITY_TRANSFER_CLASS,
      // On Level 1 with the footings, as the kit places one: the Level 1 plan draws the whole path, the storey above in halftone.
      placement: { kind: "point", position: at(-30, -30), rotationDeg: 0 }, size: { widthMm: 300, depthMm: 300 }, values: set(transfer.values),
    } as Command,
  ];
}

/** The views and the sheet. */
export function showcaseGravityTransferSheet(): readonly Command[] {
  const ids = GRAVITY_TRANSFER_IDS;
  const show = { groupDisplay: { [GRAVITY_TRANSFER_GROUP]: "show" as const } };
  const members = [ids.floor, ids.roof, ...ids.lowerWalls, ...ids.upperWalls, ids.door, ids.window, ...ids.footings, ids.floorFraming, ids.roofFraming, ids.transfer];
  return [
    { type: "create_group", groupId: GRAVITY_TRANSFER_GROUP, name: "S-611 Gravity Load Path", description: "A synthetic two-story wood house, its framing and its gravity load path; shown only on S-611.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", groupId: GRAVITY_TRANSFER_GROUP, ids: members },
    // The set is on Level 1, so its plan draws the whole path: Level 1 in ink, the storey above in halftone.
    { type: "create_view", viewId: ids.planL1, name: "Gravity Load Path, Level 1, Foundations and Storey Above", viewType: "floor_plan", crop: { min: at(-72, -60), max: at(W + 72, W + 60) }, props: { ...show, discipline: "structure", level: "Level 1", scale: 48, detailLevel: "medium" } },
    { type: "create_view", viewId: ids.threeD, name: "Gravity Load Path, 3D", viewType: "three_d", crop: { min: at(-24, -36), max: at(W + 24, W + 36) }, props: { ...show, discipline: "structure", scale: 96 } },
    { type: "set_3d_crop_box", viewId: ids.threeD, box: { center: { ...at(W / 2, W / 2), z: 13 * FT }, halfSize: { x: 14 * FT, y: 14 * FT, z: 14 * FT }, rotationDeg: 0 } },
    { type: "create_sheet", sheetId: GRAVITY_TRANSFER_SHEET, number: "S-611", name: "GRAVITY LOAD PATH", discipline: "structure", group: "Structural", sortOrder: 367.875 },
    { type: "place_viewport", viewportId: "vp-s611-l1", sheetId: GRAVITY_TRANSFER_SHEET, viewId: ids.planL1, center: { x: 140, y: 140 } },
    { type: "place_viewport", viewportId: "vp-s611-3d", sheetId: GRAVITY_TRANSFER_SHEET, viewId: ids.threeD, center: { x: 140, y: 440 } },
    {
      type: "add_field_block", itemId: "calc-s611-schedule", sheetId: GRAVITY_TRANSFER_SHEET, at: { x: 268, y: 24 }, textSize: 1.4,
      block: { template: "Gravity load path schedule", subjectId: ids.transfer, title: "GRAVITY LOAD PATH: WALLS, POSTS AND FOUNDATIONS (NOT A DESIGN)", calc: { template: GRAVITY_TRANSFER_SHEET_ID, options: { memberRows: 0 } } },
    },
    {
      type: "create_text_note", itemId: "note-s611-basis", ownerId: GRAVITY_TRANSFER_SHEET, at: { x: 585, y: 30 }, width: 190, textSize: 2.1,
      paragraphs: [
        { runs: [{ text: "GRAVITY LOAD PATH WORKED OUT FROM THE MODEL", bold: true }] },
        { runs: [{ text: "1. THE TRANSFER SET STORES ONLY THE FRAMING IT CARRIES AND THE AREA LOADS THE ENGINEER STATES, EACH WITH ITS SOURCE. NO LOAD IS TAKEN FROM THE PROJECT'S CRITERIA OR ASSUMED; NO LOAD COMBINATION IS FORMED; SELF-WEIGHT IS NOT ADDED." }] },
        { runs: [{ text: "2. JOISTS AND RAFTERS TAKE THEIR NET TRIBUTARY AREA (HALF WAY TO THE NEXT MEMBER, LESS HOLES); EACH MEMBER IS A SIMPLE SPAN; GIRDERS, HEADERS AND THE RIDGE BEAM CARRY WHAT BEARS ON THEM TO THEIR POSTS AND WALLS; WALLS PASS LOADS STRAIGHT DOWN, OVER AN OPENING TO ITS JAMBS, TO THE WALL, MEMBER OR FOOTING UNDER THEM." }] },
        { runs: [{ text: "3. A LOAD THAT REACHES NO SUPPORT, A WALL OVER NOTHING, A FRAMING SET CARRIED TWICE OR A LOOP IS AN ERROR. CONCENTRATED LOADS ON WALLS AND OVER OPENINGS ARE WARNINGS, WITH THE POST OR HEADER NEEDED PROPOSED, NEVER ADDED." }] },
        { runs: [{ text: "4. BEARING IS GEOMETRIC UNTIL AN ENGINEER'S CURRENT REVIEW VERIFIES IT; A CHANGE TO THE GEOMETRY, LOADS OR SUPPORTS MAKES THE REVIEW STALE. NOTHING IS SIZED OR CHECKED FOR CAPACITY." }] },
        { runs: [{ text: "SYNTHETIC LOADS. NOT FOR CONSTRUCTION." }] },
      ],
    },
  ];
}
