// SPDX-License-Identifier: Apache-2.0
import { commandSchema, type Command, type ModelState } from "@permitzip/bim-kernel";
import {
  FLOOR_FRAMING_CATEGORY, FLOOR_FRAMING_CLASS, FLOOR_FRAMING_SHEET_ID, floorMemberGeometryOf, floorSettingValues, isRefused, ndsBasisOf, ndsCodeOfRecord, SAMPLE_SAWN_VALUES, saveWoodDesignCommand,
  WOOD_DESIGN_SHEET_ID,
} from "@permitzip/bim-pack-structural";

/**
 * S-609: wood floor framing worked out from a Level 2 floor (structural.frameFloor in a script). A 16 ft x 12 ft deck
 * with a 4 ft x 3 ft stair hole, bearing on two 2x6 walls on Level 1 and a 3-2x10 girder on two 4x4 posts and
 * a lowered wall at its north end. The framing set stores only the engineer's stated stock, spacing, direction, supports, girder and plies;
 * rims, bands, joists, the hole's doubled headers and trimmers, the tail joists, the girder plies, the posts and the
 * blocking over the girder are derived on every read. A joist and the hole's header are designed with
 * struct.wood_floor_member under the Showcase's NDS 2018 Code of Record. Plan, a section through the hole, 3D, the
 * schedule and cut list, two calc sheets. Sample design values; every value is invented. Far from the campus.
 */

const FT = 304.8;
const IN = 25.4;
// Beside S-608's wall (x 790 m to 795 m), clear of it.
const X0 = 820_000;
const Y0 = 820_000;
/** Level 2 is 12 ft up; the 3/4 in. deck sits on 2x10s, so the joists' underside is 10 in. below the level. */
const LEVEL2 = 12 * FT;
/** A 2x10's actual depth: the bearing walls stop this far under the deck. */
const JOIST_DEPTH = 9.25 * IN;

export const FLOOR_FRAMING_SHEET = "sheet-s609-floor-framing";
export const FLOOR_FRAMING_GROUP = "group-s609-floor-framing";
export const FLOOR_FRAMING_IDS = {
  floor: "s609-floor",
  walls: ["s609-w-west", "s609-w-east", "s609-w-north"],
  framing: "s609-floor-framing",
  plan: "view-s609-plan",
  section: "view-s609-section",
  threeD: "view-s609-3d",
} as const;
/** The members whose design is on the sheet. */
export const S609_JOIST = "J1:s609-w-west>G1";
export const S609_HEADER = "hole1-header-a1";

const at = (xFt: number, yFt: number) => ({ x: Math.round(X0 + xFt * FT), y: Math.round(Y0 + yFt * FT) });

/** The engineer's joist inputs: 10 psf dead and 40 psf live on 16 in. of floor. */
export const S609_JOIST_LOADS = {
  load_source: "Synthetic: 10 psf dead, 40 psf live, 16 in. tributary width",
  material: "sawn_lumber",
  dead_plf: 13.33,
  live_plf: 53.33,
  fb_psi: SAMPLE_SAWN_VALUES.fb_psi, fv_psi: SAMPLE_SAWN_VALUES.fv_psi, fc_perp_psi: SAMPLE_SAWN_VALUES.fc_perp_psi, e_psi: SAMPLE_SAWN_VALUES.e_psi, emin_psi: SAMPLE_SAWN_VALUES.emin_psi,
  design_value_source: "SAMPLE numbers for the worked example, not a real species or grade",
  size_factor: 1.1,
  repetitive_member: true,
  compression_edge: "continuously_braced",
  live_deflection_limit: 360,
  total_deflection_limit: 240,
} as const;
/** The header carries the tail joists: half their 2.1 ft span on each side of the hole, at 50 psf. Hung in hangers. */
export const S609_HEADER_LOADS = {
  ...S609_JOIST_LOADS,
  load_source: "Synthetic: tail joists either side, 10 psf dead and 40 psf live over half of 2.1 ft, on the two-ply header",
  dead_plf: 10.5,
  live_plf: 42,
  repetitive_member: false,
  bearing_length_in: 1.5,
} as const;

/** The floor, its walls and its framing set. */
export function showcaseFloorFraming(): readonly Command[] {
  const ids = FLOOR_FRAMING_IDS;
  const [west, east, north] = ids.walls;
  const encoded = floorSettingValues({
    floorId: ids.floor, joistSize: "2x10", spacingMm: 16 * IN, directionDeg: 0, supports: [west, east, north],
    girders: [{ id: "G1", x: at(8, 6).x, y: at(8, 6).y, size: "3-2x10", postsMm: [0, 6 * FT], postSize: "4x4", postBaseMm: -(LEVEL2 - 0.75 * IN) }],
    headerPlies: 2, trimmerPlies: 2, blockingAtSupports: true,
  });
  if ("refused" in encoded) throw new Error(`S-609: ${encoded.refused}`);
  const wall = (elementId: string, xIn: number): Command => ({
    type: "create_element", elementId, levelId: "L1", kind: "wall",
    placement: { kind: "line", start: { x: Math.round(X0 + xIn * IN), y: at(0, 0).y }, end: { x: Math.round(X0 + xIn * IN), y: at(0, 12).y } },
    // The top follows the deck, one 2x10 under its underside: the joists fill that space, so it is not a head left short.
    topSurface: { to: "structure", elementId: ids.floor, offsetMm: -JOIST_DEPTH },
    size: { thicknessMm: 5.5 * IN },
  });
  return [
    {
      type: "create_element", elementId: ids.floor, levelId: "L2", kind: "slab",
      placement: { kind: "area", outline: [at(0, 0), at(16, 0), at(16, 12), at(0, 12)], holes: [[at(10, 4), at(10, 7), at(14, 7), at(14, 4)]] },
      size: { thicknessMm: 0.75 * IN }, values: { mark: "S609 DECK" },
    } as Command,
    wall(west, 2.75),
    wall(east, 192 - 2.75),
    {
      // Eight inches of wall directly below the north end of the dropped girder.
      type: "create_element", elementId: north, levelId: "L1", kind: "wall",
      placement: { kind: "line", start: at(6, 12 - 4 / 12), end: at(10, 12 - 4 / 12) },
      topSurface: { to: "structure", elementId: ids.floor, offsetMm: -2 * JOIST_DEPTH },
      size: { thicknessMm: 8 * IN },
    },
    {
      type: "create_element", elementId: ids.framing, levelId: "L2", kind: "component", category: FLOOR_FRAMING_CATEGORY, classId: FLOOR_FRAMING_CLASS,
      placement: { kind: "point", position: at(8, 6), rotationDeg: 0 }, size: { widthMm: Math.round(16 * FT), depthMm: Math.round(12 * FT) },
      values: Object.fromEntries(Object.entries(encoded.values).filter(([, v]) => v !== null)),
    } as Command,
  ];
}

/** The saved designs, the views and the sheet. Run after `showcaseFloorFraming`: the designs take their geometry from the framing in `model`. */
export function showcaseFloorFramingSheet(model: ModelState): readonly Command[] {
  const ids = FLOOR_FRAMING_IDS;
  const framing = model.elements[ids.framing];
  if (!framing) throw new Error("S-609: the floor framing set is missing");
  const code = ndsCodeOfRecord(model.elements);
  if (!code.ok) throw new Error(`S-609: ${code.reason}`);
  const nds = ndsBasisOf(code.record);
  const design = (memberKey: string, loads: Record<string, unknown>): Command => {
    const g = floorMemberGeometryOf(model.elements, framing, memberKey, loads.bearing_length_in);
    if (isRefused(g)) throw new Error(`S-609: ${g.refused}`);
    if (g.bearingNeeded) throw new Error(`S-609: ${g.bearingNeeded}`);
    return commandSchema.parse(saveWoodDesignCommand({ framingId: ids.framing, openingId: null, memberKey, input: { ...loads, ...g.geometry, nds }, savedAt: "2026-12-23", revision: "A" }));
  };
  const show = { groupDisplay: { [FLOOR_FRAMING_GROUP]: "show" as const } };
  return [
    design(S609_JOIST, S609_JOIST_LOADS),
    design(S609_HEADER, S609_HEADER_LOADS),
    { type: "create_group", groupId: FLOOR_FRAMING_GROUP, name: "S-609 Wood Floor Framing", description: "A synthetic Level 2 deck with a stair hole, its bearing walls and its derived wood floor framing; shown only on S-609.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", groupId: FLOOR_FRAMING_GROUP, ids: [ids.floor, ...ids.walls, ids.framing] },
    { type: "create_view", viewId: ids.plan, name: "Floor Framing Plan", viewType: "floor_plan", crop: { min: at(-2, -2), max: at(18, 14) }, props: { ...show, discipline: "structure", level: "Level 2", scale: 24, detailLevel: "fine" } },
    {
      // Across the joists through the hole: the tail joists, the doubled trimmers and the girder on its posts.
      type: "create_view", viewId: ids.section, name: "Floor Framing, Section at the Stair Hole", viewType: "section", crop: { min: { x: -1 * FT, y: -1 * FT }, max: { x: 14 * FT, y: 13 * FT } },
      props: { ...show, discipline: "structure", scale: 24, section: { start: at(12, -1), end: at(12, 13), depthMm: 6 * FT, direction: 1, referencingViewId: ids.plan } },
    },
    { type: "create_view", viewId: ids.threeD, name: "Floor Framing, 3D", viewType: "three_d", crop: { min: at(-2, -2), max: at(18, 14) }, props: { ...show, discipline: "structure", scale: 48 } },
    { type: "set_3d_crop_box", viewId: ids.threeD, box: { center: { ...at(8, 6), z: 6 * FT }, halfSize: { x: 10 * FT, y: 8 * FT, z: 7 * FT }, rotationDeg: 0 } },
    { type: "create_sheet", sheetId: FLOOR_FRAMING_SHEET, number: "S-609", name: "WOOD FLOOR FRAMING", discipline: "structure", group: "Structural", sortOrder: 367.5 },
    { type: "place_viewport", viewportId: "vp-s609-plan", sheetId: FLOOR_FRAMING_SHEET, viewId: ids.plan, center: { x: 150, y: 120 } },
    { type: "place_viewport", viewportId: "vp-s609-section", sheetId: FLOOR_FRAMING_SHEET, viewId: ids.section, center: { x: 150, y: 345 } },
    { type: "place_viewport", viewportId: "vp-s609-3d", sheetId: FLOOR_FRAMING_SHEET, viewId: ids.threeD, center: { x: 440, y: 470 } },
    {
      type: "add_field_block", itemId: "calc-s609-schedule", sheetId: FLOOR_FRAMING_SHEET, at: { x: 330, y: 24 }, textSize: 1.6,
      block: { template: "Floor framing schedule", subjectId: ids.framing, title: "FLOOR FRAMING SCHEDULE AND CUT LIST (LAYOUT, NOT A DESIGN)", calc: { template: FLOOR_FRAMING_SHEET_ID, options: {} } },
    },
    {
      type: "add_field_block", itemId: "calc-s609-joist", sheetId: FLOOR_FRAMING_SHEET, at: { x: 560, y: 24 }, textSize: 1.6,
      block: { template: "Floor joist check (NDS 2018 ASD)", subjectId: ids.framing, title: "J1 2x10 JOIST CHECK", calc: { template: WOOD_DESIGN_SHEET_ID, options: { member: S609_JOIST } } },
    },
    {
      type: "add_field_block", itemId: "calc-s609-header", sheetId: FLOOR_FRAMING_SHEET, at: { x: 560, y: 260 }, textSize: 1.6,
      block: { template: "Stair hole header check (NDS 2018 ASD)", subjectId: ids.framing, title: "STAIR HOLE HEADER PLY CHECK", calc: { template: WOOD_DESIGN_SHEET_ID, options: { member: S609_HEADER } } },
    },
    {
      type: "create_text_note", itemId: "note-s609-basis", ownerId: FLOOR_FRAMING_SHEET, at: { x: 30, y: 450 }, width: 290, textSize: 2.3,
      paragraphs: [
        { runs: [{ text: "WOOD FLOOR FRAMING WORKED OUT FROM THE FLOOR", bold: true }] },
        { runs: [{ text: "1. THE FRAMING SET STORES ONLY THE ENGINEER'S INPUTS: 2x10 JOISTS AT 16 IN. RUNNING EAST-WEST, THE TWO WALLS THEY BEAR ON, A 3-2x10 GIRDER ON 4x4 POSTS AT 0 AND 6 FT AND AN 8 IN. WALL AT ITS NORTH END, DOUBLE HEADERS AND TRIMMERS AT HOLES, BLOCKING OVER SUPPORTS. NOTHING IS INFERRED." }] },
        { runs: [{ text: "2. RIMS, BANDS, JOISTS, HEADERS, TRIMMERS, TAIL JOISTS, GIRDER PLIES, POSTS AND BLOCKING ARE DERIVED ON EVERY READ: MOVE THE HOLE AND ITS FRAMING MOVES, EVERY OTHER MEMBER KEEPS ITS ID. A JOIST END OVER NO SUPPORT, A CURVED EDGE OR A SLOPED FLOOR IS REPORTED, NEVER GUESSED." }] },
        { runs: [{ text: "3. THE FRAMING IS CHECKED FOR CLASHES WITH STRUCTURE, WALLS AND SERVICES, NOT WITH ITS OWN DECK, SUPPORTS OR PARTS. CLASHES ARE REPORTED; NOTHING IS CUT OR MOVED." }] },
        { runs: [{ text: "4. J1 AND ONE PLY OF THE HOLE'S HEADER ARE CHECKED WITH struct.wood_floor_member UNDER THE PROJECT'S NDS 2018 CODE OF RECORD: SPAN AND BEARING FROM THE FRAMING, LOADS AND VALUES AS STATED. THE HEADER HANGS IN HANGERS: ITS 1.5 IN. SEAT IS STATED, AND THE HANGERS ARE NOT DESIGNED. ENGINEERED JOISTS ARE DRAWN BUT NEVER DESIGNED HERE." }] },
        { runs: [{ text: "SAMPLE DESIGN VALUES, NOT A REAL SPECIES OR GRADE. SYNTHETIC LOADS. NOT FOR CONSTRUCTION." }] },
      ],
    },
  ];
}
