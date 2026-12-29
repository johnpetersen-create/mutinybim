// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";
import { FRAMING_KEYS, MASONRY_LINTEL_SCHEDULE_DEFINITION, MASONRY_LINTEL_STYLE_NAME, MASONRY_LINTEL_TAG_PRESETS, MASONRY_SHEET_ID, MASONRY_WALL_CATEGORY, MASONRY_WALL_CLASS, masonryWallValues, WALL_FRAMING_CATEGORY, WALL_FRAMING_CLASS, type MasonryWallSettingsInput } from "@permitzip/bim-pack-structural";

/**
 * S-632: a small garage in reinforced concrete masonry on strip footings
 * (structural.masonryWall). Units, cuts, lintels, bond beams, grout, bars and
 * dowels come from the walls, a door and a window; the east wall is six
 * courses with a wood-framed wall bolted on top, and the west window has a
 * precast lintel. Bent bars carry the bond beams round the corners. The walls,
 * and the strips beside their openings, are checked to TMS 402-16 from stated
 * loads. The north wall has a movement joint, bed joint wire, brick outside and
 * a short wall tied to it; its dowels and the east wall's bolts are worked out.
 *
 * 24 ft x 16 ft, far from the campus and from every other sheet's building. Every load, strength and unit dimension is synthetic.
 */
const IN = 25.4;
const FT = 304.8;
const X0 = 1_200_000;
const Y0 = 820_000;
/** Outside to outside: the module less one joint, and half a wall. */
const W = 287.625;
const D = 191.625;
const T = 7.625 / 2;
/** The short wall inside, by its middle. */
const INSIDE = 99.8125;
const SYN = "Synthetic, stated for this sheet";

export const MASONRY_SHEET = "sheet-s632-masonry";
export const MASONRY_GROUP = "group-s632-masonry";
export const MASONRY_IDS = {
  walls: ["s632-w-south", "s632-w-north", "s632-w-west", "s632-w-east", "s632-w-inside"],
  wood: "s632-w-east-wood",
  openings: ["s632-door", "s632-window", "s632-window-west"],
  footings: ["s632-f1", "s632-f2", "s632-f3", "s632-f4", "s632-f5"],
  masonry: ["s632-cmu-south", "s632-cmu-north", "s632-cmu-west", "s632-cmu-east", "s632-cmu-inside"],
  woodFraming: "s632-wood-east",
  record: "det-code-structural-tms402",
  plan: "view-s632-plan",
  section: "view-s632-section",
  north: "view-s632-north",
  west: "view-s632-west",
  lintel: "view-s632-lintel",
  lintels: "view-s632-lintel-schedule",
  lintelTag: "tag-style-s632-lintel",
} as const;
const ids = MASONRY_IDS;
// Not rounded: masonry closes on its module to the thirty-second of an inch.
const at = (xIn: number, yIn: number) => ({ x: X0 + xIn * IN, y: Y0 + yIn * IN });
type Values = Readonly<Record<string, string | number | null>>;
const ok = (r: { readonly values: Values } | { readonly refused: string }): Record<string, string | number> => {
  if ("refused" in r) throw new Error(`S-632: ${r.refused}`);
  return Object.fromEntries(Object.entries(r.values).flatMap(([k, v]) => (v === null ? [] : [[k, v]])));
};
const component = (elementId: string, category: string, classId: string, x: number, y: number, values: Values, size = { widthMm: 300, depthMm: 300 }, rotationDeg = 0): Command =>
  ({ type: "create_element", elementId, levelId: "L1", kind: "component", category, classId, placement: { kind: "point", position: at(x, y), rotationDeg }, size, values } as Command);

/** The garage, its masonry and the Code of Record it is checked under. */
export function showcaseMasonry(): readonly Command[] {
  const [south, north, west, east, inside] = ids.walls;
  const [f1, f2, f3, f4, f5] = ids.footings;
  const [m1, m2, m3, m4, m5] = ids.masonry;
  const wall = (elementId: string, a: readonly [number, number], b: readonly [number, number], heightIn: number, thicknessIn = 2 * T, baseIn = 0): Command => ({
    type: "create_element", elementId, levelId: "L1", kind: "wall", placement: { kind: "line", start: at(...a), end: at(...b) }, size: { thicknessMm: thicknessIn * IN, heightMm: heightIn * IN }, ...(baseIn ? { baseOffsetMm: baseIn * IN } : {}),
  } as Command);
  const footing = (elementId: string, x: number, y: number, wIn: number, dIn: number, mark: string): Command =>
    component(elementId, "footing", "struct.footing_pad", x, y, { "struct.footing_thickness_mm": Math.round(12 * IN), mark }, { widthMm: Math.round(wIn * IN), depthMm: Math.round(dIn * IN) });
  const layout: MasonryWallSettingsInput["layout"] = {
    unit: { nominalThicknessIn: 8, faceShellIn: 1.25, webIn: 1, densityPcf: 115, source: "Synthetic: unit as stated for this sheet", status: "unverified" },
    bearing: "bearing", grout: "partial", vertical: { size: 5, spacingIn: 32 }, jambCells: 1, bondBeams: [{ at: "top", bars: { size: 5, count: 2 } }], cornerBars: { legIn: 30 },
    lintel: { courses: 2, bearingIn: 7.625, bars: { size: 5, count: 1 }, barDepthIn: 12.5 }, dowels: { size: 5, embedIn: 9, projectIn: 24, hooked: true }, lapIn: 24, longestBarFt: 20, groutPcf: 140, wastePct: { units: 5, mortar: 10, grout: 10, bars: 5 },
  };
  const design: MasonryWallSettingsInput["design"] = {
    method: "strength", combination: "0.9D + 1.0W with 1.2D + 1.0W + L", loadSource: SYN, material: { fmPsi: 2000, fyPsi: 60_000, ruptureFrPsi: 84, source: "Synthetic: strengths as stated" },
    wall: { axialPlf: 900, eccentricityIn: 1, wallPsf: 55, transversePsf: 25, ductilityAxialPlf: 1200, service: { axialPlf: 700, wallPsf: 46, transversePsf: 15 }, ends: "pinned" },
    strips: { widthIn: 48, source: SYN },
    separately: {
      base: "Synthetic: footing and dowel calculation F-1", top: "Synthetic: roof diaphragm calculation R-2", anchors: "Synthetic: bolt calculation A-1",
      movement_joints: "Synthetic: none in walls this short, note 4 on S-501", lateral: "Synthetic: lateral calculation L-1",
    },
  };
  const elsewhere = design.separately ?? {};
  const base = { concrete: "ACI 318-19" as const, fcPsi: 4000, coverIn: 3, source: SYN };
  // The low wall's top beam has none to meet in the tall walls, so how it is tied there is stated.
  const low = { [east]: { how: "tied" as const, detail: "Synthetic: bent dowels lap the low wall's top beam" } };
  const masonry = (elementId: string, x: number, y: number, s: MasonryWallSettingsInput) => component(elementId, MASONRY_WALL_CATEGORY, MASONRY_WALL_CLASS, x, y, ok(masonryWallValues(s)));
  return [
    {
      type: "record_determination", determinationId: ids.record, subject: { kind: "model" }, key: "code_of_record.structural.tms402", title: "Structural Code of Record — TMS 402-16", value: "TMS 402-16",
      inputs: [{ key: "instrument", value: "TMS 402" }, { key: "edition", value: "2016" }, { key: "jurisdiction", value: "US-VA" }, { key: "source_reference", value: "Synthetic Showcase record for S-632; illustrative only" }],
      reasoning: "Illustrative Structural Code of Record fixture; not a verified adoption record.", decidedBy: "Showcase fixture", decidedAt: "2026-12-26T12:00:00Z", edition: "2016", confidence: "high",
    } as Command,
    footing(f1, W / 2, T, W + 16, 24, "S632-F1"), footing(f2, W / 2, D - T, W + 24, 24, "S632-F2"), footing(f3, T, D / 2, 24, D + 16, "S632-F3"), footing(f4, W - T, D / 2, 24, D + 16, "S632-F4"),
    // Its bars, 3 in clear of the bottom, for the dowels to be laid out against.
    ...[-8, -3, 3, 8].map((y, i): Command => ({ ...component(`s632-f2-bar-${i + 1}`, "rebar", "struct.rebar", W / 2, D - T + y, { mark: `S632-F2-${i + 1}` }, { widthMm: (W + 18) * IN, depthMm: 0.625 * IN }), baseOffsetMm: -8.6875 * IN } as Command)),
    footing(f5, INSIDE, D - 2 * T - 42, 24, 84, "S632-F5"),
    wall(south, [T, T], [W - T, T], 120), wall(north, [T, D - T], [W - T, D - T], 120), wall(west, [T, T], [T, D - T], 120), wall(east, [W - T, T], [W - T, D - T], 48),
    wall(inside, [INSIDE, D - 2 * T], [INSIDE, D - 2 * T - 72], 64),
    wall(ids.wood, [W - T, 2 * T], [W - T, D - 2 * T], 72, 5.5, 48),
    { type: "create_hosted", elementId: ids.openings[0], kind: "opening", openingType: "door", hostId: south, s: 68 * IN, side: 1, mark: "S632-D1", size: { widthMm: 40.375 * IN, heightMm: 88 * IN } } as Command,
    { type: "create_hosted", elementId: ids.openings[1], kind: "opening", openingType: "window", hostId: south, s: 188 * IN, side: 1, mark: "S632-N1", size: { widthMm: 48.375 * IN, heightMm: 48 * IN }, values: { "opening.sill_mm": 40 * IN } } as Command,
    { type: "create_hosted", elementId: ids.openings[2], kind: "opening", openingType: "window", hostId: west, s: 72 * IN, side: 1, mark: "S632-N2", size: { widthMm: 24.375 * IN, heightMm: 24 * IN }, values: { "opening.sill_mm": 64 * IN } } as Command,
    masonry(m1, W / 2, T, {
      wallId: south, layout: { ...layout, supportId: f1, junctions: low, openings: { [ids.openings[0]]: { lintelMark: "L1" }, [ids.openings[1]]: { lintelMark: "L2" } } },
      design: {
        ...design, segments: [{ name: "east of S632-N1", fromIn: 216, toIn: 287.625, axialLb: 6000, shearLb: 2500, momentLbFt: 12_000, ductilityAxialLb: 6500, type: "ordinary", frictionMu: 0.7 }],
        lintels: { "*": { uniformPlf: 1100, service: { uniformPlf: 800, spanOver: 600 } } },
      },
    }),
    // A movement joint, wire in the bed joints, brick outside, and a short wall inside that meets it.
    masonry(m2, W / 2, D - T, {
      wallId: north,
      layout: {
        ...layout, supportId: f2, junctions: { ...low, [west]: { how: "tied", detail: "Synthetic: the two lower beams' bars are hooked at the corner" } },
        bondBeams: [{ at: "top", bars: { size: 5, count: 2 } }, { at: 64, bars: { size: 5, count: 2 } }, { at: 24, bars: { size: 5, count: 2 } }],
        movementJoints: { widthIn: 0.375, at: [191.8125], source: SYN, beamBars: "cut", cells: 1 },
        jointReinforcement: { product: "Synthetic ladder wire", wireIn: 0.148, widthIn: 6, everyCourses: 2, lengthIn: 120, lapIn: 6, source: SYN },
        veneer: {
          side: "left", unit: { thicknessIn: 3.625, highIn: 2.25, lengthIn: 7.625, weightPsf: 40, source: SYN }, jointIn: 5 / 12, cavityIn: 2, ties: { product: "Synthetic adjustable tie", acrossIn: 24, upIn: 16, attachment: "bed_joint", source: SYN },
          support: "Synthetic: stands on the footing", flashing: { detail: "Synthetic: detail 5 on S-501", weepIn: 24 }, jointsAt: [191.8125], jointWidthIn: 0.375, pastStartIn: 0, pastEndIn: 0,
        },
      },
      design: { ...design, base, separately: { top: elsewhere.top, movement_joints: "Synthetic: one joint, note 4 on S-501", lateral: elsewhere.lateral } },
    }),
    masonry(m5, INSIDE, D - 2 * T - 36, {
      wallId: inside, layout: { ...layout, bearing: "non_bearing", supportId: f5, bondBeams: [{ at: "top", bars: { size: 5, count: 2 } }, { at: 24, bars: { size: 5, count: 2 } }], junctions: { [north]: { how: "tied", detail: "Synthetic: bent bars at both beams", bars: { legIn: 30 } } } },
      design: {
        ...design, wall: { axialPlf: 0, wallPsf: 55, transversePsf: 5, ductilityAxialPlf: 0, service: { axialPlf: 0, wallPsf: 46, transversePsf: 5 }, ends: "pinned" },
        junctions: { [north]: { bars: { size: 5, count: 2 }, legIn: 30, factoredShearLb: 1500, source: SYN } },
      },
    }),
    masonry(m3, T, D / 2, {
      // Solid, with its bars clear of the lintel's bearings: a precast piece can't take a bar through it.
      wallId: west,
      layout: {
        ...layout, grout: "solid", vertical: { size: 5, spacingIn: 48 }, jambCells: 0, supportId: f3,
        openings: { [ids.openings[2]]: { lintelMark: "L3", lintel: { type: "precast", courses: 1, bearingIn: 7.625, product: "Synthetic 8 in precast lintel", source: SYN, capacityPlf: 2000, weightPlf: 60 } } },
      },
      design: { ...design, lintels: { "*": { uniformPlf: 1100 } } },
    }),
    masonry(m4, W - T, D / 2, { wallId: east, layout: { ...layout, supportId: f4, aboveId: ids.wood, anchors: { diameterIn: 0.5, spacingIn: 48, embedIn: 7, projectIn: 2.5, endIn: 10, source: SYN } },
      design: { ...design, anchors: { type: "headed", fyPsi: 36_000, upliftPlf: 200, alongPlf: 100, acrossPlf: 140, source: SYN }, separately: { base: elsewhere.base, top: elsewhere.top, movement_joints: elsewhere.movement_joints, lateral: elsewhere.lateral } } }),
    component(ids.woodFraming, WALL_FRAMING_CATEGORY, WALL_FRAMING_CLASS, W - T, D / 2, {
      [FRAMING_KEYS.wall]: ids.wood, [FRAMING_KEYS.studSize]: "2x6", [FRAMING_KEYS.studSpacing]: 16 * IN, [FRAMING_KEYS.topPlates]: 2, [FRAMING_KEYS.bearing]: "bearing", [FRAMING_KEYS.headerSize]: "2-2x10", [FRAMING_KEYS.jacksPerSide]: 1,
    }),
  ];
}

/**
 * One lintel's tag, `x` along the view from where its cut starts and `up` from the floor to the opening's head: in the
 * opening under its lintel, or beside the wall where the view cuts across it. As structural.tagMasonryLintels places them.
 */
const lintelTag = (view: string, opening: string, x: number, up: number, scale: number, across = false): Command => ({
  type: "add_drawing_item", itemId: `${view}-tag-${opening}`, ownerId: view, shape: "tag", points: [across ? { x: x * IN + 30 * scale, y: up * IN } : { x: x * IN, y: up * IN - 14 * scale }],
  tag: { elementId: opening, template: "auto", leader: true, styleId: ids.lintelTag, anchorPoint: { x: x * IN, y: up * IN } },
} as Command);

/** The plan, a section along each long wall, an elevation and a cut at two lintels, their schedules and notes. */
export function showcaseMasonrySheet(): readonly Command[] {
  const { id: _preset, description: _about, trade: _trade, ...lintelStyle } = (MASONRY_LINTEL_TAG_PRESETS[0] as (typeof MASONRY_LINTEL_TAG_PRESETS)[number]).preset;
  // The openings are the architect's, and would grey their lintels' tags with them.
  const show = { groupDisplay: { [MASONRY_GROUP]: "show" as const }, categoryOverrides: { "arch.door": { halftone: false }, "arch.window": { halftone: false } } };
  return [
    { type: "create_group", groupId: MASONRY_GROUP, name: "S-632 Reinforced Masonry", description: "A synthetic garage in reinforced concrete masonry on strip footings, with one low wall under a wood wall; shown only on S-632.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", groupId: MASONRY_GROUP, ids: [...ids.footings, ...[1, 2, 3, 4].map((i) => `s632-f2-bar-${i}`), ...ids.walls, ids.wood, ...ids.openings, ...ids.masonry, ids.woodFraming] },
    { type: "create_view", viewId: ids.plan, name: "Masonry Walls and Footings", viewType: "floor_plan", crop: { min: at(-30, -30), max: at(W + 30, D + 30) }, props: { ...show, discipline: "structure", level: "Level 1", scale: 32, detailLevel: "medium" } } as Command,
    {
      type: "create_view", viewId: ids.section, name: "South Wall Masonry", viewType: "section", crop: { min: { x: -FT, y: -2 * FT }, max: { x: 25 * FT, y: 11 * FT } },
      // The wall itself is hidden, so its units show: cut just outside the wall, looking at it.
      props: { ...show, discipline: "structure", scale: 32, hiddenElementIds: [...ids.walls, ids.wood, ...ids.openings, ids.woodFraming, ...ids.masonry.slice(1)], section: { start: at(0, -6), end: at(W, -6), depthMm: 2 * FT, direction: 1, referencingViewId: ids.plan } },
    } as Command,
    {
      type: "create_view", viewId: ids.north, name: "North Wall Masonry, from Inside", viewType: "section", crop: { min: { x: -FT, y: -2 * FT }, max: { x: 25 * FT, y: 11 * FT } },
      // Cut through the short wall a unit from where it meets this one.
      props: { ...show, discipline: "structure", scale: 32, hiddenElementIds: [...ids.walls, ids.wood, ...ids.openings, ids.woodFraming, ids.masonry[0], ids.masonry[2], ids.masonry[3]], section: { start: at(0, D - 2 * T - 12), end: at(W, D - 2 * T - 12), depthMm: 2 * FT, direction: 1, referencingViewId: ids.plan } },
    } as Command,
    {
      type: "create_view", viewId: ids.west, name: "West Wall Lintel", viewType: "elevation", crop: { min: { x: 82 * IN, y: 60 * IN }, max: { x: 150 * IN, y: 104 * IN } },
      props: { ...show, discipline: "structure", scale: 16, hiddenElementIds: ["L1_CLG", ...ids.walls, ids.wood, ...ids.openings, ids.woodFraming, ids.masonry[0], ids.masonry[1], ids.masonry[3], ids.masonry[4]], section: { start: at(-6, D), end: at(-6, 0), depthMm: 2 * FT, direction: 1, referencingViewId: ids.plan } },
    } as Command,
    {
      type: "create_view", viewId: ids.lintel, name: "Lintel at Door", viewType: "section", crop: { min: { x: 12 * IN, y: 72 * IN }, max: { x: 46 * IN, y: 124 * IN } },
      props: { ...show, discipline: "structure", scale: 12, hiddenElementIds: ["L1_CLG", ...ids.walls, ids.wood, ...ids.openings, ids.woodFraming, ...ids.masonry.slice(1)], section: { start: at(T + 86, -16), end: at(T + 86, 40), depthMm: FT, direction: 1, referencingViewId: ids.plan } },
    } as Command,
    // The lintels' marks, sizes and bars, in the views and in one schedule: both read the walls.
    { type: "create_tag_style", styleId: ids.lintelTag, ...lintelStyle, mask: true, name: `S-632 ${MASONRY_LINTEL_STYLE_NAME.toLowerCase()}` } as Command,
    lintelTag(ids.section, ids.openings[0], T + 68, 88, 32), lintelTag(ids.section, ids.openings[1], T + 188, 88, 32), lintelTag(ids.west, ids.openings[2], D - T - 72, 88, 16), lintelTag(ids.lintel, ids.openings[0], 16 + T, 88, 12, true),
    { type: "create_view", viewId: ids.lintels, name: "Masonry Lintel Schedule", viewType: "schedule", props: { ...show, discipline: "structure", scheduleV2: { ...MASONRY_LINTEL_SCHEDULE_DEFINITION, display: { textSizeMm: 2, emptyText: "NONE" } } } } as Command,
    { type: "create_sheet", sheetId: MASONRY_SHEET, number: "S-632", name: "REINFORCED MASONRY WALLS", discipline: "structure", group: "Structural", sortOrder: 367.99609375 },
    { type: "place_viewport", viewportId: "vp-s632-plan", sheetId: MASONRY_SHEET, viewId: ids.plan, center: { x: 165, y: 130 } },
    { type: "place_viewport", viewportId: "vp-s632-section", sheetId: MASONRY_SHEET, viewId: ids.section, center: { x: 155, y: 340 } },
    { type: "place_viewport", viewportId: "vp-s632-north", sheetId: MASONRY_SHEET, viewId: ids.north, center: { x: 155, y: 500 } },
    { type: "place_viewport", viewportId: "vp-s632-west", sheetId: MASONRY_SHEET, viewId: ids.west, center: { x: 720, y: 160 } },
    { type: "place_viewport", viewportId: "vp-s632-lintel", sheetId: MASONRY_SHEET, viewId: ids.lintel, center: { x: 722, y: 330 } },
    { type: "place_viewport", viewportId: "vp-s632-lintels", sheetId: MASONRY_SHEET, viewId: ids.lintels, center: { x: 580, y: 520 } },
    {
      type: "add_field_block", itemId: "calc-s632-south", sheetId: MASONRY_SHEET, at: { x: 320, y: 24 }, textSize: 1.4,
      block: { graphics: { cellPaddingMm: 1.1 }, template: "Masonry wall schedule and checks", subjectId: ids.masonry[0], title: "SOUTH WALL MASONRY (SYNTHETIC)", calc: { template: MASONRY_SHEET_ID } },
    } as Command,
    {
      type: "add_field_block", itemId: "calc-s632-north", sheetId: MASONRY_SHEET, at: { x: 482, y: 84 }, textSize: 1.4,
      block: { graphics: { cellPaddingMm: 1.1 }, template: "Masonry wall schedule and checks", subjectId: ids.masonry[1], title: "NORTH WALL MASONRY (SYNTHETIC)", calc: { template: MASONRY_SHEET_ID } },
    } as Command,
    {
      type: "create_text_note", itemId: "note-s632-basis", ownerId: MASONRY_SHEET, at: { x: 482, y: 24 }, width: 190, textSize: 2.1,
      paragraphs: [{ runs: [{ text: "MASONRY LAID FROM THE WALLS", bold: true }] }, ...[
        "1. THE ENGINEER STATES UNITS, GROUT, BARS, LINTELS, BOND BEAMS, SUPPORT, BEARING AND LOADS. UNITS AND CUTS FOLLOW THE WALL AND ITS OPENINGS, AND CHANGE WITH THEM.",
        "2. STRENGTH IS WORKED OUT BY TMS 402-16 STRENGTH DESIGN. ANOTHER EDITION, OR NONE RECORDED, IS NOT CHECKED. DETAILING LIMITS ARE LISTED APART.",
        "3. EACH WALL STANDS ON ITS DECLARED FOOTING. THE NORTH WALL'S DOWELS ARE CHECKED IN IT, CLEAR OF ITS BARS, AND THE EAST WALL'S BOLTS UNDER THE PLATE. THE REST IS WORKED OUT WHERE THE SCHEDULE SAYS.",
        "4. THE EAST WALL IS SIX COURSES WITH A WOOD-FRAMED WALL BOLTED ON TOP. THE WEST WINDOW HAS A PRECAST LINTEL, HELD TO THE STRENGTH STATED FOR IT.",
        "5. A STRIP BESIDE AN OPENING TAKES HALF OF WHAT THE OPENING SHEDS. HORIZONTAL BARS COUNT BY THE GREATEST HEIGHT WITHOUT ONE.",
        "6. THE NORTH WALL HAS A MOVEMENT JOINT, WIRE IN ITS BED JOINTS AND BRICK OUTSIDE. WIRE AND BRICK ADD NO STRENGTH. THE SHORT WALL INSIDE IS TIED TO IT BY BENT BARS AT TWO BOND BEAMS.",
        "7. L1 TO L5 NAME THE LINTELS HERE AND ON S-633. THEIR TAGS AND THE LINTEL SCHEDULE READ THE SAME LINTELS AS LAID.",
        "SYNTHETIC LOADS AND STRENGTHS. NOT FOR CONSTRUCTION.",
      ].map((text) => ({ runs: [{ text }] }))],
    } as Command,
  ];
}
