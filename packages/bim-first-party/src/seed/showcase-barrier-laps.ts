// SPDX-License-Identifier: Apache-2.0
import { commandSchema, OPENING_ACCESSORY_PARAM, OPENING_SILL_KEY, type Command, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { SHOWCASE_CEILING_LEVEL } from "./branch-merge-into-showcase";

/**
 * A-207: how two window openings are flashed, from real pieces. The wall's
 * outer layer is the sheet that keeps water and air out; the sill, jamb and
 * head flashings are parts. Records say what each piece keeps out, which goes over which and
 * how the other edges stop (`architecture.state_barriers`), and the checks
 * measure the laps from the bodies.
 *
 * - RO-1 sheds: sill over the wall sheet, jambs over the sill, head over the
 *   jambs, and the wall sheet laid down over the head last. Clear.
 * - RO-2 has its sill flashing behind the wall sheet, and nothing seals that
 *   lap. Two findings (`barrier-reversed-lap`, `barrier-lap-not-sealed`).
 *
 * The windows and the cladding are left off so the pieces show. The 4 in.
 * laps are this sample's own. Synthetic, far from the campus and hidden in every other view.
 */

const FT = 304.8;
const IN = 25.4;
const X0 = 700_000;
const Y0 = 640_000;
/** A sheet is 0.04 in. thick, and every flashing's leg on the wall is 4 in. */
const SHEET = 0.04, LEG = 4;
const WALL_IN = 6 + SHEET;
const OPENINGS_FT = [4, 11] as const;
const SILL_FT = 3, HEAD_FT = 7, WIDTH_IN = 36;

export const BARRIER_SHEET = "sheet-a207-barriers";
export const BARRIER_GROUP = "group-a207-barriers";
export const BARRIER_IDS = {
  walls: ["a207-wall"],
  openings: ["a207-opening-1", "a207-opening-2"],
  sills: ["a207-sill-1", "a207-sill-2"],
  jambs: ["a207-jamb-1w", "a207-jamb-1e", "a207-jamb-2w", "a207-jamb-2e"],
  heads: ["a207-head-1", "a207-head-2"],
} as const;
/** What the checks find on the sheet: the rule and the lap it is about. */
export const BARRIER_FINDINGS = [["barrier-reversed-lap", "a207-lap-sill-2"], ["barrier-lap-not-sealed", "a207-lap-sill-2"]] as const;

const at = (xFt: number, yIn = 0) => ({ x: X0 + xFt * FT, y: Y0 + yIn * IN });

/** One flat leaf, seen from the side (x out of the wall, z up, in inches) and pushed along the wall, west to east. */
interface Leaf { readonly id: string; readonly side: readonly (readonly [number, number])[]; readonly along: readonly [number, number] }
const upright = (id: string, x: number, z: readonly [number, number], along: Leaf["along"]): Leaf => ({ id, side: [[x, z[0]], [x + SHEET, z[0]], [x + SHEET, z[1]], [x, z[1]]], along });
const sloped = (id: string, a: readonly [number, number], b: readonly [number, number], along: Leaf["along"]): Leaf => ({ id, side: [a, b, [b[0], b[1] + SHEET], [a[0], a[1] + SHEET]], along });

/** A bent sheet, one body for each flat leaf, mounted on the face of the wall. Its opening is the one it is mounted at, so it may turn into it. */
function flashing(familyName: string, typeName: string, material: string, leaves: readonly Leaf[]): PartTypeDefinition {
  const mm = (inches: number) => Math.round(inches * IN * 1000) / 1000;
  const lines = leaves.map((leaf) => ({ ...leaf, corners: leaf.side.map(([x, z], i) => ({ id: `${leaf.id}_p${i}`, u: mm(x), v: mm(z) })) }));
  return {
    familyName, typeName, category: "generic", hosting: "wall_face", typeParams: [OPENING_ACCESSORY_PARAM], typeValues: { [OPENING_ACCESSORY_PARAM.name]: true }, instanceParams: [], connectors: [], geometry: [], symbol: [], tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "showcase" },
    model: {
      schema: 2, id: "flashing", referencePlanes: [], symbols: [], planDisplay: "model", types: [],
      sketches: lines.map((l) => ({
        id: `${l.id}_s`, name: l.id, plane: "center_lr", points: l.corners,
        entities: l.corners.map((p, i) => ({ kind: "line", id: `${l.id}_e${i}`, a: p.id, b: `${l.id}_p${(i + 1) % l.corners.length}` })),
        constraints: l.corners.map(({ id, u, v }) => ({ kind: "fix", point: id, u, v })),
      })),
      profiles: lines.map((l) => ({ id: `${l.id}_o`, name: l.id, sketch: `${l.id}_s`, outer: { edges: l.corners.map((_, i) => `${l.id}_e${i}`) } })),
      // Facing the wall from outside, a mounted part's x runs west.
      features: lines.map((l) => ({ kind: "extrude", id: l.id, name: l.id, operation: "join", material, profile: `${l.id}_o`, start: mm(-l.along[1]), end: mm(-l.along[0]) })),
    },
  };
}

const HALF = WIDTH_IN / 2, TALL = (HEAD_FT - SILL_FT) * 12;
const OPENING = [-HALF, HALF] as const, WIDE = [-HALF - LEG, HALF + LEG] as const;
const MEMBRANE = "project.a207_flashing", METAL = "project.a207_metal", WRB = "project.a207_wall_sheet", PLYWOOD = "project.a207_plywood", STUDS = "project.a207_studs";
const sill = (typeName: string, front: number) => flashing("Showcase sill flashing", typeName, MEMBRANE, [
  upright("front_leg", front, [-LEG, 0], WIDE), sloped("pan", [0, 0], [-5, 0.5], OPENING), upright("back_dam", -5 - SHEET, [0.5, 1.5], OPENING),
]);
const jamb = (typeName: string, side: 1 | -1) => flashing("Showcase jamb flashing", typeName, MEMBRANE, [
  upright("face_leg", SHEET, [-3, TALL + 1], side === 1 ? [0, LEG] : [-LEG, 0]),
  { id: "return_leg", side: [[2 * SHEET, SHEET], [-5, 0.5 + SHEET], [-5, TALL], [2 * SHEET, TALL]], along: side === 1 ? [-SHEET, 0] : [0, SHEET] },
]);
const TYPES = {
  "showcase.sill-over": sill("Over the wall sheet", 0),
  "showcase.sill-behind": sill("Behind the wall sheet", -2 * SHEET),
  "showcase.jamb-west": jamb("West", -1),
  "showcase.jamb-east": jamb("East", 1),
  "showcase.head": flashing("Showcase head flashing", "Drip cap", METAL, [upright("back_leg", 2 * SHEET, [0, LEG], WIDE), sloped("cap", [2 * SHEET, 0], [1.5, -0.25], WIDE), upright("drip", 1.5, [-0.75, -0.25 + SHEET], WIDE)]),
} as const;

/** What each window's pieces keep out, their laps and how the other edges stop. */
function stated(n: 1 | 2): Command {
  const i = n - 1, wall = BARRIER_IDS.walls[0], opening = BARRIER_IDS.openings[i] ?? "";
  const pieces = { wrb: "a207-piece-wrb", sill: `a207-piece-sill-${n}`, west: `a207-piece-jamb-${n}w`, east: `a207-piece-jamb-${n}e`, head: `a207-piece-head-${n}` };
  const basis = "Sample detail";
  const lap = (id: string, over: string, under: string, inches: number, bond: string, foldedBack = false) => ({ id: `a207-lap-${id}`, over, under, requiredMm: inches * IN, basis, bond, ...(foldedBack ? { foldedBack } : {}) });
  const command: object = {
    type: "architecture.state_barriers",
    pieces: [
      ...(n === 1 ? [{ id: pieces.wrb, element: wall, layer: WRB, controls: ["water", "air"], name: "Wall sheet" }] : []),
      { id: pieces.sill, element: BARRIER_IDS.sills[i], controls: ["water", "air"], substrate: wall, name: `RO-${n} sill flashing` },
      { id: pieces.west, element: BARRIER_IDS.jambs[2 * i], controls: ["water", "air"], substrate: wall, name: `RO-${n} west jamb flashing` },
      { id: pieces.east, element: BARRIER_IDS.jambs[2 * i + 1], controls: ["water", "air"], substrate: wall, name: `RO-${n} east jamb flashing` },
      { id: pieces.head, element: BARRIER_IDS.heads[i], controls: ["water"], substrate: wall, name: `RO-${n} head flashing` },
    ],
    laps: [
      n === 1 ? lap("sill-1", pieces.sill, pieces.wrb, LEG, "adhered") : lap("sill-2", pieces.wrb, pieces.sill, LEG, "loose"),
      ...[pieces.west, pieces.east].flatMap((j, k) => [
        lap(`jamb-${n}${k}-wall`, j, pieces.wrb, LEG, "adhered"), lap(`jamb-${n}${k}-sill`, j, pieces.sill, 3, "adhered"), lap(`jamb-${n}${k}-head`, pieces.head, j, 1, "loose"),
      ]),
      lap(`head-${n}`, pieces.wrb, pieces.head, LEG, "loose", true),
    ],
    ends: [
      ...(n === 1 ? [
        { id: "a207-end-wrb-bottom", piece: pieces.wrb, edges: ["bottom"], end: "open_to_drain", basis },
        { id: "a207-end-wrb", piece: pieces.wrb, edges: ["top", "start", "end"], end: "termination_bar", basis: "Edge of the sample wall" },
      ] : []),
      { id: `a207-end-sill-${n}`, piece: pieces.sill, edges: ["top"], end: "sealed", to: opening, basis },
      ...[pieces.west, pieces.east].map((piece, k) => ({ id: `a207-end-jamb-${n}${k}`, piece, edges: ["in", "top"], end: "sealed", to: opening, basis })),
      { id: `a207-end-head-${n}`, piece: pieces.head, edges: ["bottom"], end: "drip_edge" },
      { id: `a207-end-head-dams-${n}`, piece: pieces.head, edges: ["start", "end"], end: "end_dam", basis },
    ],
  };
  return command as Command; // the Architecture add-on's own command, checked by its schema when it runs
}

export function showcaseBarrierLaps(): readonly Command[] {
  const ids = BARRIER_IDS, groupId = BARRIER_GROUP, sheetId = BARRIER_SHEET;
  const show = { discipline: "architecture", groupDisplay: { [groupId]: "show" } } as const;
  const material = (id: string, name: string, color: string, pattern?: "wood" | "metal" | "insulation"): Command =>
    commandSchema.parse({ type: "save_catalog_entry", entry: { type: "material", id, name, category: "membrane", color, ...(pattern ? { pattern } : {}) } });
  const place = (partId: string, typeId: keyof typeof TYPES, xFt: number, zFt: number, mark: string): Command =>
    ({ type: "place_part", partId, typeId, levelId: "L1", position: at(xFt, -WALL_IN / 2), offsetMm: zFt * FT, mark, host: { kind: "wall_face", elementId: BARRIER_IDS.walls[0], stationMm: xFt * FT, side: -1 } });
  const section = (viewId: string, name: string, xFt: number, zIn: readonly [number, number]): Command => ({
    type: "create_view", viewId, name, viewType: "section",
    crop: { min: { x: 9.5 * IN, y: zIn[0] * IN }, max: { x: 17.5 * IN, y: zIn[1] * IN } },
    // Looking east, the weather side on the right.
    // The building's ceiling levels run past the head and mean nothing here.
    props: { ...show, scale: 1, detailLevel: "fine", cutFill: "material", hiddenElementIds: ["L1_CLG", SHOWCASE_CEILING_LEVEL], section: { start: at(xFt, 12), end: at(xFt, -12), direction: 1, depthMm: 100 } },
  });
  type Spot = { readonly x: number; readonly y: number; readonly z: number };
  const look = (viewId: string, name: string, camera: { readonly eye: Spot; readonly target: Spot }, crop: { readonly center: Spot; readonly halfSize: Spot }): Command => ({
    type: "create_3d_view", viewId, name, projection: "perspective", showCropBox: false, camera: { ...camera, up: { x: 0, y: 0, z: 1 }, fovDeg: 42, orthoHeightMm: 3000 }, cropBox: { ...crop, rotationDeg: 0 },
  });
  const tag = (viewId: string, n: number, elementId: string, x: number, z: number): Command => ({
    type: "add_drawing_item", itemId: `tag-${viewId}-${n}`, ownerId: viewId, shape: "tag", points: [{ x: x * IN, y: z * IN }], tag: { elementId, template: "mark", leader: false },
  });
  const line = (text: string, bold = false) => ({ runs: [{ text, ...(bold ? { bold } : {}) }] });
  const views = { sill1: "view-a207-sill-1", sill2: "view-a207-sill-2", head: "view-a207-head-1", outside: "view-a207-3d", corner: "view-a207-corner" };
  return [
    material(WRB, "Water-resistive sheet", "#7fb7d9"), material(MEMBRANE, "Self-adhered flashing", "#2f6fb3"), material(METAL, "Sheet metal flashing", "#8a939b", "metal"),
    material(PLYWOOD, "Plywood sheathing", "#c9a878", "wood"), material(STUDS, "2x6 studs with batts", "#ead9a8", "insulation"),
    commandSchema.parse({ type: "save_catalog_entry", entry: { type: "material_layer_set", id: "project.a207_wall", name: "Sheathed 2x6 wall", layers: [
      { materialId: WRB, thicknessMm: SHEET * IN, function: "membrane" }, { materialId: PLYWOOD, thicknessMm: 0.5 * IN, function: "substrate" }, { materialId: STUDS, thicknessMm: 5.5 * IN, function: "structure", studSpace: true },
    ] } }),
    { type: "create_element", elementId: ids.walls[0], levelId: "L1", kind: "wall", placement: { kind: "line", start: at(0), end: at(15) }, size: { thicknessMm: WALL_IN * IN, heightMm: 9 * FT }, values: { mark: "W-207", "material.layer_set": "project.a207_wall", "material.exterior_side": "right" } },
    ...OPENINGS_FT.map((x, i): Command => ({
      type: "create_hosted", elementId: ids.openings[i] ?? "", kind: "opening", openingType: "opening", hostId: ids.walls[0], s: x * FT, side: -1, mark: `RO-${i + 1}`,
      size: { widthMm: WIDTH_IN * IN, heightMm: TALL * IN }, values: { [OPENING_SILL_KEY]: SILL_FT * FT },
    })),
    { type: "save_part_types", label: "Window flashings (A-207 demo)", types: Object.entries(TYPES).map(([typeId, definition]) => ({ typeId, definition })) },
    ...OPENINGS_FT.flatMap((x, i) => [
      place(ids.sills[i] ?? "", i === 0 ? "showcase.sill-over" : "showcase.sill-behind", x, SILL_FT, `SF-${i + 1}`),
      place(ids.jambs[2 * i] ?? "", "showcase.jamb-west", x - HALF / 12, SILL_FT, `JF-${2 * i + 1}`),
      place(ids.jambs[2 * i + 1] ?? "", "showcase.jamb-east", x + HALF / 12, SILL_FT, `JF-${2 * i + 2}`),
      place(ids.heads[i] ?? "", "showcase.head", x, HEAD_FT, `HF-${i + 1}`),
    ]),
    stated(1),
    stated(2),
    { type: "create_group", groupId, name: "A-207 Window Flashing", description: "Two flashed window openings in a sample wall, one with its sill flashing behind the wall sheet; shown only on A-207.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", groupId, ids: Object.values(ids).flat() },
    section(views.sill1, "Sill at RO-1", OPENINGS_FT[0], [31, 38]),
    section(views.sill2, "Sill at RO-2", OPENINGS_FT[1], [31, 38]),
    section(views.head, "Head at RO-1", OPENINGS_FT[0], [82, 89]),
    tag(views.sill1, 1, ids.sills[0], 15.9, 33.5),
    tag(views.sill2, 1, ids.sills[1], 15.9, 33.5),
    tag(views.head, 1, ids.heads[0], 16.2, 86.5),
    look(views.outside, "Flashings from outside", { eye: { ...at(5.5, -200), z: 2600 }, target: { ...at(7.5), z: 1450 } }, { center: { ...at(7.5), z: 4.5 * FT }, halfSize: { x: 8 * FT, y: 2 * FT, z: 4.7 * FT } }),
    // The west corner of RO-1's sill, cut through the opening: jamb over sill over wall sheet.
    look(views.corner, "Sill corner at RO-1", { eye: { ...at(4.6, -30), z: 1400 }, target: { ...at(2.6), z: 940 } }, { center: { ...at(2.6), z: 950 }, halfSize: { x: 330, y: 300, z: 230 } }),
    ...[views.outside, views.corner].map((viewId): Command => ({ type: "set_view_properties", viewId, props: { ...show, visualStyle: "shaded", detailLevel: "fine" } })),
    { type: "create_sheet", sheetId, number: "A-207", name: "WINDOW FLASHING LAPS", discipline: "architecture", group: "Architectural", sortOrder: 207 },
    { type: "place_viewport", viewportId: "vp-a207-sill-1", sheetId, viewId: views.sill1, center: { x: 130, y: 460 } },
    { type: "place_viewport", viewportId: "vp-a207-sill-2", sheetId, viewId: views.sill2, center: { x: 350, y: 460 } },
    { type: "place_viewport", viewportId: "vp-a207-head-1", sheetId, viewId: views.head, center: { x: 570, y: 460 } },
    { type: "place_viewport", viewportId: "vp-a207-3d", sheetId, viewId: views.outside, center: { x: 165, y: 185 }, scale: 20 },
    { type: "place_viewport", viewportId: "vp-a207-corner", sheetId, viewId: views.corner, center: { x: 425, y: 185 }, scale: 4 },
    {
      type: "create_text_note", itemId: "note-a207-barriers", ownerId: sheetId, at: { x: 580, y: 75 }, width: 205, textSize: 3,
      paragraphs: [
        { runs: [{ text: "WINDOW FLASHING LAPS", bold: true, size: 4.5 }] },
        line("RO-1   CLEAR   SILL OVER THE WALL SHEET, JAMBS OVER THE SILL, HEAD OVER THE JAMBS. THE WALL SHEET IS LEFT LOOSE AT THE HEAD AND LAID DOWN LAST."),
        line("RO-2   ERROR   THE SILL FLASHING SF-2 IS BEHIND THE WALL SHEET. THE SHEET'S EDGE FACES UPHILL, SO WATER OFF THE SILL GETS BEHIND IT. THE LAP IS LOOSE, SO AIR GETS THROUGH TOO."),
        line("COORDINATION CHECK", true),
        line("Every piece is a part or a layer of the wall. The model says which goes over which; the laps are measured from the bodies."),
        line("Windows, cladding, sealant and the inside air seal are left out of this sample. Its 4 in. laps are its own: use your product data and details. Whether these materials may touch is not stated, so it isn't checked."),
        line("The BIMScript example barrier-laps draws RO-1, reads its install order and reports each lap."),
      ],
    },
  ];
}
