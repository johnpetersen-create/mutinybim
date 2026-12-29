// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";
import {
  FIRE_BLOCKING_CATEGORY, FIRE_BLOCKING_CLASS, FIRE_BLOCKING_SHEET_ID, fireBlockingValues, FLOOR_FRAMING_CATEGORY, FLOOR_FRAMING_CLASS, floorSettingValues, FRAMING_KEYS, WALL_FRAMING_CATEGORY, WALL_FRAMING_CLASS, type ConcealedSpace,
} from "@permitzip/bim-pack-structural";

import { SHOWCASE_DOWNLIGHT_6 } from "./showcase-parts";

/**
 * S-623: concealed spaces the model doesn't draw, stated by the engineer and
 * measured against the framing by IRC 2021 R302.11: a kitchen soffit, a
 * masonry chimney, a duct chase and a stair's stringers, in one framed bay of
 * a wood house. A closet under the stair, with a door into it, is lined by
 * R302.7. The statements are synthetic. Cornices and a rated chase are in the
 * example residential-concealed-spaces.
 *
 * A second set states the same bay wrong on purpose: more of the stair than its
 * walls close in, thin board put up too sparsely, and a rated chase on a listing
 * that has run out. It prints beside the first, with every one left to decide.
 */
const FT = 304.8;
const IN = 25.4;
const X0 = 1_000_000;
const Y0 = 820_000;
const W = 28;
const D = 16;
const at = (xFt: number, yFt: number) => ({ x: X0 + xFt * FT, y: Y0 + yFt * FT });
type Corner = readonly [number, number];
const corners = (x0: number, y0: number, x1: number, y1: number): Corner[] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
const box = (...r: [number, number, number, number]) => corners(...r).map((p) => at(...p));
const stated = (...r: [number, number, number, number]): [number, number][] => box(...r).map((p) => [Math.round(p.x * 10) / 10, Math.round(p.y * 10) / 10]);
const half = (sideIn: number) => sideIn / 24;
const SYN = "Synthetic Showcase value";

export const CONCEALED_SPACES_SHEET = "sheet-s623-concealed-spaces";
export const CONCEALED_SPACES_GROUP = "group-s623-concealed-spaces";
export const CONCEALED_SPACES_IDS = {
  floor: "s623-floor", walls: { south: "s623-south", north: "s623-north" }, wallFraming: ["s623-framing-south", "s623-framing-north"], floorFraming: "s623-floor-framing",
  stair: "s623-stair", closet: { side: "s623-closet-side", end: "s623-closet-end", door: "s623-closet-door" },
  lights: ["s623-light-1", "s623-light-2"],
  fireBlocking: "s623-fire-blocking", wrong: "s623-fire-blocking-wrong", plan: "view-s623-plan", wrongPlan: "view-s623-wrong", section: "view-s623-section",
} as const;
const ids = CONCEALED_SPACES_IDS;
/** The stair along the north wall: 21 risers from Level 1 to Level 2, 20 treads of 11 in. Its closet is under the high end.
 * Leave 48 in. inside the closet for the Showcase's 44 in. door landing.
 * Four stringers keep their spacing below 16 in. across the wider flight. */
const STAIR = { from: 3, to: 3 + (20 * 11) / 12, y0: 11.5, y1: 15.5, closet: 14, stringers: 4 } as const;
/** A 2x4 wall with 1/2 in. board on both faces. */
const CLOSET_WALL = 4.5 / 12;
/** The chimney's opening is 28 in. square, so a 24 in. chimney is 2 in. clear. */
const [CX, CY] = [24.5, 6];

export const concealedSpaces = (chimneyIn = 24, lined = true): ConcealedSpace[] => [
  { kind: "soffit", id: "K1", level: "L1", what: "soffit", outline: stated(2, half(5.5) * 2, 12, 2.5), underMm: 7 * FT, source: SYN },
  {
    kind: "chimney", id: "CH1", level: "L1", build: "masonry", stands: "interior", outline: stated(CX - half(chimneyIn), CY - half(chimneyIn), CX + half(chimneyIn), CY + half(chimneyIn)), source: SYN,
    closure: { material: "26 gauge sheet steel", noncombustible: true, fastened: true, support: "metal_strips", source: SYN },
  },
  { kind: "chase", id: "V1", level: "L1", outline: stated(16, 2, 18, 4), source: SYN },
  { kind: "stringers", stair: ids.stair, count: STAIR.stringers, size: "2x12", underside: "closed", source: SYN },
  {
    kind: "under_stair", stair: ids.stair, space: "accessed", outline: stated(STAIR.closet + CLOSET_WALL / 2, STAIR.y0, STAIR.to, STAIR.y1), source: SYN,
    linings: lined ? [{ covers: ["walls", "underside"], material: "gypsum_board", thicknessIn: 0.5, side: "enclosed", attachment: { fastener: "screw", spacingIn: 12, framingIn: 16, joints: "taped", source: SYN }, source: SYN }] : [],
  },
];
export const concealedSpacesValues = (chimneyIn = 24, lined = true): Readonly<Record<string, string | null>> => {
  const r = fireBlockingValues({
    scope: { framing: [...ids.wallFraming, ids.floorFraming], dwelling: { kind: "one_family", source: SYN }, material: { kind: "lumber_2x", source: "Synthetic specification: R302.11.1 item 1" }, amendments: { text: "none", source: "Synthetic: no local amendment" } },
    decisions: [
      { at: `${ids.wallFraming[0]}/soffit:K1/underside`, do: "block", source: SYN },
      { at: `chase:V1/${ids.floorFraming}`, do: "block", source: SYN },
    ],
    spaces: concealedSpaces(chimneyIn, lined),
  });
  if ("refused" in r) throw new Error(`S-623: ${r.refused}`);
  return r.values;
};

/** The same bay, stated wrong. Board, not lumber, so no block is drawn twice. */
export const wrongSpacesValues = (): Record<string, string> => {
  const at = `chase:V1/${ids.floorFraming}`;
  const r = fireBlockingValues({
    scope: { framing: [...ids.wallFraming, ids.floorFraming], dwelling: { kind: "one_family", source: SYN }, material: { kind: "gypsum_1_2", source: "Synthetic specification: R302.11.1 item 5" }, amendments: { text: "none", source: "Synthetic: no local amendment" }, asOf: "2026-12-26" },
    spaces: [
      { kind: "stringers", stair: ids.stair, count: STAIR.stringers, size: "2x12", underside: "open", source: SYN },
      {
        kind: "under_stair", stair: ids.stair, space: "accessed", outline: stated(10, STAIR.y0, STAIR.to, STAIR.y1), source: SYN,
        linings: [{
          covers: ["walls", "underside"], material: "gypsum_board", thicknessIn: 0.375, side: "enclosed", source: SYN,
          attachment: { fastener: "screw", spacingIn: 16, framingIn: 16, source: SYN }, specification: { text: "Synthetic specification 09 29 00", fastener: "screw", maxSpacingIn: 12, source: SYN },
        }],
      },
      { kind: "chase", id: "V1", level: "L1", outline: stated(16, 2, 18, 4), rating: { text: "1 hour", source: SYN }, source: SYN },
    ],
    assemblies: [{
      id: "SYN-SHAFT", kind: "shaft", covers: [at], design: "SYNTHETIC 000", document: "synthetic listing, not a real one", standard: "UL 263", hours: 1, permits: { host: "floor", constructions: ["2x10 joists"] }, built: { construction: "2x10 joists" },
      limits: "synthetic limits", expires: "2026-06-30", matched: { text: "synthetic comparison", source: SYN, on: "2026-03-02" }, source: SYN,
    }],
  });
  if ("refused" in r) throw new Error(`S-623: ${r.refused}`);
  return Object.fromEntries(Object.entries(r.values).flatMap(([k, v]) => (v === null ? [] : [[k, v]])));
};

export function showcaseConcealedSpaces(): readonly Command[] {
  const { south, north } = ids.walls;
  const record = (elementId: string, levelId: string, category: string, classId: string, x: number, y: number, values: Record<string, string | number>, size = { widthMm: 300, depthMm: 300 }): Command =>
    ({ type: "create_element", elementId, levelId, kind: "component", category, classId, placement: { kind: "point", position: at(x, y), rotationDeg: 0 }, size, values } as Command);
  const wall = (elementId: string, y: number): Command =>
    ({ type: "create_element", elementId, levelId: "L1", kind: "wall", placement: { kind: "line", start: at(0, y), end: at(W, y) }, size: { thicknessMm: 5.5 * IN }, topSurface: { to: "structure", elementId: ids.floor, offsetMm: -9.25 * IN } } as Command);
  /** Up to the framing over it, 11 ft, unless a height is stated. */
  const closet = (elementId: string, start: { x: number; y: number }, end: { x: number; y: number }, heightFt?: number): Command => ({ type: "create_element", elementId, levelId: "L1", kind: "wall", placement: { kind: "line", start, end }, size: { thicknessMm: 4.5 * IN, ...(heightFt === undefined ? {} : { heightMm: heightFt * FT }) }, ...(heightFt === undefined ? { topSurface: { to: "structure", elementId: ids.floor, offsetMm: -11.25 * IN } } : {}) } as Command);
  const framing = (elementId: string, wallId: string, y: number): Command => record(elementId, "L1", WALL_FRAMING_CATEGORY, WALL_FRAMING_CLASS, W / 2, y, {
    [FRAMING_KEYS.wall]: wallId, [FRAMING_KEYS.studSize]: "2x6", [FRAMING_KEYS.studSpacing]: 16 * IN, [FRAMING_KEYS.topPlates]: 2, [FRAMING_KEYS.bearing]: "bearing", [FRAMING_KEYS.headerSize]: "2-2x10", [FRAMING_KEYS.jacksPerSide]: 1,
  }, { widthMm: Math.round(W * FT), depthMm: Math.round(5.5 * IN) });
  const floor = floorSettingValues({ floorId: ids.floor, joistSize: "2x10", spacingMm: 16 * IN, directionDeg: 90, supports: [south, north], headerPlies: 2, trimmerPlies: 2, blockingAtSupports: true });
  if ("refused" in floor) throw new Error(`S-623: ${floor.refused}`);
  const h = half(28);
  const wallY = 2.75 / 12;
  const sheetId = CONCEALED_SPACES_SHEET;
  const show = { groupDisplay: { [CONCEALED_SPACES_GROUP]: "show" as const }, discipline: "structure" };
  return [
    { type: "create_element", elementId: ids.floor, levelId: "L2", kind: "slab", placement: { kind: "area", outline: box(0, 0, W, D), holes: [box(CX - h, CY - h, CX + h, CY + h), box(16, 2, 18, 4), box(STAIR.from + 5, STAIR.y0, STAIR.to, STAIR.y1)] }, size: { thicknessMm: 0.75 * IN }, values: { mark: "S623 DECK" } } as Command,
    wall(south, wallY), wall(north, D - wallY),
    framing(ids.wallFraming[0], south, wallY), framing(ids.wallFraming[1], north, D - wallY),
    record(ids.floorFraming, "L2", FLOOR_FRAMING_CATEGORY, FLOOR_FRAMING_CLASS, W / 2, D / 2, Object.fromEntries(Object.entries(floor.values).flatMap(([k, v]) => (v === null ? [] : [[k, v]]))), { widthMm: Math.round(W * FT), depthMm: Math.round(D * FT) }),
    { type: "create_element", elementId: ids.stair, levelId: "L1", kind: "architecture.stair", placement: { kind: "line", start: at(STAIR.from, (STAIR.y0 + STAIR.y1) / 2), end: at(STAIR.to, (STAIR.y0 + STAIR.y1) / 2) }, size: { widthMm: (STAIR.y1 - STAIR.y0) * FT }, values: { "architecture.top_level": "L2", "architecture.risers": 21, "architecture.arrival_slab": ids.floor } } as Command,
    closet(ids.closet.side, at(STAIR.closet, STAIR.y0 - CLOSET_WALL / 2), at(STAIR.to + CLOSET_WALL, STAIR.y0 - CLOSET_WALL / 2)),
    closet(ids.closet.end, at(STAIR.to + CLOSET_WALL / 2, STAIR.y0), at(STAIR.to + CLOSET_WALL / 2, D - 5.5 / 12)),
    // Up to the stair, which is 6 ft 1 1/2 in. clear at this wall's low face: 6 ft left a gap over it.
    closet("s623-closet-foot", at(STAIR.closet, STAIR.y0), at(STAIR.closet, D - 5.5 / 12), 6 + 1.5 / 12),
    { type: "create_hosted", elementId: ids.closet.door, hostId: ids.closet.side, kind: "opening", openingType: "door", s: 5.75 * FT, side: -1, size: { widthMm: 2.5 * FT, heightMm: 6 * FT }, mark: "S623-1" } as Command,
    // The stair is one more way out for the Showcase's emergency lighting check, so it has battery lights at its foot and head.
    ...([["L1", 7, 9], ["L2", 17, 8]] as const).map(([levelId, x, h], i): Command => ({
      type: "place_part", partId: ids.lights[i] ?? "", typeId: SHOWCASE_DOWNLIGHT_6.id, levelId, position: at(x, (STAIR.y0 + STAIR.y1) / 2), offsetMm: h * FT, mark: `S623-E${i + 1}`,
      values: { emergency: true, "electrical.emergency_mode": "battery_pack", "electrical.emergency_lumens": 1400, "electrical.emergency_runtime_min": 90, "electrical.emergency_end_factor": 0.6 },
    })),
    // On Level 1, whose plan then draws the soffit and its blocks.
    record(ids.fireBlocking, "L1", FIRE_BLOCKING_CATEGORY, FIRE_BLOCKING_CLASS, -3, -3, Object.fromEntries(Object.entries(concealedSpacesValues()).flatMap(([k, v]) => (v === null ? [] : [[k, v]])))),
    // Inside its own plan's crop, which draws only what stands there.
    record(ids.wrong, "L1", FIRE_BLOCKING_CATEGORY, FIRE_BLOCKING_CLASS, 8, 11, wrongSpacesValues()),
    { type: "create_group", groupId: CONCEALED_SPACES_GROUP, name: "S-623 Concealed Spaces", description: "One synthetic framed bay with a soffit, a chimney, a chase and a stair with a closet under it; shown only on S-623.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", groupId: CONCEALED_SPACES_GROUP, ids: [ids.floor, south, north, ...ids.wallFraming, ids.floorFraming, ids.fireBlocking, ids.wrong, ids.stair, ids.closet.side, ids.closet.end, "s623-closet-foot", ids.closet.door, ...ids.lights] },
    { type: "create_view", viewId: ids.plan, name: "Concealed Spaces, Level 1", viewType: "floor_plan", crop: { min: at(-3, -3), max: at(W + 3, D + 3) }, props: { ...show, level: "Level 1", scale: 32, detailLevel: "medium", hiddenElementIds: [ids.wrong] } } as Command,
    { type: "create_view", viewId: ids.wrongPlan, name: "The Same Stair, Stated Wrong", viewType: "floor_plan", crop: { min: at(6, 8), max: at(25, D + 1) }, props: { ...show, level: "Level 1", scale: 32, detailLevel: "medium", hiddenElementIds: [ids.fireBlocking] } } as Command,
    { type: "create_view", viewId: ids.section, name: "South Wall, Blocks Behind the Soffit", viewType: "section", crop: { min: { x: -2 * FT, y: -2 * FT }, max: { x: (W + 4) * FT, y: 15 * FT } }, props: { ...show, scale: 32, section: { start: at(-2, 1.2), end: at(W + 2, 1.2), depthMm: 2 * FT, direction: -1, referencingViewId: ids.plan } } } as Command,
    { type: "create_sheet", sheetId, number: "S-623", name: "CONCEALED SPACES", discipline: "structure", group: "Structural", sortOrder: 367.99995 },
    { type: "place_viewport", viewportId: "vp-s623-plan", sheetId, viewId: ids.plan, center: { x: 195, y: 160 } },
    { type: "place_viewport", viewportId: "vp-s623-section", sheetId, viewId: ids.section, center: { x: 195, y: 420 } },
    { type: "place_viewport", viewportId: "vp-s623-wrong", sheetId, viewId: ids.wrongPlan, center: { x: 520, y: 406 } },
    { type: "add_field_block", itemId: "calc-s623-fire", sheetId, at: { x: 420, y: 24 }, textSize: 1.55, block: { graphics: { maxWidthMm: 140, cellPaddingMm: 0.6 }, template: "Fire blocking: places, blocks and what is left to decide", subjectId: ids.fireBlocking, title: "CONCEALED SPACES BY IRC 2021 R302.11 (SYNTHETIC)", calc: { template: FIRE_BLOCKING_SHEET_ID } } } as Command,
    { type: "add_field_block", itemId: "calc-s623-wrong", sheetId, at: { x: 590, y: 24 }, textSize: 1.55, block: { graphics: { maxWidthMm: 178, cellPaddingMm: 0.6 }, template: "Fire blocking: places, blocks and what is left to decide", subjectId: ids.wrong, title: "THE SAME BAY, STATED WRONG ON PURPOSE (SYNTHETIC)", calc: { template: FIRE_BLOCKING_SHEET_ID } } } as Command,
    {
      type: "create_text_note", itemId: "note-s623-basis", ownerId: sheetId, at: { x: 420, y: 480 }, width: 300, textSize: 2.1,
      paragraphs: [{ runs: [{ text: "WHAT CLOSES WHAT", bold: true }] }, ...[
        "1. FIREBLOCKING CLOSES THE STUD SPACES BEHIND THE SOFFIT AND THE OPENING ROUND THE CHASE.",
        "2. THE CHIMNEY TAKES NONCOMBUSTIBLE MATERIAL, NEVER LUMBER. DRAW IT 26 IN. SQUARE AND THE FRAMING INSIDE ITS 2 IN. IS REPORTED.",
        "3. THE CLOSET UNDER THE STAIR HAS A DOOR, SO ITS INSIDE FACES ARE LINED WITH 1/2 IN. GYPSUM BOARD (R302.7). THE BLOCKS BETWEEN THE STRINGERS ARE A SEPARATE RULE.",
        "4. NOTHING HERE IS A FIRE-RESISTANCE RATING OR A LISTED PENETRATION FIRESTOP.",
        "5. STATED WRONG: THE SPACE IS OUTLINED PAST ITS WALLS, SO EACH GAP IS NAMED; 3/8 IN. BOARD IS UNDER 1/2 IN.; SCREWS AT 16 IN. ARE OVER THE STATED 12 IN.; AND THE SHAFT'S LISTING HAS RUN OUT.",
        "SYNTHETIC. NOT FOR CONSTRUCTION.",
      ].map((text) => ({ runs: [{ text }] }))],
    } as Command,
  ];
}
