// SPDX-License-Identifier: Apache-2.0
import { commandSchema, type Command, type ModelState } from "@permitzip/bim-kernel";
import {
  ndsBasisOf, ndsCodeOfRecord, isRefused, ROOF_FRAMING_CATEGORY, ROOF_FRAMING_CLASS, ROOF_FRAMING_SHEET_ID, roofMemberGeometryOf, roofSettingValues, SAMPLE_SAWN_VALUES, saveWoodDesignCommand,
  WOOD_DESIGN_SHEET_ID, GRAVITY_TRANSFER_CATEGORY, GRAVITY_TRANSFER_CLASS, GRAVITY_TRANSFER_SHEET_ID, transferSettingValues,
} from "@permitzip/bim-pack-structural";

/**
 * S-610: wood roof framing worked out from a gable roof (structural.frameRoof in a script). A 30 ft x 24 ft gable at
 * 6/12 with 12 in. eaves over a south eave beam and a north wall at 8 ft, with 2x8 rafters at 16 in. bearing with a
 * 2 in. heel and hanging on a 3-2x12 ridge beam carried by four 6x6 posts. The framing set stores only the engineer's
 * stated stock, spacing, supports, ridge and posts; the rafters, the ridge beam's pieces, the posts and the blocking
 * over the walls are derived from the roof's two planes on every read. A common rafter and a piece of the ridge beam
 * are designed with struct.wood_roof_member under the Showcase's NDS 2018 Code of Record. Plan, a section across the
 * ridge, 3D, the schedule and cut list, two calc sheets. Sample design values; every value is invented. Far from the
 * campus, beside S-609.
 */

const FT = 304.8;
const IN = 25.4;
// Beside S-609's floor (x 820 m to 825 m), clear of it.
const X0 = 850_000;
const Y0 = 820_000;
/** 2x8 at 6/12: its plumb depth is 7.25 x sqrt(1.25) in. The walls' outer face is 12 in. in from the eave edge (6 in. higher there). */
const WALL_H_IN = 96;
const BASE_IN = WALL_H_IN + 7.25 * Math.sqrt(1.25) - 2 - 6;

export const ROOF_FRAMING_SHEET = "sheet-s610-roof-framing";
export const ROOF_FRAMING_GROUP = "group-s610-roof-framing";
export const ROOF_FRAMING_IDS = {
  roof: "s610-roof",
  walls: ["s610-w-south", "s610-w-north"],
  beam: "s610-eave-beam",
  posts: ["s610-eave-west", "s610-eave-east"],
  strip: "s610-eave-footing",
  ridgeStrip: "s610-ridge-strip",
  northStrip: "s610-north-strip",
  transfer: "s610-transfer",
  framing: "s610-roof-framing",
  plan: "view-s610-plan",
  section: "view-s610-section",
  threeD: "view-s610-3d",
} as const;
/** The members whose design is on the sheet. */
export const S610_RAFTER = "R5-f0";
export const S610_RIDGE = "RB1-1p1";

const at = (xIn: number, yIn: number) => ({ x: Math.round(X0 + xIn * IN), y: Math.round(Y0 + yIn * IN) });

/** The engineer's rafter inputs: 12 psf dead and 20 psf roof live on plan, at 16 in. */
export const S610_RAFTER_LOADS = {
  load_basis: "horizontal",
  load_source: "Synthetic: 12 psf dead and 20 psf roof live on plan at scheduled rafter spacing",
  material: "sawn_lumber",
  dead_plf: 16,
  live_plf: 26.67,
  fb_psi: SAMPLE_SAWN_VALUES.fb_psi, fv_psi: SAMPLE_SAWN_VALUES.fv_psi, fc_perp_psi: SAMPLE_SAWN_VALUES.fc_perp_psi, e_psi: SAMPLE_SAWN_VALUES.e_psi, emin_psi: SAMPLE_SAWN_VALUES.emin_psi,
  design_value_source: "SAMPLE numbers for the worked example, not a real species or grade",
  size_factor: 1.2,
  repetitive_member: true,
  compression_edge: "continuously_braced",
  live_deflection_limit: 240,
  total_deflection_limit: 180,
} as const;
/**
 * The whole three-ply ridge beam: half of each side's 12 ft run of roof, 12 psf dead and 20 psf roof live on plan:
 * 12 ft x 12 psf = 144 plf dead, 12 ft x 20 psf = 240 plf live. The design is of all three plies, whichever ply is
 * named. The beam is level, so the basis does not change the load. It sits on posts with its own seat.
 */
export const S610_RIDGE_LOADS = {
  ...S610_RAFTER_LOADS,
  load_source: "Synthetic: half each roof run at 12 psf dead and 20 psf roof live on plan, shared by three plies",
  dead_plf: 144,
  live_plf: 240,
  size_factor: 1.0,
  repetitive_member: false,
} as const;

/** The roof, its walls and its framing set. */
export function showcaseRoofFraming(): readonly Command[] {
  const ids = ROOF_FRAMING_IDS;
  const [south, north] = ids.walls;
  const encoded = roofSettingValues({
    roofId: ids.roof, rafterSize: "2x8", spacingMm: 16 * IN, supports: [ids.beam, north],
    ridge: "beam", ridgeSize: "3-2x12", ridgePosts: { postsMm: [2.75 * IN, 120 * IN, 240 * IN, (360 - 2.75) * IN], postSize: "6x6", postBaseZMm: 0 },
    blockingAtSupports: true,
  });
  if ("refused" in encoded) throw new Error(`S-610: ${encoded.refused}`);
  const transfer = transferSettingValues({
    framing: [ids.framing],
    floorLoads: {},
    roofLoads: {
      dead: { psf: 12, source: "Synthetic roof dead load on plan, matching the rafter and ridge" },
      roof_live: { psf: 20, source: "Synthetic roof live load on plan, matching the rafter and ridge" },
    },
  });
  if ("refused" in transfer) throw new Error(`S-610: ${transfer.refused}`);
  const wall = (elementId: string, yIn: number, heightIn = WALL_H_IN): Command => ({
    type: "create_element", elementId, levelId: "L1", kind: "wall",
    placement: { kind: "line", start: at(elementId === south ? 5.5 : 0, yIn), end: at(elementId === south ? 354.5 : 360, yIn) },
    size: { thicknessMm: 5.5 * IN, heightMm: heightIn * IN },
  });
  return [
    // The eave beam bears on timber posts at the ends of the lowered wall. All three sit on one strip.
    {
      type: "create_element", elementId: ids.strip, levelId: "L1", kind: "component", category: "footing", classId: "struct.footing_pad",
      placement: { kind: "point", position: at(180, 2.75) }, size: { widthMm: 384 * IN, depthMm: 24 * IN },
      values: { mark: "S610-F1", "struct.footing_thickness_mm": 10 * IN },
    },
    ...([[ids.ridgeStrip, 144], [ids.northStrip, 285.25]] as const).map(([elementId, y], i): Command => ({
      type: "create_element", elementId, levelId: "L1", kind: "component", category: "footing", classId: "struct.footing_pad",
      placement: { kind: "point", position: at(180, y) }, size: { widthMm: 384 * IN, depthMm: 24 * IN },
      values: { mark: `S610-F${i + 2}`, "struct.footing_thickness_mm": 10 * IN },
    })),
    ...ids.posts.map((elementId, i): Command => ({
      type: "create_element", elementId, levelId: "L1", kind: "column", material: "timber",
      placement: { kind: "point", position: at(i === 0 ? 2.75 : 357.25, 2.75) },
      size: { widthMm: 5.5 * IN, depthMm: 5.5 * IN, heightMm: (WALL_H_IN - 9.25) * IN },
    })),
    wall(south, 2.75, WALL_H_IN - 9.25),
    {
      type: "create_element", elementId: ids.beam, levelId: "L1", kind: "beam", material: "architecture.wood",
      placement: { kind: "line", start: at(0, 2.75), end: at(360, 2.75) }, baseOffsetMm: WALL_H_IN * IN,
      size: { widthMm: 5.5 * IN, depthMm: 9.25 * IN },
    },
    wall(north, 288 - 2.75),
    {
      type: "create_element", elementId: ids.roof, kind: "architecture.roof", levelId: "L1",
      placement: { kind: "area", outline: [at(0, -12), at(360, -12), at(360, 300), at(0, 300)] },
      size: { thicknessMm: Math.round(IN) },
      values: { "architecture.roof_form": "gable", "architecture.slope_direction_deg": 90, "architecture.slope_rise": 0.5, "architecture.base_offset_mm": Math.round(BASE_IN * IN * 10) / 10, mark: "S610 ROOF" },
    } as Command,
    {
      type: "create_element", elementId: ids.framing, levelId: "L1", kind: "component", category: ROOF_FRAMING_CATEGORY, classId: ROOF_FRAMING_CLASS,
      placement: { kind: "point", position: at(180, 144), rotationDeg: 0 }, size: { widthMm: Math.round(30 * FT), depthMm: Math.round(26 * FT) },
      values: Object.fromEntries(Object.entries(encoded.values).filter(([, v]) => v !== null)),
    } as Command,
    commandSchema.parse({
      type: "create_element", elementId: ids.transfer, levelId: "L1", kind: "component",
      category: GRAVITY_TRANSFER_CATEGORY, classId: GRAVITY_TRANSFER_CLASS,
      placement: { kind: "point", position: at(180, -30) }, size: { widthMm: FT, depthMm: FT },
      values: Object.fromEntries(Object.entries(transfer.values).filter(([, v]) => v !== null)),
    }),
  ];
}

/** The saved designs, the views and the sheet. Run after `showcaseRoofFraming`: the designs take their geometry from the framing in `model`. */
export function showcaseRoofFramingSheet(model: ModelState): readonly Command[] {
  const ids = ROOF_FRAMING_IDS;
  const framing = model.elements[ids.framing];
  if (!framing) throw new Error("S-610: the roof framing set is missing");
  const code = ndsCodeOfRecord(model.elements);
  if (!code.ok) throw new Error(`S-610: ${code.reason}`);
  const nds = ndsBasisOf(code.record);
  const design = (memberKey: string, loads: Record<string, unknown>): Command => {
    const g = roofMemberGeometryOf(model.elements, framing, memberKey, loads.bearing_seat_in);
    if (isRefused(g)) throw new Error(`S-610: ${g.refused}`);
    if (g.bearingNeeded) throw new Error(`S-610: ${g.bearingNeeded}`);
    return commandSchema.parse(saveWoodDesignCommand({ framingId: ids.framing, openingId: null, memberKey, roof: true, input: { ...loads, ...g.geometry, nds }, savedAt: "2026-12-23", revision: "A" }));
  };
  const show = { groupDisplay: { [ROOF_FRAMING_GROUP]: "show" as const } };
  return [
    // The rafter hangs on the ridge beam: a SAMPLE 2 in. hanger seat.
    design(S610_RAFTER, { ...S610_RAFTER_LOADS, bearing_seat_in: 2 }),
    design(S610_RIDGE, S610_RIDGE_LOADS),
    { type: "create_group", groupId: ROOF_FRAMING_GROUP, name: "S-610 Wood Roof Framing", description: "A synthetic gable roof, its eave beam and walls and its derived wood roof framing; shown only on S-610.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", groupId: ROOF_FRAMING_GROUP, ids: [ids.roof, ...ids.walls, ids.beam, ...ids.posts, ids.strip, ids.ridgeStrip, ids.northStrip, ids.framing, ids.transfer] },
    { type: "create_view", viewId: ids.plan, name: "Roof Framing Plan", viewType: "floor_plan", crop: { min: at(-24, -36), max: at(384, 324) }, props: { ...show, discipline: "structure", level: "Level 1", scale: 48, detailLevel: "fine" } },
    {
      // Across the ridge between two rafters' lines: the rafters' seats on the beam and wall, the ridge beam and its middle post.
      type: "create_view", viewId: ids.section, name: "Roof Framing, Section across the Ridge", viewType: "section", crop: { min: { x: -2 * FT, y: -1 * FT }, max: { x: 26 * FT, y: 16 * FT } },
      props: { ...show, discipline: "structure", scale: 48, section: { start: at(184, -24), end: at(184, 312), depthMm: 3 * FT, direction: 1, referencingViewId: ids.plan } },
    },
    { type: "create_view", viewId: ids.threeD, name: "Roof Framing, 3D", viewType: "three_d", crop: { min: at(-24, -36), max: at(384, 324) }, props: { ...show, discipline: "structure", scale: 96 } },
    { type: "set_3d_crop_box", viewId: ids.threeD, box: { center: { ...at(180, 144), z: 8 * FT }, halfSize: { x: 17 * FT, y: 14 * FT, z: 9 * FT }, rotationDeg: 0 } },
    { type: "create_sheet", sheetId: ROOF_FRAMING_SHEET, number: "S-610", name: "WOOD ROOF FRAMING", discipline: "structure", group: "Structural", sortOrder: 367.75 },
    { type: "place_viewport", viewportId: "vp-s610-plan", sheetId: ROOF_FRAMING_SHEET, viewId: ids.plan, center: { x: 150, y: 120 } },
    { type: "place_viewport", viewportId: "vp-s610-section", sheetId: ROOF_FRAMING_SHEET, viewId: ids.section, center: { x: 150, y: 330 } },
    { type: "place_viewport", viewportId: "vp-s610-3d", sheetId: ROOF_FRAMING_SHEET, viewId: ids.threeD, center: { x: 440, y: 480 } },
    {
      type: "add_field_block", itemId: "calc-s610-schedule", sheetId: ROOF_FRAMING_SHEET, at: { x: 330, y: 24 }, textSize: 1.6,
      block: { template: "Roof framing schedule", subjectId: ids.framing, title: "ROOF FRAMING SCHEDULE AND CUT LIST (LAYOUT, NOT A DESIGN)", calc: { template: ROOF_FRAMING_SHEET_ID, options: {} } },
    },
    {
      type: "add_field_block", itemId: "calc-s610-rafter", sheetId: ROOF_FRAMING_SHEET, at: { x: 560, y: 24 }, textSize: 1.6,
      block: { template: "Rafter check (NDS 2018 ASD)", subjectId: ids.framing, title: "R5 2x8 RAFTER CHECK", calc: { template: WOOD_DESIGN_SHEET_ID, options: { member: S610_RAFTER } } },
    },
    {
      type: "add_field_block", itemId: "calc-s610-ridge", sheetId: ROOF_FRAMING_SHEET, at: { x: 560, y: 260 }, textSize: 1.6,
      block: { template: "Ridge beam check (NDS 2018 ASD)", subjectId: ids.framing, title: "RIDGE BEAM CHECK", calc: { template: WOOD_DESIGN_SHEET_ID, options: { member: S610_RIDGE } } },
    },
    {
      type: "add_field_block", itemId: "calc-s610-transfer", sheetId: ROOF_FRAMING_SHEET, at: { x: 330, y: 184 }, textSize: 1.5,
      block: { template: "Gravity load path schedule", subjectId: ids.transfer, title: "ROOF REACTIONS AT POSTS AND FOOTINGS", calc: { template: GRAVITY_TRANSFER_SHEET_ID, options: { memberRows: 0 } } },
    },
    {
      type: "create_text_note", itemId: "note-s610-basis", ownerId: ROOF_FRAMING_SHEET, at: { x: 30, y: 450 }, width: 290, textSize: 2.3,
      paragraphs: [
        { runs: [{ text: "WOOD ROOF FRAMING WORKED OUT FROM THE ROOF", bold: true }] },
        { runs: [{ text: "1. THE FRAMING SET STORES ONLY THE ENGINEER'S INPUTS: 2x8 RAFTERS AT SCHEDULED SPACING, THE SOUTH EAVE BEAM AND NORTH WALL, A 3-2x12 RIDGE BEAM ON 6x6 POSTS AT BOTH GABLES AND TWO BETWEEN, BLOCKING OVER SUPPORTS. NOTHING IS INFERRED." }] },
        { runs: [{ text: "2. RAFTERS, THEIR SEATS AND HEELS, THE RIDGE BEAM'S PIECES AND THE POSTS ARE DERIVED FROM THE ROOF'S PLANES ON EVERY READ. HIPS AND JACKS ARE FRAMED ON HIP ROOFS; A SHED OR FLAT ROOF'S HOLES GET HEADERS, TRIMMERS AND TAILS. A RAFTER END OVER NO SUPPORT, A SUPPORT THAT LEAVES NO SEAT, A VALLEY OR A NON-CONVEX ROOF IS REPORTED, NEVER GUESSED." }] },
        { runs: [{ text: "3. THE FRAMING IS CHECKED FOR CLASHES WITH STRUCTURE, WALLS AND SERVICES, NOT WITH ITS OWN ROOF, SUPPORTS OR PARTS. CLASHES ARE REPORTED; NOTHING IS CUT OR MOVED." }] },
        { runs: [{ text: "4. R5 AND THE WHOLE THREE-PLY RIDGE BEAM ARE CHECKED WITH struct.wood_roof_member UNDER THE PROJECT'S NDS 2018 CODE OF RECORD: THE MEMBER AS A BEAM ALONG ITS SLOPE, SPAN, SLOPE AND SEAT FROM THE FRAMING, LOADS ON PLAN AND VALUES AS STATED. AXIAL FORCE, RAFTERS ON A RIDGE BOARD, HIPS, JACKS AND TRUSSES ARE NOT DESIGNED; TRUSSES ARE CHECKED FOR FIT ONLY." }] },
        { runs: [{ text: "5. FOR A 6/12 PITCH, THE SLOPE FACTOR IS √(1 + (6/12)²) ≈ 1.118." }] },
        { runs: [{ text: "SAMPLE DESIGN VALUES, NOT A REAL SPECIES OR GRADE. SYNTHETIC LOADS. NOT FOR CONSTRUCTION." }] },
      ],
    },
  ];
}
