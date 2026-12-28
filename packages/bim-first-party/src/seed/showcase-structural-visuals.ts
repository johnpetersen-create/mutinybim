// SPDX-License-Identifier: Apache-2.0
import { builtinPartType, type Command, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { STRUCTURAL_VISUAL_PIECES, structuralPartTypeId } from "@permitzip/bim-pack-structural";

/**
 * S-660: the structural visual library. A made-up 12 ft slice of a house, 24 ft deep, placed from its pieces: strip
 * footings and stem walls, sills, I-joists hung from a glulam beam on a post and a pipe column, a framed wall with a
 * window, fink trusses, ties, hold-downs and straps. Beside it, one of every piece. Two 3D views show the same slice in
 * detail and as the plain bodies every check, quantity and drawing reads. Nothing here is designed or checked; far from
 * the campus and hidden elsewhere.
 */

const FT = 304.8;
const IN = 25.4;
const T = 1.5 * IN;
const W4 = 3.5 * IN;
// Clear of every other sheet's example, past the placement checks' reach.
const X0 = 1_240_000;
const Y0 = 900_000;

export const STRUCTURAL_VISUALS_SHEET = "sheet-s660-structural-visuals";
export const STRUCTURAL_VISUALS_GROUP = "group-s660-structural-visuals";
export const STRUCTURAL_VISUALS_PIECES_GROUP = "group-s660-every-piece";
export const STRUCTURAL_VISUALS_MASONRY_GROUP = "group-s660-masonry-steel";
export const STRUCTURAL_VISUALS_VIEWS = { plan: "view-s660-plan", detailed: "view-s660-detailed", plain: "view-s660-plain", connectors: "view-s660-connectors", pieces: "view-s660-pieces", masonry: "view-s660-masonry" } as const;
/** Types this sheet sizes for itself: the same pieces with other section sizes, still drawn in detail. */
export const STRUCTURAL_VISUALS_TYPES = { hanger: "s660-i-joist-hanger", rim: "s660-rim-board" } as const;
/** Where the row of single pieces starts, in feet from the slice's corner. */
const ROWS_Y = 44;

const LENGTH = 12 * FT;
const DEPTH = 24 * FT;
const STEM = 5 * FT;
const JOIST = 11.875 * IN;
/** Heights above the footings' underside, up through the frame. */
const Z = (() => {
  const joists = STEM + 5 + T;
  const floor = joists + JOIST;
  const studs = floor + T;
  const plates = studs + 92.625 * IN;
  const beam = floor - 13.5 * IN;
  return { joists, floor, studs, plates, seat: plates + 2 * T, beam };
})();

const at = (x: number, y: number) => ({ x: Math.round((X0 + x) * 10) / 10, y: Math.round((Y0 + y) * 10) / 10 });
const typeOf = (slug: string): PartTypeDefinition => {
  const type = builtinPartType(structuralPartTypeId(slug));
  if (!type) throw new Error(`S-660: no structural piece ${slug}`);
  return type.definition;
};

interface Put { readonly id: string; readonly slug: string; readonly typeId?: string; readonly x: number; readonly y: number; readonly z: number; readonly turn?: number; readonly values?: Readonly<Record<string, number>> }

function slice(): readonly Put[] {
  const out: Put[] = [];
  const put = (id: string, slug: string, x: number, y: number, z: number, turn = 0, values: Record<string, number> = {}, typeId?: string) => out.push({ id: `s660-${id}`, slug, x, y, z, turn, values, ...(typeId ? { typeId } : {}) });
  const joistX = Array.from({ length: 10 }, (_, i) => Math.min(T / 2 + 12.8 + i * 16 * IN, LENGTH - 1.25 * IN));
  const [front, back] = [W4 / 2, DEPTH - W4 / 2];
  // Foundation, sills, rims.
  put("stem-front", "strip-footing-and-stem-wall", 0, 4 * IN, 0, 0, { length: LENGTH, height: STEM });
  put("stem-back", "strip-footing-and-stem-wall", 0, DEPTH - 4 * IN, 0, 0, { length: LENGTH, height: STEM });
  put("sill-front", "sill-plate", 0, 2.75 * IN, STEM, 0, { length: LENGTH });
  put("sill-back", "sill-plate", 0, DEPTH - 2.75 * IN, STEM, 0, { length: LENGTH });
  const rim = 1.125 * IN;
  put("rim-front", "rim-board", 0, rim / 2, Z.joists, 0, { length: LENGTH }, STRUCTURAL_VISUALS_TYPES.rim);
  put("rim-back", "rim-board", 0, DEPTH - rim / 2, Z.joists, 0, { length: LENGTH }, STRUCTURAL_VISUALS_TYPES.rim);
  // The beam and what holds it up.
  const mid = DEPTH / 2, half = (5.125 * IN) / 2;
  const [pad, postX, pipeX] = [20 * IN, 12 * IN, LENGTH - 12 * IN];
  put("beam", "glulam-beam", 0, mid, Z.beam, 0, { length: LENGTH });
  put("pad-1", "pad-footing-and-pedestal", postX, mid, 0, 0, { height: pad });
  put("pad-2", "pad-footing-and-pedestal", pipeX, mid, 0, 0, { height: pad });
  put("post-base", "post-base", postX, mid, pad);
  put("post", "timber-post", postX, mid, pad + 1 * IN, 0, { height: Z.beam - 4.8 - pad - 1 * IN });
  put("post-cap", "post-cap", postX, mid, Z.beam - 4.8);
  put("pipe", "pipe-column", pipeX, mid, pad, 0, { height: Z.beam - pad });
  // Joists from each rim to the beam, each in its hanger.
  const run = mid - half - rim;
  joistX.forEach((x, i) => {
    put(`joist-front-${i + 1}`, i === 4 ? "i-joist-round-openings" : "i-joist", x, rim, Z.joists, 90, { length: run });
    put(`joist-back-${i + 1}`, "i-joist", x, mid + half, Z.joists, 90, { length: run });
    put(`hanger-front-${i + 1}`, "joist-hanger", x, mid - half, Z.joists, 270, {}, STRUCTURAL_VISUALS_TYPES.hanger);
    put(`hanger-back-${i + 1}`, "joist-hanger", x, mid + half, Z.joists, 90, {}, STRUCTURAL_VISUALS_TYPES.hanger);
  });
  // Walls: the front one with a window, the back one plain.
  const opening = (LENGTH - (4 * FT + 4 * T)) / 2;
  for (const [name, y] of [["front", front], ["back", back]] as const) {
    put(`bottom-plate-${name}`, "bottom-plate", 0, y, Z.floor, 0, { length: LENGTH });
    put(`top-plate-${name}`, "double-top-plate", 0, y, Z.plates, 0, { length: LENGTH });
  }
  put("window", "window-opening", opening, front, Z.studs, 0, { height: Z.plates - Z.studs });
  const plainStuds = [T / 2, 1.5 * T, 24 * IN + T / 2, LENGTH - 24 * IN - T / 2, LENGTH - 1.5 * T, LENGTH - T / 2];
  plainStuds.forEach((x, i) => put(`stud-front-${i + 1}`, "wall-stud", x, front, Z.studs, 0, { height: Z.plates - Z.studs }));
  Array.from({ length: 10 }, (_, i) => Math.min(T / 2 + i * 16 * IN, LENGTH - T / 2)).forEach((x, i) => put(`stud-back-${i + 1}`, "wall-stud", x, back, Z.studs, 0, { height: Z.plates - Z.studs }));
  // Hold-downs on the doubled end studs, straps across the floor at the window's king studs.
  const rod = Z.studs - STEM + 8 * IN;
  put("hold-down-1", "hold-down", 2 * T, front, Z.studs, 0, { rod });
  put("hold-down-2", "hold-down", LENGTH - 2 * T, front, Z.studs, 180, { rod });
  put("strap-1", "strap-tie", opening + T / 2, 0, Z.joists + 1.5 * IN, 270);
  put("strap-2", "strap-tie", LENGTH - opening - T / 2, 0, Z.joists + 1.5 * IN, 270);
  // Trusses at 24 in., tied to the plates on the inside face.
  const trussX = Array.from({ length: 7 }, (_, i) => Math.min(T / 2 + i * 24 * IN, LENGTH - T / 2));
  trussX.forEach((x, i) => {
    put(`truss-${i + 1}`, "fink-truss", x, 0, Z.seat, 90);
    if (i > 0) put(`tie-front-${i + 1}`, "hurricane-tie", x - T / 2, W4, Z.seat, 180);
    if (i < 6) put(`tie-back-${i + 1}`, "hurricane-tie", x + T / 2, DEPTH - W4, Z.seat, 0);
  });
  return out;
}

/** One of every piece, in rows, short enough to see its ends. */
function pieces(): readonly Put[] {
  const out: Put[] = [];
  const GAP = 2 * FT, WIDE = 58 * FT;
  let x = 0, y = ROWS_Y * FT, deep = 0;
  // Small pieces in front, trusses at the back, so nothing hides anything.
  const order = ["Connection hardware", "Reinforcement", "Masonry", "Cold-formed steel", "Dimensional lumber", "Engineered wood", "Steel", "Foundations", "Trusses"];
  for (const piece of [...STRUCTURAL_VISUAL_PIECES].sort((a, b) => order.indexOf(a.category) - order.indexOf(b.category))) {
    const definition = typeOf(piece.slug);
    const values = Object.fromEntries(Object.entries(piece.preview ?? {}).filter(([name]) => definition.instanceParams.some((p) => p.name === name)));
    const size = Object.fromEntries([...definition.typeParams, ...definition.instanceParams].map((p) => [p.name, values[p.name] ?? definition.typeValues[p.name] ?? p.default]));
    const long = Math.max(...["length", "run", "width", "plate", "opening_width"].map((name) => (typeof size[name] === "number" ? Number(size[name]) : 0)), piece.category === "Trusses" && piece.definition ? 30 * FT : 0);
    if (x + long > WIDE) {
      x = 0;
      y += deep + GAP;
      deep = 0;
    }
    const start = typeof size.length === "number" || typeof size.run === "number" || piece.definition ? 0 : long / 2;
    out.push({ id: `s660-piece-${piece.slug}`, slug: piece.slug, x: x + start + 1.5 * FT, y, z: 2 * FT, values });
    x += long + GAP;
    deep = Math.max(deep, 3 * FT);
  }
  return out;
}

/** Masonry, bar and cold-formed steel standing together: a block wall in running bond, loose bar and a cage, and framing. */
const MX = 120 * FT;
function masonrySteel(): readonly Put[] {
  const out: Put[] = [];
  const put = (id: string, slug: string, x: number, y: number, z: number, turn = 0, values: Record<string, number> = {}) => out.push({ id: `s660-ms-${id}`, slug, x: MX + x, y, z, turn, values });
  const [course, joint] = [8 * IN, 4.75];
  // A wall six units long, four courses of block in running bond under a bond beam course. Each course starts a half unit in.
  for (let c = 0; c < 5; c++) {
    const z = c * course + joint;
    if (c === 4) { for (let k = 0; k < 6; k++) put(`beam-${k + 1}`, "cmu-bond-beam-unit", k * 406.4 + joint, 0, z); continue; }
    if (c % 2 === 1) {
      put(`c${c}-half-1`, "cmu-half-unit", joint, 0, z);
      for (let k = 0; k < 5; k++) put(`c${c}-unit-${k + 1}`, "cmu-unit", 203.2 + k * 406.4 + joint, 0, z);
      put(`c${c}-half-2`, "cmu-half-unit", 203.2 + 5 * 406.4 + joint, 0, z);
    } else {
      for (let k = 0; k < 5; k++) put(`c${c}-unit-${k + 1}`, "cmu-unit", k * 406.4 + joint, 0, z);
      put(`c${c}-corner`, "cmu-corner-unit", 5 * 406.4 + joint, 0, z);
    }
  }
  put("section", "reinforced-cmu-wall", 3000, 0, 0);
  put("lintel", "precast-lintel", 5000, -300, 0, 0, { length: 1500 });
  put("lintel-unit", "cmu-lintel-unit", 5000, 300, 0, 0, { length: 900 });
  [0, 1, 2, 3].forEach((i) => put(`brick-${i + 1}`, "clay-brick", 5000 + (i % 2) * 210, 800, Math.floor(i / 2) * 57));
  // Bar: a mat and a cage, ties, hooked and straight bars.
  put("mat", "rebar-mat", 700, -2400, 0);
  put("cage", "rebar-column-cage", 2300, -2400, 0);
  [0, 1, 2].forEach((i) => put(`tie-${i + 1}`, "rebar-tie", 3300 + i * 330, -2400, i * 9.5));
  [0, 1].forEach((i) => put(`hook-${i + 1}`, "rebar-hooked", 4600, -2700 + i * 400, 0));
  [0, 1, 2].forEach((i) => put(`bar-${i + 1}`, "rebar-straight", 4600, -2000 + i * 120, 0, 0, { length: 1500 }));
  // Framing: two wall bays, then a stud, track, joist and channel lying side by side, and clips.
  put("bay-1", "cfs-wall-bay", 0, 2600, 0);
  put("bay-2", "cfs-wall-bay", 1000, 2600, 0);
  put("stud", "cfs-stud", 2300, 2300, 0, 0, { length: 1800 });
  put("track", "cfs-track", 2300, 2650, 0, 0, { length: 1800 });
  put("joist", "cfs-joist", 2300, 3000, 0, 0, { length: 1800 });
  put("hat", "cfs-hat-channel", 2300, 3350, 0, 0, { length: 1800 });
  put("strap", "cfs-strap", 2300, 3650, 0, 0, { length: 1800 });
  [0, 1, 2].forEach((i) => put(`clip-${i + 1}`, "cfs-clip-angle", 4400 + i * 250, 2500, 0));
  return out;
}

const SLICE = slice();
const MASONRY = masonrySteel();
/** Placed ids: the framed slice, and one of every piece. */
export const STRUCTURAL_VISUALS_PARTS = { slice: SLICE.map((p) => p.id), pieces: STRUCTURAL_VISUAL_PIECES.map((p) => `s660-piece-${p.slug}`), masonry: MASONRY.map((p) => p.id) } as const;

export function showcaseStructuralVisuals(): readonly Command[] {
  const views = STRUCTURAL_VISUALS_VIEWS;
  // Each view shows its own group, so the slice has nothing else standing near it.
  const show = { groupDisplay: { [STRUCTURAL_VISUALS_GROUP]: "show" as const }, discipline: "structure" as const };
  const showPieces = { groupDisplay: { [STRUCTURAL_VISUALS_PIECES_GROUP]: "show" as const }, discipline: "structure" as const };
  const resized = (typeId: string, slug: string, typeName: string, values: Readonly<Record<string, number>>) => {
    const definition = typeOf(slug);
    return { typeId, definition: { ...definition, typeName, typeValues: { ...definition.typeValues, ...values } } };
  };
  const placed = [...SLICE, ...pieces(), ...MASONRY];
  const showMasonry = { groupDisplay: { [STRUCTURAL_VISUALS_MASONRY_GROUP]: "show" as const }, discipline: "structure" as const };
  const three = (viewId: string, name: string, eye: readonly [number, number, number], target: readonly [number, number, number], fovDeg: number, box: readonly [number, number, number, number, number, number] | null, props: { readonly visualStyle: "realistic" | "hidden_line" }, display: { readonly groupDisplay: Readonly<Record<string, "show">>; readonly discipline: "structure" } = show): Command[] => [
    {
      type: "create_3d_view", viewId, name, projection: "perspective", showCropBox: false,
      camera: { eye: { ...at(eye[0], eye[1]), z: eye[2] }, target: { ...at(target[0], target[1]), z: target[2] }, up: { x: 0, y: 0, z: 1 }, fovDeg, orthoHeightMm: 9000 },
      // A large model draws no 3D files in a cropped view, so only the printed one is cropped. Nothing else stands near.
      ...(box ? { cropBox: { center: { ...at((box[0] + box[3]) / 2, (box[1] + box[4]) / 2), z: (box[2] + box[5]) / 2 }, halfSize: { x: (box[3] - box[0]) / 2, y: (box[4] - box[1]) / 2, z: (box[5] - box[2]) / 2 }, rotationDeg: 0 } } : {}),
    },
    { type: "set_view_properties", viewId, props: { ...display, detailLevel: "fine", ...props } },
  ];
  const whole = [-3 * FT, -4 * FT, -1 * FT, LENGTH + 3 * FT, DEPTH + 4 * FT, 24 * FT] as const;
  return [
    { type: "save_part_types", label: "S-660 pieces at other sizes", types: [
      resized(STRUCTURAL_VISUALS_TYPES.hanger, "joist-hanger", "Joist hanger, I-joist", { width: 2.5625 * IN, height: 11.25 * IN }),
      resized(STRUCTURAL_VISUALS_TYPES.rim, "rim-board", "Strand rim board, 11 7/8 in.", { depth: JOIST }),
    ] },
    ...placed.map((p): Command => {
      const typeId = p.typeId ?? structuralPartTypeId(p.slug);
      return {
        type: "place_part", partId: p.id, typeId, ...(p.typeId ? {} : { partType: typeOf(p.slug) }), levelId: "L1", discipline: "structure",
        position: at(p.x, p.y), offsetMm: Math.round(p.z * 10) / 10, rotationDeg: p.turn ?? 0, ...(p.values && Object.keys(p.values).length > 0 ? { values: p.values } : {}),
      };
    }),
    { type: "create_group", groupId: STRUCTURAL_VISUALS_GROUP, name: "S-660 Structural Visual Library", description: "A made-up framed slice of a house and one of every structural piece; shown only on S-660.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", groupId: STRUCTURAL_VISUALS_GROUP, ids: SLICE.map((p) => p.id) },
    { type: "create_group", groupId: STRUCTURAL_VISUALS_PIECES_GROUP, name: "S-660 One of Every Piece", description: "One of each piece of the structural visual library; shown only in its own 3D view.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", groupId: STRUCTURAL_VISUALS_PIECES_GROUP, ids: pieces().map((p) => p.id) },
    { type: "create_group", groupId: STRUCTURAL_VISUALS_MASONRY_GROUP, name: "S-660 Masonry, Bar and Cold-formed Steel", description: "A block wall laid in running bond, loose bar, a column cage and cold-formed framing, built from the library's pieces; shown only in its own 3D view.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", groupId: STRUCTURAL_VISUALS_MASONRY_GROUP, ids: MASONRY.map((p) => p.id) },
    { type: "create_view", viewId: views.plan, name: "Framed Slice, Plan", viewType: "floor_plan", crop: { min: at(-2 * FT, -3 * FT), max: at(LENGTH + 2 * FT, DEPTH + 3 * FT) }, props: { ...show, level: "Level 1", scale: 64, detailLevel: "medium" } },
    ...three(views.detailed, "Framed Slice, Detailed", [-19 * FT, -24 * FT, 18 * FT], [7.5 * FT, 11 * FT, 8.5 * FT], 38, null, { visualStyle: "realistic" }),
    ...three(views.plain, "Framed Slice, Plain Bodies", [-19 * FT, -24 * FT, 18 * FT], [7.5 * FT, 11 * FT, 8.5 * FT], 38, whole, { visualStyle: "hidden_line" }),
    ...three(views.connectors, "Beam, Hangers and Post Cap", [4.2 * FT, 7.2 * FT, 3.6 * FT], [1.5 * FT, 11.8 * FT, 4.6 * FT], 46, null, { visualStyle: "realistic" }),
    ...three(views.pieces, "One of Every Piece", [30 * FT, 22 * FT, 13 * FT], [30 * FT, 52 * FT, 1 * FT], 72, null, { visualStyle: "realistic" }, showPieces),
    ...three(views.masonry, "Masonry, Bar and Cold-formed Steel", [MX + 4 * FT, -19 * FT, 16 * FT], [MX + 10.5 * FT, 0.5 * FT, FT], 64, null, { visualStyle: "realistic" }, showMasonry),
    { type: "create_sheet", sheetId: STRUCTURAL_VISUALS_SHEET, number: "S-660", name: "STRUCTURAL VISUAL LIBRARY", discipline: "structure", group: "Structural", sortOrder: 367.99999895 },
    { type: "place_viewport", viewportId: "vp-s660-plain", sheetId: STRUCTURAL_VISUALS_SHEET, viewId: views.plain, center: { x: 200, y: 150 }, scale: 48 },
    { type: "place_viewport", viewportId: "vp-s660-plan", sheetId: STRUCTURAL_VISUALS_SHEET, viewId: views.plan, center: { x: 470, y: 150 } },
    {
      type: "create_text_note", itemId: "note-s660-basis", ownerId: STRUCTURAL_VISUALS_SHEET, at: { x: 30, y: 350 }, width: 340, textSize: 2.6,
      paragraphs: [
        { runs: [{ text: "THE STRUCTURAL VISUAL LIBRARY", bold: true }] },
        { runs: [{ text: `1. ${STRUCTURAL_VISUAL_PIECES.length} PIECES TO PLACE FROM THE PART LIBRARY: LUMBER, ENGINEERED WOOD, TRUSSES, CONNECTORS, STEEL, FOOTINGS, MASONRY UNITS, REINFORCING BAR AND COLD-FORMED STEEL SECTIONS. A SCRIPT LISTS THEM WITH rendering.visualAssets.` }] },
        { runs: [{ text: "2. OPEN \"FRAMED SLICE, DETAILED\" AND \"FRAMED SLICE, PLAIN BODIES\" IN 3D: THE SAME PARTS, DRAWN IN DETAIL AND AS THE PLAIN BODIES THAT CHECKS, QUANTITIES AND DRAWINGS READ. THIS SHEET PRINTS THE PLAIN BODIES." }] },
        { runs: [{ text: "3. THE DETAIL IS DRAWN FROM EACH PART'S OWN SIZES. A LONGER JOIST GETS MORE LENGTH, NOT STRETCHED HOLES. THE HANGERS AND RIM BOARDS HERE ARE LIBRARY PIECES GIVEN OTHER SIZES." }] },
        { runs: [{ text: "4. EVERY PIECE IS A GENERIC ILLUSTRATION. NONE IS A MAKER'S PRODUCT, AND NONE STATES A CAPACITY OR PASSES A CHECK." }] },
        { runs: [{ text: "SYNTHETIC EXAMPLE. NOTHING ON THIS SHEET IS DESIGNED. SHEATHING AND BRACING ARE LEFT OFF." }] },
      ],
    },
  ];
}
