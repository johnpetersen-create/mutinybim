// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";
import { LATERAL_SHEET_ID, LATERAL_SYSTEM_CATEGORY, LATERAL_SYSTEM_CLASS, lateralSettingValues } from "@permitzip/bim-pack-structural";

/**
 * S-612: the lateral load path of a two-story wood house (structural.lateralSystem in a script): shear walls, the
 * second floor and roof diaphragms, chords, hold-downs and footing reactions. A 30 ft x 24 ft house on 2x6 walls and
 * 24 in. strip footings. The lower south wall has a door and a window with a 1 ft 6 in. pier between them, too narrow
 * to count; the upper south wall has a window and stops 3 ft short of the east corner over a porch, the upper east
 * wall stepping in with it. Four engineer-defined lines a storey, one shear wall type. The system stores only the
 * lines, their walls and types, the story forces and the allowables, each with its source; segments, line forces,
 * collectors, chords, overturning, hold-downs and footing reactions are worked out from the model on every read.
 * Real findings: three upper chords land mid-wall below (a post and a tie each), the narrow pier is not counted.
 * Synthetic forces and capacities under the Showcase's ASCE 7 Code of Record. Far from the
 * campus, beside S-611.
 */

const FT = 304.8;
const IN = 25.4;
// Beside S-611's house (x 880 m to 887 m), clear of it.
const X0 = 900_000;
const Y0 = 820_000;
const W = 360;
const D = 288;
const T = 2.75;
const L2_WALL_IN = 96;

export const LATERAL_SHOWCASE_SHEET = "sheet-s612-lateral";
export const LATERAL_SHOWCASE_GROUP = "group-s612-lateral";
export const LATERAL_SHOWCASE_IDS = {
  floor: "s612-floor",
  roof: "s612-roof",
  lowerWalls: ["s612-w1-south", "s612-w1-north", "s612-w1-west", "s612-w1-east"],
  upperWalls: ["s612-w2-south", "s612-w2-north", "s612-w2-west", "s612-w2-east"],
  openings: ["s612-door", "s612-window-1", "s612-window-2"],
  footings: ["s612-f1", "s612-f2", "s612-f3", "s612-f4"],
  system: "s612-lateral",
  planL1: "view-s612-plan-l1",
  threeD: "view-s612-3d",
} as const;

const at = (xIn: number, yIn: number) => ({ x: Math.round(X0 + xIn * IN), y: Math.round(Y0 + yIn * IN) });

/** The lateral system's stored values, as structural.lateralSystem would write them. */
export function showcaseLateralValues(roofDistribution: "flexible" | "rigid" = "flexible"): Readonly<Record<string, string | null>> {
  const ids = LATERAL_SHOWCASE_IDS;
  const [s1 = "", n1 = "", w1 = "", e1 = ""] = ids.lowerWalls;
  const [s2 = "", n2 = "", w2 = "", e2 = ""] = ids.upperWalls;
  const forces = (wx: number, sx: number, wy: number, sy: number) => ({
    x: { wind: { lb: wx, source: "Synthetic wind story force" }, seismic: { lb: sx, source: "Synthetic seismic story force" } },
    y: { wind: { lb: wy, source: "Synthetic wind story force" }, seismic: { lb: sy, source: "Synthetic seismic story force" } },
  });
  const allowable = { wind: { plf: 420, source: "Synthetic allowable" }, seismic: { plf: 300, source: "Synthetic allowable" } };
  const line = (id: string, direction: "x" | "y", supports: string, wall: string) => ({ id, direction, supports, walls: [{ wall, type: "SW1" }] });
  const r = lateralSettingValues({
    basis: { basis: "asd", source: "Synthetic: ASD level forces as stated" },
    diaphragms: [
      { id: ids.roof, distribution: roofDistribution, forces: forces(2400, 1500, 3000, 1500), allowable, ...(roofDistribution === "rigid" ? { eccentricity: { ratio: 0.05, source: "Synthetic accidental eccentricity" } } : {}) },
      { id: ids.floor, distribution: "flexible", forces: forces(2600, 1700, 3200, 1700), allowable },
    ],
    lines: [
      line("RA", "x", ids.roof, s2), line("RB", "x", ids.roof, n2), line("R1", "y", ids.roof, w2), line("R2", "y", ids.roof, e2),
      line("FA", "x", ids.floor, s1), line("FB", "x", ids.floor, n1), line("F1", "y", ids.floor, w1), line("F2", "y", ids.floor, e1),
    ],
    wallTypes: {
      SW1: {
        unitShear: { wind: { plf: 490, source: "Synthetic: sheathed wall allowable as stated" }, seismic: { plf: 350, source: "Synthetic: sheathed wall allowable as stated" } },
        maxAspect: { ratio: 3.5, source: "Synthetic aspect limit as stated" },
        holdDown: { lb: 4500, source: "Synthetic hold-down allowable", product: "Synthetic HD" },
        sillAnchorage: { plf: 600, source: "Synthetic anchorage allowable" },
        wallDead: { psf: 12, source: "Synthetic wall dead load" },
      },
    },
    options: { deadFactor: { factor: 0.6, source: "Synthetic: 0.6D resisting" }, holdDownOffsetIn: { in: 3, source: "Synthetic hold-down offset" } },
  });
  if ("refused" in r) throw new Error(`S-612: ${r.refused}`);
  return r.values;
}

/** The house and its lateral system. */
export function showcaseLateral(): readonly Command[] {
  const ids = LATERAL_SHOWCASE_IDS;
  const [s1 = "", n1 = "", w1 = "", e1 = ""] = ids.lowerWalls;
  const [s2 = "", n2 = "", w2 = "", e2 = ""] = ids.upperWalls;
  const [door = "", win1 = "", win2 = ""] = ids.openings;
  const lower = (elementId: string, from: [number, number], to: [number, number]): Command => ({
    type: "create_element", elementId, levelId: "L1", kind: "wall", placement: { kind: "line", start: at(...from), end: at(...to) },
    topSurface: { to: "structure", elementId: ids.floor, offsetMm: 0 },
    size: { thicknessMm: 5.5 * IN },
  });
  const upper = (elementId: string, from: [number, number], to: [number, number]): Command => ({
    type: "create_element", elementId, levelId: "L2", kind: "wall", placement: { kind: "line", start: at(...from), end: at(...to) },
    size: { thicknessMm: 5.5 * IN, heightMm: L2_WALL_IN * IN },
  });
  const footing = (elementId: string, cx: number, cy: number, wIn: number, dIn: number, mark: string): Command => ({
    type: "create_element", elementId, levelId: "L1", kind: "component", category: "footing", classId: "struct.footing_pad",
    placement: { kind: "point", position: at(cx, cy) }, size: { widthMm: Math.round(wIn * IN), depthMm: Math.round(dIn * IN) },
    values: { "struct.footing_thickness_mm": Math.round(10 * IN), mark },
  } as Command);
  const [f1 = "", f2 = "", f3 = "", f4 = ""] = ids.footings;
  const hosted = (elementId: string, openingType: "door" | "window", hostId: string, sFt: number, wIn: number, hIn: number, mark: string): Command => ({
    type: "create_hosted", elementId, kind: "opening", openingType, hostId, s: Math.round(sFt * FT), side: 1, mark, size: { widthMm: Math.round(wIn * IN), heightMm: Math.round(hIn * IN) },
    ...(openingType === "window" ? { values: { "opening.sill_mm": Math.round(36 * IN) } } : {}),
  } as Command);
  return [
    {
      type: "create_element", elementId: ids.floor, levelId: "L2", kind: "slab",
      placement: { kind: "area", outline: [at(0, 0), at(W, 0), at(W, D), at(0, D)] },
      size: { thicknessMm: Math.round(IN) }, values: { mark: "S612 FLOOR" },
    } as Command,
    lower(s1, [0, T], [W, T]),
    lower(n1, [0, D - T], [W, D - T]),
    lower(w1, [T, 2 * T], [T, D - 2 * T]),
    lower(e1, [W - T, 2 * T], [W - T, D - 2 * T]),
    // The upper south wall stops 3 ft short of the east corner; the upper east wall steps in with it.
    upper(s2, [0, T], [W - 36, T]),
    upper(n2, [0, D - T], [W, D - T]),
    upper(w2, [T, 2 * T], [T, D - 2 * T]),
    upper(e2, [W - T, 36], [W - T, D - 2 * T]),
    // Door 2 ft 6 in. to 5 ft 6 in., window 7 ft to 11 ft: a 1 ft 6 in. pier between them.
    hosted(door, "door", s1, 4, 36, 80, "S612-D1"),
    hosted(win1, "window", s1, 9, 48, 48, "S612-W1"),
    hosted(win2, "window", s2, 12, 48, 48, "S612-W2"),
    footing(f1, W / 2, T, W + 24, 24, "S612-F1"),
    footing(f2, W / 2, D - T, W + 24, 24, "S612-F2"),
    footing(f3, T, D / 2, 24, D - 24, "S612-F3"),
    footing(f4, W - T, D / 2, 24, D - 24, "S612-F4"),
    {
      type: "create_element", elementId: ids.roof, kind: "architecture.roof", levelId: "L2",
      placement: { kind: "area", outline: [at(0, 0), at(W, 0), at(W, D), at(0, D)] },
      size: { thicknessMm: Math.round(IN) },
      values: { "architecture.roof_form": "gable", "architecture.slope_direction_deg": 90, "architecture.slope_rise": 0.5, "architecture.base_offset_mm": Math.round(L2_WALL_IN * IN), mark: "S612 ROOF" },
    } as Command,
    lateralSystemCommand(showcaseLateralValues()),
  ];
}

/** The lateral system itself, with the values given. */
export function lateralSystemCommand(values: Readonly<Record<string, string | null>>): Command {
  return {
    type: "create_element", elementId: LATERAL_SHOWCASE_IDS.system, levelId: "L1", kind: "component", category: LATERAL_SYSTEM_CATEGORY, classId: LATERAL_SYSTEM_CLASS,
    // On Level 1 with the footings, as the kit places one: the Level 1 plan draws the whole system, the storey above in halftone.
    placement: { kind: "point", position: at(-30, -30), rotationDeg: 0 }, size: { widthMm: 300, depthMm: 300 },
    values: Object.fromEntries(Object.entries(values).filter(([, x]) => x !== null)),
  } as Command;
}

/** The views and the sheet. */
export function showcaseLateralSheet(): readonly Command[] {
  const ids = LATERAL_SHOWCASE_IDS;
  const show = { groupDisplay: { [LATERAL_SHOWCASE_GROUP]: "show" as const } };
  const members = [ids.floor, ids.roof, ...ids.lowerWalls, ...ids.upperWalls, ...ids.openings, ...ids.footings, ids.system];
  return [
    { type: "create_group", groupId: LATERAL_SHOWCASE_GROUP, name: "S-612 Lateral Load Path", description: "A synthetic two-story wood house and its shear walls, diaphragms and hold-downs; shown only on S-612.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", groupId: LATERAL_SHOWCASE_GROUP, ids: members },
    { type: "create_view", viewId: ids.planL1, name: "Lateral Load Path, Level 1 Shear Walls and Storey Above", viewType: "floor_plan", crop: { min: at(-36, -48), max: at(W + 36, D + 48) }, props: { ...show, discipline: "structure", level: "Level 1", scale: 48, detailLevel: "medium" } },
    { type: "create_view", viewId: ids.threeD, name: "Lateral Load Path, 3D", viewType: "three_d", crop: { min: at(-24, -36), max: at(W + 24, D + 36) }, props: { ...show, discipline: "structure", scale: 96 } },
    { type: "set_3d_crop_box", viewId: ids.threeD, box: { center: { ...at(W / 2, D / 2), z: 11 * FT }, halfSize: { x: 17 * FT, y: 14 * FT, z: 12 * FT }, rotationDeg: 0 } },
    { type: "create_sheet", sheetId: LATERAL_SHOWCASE_SHEET, number: "S-612", name: "LATERAL LOAD PATH AND SHEAR WALLS", discipline: "structure", group: "Structural", sortOrder: 367.9375 },
    { type: "place_viewport", viewportId: "vp-s612-l1", sheetId: LATERAL_SHOWCASE_SHEET, viewId: ids.planL1, center: { x: 140, y: 140 } },
    { type: "place_viewport", viewportId: "vp-s612-3d", sheetId: LATERAL_SHOWCASE_SHEET, viewId: ids.threeD, center: { x: 140, y: 440 } },
    {
      type: "add_field_block", itemId: "calc-s612-schedule", sheetId: LATERAL_SHOWCASE_SHEET, at: { x: 268, y: 24 }, textSize: 1.4,
      block: { template: "Lateral system schedule", subjectId: ids.system, title: "LATERAL LOAD PATH: SHEAR WALLS, HOLD-DOWNS AND CHORDS (NOT A DESIGN)", calc: { template: LATERAL_SHEET_ID, options: { show: "walls" } } },
    },
    {
      type: "add_field_block", itemId: "calc-s612-reactions", sheetId: LATERAL_SHOWCASE_SHEET, at: { x: 426, y: 24 }, textSize: 1.4,
      block: { graphics: { cellPaddingMm: 0.8 }, template: "Lateral system schedule", subjectId: ids.system, title: "LATERAL LOAD PATH: FOOTING REACTIONS, EQUILIBRIUM AND CAPACITY (NOT A DESIGN)", calc: { template: LATERAL_SHEET_ID, options: { show: "reactions" } } },
    },
    {
      type: "create_text_note", itemId: "note-s612-basis", ownerId: LATERAL_SHOWCASE_SHEET, at: { x: 585, y: 30 }, width: 190, textSize: 2.1,
      paragraphs: [
        { runs: [{ text: "LATERAL LOAD PATH WORKED OUT FROM THE MODEL", bold: true }] },
        { runs: [{ text: "1. THE SYSTEM STORES ONLY THE ENGINEER'S SHEAR WALL LINES, THEIR WALLS AND TYPES, EACH DIAPHRAGM'S STORY FORCES AND THE ALLOWABLES, EACH WITH ITS SOURCE. NO WIND OR SEISMIC FORCE, COEFFICIENT, CAPACITY OR CONNECTOR IS COMPUTED OR LOOKED UP; NO LOAD COMBINATION IS FORMED." }] },
        { runs: [{ text: "2. SEGMENTS ARE THE FULL-HEIGHT PIECES BETWEEN OPENINGS; ONE STEEPER THAN ITS TYPE'S STATED ASPECT LIMIT IS NOT COUNTED, NOR IS ONE CLEAR OF THE DIAPHRAGM IT HOLDS UP. A FLEXIBLE DIAPHRAGM SPANS BETWEEN LINES BY THE LEVER RULE; A RIGID ONE SHARES BY LENGTH WITH TORSION, BOTH WAYS." }] },
        { runs: [{ text: "3. EACH SEGMENT'S CHORDS SHARE ITS FACTORED DEAD LOAD; OVERTURNING ADDS V·h/(b − 2e) TO ONE AND TAKES IT OFF THE OTHER. EACH DEAD LOAD IS COUNTED ONCE, IN THE HIGHEST SEGMENT IT PASSES THROUGH. CHORDS STACK DOWN ONTO SEGMENT ENDS BELOW; ONE THAT LANDS MID-WALL NEEDS A POST AND TIE; ONE OVER NOTHING, OR A SHEAR WITH NO FOOTING, IS AN ERROR." }] },
        { runs: [{ text: "4. CAPACITIES ARE COMPARED ONLY WHERE STATED, UNDER A CONFIRMED ASCE 7 CODE OF RECORD. A REVIEW GOES STALE WHEN THE GEOMETRY, FORCES OR CAPACITIES CHANGE." }] },
        { runs: [{ text: "SYNTHETIC FORCES AND CAPACITIES. NOT FOR CONSTRUCTION." }] },
      ],
    },
  ];
}
