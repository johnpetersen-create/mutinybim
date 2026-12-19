// SPDX-License-Identifier: Apache-2.0
import { OPENING_SILL_KEY, type Command, type ScheduleDefinitionV2, type Vec2 } from "@permitzip/bim-kernel";
import { SWEEP_KIND, encodeSweepPoints, trimProfileSection } from "@permitzip/bim-pack-architecture";

/**
 * A-1110: a Mediterranean facade from one primitive, a profile swept along a path (`architecture.sweep`).
 *
 * - A moulded cornice runs all the way round the outside faces of a stucco pavilion as one closed sweep, mitred
 *   at its four corners, its top tucked under the eaves.
 * - A sloped sill course runs along the south wall under the windows.
 * - The gable roof is clay barrel tile (`architecture.clay_barrel_tile`, drawn in 3D as half-round courses), with a
 *   half-round ridge cap swept along its ridge.
 *
 * The same pavilion is the `mediterranean-facade` script example. Synthetic, far from the campus, in its own group
 * shown only on A-1110.
 */
const FT = 304.8;
const IN = 25.4;
const X0 = 440_000;
const Y0 = -440_000;
const at = (xFt: number, yFt: number): Vec2 => ({ x: Math.round((X0 + xFt * FT) * 10) / 10, y: Math.round((Y0 + yFt * FT) * 10) / 10 });
const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [at(x0, y0), at(x1, y0), at(x1, y1), at(x0, y1)];
const mm = (ft: number) => Math.round(ft * FT);

export const MEDITERRANEAN_GROUP = "group-a1110-mediterranean";
export const MEDITERRANEAN_SHEET = "sheet-a1110-mediterranean";
export const MEDITERRANEAN_VIEWS = {
  plan: "view-a1110-plan",
  south: "view-a1110-south-elevation",
  axon: "view-a1110-axon",
  realistic: "view-a1110-realistic",
  trim: "view-a1110-trim-schedule",
} as const;
export const MEDITERRANEAN_IDS = {
  roof: "a1110-roof",
  cornice: "a1110-cornice",
  sillCourse: "a1110-sill-course",
  ridgeCap: "a1110-ridge-cap",
  windowWest: "a1110-window-w",
  windowEast: "a1110-window-e",
  door: "a1110-door",
} as const;
const WALL_PREFIX = "a1110-wall";

const W = 24; // ft east-west
const D = 16; // ft north-south
const WALL_IN = 8;
const FACE = WALL_IN / 2 / 12; // centreline to outside face, ft
const EAVE = 1.5; // roof edge past the wall centreline, ft
const RISE = 4 / 12;
const ROOF_IN = 6;
const CORNICE_IN = 10; // cornice projection
// The roof's soffit meets the cornice's outer top edge at 10 ft and clears it inward.
const ROOF_BASE_IN = 120 - (EAVE - FACE - CORNICE_IN / 12) * 12 * RISE;
const RIDGE_TOP_IN = ROOF_BASE_IN + ((D + 2 * EAVE) / 2) * 12 * RISE + ROOF_IN;

/** A section with x mirrored: the stored section's x is to the left of travel, so one facing right of it flips. */
const toRight = (section: readonly Vec2[]): Vec2[] => section.map((p) => ({ x: -p.x, y: p.y }));

function sweep(elementId: string, path: readonly Vec2[], section: readonly Vec2[], baseMm: number, material: string, mark: string): Command {
  const closed = path.length > 2 && path[0]!.x === path[path.length - 1]!.x && path[0]!.y === path[path.length - 1]!.y;
  return {
    type: "create_element", elementId, kind: SWEEP_KIND, levelId: "L1",
    placement: { kind: "line", start: path[0]!, end: path[closed ? path.length - 2 : path.length - 1]! },
    values: {
      "architecture.sweep_path": encodeSweepPoints(path),
      "architecture.sweep_section": encodeSweepPoints(section),
      "architecture.base_offset_mm": Math.round(baseMm * 10) / 10,
      "material.id": material,
      mark,
    },
  };
}

export const MEDITERRANEAN_TRIM_SCHEDULE: ScheduleDefinitionV2 = {
  name: "A-1110 FACADE TRIM",
  source: { kind: "classes", classes: ["arch.sweep"], includeSubclasses: true },
  columns: [
    { id: "mark", kind: "field", path: "mark", heading: "MARK" },
    { id: "length", kind: "field", path: "length", heading: "LENGTH" },
    { id: "section_width", kind: "field", path: "section_width", heading: "PROJECTION" },
    { id: "section_height", kind: "field", path: "section_height", heading: "HEIGHT" },
  ],
  filters: [{ path: "group_id", op: "equals", value: MEDITERRANEAN_GROUP }],
  sort: [{ path: "mark", direction: "asc" }],
  groups: [],
  grandTotals: false,
  itemize: true,
  presentation: { kind: "list" },
  display: { textSizeMm: 2.3, emptyText: "NONE" },
};

/** The pavilion: roof, walls, openings and the three sweeps. */
export function showcaseMediterraneanFacade(): readonly Command[] {
  const loop = rect(-FACE, -FACE, W + FACE, D + FACE);
  const ids = [...Object.values(MEDITERRANEAN_IDS), ...[1, 2, 3, 4].map((n) => `${WALL_PREFIX}-${n}`)];
  return [
    { type: "create_group", groupId: MEDITERRANEAN_GROUP, name: "A-1110 Mediterranean Facade", description: "A stucco pavilion with a cornice, a sill course and a clay barrel tile roof; shown only on A-1110.", defaultVisibility: "hide" },
    // A 4 in 12 gable, its ridge running east-west, roofed in clay barrel tile.
    {
      type: "create_element", elementId: MEDITERRANEAN_IDS.roof, kind: "architecture.roof", levelId: "L1",
      placement: { kind: "area", outline: rect(-EAVE, -EAVE, W + EAVE, D + EAVE) },
      size: { thicknessMm: Math.round(ROOF_IN * IN) },
      values: {
        "architecture.roof_form": "gable", "architecture.slope_direction_deg": 90, "architecture.slope_rise": RISE,
        "architecture.base_offset_mm": Math.round(ROOF_BASE_IN * IN * 10) / 10, "material.id": "architecture.clay_barrel_tile",
      },
    },
    // Stucco walls, counter-clockwise from the south-west corner, their tops up to the roof's underside.
    {
      type: "create_elements", idPrefix: WALL_PREFIX, levelId: "L1", kind: "wall", points: rect(0, 0, W, D), closed: true,
      size: { thicknessMm: Math.round(WALL_IN * IN) }, topSurface: { to: "roof" },
      values: { "material.id": "architecture.stucco_white", "material.exterior_side": "right", "architecture.is_external": true },
    },
    ...([[MEDITERRANEAN_IDS.windowWest, 6, "W-1"], [MEDITERRANEAN_IDS.windowEast, 18, "W-2"]] as const).map(([elementId, alongFt, mark]): Command => ({
      type: "create_hosted", elementId, kind: "opening", openingType: "window", hostId: `${WALL_PREFIX}-1`, s: mm(alongFt), side: -1, mark,
      size: { widthMm: mm(3), heightMm: mm(5) }, values: { [OPENING_SILL_KEY]: mm(3) },
    })),
    { type: "create_hosted", elementId: MEDITERRANEAN_IDS.door, kind: "opening", openingType: "door", hostId: `${WALL_PREFIX}-3`, s: mm(12), side: -1, mark: "D-1", size: { widthMm: mm(3), heightMm: mm(7) } },
    // The cornice round the outside faces (out of the counter-clockwise loop: right of travel), its top at 10 ft.
    sweep(MEDITERRANEAN_IDS.cornice, [...loop, loop[0]!], toRight(trimProfileSection("cornice", CORNICE_IN * IN, 12 * IN)), 120 * IN, "architecture.plaster_warm", "CR-1"),
    // The sill course along the south wall's outside face (right of its west-to-east line), its top at the 3 ft sills.
    sweep(MEDITERRANEAN_IDS.sillCourse, [at(-FACE, -FACE), at(W + FACE, -FACE)], toRight(trimProfileSection("sill")), 33 * IN, "architecture.plaster_warm", "SC-1"),
    // The half-round ridge cap sitting on the ridge.
    sweep(MEDITERRANEAN_IDS.ridgeCap, [at(-EAVE, D / 2), at(W + EAVE, D / 2)], trimProfileSection("half_round", 5 * IN), RIDGE_TOP_IN * IN, "architecture.clay_barrel_tile", "RC-1"),
    { type: "assign_elements_to_group", groupId: MEDITERRANEAN_GROUP, ids },
  ];
}

/** A-1110's views, trim schedule, sheet and note. Run after `showcaseMediterraneanFacade`. */
export function showcaseMediterraneanFacadeSheet(): readonly Command[] {
  const show = { [MEDITERRANEAN_GROUP]: "show" } as const;
  const box = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) => ({
    center: { ...at((x0 + x1) / 2, (y0 + y1) / 2), z: mm((z0 + z1) / 2) },
    halfSize: { x: mm((x1 - x0) / 2), y: mm((y1 - y0) / 2), z: mm((z1 - z0) / 2) },
    rotationDeg: 0,
  });
  const crop = box(-3, -3, -1, W + 3, D + 3, 16);
  return [
    {
      type: "create_view", viewId: MEDITERRANEAN_VIEWS.plan, name: "Mediterranean pavilion plan", viewType: "floor_plan",
      crop: { min: at(-4, -4), max: at(W + 4, D + 4) },
      props: { level: "Level 1", discipline: "architecture", scale: 96, groupDisplay: show },
    },
    {
      type: "create_view", viewId: MEDITERRANEAN_VIEWS.south, name: "Mediterranean pavilion south elevation", viewType: "elevation",
      crop: { min: { x: 0, y: -mm(1) }, max: { x: mm(W + 8), y: mm(16) } },
      props: {
        scale: 64, discipline: "architecture", groupDisplay: show,
        // West to east, 6 ft south of the pavilion, looking north.
        section: { start: at(-4, -6), end: at(W + 4, -6), depthMm: mm(D + 10), direction: 1, referencingViewId: MEDITERRANEAN_VIEWS.plan, showInDisciplines: ["architecture"] },
      },
    },
    { type: "create_3d_view", viewId: MEDITERRANEAN_VIEWS.axon, name: "Mediterranean pavilion from the south-west", cropBox: crop, lookFrom: "south_west", projection: "orthographic", showCropBox: false },
    { type: "set_view_properties", viewId: MEDITERRANEAN_VIEWS.axon, props: { discipline: "architecture", detailLevel: "fine", groupDisplay: show } },
    {
      type: "create_3d_view", viewId: MEDITERRANEAN_VIEWS.realistic, name: "A-1110 Mediterranean pavilion — realistic", projection: "perspective",
      camera: {
        eye: { ...at(-20, -34), z: mm(13) },
        target: { ...at(W / 2, D / 2), z: mm(7) },
        up: { x: 0, y: 0, z: 1 }, fovDeg: 45, orthoHeightMm: mm(24),
      },
      cropBox: crop,
      showCropBox: false,
    },
    {
      type: "set_view_properties", viewId: MEDITERRANEAN_VIEWS.realistic,
      props: { discipline: "architecture", visualStyle: "realistic", detailLevel: "fine", groupDisplay: show, atmosphere: { lightingPreset: "afternoon", hdriMode: "auto", exposureOffset: 0 } },
    },
    { type: "create_view", viewId: MEDITERRANEAN_VIEWS.trim, name: "A-1110 Facade Trim", viewType: "schedule", props: { discipline: "architecture", scheduleV2: MEDITERRANEAN_TRIM_SCHEDULE } },
    {
      type: "create_sheet", sheetId: MEDITERRANEAN_SHEET, number: "A-1110", name: "MEDITERRANEAN FACADE", discipline: "architecture",
      group: "Architectural", sortOrder: 1110, titleBlock: "ansi_b_mutinybim",
    },
    { type: "place_viewport", viewportId: "vp-a1110-south", sheetId: MEDITERRANEAN_SHEET, viewId: MEDITERRANEAN_VIEWS.south, center: { x: 255, y: 64 }, scale: 64 },
    { type: "place_viewport", viewportId: "vp-a1110-axon", sheetId: MEDITERRANEAN_SHEET, viewId: MEDITERRANEAN_VIEWS.axon, center: { x: 262, y: 178 }, scale: 96 },
    { type: "place_viewport", viewportId: "vp-a1110-plan", sheetId: MEDITERRANEAN_SHEET, viewId: MEDITERRANEAN_VIEWS.plan, center: { x: 95, y: 196 }, scale: 96 },
    { type: "place_viewport", viewportId: "vp-a1110-trim", sheetId: MEDITERRANEAN_SHEET, viewId: MEDITERRANEAN_VIEWS.trim, center: { x: 95, y: 118 } },
    {
      type: "create_text_note", itemId: "note-a1110-mediterranean", ownerId: MEDITERRANEAN_SHEET, at: { x: 19, y: 20 },
      width: 150, textSize: 2.5,
      paragraphs: [
        { runs: [{ text: "SHOWCASE: FACADE TRIM AND A BARREL TILE ROOF", bold: true }] },
        { runs: [{ text: "CR-1 is one cornice swept all the way round the outside faces, mitred at each corner. SC-1 is a sloped sill course under the south windows. RC-1 is a half-round ridge cap." }] },
        { runs: [{ text: "The roof is clay barrel tile, drawn in 3D as half-round courses. The trim schedule reads each sweep's length and section." }] },
        { runs: [{ text: "In BIMScript, use building.sweep, building.sweepAlongWall and building.trimProfile (example mediterranean-facade). Demonstration only. Do not use for construction." }] },
      ],
    },
  ];
}
