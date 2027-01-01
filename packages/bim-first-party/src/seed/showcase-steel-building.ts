// SPDX-License-Identifier: Apache-2.0
import type { Command, Vec2 } from "@permitzip/bim-kernel";
import {
  CFS_BUILDING_SHEET_ID, CFS_FLOOR_CATEGORY, CFS_FLOOR_CLASS, CFS_ROOF_CATEGORY, CFS_ROOF_CLASS, CFS_WALL_CATEGORY, CFS_WALL_CLASS, cfsBuildingValues, cfsDeckValues, cfsWallValues, GRAVITY_TRANSFER_CATEGORY, GRAVITY_TRANSFER_CLASS,
  GRAVITY_TRANSFER_SHEET_ID, transferSettingValues, type CfsFloorSettingsInput, type CfsKeptBuilding, type CfsRoofSettingsInput, type CfsWallSettingsInput,
} from "@permitzip/bim-pack-structural";

/**
 * S-661: a small two-story building in cold-formed steel, its loads carried from the roof to its footings and its
 * framing chosen together.
 *
 * 16 ft x 20 ft. A tied 6 in 12 gable bears on the upper walls and a joist floor on the lower ones, 11 ft tall, with a
 * door and a window. Each wall takes the load on every stud, header and jack from the gravity path. The schedules
 * compare the framing again from the model each time. Checked to AISI S100-16 and S240-15 under the records S-631
 * makes. Every load, strength and source is invented. Far from the campus, east of S-634.
 */

const IN = 25.4;
const FT = 304.8;
const SYN = "Synthetic: stated by the engineer for this sheet";
const at = (xIn: number, yIn: number): Vec2 => ({ x: Math.round((1_015_000 + xIn * IN) * 1000) / 1000, y: Math.round((860_000 + yIn * IN) * 1000) / 1000 });
const [WIDE, LONG, THICK] = [192, 240, 6.125];
const HALF = THICK / 2;
/** The underside of a 10 in joist under a 3/4 in deck at Level 2, 12 ft up, and of a rafter on 8 ft walls over it. */
const LOWER = 144 - 10.75;
const UPPER = 96;
const PLUMB = 8 * Math.sqrt(1.25);

export const STEEL_BUILDING_GROUP = "group-s661-steel-building";
export const STEEL_BUILDING_SHEET = "sheet-s661-steel-building";
export const STEEL_BUILDING = {
  floor: "s661-floor", roof: "s661-roof", floorSet: "s661-floor-framing", roofSet: "s661-roof-framing", path: "s661-path", footings: ["s661-f1", "s661-f2"], openings: ["s661-door", "s661-window"],
  walls: [
    { wall: "s661-w-west-1", set: "s661-west-1", x: HALF, level: "L1" }, { wall: "s661-w-east-1", set: "s661-east-1", x: WIDE - HALF, level: "L1" },
    { wall: "s661-w-west-2", set: "s661-west-2", x: HALF, level: "L2" }, { wall: "s661-w-east-2", set: "s661-east-2", x: WIDE - HALF, level: "L2" },
  ],
} as const;
export const STEEL_BUILDING_VIEWS = ["view-s661-plan", "view-s661-section", "view-s661-3d"] as const;

const elsewhere = (keys: readonly string[]) => Object.fromEntries(keys.map((k) => [k, SYN]));
const strength = (availableLb: number, upliftLb: number) => ({ availableLb, upliftLb, source: SYN });
const STEEL = { method: "ASD", fyKsi: 50, fuKsi: 65, materialSource: "Synthetic: Grade 50 steel as stated", loadSource: SYN } as const;
const WALL_OPEN = ["connections", "anchorage", "top_track", "opening_track", "header_ends", "uplift", "lateral"] as const;
const DECK_OPEN = ["edges", "supports", "diaphragm", "built_up", "uplift", "other_loads", "vibration"] as const;
const HELD = { topIn: "held", bottomIn: "held", source: SYN } as const;
const LOADS = { floorDead: 15, floorLive: 40, roofDead: 15, snow: 30 } as const;

const FLOOR: CfsFloorSettingsInput = {
  kind: "floor", hostId: STEEL_BUILDING.floor,
  design: { ...STEEL, combination: "D + L", steadyPsf: LOADS.floorDead, patternPsf: LOADS.floorLive, service: { steadyPsf: 0, patternPsf: LOADS.floorLive, spanOver: 360, source: SYN }, bracing: HELD, connections: { joist_beam: strength(1800, 600) }, separately: elsewhere(DECK_OPEN) },
  layout: { joist: "1000S162-54", rim: "1000T200-54", spacingMm: 16 * IN, directionDeg: 0, supports: [STEEL_BUILDING.walls[0].wall, STEEL_BUILDING.walls[1].wall], coating: "G60" },
};
const ROOF: CfsRoofSettingsInput = {
  kind: "roof", hostId: STEEL_BUILDING.roof,
  design: { ...STEEL, combination: "D + S", steadyPsf: LOADS.roofDead, patternPsf: LOADS.snow, service: { steadyPsf: 0, patternPsf: LOADS.snow, spanOver: 240, source: SYN }, bracing: HELD, connections: { rafter_wall: strength(1500, 700), rafter_ridge: strength(1500, 700), tie_rafter: strength(1800, 700) }, separately: elsewhere([...DECK_OPEN, "ties"]) },
  layout: { rafter: "800S162-54", spacingMm: 16 * IN, supports: [STEEL_BUILDING.walls[2].wall, STEEL_BUILDING.walls[3].wall], ridge: { size: "1000S162-54", plies: 1 }, ties: { size: "600S162-54", netAreaIn2: 0.4 }, coating: "G60" },
};
export interface SteelBuildingSizes { readonly stud: string; readonly track: string; readonly header: string }
const wallOf = (wallId: string, s: SteelBuildingSizes): CfsWallSettingsInput => ({
  wallId,
  layout: { stud: s.stud, track: s.track, header: s.header, spacingMm: 16 * IN, bearing: "bearing", jacks: 1, kings: 1, coating: "G60", punchouts: { widthIn: 1.5, lengthIn: 4, spacingIn: 24, firstIn: 24, endClearIn: 10 }, bridging: { kind: "channel", designation: "150U050-54", maxSpacingMm: 1220 } },
  design: {
    ...STEEL, combination: "ASCE 7-22 ASD, from the path", trackFuKsi: 65, studAxialLb: 0, transversePsf: 25, servicePsf: 15, spanOver: 360, seat: { gapIn: 0.125, source: SYN }, bracing: { perStudLb: 200, anchorLb: 3000, stiffnessLbPerIn: 2000, anchored: ["*"], source: SYN },
    takedown: { path: STEEL_BUILDING.path, asce7: "2022", ownWeight: { psf: 8, source: SYN }, throughFloor: { availableLb: 5000, source: "Synthetic: solid blocking under each stud" } }, separately: elsewhere(WALL_OPEN),
  },
});
/** What each wall has now: the lightest that passes with one stud for each story, put on with structural.applySteelBuilding. */
export const STEEL_BUILDING_SIZES: Readonly<Record<string, SteelBuildingSizes>> = Object.fromEntries(STEEL_BUILDING.walls.map((w) => [w.set, w.level === "L1" ? { stud: "600S162-54", track: "600T125-54", header: "800S162-97" } : { stud: "600S162-33", track: "600T125-33", header: "800S162-97" }]));

const quoted = ["600S162-33", "600S162-43", "600T125-33", "600T125-43"].map((section) => ({ section, fyKsi: 50, fuKsi: 65, source: "Synthetic: supplier's quote, item by item" }));
const carries = {
  studLoad: "Synthetic: each stud's load comes from the path", steel: quoted,
  evidence: [
    { of: ["bracing", "seat", ...[...new Set([...WALL_OPEN, ...DECK_OPEN])].map((k) => `separately.${k}`)], for: "listed" as const, why: "Synthetic: worked out for every size and spacing listed" },
    { of: ["joist_beam"], for: "listed" as const, why: "Synthetic: the same angle and screws fit every joist listed" },
  ],
};
const WALLS: readonly string[] = STEEL_BUILDING.walls.map((w) => w.set);
const studs = { studs: ["600S162-33", "600S162-43", "600S162-54"], carries };
/** What was listed, and what each wall had first. */
export const STEEL_BUILDING_CHOICES: CfsKeptBuilding = {
  search: {
    sets: { [STEEL_BUILDING.floorSet]: { joists: ["1000S162-54", "1000S200-68"], spacingsMm: [16 * IN, 24 * IN], carries }, ...Object.fromEntries(WALLS.map((w) => [w, w === STEEL_BUILDING.walls[0].set ? { ...studs, headers: ["800S162-68", "800S162-97"] } : studs])) },
    groups: [{ name: "the lower walls", sets: WALLS.slice(0, 2) }, { name: "the upper walls", sets: WALLS.slice(2) }],
  },
  first: Object.fromEntries(WALLS.slice(2).map((w) => [w, { first: { stud: "600S162-54", track: "600T125-54" } }])),
};

/** The building, its framing, its footings and its gravity path. Run after S-631, whose AISI records the checks read. */
export function showcaseSteelBuilding(sizes = STEEL_BUILDING_SIZES, choices = STEEL_BUILDING_CHOICES): readonly Command[] {
  const B = STEEL_BUILDING;
  const box = (x0: number, y0: number, x1: number, y1: number) => [at(x0, y0), at(x1, y0), at(x1, y1), at(x0, y1)];
  const record = (elementId: string, levelId: string, category: string, classId: string, position: Vec2, out: { readonly values: Record<string, string | null> } | { readonly refused: string }, more: Record<string, string | null> = {}): Command => {
    if ("refused" in out) throw new Error(`${elementId}: ${out.refused}`);
    return { type: "create_element", elementId, levelId, kind: "component", category, classId, placement: { kind: "point", position, rotationDeg: 0 }, size: { widthMm: 300, depthMm: 300 }, values: Object.fromEntries(Object.entries({ ...out.values, ...more }).filter(([, v]) => v !== null)) } as Command;
  };
  const kept = cfsBuildingValues(choices);
  if ("refused" in kept) throw new Error(`${B.path}: ${kept.refused}`);
  const load = (psf: number) => ({ psf, source: SYN });
  const hosted = (elementId: string, openingType: "door" | "window", sFt: number, wIn: number, hIn: number, sillIn: number, mark: string): Command =>
    ({ type: "create_hosted", elementId, kind: "opening", openingType, hostId: B.walls[0].wall, s: Math.round(sFt * FT), side: 1, mark, size: { widthMm: Math.round(wIn * IN), heightMm: Math.round(hIn * IN) }, ...(openingType === "window" ? { values: { "opening.sill_mm": Math.round(sillIn * IN) } } : {}) } as Command);
  return [
    ...B.walls.map((w): Command => ({ type: "create_element", elementId: w.wall, levelId: w.level, kind: "wall", placement: { kind: "line", start: at(w.x, 0), end: at(w.x, LONG) }, size: { thicknessMm: THICK * IN, heightMm: (w.level === "L1" ? LOWER : UPPER) * IN } })),
    hosted(B.openings[0], "door", 5, 36, 80, 0, "661"), hosted(B.openings[1], "window", 14, 48, 48, 36, "W661"),
    { type: "create_element", elementId: B.floor, levelId: "L2", kind: "slab", placement: { kind: "area", outline: box(0, 0, WIDE, LONG) }, size: { thicknessMm: 0.75 * IN }, values: { mark: "S661 DECK" } } as Command,
    { type: "create_element", elementId: B.roof, kind: "architecture.roof", levelId: "L2", placement: { kind: "area", outline: box(-12, 0, WIDE + 12, LONG) }, size: { thicknessMm: IN },
      values: { "architecture.roof_form": "gable", "architecture.slope_rise": 0.5, "architecture.slope_direction_deg": 0, "architecture.base_offset_mm": Math.round((UPPER + PLUMB - 6) * IN * 1000) / 1000, mark: "S661 ROOF" } } as Command,
    ...B.footings.map((elementId, i): Command => ({ type: "create_element", elementId, levelId: "L1", kind: "component", category: "footing", classId: "struct.footing", placement: { kind: "point", position: at(i ? WIDE - HALF : HALF, LONG / 2), rotationDeg: 0 }, size: { widthMm: 24 * IN, depthMm: (LONG + 24) * IN }, values: { "struct.footing_thickness_mm": 254, mark: `SF${i + 1}` } } as Command)),
    record(B.floorSet, "L2", CFS_FLOOR_CATEGORY, CFS_FLOOR_CLASS, at(WIDE / 2, LONG / 2), cfsDeckValues(FLOOR)),
    record(B.roofSet, "L2", CFS_ROOF_CATEGORY, CFS_ROOF_CLASS, at(WIDE / 2, LONG / 2 + 12), cfsDeckValues(ROOF)),
    record(B.path, "L1", GRAVITY_TRANSFER_CATEGORY, GRAVITY_TRANSFER_CLASS, at(-36, -36), transferSettingValues({
      framing: [B.floorSet, B.roofSet], floorLoads: { dead: load(LOADS.floorDead), floor_live: load(LOADS.floorLive) }, roofLoads: { dead: load(LOADS.roofDead), snow: load(LOADS.snow) },
    }), kept.values),
    ...B.walls.map((w) => record(w.set, w.level, CFS_WALL_CATEGORY, CFS_WALL_CLASS, at(w.x, LONG / 2), cfsWallValues(wallOf(w.wall, sizes[w.set] ?? { stud: "600S162-54", track: "600T125-54", header: "800S162-97" })))),
  ];
}

/** A plan, a section, a 3D view, the choices compared and the path they stand on. */
export function showcaseSteelBuildingSheet(): readonly Command[] {
  const B = STEEL_BUILDING;
  const [plan, section, threeD] = STEEL_BUILDING_VIEWS;
  const show = { groupDisplay: { [STEEL_BUILDING_GROUP]: "show" as const }, discipline: "structure" as const };
  const crop = { min: at(-36, -36), max: at(WIDE + 36, LONG + 36) };
  const [start, end] = [at(WIDE + 48, 78), at(-24, 78)];
  const deck = [B.floor, B.roof];
  const put = (viewId: string, x: number, y: number): Command => ({ type: "place_viewport", viewportId: viewId.replace("view-", "vp-"), sheetId: STEEL_BUILDING_SHEET, viewId, center: { x, y } });
  const schedule = (itemId: string, template: string, subjectId: string, title: string, x: number, y: number, options: Record<string, number> = {}): Command => ({ type: "add_field_block", itemId, sheetId: STEEL_BUILDING_SHEET, at: { x, y }, textSize: 1.4, block: { template: title, subjectId, title, calc: { template, options } } } as Command);
  return [
    { type: "create_group", groupId: STEEL_BUILDING_GROUP, name: "S-661 Steel Building", description: "A synthetic two-story building in cold-formed steel, its footings and gravity path; shown only on S-661.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", groupId: STEEL_BUILDING_GROUP, ids: [B.floor, B.roof, B.floorSet, B.roofSet, B.path, ...B.footings, ...B.openings, ...B.walls.flatMap((w) => [w.wall, w.set])] },
    { type: "create_view", viewId: plan, name: "Steel Building, Level 2 Floor Framing", viewType: "floor_plan", crop, props: { ...show, level: "Level 2", scale: 48, detailLevel: "fine" } } as Command,
    { type: "create_view", viewId: section, name: "Steel Building, Section", viewType: "section", crop: { min: { x: 0, y: -2 * FT }, max: { x: (WIDE + 72) * IN, y: 26 * FT } }, props: { ...show, scale: 64, detailLevel: "fine", hiddenElementIds: deck, section: { start, end, depthMm: 6 * FT, direction: -1, referencingViewId: plan } } } as Command,
    { type: "create_view", viewId: threeD, name: "Steel Building Framing, 3D", viewType: "three_d", crop, props: { ...show, scale: 96, hiddenElementIds: deck } } as Command,
    { type: "set_3d_crop_box", viewId: threeD, box: { center: { ...at(WIDE / 2, LONG / 2), z: 12.5 * FT }, halfSize: { x: 10 * FT, y: 12 * FT, z: 14 * FT }, rotationDeg: 0 } } as Command,
    { type: "create_sheet", sheetId: STEEL_BUILDING_SHEET, number: "S-661", name: "STEEL FRAMING CHOSEN TOGETHER", discipline: "structure", group: "Structural", sortOrder: 367.9999991 } as Command,
    put(plan, 130, 120), put(section, 130, 330), put(threeD, 130, 505),
    schedule("calc-s661-building", CFS_BUILDING_SHEET_ID, B.path, "ROOF, FLOOR AND WALL FRAMING COMPARED TOGETHER (SYNTHETIC)", 270, 24),
    schedule("calc-s661-path", GRAVITY_TRANSFER_SHEET_ID, B.path, "GRAVITY PATH TO THE FOOTINGS (SYNTHETIC)", 560, 170, { memberRows: 0 }),
    {
      type: "create_text_note", itemId: "note-s661-basis", ownerId: STEEL_BUILDING_SHEET, at: { x: 560, y: 24 }, width: 200, textSize: 2.1, paragraphs: [{ runs: [{ text: "STEEL FRAMING CHOSEN TOGETHER", bold: true }] }, ...[
        "1. THE ROOF AND FLOOR BRING THEIR LOADS TO THE WALLS WHERE EACH RAFTER AND JOIST BEARS. EACH UPPER STUD PUTS ITS LOAD THROUGH THE FLOOR ONTO THE WALL UNDER IT. NOTHING IS SPREAD OUT THAT ISN'T.",
        "2. JOISTS AT 24 IN WEIGH LESS THAN JOISTS AT 16 IN. THEY LAND BETWEEN STUDS AND BEND THE TRACK PAST ITS STRENGTH, SO THE LIGHTER FLOOR IS NOT CHOSEN.",
        "3. THE ENGINEER ASKED FOR ONE STUD IN EACH STORY. THE SCHEDULE SAYS WHAT THAT ADDS AND WHICH SIZES DON'T PASS. KINGS, JACKS AND HEADERS ARE COUNTED APART.",
        "4. HOW WIND OR AN EARTHQUAKE REACHES THE WALLS, UPLIFT, AND THE SOIL UNDER THE FOOTINGS ARE NOT WORKED OUT HERE.",
        "SYNTHETIC LOADS AND STRENGTHS. NOT FOR CONSTRUCTION.",
      ].map((text) => ({ runs: [{ text }] }))],
    } as Command,
  ];
}
