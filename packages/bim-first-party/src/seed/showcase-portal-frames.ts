// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";
import { FND_KEYS, FND_THICKNESS_KEY, WALL_BRACING_CATEGORY, WALL_BRACING_CLASS, WALL_BRACING_SHEET_ID, wallBracingValues, type PanelConstruction, type WallBracingLine } from "@permitzip/bim-pack-structural";

/**
 * S-622: a one-story wood garage braced by IRC 2021 R602.10 with the narrow
 * panels of R602.10.6. The 16 ft garage door leaves a 24 in. pier at each side:
 * too short for an ordinary 48 in. panel, long enough for a portal frame with
 * hold-downs (PFH). A side wall uses an alternate braced panel (ABW) beside its
 * door. The other side wall has a third narrow panel that is left short on
 * purpose: nobody has worked out its hold-down's anchor, so it doesn't count.
 * Lengths and forces the code's tables would give are made up.
 */
const FT = 304.8;
const IN = 25.4;
const X0 = 1_030_000;
const Y0 = 820_000;
const at = (xFt: number, yFt: number) => ({ x: X0 + xFt * FT, y: Y0 + yFt * FT });
const SYN = "Synthetic Showcase value";

const FOOTING = { on: "concrete", continuous: true, widthIn: 16, depthIn: 12, topBar: 4, bottomBar: 4, lapIn: 24 } as const;
/** How the narrow panels are built. Each item is compared with its figure. */
const PORTAL: PanelConstruction = {
  id: "PORTAL", source: SYN,
  sheathing: { material: "wood_structural_panel", thicknessIn: 0.4375, faces: 1, overHeader: true, wholeLine: false },
  fasteners: { name: "8d common, 0.131 x 2.5 in.", eightPenny: true, edgeIn: 3, fieldIn: 3, headerGridIn: 3 },
  header: { material: "wood", widthIn: 3, depthIn: 11.25, overPanels: true, kingNails: 6, topPlateRows: 2, topPlateIn: 3 },
  posts: { size: "2x6", atOpening: 2, atEnd: 2 },
  bolts: { count: 1, diameterIn: 0.625, washer: { widthIn: 3, lengthIn: 3, thicknessIn: 0.25 }, fromEndIn: 12 },
  foundation: FOOTING,
  details: {
    header: { by: "table", widthIn: 3, depthIn: 11.25, spanFt: 16, jacks: 1, kings: 1, mph: 115, exposure: "B", source: SYN },
    studs: { jacks: 1, kings: 1, bearing: "jacks" },
    strap: { face: "opposite_sheathing", joins: "header_to_jack", eachSideOfOpening: true, onHeaderIn: 10, onJackIn: 14, least: { onHeaderIn: 9, onJackIn: 12, source: SYN } },
    holdDowns: { at: "both_ends", on: "end_posts", device: "embedded_strap", leastPostIn: 3, anchor: { allowableLb: 4000, calcEdgeIn: 5, calcEmbedIn: 8, edgeIn: 5.5, embedIn: 8, source: "Synthetic anchor calculation" } },
    bolts: { embedIn: 7, inPlate: "middle_third" }, support: { on: "foundation", offset: "none" },
  },
};
const ALTERNATE: PanelConstruction = {
  id: "ALTERNATE", source: SYN,
  sheathing: { material: "wood_structural_panel", thicknessIn: 0.4375, faces: 1 },
  fasteners: { name: "8d common, 0.131 x 2.5 in.", eightPenny: true, edgeIn: 6, fieldIn: 12 },
  posts: { size: "2x6", atOpening: 2, atEnd: 2 },
  bolts: { count: 2, diameterIn: 0.5, washer: { widthIn: 3, lengthIn: 3, thicknessIn: 0.25 }, fromEndIn: 8 },
  foundation: FOOTING,
  details: {
    header: { by: "table", widthIn: 3, depthIn: 7.25, spanFt: 3, jacks: 1, kings: 1, mph: 115, exposure: "B", source: SYN },
    studs: { jacks: 1, kings: 1, bearing: "jacks" },
    holdDowns: { at: "both_ends", on: "end_posts", device: "bolted", leastPostIn: 3, anchor: { allowableLb: 2500, calcEdgeIn: 5, calcEmbedIn: 8, edgeIn: 5.5, embedIn: 8, source: "Synthetic anchor calculation" } },
    bolts: { embedIn: 7, inPlate: "middle_third" }, support: { on: "foundation", offset: "none" },
  },
  header: { material: "wood", widthIn: 3, depthIn: 7.25, overPanels: false, kingNails: 4, topPlateRows: 1, topPlateIn: 16 },
};
/** The deliberate failure: the same panel, with no calculation named for the hold-down's anchor. */
const { anchor: _none, ...UNANCHORED } = ALTERNATE.details?.holdDowns ?? { at: "both_ends", on: "end_posts", device: "bolted", leastPostIn: 3 };
const NO_ANCHOR: PanelConstruction = { ...ALTERNATE, id: "NO-ANCHOR", details: { ...ALTERNATE.details, holdDowns: UNANCHORED } };

export const PORTAL_FRAMES_SHEET = "sheet-s622-portal-frames";
export const PORTAL_FRAMES_GROUP = "group-s622-portal-frames";
export const PORTAL_FRAMES_IDS = {
  walls: { front: "s622-front", back: "s622-back", left: "s622-left", right: "s622-right" },
  openings: { garage: "s622-garage-door", side: "s622-side-door", window: "s622-window" },
  footings: { front: "s622-front-footing", right: "s622-right-footing" },
  bracing: "s622-bracing", plan: "view-s622-plan", elevation: "view-s622-front", section: "view-s622-section",
} as const;
const ids = PORTAL_FRAMES_IDS;

export function showcasePortalFrames(): readonly Command[] {
  const w = ids.walls;
  const wall = (elementId: string, a: readonly [number, number], b: readonly [number, number]): Command =>
    ({ type: "create_element", elementId, levelId: "L1", kind: "wall", placement: { kind: "line", start: at(...a), end: at(...b) }, size: { thicknessMm: 5.5 * IN, heightMm: 9 * FT } } as Command);
  const opening = (elementId: string, openingType: "door" | "window" | "opening", hostId: string, sFt: number, mark: string, wFt: number, hIn: number, sillIn?: number): Command =>
    ({ type: "create_hosted", elementId, kind: "opening", openingType, hostId, s: sFt * FT, side: 1, mark, size: { widthMm: wFt * FT, heightMm: hIn * IN }, ...(sillIn !== undefined ? { values: { "opening.sill_mm": sillIn * IN } } : {}) } as Command);
  /** Under the front wall, door opening included, and along the right one: 16 x 12 in. with one No. 4 top and bottom. */
  const footing = (elementId: string, center: readonly [number, number], widthFt: number, depthFt: number): Command =>
    ({ type: "create_element", elementId, levelId: "L1", kind: "component", category: "footing", classId: "struct.footing", placement: { kind: "point", position: at(...center) }, size: { widthMm: widthFt * FT, depthMm: depthFt * FT }, values: { [FND_THICKNESS_KEY]: 12 * IN, [FND_KEYS.topReinf]: "(1) #4 CONT.", [FND_KEYS.bottomReinf]: "(1) #4 CONT." } } as Command);
  const line = (id: string, direction: "x" | "y", walls: WallBracingLine["walls"], ft: number, spacingFt: number): WallBracingLine =>
    ({ id, direction, walls, wind: { ft, spacingFt, source: "Synthetic, in place of Table R602.10.3(1)'s" }, gypsumInside: true, blocked: true });
  const r = wallBracingValues({
    basis: { dwelling: { kind: "detached", source: SYN }, wind: { mph: 115, exposure: "B", source: SYN }, seismic: { sdc: "B", source: SYN }, veneer: { kind: "none", source: SYN }, upliftPath: { text: "roof ties at each rafter", source: SYN } },
    stories: [{ level: "L1", supports: "roof", heightFt: 9, eaveToRidgeFt: 6, source: SYN }],
    lines: [
      line("A", "x", [{ wall: w.front, method: "PFH", construction: "PORTAL", alternate: {
        headerFt: 8, garageDoor: true,
        holdDown: { needLb: 3500, wallFt: 9, haveLb: 3800, source: "Synthetic force and device" },
        strap: { needLb: 1100, openingFt: 16, wallFt: 9, ponyFt: 1, mph: 115, exposure: "B", studs: "2x6", haveLb: 1500, source: "Synthetic force and strap" },
      } }], 4.5, 22),
      line("B", "x", [{ wall: w.back, method: "WSP" }], 4.5, 22),
      line("1", "y", [{ wall: w.left, method: "WSP", panels: [{ from: 0, to: 14 }] }, { wall: w.left, method: "ABW", construction: "NO-ANCHOR", panels: [{ from: 19, to: 22 }], alternate: {
        holdDown: { needLb: 1900, wallFt: 9, haveLb: 2400, source: "Synthetic force and device" },
      } }], 4, 20),
      line("2", "y", [{ wall: w.right, method: "ABW", construction: "ALTERNATE", panels: [{ from: 0, to: 3 }, { from: 19, to: 22 }], alternate: {
        holdDown: { needLb: 1900, wallFt: 9, haveLb: 2400, source: "Synthetic force and device" },
      } }], 4, 20),
    ],
    constructions: [PORTAL, ALTERNATE, NO_ANCHOR],
  });
  if ("refused" in r) throw new Error(`S-622: ${r.refused}`);
  const sheetId = PORTAL_FRAMES_SHEET;
  const show = { groupDisplay: { [PORTAL_FRAMES_GROUP]: "show" as const }, discipline: "structure" };
  return [
    wall(w.front, [0, 0], [20, 0]), wall(w.back, [0, 22], [20, 22]), wall(w.left, [0, 0], [0, 22]), wall(w.right, [20, 0], [20, 22]),
    opening(ids.openings.garage, "opening", w.front, 10, "S622-O1", 16, 84, 0), opening(ids.openings.side, "door", w.right, 4.5, "S622-D2", 3, 80), opening(ids.openings.window, "window", w.back, 10, "S622-W1", 6, 48, 36),
    footing(ids.footings.front, [10, 0], 20 + 16 / 12, 16 / 12), footing(ids.footings.right, [20, 11 + 8 / 12], 16 / 12, 22),
    { type: "create_element", elementId: ids.bracing, levelId: "L1", kind: "component", category: WALL_BRACING_CATEGORY, classId: WALL_BRACING_CLASS, placement: { kind: "point", position: at(-4, -5), rotationDeg: 0 }, size: { widthMm: 300, depthMm: 300 }, values: Object.fromEntries(Object.entries(r.values).filter(([, v]) => v !== null)) } as Command,
    { type: "create_group", groupId: PORTAL_FRAMES_GROUP, name: "S-622 Portal Frame Garage", description: "A synthetic wood garage braced by portal frames and alternate panels; shown only on S-622.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", groupId: PORTAL_FRAMES_GROUP, ids: [...Object.values(w), ...Object.values(ids.openings), ...Object.values(ids.footings), ids.bracing] },
    { type: "create_view", viewId: ids.plan, name: "Garage, Braced Wall Lines", viewType: "floor_plan", crop: { min: at(-8, -6), max: at(28, 28) }, props: { ...show, level: "Level 1", scale: 32, detailLevel: "medium", categoryOverrides: { tags: { visible: false } } } } as Command,
    { type: "create_view", viewId: ids.elevation, name: "Garage, Front Wall", viewType: "section", crop: { min: { x: -2 * FT, y: -2 * FT }, max: { x: 26 * FT, y: 12 * FT } }, props: { ...show, scale: 32, section: { start: at(-2, -2), end: at(22, -2), depthMm: 4 * FT, direction: 1, referencingViewId: ids.plan } } } as Command,
    { type: "create_view", viewId: ids.section, name: "Garage, Section at a Portal Leg", viewType: "section", crop: { min: { x: -2 * FT, y: -2 * FT }, max: { x: 10 * FT, y: 9.5 * FT } }, props: { ...show, scale: 32, section: { start: at(1, 4), end: at(1, -0.9), depthMm: 0.5 * FT, direction: -1, referencingViewId: ids.plan } } } as Command,
    { type: "create_sheet", sheetId, number: "S-622", name: "PORTAL FRAMES AND ALTERNATE PANELS", discipline: "structure", group: "Structural", sortOrder: 367.9999 },
    { type: "place_viewport", viewportId: "vp-s622-plan", sheetId, viewId: ids.plan, center: { x: 205, y: 190 } },
    { type: "place_viewport", viewportId: "vp-s622-front", sheetId, viewId: ids.elevation, center: { x: 205, y: 460 } },
    { type: "place_viewport", viewportId: "vp-s622-section", sheetId, viewId: ids.section, center: { x: 645, y: 135 } },
    { type: "add_field_block", itemId: "calc-s622-bracing", sheetId, at: { x: 390, y: 24 }, textSize: 1.5, block: { template: "Braced wall lines (IRC 2021 R602.10)", subjectId: ids.bracing, title: "GARAGE BRACING (SYNTHETIC LENGTHS AND FORCES)", calc: { template: WALL_BRACING_SHEET_ID, options: { methods: "ABW" } } } } as Command,
    { type: "add_field_block", itemId: "calc-s622-portal", sheetId, at: { x: 565, y: 215 }, textSize: 1.58, block: { template: "Braced wall lines (IRC 2021 R602.10)", subjectId: ids.bracing, title: "PORTAL FRAME, ITEM BY ITEM (SYNTHETIC)", calc: { template: WALL_BRACING_SHEET_ID, options: { part: "construction", methods: "PFH" } } } } as Command,
    {
      type: "create_text_note", itemId: "note-s622-basis", ownerId: sheetId, at: { x: 565, y: 24 }, width: 200, textSize: 2.1,
      paragraphs: [{ runs: [{ text: "WHAT THE NARROW PIERS NEED", bold: true }] }, ...[
        "1. THE PIERS BESIDE THE GARAGE DOOR ARE 24 IN. LONG. A PORTAL FRAME WITH HOLD-DOWNS MAKES EACH COUNT AS 48 IN.",
        "2. WIDEN THE DOOR AND THE STRAP'S READING NO LONGER HOLDS: THE PIERS STOP COUNTING UNTIL IT IS READ AGAIN.",
        "3. HEADER, STUDS, STRAP, HOLD-DOWNS, ANCHORS AND BOLTS ARE STATED; THE FOOTING IS THE ONE DRAWN. EACH IS CHECKED AGAINST THE METHOD'S FIGURE. A PIER WITH ONE MISSING, SHORT OR CONTRADICTED DOES NOT COUNT.",
        "4. LINE 1 HAS A PANEL LEFT SHORT ON PURPOSE: NO CALCULATION IS NAMED FOR ITS ANCHOR, SO IT COUNTS FOR NOTHING. THE LINE STILL HAS ENOUGH WITHOUT IT.",
        "5. CONNECTIONS TO THE FLOOR AND ROOF (R602.10.8) AND PANEL SUPPORT (R602.10.9) ARE NOT CHECKED HERE.",
        "SYNTHETIC. NOT FOR CONSTRUCTION.",
      ].map((text) => ({ runs: [{ text }] }))],
    } as Command,
  ];
}
