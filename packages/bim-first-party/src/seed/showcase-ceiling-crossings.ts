// SPDX-License-Identifier: Apache-2.0
import type { Command, PartTypeDefinition } from "@permitzip/bim-kernel";

/**
 * A-206: what passes through a ceiling, and the opening it needs. A 14 ft
 * roof ladder three times along one wall under a 9 ft lay-in ceiling, a post,
 * two boxes that go above the ceiling, and what `checks.clashes({ types: ["hard"] })` says of each
 * (`ceiling-no-opening`):
 *
 * - L-1 goes through the tiles. Reported, with the opening it needs.
 * - L-2 goes through an opening cut for it. Clear.
 * - L-3 meets an opening too narrow for it. Reported.
 * - P-1 is a 4 in. post: a plate covers the joint, so it is left alone.
 * - VAV-1 goes above the ceiling but hangs 3 in. below it. Reported, with how far to raise it.
 * - VAV-2 is the same box, clear above the ceiling.
 *
 * Synthetic, far from the campus and hidden in every other view.
 */

const FT = 304.8;
const IN = 25.4;
const X0 = 700_000;
const Y0 = 580_000;
const LENGTH_FT = 44;
const DEPTH_FT = 8;
const CEILING_FT = 9;
const WALL_FT = 14;
const LADDER_FT = 14;
/** Off the wall's face, to the middle of the rails. */
const LADDER_Y_FT = DEPTH_FT - 0.75;
const LADDER_X_FT = [5, 13, 21] as const;
const POST_X_FT = 28;
/** Two boxes that go above the ceiling, and how far each one's underside is over the ceiling's. */
const BOX_X_FT = [33.5, 40] as const;
const BOX_Y_FT = 5;
const BOX_OVER_CEILING_IN = [-3, 9] as const;

export const CEILING_CROSSINGS_SHEET = "sheet-a206-ceiling-crossings";
export const CEILING_CROSSINGS_GROUP = "group-a206-ceiling-crossings";
export const CEILING_CROSSINGS_IDS = {
  floor: ["a206-floor"],
  wall: ["a206-wall"],
  ceiling: ["a206-ceiling"],
  ladders: ["a206-ladder-1", "a206-ladder-2", "a206-ladder-3"],
  post: ["a206-post"],
  boxes: ["a206-box-1", "a206-box-2"],
} as const;
/** What the hard clash check reports against the ceiling. */
export const CEILING_CROSSINGS_FINDINGS: readonly string[] = [CEILING_CROSSINGS_IDS.ladders[0], CEILING_CROSSINGS_IDS.ladders[2], CEILING_CROSSINGS_IDS.boxes[0]];

const at = (xFt: number, yFt: number) => ({ x: Math.round(X0 + xFt * FT), y: Math.round(Y0 + yFt * FT) });
const rect = (x0: number, y0: number, x1: number, y1: number) => [at(x0, y0), at(x1, y0), at(x1, y1), at(x0, y1)];

const solid = (familyName: string, typeName: string, geometry: PartTypeDefinition["geometry"], size: [number, number]): PartTypeDefinition => ({
  familyName, typeName, category: "generic",
  typeParams: [], typeValues: {}, instanceParams: [], connectors: [], tagFields: ["mark"],
  geometry, symbol: [{ kind: "rect", center: [0, 0], size }], source: { kind: "builtin", libraryVersion: "showcase" },
});
/** 3/8 x 2-1/2 in. rails 20 in. wide over all, and a rung every foot. */
const LADDER = solid("Showcase fixed ladder", "20 in. x 14 ft", [
  ...[-1, 1].map((side) => ({ kind: "box" as const, center: [side * 9.8125 * IN, 0, (LADDER_FT * FT) / 2] as [number, number, number], size: [0.375 * IN, 2.5 * IN, LADDER_FT * FT] as [number, number, number] })),
  ...Array.from({ length: LADDER_FT - 1 }, (_, i) => ({ kind: "box" as const, center: [0, 0, (i + 1) * FT] as [number, number, number], size: [19.25 * IN, 0.75 * IN, 0.75 * IN] as [number, number, number] })),
], [20 * IN, 2.5 * IN]);
const POST = solid("Showcase post", "4 x 4", [{ kind: "box", center: [0, 0, (WALL_FT * FT) / 2], size: [4 * IN, 4 * IN, WALL_FT * FT] }], [4 * IN, 4 * IN]);
/** A 36 x 20 x 12 in. air terminal box whose type says it goes above the ceiling. */
const BOX: PartTypeDefinition = {
  ...solid("Showcase VAV box", "36 x 20 x 12", [{ kind: "box", center: [0, 0, 6 * IN], size: [36 * IN, 20 * IN, 12 * IN] }], [36 * IN, 20 * IN]),
  category: "mechanical_equipment", hosting: "ceiling_space",
};

export function showcaseCeilingCrossings(): readonly Command[] {
  const ids = CEILING_CROSSINGS_IDS, groupId = CEILING_CROSSINGS_GROUP, sheetId = CEILING_CROSSINGS_SHEET;
  const sectionId = "view-a206-section", planId = "view-a206-ceiling", threeDId = "view-a206-3d";
  const opening = (i: number, widthIn: number) => {
    const x = LADDER_X_FT[i] ?? 0;
    return rect(x - widthIn / 24, LADDER_Y_FT - 3 / 12, x + widthIn / 24, LADDER_Y_FT + 3 / 12);
  };
  const place = (partId: string, typeId: string, partType: PartTypeDefinition, xFt: number, yFt: number, mark: string, offsetMm = 0): Command => ({ type: "place_part", partId, typeId, partType, levelId: "L1", position: at(xFt, yFt), offsetMm, mark });
  const line = (text: string, bold = false) => ({ runs: [{ text, ...(bold ? { bold } : {}) }] });
  return [
    { type: "create_element", elementId: ids.floor[0], levelId: "L1", kind: "slab", values: { mark: "S-1" }, placement: { kind: "area", outline: rect(0, 0, LENGTH_FT, DEPTH_FT + 0.5) }, size: { thicknessMm: Math.round(6 * IN) } },
    { type: "create_element", elementId: ids.wall[0], levelId: "L1", kind: "wall", values: { mark: "W-1" }, placement: { kind: "line", start: at(0, DEPTH_FT + 0.25), end: at(LENGTH_FT, DEPTH_FT + 0.25) }, size: { thicknessMm: Math.round(6 * IN), heightMm: Math.round(WALL_FT * FT) } },
    { type: "create_ceiling", ceilings: [{ ceilingId: ids.ceiling[0], levelId: "L1", heightMm: Math.round(CEILING_FT * FT), form: "flat", outline: rect(0, 0, LENGTH_FT, DEPTH_FT), holes: [opening(1, 22), opening(2, 12)], grid: { spacingXMm: 4 * FT, spacingYMm: 2 * FT, origin: at(0, 0) } }] },
    ...ids.ladders.map((id, i) => place(id, "showcase.fixed-ladder", LADDER, LADDER_X_FT[i] ?? 0, LADDER_Y_FT, `L-${i + 1}`)),
    place(ids.post[0], "showcase.ceiling-post", POST, POST_X_FT, LADDER_Y_FT, "P-1"),
    ...ids.boxes.map((id, i) => place(id, "showcase.above-ceiling-box", BOX, BOX_X_FT[i] ?? 0, BOX_Y_FT, `VAV-${i + 1}`, CEILING_FT * FT + (BOX_OVER_CEILING_IN[i] ?? 0) * IN)),
    { type: "create_group", groupId, name: "A-206 Through the Ceiling", description: "Roof ladders, a post and two boxes at a lay-in ceiling, checked for what passes through it; shown only on A-206.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", groupId, ids: Object.values(ids).flat() },
    // Along the strip through the ceiling, looking north at the ladders on their wall.
    {
      type: "create_view", viewId: sectionId, name: "Section Along the Ladders", viewType: "section",
      crop: { min: { x: 0, y: -1.5 * FT }, max: { x: (LENGTH_FT + 2) * FT, y: 15.5 * FT } },
      props: { scale: 48, discipline: "architecture", groupDisplay: { [groupId]: "show" }, section: { start: at(-1, 2.5), end: at(LENGTH_FT + 1, 2.5), depthMm: Math.round(6.5 * FT), direction: 1 } },
    },
    ...([["L-1", LADDER_X_FT[0]], ["L-2", LADDER_X_FT[1]], ["L-3", LADDER_X_FT[2]], ["P-1", POST_X_FT], ["VAV-1", BOX_X_FT[0]], ["VAV-2", BOX_X_FT[1]]] as const).map(([text, x]): Command => ({
      type: "add_drawing_item", itemId: `tag-a206-${text.toLowerCase()}`, ownerId: sectionId, shape: "text", points: [{ x: (x + 1 + 1.2) * FT, y: 4.5 * FT }], text, textSize: 2.4,
    })),
    {
      type: "create_view", viewId: planId, name: "Ceiling and Its Openings", viewType: "ceiling_plan", crop: { min: at(-1, -1), max: at(LENGTH_FT + 1, DEPTH_FT + 1.5) },
      props: { level: "Level 1", scale: 48, discipline: "architecture", showReferenceDisciplines: ["architecture"], groupDisplay: { [groupId]: "show" } },
    },
    {
      type: "create_view", viewId: threeDId, name: "Ladders Through the Ceiling, 3D", viewType: "three_d", crop: { min: at(-2, -3), max: at(LENGTH_FT + 2, DEPTH_FT + 2) },
      props: { scale: 48, discipline: "architecture", groupDisplay: { [groupId]: "show" } },
    },
    { type: "set_3d_crop_box", viewId: threeDId, box: { center: { ...at(LENGTH_FT / 2, DEPTH_FT / 2), z: 7 * FT }, halfSize: { x: (LENGTH_FT / 2 + 2) * FT, y: 6 * FT, z: 8.5 * FT }, rotationDeg: 0 } },
    { type: "create_sheet", sheetId, number: "A-206", name: "THROUGH THE CEILING", discipline: "architecture", group: "Architectural", sortOrder: 206 },
    { type: "place_viewport", viewportId: "vp-a206-section", sheetId, viewId: sectionId, center: { x: 225, y: 125 } },
    { type: "place_viewport", viewportId: "vp-a206-ceiling", sheetId, viewId: planId, center: { x: 225, y: 285 } },
    { type: "place_viewport", viewportId: "vp-a206-3d", sheetId, viewId: threeDId, center: { x: 620, y: 285 } },
    {
      type: "create_text_note", itemId: "note-a206-ceiling", ownerId: sheetId, at: { x: 470, y: 60 }, width: 300, textSize: 3,
      paragraphs: [
        { runs: [{ text: "THROUGH THE CEILING", bold: true, size: 4.5 }] },
        line("L-1   WARNING   A 14 FT ROOF LADDER GOES THROUGH THE TILES. THE FINDING NAMES THE LADDER, THE CEILING, THE PLACE AND THE SMALLEST OPENING THAT FITS IT."),
        line("L-2   CLEAR   THE SAME LADDER THROUGH AN OPENING CUT FOR IT."),
        line("L-3   WARNING   THE OPENING IS THERE, BUT IT IS NARROWER THAN THE LADDER."),
        line("P-1   NOT REPORTED   A 4 IN. POST. A PLATE COVERS THE JOINT."),
        line("VAV-1   WARNING   ITS TYPE GOES ABOVE THE CEILING, BUT IT HANGS 3 IN. BELOW. THE FINDING SAYS HOW FAR TO RAISE IT."),
        line("VAV-2   CLEAR   THE SAME BOX ABOVE THE CEILING."),
        line("COORDINATION CHECK", true),
        line("The hard clash check compares each part, and each pipe or duct riser, with the ceiling's own plane, thickness and openings. The opening is measured from the thing's section at the ceiling, along its own sides. It is the smallest hole that passes it, so add room for the trim. Equipment whose type goes above the ceiling is reported however little of it shows below."),
        line("Lights, diffusers and devices made for a ceiling, structure, partitions, hangers and what runs inside a wall are left alone, and so is anything a cover plate hides (6 in. or less each way, which a project can change). A pipe or duct riser is listed as information, under its own rule."),
        line("The BIMScript example ceiling-crossings finds a ladder like L-1 and cuts its opening."),
      ],
    },
  ];
}
