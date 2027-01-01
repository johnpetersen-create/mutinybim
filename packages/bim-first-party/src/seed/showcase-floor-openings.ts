// SPDX-License-Identifier: Apache-2.0
import { OPENING_SILL_KEY, type Command } from "@permitzip/bim-kernel";
import {
  beamPocketValue, fixtureBackingValue, FLOOR_FRAMING_CATEGORY, FLOOR_FRAMING_CLASS, FLOOR_FRAMING_SHEET_ID, floorSettingValues, FRAMING_KEYS, GRAVITY_TRANSFER_CATEGORY, GRAVITY_TRANSFER_CLASS, GRAVITY_TRANSFER_SHEET_ID, plateSpliceValue, transferSettingValues, WALL_FRAMING_CATEGORY, WALL_FRAMING_CLASS,
} from "@permitzip/bim-pack-structural";

/**
 * S-628: a wood floor that isn't a plain rectangle (a stair opening, joists cantilevered over an exterior wall, an
 * angled edge), and the walls under it with their corner, tee, plate splice, backing and beam pocket stated. The same
 * house as the example residential-floor-openings. Its gravity path, to footings under the bearing walls, lists what
 * bears harder with live load left off the overhang. Every value is invented; far from the campus and hidden elsewhere.
 */
const FT = 304.8;
const IN = 25.4;
const X0 = 1_060_000;
const Y0 = 820_000;
const JOIST = 9.25 * IN;
const HEIGHT = 144 * IN - 0.75 * IN - JOIST; // To the joists' underside: 12 ft less the 3/4 in. deck and the 2x10s.
/** Inches along the joists, feet across them. */
const at = (xIn: number, yFt: number) => ({ x: X0 + xIn * IN, y: Y0 + yFt * FT });

export const FLOOR_OPENINGS_SHEET = "sheet-s628-floor-openings";
export const FLOOR_OPENINGS_GROUP = "group-s628-floor-openings";
export const FLOOR_OPENINGS_IDS = {
  floor: "s628-floor", floorFraming: "s628-floor-framing", window: "s628-w1",
  walls: { west: "s628-west", east: "s628-east", south: "s628-south", north: "s628-north", partition: "s628-partition" },
  framing: { west: "s628-f-west", east: "s628-f-east", south: "s628-f-south", north: "s628-f-north", partition: "s628-f-partition" },
  footings: { west: "s628-ft-west", east: "s628-ft-east" }, transfer: "s628-transfer",
  plan: "view-s628-plan", wallPlan: "view-s628-walls", elevation: "view-s628-east", threeD: "view-s628-3d",
} as const;
const ids = FLOOR_OPENINGS_IDS;

const stored = (s: { readonly value: string | null } | { readonly refused: string }): string => {
  if ("refused" in s || s.value === null) throw new Error(`S-628: ${"refused" in s ? s.refused : "nothing stated"}`);
  return s.value;
};
/** The floor's stated framing, with the backspan behind the east wall in feet. */
export function floorOpeningsValues(backspanFt = 6): Record<string, string | number | null> {
  const r = floorSettingValues({
    floorId: ids.floor, joistSize: "2x10", spacingMm: 16 * IN, directionDeg: 0, supports: [ids.walls.west, ids.walls.east], headerPlies: 2, trimmerPlies: 2, blockingAtSupports: true, bridgingRows: [5 * FT],
    cantilevers: { [ids.walls.east]: backspanFt * FT },
  });
  if ("refused" in r) throw new Error(`S-628: ${r.refused}`);
  return r.values;
}

const transferValues = (): Record<string, string | number | null> => {
  const r = transferSettingValues({
    framing: [ids.floorFraming],
    floorLoads: { dead: { psf: 10, source: "Synthetic dead load" }, floor_live: { psf: 40, source: "Synthetic residential live load" } },
  });
  if ("refused" in r) throw new Error(`S-628: ${r.refused}`);
  return r.values;
};

export function showcaseFloorOpenings(): readonly Command[] {
  const w = ids.walls;
  type Side = keyof typeof w;
  const sides: Readonly<Record<Side, { readonly from: readonly [number, number]; readonly to: readonly [number, number] }>> = {
    west: { from: [2.75, 0], to: [2.75, 12] }, east: { from: [192, 0], to: [192, 12] },
    south: { from: [2.75, 0], to: [192, 0] }, north: { from: [192, 12], to: [2.75, 12] }, partition: { from: [120, 9.5], to: [192, 9.5] },
  };
  const names = Object.keys(sides) as Side[];
  const thick = (side: Side) => (side === "partition" ? 3.5 : 5.5) * IN;
  const details: Partial<Record<Side, Record<string, string>>> = {
    east: {
      [FRAMING_KEYS.cornerDetail]: "california", [FRAMING_KEYS.teeDetail]: "flat_stud",
      [FRAMING_KEYS.splices]: stored(plateSpliceValue({ lapMm: 4 * FT, lower: [64 * IN], upper: [], bottom: [] })),
      [FRAMING_KEYS.backing]: stored(fixtureBackingValue([{ id: "GRAB", fromMm: 6 * FT, toMm: 8 * FT, heightMm: 34 * IN, size: "2x8", side: "left" }])),
    },
    south: { [FRAMING_KEYS.pockets]: stored(beamPocketValue([{ id: "B1", atMm: 8 * FT, widthMm: 3.5 * IN, depthMm: 9.25 * IN, bearingMm: HEIGHT - 9.25 * IN - 3 * IN, plies: 3 }])) },
  };
  const show = { groupDisplay: { [FLOOR_OPENINGS_GROUP]: "show" as const }, discipline: "structure" };
  const sheetId = FLOOR_OPENINGS_SHEET;
  return [
    {
      type: "create_element", elementId: ids.floor, levelId: "L2", kind: "slab",
      placement: { kind: "area", outline: [at(0, 0), at(228, 0), at(210, 12), at(0, 12)], holes: [[at(18, 4), at(114, 4), at(114, 7), at(18, 7)]] },
      size: { thicknessMm: 0.75 * IN }, values: { mark: "S628 DECK" },
    } as Command,
    ...names.map((side): Command => ({
      type: "create_element", elementId: w[side], levelId: "L1", kind: "wall",
      placement: { kind: "line", start: at(...sides[side].from), end: at(...sides[side].to) }, size: { thicknessMm: thick(side) }, topSurface: { to: "structure", elementId: ids.floor, offsetMm: -JOIST },
    } as Command)),
    { type: "create_hosted", elementId: ids.window, kind: "opening", openingType: "window", hostId: w.east, s: 2.5 * FT, side: 1, mark: "W1", size: { widthMm: 3 * FT, heightMm: 4 * FT }, values: { [OPENING_SILL_KEY]: 36 * IN } } as Command,
    ...names.map((side): Command => {
      const [a, b] = [at(...sides[side].from), at(...sides[side].to)];
      return {
        type: "create_element", elementId: ids.framing[side], levelId: "L1", kind: "component", category: WALL_FRAMING_CATEGORY, classId: WALL_FRAMING_CLASS,
        placement: { kind: "point", position: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, rotationDeg: (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI },
        size: { widthMm: Math.round(Math.hypot(b.x - a.x, b.y - a.y)), depthMm: Math.round(thick(side)) },
        values: {
          [FRAMING_KEYS.wall]: w[side], [FRAMING_KEYS.studSize]: side === "partition" ? "2x4" : "2x6", [FRAMING_KEYS.studSpacing]: 16 * IN, [FRAMING_KEYS.topPlates]: 2,
          [FRAMING_KEYS.bearing]: side === "partition" ? "non_bearing" : "bearing", ...(side === "partition" ? {} : { [FRAMING_KEYS.headerSize]: "2-2x10", [FRAMING_KEYS.jacksPerSide]: 1 }), ...details[side],
        },
      } as Command;
    }),
    {
      type: "create_element", elementId: ids.floorFraming, levelId: "L2", kind: "component", category: FLOOR_FRAMING_CATEGORY, classId: FLOOR_FRAMING_CLASS,
      placement: { kind: "point", position: at(114, 6), rotationDeg: 0 }, size: { widthMm: Math.round(19 * FT), depthMm: Math.round(12 * FT) },
      values: Object.fromEntries(Object.entries(floorOpeningsValues()).filter(([, v]) => v !== null)),
    } as Command,
    ...(["west", "east"] as const).map((side): Command => ({
      type: "create_element", elementId: ids.footings[side], levelId: "L1", kind: "component", category: "footing", classId: "struct.footing_pad",
      placement: { kind: "point", position: at(sides[side].from[0], 6) }, size: { widthMm: Math.round(20 * IN), depthMm: 13 * FT }, values: { "struct.footing_thickness_mm": 10 * IN, mark: side === "west" ? "F-W" : "F-E" },
    } as Command)),
    {
      type: "create_element", elementId: ids.transfer, levelId: "L1", kind: "component", category: GRAVITY_TRANSFER_CATEGORY, classId: GRAVITY_TRANSFER_CLASS,
      placement: { kind: "point", position: at(-12, -1), rotationDeg: 0 }, size: { widthMm: 300, depthMm: 300 }, values: Object.fromEntries(Object.entries(transferValues()).filter(([, v]) => v !== null)),
    } as Command,
    { type: "create_group", groupId: FLOOR_OPENINGS_GROUP, name: "S-628 Floor Openings and Wall Details", description: "A synthetic cantilevered floor with a stair opening and an angled edge, and the detailed walls under it; shown only on S-628.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", groupId: FLOOR_OPENINGS_GROUP, ids: [ids.floor, ids.floorFraming, ids.window, ids.transfer, ...Object.values(ids.footings), ...Object.values(w), ...Object.values(ids.framing)] },
    { type: "create_view", viewId: ids.plan, name: "Cantilevered Floor Framing Plan", viewType: "floor_plan", crop: { min: at(-24, -2), max: at(252, 14) }, props: { ...show, level: "Level 2", scale: 24, detailLevel: "fine" } } as Command,
    { type: "create_view", viewId: ids.wallPlan, name: "Wall Framing Below", viewType: "floor_plan", crop: { min: at(-24, -2), max: at(252, 14) }, props: { ...show, level: "Level 1", scale: 32, detailLevel: "fine" } } as Command,
    {
      type: "create_view", viewId: ids.elevation, name: "East Wall Framing, from Inside", viewType: "section", crop: { min: { x: -1 * FT, y: -1 * FT }, max: { x: 14 * FT, y: 12.5 * FT } },
      props: { ...show, scale: 24, section: { start: at(184, 13), end: at(184, -1), depthMm: 1.2 * FT, direction: 1, referencingViewId: ids.wallPlan } },
    } as Command,
    { type: "create_view", viewId: ids.threeD, name: "Floor and Walls, 3D", viewType: "three_d", crop: { min: at(-24, -2), max: at(252, 14) }, props: { ...show, scale: 64 } } as Command,
    { type: "set_3d_crop_box", viewId: ids.threeD, box: { center: { ...at(114, 6), z: 6.5 * FT }, halfSize: { x: 12 * FT, y: 8 * FT, z: 7.5 * FT }, rotationDeg: 0 } },
    { type: "create_sheet", sheetId, number: "S-628", name: "FLOOR OPENINGS AND WALL DETAILS", discipline: "structure", group: "Structural", sortOrder: 367.999994 },
    { type: "place_viewport", viewportId: "vp-s628-plan", sheetId, viewId: ids.plan, center: { x: 175, y: 130 } },
    { type: "place_viewport", viewportId: "vp-s628-walls", sheetId, viewId: ids.wallPlan, center: { x: 150, y: 330 } },
    { type: "place_viewport", viewportId: "vp-s628-east", sheetId, viewId: ids.elevation, center: { x: 400, y: 340 } },
    { type: "place_viewport", viewportId: "vp-s628-3d", sheetId, viewId: ids.threeD, center: { x: 150, y: 495 } },
    { type: "add_field_block", itemId: "calc-s628-floor", sheetId, at: { x: 560, y: 24 }, textSize: 1.6, block: { template: "Floor framing schedule", subjectId: ids.floorFraming, title: "FLOOR FRAMING SCHEDULE AND CUT LIST (LAYOUT, NOT A DESIGN)", calc: { template: FLOOR_FRAMING_SHEET_ID, options: {} } } } as Command,
    { type: "add_field_block", itemId: "calc-s628-path", sheetId, at: { x: 560, y: 330 }, textSize: 1.4, block: { template: "Gravity load path schedule", subjectId: ids.transfer, title: "GRAVITY LOAD PATH, WITH LIVE LOAD LEFT OFF THE OVERHANG (NOT A DESIGN)", calc: { template: GRAVITY_TRANSFER_SHEET_ID, options: { memberRows: 0 } } } } as Command,
    {
      type: "create_text_note", itemId: "note-s628-basis", ownerId: sheetId, at: { x: 330, y: 450 }, width: 215, textSize: 2.2,
      paragraphs: [{ runs: [{ text: "WHAT IS STATED AND WHAT FOLLOWS FROM IT", bold: true }] }, ...[
        "1. THE JOISTS RUN OVER THE EAST WALL TO A FREE END. THE WALL AND THE 6 FT BACKSPAN ARE STATED; A BACKSPAN THE TAIL JOISTS BEHIND THE STAIR DON'T HAVE IS REFUSED. THE GRAVITY PATH CARRIES WHAT LANDS PAST THE WALL AND REPORTS WHAT LIFTS BEHIND IT. THE WEST WALL CARRIES MORE WITH LIVE LOAD LEFT OFF THE OVERHANG: ITS STUDS AND FOOTING ARE DESIGNED FROM THAT.",
        "2. THE RIM FOLLOWS THE ANGLED EDGE AND THE JOISTS ARE CUT TO IT. S-647 HAS A CURVED EDGE AND A SLOPED FLOOR.",
        "3. THE EAST WALL: A CALIFORNIA CORNER, A FLAT STUD BEHIND THE PARTITION, A PLATE JOINT 4 FT FROM THE NEAREST OTHER, AND 2x8 BACKING FOR A GRAB BAR. THE SOUTH WALL HAS A BEAM POCKET ON THREE STUDS.",
        "4. NOTHING HERE IS SIZED OR CHECKED FOR STRENGTH. SYNTHETIC. NOT FOR CONSTRUCTION.",
      ].map((text) => ({ runs: [{ text }] }))],
    } as Command,
  ];
}
