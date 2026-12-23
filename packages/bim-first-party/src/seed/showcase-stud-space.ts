// SPDX-License-Identifier: Apache-2.0
import type { Command, PartTypeDefinition } from "@permitzip/bim-kernel";

/**
 * A-204: what stands inside a stud wall. Three 12 ft walls on Level 1, and
 * what `checks.clashes` says of a post, a header, a pipe and a recessed box:
 *
 * - W-1 is the gypsum partition, whose layer set marks its 3 5/8 in. layer as
 *   stud space. All four fit in the studs. Clear.
 * - W-2 is the same partition with a pipe too near one face and a box that
 *   reaches the far board. Two errors (`clash-hard`), each naming the layer it
 *   stands into.
 * - W-3 is concrete block with no layers stated. The pipe that fits in W-1
 *   meets it as a solid. Reported (`clash-hard`).
 *
 * Synthetic, far from the campus and hidden in every other view.
 */

const FT = 304.8;
const IN = 25.4;
const X0 = 700_000;
const Y0 = 505_000;
const LENGTH_FT = 12;
/** From one wall's centre line to the next, southward. */
const PITCH_FT = 3;
const PARTITION = 124;
const BLOCK = Math.round(7.625 * IN);
const HEIGHT = Math.round(10 * FT);

export const STUD_SPACE_SHEET = "sheet-a204-studs";
export const STUD_SPACE_GROUP = "group-a204-studs";
export const STUD_SPACE_IDS = {
  walls: ["a204-wall-1", "a204-wall-2", "a204-wall-3"],
  posts: ["a204-post-1"],
  headers: ["a204-header-1"],
  pipes: ["a204-pipe-1-s1", "a204-pipe-2-s1", "a204-pipe-3-s1"],
  boxes: ["a204-box-1", "a204-box-2"],
} as const;
/** The clashes on the strip, as sorted element ids. */
export const STUD_SPACE_FINDINGS: readonly (readonly [rule: string, ids: readonly string[]])[] = [
  ["clash-hard", ["a204-box-2", "a204-wall-2"]],
  ["clash-hard", ["a204-pipe-2-s1", "a204-wall-2"]],
  ["clash-hard", ["a204-pipe-3-s1", "a204-wall-3"]],
];

const at = (xFt: number, wall: number, yIn = 0) => ({ x: Math.round(X0 + xFt * FT), y: Math.round(Y0 - wall * PITCH_FT * FT + yIn * IN) });

/** A box let into a wall from its face, `depthIn` deep, behind a thin plate. */
function boxType(depthIn: number): PartTypeDefinition {
  const depth = depthIn * IN;
  return {
    familyName: "Showcase recessed box", typeName: `${depthIn} in. deep`, category: "generic", hosting: "wall_face",
    typeParams: [], typeValues: {}, instanceParams: [], connectors: [], tagFields: ["mark"],
    geometry: [
      { kind: "box", center: [0, -depth / 2, 0], size: [8 * IN, depth, 8 * IN] },
      { kind: "box", center: [0, 2, 0], size: [10 * IN, 4, 10 * IN] },
    ],
    symbol: [{ kind: "rect", center: [0, -depth / 2], size: [8 * IN, depth] }],
    source: { kind: "builtin", libraryVersion: "showcase" },
  };
}

export function showcaseStudSpace(): readonly Command[] {
  const ids = STUD_SPACE_IDS;
  const groupId = STUD_SPACE_GROUP, sheetId = STUD_SPACE_SHEET;
  const planId = "view-a204-plan";
  const wall = (i: number, id: string): Command => ({
    type: "create_element", elementId: id, levelId: "L1", kind: "wall",
    values: i < 2
      ? { mark: `W-${i + 1}`, "material.layer_set": "architecture.int_partition_gypsum", "material.exterior_side": "left", "architecture.is_external": false }
      : { mark: `W-${i + 1}`, "material.id": "architecture.cmu_concrete", "architecture.is_external": false },
    placement: { kind: "line", start: at(0, i), end: at(LENGTH_FT, i) }, size: { thicknessMm: i < 2 ? PARTITION : BLOCK, heightMm: HEIGHT },
  });
  /** A pipe along the wall at 4 ft, `yIn` off its centre line. */
  const pipe = (i: number, yIn: number): Command => ({
    type: "route_run", idPrefix: `a204-pipe-${i + 1}`, levelId: "L1", domain: "pipe", size: { shape: "pipe", nominalMm: IN, material: "copper" }, elevationMm: Math.round(3.5 * FT),
    system: { id: "sys-a204-cond", kind: "condensate", name: "A-204 condensate" }, points: [at(3, i, yIn), at(8, i, yIn)],
  });
  const box = (i: 0 | 1, depthIn: number): Command => ({
    type: "place_part", partId: ids.boxes[i], typeId: `showcase.recessed-box-${depthIn}`, partType: boxType(depthIn), levelId: "L1",
    position: { ...at(10, i), y: at(10, i).y - PARTITION / 2 }, offsetMm: Math.round(3.5 * FT), mark: `BX-${i + 1}`,
    host: { kind: "wall_face", elementId: ids.walls[i], stationMm: at(10, i).x - X0, side: -1, faceOffsetMm: 0 },
  });
  // 7 ft clear below, on the studs' centre line.
  const headerTop = Math.round(7 * FT + 9.25 * IN);
  const headerLine = { kind: "line", start: at(4, 0), end: at(8, 0) } as const;
  const crop = { min: at(-1, 2, -18), max: at(LENGTH_FT + 1, 0, 18) };
  const line = (text: string, bold = false) => ({ runs: [{ text, ...(bold ? { bold } : {}) }] });
  return [
    ...ids.walls.map((id, i) => wall(i, id)),
    { type: "create_element", elementId: ids.posts[0], levelId: "L1", kind: "column", material: "timber", values: { mark: "BUP-1" }, placement: { kind: "point", position: at(1.5, 0) }, size: { widthMm: Math.round(3.5 * IN), depthMm: Math.round(3.5 * IN), heightMm: HEIGHT } },
    { type: "create_element", elementId: ids.headers[0], levelId: "L1", kind: "beam", values: { mark: "HDR-1" }, placement: headerLine, size: { widthMm: Math.round(3 * IN), depthMm: Math.round(9.25 * IN) } },
    { type: "set_element_placement", elementId: ids.headers[0], placement: { ...headerLine, levelId: "L1", lateral: "center", vertical: "top", startOffsetMm: headerTop, endOffsetMm: headerTop } },
    pipe(0, 0),
    pipe(1, 1.5),
    pipe(2, 0),
    box(0, 3),
    box(1, 4.5),
    { type: "create_group", groupId, name: "A-204 Stud Space", description: "A post, a header, pipes and recessed boxes in two stud walls and a block wall, checked for what fits between the studs; shown only on A-204.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", groupId, ids: Object.values(ids).flat() },
    {
      type: "create_view", viewId: planId, name: "Stud Space Plan", viewType: "floor_plan", crop,
      props: { level: "Level 1", scale: 8, discipline: "mechanical", detailLevel: "fine", groupDisplay: { [groupId]: "show" } },
    },
    ...([["BUP-1", 1.5, 0, 6], ["CD-1", 5.5, 0, 6.5], ["HDR-1", 7.5, 0, 6.5], ["CD-2", 5.5, 1, 6.5], ["CD-3", 5.5, 2, 7.5], ["W-1", 0.3, 0, -7], ["W-2", 0.3, 1, -7], ["W-3", 0.3, 2, -8.5]] as const).map(([text, x, i, y]): Command => ({
      type: "add_drawing_item", itemId: `tag-a204-${text.toLowerCase()}`, ownerId: planId, shape: "text", points: [at(x, i, y)], text, textSize: 2.4,
    })),
    { type: "create_sheet", sheetId, number: "A-204", name: "INSIDE A STUD WALL", discipline: "architecture", group: "Architectural", sortOrder: 204 },
    { type: "place_viewport", viewportId: "vp-a204-plan", sheetId, viewId: planId, center: { x: 292, y: 230 } },
    {
      type: "create_text_note", itemId: "note-a204-studs", ownerId: sheetId, at: { x: 580, y: 75 }, width: 205, textSize: 3,
      paragraphs: [
        { runs: [{ text: "INSIDE A STUD WALL", bold: true, size: 4.5 }] },
        line("W-1   CLEAR   POST BUP-1, HEADER HDR-1 (THE LINE OVER CD-1, 7 FT UP), PIPE CD-1 AND RECESSED BOX BX-1 FIT IN THE 3 5/8 IN. STUD LAYER."),
        line("W-2   ERROR   PIPE CD-2 IS TOO NEAR THE FACE. BOX BX-2 REACHES THE FAR BOARD. EACH FINDING SAYS HOW FAR, AND INTO WHICH LAYER."),
        line("W-3   ERROR   BLOCK IS SOLID, SO PIPE CD-3 MEETS THE WALL."),
        line("COORDINATION CHECK", true),
        line("A wall has stud space where a layer of its layer set says so (studSpace). Anything that crosses the wall, and any wall that states no stud space, is checked as a solid."),
        line("Holes and notches in studs and plates aren't checked. The BIMScript example wall-stud-space finds a post and a pipe like these and fixes both."),
      ],
    },
  ];
}
