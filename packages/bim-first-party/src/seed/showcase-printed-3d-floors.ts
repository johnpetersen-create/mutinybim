// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";

/**
 * A-1097: printed 3D views draw floors, roofs and ceilings. A two-storey
 * pavilion, 32 x 24 ft: walls on Level 1 and Level 2, a Level 2 floor that
 * overhangs the walls by 1 ft with a stair hole and a pipe chase in line with
 * it (still one body, with no joints), a Level 1 ceiling, a gable
 * roof overhanging 2 ft, and an entry ramp rising 1 in 12. Two Level 1
 * partitions stand 10 ft tall: one under the floor, one under the stair hole.
 * The sheet prints the pavilion from the south-west and Level 2 cut 4 ft
 * above its floor, from above: the floor's edges and its stair hole print,
 * the partition under the floor is hidden and the one under the hole shows
 * through it. Level 2 has a vaulted ceiling, two sloped halves that follow the
 * roof 6 in below it, and a third view cuts across the ridge to show them.
 * The Level 2 walls run up to the roof, so the gable ends are cut in two at
 * the ridge, and the south wall is cut round an entry and a window opening:
 * each face still prints as one, with no line where its blocks meet.
 * Synthetic, far outside the campus.
 */
const pt = (x: number, y: number) => ({ x, y });
const FT = 304.8;
const IN = 25.4;
/**
 * The pavilion's south-west corner, in mm. Clear of the campus DWG and well
 * past the placement checks' 200 ft reach from the S-603 bay (y up to 412 m),
 * so its floors and roof never count as the footprint of anything else.
 */
export const PRINTED_3D_FLOORS_ORIGIN = { x: 470_000, y: 560_000 } as const;
const X0 = PRINTED_3D_FLOORS_ORIGIN.x;
const Y0 = PRINTED_3D_FLOORS_ORIGIN.y;
const at = (xFt: number, yFt: number) => pt(Math.round(X0 + xFt * FT), Math.round(Y0 + yFt * FT));
const rect = (x0: number, y0: number, x1: number, y1: number) => [at(x0, y0), at(x1, y0), at(x1, y1), at(x0, y1)];
const mm = (ft: number) => Math.round(ft * FT);
/** An axis-aligned 3D crop box, in ft from the pavilion's south-west corner and up from Level 1. */
const box = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) => ({
  center: { ...at((x0 + x1) / 2, (y0 + y1) / 2), z: mm((z0 + z1) / 2) },
  halfSize: { x: mm((x1 - x0) / 2), y: mm((y1 - y0) / 2), z: mm((z1 - z0) / 2) },
  rotationDeg: 0,
});

export const PRINTED_3D_FLOORS_SHEET = "sheet-a1097-printed-3d-floors";
export const PRINTED_3D_FLOORS_VIEWS = {
  whole: "view-a1097-pavilion-sw",
  cut: "view-a1097-level-2-cut",
  vault: "view-a1097-vault",
} as const;
export const PRINTED_3D_FLOORS_IDS = {
  floor: "a1097-floor-l2",
  roof: "a1097-roof",
  ceiling: "a1097-ceiling-l1",
  vaultSouth: "a1097-vault-south",
  vaultNorth: "a1097-vault-north",
  ramp: "a1097-ramp",
  underFloor: "a1097-partition-under-floor",
  underHole: "a1097-partition-under-hole",
  entry: "a1097-entry-opening",
  window: "a1097-window-opening",
} as const;
const GROUP = "group-a1097-printed-3d-floors";
const W = 32;
const D = 24;
/** From a wall's line to its inside face, ft (the walls are 8 in thick). */
const IN_WALL = 4 / 12;
/** The stair hole in the Level 2 floor, in ft from the pavilion's south-west corner. */
export const PRINTED_3D_FLOORS_STAIR_HOLE = { x0: 21, y0: 13, x1: 29, y1: 21 } as const;
/** The pipe chase through the same floor, south of the stair hole and in line with its west side, in ft. */
export const PRINTED_3D_FLOORS_CHASE = { x0: 21, y0: 4, x1: 23, y1: 6 } as const;

/** The openings in the Level 1 south wall, in ft: along it from its west end to the middle, then width, height and sill. The ramp's top meets the wall 1 ft up, at the entry's sill. */
export const PRINTED_3D_FLOORS_OPENINGS = {
  entry: { at: 13, width: 3, height: 7, sill: 1 },
  window: { at: 25, width: 4, height: 4, sill: 3 },
} as const;

const wallId = (level: string, i: number) => `a1097-wall-${level.toLowerCase()}-${i}`;
const wallIds = (level: string) => [0, 1, 2, 3].map((i) => wallId(level, i));

/** Every element of the pavilion. */
export function printed3dFloorsElementIds(): string[] {
  return [...wallIds("L1"), ...wallIds("L2"), ...Object.values(PRINTED_3D_FLOORS_IDS)];
}

/** The Level 2 vault: its height above Level 2 at the ridge, in ft, and its rise per run (the gable roof's own). */
export const PRINTED_3D_FLOORS_VAULT = { ridgeFt: 13, pitch: 0.25 } as const;

/** The pavilion: walls and their openings, the Level 2 floor with its stair hole and pipe chase, the Level 1 ceiling, the Level 2 vault, the gable roof, the ramp and two partitions. */
export function showcasePrinted3dFloors(): readonly Command[] {
  const sw = at(0, 0), se = at(W, 0), ne = at(W, D), nw = at(0, D);
  const sides = [[sw, se], [se, ne], [ne, nw], [nw, sw]] as const;
  // Level 1's walls run up to Level 2; Level 2's follow the underside of the roof, so its end walls are gables.
  const walls = (level: "L1" | "L2", top: { readonly heightFt: number } | { readonly topSurface: { readonly to: "roof"; readonly elementId: string } }): Command[] => sides.map(([start, end], i) => ({
    type: "create_element", elementId: wallId(level, i), kind: "wall", levelId: level,
    placement: { kind: "line", start, end },
    size: { ...("heightFt" in top ? { heightMm: mm(top.heightFt) } : {}), thicknessMm: Math.round(8 * IN) }, values: { "architecture.is_external": true },
    ...("topSurface" in top ? top : {}),
  }));
  const openings = (["entry", "window"] as const).map((name): Command => {
    const o = PRINTED_3D_FLOORS_OPENINGS[name];
    return {
      type: "create_hosted", elementId: PRINTED_3D_FLOORS_IDS[name], kind: "opening", openingType: "opening", hostId: "a1097-wall-l1-0", s: mm(o.at), side: 1,
      size: { widthMm: mm(o.width), heightMm: mm(o.height) }, values: { "opening.sill_mm": mm(o.sill) },
    };
  });
  const hole = PRINTED_3D_FLOORS_STAIR_HOLE;
  const chase = PRINTED_3D_FLOORS_CHASE;
  return [
    { type: "create_group", groupId: GROUP, name: "A-1097 Printed 3D Floors", description: "A pavilion whose floors, roof and ceiling print in 3D; shown only on A-1097.", defaultVisibility: "hide" },
    // A gable roof on the Roof level, overhanging 2 ft, its ridge running east-west 3 ft 6 in above the eaves.
    {
      type: "create_element", elementId: PRINTED_3D_FLOORS_IDS.roof, kind: "architecture.roof", levelId: "ROOF",
      placement: { kind: "area", outline: rect(-2, -2, W + 2, D + 2) },
      size: { thicknessMm: Math.round(10 * IN) },
      values: { "architecture.assembly_name": "A-1097 pavilion roof (gable)", "architecture.roof_form": "gable", "architecture.slope_direction_deg": 90, "architecture.slope_rise": PRINTED_3D_FLOORS_VAULT.pitch },
    },
    ...walls("L1", { heightFt: 12 }),
    ...walls("L2", { topSurface: { to: "roof", elementId: PRINTED_3D_FLOORS_IDS.roof } }),
    ...openings,
    {
      type: "create_element", elementId: PRINTED_3D_FLOORS_IDS.floor, kind: "slab", levelId: "L2", typeId: "type-slab-concrete",
      placement: { kind: "area", outline: rect(-1, -1, W + 1, D + 1), holes: [rect(hole.x0, hole.y0, hole.x1, hole.y1), rect(chase.x0, chase.y0, chase.x1, chase.y1)] },
      size: { thicknessMm: Math.round(8 * IN) },
    },
    { type: "create_ceiling", ceilings: [{ ceilingId: PRINTED_3D_FLOORS_IDS.ceiling, levelId: "L1", heightMm: mm(9), form: "flat", outline: rect(1, 1, 15, D - 1) }] },
    // The Level 2 vault: each half's height is stated at the ridge and falls to its wall at the roof's own 3 in 12.
    // The roof's underside is 13 ft 6 in above Level 2 at the ridge, so the vault runs 6 in below it all the way.
    {
      type: "create_ceiling",
      ceilings: ([[PRINTED_3D_FLOORS_IDS.vaultSouth, 90, rect(IN_WALL, IN_WALL, W - IN_WALL, D / 2)], [PRINTED_3D_FLOORS_IDS.vaultNorth, 270, rect(IN_WALL, D / 2, W - IN_WALL, D - IN_WALL)]] as const).map(([ceilingId, directionDeg, outline]) => ({
        ceilingId, levelId: "L2", form: "sloped", heightMm: mm(PRINTED_3D_FLOORS_VAULT.ridgeFt), outline,
        reference: at(W / 2, D / 2), slope: { directionDeg, pitch: PRINTED_3D_FLOORS_VAULT.pitch },
      })),
    },
    // An entry ramp against the south wall, rising 1 in 12 to the north, 12 ft long.
    {
      type: "create_element", elementId: PRINTED_3D_FLOORS_IDS.ramp, kind: "slab", levelId: "L1",
      placement: { kind: "area", outline: rect(10, -12, 16, 0), slope: { directionDeg: 90, rise: 1 / 12 } },
      size: { thicknessMm: Math.round(6 * IN) },
    },
    // Two 10 ft Level 1 partitions: one under the Level 2 floor, one under its stair hole.
    { type: "create_element", elementId: PRINTED_3D_FLOORS_IDS.underFloor, kind: "wall", levelId: "L1", placement: { kind: "line", start: at(17, 3), end: at(17, 11) }, size: { heightMm: mm(10), thicknessMm: Math.round(5 * IN) } },
    { type: "create_element", elementId: PRINTED_3D_FLOORS_IDS.underHole, kind: "wall", levelId: "L1", placement: { kind: "line", start: at(hole.x0 + 1, (hole.y0 + hole.y1) / 2), end: at(hole.x1 - 1, (hole.y0 + hole.y1) / 2) }, size: { heightMm: mm(10), thicknessMm: Math.round(5 * IN) } },
  ];
}

/** A-1097's group, two 3D views, sheet and note. Run after `showcasePrinted3dFloors`. */
export function showcasePrinted3dFloorsSheet(): readonly Command[] {
  const groupId = GROUP;
  const show = { discipline: "architecture", detailLevel: "fine", groupDisplay: { [groupId]: "show" } } as const;
  const cutTop = 12 + 4;
  return [
    { type: "assign_elements_to_group", ids: printed3dFloorsElementIds(), groupId },
    // The pavilion, its ramp and its roof's ridge (22 ft eaves + 3 ft 6 in rise).
    { type: "create_3d_view", viewId: PRINTED_3D_FLOORS_VIEWS.whole, name: "Pavilion from the south-west", cropBox: box(-3, -13, -1, W + 3, D + 3, 27), lookFrom: "south_west", projection: "orthographic", showCropBox: false },
    { type: "set_view_properties", viewId: PRINTED_3D_FLOORS_VIEWS.whole, props: show },
    {
      type: "create_3d_view", viewId: PRINTED_3D_FLOORS_VIEWS.cut, name: "Level 2 cut 4 ft above its floor, from above",
      cropBox: box(-3, -3, -1, W + 3, D + 3, cutTop),
      lookFrom: "top", projection: "orthographic", showCropBox: false,
    },
    { type: "set_view_properties", viewId: PRINTED_3D_FLOORS_VIEWS.cut, props: show },
    // The west half cut away at x = 16 ft, looking east along the ridge.
    { type: "create_3d_view", viewId: PRINTED_3D_FLOORS_VIEWS.vault, name: "Level 2 vault, cut across the ridge", cropBox: box(W / 2, -3, 11, W + 3, D + 3, 27), lookFrom: "west", projection: "orthographic", showCropBox: false },
    { type: "set_view_properties", viewId: PRINTED_3D_FLOORS_VIEWS.vault, props: show },
    { type: "create_sheet", sheetId: PRINTED_3D_FLOORS_SHEET, number: "A-1097", name: "3D FLOORS, ROOFS, CEILINGS", discipline: "architecture", group: "Architectural", sortOrder: 1097, titleBlock: "ansi_b_mutinybim" },
    { type: "place_viewport", viewportId: "vp-a1097-pavilion-sw", sheetId: PRINTED_3D_FLOORS_SHEET, viewId: PRINTED_3D_FLOORS_VIEWS.whole, center: { x: 262, y: 92 }, scale: 128 },
    { type: "place_viewport", viewportId: "vp-a1097-level-2-cut", sheetId: PRINTED_3D_FLOORS_SHEET, viewId: PRINTED_3D_FLOORS_VIEWS.cut, center: { x: 240, y: 210 }, scale: 128 },
    { type: "place_viewport", viewportId: "vp-a1097-vault", sheetId: PRINTED_3D_FLOORS_SHEET, viewId: PRINTED_3D_FLOORS_VIEWS.vault, center: { x: 98, y: 212 }, scale: 96 },
    {
      type: "create_text_note",
      itemId: "note-a1097-printed-3d-floors",
      ownerId: PRINTED_3D_FLOORS_SHEET,
      at: { x: 19, y: 20 },
      width: 160,
      textSize: 2.5,
      paragraphs: [
        { runs: [{ text: "SHOWCASE: PRINTED 3D VIEWS DRAW FLOORS, ROOFS AND CEILINGS", bold: true }] },
        { runs: [{ text: "A printed (hidden-line) 3D view draws floor slabs, roofs and ceilings as solids, as the live 3D view does. Their edges print, and they hide what is behind them. A floor with several holes or an L-shaped outline prints as one body, and a ramp prints along its slope." }] },
        { runs: [{ text: "READ IT ON THE SHEET", bold: true }] },
        { runs: [{ text: "1. From the south-west: the Level 2 floor's edge runs 1 ft outside the walls, the gable roof overhangs 2 ft, and the entry ramp rises 1 in 12 to the south wall. Each wall face prints as one: only the outline of an opening shows, and no line runs up from it or down from the gable's ridge." }] },
        { runs: [{ text: "2. Level 2 cut 4 ft above its floor, from above: the floor, its 8 x 8 ft stair hole and the 2 x 2 ft pipe chase in line with it print. The Level 1 partition under the hole shows through it; the partition under the floor and the Level 1 ceiling are hidden." }] },
        { runs: [{ text: "3. Level 2 cut across the ridge: the vaulted ceiling is two sloped halves, 13 ft high at the ridge and falling 3 in 12 to each wall, 6 in below the roof all the way. The live 3D view draws the same slope. The cut floor is one piece, with no joint in line with an opening." }] },
        { runs: [{ text: "Run it: documents.renderView(ctx, \"view-a1097-level-2-cut\") prints the cut view; documents.view3d makes a 3D view of your own that prints the same way." }] },
      ],
    },
  ];
}
