// SPDX-License-Identifier: Apache-2.0
import { OPENING_SILL_KEY, type Command, type ModelState, type PartTypeDefinition, type ScheduleDefinitionV2, type Vec2 } from "@permitzip/bim-kernel";
import { RAILING_KIND, ROOF_PART_CLASS_ID, SWEEP_KIND, SWEEP_WALL_BINDING_KEY, encodeSweepWallBinding, type SweepWallBinding, encodeSweepPoints, planEaveDrain, trimProfileSection } from "@permitzip/bim-pack-architecture";
import { measure } from "@permitzip/bim-units";
import { SHOWCASE_CEILING_LEVEL } from "./branch-merge-into-showcase";

/**
 * A-1110: a Mediterranean facade from one primitive, a profile swept along a path (`architecture.sweep`).
 *
 * - A moulded cornice runs all the way round the outside faces of a stucco pavilion as one closed sweep, mitred
 *   at its four corners, its top tucked under the eaves.
 * - A sloped sill course runs along the south wall under the windows.
 * - The gable roof is clay barrel tile (`architecture.clay_barrel_tile`, drawn in 3D as half-round courses), with a
 *   half-round ridge cap swept along its ridge.
 * - A round fountain basin in front of the south facade is one curb swept round a ring of 40 corners: a path that
 *   long travels as plan geometry (a `polyline` placement), never split into pieces.
 * - A low picket rail stands on the basin's curb, one railing round the same 40 corners: its path travels the same
 *   way, so it is one closed railing with a post at every corner, not pieces.
 * - A round bead runs along the foot of the curb's inside face, round the same 40 corners: its section is a circle of
 *   128 corners, the most a section takes, whose text is longer than the 400 characters an undeclared value holds
 *   (the sweep declares its section long enough, `elements:create_long_values`).
 * - The south eave drains through a rectangular gutter and one downpipe that ends open above grade
 *   (`plumbing.drainEave`).
 *
 * Its roof, cornice and ridge cap are filed on Level 1, above the floor plan's 4 ft cut, so that plan leaves them out and
 * keeps the sill course and the basin. So are the skylight on its south slope (SK-1) and the conductor head at its south-west
 * corner (CH-1): placed parts with shapes of their own, classed `arch.roof_part`, which go with the roof. The downspout under
 * that head (DS-1) has the same class and stays, because the cut passes through it. The roof plan beside it is the same level cut above the ridge (`planCutLeavesOut`).
 *
 * The eave section cuts the north wall, across the pavilion from the west side where the cornice's loop starts and ends.
 * The cornice is cut and filled there with the wall and the roof, as it is on every side (`reachesPlanBox`).
 *
 * The same pavilion, without its drainage, is the `mediterranean-facade` script example. Synthetic, far from the campus, in its own group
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
  roofPlan: "view-a1110-roof-plan",
  south: "view-a1110-south-elevation",
  axon: "view-a1110-axon",
  realistic: "view-a1110-realistic",
  eave: "view-a1110-north-eave",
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
  basin: "a1110-basin-curb",
  basinRail: "a1110-basin-rail",
  basinBead: "a1110-basin-bead",
  skylight: "a1110-skylight",
  conductorHead: "a1110-conductor-head",
  downspout: "a1110-downspout",
} as const;
/** The south eave's storm drainage, which P-102's building diagrams leave out. */
export const MEDITERRANEAN_DRAIN_SYSTEM = "sys-a1110-roof-drain";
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
/** The fountain basin: its curb's inside face, a ring of 40 corners round a 1.5 ft radius in front of the south wall. */
const BASIN_CORNERS = 40;
const BASIN_RADIUS = 1.5;
const BASIN_CENTRE = { x: W / 2, y: -2.75 };
const basinRing = (radius = BASIN_RADIUS): Vec2[] => Array.from({ length: BASIN_CORNERS }, (_, i) => {
  const t = (2 * Math.PI * i) / BASIN_CORNERS;
  return at(BASIN_CENTRE.x + radius * Math.cos(t), BASIN_CENTRE.y + radius * Math.sin(t));
});
/** The curb: 6 in. thick, 18 in. tall. Its rail stands on the middle of its top, 2 ft high. */
const CURB_IN = 6;
const CURB_TOP_IN = 18;

/** The bead: a round section 4 in. across of 128 corners, standing on the basin floor a quarter inch in from the curb. */
const BEAD_IN = 4;
const BEAD_CORNERS = 128;
const beadSection = (): Vec2[] => Array.from({ length: BEAD_CORNERS }, (_, i) => {
  const t = (2 * Math.PI * i) / BEAD_CORNERS;
  const r = (BEAD_IN / 2) * IN;
  return { x: 0.25 * IN + r + r * Math.cos(t), y: r + r * Math.sin(t) };
});

/** A section with x mirrored: the stored section's x is to the left of travel, so one facing right of it flips. */
const toRight = (section: readonly Vec2[]): Vec2[] => section.map((p) => ({ x: -p.x, y: p.y }));

/** A ring as a loop path: its first point again at the end. */
const backToStart = (ring: readonly Vec2[]): Vec2[] => [...ring, ...ring.slice(0, 1)];

/** A sweep along `path` (a loop repeats its first point last): a path through corners as plan geometry, a straight one as a line. */
function sweep(elementId: string, path: readonly Vec2[], section: readonly Vec2[], baseMm: number, material: string, mark: string, binding?: SweepWallBinding): Command {
  const [start, end] = path, last = path[path.length - 1];
  if (!start || !end || !last) throw new Error(`showcase: A-1110 sweep ${mark} needs two points`);
  const closed = path.length > 2 && start.x === last.x && start.y === last.y;
  return {
    type: "create_element", elementId, kind: SWEEP_KIND, levelId: "L1",
    placement: path.length > 2
      ? { kind: "polyline", points: closed ? path.slice(0, -1) : [...path], ...(closed ? { closed: true } : {}) }
      : { kind: "line", start, end },
    values: {
      "architecture.sweep_section": encodeSweepPoints(section),
      "architecture.base_offset_mm": Math.round(baseMm * 10) / 10,
      "material.id": material,
      ...(binding ? { [SWEEP_WALL_BINDING_KEY]: encodeSweepWallBinding(binding) } : {}),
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

/** A roof accessory drawn as a part: a plain box, category generic, standing on its insertion point. */
const accessory = (familyName: string, typeName: string, xIn: number, yIn: number, zIn: number): PartTypeDefinition => ({
  familyName, typeName, category: "generic",
  typeParams: [], typeValues: {}, instanceParams: [], connectors: [], tagFields: ["mark"],
  geometry: [{ kind: "box", center: [0, 0, (zIn * IN) / 2], size: [xIn * IN, yIn * IN, zIn * IN] }],
  symbol: [{ kind: "rect", center: [0, 0], size: [xIn * IN, yIn * IN] }],
  source: { kind: "builtin", libraryVersion: "showcase" },
});
/** The conductor head's bottom, where the downspout ends: 8 ft up, a foot under the cornice. */
const HEAD_IN = 96;
/** The skylight's curb: its middle, 3 ft north of the south wall, and its height, from inside the roof to 6 in. over its upper edge. */
const SKYLIGHT_Y = 3;
const SKYLIGHT_IN = 36;

/** The pavilion: roof, walls, openings, its three sweeps, its skylight and downspout, and the fountain basin's curb, rail and bead. */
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
    sweep(MEDITERRANEAN_IDS.cornice, backToStart(loop), toRight(trimProfileSection("cornice", CORNICE_IN * IN, 12 * IN)), 120 * IN, "architecture.plaster_warm", "CR-1"),
    // The sill course along the south wall's outside face (right of its west-to-east line), its top at the 3 ft sills.
    sweep(MEDITERRANEAN_IDS.sillCourse, [at(-FACE, -FACE), at(W + FACE, -FACE)], toRight(trimProfileSection("sill")), 33 * IN, "architecture.plaster_warm", "SC-1", { wallId: `${WALL_PREFIX}-1`, side: "right", heightMm: 33 * IN, extendMm: FACE * FT }),
    // The half-round ridge cap sitting on the ridge.
    sweep(MEDITERRANEAN_IDS.ridgeCap, [at(-EAVE, D / 2), at(W + EAVE, D / 2)], trimProfileSection("half_round", 5 * IN), RIDGE_TOP_IN * IN, "architecture.clay_barrel_tile", "RC-1"),
    // The fountain basin's curb, 6 in. thick and 18 in. tall with a weathered top, out of its counter-clockwise ring.
    sweep(MEDITERRANEAN_IDS.basin, backToStart(basinRing()), toRight(trimProfileSection("band", CURB_IN * IN, CURB_TOP_IN * IN)), 0, "architecture.plaster_warm", "BF-1"),
    // A 2 ft picket rail on the curb's top, round the same 40 corners as one closed railing (a polyline placement).
    {
      type: "create_element", elementId: MEDITERRANEAN_IDS.basinRail, kind: RAILING_KIND, levelId: "L1",
      placement: { kind: "polyline", points: basinRing(BASIN_RADIUS + CURB_IN / 2 / 12), closed: true },
      size: { heightMm: mm(2) },
      values: {
        "architecture.railing_style": "picket", "architecture.railing_height_mm": mm(2),
        "architecture.base_offset_mm": Math.round(CURB_TOP_IN * IN * 10) / 10, "material.id": "architecture.aluminum_frame", mark: "BR-1",
      },
    },
    // A round bead along the curb's inside foot (left of the counter-clockwise ring: inside it), its section 128 corners.
    sweep(MEDITERRANEAN_IDS.basinBead, backToStart(basinRing()), beadSection(), 0, "architecture.plaster_warm", "BF-2"),
    // Parts with shapes of their own, on the roof and down the west wall's outside face.
    { type: "place_part", partId: MEDITERRANEAN_IDS.skylight, typeId: "a1110-type-skylight", levelId: "L1", position: at(20, SKYLIGHT_Y), offsetMm: Math.round((ROOF_BASE_IN + (SKYLIGHT_Y + EAVE) * 12 * RISE) * IN), mark: "SK-1", partType: accessory("Skylight", "36 x 36 in. curb", SKYLIGHT_IN, SKYLIGHT_IN, ROOF_IN + 6 + (SKYLIGHT_IN / 2) * RISE) },
    { type: "place_part", partId: MEDITERRANEAN_IDS.conductorHead, typeId: "a1110-type-conductor-head", levelId: "L1", position: at(-FACE - 4 / 12, 2), offsetMm: Math.round(HEAD_IN * IN), mark: "CH-1", partType: accessory("Conductor head", "8 x 12 x 10 in.", 8, 12, 10) },
    { type: "place_part", partId: MEDITERRANEAN_IDS.downspout, typeId: "a1110-type-downspout", levelId: "L1", position: at(-FACE - 2 / 12, 2), offsetMm: 0, mark: "DS-1", partType: accessory("Downspout", "4 x 4 in.", 4, 4, HEAD_IN) },
    { type: "set_element_class", elementIds: [MEDITERRANEAN_IDS.skylight, MEDITERRANEAN_IDS.conductorHead, MEDITERRANEAN_IDS.downspout], classId: ROOF_PART_CLASS_ID },
    { type: "assign_elements_to_group", groupId: MEDITERRANEAN_GROUP, ids },
  ];
}

/** The south eave's gutter, its round outlet near the west corner and a downpipe left open above grade. Run after `showcaseMediterraneanFacade`. */
export function showcaseMediterraneanFacadeDrain(model: ModelState): readonly Command[] {
  const length = (value: number) => measure("length", value, "mm");
  const outlet = at(0, -EAVE);
  const { batch, result } = planEaveDrain(model, {
    id: "a1110-eave", roof: MEDITERRANEAN_IDS.roof, facetIndex: 0, edgeIndex: 0,
    outlet: { x: length(outlet.x), y: length(outlet.y) },
    gutter: { width: length(180), depth: length(120), thickness: length(2) },
    pipe: { nominal: length(76.2), material: "pvc" }, systemId: MEDITERRANEAN_DRAIN_SYSTEM,
    termination: { kind: "open", drop: length(2800) },
  });
  return [batch, { type: "assign_elements_to_group", groupId: MEDITERRANEAN_GROUP, ids: [result.gutterId, ...result.downpipeIds] }];
}

/** A-1110's views, trim schedule, sheet and note. Run after `showcaseMediterraneanFacade`. */
export function showcaseMediterraneanFacadeSheet(): readonly Command[] {
  const show = { [MEDITERRANEAN_GROUP]: "show" } as const;
  const box = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) => ({
    center: { ...at((x0 + x1) / 2, (y0 + y1) / 2), z: mm((z0 + z1) / 2) },
    halfSize: { x: mm((x1 - x0) / 2), y: mm((y1 - y0) / 2), z: mm((z1 - z0) / 2) },
    rotationDeg: 0,
  });
  const crop = box(-3, -6, -1, W + 3, D + 3, 16);
  return [
    {
      type: "create_view", viewId: MEDITERRANEAN_VIEWS.plan, name: "Mediterranean pavilion plan", viewType: "floor_plan",
      crop: { min: at(-4, -5), max: at(W + 4, D + 4) },
      props: { level: "Level 1", discipline: "architecture", scale: 96, groupDisplay: show },
    },
    {
      type: "create_view", viewId: MEDITERRANEAN_VIEWS.roofPlan, name: "Pavilion roof plan", viewType: "floor_plan",
      crop: { min: at(-4, -5), max: at(W + 4, D + 4) },
      props: { level: "Level 1", discipline: "architecture", scale: 192, cutHeightMm: mm(20), hiddenCategories: ["walls", "doors_windows", "opening_tags"], showReferenceDisciplines: [], groupDisplay: show },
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
    {
      type: "create_view", viewId: MEDITERRANEAN_VIEWS.eave, name: "North eave", viewType: "section",
      crop: { min: { x: 0, y: mm(8.4) }, max: { x: mm(4), y: mm(11.6) } },
      props: {
        scale: 32, discipline: "architecture", detailLevel: "fine", groupDisplay: show, hiddenElementIds: ["L1_CLG", SHOWCASE_CEILING_LEVEL],
        // South to north through the north wall, east of the door, looking west. Ceiling datums would print across the cornice.
        section: { start: at(18, D - 1.5), end: at(18, D + 2.5), depthMm: mm(1), direction: 1, referencingViewId: MEDITERRANEAN_VIEWS.plan, showInDisciplines: ["architecture"] },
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
    { type: "place_viewport", viewportId: "vp-a1110-axon", sheetId: MEDITERRANEAN_SHEET, viewId: MEDITERRANEAN_VIEWS.axon, center: { x: 218, y: 200 }, scale: 128 },
    { type: "place_viewport", viewportId: "vp-a1110-plan", sheetId: MEDITERRANEAN_SHEET, viewId: MEDITERRANEAN_VIEWS.plan, center: { x: 95, y: 196 }, scale: 96 },
    { type: "place_viewport", viewportId: "vp-a1110-trim", sheetId: MEDITERRANEAN_SHEET, viewId: MEDITERRANEAN_VIEWS.trim, center: { x: 65, y: 118 } },
    { type: "place_viewport", viewportId: "vp-a1110-roof-plan", sheetId: MEDITERRANEAN_SHEET, viewId: MEDITERRANEAN_VIEWS.roofPlan, center: { x: 142, y: 112 }, northArrowOffsetMm: { x: -20, y: 0 }, scale: 192 },
    { type: "place_viewport", viewportId: "vp-a1110-eave", sheetId: MEDITERRANEAN_SHEET, viewId: MEDITERRANEAN_VIEWS.eave, center: { x: 290, y: 140 }, scale: 32 },
    {
      type: "create_text_note", itemId: "note-a1110-mediterranean", ownerId: MEDITERRANEAN_SHEET, at: { x: 19, y: 20 },
      width: 150, textSize: 2.3,
      paragraphs: [
        { runs: [{ text: "SHOWCASE: FACADE TRIM AND A BARREL TILE ROOF", bold: true }] },
        { runs: [{ text: "CR-1 follows the exterior faces with mitred corners. SC-1 is the sloped sill below the south windows, bound to its wall. After moving the wall, check architecture.sweep_wall_alignment. RC-1 is the half-round ridge cap. BF-1 and BR-1 follow all 40 corners of the fountain as a swept curb and a closed rail. BF-2 is a bead at the inside foot, with a circular section of 128 corners. The north eave section cuts CR-1 and the roof." }] },
        { runs: [{ text: "Clay barrel tiles form half-round courses in 3D. plumbing.drainEave hung the south gutter with an open downpipe above grade. The trim schedule reads each sweep's length and section." }] },
        { runs: [{ text: "The roof, CR-1 and RC-1 are above the pavilion plan's cut, so that plan leaves them out, with SK-1 (a skylight) and CH-1 (a conductor head): parts classed arch.roof_part with equipment.setClass. It keeps SC-1, the basin and DS-1, the downspout it cuts through. The roof plan is the same level, cut above the ridge." }] },
        { runs: [{ text: "In BIMScript, use building.sweep, building.sweepAlongWall and building.trimProfile (examples mediterranean-facade, rotunda-cornice and column-cap-torus), and building.railing with closed: true (curved-balcony-railing). Demonstration only. Do not use for construction." }] },
      ],
    },
  ];
}
