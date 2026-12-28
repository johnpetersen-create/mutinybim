// SPDX-License-Identifier: Apache-2.0
import type { Command, PartTypeDefinition } from "@permitzip/bim-kernel";

/**
 * A-203: ceilings and framing against the building's shell. Five bays on
 * Level 1, and what `checks.clashes({ types: ["hard"] })` says of each:
 *
 * - Bay 1: a flat ceiling at 14 ft under a 6 in 12 shed roof. It comes out of
 *   the low side of the roof. Reported (`ceiling-through-roof`).
 *   Beam B-1 on two posts cuts an inch into the same slope. Reported
 *   (`clash-hard`). Tray CT-1 runs through the high end of brick BR-1, whose
 *   top follows the roof 2 ft under it. Reported (`clash-hard`).
 * - Bay 2: the same ceiling, ended where it meets the slope, and beam B-2
 *   touching it. Tray CT-2, at CT-1's height, passes over the low end of
 *   brick BR-2. Clear.
 * - Bay 3: truss T-1 (a part classed as structure) carries on through the
 *   brick at its west end. Reported (`clash-hard`).
 * - Bay 4: truss T-2 set 1 ft too high. Its top chord comes out of the flat
 *   roof. Reported (`clash-hard`).
 * - Bay 5: truss T-3 under the same roof, ended inside its walls. Clear.
 *
 * Synthetic, far from the campus and hidden in every other view.
 */

const FT = 304.8;
const IN = 25.4;
const X0 = 700_000;
const Y0 = 480_000;
/** Level 2, as the Showcase draws it: every roof's underside starts here. */
const EAVE_FT = 12;
const DEPTH_FT = 12;
const BAY_FT = 16;
const PITCH_FT = 21;
const BRICK = Math.round(4 * IN);
const ROOF = Math.round(8 * IN);
const CEILING_FT = 14;
/** A 6 in 12 slope passes 2 ft over the eave 4 ft in. */
const MEETS_FT = (CEILING_FT - EAVE_FT) / 0.5;
const TRUSS_DEPTH_FT = 2;
/** The trays' underside, and where each crosses its brick: through the high end, then over the low end. */
const TRAY_FT = 12.5;
const TRAY_AT_FT = [13, 3] as const;
/** The beams' line, from the low side of the slope. */
const BEAM_FT = 8;

export const SHELL_CROSSINGS_SHEET = "sheet-a203-shell";
export const SHELL_CROSSINGS_GROUP = "group-a203-shell";
export const SHELL_CROSSINGS_IDS = {
  floors: ["a203-floor-1", "a203-floor-2", "a203-floor-3", "a203-floor-4", "a203-floor-5"],
  roofs: ["a203-roof-1", "a203-roof-2", "a203-roof-3", "a203-roof-4", "a203-roof-5"],
  bricks: ["a203-brick-3", "a203-brick-4", "a203-brick-5"],
  gables: ["a203-brick-1", "a203-brick-2"],
  trays: ["a203-tray-1", "a203-tray-2"],
  ceilings: ["a203-ceiling-1", "a203-ceiling-2"],
  beams: ["a203-beam-1", "a203-beam-2"],
  posts: ["a203-post-1", "a203-post-2", "a203-post-3", "a203-post-4"],
  trusses: ["a203-truss-1", "a203-truss-2", "a203-truss-3"],
} as const;
/** The hard clashes on the strip, as sorted element ids. */
export const SHELL_CROSSINGS_FINDINGS: readonly (readonly [rule: string, ids: readonly string[]])[] = [
  ["ceiling-through-roof", ["a203-ceiling-1", "a203-roof-1"]],
  ["clash-hard", ["a203-beam-1", "a203-roof-1"]],
  ["clash-hard", ["a203-brick-1", "a203-tray-1"]],
  ["clash-hard", ["a203-brick-3", "a203-truss-1"]],
  ["clash-hard", ["a203-roof-4", "a203-truss-2"]],
];

const at = (xFt: number, yFt: number) => ({ x: Math.round(X0 + xFt * FT), y: Math.round(Y0 + yFt * FT) });
const rect = (x0: number, y0: number, x1: number, y1: number) => [at(x0, y0), at(x1, y0), at(x1, y1), at(x0, y1)];

/** A parallel-chord truss along x, 2 ft deep, its bottom at the part's own elevation: two chords and vertical webs. */
function trussType(lengthFt: number): PartTypeDefinition {
  const length = lengthFt * FT, depth = TRUSS_DEPTH_FT * FT, width = 1.5 * IN, chord = 3.5 * IN;
  const webs = 8;
  return {
    familyName: "Showcase parallel-chord truss", typeName: `${lengthFt} ft`, category: "generic",
    typeParams: [], typeValues: {}, instanceParams: [], connectors: [], tagFields: ["mark"],
    geometry: [
      { kind: "box", center: [0, 0, chord / 2], size: [length, width, chord] },
      { kind: "box", center: [0, 0, depth - chord / 2], size: [length, width, chord] },
      ...Array.from({ length: webs + 1 }, (_, i) => ({
        kind: "box" as const,
        center: [-length / 2 + chord / 2 + (i * (length - chord)) / webs, 0, depth / 2] as [number, number, number],
        size: [chord, width, depth - 2 * chord] as [number, number, number],
      })),
    ],
    symbol: [{ kind: "rect", center: [0, 0], size: [length, 3 * IN] }],
    source: { kind: "builtin", libraryVersion: "showcase" },
  };
}

const TRAY: PartTypeDefinition = {
  familyName: "Showcase cable tray", typeName: "12 x 4", category: "generic",
  typeParams: [], typeValues: {}, instanceParams: [], connectors: [], tagFields: ["mark"],
  geometry: [{ kind: "box", center: [0, 0, 2 * IN], size: [12 * IN, 4 * FT, 4 * IN] }],
  symbol: [{ kind: "rect", center: [0, 0], size: [12 * IN, 4 * FT] }],
  source: { kind: "builtin", libraryVersion: "showcase" },
};

export function showcaseShellCrossings(): readonly Command[] {
  const ids = SHELL_CROSSINGS_IDS;
  const bay = (i: number) => i * PITCH_FT;
  const roof = (i: number, id: string): Command => ({
    type: "create_element", elementId: id, levelId: "L2", kind: "architecture.roof",
    values: { mark: `R-${i + 1}`, ...(i < 2 ? { "architecture.roof_form": "shed", "architecture.slope_rise": 0.5, "architecture.slope_direction_deg": 0 } : { "architecture.roof_form": "flat" }) },
    placement: { kind: "area", outline: rect(bay(i), 0, bay(i) + BAY_FT, DEPTH_FT) }, size: { thicknessMm: ROOF },
  });
  const brick = (i: number, id: string): Command => ({
    type: "create_element", elementId: id, levelId: "L1", kind: "wall", values: { mark: `BR-${i + 1}` },
    placement: { kind: "line", start: { ...at(bay(i), 0), x: at(bay(i), 0).x - BRICK / 2 }, end: { ...at(bay(i), DEPTH_FT), x: at(bay(i), 0).x - BRICK / 2 } },
    size: { thicknessMm: BRICK, heightMm: Math.round(EAVE_FT * FT) },
  });
  /** Brick along the back of a sloped bay, its top 2 ft under the roof all the way up. */
  const gable = (i: number, id: string): Command => ({
    type: "create_element", elementId: id, levelId: "L1", kind: "wall", values: { mark: `BR-${i + 1}` },
    placement: { kind: "line", start: { ...at(bay(i), DEPTH_FT), y: at(0, DEPTH_FT).y - BRICK / 2 }, end: { ...at(bay(i) + BAY_FT, DEPTH_FT), y: at(0, DEPTH_FT).y - BRICK / 2 } },
    size: { thicknessMm: BRICK }, topSurface: { to: "roof", elementId: ids.roofs[i] ?? "", offsetMm: -Math.round(2 * FT) },
  });
  /** A truss from `fromFt` in its bay to 1 ft short of the bay's east edge. */
  const truss = (i: number, id: string, mark: string, fromFt: number, bottomFt: number): Command => {
    const length = BAY_FT - 1 - fromFt;
    return {
      type: "place_part", partId: id, typeId: `showcase.shell-truss-${length}`, partType: trussType(length), levelId: "L1",
      position: at(bay(i) + fromFt + length / 2, DEPTH_FT / 2), offsetMm: Math.round(bottomFt * FT), mark,
    };
  };
  const ceiling = (i: number, id: string, fromFt: number) => ({ ceilingId: id, levelId: "L1", heightMm: Math.round(CEILING_FT * FT), form: "flat" as const, outline: rect(bay(i) + fromFt, 0.5, bay(i) + BAY_FT - 0.5, DEPTH_FT - 0.5) });
  /** A 4 x 12 in. beam across a bay on two posts, its square top edge `intoIn` past the slope where the slope is lowest over it. */
  const beam = (i: 0 | 1, intoIn: number): Command[] => {
    const width = Math.round(4 * IN), depth = Math.round(12 * IN), x = bay(i) + BEAM_FT;
    const top = Math.round(EAVE_FT * FT + 0.5 * (BEAM_FT * FT - width / 2) + intoIn * IN);
    // Out to the posts' far faces: 4 in. of bearing at each end.
    const start = at(x, 1 - 2 / 12), end = at(x, DEPTH_FT - 1 + 2 / 12);
    return [
      ...[1, DEPTH_FT - 1].map((y, k): Command => ({
        type: "create_element", elementId: ids.posts[2 * i + k] ?? "", levelId: "L1", kind: "column", material: "timber", values: { mark: `P-${2 * i + k + 1}` },
        placement: { kind: "point", position: at(x, y) }, size: { widthMm: width, depthMm: width, heightMm: top - depth },
      })),
      {
        type: "create_element", elementId: ids.beams[i], levelId: "L1", kind: "beam", values: { mark: `B-${i + 1}` },
        placement: { kind: "line", start, end }, size: { widthMm: width, depthMm: depth },
      },
      {
        type: "set_element_placement", elementId: ids.beams[i],
        placement: { kind: "line", levelId: "L1", start, end, lateral: "center", vertical: "top", startOffsetMm: top, endOffsetMm: top },
      },
    ];
  };
  const planId = "view-a203-plan", sectionId = "view-a203-section", threeDId = "view-a203-3d";
  const sheetId = SHELL_CROSSINGS_SHEET;
  const groupId = SHELL_CROSSINGS_GROUP;
  const end = bay(4) + BAY_FT;
  const line = (text: string, bold = false) => ({ runs: [{ text, ...(bold ? { bold } : {}) }] });
  return [
    ...ids.floors.map((id, i): Command => ({ type: "create_element", elementId: id, levelId: "L1", kind: "slab", values: { mark: `S-${i + 1}` }, placement: { kind: "area", outline: rect(bay(i), 0, bay(i) + BAY_FT, DEPTH_FT) }, size: { thicknessMm: Math.round(6 * IN) } })),
    ...ids.roofs.map((id, i) => roof(i, id)),
    ...ids.bricks.map((id, i) => brick(i + 2, id)),
    ...ids.gables.map((id, i) => gable(i, id)),
    ...ids.trays.map((id, i): Command => ({
      type: "place_part", partId: id, typeId: "showcase.shell-tray", partType: TRAY, levelId: "L1",
      position: at(bay(i) + (TRAY_AT_FT[i] ?? 0), DEPTH_FT - 1), offsetMm: Math.round(TRAY_FT * FT), mark: `CT-${i + 1}`,
    })),
    { type: "create_ceiling", ceilings: [ceiling(0, ids.ceilings[0], 0.5), ceiling(1, ids.ceilings[1], MEETS_FT)] },
    ...beam(0, 1),
    ...beam(1, 0),
    truss(2, ids.trusses[0], "T-1", -2, EAVE_FT - TRUSS_DEPTH_FT),
    truss(3, ids.trusses[1], "T-2", 1, EAVE_FT - TRUSS_DEPTH_FT + 1),
    truss(4, ids.trusses[2], "T-3", 1, EAVE_FT - TRUSS_DEPTH_FT),
    { type: "set_element_class", elementIds: [...ids.trusses], classId: "struct.framing_part" },
    { type: "create_group", groupId, name: "A-203 Shell Crossings", description: "Ceilings and trusses against their roofs and brick, checked for anything that comes out of the building; shown only on A-203.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", groupId, ids: Object.values(ids).flat() },
    {
      type: "create_view", viewId: planId, name: "Shell Crossings Plan", viewType: "floor_plan", crop: { min: at(-3, -3), max: at(end + 3, DEPTH_FT + 3) },
      // The sheet is about this framing, so the plan shows it above its cut too.
      props: { level: "Level 1", scale: 64, discipline: "architecture", showReferenceDisciplines: ["architecture", "structure"], groupDisplay: { [groupId]: "show" } },
    },
    // Along the five bays through the trusses, looking north.
    {
      type: "create_view", viewId: sectionId, name: "Section Along the Five Bays", viewType: "section",
      crop: { min: { x: 0, y: -1.5 * FT }, max: { x: (end + 11) * FT, y: 21.5 * FT } },
      props: { scale: 64, discipline: "architecture", groupDisplay: { [groupId]: "show" }, section: { start: at(-3, DEPTH_FT / 2 - 0.5), end: at(end + 3, DEPTH_FT / 2 - 0.5), depthMm: Math.round(7 * FT), direction: 1 } },
    },
    // A section draws no ceiling outside a room, so mark each one at its own height, and name what each bay holds.
    ...ids.ceilings.map((id, i): Command => {
      const y = Math.round(CEILING_FT * FT), from = i === 0 ? 0.5 : MEETS_FT;
      return { type: "add_drawing_item", itemId: `line-${id}`, ownerId: sectionId, shape: "line", points: [{ x: (bay(i) + from + 3) * FT, y }, { x: (bay(i) + BAY_FT - 0.5 + 3) * FT, y }], lineStyle: { weight: "heavy" } };
    }),
    ...([["Ceiling", 0, 11, 14.4], ["Ceiling", 1, 11, 14.4], ["B-1", 0, 8.8, 15.1], ["B-2", 1, 8.8, 15.1], ["CT-1", 0, 12.2, 11.5], ["CT-2", 1, 2.2, 10.4], ["BR-1", 0, 11, 7.4], ["BR-2", 1, 11, 7.4], ["T-1", 2, 9, 7.4], ["T-2", 3, 9, 7.4], ["T-3", 4, 9, 7.4]] as const).map(([text, i, x, y]): Command => ({
      type: "add_drawing_item", itemId: `tag-a203-${text.toLowerCase()}-${i + 1}`, ownerId: sectionId, shape: "text", points: [{ x: (bay(i) + x + 3) * FT, y: y * FT }], text, textSize: 2.4,
    })),
    {
      type: "create_view", viewId: threeDId, name: "Shell Crossings, 3D", viewType: "three_d", crop: { min: at(-3, -3), max: at(end + 3, DEPTH_FT + 3) },
      props: { scale: 96, groupDisplay: { [groupId]: "show" } },
    },
    { type: "set_3d_crop_box", viewId: threeDId, box: { center: { ...at(end / 2, DEPTH_FT / 2), z: 10 * FT }, halfSize: { x: (end / 2 + 4) * FT, y: 10 * FT, z: 12 * FT }, rotationDeg: 0 } },
    { type: "create_sheet", sheetId, number: "A-203", name: "CEILINGS AND FRAMING AGAINST THE SHELL", discipline: "architecture", group: "Architectural", sortOrder: 203 },
    { type: "place_viewport", viewportId: "vp-a203-section", sheetId, viewId: sectionId, center: { x: 297, y: 120 } },
    { type: "place_viewport", viewportId: "vp-a203-plan", sheetId, viewId: planId, center: { x: 285, y: 255 } },
    { type: "place_viewport", viewportId: "vp-a203-3d", sheetId, viewId: threeDId, center: { x: 285, y: 440 } },
    {
      type: "create_text_note", itemId: "note-a203-shell", ownerId: sheetId, at: { x: 580, y: 215 }, width: 205, textSize: 3,
      paragraphs: [
        { runs: [{ text: "CEILINGS AND FRAMING AGAINST THE SHELL", bold: true, size: 4.5 }] },
        line("Read the five bays from left to right in section."),
        line("BAY 1   ERROR   THE FLAT CEILING COMES OUT THROUGH THE LOW SIDE OF ROOF R-1. THE TOP EDGE OF BEAM B-1 CUTS INTO ITS UNDERSIDE. TRAY CT-1 RUNS THROUGH THE HIGH END OF BRICK BR-1."),
        line("BAY 2   CLEAR   THE SAME CEILING ENDS WHERE IT MEETS THE SLOPE. BEAM B-2 TOUCHES IT. TRAY CT-2, AT THE SAME HEIGHT, PASSES OVER THE LOW END OF BRICK BR-2."),
        line("BAY 3   ERROR   TRUSS T-1 RUNS OUT THROUGH BRICK BR-3."),
        line("BAY 4   ERROR   THE TOP CHORD OF TRUSS T-2 COMES OUT THROUGH ROOF R-4."),
        line("BAY 5   CLEAR   TRUSS T-3 ENDS INSIDE ITS WALLS, ITS TOP AT THE UNDERSIDE OF THE ROOF."),
        line("COORDINATION CHECK", true),
        line("Hard clashes compare a ceiling's plane and each framing part's solids with the sloped faces of the roof, a beam with the roof, and framing with exterior walls. A wall is read at its own height where a part crosses it. A part counts as framing when it is classed as structure."),
        line("Touching, bearing on a wall and passing through a modeled wall opening are clear. The BIMScript example shell-crossings finds a ceiling, a truss and a tray like these and fixes all three."),
      ],
    },
  ];
}
