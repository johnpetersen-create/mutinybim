// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";
import {
  CFS_SHEAR_WALL_SHEET_ID, CFS_SHEET_ID, CFS_STRAP_WALL_SHEET_ID, CFS_WALL_CATEGORY, CFS_WALL_CLASS, cfsWallValues, FLOOR_FRAMING_CATEGORY, FLOOR_FRAMING_CLASS, floorSettingValues, FRAMING_KEYS, WALL_FRAMING_CATEGORY, WALL_FRAMING_CLASS, type CfsWallSettingsInput,
  CFS_OPTIONS_SHEET_ID, cfsSearchValues, type CfsKeptSearch,
} from "@permitzip/bim-pack-structural";

/**
 * S-631: a room framed in cold-formed steel (structural.steelWall), with one
 * wall left in wood. Studs, track, headers, jacks, kings, cripples and channel
 * bridging come from the walls, a door and a window; steel joists span between
 * two of them. The members are checked to AISI S100-16 from stated loads.
 *
 * 20 ft x 14 ft, far from the campus, beside S-613. Every load and strength is synthetic.
 */
const FT = 304.8;
const IN = 25.4;
const X0 = 940_000;
const Y0 = 820_000;
const W = 240;
const D = 168;
const T = 3.0625;
const SYN = "Synthetic, stated for this sheet";

export const STEEL_FRAMING_SHEET = "sheet-s631-steel-framing";
export const STEEL_FRAMING_GROUP = "group-s631-steel-framing";
export const STEEL_FRAMING_IDS = {
  floor: "s631-floor",
  walls: ["s631-w-south", "s631-w-north", "s631-w-east", "s631-w-west"],
  openings: ["s631-door", "s631-window"],
  /** North, its header's split said, and east, nothing said. */
  paired: ["s631-window-north", "s631-window-east"],
  steel: ["s631-cfs-south", "s631-cfs-north", "s631-cfs-east"],
  wood: "s631-wood-west",
  floorFraming: "s631-floor-framing",
  records: ["det-code-structural-aisi-s100", "det-code-structural-aisi-s240"],
  plan: "view-s631-plan",
  joists: "view-s631-plan-l2",
  section: "view-s631-section",
} as const;
const ids = STEEL_FRAMING_IDS;
const at = (xIn: number, yIn: number) => ({ x: Math.round(X0 + xIn * IN), y: Math.round(Y0 + yIn * IN) });
type Values = Readonly<Record<string, string | number | null>>;
const ok = (r: { readonly values: Values } | { readonly refused: string }): Record<string, string | number> => {
  if ("refused" in r) throw new Error(`S-631: ${r.refused}`);
  return Object.fromEntries(Object.entries(r.values).flatMap(([k, v]) => (v === null ? [] : [[k, v]])));
};
/** From the window's far king to the end stud: over twice as tall as long, so its chords are checked as a frame too. */
const BAY = [181.605 * IN, 230.802 * IN] as const;
const SOUTH: NonNullable<CfsWallSettingsInput["systems"]> = {
  landing: { spacingMm: 16 * IN, firstMm: 5 * IN, loadLb: 120, source: SYN },
  openings: { bracedIn: "held", bracingSource: SYN, end: { availableLb: 400, source: SYN } },
  header: { assembly: "box", detail: SYN, topTrackFlanges: "down_over_header", ends: { availableLb: 1600, source: SYN } },
  uplift: { combination: "0.6D + 0.6W", source: SYN, studLb: 120, headerPlf: 60, offAnchorIn: 4, screws: { size: "No. 10", diameterIn: 0.19, nominalShearLb: 1400, count: 2, edgeIn: 0.6, source: SYN }, opening: { headerTieLb: 500, holdDownLb: 900, kingNetAreaIn2: 0.3, source: SYN } },
  anchors: { spacingMm: 32 * IN, shearLb: 900, tensionLb: 1200, bearingLb: 4000, source: SYN },
  panels: [{
    kind: "strap", name: "A", fromMm: BAY[0], toMm: BAY[1], shearLb: 200, combination: "0.6D + 0.6W", loadSource: SYN, basis: "other", strap: { widthIn: 2, thicknessIn: 0.0451, fyKsi: 33, fuKsi: 45, faces: 1, source: SYN }, strapEnd: { kind: "welded", availableLb: 2500, source: SYN },
    frame: { topInertiaIn4: 0.05, topAreaIn2: 0.48, holdDownHeightIn: 10, source: SYN }, chord: { count: 1, gravityLb: 500, leastGravityLb: 300, lyIn: 48, ltIn: 48, bracingSource: SYN, end: { kind: "connector", source: SYN } },
    holdDown: { availableLb: 3500, stretchIn: 0.1, source: SYN }, shearAnchorage: { availableLb: 1500, source: SYN }, drift: { amplify: 1, limitIn: 0.54, source: SYN },
    above: { overturningLb: 200, source: SYN },
  }],
};
/** Two C-sections back to back over a window, a cripple close to a jack. What each web takes is said, with its source, or left unsaid. */
const pairedHeader = (said: boolean): NonNullable<CfsWallSettingsInput["systems"]> => ({
  header: {
    assembly: "back_to_back", detail: SYN, fasteners: { spacingIn: 3, gaugeIn: 5, tensionLb: 3000, source: SYN }, ends: { availableLb: 1600, source: SYN },
    ...(said ? { webShare: { each: "half" as const, flanges: "fastened" as const, source: "Synthetic: jack and cripples centered on both webs, track screwed to all four flanges" } } : {}),
  },
});
/** A wall by itself, flattened as a block's options are: straps on one face and a finish stronger than the least that counts. */
const STRAP_2020 = {
  edition: "2020", basis: "seismic", method: "LRFD", heightFt: 9, lengthFt: 8, shearLb: 5640, combination: "1.2D + 1.0E", loadSource: SYN, "sway.kind": "factor", "sway.b2": 1.08, "sway.method": "LRFD", "sway.source": SYN, "finish.kind": "stated", "finish.meanPlf": 350, "finish.source": SYN,
  "strap.widthIn": 4, "strap.thicknessIn": 0.0566, "strap.fyKsi": 50, "strap.fuKsi": 65, "strap.faces": 1, "strap.ry": 1.1, "strap.rt": 1.1, "strap.source": SYN, "strapEnd.kind": "welded", "strapEnd.availableLb": 13_000, "strapEnd.source": SYN,
  "chord.designation": "600S250-97", "chord.count": 2, "chord.fyKsi": 50, "chord.fuKsi": 65, "chord.materialSource": SYN, "chord.gravityLb": 1500, "chord.leastGravityLb": 800, "chord.lyIn": 54, "chord.ltIn": 54, "chord.bracingSource": SYN, "chord.end.kind": "connector", "chord.end.source": SYN,
  "holdDown.availableLb": 14_000, "holdDown.stretchIn": 0.1, "holdDown.source": SYN, "shearAnchorage.availableLb": 12_000, "shearAnchorage.source": SYN, "drift.amplify": 3.5, "drift.limitIn": 2.7, "drift.source": SYN,
};
/** Beside an opening, its chords two studs back to back in track: they can punch through it, S240-20 B3.2.5.1(c). */
const JAMB_2020 = {
  edition: "2020", basis: "other", method: "ASD", heightFt: 9, lengthFt: 8, shearLb: 600, combination: "0.6D + 0.6W", loadSource: SYN, "sway.kind": "included", "sway.source": SYN,
  "strap.widthIn": 2, "strap.thicknessIn": 0.0451, "strap.fyKsi": 33, "strap.fuKsi": 45, "strap.faces": 1, "strap.source": SYN, "strapEnd.kind": "welded", "strapEnd.availableLb": 2500, "strapEnd.source": SYN,
  "chord.designation": "600S162-54", "chord.count": 2, "chord.fyKsi": 50, "chord.fuKsi": 65, "chord.materialSource": SYN, "chord.gravityLb": 500, "chord.leastGravityLb": 300, "chord.lyIn": 48, "chord.ltIn": 48, "chord.bracingSource": SYN,
  "chord.end.kind": "track", "chord.end.thicknessIn": 0.0566, "chord.end.fuKsi": 45, "chord.end.flangeIn": 1.25, "chord.end.pair": "back_to_back_jamb", "chord.end.seat.gapIn": 0.125, "chord.end.seat.source": SYN,
  "holdDown.availableLb": 3500, "holdDown.stretchIn": 0.1, "holdDown.source": SYN, "shearAnchorage.availableLb": 1500, "shearAnchorage.source": SYN, "drift.amplify": 1, "drift.limitIn": 0.54, "drift.source": SYN,
};
/** One loaded stud a side beside an opening, by LRFD: S100 G5 is the lower rule for its end, where ASD would take S240-20's. */
const JAMB_LRFD_2020 = {
  ...(({ "chord.end.pair": _pair, ...rest }) => rest)(JAMB_2020), method: "LRFD", combination: "0.9D + 1.0W", shearLb: 1000, "chord.designation": "600S162-68", "chord.count": 1, "chord.gravityLb": 900, "chord.leastGravityLb": 450,
  "chord.end.thicknessIn": 0.0713, "chord.end.place": "opening_lips",
};
/** A sheathed wall by itself, under the same edition: finish on its other face, and a B2 of its own. */
const SHEATHED_2020 = {
  edition: "2020", basis: "seismic", method: "LRFD", heightFt: 9, lengthFt: 8, shearLb: 2800, combination: "1.2D + 1.0E", loadSource: SYN, "sway.kind": "factor", "sway.b2": 1.08, "sway.method": "LRFD", "sway.source": SYN, "finish.kind": "stated", "finish.meanPlf": 220, "finish.source": SYN,
  "sheathing.material": "wood", "sheathing.nominalPlf": 900, "sheathing.table.document": "Synthetic, not a standard's value", "sheathing.table.table": "Synthetic table", "sheathing.table.row": "Synthetic row, 6 in edges", "sheathing.table.maxAspect": 2, "sheathing.table.minMils": 33,
  "sheathing.blocked": true, "sheathing.edgeScrewIn": 6, "sheathing.stiffness.thicknessIn": 0.4375, "sheathing.stiffness.panel": "osb", "sheathing.stiffness.gKsi": 200, "sheathing.stiffness.source": SYN, "sheathing.detail": SYN,
  "framing.stud": "600S162-54", "framing.track": "600T125-54", "framing.fyKsi": 50, "framing.spacingIn": 16,
  "chord.designation": "600S162-68", "chord.count": 2, "chord.fyKsi": 50, "chord.fuKsi": 65, "chord.materialSource": SYN, "chord.gravityLb": 1500, "chord.leastGravityLb": 800, "chord.lyIn": 48, "chord.ltIn": 48, "chord.bracingSource": SYN, "chord.end.kind": "connector", "chord.end.source": SYN,
  "holdDown.availableLb": 14_000, "holdDown.stretchIn": 0.1, "holdDown.source": SYN, "shearAnchorage.availableLb": 12_000, "shearAnchorage.source": SYN, "collector.share": 0.5, "collector.availableLb": 6000, "collector.source": SYN, "drift.amplify": 4, "drift.limitIn": 2.7, "drift.source": SYN,
};
/** Thin sections that can be had in 50 ksi steel, each confirmed by itself. */
export const inGrade50 = (...sections: readonly string[]) => sections.map((section) => ({ section, fyKsi: 50, fuKsi: 65, source: "Synthetic supplier's quote 12" }));
/** Studs compared for the south wall. None passes: the strapped bay is open whatever the studs are. */
export const STEEL_WALL_CHOICES: CfsKeptSearch = { search: { studs: ["600S162-33", "600S162-43", "600S162-54"], spacingsMm: [16 * IN, 24 * IN], carries: {
  studLoad: SYN, steel: inGrade50("600S162-33", "600T125-33", "600S162-43", "600T125-43"),
  evidence: [{ of: ["bracing", "opening_bracing", "opening_track_ends", "header_detail", "header_ends", "hold_downs", "opening_ties", "anchor_offset", "anchors", "separately.connections"], for: "listed", why: "Synthetic: worked out for every size and spacing listed" }],
} } };
type Ends = readonly [readonly [number, number], readonly [number, number]];
type Side = readonly [string, Ends];
const SIDES: readonly [Side, Side, Side, Side] = [
  [ids.walls[0], [[T, T], [W - T, T]]], [ids.walls[1], [[T, D - T], [W - T, D - T]]], [ids.walls[2], [[W - T, T], [W - T, D - T]]], [ids.walls[3], [[T, T], [T, D - T]]],
];
const component = (elementId: string, levelId: string, category: string, classId: string, x: number, y: number, values: Values, size = { widthMm: 300, depthMm: 300 }, rotationDeg = 0): Command =>
  ({ type: "create_element", elementId, levelId, kind: "component", category, classId, placement: { kind: "point", position: at(x, y), rotationDeg }, size, values } as Command);

/** The room, its framing and the Codes of Record it is checked under. */
export function showcaseSteelFraming(): readonly Command[] {
  const [south, north, east, west] = ids.walls;
  const window = (elementId: string, hostId: string, mark: string, sFt: number, widthIn: number, heightIn: number): Command =>
    ({ type: "create_hosted", elementId, kind: "opening", openingType: "window", hostId, s: Math.round(sFt * FT), side: 1, mark, size: { widthMm: Math.round(widthIn * IN), heightMm: Math.round(heightIn * IN) }, values: { "opening.sill_mm": Math.round(36 * IN) } } as Command);
  const steel = (elementId: string, i: 0 | 1 | 2): Command => {
    const [wallId, [a, b]] = SIDES[i];
    return component(elementId, "L1", CFS_WALL_CATEGORY, CFS_WALL_CLASS, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2, { ...(i === 0 ? ok(cfsSearchValues(STEEL_WALL_CHOICES)) : {}), ...ok(cfsWallValues({
      wallId,
      layout: {
        stud: "600S162-54", track: "600T125-54", spacingMm: 16 * IN, bearing: "bearing", header: "800S162-68", jacks: 1, kings: 1, coating: "G60",
        punchouts: { widthIn: 1.5, lengthIn: 4, spacingIn: 24, firstIn: 24, endClearIn: 10 }, bridging: { kind: "channel", designation: "150U050-54", maxSpacingMm: 48 * IN },
      },
      design: {
        method: "ASD", combination: "D + L with 0.6W", loadSource: SYN, fyKsi: 50, fuKsi: 65, trackFuKsi: 65, materialSource: "Synthetic: Grade 50 steel as stated",
        studAxialLb: 600, transversePsf: 18, servicePsf: 12, spanOver: 360, headerPlf: { "*": 450 }, headerServicePlf: { "*": 360 },
        seat: { gapIn: 0.125, source: SYN }, bracing: { perStudLb: 200, anchorLb: 1500, stiffnessLbPerIn: 2000, anchored: ["*"], source: SYN },
        // The south wall works its track, headers, uplift, anchors and bracing out. On the others uplift and the building's lateral system are left open on purpose, and only the header is worked out.
        separately: Object.fromEntries((i === 0 ? (["connections"] as const) : (["connections", "anchorage", "top_track", "opening_track"] as const)).map((k) => [k, SYN])),
      },
      systems: i === 0 ? SOUTH : pairedHeader(i === 1),
      fasteners: { studToTrack: { size: "No. 8", perEnd: 2, source: SYN }, layers: [{ face: "left", board: "Gypsum board", screw: { size: "No. 6", source: SYN }, sheetWidthIn: 48, sheetHeightIn: 96, edgeIn: 12, fieldIn: 12 }], wastePercent: 10 },
    })) });
  };
  const record = (determinationId: string, key: string, instrument: string, edition: string, title: string): Command => ({
    type: "record_determination", determinationId, subject: { kind: "model" }, key: `code_of_record.structural.${key}`, title: `Structural Code of Record — ${title}`, value: title,
    inputs: [{ key: "instrument", value: instrument }, { key: "edition", value: edition }, { key: "jurisdiction", value: "US-VA" }, { key: "source_reference", value: "Synthetic Showcase record for S-631; illustrative only" }],
    reasoning: "Illustrative Structural Code of Record fixture; not a verified adoption record.", decidedBy: "Showcase fixture", decidedAt: "2026-12-26T12:00:00Z", edition, confidence: "high",
  } as Command);
  return [
    record(ids.records[0], "aisi_s100", "AISI S100", "2016", "AISI S100-16"),
    record(ids.records[1], "aisi_s240", "AISI S240", "2015", "AISI S240-15"),
    { type: "create_element", elementId: ids.floor, levelId: "L2", kind: "slab", placement: { kind: "area", outline: [at(0, 0), at(W, 0), at(W, D), at(0, D)] }, size: { thicknessMm: 0.75 * IN }, values: { mark: "S631 DECK" } } as Command,
    ...SIDES.map(([elementId, ends]): Command => ({
      type: "create_element", elementId, levelId: "L1", kind: "wall", placement: { kind: "line", start: at(...ends[0]), end: at(...ends[1]) }, topSurface: { to: "structure", elementId: ids.floor, offsetMm: -10 * IN }, size: { thicknessMm: 2 * T * IN },
    })),
    { type: "create_hosted", elementId: ids.openings[0], kind: "opening", openingType: "door", hostId: south, s: Math.round(5 * FT), side: 1, mark: "S631-D1", size: { widthMm: Math.round(36 * IN), heightMm: Math.round(80 * IN) } } as Command,
    window(ids.openings[1], south, "S631-N1", 13, 48, 44), window(ids.paired[0], north, "S631-N2", 9.75, 48, 44), window(ids.paired[1], east, "S631-N3", 7, 48, 44),
    steel(ids.steel[0], 0), steel(ids.steel[1], 1), steel(ids.steel[2], 2),
    component(ids.wood, "L1", WALL_FRAMING_CATEGORY, WALL_FRAMING_CLASS, T, D / 2, {
      [FRAMING_KEYS.wall]: west, [FRAMING_KEYS.studSize]: "2x6", [FRAMING_KEYS.studSpacing]: 16 * IN, [FRAMING_KEYS.topPlates]: 2, [FRAMING_KEYS.bearing]: "non_bearing", [FRAMING_KEYS.headerSize]: "2-2x10", [FRAMING_KEYS.jacksPerSide]: 1,
    }, { widthMm: Math.round((D - 2 * T) * IN), depthMm: Math.round(5.5 * IN) }, 90),
    component(ids.floorFraming, "L2", FLOOR_FRAMING_CATEGORY, FLOOR_FRAMING_CLASS, W / 2, D / 2, ok(floorSettingValues({
      floorId: ids.floor, joistSize: "1000S162-54", rimSize: "1000T125-54", spacingMm: 16 * IN, directionDeg: 90, supports: [south, north],
    })), { widthMm: Math.round(W * IN), depthMm: Math.round(D * IN) }),
  ];
}

/** Two plans, a section along the south wall, its schedule and notes. */
export function showcaseSteelFramingSheet(): readonly Command[] {
  const show = { groupDisplay: { [STEEL_FRAMING_GROUP]: "show" as const } };
  const plan = (viewId: string, name: string, level: string): Command => ({ type: "create_view", viewId, name, viewType: "floor_plan", crop: { min: at(-24, -24), max: at(W + 24, D + 24) }, props: { ...show, discipline: "structure", level, scale: 32, detailLevel: "medium" } } as Command);
  return [
    { type: "create_group", groupId: STEEL_FRAMING_GROUP, name: "S-631 Cold-Formed Steel Framing", description: "A synthetic room framed in cold-formed steel, with one wood wall; shown only on S-631.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", groupId: STEEL_FRAMING_GROUP, ids: [ids.floor, ...ids.walls, ...ids.openings, ...ids.paired, ...ids.steel, ids.wood, ids.floorFraming] },
    plan(ids.plan, "Steel Stud Walls, Level 1", "Level 1"),
    plan(ids.joists, "Steel Floor Joists, Level 2", "Level 2"),
    {
      type: "create_view", viewId: ids.section, name: "South Wall Steel Framing", viewType: "section", crop: { min: { x: -FT, y: -FT }, max: { x: 21 * FT, y: 12 * FT } },
      // The wall itself is hidden, so its framing shows: cut just outside the wall, looking at it.
      props: { ...show, discipline: "structure", scale: 32, hiddenElementIds: [...ids.walls, ...ids.openings, ...ids.paired, ids.wood, ids.steel[1], ids.steel[2]], section: { start: at(0, -6), end: at(W, -6), depthMm: 2 * FT, direction: 1, referencingViewId: ids.plan } },
    } as Command,
    { type: "create_sheet", sheetId: STEEL_FRAMING_SHEET, number: "S-631", name: "COLD-FORMED STEEL FRAMING", discipline: "structure", group: "Structural", sortOrder: 367.9921875 },
    { type: "place_viewport", viewportId: "vp-s631-l1", sheetId: STEEL_FRAMING_SHEET, viewId: ids.plan, center: { x: 150, y: 110 } },
    { type: "place_viewport", viewportId: "vp-s631-l2", sheetId: STEEL_FRAMING_SHEET, viewId: ids.joists, center: { x: 150, y: 310 } },
    { type: "place_viewport", viewportId: "vp-s631-section", sheetId: STEEL_FRAMING_SHEET, viewId: ids.section, center: { x: 150, y: 490 } },
    {
      type: "add_field_block", itemId: "calc-s631-south", sheetId: STEEL_FRAMING_SHEET, at: { x: 310, y: 24 }, textSize: 1.4,
      block: { template: "Steel wall framing schedule and checks", subjectId: ids.steel[0], title: "SOUTH WALL STEEL FRAMING (SYNTHETIC)", calc: { template: CFS_SHEET_ID } },
    } as Command,
    ...([["north", ids.steel[1], "NORTH WALL HEADER, BACK TO BACK, ITS SPLIT SAID (SYNTHETIC)", 150], ["east", ids.steel[2], "EAST WALL HEADER, THE SAME WITH NOTHING SAID (SYNTHETIC)", 253]] as const).map(([side, subjectId, title, y]) => ({
      type: "add_field_block", itemId: `calc-s631-headers-${side}`, sheetId: STEEL_FRAMING_SHEET, at: { x: 474, y }, textSize: 1.4,
      block: { template: "Steel wall framing schedule and checks", subjectId, title, calc: { template: CFS_SHEET_ID, options: { part: "headers" } } },
    } as Command)),
    {
      type: "add_field_block", itemId: "calc-s631-choices", sheetId: STEEL_FRAMING_SHEET, at: { x: 474, y: 400 }, textSize: 1.4,
      block: { template: "Steel framing choices compared", subjectId: ids.steel[0], title: "SOUTH WALL STUDS, COMPARED (SYNTHETIC)", calc: { template: CFS_OPTIONS_SHEET_ID } },
    } as Command,
    {
      type: "add_field_block", itemId: "calc-s631-strap-2020", sheetId: STEEL_FRAMING_SHEET, at: { x: 638, y: 24 }, textSize: 1.4,
      block: { template: "Strap-braced steel wall (AISI S400, S240)", title: "STRAP WALL UNDER S400-20 (SYNTHETIC, NOT IN THIS ROOM)", calc: { template: CFS_STRAP_WALL_SHEET_ID, options: { ...STRAP_2020 } } },
    } as Command,
    {
      type: "add_field_block", itemId: "calc-s631-jamb-2020", sheetId: STEEL_FRAMING_SHEET, at: { x: 310, y: 446 }, textSize: 1.4,
      block: { template: "Strap-braced steel wall (AISI S400, S240)", title: "STRAP WALL BESIDE AN OPENING, S240-20 (SYNTHETIC, NOT IN THIS ROOM)", calc: { template: CFS_STRAP_WALL_SHEET_ID, options: { ...JAMB_2020 } } },
    } as Command,
    {
      type: "add_field_block", itemId: "calc-s631-jamb-lrfd-2020", sheetId: STEEL_FRAMING_SHEET, at: { x: 638, y: 422 }, textSize: 1.4,
      block: { template: "Strap-braced steel wall (AISI S400, S240)", title: "THE SAME BY LRFD, ONE LOADED STUD A SIDE, S240-20 (SYNTHETIC, NOT IN THIS ROOM)", calc: { template: CFS_STRAP_WALL_SHEET_ID, options: { ...JAMB_LRFD_2020 } } },
    } as Command,
    {
      type: "add_field_block", itemId: "calc-s631-sheathed-2020", sheetId: STEEL_FRAMING_SHEET, at: { x: 638, y: 228 }, textSize: 1.4,
      block: { template: "Sheathed steel shear wall (AISI S400, S240)", title: "SHEATHED WALL UNDER S400-20 (SYNTHETIC, NOT IN THIS ROOM)", calc: { template: CFS_SHEAR_WALL_SHEET_ID, options: { ...SHEATHED_2020 } } },
    } as Command,
    {
      type: "create_text_note", itemId: "note-s631-basis", ownerId: STEEL_FRAMING_SHEET, at: { x: 474, y: 24 }, width: 150, textSize: 2.1,
      paragraphs: [{ runs: [{ text: "STEEL FRAMING WORKED OUT FROM THE WALLS", bold: true }] }, ...[
        "1. THE ENGINEER STATES STUD, TRACK, SPACING, HEADER, PUNCHOUTS, BRIDGING, BEARING AND LOADS. THE MEMBERS FOLLOW THE WALL AND ITS OPENINGS, AND CHANGE WITH THEM.",
        "2. STRENGTH IS WORKED OUT BY AISI S100-16 (EFFECTIVE WIDTH METHOD): LOCAL, DISTORTIONAL AND GLOBAL BUCKLING, SHEAR AND BENDING AT PUNCHOUTS, STUD ENDS IN TRACK, AND DEFLECTION. ANOTHER EDITION, OR NONE RECORDED, IS NOT CHECKED.",
        "3. THE WEST WALL IS WOOD. STEEL TRACK AND WOOD PLATES BUTT AT THE CORNERS AND ARE NEVER LAPPED.",
        "4. BRIDGING COUNTS AS BRACING ONLY FOR THE STRENGTH, STIFFNESS AND ANCHORAGE STATED FOR IT.",
        "5. PASSING MEMBERS DO NOT MAKE A FINISHED DESIGN. THE SOUTH WALL'S TRACK, HEADERS, UPLIFT, ANCHORS AND STRAPPED BAY ARE WORKED OUT FROM THE WALL AS WELL, FROM STATED LOADS AND CONNECTION STRENGTHS. ITS CHORDS AND HOLD-DOWN ALSO TAKE WHAT A STATED WALL ABOVE BRINGS. THE OTHER WALLS WORK OUT THEIR HEADERS AND LEAVE UPLIFT AND THE LATERAL SYSTEM OPEN.",
        "6. THE STRAPPED BAY STAYS NOT CHECKED: NOTHING SAYS WHETHER ITS SHEAR HAS THE BUILDING'S LEAN IN IT (S100 C1.2.1.1). THE TWO S400-20 WALLS AT THE RIGHT GIVE A B2 FOR THEIR OWN.",
        "7. THE NORTH AND EAST WINDOWS HAVE THE SAME BACK-TO-BACK HEADER, A CRIPPLE CLOSE TO EACH JACK. S100 GIVES THAT PAIR NO STRENGTH, SO IT IS TWO SINGLE WEBS, AND ONLY WHERE SOMEONE SAYS WHAT SHOWS EACH TAKES HALF. THE NORTH WALL SAYS. THE EAST WALL DOESN'T, AND STAYS OPEN. PROVISIONAL: NO TEST OF SUCH A HEADER WAS FOUND.",
        "SYNTHETIC LOADS AND STRENGTHS. NOT FOR CONSTRUCTION.",
      ].map((text) => ({ runs: [{ text }] }))],
    } as Command,
  ];
}
