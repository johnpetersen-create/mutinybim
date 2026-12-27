// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";
import {
  dressedLumber, planWoodTrussRun, WOOD_TRUSS_SCHEDULE, woodTrussLayout, woodTrussPartType,
  type WoodTrussData, type WoodTrussShapeInput,
} from "@permitzip/bim-pack-structural";

/**
 * S-606: prefabricated wood trusses from their shop drawings (building.woodTruss, building.placeWoodTrusses in a script).
 * A bay of nine 28 ft fink trusses T1 with their connector plates and one two-ply flat girder T2 entered point by point,
 * on two walls: framing plan, the floor plan under them (which leaves the trusses out) and the same plan asking for every discipline, a section along a truss, a section
 * across the run, 3D, and the Wood Truss Schedule. Under them, one of each other named shape in elevation. Every value is invented; far from the campus and hidden elsewhere.
 */

const FT = 304.8;
const IN = 25.4;
const LBF = 4.4482216152605;
const PSF = 47.88025898033584;
// Clear of every other sheet's example, past the placement checks' reach.
const X0 = 640_000;
const Y0 = 820_000;
const SPAN = 28 * FT;
const SEAT = 9 * FT;
const ROW_Y_FT = 60;

export const WOOD_TRUSS_SHEET = "sheet-s606-wood-trusses";
export const WOOD_TRUSS_GROUP = "group-s606-wood-trusses";
export const WOOD_TRUSS_VIEWS = { plan: "view-s606-plan", floor: "view-s606-floor", every: "view-s606-every", along: "view-s606-along", across: "view-s606-across", shapes: "view-s606-shapes", threeD: "view-s606-3d", schedule: "view-s606-schedule" } as const;
export const WOOD_TRUSS_IDS = {
  common: Array.from({ length: 9 }, (_, i) => `s606-t1-${i + 1}`),
  girder: ["s606-t2-1"],
  walls: ["s606-w-1", "s606-w-2"],
} as const;

const at = (xFt: number, yFt: number) => ({ x: Math.round(X0 + xFt * FT), y: Math.round(Y0 + yFt * FT) });
const FLAT = "2x4 flat";
const lumber = (size: string, grade?: string) => ({ size, depthMm: size === FLAT ? 1.5 * IN : dressedLumber(size)?.widthMm ?? 0, ...(grade ? { grade } : {}) });

/** A named shape with one size for each chord and the webs. */
function named(mark: string, input: Omit<WoodTrussShapeInput, "bottomChordDepthMm">, sizes: readonly [string, string, string], more: Partial<WoodTrussData>): WoodTrussData {
  const [top, bottom, web] = sizes;
  const layout = woodTrussLayout({ ...input, bottomChordDepthMm: lumber(bottom).depthMm });
  if ("problem" in layout) throw new Error(`S-606 ${mark}: ${layout.problem}`);
  return {
    schema: 1, mark, configuration: input.configuration, plies: 1, plyThicknessMm: 1.5 * IN, spanMm: input.spanMm,
    ...(input.slope ? { pitch: `${Math.round(input.slope * 12)}/12`, slope: input.slope } : {}), ...(input.heelMm ? { heelMm: input.heelMm } : {}),
    points: layout.points,
    chords: layout.chords.map((c) => ({ ...c, ...lumber(c.kind === "top" ? top : bottom, "SP No.2") })),
    webs: layout.webs.map((w) => ({ ...w, ...lumber(web, "SP No.3") })),
    plates: [],
    bearings: [{ id: "BRG1", fromMm: 0, widthMm: 3.5 * IN, elevationMm: 0 }, { id: "BRG2", fromMm: input.spanMm - 3.5 * IN, widthMm: 3.5 * IN, elevationMm: 0 }],
    ...more,
  };
}

const stated = (downLbf: number, upliftLbf?: number): Pick<WoodTrussData, "bearings"> => ({
  bearings: [0, SPAN - 3.5 * IN].map((fromMm, i) => ({ id: `BRG${i + 1}`, fromMm, widthMm: 3.5 * IN, elevationMm: 0, support: "2x4 wall", downN: downLbf * LBF, ...(upliftLbf ? { upliftN: upliftLbf * LBF } : {}) })),
});

function commonTruss(): WoodTrussData {
  const bare = named("T1", { configuration: "fink", spanMm: SPAN, slope: 0.5, heelMm: 9 * IN, overhangLeftMm: 16 * IN, overhangRightMm: 16 * IN }, ["2x6", "2x4", "2x4"], {
    ...stated(1240, 310),
    designLoads: { topLivePa: 20 * PSF, topDeadPa: 10 * PSF, bottomDeadPa: 10 * PSF },
    supplier: { name: "Example Truss Co.", job: "EX-1001", drawing: "T1" }, source: "Example Truss Co. drawing T1", quantity: 9, spacingMm: 24 * IN,
  });
  const plate = (point: string, dx: number, dz: number, lengthIn: number, widthIn: number, angleDeg = 0) => {
    const [x, z] = bare.points[point] ?? [0, 0];
    return { at: point, type: "20 ga", xMm: x + dx * IN, zMm: z + dz * IN, lengthMm: lengthIn * IN, widthMm: widthIn * IN, angleDeg, face: "both" as const, thicknessMm: IN / 16 };
  };
  const slope = (Math.atan(0.5) * 180) / Math.PI;
  return {
    ...bare,
    plates: [
      plate("HL", 7, 3.25, 8, 5), plate("HR", -7, 3.25, 8, 5), plate("PK", 0, -5, 8, 7),
      plate("B1", 0, 3, 7, 5), plate("B2", 0, 3, 7, 5), plate("T1", 1, -5, 5, 4, slope), plate("T2", -1, -5, 5, 4, -slope),
    ],
  };
}

/** Entered as a drawing gives it: panel points, then each member between two of them. */
function girderTruss(): WoodTrussData {
  const p = (xFt: number, zIn: number): [number, number] => [xFt * FT, zIn * IN];
  const web = (id: string, from: string, to: string, more: { size?: string; line?: "left" | "right" } = {}) => ({ id, from, to, ...lumber(more.size ?? "2x4", more.size ? "SP No.2" : "SP No.3"), ...(more.line ? { line: more.line } : {}) });
  return {
    schema: 1, mark: "T2", configuration: "explicit", plies: 2, plyThicknessMm: 1.5 * IN, spanMm: SPAN,
    points: { BL: p(0, 0), B1: p(7, 0), B2: p(14, 0), B3: p(21, 0), BR: p(28, 0), TL: p(0, 30), T1: p(7, 30), T2: p(14, 30), T3: p(21, 30), TR: p(28, 30) },
    chords: [{ id: "TC1", kind: "top", from: "TL", to: "TR", ...lumber("2x6", "SP No.2") }, { id: "BC1", kind: "bottom", from: "BL", to: "BR", ...lumber("2x8", "SP No.1") }],
    webs: [
      web("V1", "BL", "TL", { size: "2x6", line: "left" }), web("D1", "TL", "B1"), web("V2", "B1", "T1"), web("D2", "T1", "B2"), web("V3", "B2", "T2"),
      web("D3", "B2", "T3"), web("V4", "B3", "T3"), web("D4", "B3", "TR"), web("V5", "BR", "TR", { size: "2x6", line: "right" }),
    ],
    plates: [], ...stated(4850),
    supplier: { name: "Example Truss Co.", job: "EX-1001", drawing: "T2" }, source: "Example Truss Co. drawing T2", quantity: 1,
  };
}

/** One of each other named shape, left to right: its data and left end (ft). */
function shapes(): readonly { readonly data: WoodTrussData; readonly xFt: number }[] {
  const over = { overhangLeftMm: 12 * IN, overhangRightMm: 12 * IN };
  return [
    { xFt: 0, data: named("KING POST", { configuration: "king_post", spanMm: 16 * FT, slope: 0.5, heelMm: 9 * IN, ...over }, ["2x6", "2x4", "2x4"], {}) },
    { xFt: 21, data: named("HOWE", { configuration: "howe", spanMm: 32 * FT, slope: 4 / 12, heelMm: 9 * IN, panels: 6, ...over }, ["2x6", "2x4", "2x4"], {}) },
    { xFt: 58, data: named("MONO", { configuration: "mono", spanMm: 14 * FT, slope: 3 / 12, heelMm: 9 * IN, panels: 3, overhangLeftMm: 12 * IN }, ["2x6", "2x4", "2x4"], {}) },
    { xFt: 77, data: named("SCISSOR", { configuration: "scissor", spanMm: 28 * FT, slope: 0.5, bottomSlope: 3 / 12, heelMm: 10 * IN, panels: 4, ...over }, ["2x6", "2x4", "2x4"], {}) },
    { xFt: 110, data: named("ATTIC", { configuration: "attic", spanMm: 28 * FT, slope: 10 / 12, heelMm: 14 * IN, room: { widthMm: 12 * FT, heightMm: 7.5 * FT }, ...over }, ["2x10", "2x10", "2x4"], {}) },
    { xFt: 143, data: named("PARALLEL CHORD", { configuration: "parallel_chord", spanMm: 20 * FT, depthMm: 16 * IN, panels: 10 }, [FLAT, FLAT, FLAT], { plyThicknessMm: 3.5 * IN }) },
  ];
}

export function showcaseWoodTrusses(): readonly Command[] {
  const views = WOOD_TRUSS_VIEWS;
  const show = { groupDisplay: { [WOOD_TRUSS_GROUP]: "show" as const }, discipline: "structure" as const };
  const typed = (typeId: string, data: WoodTrussData) => {
    const made = woodTrussPartType(data);
    if (!made.ok) throw new Error(`S-606 ${data.mark}: ${made.problems.join(" ")}`);
    return { typeId, definition: made.definition };
  };
  // Pounds, as truss drawings print them.
  const scheduleColumns = WOOD_TRUSS_SCHEDULE.columns.map((c) => (c.kind === "field" && /truss_(reaction|uplift)/.test(c.path) ? { ...c, unit: "lbf" as const, precision: { kind: "decimals" as const, digits: 0 } } : c));
  const row = shapes().map((s, i) => ({ ...s, typeId: `s606-shape-${i + 1}`, partId: `s606-shape-${i + 1}-a` }));
  const wall = (elementId: string, xFt: number): Command => ({
    type: "create_element", elementId, levelId: "L1", kind: "wall", placement: { kind: "line", start: at(xFt, -1), end: at(xFt, 20) }, size: { thicknessMm: 3.5 * IN, heightMm: SEAT },
  });
  const [west = "", east = ""] = WOOD_TRUSS_IDS.walls;
  return [
    wall(west, 1.75 / 12),
    wall(east, 28 - 1.75 / 12),
    { type: "save_part_types", label: "S-606 wood trusses", types: [typed("s606-t1", commonTruss()), typed("s606-t2", girderTruss()), ...row.map((r) => typed(r.typeId, r.data))] },
    ...planWoodTrussRun({ typeId: "s606-t1", ids: WOOD_TRUSS_IDS.common, levelId: "L1", at: at(0, 1), spanDeg: 0, spacingMm: 24 * IN, toward: "left", heightMm: SEAT }),
    ...planWoodTrussRun({ typeId: "s606-t2", ids: WOOD_TRUSS_IDS.girder, levelId: "L1", at: at(0, 18.5), spanDeg: 0, spacingMm: 0, toward: "left", heightMm: SEAT }),
    ...row.flatMap((r) => planWoodTrussRun({ typeId: r.typeId, ids: [r.partId], levelId: "L1", at: at(r.xFt, ROW_Y_FT), spanDeg: 0, spacingMm: 0, toward: "left", heightMm: 0 })),
    { type: "create_group", groupId: WOOD_TRUSS_GROUP, name: "S-606 Wood Trusses", description: "Synthetic wood trusses from shop drawing data, their bearing walls and one of each named shape; shown only on S-606.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", groupId: WOOD_TRUSS_GROUP, ids: [...WOOD_TRUSS_IDS.walls, ...WOOD_TRUSS_IDS.common, ...WOOD_TRUSS_IDS.girder, ...row.map((r) => r.partId)] },
    { type: "create_view", viewId: views.plan, name: "Truss Framing Plan", viewType: "floor_plan", crop: { min: at(-3, -3), max: at(31, 22) }, props: { ...show, level: "Level 1", scale: 48 } },
    // The same bay as an architect draws it: the trusses are above the cut, so they are left off.
    { type: "create_view", viewId: views.floor, name: "Floor Plan Under the Trusses", viewType: "floor_plan", crop: { min: at(-3, -3), max: at(31, 22) }, props: { ...show, discipline: "architecture", level: "Level 1", scale: 64, showReferenceDisciplines: ["architecture"] } },
    // The same plan asking for every discipline: the trusses, their marks and the section marks come back.
    { type: "create_view", viewId: views.every, name: "Floor Plan, Every Discipline", viewType: "floor_plan", crop: { min: at(-3, -6), max: at(31, 22) }, props: { ...show, discipline: "architecture", level: "Level 1", scale: 64, showReferenceDisciplines: ["all"] } },
    {
      type: "create_view", viewId: views.along, name: "Section Along Truss T1", viewType: "section", crop: { min: { x: -1 * FT, y: -1 * FT }, max: { x: 36 * FT, y: 18 * FT } },
      props: { ...show, scale: 48, section: { start: at(-2, 0.5), end: at(32, 0.5), depthMm: 1 * FT, direction: 1, referencingViewId: views.plan } },
    },
    {
      type: "create_view", viewId: views.across, name: "Section Across the Trusses", viewType: "section", crop: { min: { x: -1 * FT, y: -1 * FT }, max: { x: 27 * FT, y: 18 * FT } },
      props: { ...show, scale: 48, section: { start: at(12, -2), end: at(12, 23), depthMm: 8 * FT, direction: 1, referencingViewId: views.plan } },
    },
    {
      type: "create_view", viewId: views.shapes, name: "Other Named Truss Shapes", viewType: "elevation", crop: { min: { x: -1 * FT, y: -2 * FT }, max: { x: 174 * FT, y: 15 * FT } },
      props: { ...show, scale: 96, section: { start: at(-2, ROW_Y_FT - 4), end: at(170, ROW_Y_FT - 4), depthMm: 8 * FT, direction: 1 } },
    },
    { type: "create_view", viewId: views.threeD, name: "Truss Bay, 3D", viewType: "three_d", crop: { min: at(-3, -3), max: at(31, 22) }, props: { ...show, scale: 64 } },
    { type: "set_3d_crop_box", viewId: views.threeD, box: { center: { ...at(14, 9.5), z: 8.5 * FT }, halfSize: { x: 17 * FT, y: 12 * FT, z: 9 * FT }, rotationDeg: 0 } },
    // The bay's two marks only: the row of shapes has no supplier.
    { type: "create_view", viewId: views.schedule, name: "Wood Truss Schedule", viewType: "schedule", props: { discipline: "structure", scheduleV2: { ...WOOD_TRUSS_SCHEDULE, columns: scheduleColumns, filters: [{ path: "param.truss_job", op: "equals", value: "EX-1001" }] } } },
    { type: "create_sheet", sheetId: WOOD_TRUSS_SHEET, number: "S-606", name: "PREFABRICATED WOOD TRUSSES", discipline: "structure", group: "Structural", sortOrder: 365 },
    { type: "place_viewport", viewportId: "vp-s606-plan", sheetId: WOOD_TRUSS_SHEET, viewId: views.plan, center: { x: 150, y: 114 } },
    { type: "place_viewport", viewportId: "vp-s606-along", sheetId: WOOD_TRUSS_SHEET, viewId: views.along, center: { x: 390, y: 120 } },
    { type: "place_viewport", viewportId: "vp-s606-across", sheetId: WOOD_TRUSS_SHEET, viewId: views.across, center: { x: 600, y: 120 } },
    { type: "place_viewport", viewportId: "vp-s606-3d", sheetId: WOOD_TRUSS_SHEET, viewId: views.threeD, center: { x: 160, y: 310 } },
    { type: "place_viewport", viewportId: "vp-s606-schedule", sheetId: WOOD_TRUSS_SHEET, viewId: views.schedule, center: { x: 440, y: 250 } },
    { type: "place_viewport", viewportId: "vp-s606-shapes", sheetId: WOOD_TRUSS_SHEET, viewId: views.shapes, center: { x: 320, y: 470 } },
    { type: "place_viewport", viewportId: "vp-s606-floor", sheetId: WOOD_TRUSS_SHEET, viewId: views.floor, center: { x: 700, y: 460 } },
    { type: "place_viewport", viewportId: "vp-s606-every", sheetId: WOOD_TRUSS_SHEET, viewId: views.every, center: { x: 705, y: 300 } },
    {
      type: "create_text_note", itemId: "note-s606-basis", ownerId: WOOD_TRUSS_SHEET, at: { x: 262, y: 310 }, width: 335, textSize: 2.6,
      paragraphs: [
        { runs: [{ text: "WOOD TRUSSES FROM THEIR SHOP DRAWINGS", bold: true }] },
        { runs: [{ text: "1. T1 IS A NAMED SHAPE: SPAN, PITCH, HEEL AND MEMBER SIZES. T2 IS ENTERED POINT BY POINT, TWO PLIES. A SCRIPT DOES BOTH WITH building.woodTruss AND PLACES THEM WITH building.placeWoodTrusses." }] },
        { runs: [{ text: "2. EVERY MEMBER IS CUT WHERE IT MEETS THE NEXT. T1'S CONNECTOR PLATES ARE ON BOTH FACES. T2'S PLATES WERE NOT GIVEN, SO NONE ARE DRAWN." }] },
        { runs: [{ text: "3. UNDER THEM, LEFT TO RIGHT: KING POST, HOWE, MONO, SCISSOR, ATTIC AND PARALLEL CHORD TRUSSES FROM THEIR SPAN, PITCH AND HEEL." }] },
        { runs: [{ text: "4. REACTIONS, UPLIFT AND LOADS ARE THE TRUSS SUPPLIER'S, STORED WITH THE DRAWING THEY CAME FROM. NOTHING IS CALCULATED OR DESIGNED HERE. BLANK MEANS NOT GIVEN." }] },
        { runs: [{ text: "5. THE FLOOR PLAN LEAVES OUT THE TRUSSES, WHICH ARE ABOVE ITS 4 FT CUT. A FRAMING PLAN KEEPS THEM. PLAN 8 IS PLAN 7 WITH showReferenceDisciplines SET TO all: THE TRUSSES, THEIR MARKS AND EVERY SECTION MARK SHOW." }] },
        { runs: [{ text: "SYNTHETIC DEMONSTRATION VALUES ONLY." }] },
      ],
    },
  ];
}
