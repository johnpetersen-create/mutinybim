// SPDX-License-Identifier: Apache-2.0
import { commandSchema, OPENING_SILL_KEY, unitSystemOf, type Command, type ModelState } from "@permitzip/bim-kernel";
import {
  FRAMING_KEYS, headerGeometryOf, isRefused, ndsBasisOf, ndsCodeOfRecord, openingOverrideValues, SAMPLE_SAWN_VALUES, saveWoodDesignCommand, studGeometryOf, WALL_FRAMING_CATEGORY, WALL_FRAMING_CLASS,
  WOOD_DESIGN_SHEET_ID,
} from "@permitzip/bim-pack-structural";

/**
 * S-608: residential header and stud design from wall framing (2018 NDS ASD). A 16 ft 2x6
 * bearing wall with a 5 ft window, framed as on S-607. The window header was designed from the framing
 * (struct.wood_header_design: span, bearing and room from the framing; loads, CD, own weight, bracing, deflection limits
 * and design values from the engineer), the design saved beside the framing and its selected size applied as the
 * window's header override. The common studs are checked in compression (struct.wood_stud). Both calc sheets are on
 * the sheet and re-run from the stored inputs, so they say STALE if the wall changes. Sample design values; every
 * value is invented. Far from the campus and hidden elsewhere.
 */

const FT = 304.8;
const IN = 25.4;
// Beside S-607's room (x 760 m to 765 m), clear of it.
const X0 = 790_000;
const Y0 = 820_000;

export const WOOD_DESIGN_SHEET = "sheet-s608-wood-design";
export const WOOD_DESIGN_GROUP = "group-s608-wood-design";
export const WOOD_DESIGN_IDS = { wall: "s608-wall", window: "s608-w1", framing: "s608-framing", plan: "view-s608-plan", elevation: "view-s608-elevation" } as const;

const at = (xFt: number, yFt: number) => ({ x: Math.round(X0 + xFt * FT), y: Math.round(Y0 + yFt * FT) });

/** The engineer's header inputs: floor dead 15 psf and live 40 psf over 12 ft, plus 60 plf of wall above. */
export const S608_HEADER_LOADS = {
  plies: [2],
  value_sets: [SAMPLE_SAWN_VALUES],
  support: "simply_supported",
  dead_plf: 15 * 12 + 60,
  live_plf: 40 * 12,
  load_duration_factor: 1,
  self_weight: { density_pcf: 35 },
  compression_edge: "continuously_braced",
  live_deflection_limit: 360,
  total_deflection_limit: 240,
} as const;

/** The same floor and wall load on 16 in. of wall, per stud. */
export const S608_STUD_LOADS = {
  values: SAMPLE_SAWN_VALUES,
  ke: 1,
  weak_axis: "braced_by_sheathing",
  dead_lbf: Math.round((15 * 12 + 60) * (16 / 12)),
  live_lbf: Math.round(40 * 12 * (16 / 12)),
  load_duration_factor: 1,
  bending: "none",
  plate_values: "same_as_stud",
  bearing_clear_of_plate_end: true,
} as const;

/** The wall, its window and its framing set (a 2-2x12 header until the design is applied). */
export function showcaseWoodDesign(): readonly Command[] {
  const ids = WOOD_DESIGN_IDS;
  const a = at(0, 0), b = at(16, 0);
  return [
    { type: "create_element", elementId: ids.wall, levelId: "L1", kind: "wall", placement: { kind: "line", start: a, end: b }, size: { thicknessMm: 5.5 * IN, heightMm: 9 * FT } },
    { type: "create_hosted", elementId: ids.window, kind: "opening", openingType: "window", hostId: ids.wall, s: Math.round(8 * FT), side: 1, mark: "W1", size: { widthMm: Math.round(5 * FT), heightMm: Math.round(4 * FT) }, values: { [OPENING_SILL_KEY]: Math.round(36 * IN) } },
    {
      type: "create_element", elementId: ids.framing, levelId: "L1", kind: "component", category: WALL_FRAMING_CATEGORY, classId: WALL_FRAMING_CLASS,
      placement: { kind: "point", position: { x: (a.x + b.x) / 2, y: a.y }, rotationDeg: 0 }, size: { widthMm: Math.round(16 * FT), depthMm: Math.round(5.5 * IN) },
      values: {
        [FRAMING_KEYS.wall]: ids.wall, [FRAMING_KEYS.studSize]: "2x6", [FRAMING_KEYS.studSpacing]: 16 * IN, [FRAMING_KEYS.topPlates]: 2,
        [FRAMING_KEYS.bearing]: "bearing", [FRAMING_KEYS.headerSize]: "2-2x12", [FRAMING_KEYS.jacksPerSide]: 1,
      },
    } as Command,
  ];
}

/** The saved designs, the applied header size and the sheet. Run after `showcaseWoodDesign`: the design inputs take their geometry from the framing in `model`. */
export function showcaseWoodDesignSheet(model: ModelState): readonly Command[] {
  const ids = WOOD_DESIGN_IDS;
  const framing = model.elements[ids.framing];
  if (!framing) throw new Error("S-608: the framing set is missing");
  const header = headerGeometryOf(model.elements, framing, ids.window, unitSystemOf(model));
  if (isRefused(header)) throw new Error(`S-608: ${header.refused}`);
  const studs = studGeometryOf(model.elements, framing, unitSystemOf(model));
  if (isRefused(studs)) throw new Error(`S-608: ${studs.refused}`);
  // The Showcase's NDS 2018 Code of Record (the Data Hall code study's synthetic record): both designs run under it.
  const code = ndsCodeOfRecord(model.elements);
  if (!code.ok) throw new Error(`S-608: ${code.reason}`);
  const nds = ndsBasisOf(code.record);
  // The design selects 2-2x10 (bending governs at 0.68; 2-2x8 fails bending at 1.01). Applied as W1's header override.
  const applied = openingOverrideValues({ [ids.window]: { headerSize: "2-2x10" } });
  if (!applied) throw new Error("S-608: the header override does not fit");
  const show = { groupDisplay: { [WOOD_DESIGN_GROUP]: "show" as const } };
  const savedAt = "2026-12-23";
  return [
    // As a script sends them (structural.saveWoodDesign): the command runs each design again and keeps what it finds.
    commandSchema.parse(saveWoodDesignCommand({ framingId: ids.framing, openingId: ids.window, input: { ...S608_HEADER_LOADS, ...header.geometry, nds }, savedAt, revision: "A" })),
    commandSchema.parse(saveWoodDesignCommand({ framingId: ids.framing, openingId: null, input: { mark: "S608 studs", ...S608_STUD_LOADS, ...studs.geometry, nds }, savedAt, revision: "A" })),
    { type: "set_element_values", elementIds: [ids.framing], values: applied },
    { type: "create_group", groupId: WOOD_DESIGN_GROUP, name: "S-608 Wood Header and Stud Design", description: "A synthetic 2x6 bearing wall with a window, its framing and its saved header and stud designs; shown only on S-608.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", groupId: WOOD_DESIGN_GROUP, ids: [ids.wall, ids.window, ids.framing] },
    { type: "create_view", viewId: ids.plan, name: "Header Design Wall Plan", viewType: "floor_plan", crop: { min: at(-2, -3), max: at(18, 3) }, props: { ...show, discipline: "structure", level: "Level 1", scale: 24, detailLevel: "fine" } },
    {
      type: "create_view", viewId: ids.elevation, name: "Header Design Wall, Elevation", viewType: "section", crop: { min: { x: -1 * FT, y: -1 * FT }, max: { x: 17 * FT, y: 10 * FT } },
      props: { ...show, discipline: "structure", scale: 24, section: { start: at(-1, -2), end: at(17, -2), depthMm: 3 * FT, direction: 1, referencingViewId: ids.plan } },
    },
    { type: "create_sheet", sheetId: WOOD_DESIGN_SHEET, number: "S-608", name: "WOOD HEADER AND STUD DESIGN", discipline: "structure", group: "Structural", sortOrder: 367 },
    { type: "place_viewport", viewportId: "vp-s608-plan", sheetId: WOOD_DESIGN_SHEET, viewId: ids.plan, center: { x: 170, y: 90 } },
    { type: "place_viewport", viewportId: "vp-s608-elevation", sheetId: WOOD_DESIGN_SHEET, viewId: ids.elevation, center: { x: 170, y: 230 } },
    {
      type: "add_field_block", itemId: "calc-s608-header", sheetId: WOOD_DESIGN_SHEET, at: { x: 340, y: 24 }, textSize: 1.6,
      block: { template: "Header design (NDS 2018 ASD)", subjectId: ids.framing, title: "W1 HEADER DESIGN", calc: { template: WOOD_DESIGN_SHEET_ID, options: { opening: ids.window } } },
    },
    {
      type: "add_field_block", itemId: "calc-s608-studs", sheetId: WOOD_DESIGN_SHEET, at: { x: 340, y: 330 }, textSize: 1.6,
      block: { template: "Stud check (NDS 2018 ASD)", subjectId: ids.framing, title: "2x6 STUD CHECK", calc: { template: WOOD_DESIGN_SHEET_ID, options: {} } },
    },
    {
      type: "create_text_note", itemId: "note-s608-basis", ownerId: WOOD_DESIGN_SHEET, at: { x: 30, y: 330 }, width: 290, textSize: 2.3,
      paragraphs: [
        { runs: [{ text: "WOOD HEADER AND STUD DESIGN FROM THE FRAMING", bold: true }] },
        { runs: [{ text: "1. THE FRAMING GIVES THE HEADER'S CLEAR SPAN, BEARING ON THE JACKS, ROOM UNDER THE TOP PLATES AND WALL DEPTH, AND THE STUDS' SIZE AND LENGTH. THE ENGINEER GIVES LOADS, CD, OWN WEIGHT, BRACING, DEFLECTION LIMITS AND DESIGN VALUES WITH THEIR SOURCE. NOTHING IS ASSUMED." }] },
        { runs: [{ text: "2. HEADER: EVERY TWO-PLY SIZE IS CHECKED FOR BENDING, SHEAR, BEARING AND DEFLECTION (NDS 2018 3.3 TO 3.5, 3.10), SHALLOWEST FIRST. 2-2x10 IS SELECTED; 2-2x6 AND 2-2x8 FAIL BENDING. THE SIZE WAS APPLIED TO THE FRAMING BY AN EXPLICIT ACTION (structural.applyHeaderDesign)." }] },
        { runs: [{ text: "3. STUDS: AXIAL COMPRESSION WITH COLUMN STABILITY, le/d AND PLATE BEARING (NDS 2018 3.6, 3.7, 3.10). BENDING WITH AXIAL LOAD (3.9) IS NOT CHECKED AND IS REFUSED, NOT IGNORED." }] },
        { runs: [{ text: "4. THE DESIGNS ARE STORED BESIDE THE FRAMING AND RE-RUN ON EVERY READ; CHANGE THE WALL OR THE WINDOW AND THEY ARE REPORTED STALE." }] },
        { runs: [{ text: "SAMPLE DESIGN VALUES, NOT A REAL SPECIES OR GRADE. SYNTHETIC LOADS. NOT FOR CONSTRUCTION." }] },
      ],
    },
  ];
}
