// SPDX-License-Identifier: Apache-2.0
import { lengthText, extractSpaceAnalyticalBoundaries, type Command, type ElementId, type ModelState, type PartTypeDefinition, type ScheduleDefinitionV2 } from "@permitzip/bim-kernel";
import { evaluateAnalyticalDesignDaySpaces } from "@permitzip/bim-pack-thermal";
import { convert } from "@permitzip/bim-units";
import { roofEdgeTakeoff } from "@permitzip/bim-pack-architecture";

/**
 * A-1109: openings through a pitched roof. A 40 x 24 ft gable roof on the
 * Roof level, 4 in 12, hosts five openings: a rectangular duct's, a round
 * duct's, an L-shaped chase for two more, a hatch's, and a skylight's that
 * crosses the ridge. Each duct and
 * each curb comes up through its opening from below the roof with at least
 * 1 in clear, so the clash check is quiet; close an opening and it reports what stood in
 * it. A bent flashing, RF-1, runs up the south slope's west rake inside the
 * roof's thickness: nothing of it is below the underside, so it is no clash
 * either. The roof takes its thickness from its roof type, and the roof schedule
 * gives the type and the areas less the openings. The skylight's type states
 * an SHGC and the hatch's a U-value, so the energy model reads one as glass and
 * the other as opaque; the note gives the result for a room under the roof.
 * A narrow lean-to runs under the west gable end: its slope mark keeps to the
 * strip of it that shows. Synthetic, far outside the campus.
 */
const FT = 304.8;
const IN = 25.4;
const X0 = 640_000;
const Y0 = -300_000;
const mm = (ft: number) => Math.round(ft * FT);
const at = (xFt: number, yFt: number) => ({ x: X0 + mm(xFt), y: Y0 + mm(yFt) });
const rect = (x0: number, y0: number, x1: number, y1: number) => [at(x0, y0), at(x1, y0), at(x1, y1), at(x0, y1)];
const around = (x: number, y: number, widthIn: number, depthIn: number) => rect(x - widthIn / 24, y - depthIn / 24, x + widthIn / 24, y + depthIn / 24);

export const ROOF_OPENINGS_SHEET = "sheet-a1109-roof-openings";
export const ROOF_OPENINGS_VIEWS = {
  plan: "view-a1109-roof-plan",
  ducts: "view-a1109-section-ducts",
  ridge: "view-a1109-section-ridge",
  body: "view-a1109-3d",
  area: "view-a1109-roof-area",
} as const;
export const ROOF_OPENINGS_IDS = { type: "a1109-roof-type", roof: "a1109-roof", leanTo: "a1109-lean-to", hatch: "a1109-hatch-curb", skylight: "a1109-skylight-curb", flashing: "a1109-rake-flashing" } as const;
export const ROOF_OPENINGS_DUCTS = { rect: "a1109-supply", round: "a1109-exhaust", chaseEast: "a1109-chase-east", chaseNorth: "a1109-chase-north" } as const;
const GROUP = "group-a1109-roof-openings";
const SYSTEMS = { rect: "sys-a1109-supply", round: "sys-a1109-exhaust", chaseEast: "sys-a1109-chase-east", chaseNorth: "sys-a1109-chase-north" } as const;
/** The ducts are isolated runs: kept out of the building's air schematics. */
export const ROOF_OPENINGS_SYSTEMS: readonly string[] = Object.values(SYSTEMS);

const W = 40;
const D = 24;
/** Rise per run: 4 in 12. */
const RISE = 1 / 3;
/** The roof's underside above the Roof level, ft, `y` ft from its south eave. */
const underside = (y: number) => Math.min(y, D - y) * RISE;

/** Where each opening is, ft from the roof's south-west corner, and its size in plan, in. */
export const ROOF_OPENINGS = {
  rect: { x: 8, y: 6, widthIn: 22, depthIn: 16 },
  round: { x: 8, y: 18, widthIn: 14, depthIn: 14 },
  hatch: { x: 32, y: 6, widthIn: 38, depthIn: 32 },
  skylight: { x: 25, y: D / 2, widthIn: 50, depthIn: 50 },
} as const;

/** The lean-to under the west gable end, ft from the same corner: 5 ft wide, its last 6 in under the main roof. */
export const ROOF_LEAN_TO = { x0: -4.5, x1: 0.5, y0: 14, y1: 23.5, belowFt: 2.5, risePerRun: 1 / 6 } as const;

/** The L-shaped chase: its corners, ft from the same corner, and the 12 in riser in each leg. */
export const ROOF_OPENINGS_CHASE = {
  corners: [[14.5, 4.5], [17.5, 4.5], [17.5, 5.75], [15.75, 5.75], [15.75, 7.5], [14.5, 7.5]],
  east: { x: 16.75, y: 5.125 },
  north: { x: 15.125, y: 6.75 },
} as const;

const ROOF_AREA_SCHEDULE: ScheduleDefinitionV2 = {
  name: "ROOF AREA LESS OPENINGS",
  source: { kind: "classes", classes: ["arch.roof"], includeSubclasses: true },
  columns: [
    { id: "type", kind: "field", path: "type", heading: "ROOF TYPE" },
    { id: "name", kind: "field", path: "architecture.roof_form", heading: "ROOF FORM" },
    { id: "qto.area", kind: "field", path: "qto.area", heading: "PLAN AREA" },
    { id: "qto.area_surface", kind: "field", path: "qto.area_surface", heading: "SURFACE AREA" },
  ],
  filters: [{ path: "group_id", op: "equals", value: GROUP }],
  sort: [],
  groups: [],
  grandTotals: false,
  itemize: true,
  presentation: { kind: "list" },
  display: { textSizeMm: 2.3, emptyText: "NONE" },
};

/** What the units on the curbs state: U-value in W/(m²·K), and the solar heat gain coefficient of the glass. */
export const ROOF_OPENINGS_THERMAL = { hatch: { u_value: 1.1 }, skylight: { u_value: 2.8, shgc: 0.35 } } as const;
const THERMAL_LABELS: Readonly<Record<string, string>> = { u_value: "U-value, W/(m²·K)", shgc: "Solar heat gain coefficient (SHGC)" };

/** An open curb, 2 in thick, 1 in clear of its opening all round, with the thermal values of the unit on it. */
function curbType(typeName: string, opening: { readonly widthIn: number; readonly depthIn: number }, heightFt: number, thermal: Readonly<Record<string, number>>): PartTypeDefinition {
  const width = Math.round((opening.widthIn - 2) * IN), depth = Math.round((opening.depthIn - 2) * IN), wall = Math.round(2 * IN);
  const rings = [["outer", width, depth], ["bore", width - 2 * wall, depth - 2 * wall]] as const;
  const corners = (w: number, d: number) => [[-w / 2, -d / 2], [w / 2, -d / 2], [w / 2, d / 2], [-w / 2, d / 2]] as const;
  return {
    familyName: "Roof curb", typeName, category: "generic", typeParams: Object.keys(thermal).map((name) => ({ name, label: THERMAL_LABELS[name] ?? name, kind: "number" as const })), typeValues: { ...thermal }, instanceParams: [], connectors: [], geometry: [],
    symbol: rings.map(([, w, d]) => ({ kind: "rect", center: [0, 0], size: [w, d] })),
    tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "showcase" },
    model: {
      schema: 2, id: "roof-curb", referencePlanes: [], symbols: [], types: [], planDisplay: "model",
      sketches: rings.map(([id, w, d]) => ({
        id, name: id, plane: "base",
        points: corners(w, d).map(([u, v], i) => ({ id: `${id}-p${i}`, u, v })),
        entities: [0, 1, 2, 3].map((i) => ({ kind: "line", id: `${id}-e${i}`, a: `${id}-p${i}`, b: `${id}-p${(i + 1) % 4}` })),
        constraints: corners(w, d).map(([u, v], i) => ({ kind: "fix", point: `${id}-p${i}`, u, v })),
      })),
      profiles: rings.map(([id]) => ({ id: `${id}-profile`, name: id, sketch: id, outer: { edges: [0, 1, 2, 3].map((i) => `${id}-e${i}`) } })),
      features: rings.map(([id]) => ({ kind: "extrude", id: `${id}-body`, name: id, operation: id === "outer" ? "join" : "cut", profile: `${id}-profile`, start: 0, end: mm(heightFt) })),
    },
  };
}

/** How far below the roof's top the rake flashing lies, under the finish, and how far in it reaches, in. */
const FLASHING = { downIn: 1, inIn: 8, legIn: 14, gaugeMm: 1 } as const;
/** A sheet bent over the rake: one leg up the slope in the roof's finish, one down past the roof's edge. From the eave to just short of the ridge. */
function rakeFlashingType(): PartTypeDefinition {
  const plumb = 1 / Math.hypot(1, RISE);
  const run = mm(D / 2) - 100, gauge = FLASHING.gaugeMm;
  // Drawn along the slope, u to the left of it (out past the west rake) and v square to it.
  const piece = (profile: [number, number][]) => ({ kind: "oriented_extrusion" as const, axis: [0, plumb, RISE * plumb] as [number, number, number], z: 0, height: Math.round(run / plumb), profile, material: "architecture.charcoal_metal" });
  return {
    familyName: "Rake flashing", typeName: "Bent metal sheet", category: "generic", typeParams: [], typeValues: {}, instanceParams: [], connectors: [],
    geometry: [
      piece([[-FLASHING.inIn * IN, -gauge], [gauge + 1, -gauge], [gauge + 1, 0], [-FLASHING.inIn * IN, 0]]),
      piece([[1, -FLASHING.legIn * IN], [gauge + 1, -FLASHING.legIn * IN], [gauge + 1, 0], [1, 0]]),
    ],
    symbol: [{ kind: "line", from: [FLASHING.inIn * IN, 0], to: [FLASHING.inIn * IN, run] }],
    tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "showcase" },
  };
}

/** The roof with its five openings, and the ducts and curbs that pass through them. */
export function showcaseRoofOpenings(): readonly Command[] {
  const { rect: supply, round, hatch, skylight } = ROOF_OPENINGS;
  const curb = (partId: string, typeId: string, partType: PartTypeDefinition, opening: { readonly x: number; readonly y: number }, bottomFt: number, mark: string): Command => ({
    type: "place_part", partId, typeId, partType, levelId: "ROOF", position: at(opening.x, opening.y), offsetMm: mm(bottomFt), mark, values: {},
  });
  const riser = (idPrefix: string, system: { readonly id: string; readonly kind: "supply_air" | "exhaust_air"; readonly name: string }, size: { readonly shape: "rect"; readonly width: number; readonly height: number } | { readonly shape: "round"; readonly diameter: number }, opening: { readonly x: number; readonly y: number }): Command => ({
    type: "route_run", idPrefix, levelId: "ROOF", domain: "duct", system, size, elevationMm: mm(underside(opening.y) - 2),
    points: [at(opening.x, opening.y), { ...at(opening.x, opening.y), elevationMm: mm(underside(opening.y) + 4) }],
  });
  return [
    { type: "create_group", groupId: GROUP, name: "A-1109 Roof Openings", description: "A gable roof with openings for ducts, a hatch and a skylight; shown only on A-1109.", defaultVisibility: "hide" },
    { type: "create_element_type", typeId: ROOF_OPENINGS_IDS.type, name: "R-1", forKinds: ["architecture.roof"], size: { thicknessMm: Math.round(10 * IN) }, values: { "architecture.assembly_name": "A-1109 roof (gable)" } },
    {
      type: "create_element", kind: "architecture.roof", elementId: ROOF_OPENINGS_IDS.roof, levelId: "ROOF", typeId: ROOF_OPENINGS_IDS.type,
      placement: { kind: "area", outline: rect(0, 0, W, D), holes: [...Object.values(ROOF_OPENINGS).map((o) => around(o.x, o.y, o.widthIn, o.depthIn)), ROOF_OPENINGS_CHASE.corners.map(([x, y]) => at(x, y))] },
      values: { "architecture.roof_form": "gable", "architecture.slope_rise": RISE, "architecture.slope_direction_deg": 90 },
    },
    {
      type: "create_element", kind: "architecture.roof", elementId: ROOF_OPENINGS_IDS.leanTo, levelId: "ROOF", typeId: ROOF_OPENINGS_IDS.type,
      placement: { kind: "area", outline: rect(ROOF_LEAN_TO.x0, ROOF_LEAN_TO.y0, ROOF_LEAN_TO.x1, ROOF_LEAN_TO.y1) },
      values: { "architecture.roof_form": "shed", "architecture.base_offset_mm": mm(-ROOF_LEAN_TO.belowFt), "architecture.slope_rise": ROOF_LEAN_TO.risePerRun, "architecture.slope_direction_deg": 0 },
    },
    // Rectangular duct sides run with the plan axes: 20 in along x, 14 in along y.
    riser(ROOF_OPENINGS_DUCTS.rect, { id: SYSTEMS.rect, kind: "supply_air", name: "A-1109 supply" }, { shape: "rect", width: Math.round(14 * IN), height: Math.round(20 * IN) }, supply),
    riser(ROOF_OPENINGS_DUCTS.round, { id: SYSTEMS.round, kind: "exhaust_air", name: "A-1109 exhaust" }, { shape: "round", diameter: Math.round(12 * IN) }, round),
    riser(ROOF_OPENINGS_DUCTS.chaseEast, { id: SYSTEMS.chaseEast, kind: "exhaust_air", name: "A-1109 chase, east" }, { shape: "round", diameter: Math.round(12 * IN) }, ROOF_OPENINGS_CHASE.east),
    riser(ROOF_OPENINGS_DUCTS.chaseNorth, { id: SYSTEMS.chaseNorth, kind: "exhaust_air", name: "A-1109 chase, north" }, { shape: "round", diameter: Math.round(12 * IN) }, ROOF_OPENINGS_CHASE.north),
    curb(ROOF_OPENINGS_IDS.hatch, "showcase:a1109-hatch-curb@1", curbType("Hatch, 36 x 30 in", hatch, 3, ROOF_OPENINGS_THERMAL.hatch), hatch, underside(hatch.y) - 1, "RH-1"),
    curb(ROOF_OPENINGS_IDS.skylight, "showcase:a1109-skylight-curb@1", curbType("Skylight, 48 x 48 in", skylight, 3.5, ROOF_OPENINGS_THERMAL.skylight), skylight, underside(skylight.y) - 1.5, "SK-1"),
    {
      type: "place_part", partId: ROOF_OPENINGS_IDS.flashing, typeId: "showcase:a1109-rake-flashing@1", partType: rakeFlashingType(), levelId: "ROOF",
      position: at(0, 0), offsetMm: Math.round((10 - FLASHING.downIn) * IN), mark: "RF-1", values: {},
    },
    { type: "set_element_class", elementIds: [ROOF_OPENINGS_IDS.flashing], classId: "arch.roof_part" },
  ];
}

type SeedRunner = (model: ModelState, commands: readonly Command[]) => ModelState;
const STUDY_ROOM = "a1109-study-room" as ElementId;

/**
 * A room under the whole roof in a copy of `model`, one story up to its eaves:
 * with the openings as drawn, or closed. A corner under each end of the ridge
 * gives the room both slopes as its top. Nothing is saved.
 */
export function roofOpeningsRoom(model: ModelState, run: SeedRunner, closed = false): ModelState {
  const outline = [at(0, 0), at(W, 0), at(W, D / 2), at(W, D), at(0, D), at(0, D / 2)];
  return run(model, [
    { type: "create_space", spaces: [{ spaceId: STUDY_ROOM, levelId: "L2", number: "A1109", name: "ROOM UNDER THE ROOF", outline }] },
    ...(closed ? [{ type: "set_element_placement", elementId: ROOF_OPENINGS_IDS.roof, placement: { kind: "area", levelId: "ROOF", vertical: "bottom", offsetMm: 0, outline: rect(0, 0, W, D), holes: [] } } as Command] : []),
  ]);
}

/** The roof over that room as the energy model reads it, and the room's peak cooling load, W. */
export function roofOpeningsEnergy(model: ModelState) {
  const space = evaluateAnalyticalDesignDaySpaces({ model, allowedSpaceIds: new Set([STUDY_ROOM]) }).spaces[0];
  const roofs = extractSpaceAnalyticalBoundaries(model, STUDY_ROOM)?.surfaces.filter((s) => s.category === "roof") ?? [];
  if (!space || roofs.length === 0) throw new Error("Showcase A-1109: the room under the roof has no load or no roof.");
  const subs = roofs.flatMap((s) => s.subSurfaces);
  const areaM2 = (id: string) => subs.filter((s) => s.elementId === id).reduce((sum, s) => sum + s.grossAreaM2, 0);
  return {
    coolingW: space.coolingTotalW,
    skylightM2: areaM2(ROOF_OPENINGS_IDS.skylight),
    hatchM2: areaM2(ROOF_OPENINGS_IDS.hatch),
    countedAsRoof: [...new Set(roofs.flatMap((s) => s.roofedOpenings ?? []).map((o) => o.elementId))].sort(),
  };
}

/** What the note says of the energy model, worked in a copy when the Showcase is made. */
function energyWords(model: ModelState, run: SeedRunner): string {
  const drawn = roofOpeningsEnergy(roofOpeningsRoom(model, run));
  const closed = roofOpeningsEnergy(roofOpeningsRoom(model, run, true));
  const btuh = (w: number) => `${(Math.round(convert(w, "W", "Btu/h") / 10) * 10).toLocaleString("en-US")} Btu/h`;
  return `4. Energy model: the skylight counts as glass, the hatch as opaque and the duct openings as roof. For a trial room under this roof, not in this model, peak cooling goes from ${btuh(closed.coolingW)} uncut to ${btuh(drawn.coolingW)}.`;
}

/** A-1109's group, plan, two sections, 3D view, roof area schedule, sheet and note. Run after `showcaseRoofOpenings`. */
export function showcaseRoofOpeningsSheet(model: ModelState, run: SeedRunner, ids: readonly string[]): readonly Command[] {
  const show = { [GROUP]: "show" } as const;
  const section = (viewId: string, name: string, xFt: number): Command => ({
    type: "create_view", viewId, name, viewType: "section",
    crop: { min: { x: 0, y: mm(20) }, max: { x: mm(D + 4), y: mm(31) } },
    props: { scale: 64, discipline: "architecture", groupDisplay: show, section: { start: at(xFt, -2), end: at(xFt, D + 2), depthMm: mm(4), direction: 1, referencingViewId: ROOF_OPENINGS_VIEWS.plan, showInDisciplines: ["architecture"] } },
  });
  return [
    { type: "assign_elements_to_group", ids: [...ids], groupId: GROUP },
    {
      type: "create_view", viewId: ROOF_OPENINGS_VIEWS.plan, name: "Roof openings plan", viewType: "floor_plan",
      crop: { min: at(-6, -7), max: at(W + 3, D + 3) }, props: { level: "Roof", discipline: "architecture", scale: 96, showLineCodes: false, groupDisplay: show },
    },
    section(ROOF_OPENINGS_VIEWS.ducts, "Section through the ducts", ROOF_OPENINGS.rect.x),
    section(ROOF_OPENINGS_VIEWS.ridge, "Section at the ridge skylight", ROOF_OPENINGS.skylight.x + 1.5),
    {
      type: "create_3d_view", viewId: ROOF_OPENINGS_VIEWS.body, name: "Roof openings from the south-west", lookFrom: "south_west", projection: "orthographic", showCropBox: false,
      cropBox: { center: { ...at(W / 2 - 1.5, D / 2), z: mm(26) }, halfSize: { x: mm(W / 2 + 3.5), y: mm(D / 2 + 2), z: mm(7) }, rotationDeg: 0 },
    },
    // No discipline: an architecture one would fade the ducts out of the live view.
    { type: "set_view_properties", viewId: ROOF_OPENINGS_VIEWS.body, props: { detailLevel: "fine", groupDisplay: show } },
    {
      type: "create_view", viewId: ROOF_OPENINGS_VIEWS.area, name: "Roof Area Less Openings", viewType: "schedule",
      props: {
        discipline: "architecture",
        scheduleV2: ROOF_AREA_SCHEDULE,
      },
    },
    { type: "create_sheet", sheetId: ROOF_OPENINGS_SHEET, number: "A-1109", name: "ROOF OPENINGS", discipline: "architecture", group: "Architectural", sortOrder: 1109, titleBlock: "ansi_b_mutinybim" },
    { type: "place_viewport", viewportId: "vp-a1109-plan", sheetId: ROOF_OPENINGS_SHEET, viewId: ROOF_OPENINGS_VIEWS.plan, center: { x: 257, y: 74 } },
    { type: "place_viewport", viewportId: "vp-a1109-ducts", sheetId: ROOF_OPENINGS_SHEET, viewId: ROOF_OPENINGS_VIEWS.ducts, center: { x: 98, y: 205 } },
    { type: "place_viewport", viewportId: "vp-a1109-ridge", sheetId: ROOF_OPENINGS_SHEET, viewId: ROOF_OPENINGS_VIEWS.ridge, center: { x: 262, y: 205 } },
    { type: "place_viewport", viewportId: "vp-a1109-3d", sheetId: ROOF_OPENINGS_SHEET, viewId: ROOF_OPENINGS_VIEWS.body, center: { x: 98, y: 115 }, scale: 128 },
    { type: "place_viewport", viewportId: "vp-a1109-area", sheetId: ROOF_OPENINGS_SHEET, viewId: ROOF_OPENINGS_VIEWS.area, center: { x: 262, y: 163 } },
    {
      type: "create_text_note", itemId: "note-a1109-roof-openings", ownerId: ROOF_OPENINGS_SHEET, at: { x: 19, y: 20 }, width: 160, textSize: 2.5,
      paragraphs: [
        { runs: [{ text: "SHOWCASE: OPENINGS THROUGH A PITCHED ROOF", bold: true }] },
        { runs: [{ text: "A flat, shed, gable or hip roof hosts openings as a floor slab does. Each opening is cut plumb, and its size is level, as a curb is measured, not along the slope." }] },
        { runs: [{ text: "READ IT ON THE SHEET", bold: true }] },
        { runs: [{ text: "1. Plan: five openings, one an L-shaped chase for two ducts. The ridge line stops at the skylight and carries on past it. Slope marks stay clear of edges, and print in degrees in a metric model." }] },
        { runs: [{ text: "2. Sections: each duct and curb comes up through its opening with at least 1 in clear, so the clash check has no finding for it." }] },
        { runs: [{ text: "3. Schedule: areas less the openings. The roof's type, R-1, gives the 10 in thickness." }] },
        { runs: [{ text: energyWords(model, run) }] },
        { runs: [{ text: "5. 3D: flashing RF-1, up the west rake, stays in the roof's thickness: no clash." }] },
        { runs: [{ text: "Script: building.roofOpening, building.removeOpening. Editor: Architecture, Roof opening. Examples: roof-opening, skylight-energy, valley-flashing." }] },
      ],
    },
  ];
}

/**
 * A-1109's edge lengths, measured from the roof. Run after `showcaseRoofOpeningsSheet`.
 * A note is authored text and isn't re-measured, so each length is written in both unit systems
 * and labelled as a snapshot: switching the model to metric or imperial never leaves it wrong.
 */
export function showcaseRoofEdgesNote(model: ModelState): Command {
  const [roof] = roofEdgeTakeoff(model.elements, [ROOF_OPENINGS_IDS.roof]).roofs;
  if (!roof) throw new Error("A-1109 needs its roof's edges");
  const text = (mm: number): string => `${lengthText(mm, "imperial")} / ${lengthText(mm, "metric")}`;
  const cut = roof.edges.reduce((sum, e) => sum + (e.kind === "ridge" ? (e.openingsMm ?? 0) : 0), 0);
  return {
    type: "create_text_note", itemId: "note-a1109-roof-edges", ownerId: ROOF_OPENINGS_SHEET, at: { x: 19, y: 251 }, width: 325, textSize: 2.5,
    paragraphs: [
      { runs: [{ text: `ROOF EDGES AT SETUP, IN BOTH UNITS: RIDGE ${text(roof.totalsMm.ridge)} (LESS ${text(cut)} AT THE SKYLIGHT), EAVES ${text(roof.totalsMm.eave)}, RAKES ${text(roof.totalsMm.rake)} UP THE SLOPE.`, bold: true }] },
      { runs: [{ text: "Run roof-edges with showcase = true for the current model, or cost.roofEdges for every roof." }] },
    ],
  };
}
