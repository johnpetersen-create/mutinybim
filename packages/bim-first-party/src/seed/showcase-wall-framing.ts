// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";
import { OPENING_SILL_KEY } from "@permitzip/bim-kernel";
import { FRAMING_KEYS, openingOverrideValues, WALL_FRAMING_CATEGORY, WALL_FRAMING_CLASS } from "@permitzip/bim-pack-structural";

/**
 * S-607: wood wall framing worked out from the walls (structural.frameWall in a script). A 16 ft x 12 ft room of
 * 2x6 walls with a door and a window: each wall's framing set stores only the engineer's stated sizes, and its studs,
 * plates, kings, jacks, headers, sill and cripples are derived from the wall on every read, with the four corners
 * framed and the window's header and jacks set by an override. Plan, an elevation of the window wall, 3D, and 3D again
 * under a view template that hides the walls, on the sheet and in the live model alike. Nothing is
 * sized or checked for strength. Every value is invented; far from the campus and hidden elsewhere.
 */

const FT = 304.8;
const IN = 25.4;
// Clear of every other sheet's example, past the placement checks' reach (S-606's trusses end near x = 692 m).
const X0 = 760_000;
const Y0 = 820_000;
const HEIGHT = 9 * FT;

export const WALL_FRAMING_SHEET = "sheet-s607-wall-framing";
export const WALL_FRAMING_GROUP = "group-s607-wall-framing";
export const WALL_FRAMING_VIEWS = { plan: "view-s607-plan", elevation: "view-s607-north", threeD: "view-s607-3d", bare: "view-s607-3d-bare" } as const;
/** The view template S-607's second 3D view follows: the framing without the walls around it. */
export const WALL_FRAMING_TEMPLATE = "vt-struct-framing-3d";
export const WALL_FRAMING_IDS = {
  walls: ["s607-w-south", "s607-w-east", "s607-w-north", "s607-w-west"],
  door: "s607-d1",
  window: "s607-w1",
  framing: ["s607-f-south", "s607-f-east", "s607-f-north", "s607-f-west"],
} as const;

const at = (xFt: number, yFt: number) => ({ x: Math.round(X0 + xFt * FT), y: Math.round(Y0 + yFt * FT) });

export function showcaseWallFraming(): readonly Command[] {
  const views = WALL_FRAMING_VIEWS;
  const ids = WALL_FRAMING_IDS;
  const show = { groupDisplay: { [WALL_FRAMING_GROUP]: "show" as const } };
  const [south, east, north, west] = ids.walls;
  const [fSouth, fEast, fNorth, fWest] = ids.framing;
  // Counter-clockwise round the room from its south-west corner, each wall with its framing set.
  const sides = [
    { wall: south, framing: fSouth, from: at(0, 0), to: at(16, 0) },
    { wall: east, framing: fEast, from: at(16, 0), to: at(16, 12) },
    { wall: north, framing: fNorth, from: at(16, 12), to: at(0, 12) },
    { wall: west, framing: fWest, from: at(0, 12), to: at(0, 0) },
  ];
  const walls: Command[] = sides.map((side) => ({
    type: "create_element", elementId: side.wall, levelId: "L1", kind: "wall",
    placement: { kind: "line", start: side.from, end: side.to }, size: { thicknessMm: 5.5 * IN, heightMm: HEIGHT },
  }));
  const settings = {
    [FRAMING_KEYS.studSize]: "2x6", [FRAMING_KEYS.studSpacing]: 16 * IN, [FRAMING_KEYS.topPlates]: 2,
    [FRAMING_KEYS.bearing]: "bearing", [FRAMING_KEYS.headerSize]: "2-2x10", [FRAMING_KEYS.jacksPerSide]: 1,
  };
  const overrides = openingOverrideValues({ [ids.window]: { headerSize: "2-2x12", jacksPerSide: 2 } });
  if (!overrides) throw new Error("S-607: the window override does not fit");
  const framing: Command[] = sides.map(({ wall, framing: elementId, from: a, to: b }) => {
    return {
      type: "create_element", elementId, levelId: "L1", kind: "component", category: WALL_FRAMING_CATEGORY, classId: WALL_FRAMING_CLASS,
      placement: { kind: "point", position: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, rotationDeg: (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI },
      size: { widthMm: Math.round(Math.hypot(b.x - a.x, b.y - a.y)), depthMm: Math.round(5.5 * IN) },
      values: {
        [FRAMING_KEYS.wall]: wall, ...settings,
        ...(wall === north ? Object.fromEntries(Object.entries(overrides).filter(([, v]) => v !== null)) : {}),
      },
    } as Command;
  });
  const box = { center: { ...at(8, 6), z: 4.5 * FT }, halfSize: { x: 10 * FT, y: 8 * FT, z: 5 * FT }, rotationDeg: 0 };
  return [
    ...walls,
    { type: "create_hosted", elementId: ids.door, kind: "opening", openingType: "door", hostId: south, s: Math.round(4 * FT), side: 1, mark: "D1", size: { widthMm: Math.round(3 * FT), heightMm: Math.round(82 * IN) } },
    { type: "create_hosted", elementId: ids.window, kind: "opening", openingType: "window", hostId: north, s: Math.round(8 * FT), side: 1, mark: "W1", size: { widthMm: Math.round(5 * FT), heightMm: Math.round(4 * FT) }, values: { [OPENING_SILL_KEY]: Math.round(36 * IN) } },
    ...framing,
    { type: "create_group", groupId: WALL_FRAMING_GROUP, name: "S-607 Wood Wall Framing", description: "Synthetic 2x6 walls, a door and a window, and their derived wood framing; shown only on S-607.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", groupId: WALL_FRAMING_GROUP, ids: [...ids.walls, ids.door, ids.window, ...ids.framing] },
    { type: "create_view", viewId: views.plan, name: "Wall Framing Plan", viewType: "floor_plan", crop: { min: at(-2, -2), max: at(18, 14) }, props: { ...show, discipline: "structure", level: "Level 1", scale: 24, detailLevel: "fine" } },
    {
      // The north wall from inside the room: its window, two-ply 2x12 header, doubled jacks, sill and cripples.
      type: "create_view", viewId: views.elevation, name: "North Wall Framing, from Inside", viewType: "section", crop: { min: { x: -1 * FT, y: -1 * FT }, max: { x: 18 * FT, y: 11 * FT } },
      props: { ...show, discipline: "structure", scale: 24, section: { start: at(17, 11), end: at(-1, 11), depthMm: 2 * FT, direction: -1, referencingViewId: views.plan } },
    },
    { type: "create_view", viewId: views.threeD, name: "Wall Framing, 3D", viewType: "three_d", crop: { min: at(-2, -2), max: at(18, 14) }, props: { ...show, discipline: "structure", scale: 48 } },
    { type: "set_3d_crop_box", viewId: views.threeD, box },
    {
      type: "create_view_template", viewTemplateId: WALL_FRAMING_TEMPLATE, name: "Struct — Framing 3D (Walls Hidden)",
      description: "Structural 3D view of framing alone: walls, doors and windows hidden, other trades halftone.",
      viewTypes: ["three_d"], locks: ["discipline", "category_overrides"], props: { discipline: "structure", hiddenCategories: ["walls", "doors_windows"] },
    },
    { type: "create_view", viewId: views.bare, name: "Wall Framing, 3D, Walls Hidden by Template", viewType: "three_d", crop: { min: at(-2, -2), max: at(18, 14) }, props: { ...show, scale: 48, viewTemplateId: WALL_FRAMING_TEMPLATE } },
    { type: "set_3d_crop_box", viewId: views.bare, box },
    { type: "create_sheet", sheetId: WALL_FRAMING_SHEET, number: "S-607", name: "WOOD WALL FRAMING", discipline: "structure", group: "Structural", sortOrder: 366 },
    { type: "place_viewport", viewportId: "vp-s607-plan", sheetId: WALL_FRAMING_SHEET, viewId: views.plan, center: { x: 150, y: 140 } },
    { type: "place_viewport", viewportId: "vp-s607-north", sheetId: WALL_FRAMING_SHEET, viewId: views.elevation, center: { x: 430, y: 140 } },
    { type: "place_viewport", viewportId: "vp-s607-3d", sheetId: WALL_FRAMING_SHEET, viewId: views.threeD, center: { x: 170, y: 380 } },
    { type: "place_viewport", viewportId: "vp-s607-3d-bare", sheetId: WALL_FRAMING_SHEET, viewId: views.bare, center: { x: 690, y: 140 } },
    {
      type: "create_text_note", itemId: "note-s607-basis", ownerId: WALL_FRAMING_SHEET, at: { x: 360, y: 330 }, width: 320, textSize: 2.6,
      paragraphs: [
        { runs: [{ text: "WOOD WALL FRAMING WORKED OUT FROM THE WALLS", bold: true }] },
        { runs: [{ text: "1. EACH WALL STORES ONLY THE ENGINEER'S SIZES: 2x6 STUDS AT 16 IN., TWO TOP PLATES, BEARING, 2-2x10 HEADERS, ONE JACK EACH SIDE. A SCRIPT SETS THEM WITH structural.frameWall." }] },
        { runs: [{ text: "2. STUDS, PLATES, KINGS, JACKS, HEADERS, SILL AND CRIPPLES ARE DERIVED FROM THE WALL ON EVERY READ: MOVE THE WINDOW AND ITS FRAMING MOVES. THEY ARE CHECKED AGAINST SERVICES, AND STORED ONLY WHEN SAVED AS PARTS (structural.saveWallFraming)." }] },
        { runs: [{ text: "3. AT EACH CORNER ONE WALL RUNS THROUGH WITH A CORNER STUD AND THE OTHER BUTTS INTO IT, ITS UPPER TOP PLATE LAPPING OVER. W1 HAS A 2-2x12 HEADER AND TWO JACKS EACH SIDE BY AN OPENING OVERRIDE." }] },
        { runs: [{ text: "4. NOTHING IS SIZED OR CHECKED FOR STRENGTH. HEADER GEOMETRY IS REPORTED AS struct.wood_beam INPUTS FOR THE ENGINEER TO COMPLETE." }] },
        { runs: [{ text: "5. THE 3D VIEW WITH NO WALLS FOLLOWS A VIEW TEMPLATE THAT HIDES THEM. OPENED LIVE, IT SHOWS THE SAME." }] },
        { runs: [{ text: "SYNTHETIC DEMONSTRATION VALUES ONLY." }] },
      ],
    },
  ];
}
