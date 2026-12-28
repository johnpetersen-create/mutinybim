// SPDX-License-Identifier: Apache-2.0
import { commandSchema, LOOK_INSIDE_RADIUS_MM, paperLengthText, type Command, type UnitSystem } from "@permitzip/bim-kernel";
import { FRAMING_KEYS, WALL_FRAMING_CATEGORY, WALL_FRAMING_CLASS } from "@permitzip/bim-pack-structural";
import { showcaseTable } from "./showcase-table";

/**
 * G-461: hold 3 in a walk and look inside what is in front of you. Three walls
 * side by side: one with its layers, framing, a pipe and a conduit; the same
 * layers with nothing modeled in them; and one the model says nothing about.
 * A duct runs over the ceiling. Every value is invented.
 */
const sheetId = "sheet-g461-inside", groupId = "group-g461-inside", planId = "view-g461-plan";
const FT = 304.8, IN = 25.4;
const origin = { x: 60_000, y: 800_000 };
const at = (x: number, y: number) => ({ x: Math.round(origin.x + x), y: Math.round(origin.y + y) });
const BOARD = 0.625 * IN, STUD = 5.5 * IN;
const THICK = STUD + 2 * BOARD;
const HEIGHT = 9 * FT, CEILING = 8 * FT, WALL_Y = 4000, LONG = 12 * FT;
/** Where each wall starts. They stand apart, so none is joined to the next. */
const STARTS = [0, LONG + 600, 2 * LONG + 1200] as const;
const ENDS = 3 * LONG + 1200;
const LAYERS = "project.g461_partition";

/** The pipe in W-1. No fixture is on it, so the plumbing sheets leave it out. */
export const SEE_INSIDE_WATER_SYSTEM = "sys-g461-cw";
export const SEE_INSIDE_AIR_SYSTEM = "sys-g461-sa";

export const SHOWCASE_INSIDE = {
  group: groupId, view: "view-g461-inside", layers: LAYERS, origin, wallY: WALL_Y, thickMm: THICK,
  walls: ["g461-wall-framed", "g461-wall-layers", "g461-wall-plain"], framing: "g461-framing", ceiling: "g461-ceiling", floor: "g461-floor",
  /** In the bay each side of the stud at 4 ft. The window over that stud shows all three. */
  studX: 4 * FT, pipeX: 4 * FT - 160, conduitX: 4 * FT + 160, windowZ: 4.5 * FT,
  duct: { y: 2000, z: 9.5 * FT },
} as const;

export function showcaseSeeInsideSheet(): Command[] {
  const { walls, framing, ceiling, floor, view, pipeX, conduitX, duct } = SHOWCASE_INSIDE;
  const show = { discipline: "architecture", groupDisplay: { [groupId]: "show" } } as const;
  const marks = ["W-1", "W-2", "W-3"] as const;
  const wall = (i: 0 | 1 | 2): Command => ({
    type: "create_element", elementId: walls[i], kind: "wall", levelId: "L1",
    placement: { kind: "line", start: at(STARTS[i], WALL_Y), end: at(STARTS[i] + LONG, WALL_Y) }, size: { thicknessMm: THICK, heightMm: HEIGHT },
    values: { mark: marks[i], "architecture.is_external": false, ...(i < 2 ? { "material.layer_set": LAYERS } : {}) },
  });
  const upright = (idPrefix: string, x: number, top: number, rest: Pick<Extract<Command, { type: "route_run" }>, "domain" | "size" | "system">): Command =>
    ({ type: "route_run", idPrefix, levelId: "L1", ...rest, elevationMm: 1 * FT, points: [{ ...at(x, WALL_Y), elevationMm: 1 * FT }, { ...at(x, WALL_Y), elevationMm: top }] });
  const outline = (x0: number, y0: number, x1: number, y1: number) => [at(x0, y0), at(x1, y0), at(x1, y1), at(x0, y1)];
  const tag = (n: number, elementId: string, x: number, y: number): Command =>
    ({ type: "add_drawing_item", itemId: `g461-tag-${n}`, ownerId: planId, shape: "tag", points: [at(x, y)], tag: { elementId, template: "fields", fields: ["mark"], leader: false, mask: true, textSizeMm: 2.4 } });
  const front = WALL_Y - THICK / 2;
  // Match insideWords on the walk and BIMScript. The block renders the active
  // group at print time, even after a change to the project's display units.
  const layers = (units: UnitSystem) => {
    const board = paperLengthText(BOARD, units);
    return `Gypsum ${board}, batts ${paperLengthText(STUD, units)}, gypsum ${board}`;
  };
  const aim = `[${SHOWCASE_INSIDE.studX / FT} {units.ft|} from its left end | ${layers("imperial")}][${Math.round(SHOWCASE_INSIDE.studX)} {units.mm|} from its left end | ${layers("metric")}]`;
  const layerSet = commandSchema.parse({ type: "save_catalog_entry", entry: {
    type: "material_layer_set", id: LAYERS, name: "Interior partition, 2x6 studs", layers: [
      { materialId: "architecture.gypsum_partition", thicknessMm: BOARD, function: "finish" },
      { materialId: "architecture.batt_insulation", thicknessMm: STUD, function: "insulation", studSpace: true },
      { materialId: "architecture.gypsum_partition", thicknessMm: BOARD, function: "finish" },
    ],
  } });
  return [
    { type: "create_group", groupId, name: "G-461 See inside", description: "Three synthetic walls and a ceiling to look into; shown only on G-461.", defaultVisibility: "hide" },
    layerSet,
    { type: "create_element", elementId: floor, kind: "slab", levelId: "L1", placement: { kind: "area", outline: outline(-600, -600, ENDS + 600, WALL_Y + 1200) }, size: { thicknessMm: 150 } },
    wall(0), wall(1), wall(2),
    // The framing add-on's own set, as structural.frameWall makes it: its studs and plates are worked out from W-1.
    {
      type: "create_element", elementId: framing, levelId: "L1", kind: "component", category: WALL_FRAMING_CATEGORY, classId: WALL_FRAMING_CLASS,
      placement: { kind: "point", position: at(STARTS[0] + LONG / 2, WALL_Y), rotationDeg: 0 }, size: { widthMm: Math.round(LONG), depthMm: Math.round(STUD) },
      values: { [FRAMING_KEYS.wall]: walls[0], [FRAMING_KEYS.studSize]: "2x6", [FRAMING_KEYS.studSpacing]: 16 * IN, [FRAMING_KEYS.topPlates]: 2, [FRAMING_KEYS.bearing]: "non_bearing" },
    } as Command,
    upright("g461-pipe", pipeX, 7 * FT, { domain: "pipe", size: { shape: "pipe", nominalMm: IN, material: "copper" }, system: { id: SEE_INSIDE_WATER_SYSTEM, kind: "domestic_cold_water", name: "G-461 cold water" } }),
    upright("g461-conduit", conduitX, 7 * FT, { domain: "conduit", size: { shape: "conduit", tradeSizeMm: 0.75 * IN, conduitType: "emt" }, system: { id: "sys-g461-power", kind: "power", name: "G-461 power" } }),
    { type: "create_ceiling", ceilings: [{ ceilingId: ceiling, levelId: "L1", outline: outline(0, 600, LONG, front - 20), heightMm: CEILING }] },
    { type: "route_run", idPrefix: "g461-duct", levelId: "L1", domain: "duct", size: { shape: "rect", width: 20 * IN, height: 10 * IN }, elevationMm: duct.z, insulation: null, system: { id: SEE_INSIDE_AIR_SYSTEM, kind: "supply_air", name: "G-461 supply air" }, points: [at(200, duct.y), at(LONG - 200, duct.y)] },
    { type: "assign_elements_to_group", groupId, ids: [floor, ...walls, framing, ceiling, "g461-pipe-s1", "g461-conduit-s1", "g461-duct-s1"] },
    {
      type: "create_3d_view", viewId: view, name: "See inside", projection: "perspective", showCropBox: false,
      camera: { eye: { ...at(SHOWCASE_INSIDE.studX, 1500), z: 1700 }, target: { ...at(SHOWCASE_INSIDE.studX, WALL_Y), z: SHOWCASE_INSIDE.windowZ }, up: { x: 0, y: 0, z: 1 }, fovDeg: 70, orthoHeightMm: 6000 },
      cropBox: { center: { ...at(ENDS / 2, 1500), z: 2000 }, halfSize: { x: ENDS / 2 + 3000, y: 6000, z: 3500 }, rotationDeg: 0 },
    },
    { type: "set_view_properties", viewId: view, props: { ...show, visualStyle: "shaded_edges", detailLevel: "fine" } },
    {
      type: "create_3d_view", viewId: "view-g461-above", name: "See inside, from above", projection: "perspective", showCropBox: false,
      camera: { eye: { ...at(ENDS / 2 - 2500, -7500), z: 8200 }, target: { ...at(ENDS / 2, 2600), z: 900 }, up: { x: 0, y: 0, z: 1 }, fovDeg: 42, orthoHeightMm: 9000 },
      cropBox: { center: { ...at(ENDS / 2, 1800), z: 1400 }, halfSize: { x: ENDS / 2 + 700, y: 3500, z: 2300 }, rotationDeg: 0 },
    },
    { type: "set_view_properties", viewId: "view-g461-above", props: { ...show, visualStyle: "shaded_edges", detailLevel: "fine" } },
    {
      type: "create_view", viewId: planId, name: "See inside, plan", viewType: "floor_plan",
      crop: { min: at(-300, WALL_Y - 700), max: at(ENDS + 300, WALL_Y + 700) }, props: { ...show, level: "Level 1", scale: 48, detailLevel: "fine" },
    },
    tag(1, walls[0], LONG / 2, WALL_Y + 400), tag(2, walls[1], STARTS[1] + LONG / 2, WALL_Y + 400), tag(3, walls[2], STARTS[2] + LONG / 2, WALL_Y + 400),
    { type: "create_sheet", sheetId, number: "G-461", name: "SEE INSIDE", discipline: "general", group: "Coordination", sortOrder: 8461, titleBlock: "ansi_b_mutinybim" },
    { type: "place_viewport", viewportId: "vp-g461-above", sheetId, viewId: "view-g461-above", center: { x: 112, y: 69 }, scale: 100 },
    { type: "place_viewport", viewportId: "vp-g461-plan", sheetId, viewId: planId, center: { x: 178, y: 152 }, scale: 48 },
    showcaseTable(sheetId, "note-g461-answers", 2.6, 22, 184, 318, "WHAT THE WINDOW SAYS", [
      "Aim at | Layers | Inside | It says",
      `W-1, ${aim} | A 2x6 stud, a cold water pipe and a conduit | What is under the middle, with its size`,
      "W-2 | The same | Nothing is modeled in it | No framing modeled here",
      "W-3 | None stated | Nothing is modeled in it | This wall's layers aren't in the model",
      "The ceiling, from under it | None stated | The supply duct over it | The duct's size",
    ]),
    {
      type: "create_text_note", itemId: "note-g461-inside", ownerId: sheetId, at: { x: 212, y: 40 }, width: 130, textSize: 2.8,
      paragraphs: [
        { runs: [{ text: "TRY IT", bold: true }] },
        { runs: [{ text: `Open the 3D view See inside and start a walk. Look at a wall and hold 3: a round window opens where you aim, ${2 * LOOK_INSIDE_RADIUS_MM} mm across, and closes when you let go. Everyone in the walk sees it, guests too.` }] },
        { runs: [{ text: "It shows only what the model holds. Nothing is drawn in a wall because walls usually have it: where no framing is modeled, it says so. Before anyone cuts, check on site." }] },
        { runs: [{ text: "A script gets the same answer from building.lookInside. See the see-inside example." }] },
      ],
    },
  ];
}
