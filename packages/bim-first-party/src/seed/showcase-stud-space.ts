// SPDX-License-Identifier: Apache-2.0
import { WALL_RECESS_PARAMS, type Command, type PartTypeDefinition } from "@permitzip/bim-kernel";

/**
 * A-204: what stands inside a wall. Four 12 ft walls on Level 1, and what
 * `checks.clashes` says of a post, a header, a pipe and a recessed box:
 *
 * - W-1 is the gypsum partition, whose layer set marks its 3 5/8 in. layer as
 *   stud space. All four fit in the studs. A drain arm (CD-4) comes in through
 *   its south face and turns down in the studs. Clear.
 * - W-2 is the same partition with a pipe too near one face and a box that
 *   reaches the far board. Two errors (`clash-hard`), each naming the layer it
 *   stands into. A riser (CD-5) at its east end comes out of the studs there.
 *   A third, saying by how much.
 * - W-3 is concrete block with no layers stated. The pipe that fits in W-1
 *   meets it as a solid. Reported (`clash-hard`). Pipe CD-6 crosses it in
 *   sleeve SL-1, which is cast into it (`set_cast_in`) and comes out at both
 *   faces. Clear, and listed as a penetration to seal.
 * - W-4 is block with a sloped top, its boxes in the 3 in. pockets their type
 *   declares. BX-3 is on the face. Clear. BX-4 is set 1/2 in. in from the
 *   face. Reported (`clash-hard`) as 1/2 in. past its pocket.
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
/** The roof W-4's top follows rises 6 ft from its Level 2 eave along the wall, and the wall stops this far under it. */
const UNDER_ROOF_FT = 7;
const POCKET_IN = 3;

export const STUD_SPACE_SHEET = "sheet-a204-studs";
export const STUD_SPACE_GROUP = "group-a204-studs";
export const STUD_SPACE_IDS = {
  walls: ["a204-wall-1", "a204-wall-2", "a204-wall-3", "a204-wall-4"],
  roofs: ["a204-roof-4"],
  posts: ["a204-post-1"],
  headers: ["a204-header-1"],
  pipes: ["a204-pipe-1-s1", "a204-pipe-2-s1", "a204-pipe-3-s1", "a204-pipe-4-s1", "a204-pipe-4-f1", "a204-pipe-4-s2", "a204-pipe-5-s1", "a204-pipe-6-s1"],
  sleeves: ["a204-sleeve-1"],
  boxes: ["a204-box-1", "a204-box-2", "a204-box-3", "a204-box-4"],
} as const;
/** The clashes on the strip, as sorted element ids. */
export const STUD_SPACE_FINDINGS: readonly (readonly [rule: string, ids: readonly string[]])[] = [
  ["clash-hard", ["a204-box-2", "a204-wall-2"]],
  ["clash-hard", ["a204-box-4", "a204-wall-4"]],
  ["clash-hard", ["a204-pipe-2-s1", "a204-wall-2"]],
  ["clash-hard", ["a204-pipe-3-s1", "a204-wall-3"]],
  ["clash-hard", ["a204-pipe-5-s1", "a204-wall-2"]],
];

const at = (xFt: number, wall: number, yIn = 0) => ({ x: Math.round(X0 + xFt * FT), y: Math.round(Y0 - wall * PITCH_FT * FT + yIn * IN) });

/** A box let into a wall from its face, `depthIn` deep, behind a thin plate. `pocket`: its type declares the recess it needs. */
function boxType(depthIn: number, pocket: boolean): PartTypeDefinition {
  const depth = depthIn * IN;
  return {
    familyName: "Showcase recessed box", typeName: `${depthIn} in. deep${pocket ? ", own pocket" : ""}`, category: "generic", hosting: "wall_face",
    typeParams: pocket ? [...WALL_RECESS_PARAMS] : [],
    typeValues: pocket ? { wall_recess_width: 8 * IN, wall_recess_height: 8 * IN, wall_recess_depth: depth } : {}, instanceParams: [], connectors: [], tagFields: ["mark"],
    geometry: [
      { kind: "box", center: [0, -depth / 2, 0], size: [8 * IN, depth, 8 * IN] },
      { kind: "box", center: [0, 2, 0], size: [10 * IN, 4, 10 * IN] },
    ],
    symbol: [{ kind: "rect", center: [0, -depth / 2], size: [8 * IN, depth] }],
    source: { kind: "builtin", libraryVersion: "showcase" },
  };
}

/** A 5 in. tube with a 4 1/2 in. bore, an inch out of each face of the block, along its own height until it is laid on its side. */
function sleeveType(): PartTypeDefinition {
  const long = BLOCK + 2 * IN;
  const ring = (id: string, radius: number) => ({
    id, name: id, plane: "base", points: [{ id: `${id}_centre`, u: 0, v: 0 }],
    entities: [{ kind: "circle" as const, id: `${id}_ring`, center: `${id}_centre`, radius }],
    constraints: [{ kind: "fix" as const, point: `${id}_centre`, u: 0, v: 0 }],
  });
  return {
    familyName: "Showcase wall sleeve", typeName: "5 in.", category: "generic",
    typeParams: [], typeValues: {}, instanceParams: [], connectors: [], tagFields: ["mark"], geometry: [], symbol: [],
    model: {
      id: "sleeve", referencePlanes: [], planDisplay: "model", types: [], sketches: [ring("outside", 2.5 * IN), ring("bore", 2.25 * IN)],
      features: [
        { kind: "extrude", id: "stock", name: "Stock", operation: "join", sketch: "outside", start: -long / 2, end: long / 2 },
        { kind: "extrude", id: "through", name: "Bore", operation: "cut", sketch: "bore", start: -long / 2 - 1, end: long / 2 + 1 },
      ],
    },
    source: { kind: "builtin", libraryVersion: "showcase" },
  };
}

export function showcaseStudSpace(): readonly Command[] {
  const ids = STUD_SPACE_IDS;
  const groupId = STUD_SPACE_GROUP, sheetId = STUD_SPACE_SHEET;
  const planId = "view-a204-plan", elevationId = "view-a204-elevation";
  const wall = (i: number, id: string): Command => ({
    type: "create_element", elementId: id, levelId: "L1", kind: "wall",
    values: i < 2
      ? { mark: `W-${i + 1}`, "material.layer_set": "architecture.int_partition_gypsum", "material.exterior_side": "left", "architecture.is_external": false }
      : { mark: `W-${i + 1}`, "material.id": "architecture.cmu_concrete", "architecture.is_external": false },
    placement: { kind: "line", start: at(0, i), end: at(LENGTH_FT, i) },
    ...(i < 3 ? { size: { thicknessMm: i < 2 ? PARTITION : BLOCK, heightMm: HEIGHT } }
      : { size: { thicknessMm: BLOCK }, topSurface: { to: "roof", elementId: ids.roofs[0], offsetMm: -Math.round(UNDER_ROOF_FT * FT) } }),
  });
  /** A pipe along the wall at 4 ft, `yIn` off its centre line. */
  const pipe = (i: number, yIn: number): Command => ({
    type: "route_run", idPrefix: `a204-pipe-${i + 1}`, levelId: "L1", domain: "pipe", size: { shape: "pipe", nominalMm: IN, material: "copper" }, elevationMm: Math.round(3.5 * FT),
    system: { id: "sys-a204-cond", kind: "condensate", name: "A-204 condensate" }, points: [at(3, i, yIn), at(8, i, yIn)],
  });
  /** A 1 in. pipe that turns or stands: points with their height over the floor, ft. */
  const upright = (n: 4 | 5 | 6, points: readonly (readonly [at: ReturnType<typeof at>, zFt: number])[]): Command => ({
    type: "route_run", idPrefix: `a204-pipe-${n}`, levelId: "L1", domain: "pipe", size: { shape: "pipe", nominalMm: IN, material: "copper" }, elevationMm: Math.round((points[0]?.[1] ?? 0) * FT),
    system: { id: "sys-a204-cond", kind: "condensate", name: "A-204 condensate" }, points: points.map(([p, zFt]) => ({ ...p, elevationMm: Math.round(zFt * FT) })),
  });
  const box = (n: 0 | 1 | 2 | 3, i: 0 | 1 | 3, xFt: number, depthIn: number, inIn = 0): Command => ({
    type: "place_part", partId: ids.boxes[n], typeId: `showcase.recessed-box-${depthIn}${i === 3 ? "-pocket" : ""}`, partType: boxType(depthIn, i === 3), levelId: "L1",
    position: at(xFt, i), offsetMm: Math.round(3.5 * FT), mark: `BX-${n + 1}`,
    host: { kind: "wall_face", elementId: ids.walls[i], stationMm: at(xFt, i).x - X0, side: -1, faceOffsetMm: -inIn * IN },
  });
  // 7 ft clear below, on the studs' centre line.
  const headerTop = Math.round(7 * FT + 9.25 * IN);
  const headerLine = { kind: "line", start: at(4, 0), end: at(8, 0) } as const;
  const crop = { min: at(-1, 3, -18), max: at(LENGTH_FT + 1, 0, 18) };
  const line = (text: string, bold = false) => ({ runs: [{ text, ...(bold ? { bold } : {}) }] });
  const roofAt = (xFt: number, yIn: number) => at(xFt, 3, yIn);
  return [
    {
      type: "create_element", elementId: ids.roofs[0], levelId: "L2", kind: "architecture.roof",
      values: { mark: "R-4", "architecture.roof_form": "shed", "architecture.slope_rise": 0.5, "architecture.slope_direction_deg": 0 },
      placement: { kind: "area", outline: [roofAt(0, -12), roofAt(LENGTH_FT, -12), roofAt(LENGTH_FT, 12), roofAt(0, 12)] }, size: { thicknessMm: Math.round(8 * IN) },
    },
    ...ids.walls.map((id, i) => wall(i, id)),
    { type: "create_element", elementId: ids.posts[0], levelId: "L1", kind: "column", material: "timber", values: { mark: "BUP-1" }, placement: { kind: "point", position: at(1.5, 0) }, size: { widthMm: Math.round(3.5 * IN), depthMm: Math.round(3.5 * IN), heightMm: HEIGHT } },
    { type: "create_element", elementId: ids.headers[0], levelId: "L1", kind: "beam", values: { mark: "HDR-1" }, placement: headerLine, size: { widthMm: Math.round(3 * IN), depthMm: Math.round(9.25 * IN) } },
    { type: "set_element_placement", elementId: ids.headers[0], placement: { ...headerLine, levelId: "L1", lateral: "center", vertical: "top", startOffsetMm: headerTop, endOffsetMm: headerTop } },
    pipe(0, 0),
    pipe(1, 1.5),
    pipe(2, 0),
    upright(4, [[at(11.3, 0, -14), 1.5], [at(11.3, 0), 1.5], [at(11.3, 0), 0.25]]),
    upright(5, [[at(LENGTH_FT - 0.25 / 12, 1), 8], [at(LENGTH_FT - 0.25 / 12, 1), 1]]),
    upright(6, [[at(10, 2, -14), 3.5], [at(10, 2, 14), 3.5]]),
    { type: "place_part", partId: ids.sleeves[0], typeId: "showcase.wall-sleeve-5", partType: sleeveType(), levelId: "L1", position: at(10, 2), offsetMm: Math.round(3.5 * FT), rotationDeg: 90, mount: "on_side", mark: "SL-1" },
    { type: "set_cast_in", partIds: [ids.sleeves[0]], hostId: ids.walls[2] },
    box(0, 0, 10, 3),
    box(1, 1, 10, 4.5),
    box(2, 3, 4, POCKET_IN),
    box(3, 3, 8, POCKET_IN, 0.5),
    { type: "create_group", groupId, name: "A-204 Stud Space", description: "A post, a header, pipes and recessed boxes in two stud walls and two block walls, checked for what fits; shown only on A-204.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", groupId, ids: Object.values(ids).flat() },
    {
      type: "create_view", viewId: planId, name: "Stud Space Plan", viewType: "floor_plan", crop,
      props: { level: "Level 1", scale: 8, discipline: "mechanical", detailLevel: "fine", groupDisplay: { [groupId]: "show" } },
    },
    // Looking north. BX-4's plate is behind the face, so only BX-3 shows.
    {
      type: "create_view", viewId: elevationId, name: "South Face of W-4", viewType: "elevation",
      crop: { min: { x: 0, y: -1 * FT }, max: { x: (LENGTH_FT + 4) * FT, y: 11.7 * FT } },
      props: { scale: 24, discipline: "architecture", groupDisplay: { [groupId]: "show" }, section: { start: at(-1, 3, -18), end: at(LENGTH_FT + 1, 3, -18), depthMm: Math.round(2.5 * FT), direction: 1 } },
    },
    ...([["W-4", 6, 6.5], ["BX-3", 4, 4.5]] as const).map(([text, x, y]): Command => ({
      type: "add_drawing_item", itemId: `tag-a204-elevation-${text.toLowerCase()}`, ownerId: elevationId, shape: "text", points: [{ x: (x + 1) * FT, y: y * FT }], text, textSize: 2.4,
    })),
    ...([["BUP-1", 1.5, 0, 6], ["CD-1", 5.5, 0, 6.5], ["HDR-1", 7.5, 0, 6.5], ["CD-2", 5.5, 1, 6.5], ["CD-3", 5.5, 2, 7.5], ["CD-4", 11.45, 0, -10], ["CD-5", 11.6, 1, 6.5], ["CD-6 IN SL-1", 10.15, 2, 8], ["W-1", 0.3, 0, -7], ["W-2", 0.3, 1, -7], ["W-3", 0.3, 2, -8.5], ["W-4", 0.3, 3, -8.5]] as const).map(([text, x, i, y]): Command => ({
      type: "add_drawing_item", itemId: `tag-a204-${text.toLowerCase()}`, ownerId: planId, shape: "text", points: [at(x, i, y)], text, textSize: 2.4,
    })),
    { type: "create_sheet", sheetId, number: "A-204", name: "INSIDE A WALL", discipline: "architecture", group: "Architectural", sortOrder: 204 },
    { type: "place_viewport", viewportId: "vp-a204-plan", sheetId, viewId: planId, center: { x: 292, y: 287 } },
    { type: "place_viewport", viewportId: "vp-a204-elevation", sheetId, viewId: elevationId, center: { x: 682, y: 330 } },
    {
      type: "create_text_note", itemId: "note-a204-studs", ownerId: sheetId, at: { x: 580, y: 75 }, width: 205, textSize: 3,
      paragraphs: [
        { runs: [{ text: "INSIDE A WALL", bold: true, size: 4.5 }] },
        line("W-1   CLEAR   POST BUP-1, HEADER HDR-1 (THE LINE OVER CD-1, 7 FT UP), PIPE CD-1 AND RECESSED BOX BX-1 FIT IN THE 3 5/8 IN. STUD LAYER. DRAIN ARM CD-4 COMES IN THROUGH ONE FACE AND TURNS DOWN IN THE STUDS."),
        line("W-2   ERROR   PIPE CD-2 IS TOO NEAR THE FACE. BOX BX-2 REACHES THE FAR BOARD. RISER CD-5 COMES OUT OF THE WALL'S END. EACH FINDING SAYS HOW FAR, AND INTO WHAT."),
        line("W-3   ERROR   BLOCK IS SOLID, SO PIPE CD-3 MEETS THE WALL. PIPE CD-6 IS CLEAR: ITS SLEEVE SL-1 IS CAST INTO W-3 AND COMES OUT AT BOTH FACES. IT IS LISTED TO SEAL."),
        line("W-4   BLOCK UNDER A SLOPED TOP. ITS BOXES STATE THEIR OWN 3 IN. DEEP POCKET. BX-3   CLEAR   ON THE FACE. BX-4   ERROR   SET 1/2 IN. IN, SO THE FINDING SAYS 1/2 IN. PAST ITS POCKET."),
        line("COORDINATION CHECK", true),
        line("A wall has stud space where a layer of its layer set says so (studSpace). Anything that goes on out of the far face, and any wall that states no stud space, is checked as a solid."),
        line("Holes and notches in studs and plates aren't checked. The BIMScript example wall-stud-space finds a post and a pipe like these and fixes both."),
      ],
    },
  ];
}
