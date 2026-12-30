// SPDX-License-Identifier: Apache-2.0
import { landImport, planIfcImport, referenceSurfaceContacts, type Command, type ImportPoint, type ModelState, type PartTypeDefinition, type Sketch, type Vec2 } from "@permitzip/bim-kernel";

/**
 * G-909: parts on their side keep their own shape.
 *
 * A part type's extrusion (an outline pushed up) placed on its side lies
 * along the part's x, its outline the cross-section. The 3D view, sections,
 * clash and exports draw it as that shape, never the box around it. Here, on
 * Level 1:
 *
 * - LU-1: an L-shaped precast unit (a 600 mm foot and upstand, 150 mm
 *   thick, 2 m long) on its side, with 1 in. PEX running along its open
 *   corner. The pipe is inside the unit's box but clear of the unit, so no
 *   clash is reported (before, its box clashed).
 * - SL-1, SL-2: a timber sleeper as an IFC prism lying level comes in: a
 *   trapezoid 260 mm at its foot, 220 mm at its top, 180 mm high and 2.6 m
 *   long, a generic model stood on its side. SL-2 is turned 30 degrees.
 * - RF-1: a level rafter notched over its supports, an IfcMember brought in by
 *   the IFC importer itself. Its file gives its type no name, so the type is
 *   called "Unnamed type" here, with the rafter's own name beside it.
 * - TR-1: a rectangular transition, a loft from an 800 x 100 mm opening to a
 *   350 x 250 mm one 150 mm to one side, 600 mm long. Two sections with the
 *   same number of corners are joined corner to corner, so each of its four
 *   sides is one flat face: a trapezoid in the plan and in the long section.
 * - HB-1: a block on a plinth with an opening cut through it and a pipe running through
 *   the opening, clear all round. The clash checks read the block's solid, so
 *   none is reported; read as its box, the opening would count as solid.
 * - RP-1: a sloped roof panel, 900 x 1200 x 50 mm, rising 400 mm, with a
 *   230 mm round hole cut plumb through it for the pipe RP-2. The pipe is
 *   inside the panel's box and clear of the panel, so no clash is reported.
 * - CP-1, CP-2: one shallow panel type with a wiring space off its top face,
 *   CP-1 on its side and CP-2 turned over. The space turns with the panel: the
 *   plan dashes it beside CP-1, and it is under CP-2. A pipe runs 75 mm over
 *   both as drawn, where the space would be had they not been turned, and
 *   nothing is reported.
 *
 * Sheet G-909 holds a plan, a section across the L and the sleepers looking
 * along them (each shows its own cross-section), a section along their
 * length and a 3D view from the north-east. In 3D the L's upstand hides the
 * foot behind it and HB-1's jamb hides the far end of its opening: a part
 * hides its own far side, as two separate parts hide each other.
 * Synthetic, in its own group, shown only on G-909.
 */

const FT = 304.8;
const IN = 25.4;
// Between the footings of S-505 and the rooftop units of M-212, clear of both.
export const PARTS_ON_SIDE_X0 = 360_000;
export const PARTS_ON_SIDE_Y0 = 330_000;
const X0 = PARTS_ON_SIDE_X0;
const Y0 = PARTS_ON_SIDE_Y0;
const at = (x: number, y: number) => ({ x: X0 + x, y: Y0 + y });

export const PARTS_ON_SIDE_GROUP = "group-g909-parts-on-side";
export const PARTS_ON_SIDE_SHEET = "sheet-g909";
export const PARTS_ON_SIDE_PLAN_VIEW = "view-g909-plan";
export const PARTS_ON_SIDE_SECTION_VIEW = "view-g909-section";
export const PARTS_ON_SIDE_LONG_SECTION_VIEW = "view-g909-long-section";
export const PARTS_ON_SIDE_3D_VIEW = "view-g909-3d";
/** The block with a pipe through its opening. */
export const PARTS_ON_SIDE_HOLLOW = "g909-hollow";
const PIPE = "g909-pipe";
/** A panel whose clearance zone turned with it: on its side, and turned over. */
export const PARTS_ON_SIDE_PANELS = { onSide: "g909-panel-1", turnedOver: "g909-panel-2" } as const;
export const PARTS_ON_SIDE_PANEL_PIPE = "g909-panel-pipe-s1";
/** The corner pipe's system: kept off P-101's water riser diagram. */
export const PARTS_ON_SIDE_SYSTEM = "g909-dcw";

/** The three corners of the L's two inside faces. */
const L_INNER: readonly [[number, number], [number, number], [number, number]] = [[150, -300], [150, 150], [600, 150]];
/** The L outline as its type stands: on its side, x is height above its base and y is across. */
const L_OUTLINE: [number, number][] = [[0, -300], ...L_INNER, [600, 300], [0, 300]];
/** The sleeper's cross-section, as the importer stores it: x its height above its foot, y across from its middle. */
const SLEEPER: [number, number][] = [[0, -130], [0, 130], [180, 110], [180, -110]];

export const PARTS_ON_SIDE_L_TYPE: PartTypeDefinition = {
  familyName: "Precast L unit", typeName: "600 x 600 x 150, 2 m", category: "generic",
  typeParams: [], typeValues: {}, instanceParams: [], connectors: [],
  geometry: [{ kind: "extrusion", profile: L_OUTLINE, z: 0, height: 2000, material: "architecture.concrete_slab" }],
  symbol: [{ kind: "polyline", points: L_OUTLINE, closed: true }],
  tagFields: ["mark"],
  source: { kind: "script", key: "showcase-g909" },
};

/** A generic model as the IFC importer makes one from a prism lying level: its upright extrusion, the part stood on its side. */
export const PARTS_ON_SIDE_SLEEPER_TYPE: PartTypeDefinition = {
  familyName: "Timber sleeper", typeName: "Timber sleeper", category: "generic",
  typeParams: [], typeValues: {}, instanceParams: [], connectors: [],
  geometry: [{ kind: "extrusion", profile: SLEEPER, z: 0, height: 2600 }],
  symbol: [{ kind: "polyline", points: SLEEPER, closed: true }],
  tagFields: ["mark"],
  source: { kind: "ifc", entity: "IfcBuildingElementProxy", typeName: "Timber sleeper", boundingBoxGeometry: true },
};

/** A 60 mm bar rises across SL-1. Its box intersects the sleeper, its solid clears it. */
function slopingBar(): PartTypeDefinition {
  const ring = (id: string, plane: string, u: number, v: number): Sketch => ({
    id, name: id, plane,
    points: [{ id: "center", u, v }],
    entities: [{ id: "rim", kind: "circle", center: "center", radius: 30 }],
    constraints: [{ kind: "fix", point: "center", u, v }],
  });
  return {
    familyName: "Sloping bar", typeName: "60 mm", category: "generic",
    typeParams: [], typeValues: {}, instanceParams: [], connectors: [],
    geometry: [], symbol: [], tagFields: ["mark"], source: { kind: "script", key: "showcase-g909" },
    model: {
      schema: 2, id: "sloping-bar", planDisplay: "model", symbols: [], types: [],
      referencePlanes: [{ id: "end", name: "End", axis: "x", offset: 1900 }],
      sketches: [ring("a", "center_lr", 0, 0), ring("b", "end", 1800, 700)],
      profiles: ["a", "b"].map(id => ({ id, name: id, sketch: id, outer: { edges: ["rim"] } })),
      features: [{ kind: "loft", id: "bar", name: "Bar", operation: "join", profiles: ["a", "b"] }],
    },
  };
}

export const PARTS_ON_SIDE_TRANSITION = "g909-transition";
export const PARTS_ON_SIDE_TRANSITION_TYPE = "g909-transition-type";

/**
 * A transition along x between two rectangular openings of different
 * proportions, as the kit's `PartBuilder.transition` writes it: a loft of two
 * four-cornered sections, its inlet 300 mm behind the insertion point and its
 * outlet 300 mm in front, both centred 125 mm above its base.
 */
export function rectTransition(): PartTypeDefinition {
  const opening = (id: string, plane: string, width: number, height: number, across: number): Sketch => {
    const corners: [number, number][] = [[across - width / 2, 125 - height / 2], [across + width / 2, 125 - height / 2], [across + width / 2, 125 + height / 2], [across - width / 2, 125 + height / 2]];
    return {
      id, name: id, plane,
      points: corners.map(([u, v], i) => ({ id: `p${i + 1}`, u, v })),
      entities: corners.map((_, i) => ({ kind: "line", id: `e${i + 1}`, a: `p${i + 1}`, b: `p${((i + 1) % 4) + 1}` })),
      constraints: corners.map(([u, v], i) => ({ kind: "fix", point: `p${i + 1}`, u, v })),
    };
  };
  return {
    familyName: "Rectangular transition", typeName: "800 x 100 to 350 x 250", category: "generic",
    typeParams: [], typeValues: {}, instanceParams: [], connectors: [],
    geometry: [], symbol: [], tagFields: ["mark"], source: { kind: "script", key: "showcase-g909" },
    model: {
      schema: 2, id: "rect-transition", planDisplay: "model", symbols: [], types: [],
      referencePlanes: [{ id: "inlet", name: "Inlet", axis: "x", offset: -300 }, { id: "outlet", name: "Outlet", axis: "x", offset: 300 }],
      sketches: [opening("a", "inlet", 800, 100, 0), opening("b", "outlet", 350, 250, 150)],
      profiles: ["a", "b"].map(id => ({ id, name: id, sketch: id, outer: { edges: ["e1", "e2", "e3", "e4"] } })),
      features: [{ kind: "loft", id: "body", name: "Transition", operation: "join", profiles: ["a", "b"] }],
    },
  };
}

/**
 * A block 600 long, 1400 wide and 900 high on a plinth 50 mm wider all round, with a 1000 x 600 opening cut through it
 * along x, 150 mm above its base. An opening through more than one solid is read only by the solid engine.
 */
function hollowBlock(): PartTypeDefinition {
  const rectangle = (id: string, half: number, low: number, high: number): Sketch => {
    const corners: [number, number][] = [[-half, low], [half, low], [half, high], [-half, high]];
    return {
      id, name: id, plane: "center_lr",
      points: corners.map(([u, v], i) => ({ id: `p${i + 1}`, u, v })),
      entities: corners.map((_, i) => ({ kind: "line", id: `e${i + 1}`, a: `p${i + 1}`, b: `p${((i + 1) % 4) + 1}` })),
      constraints: corners.map(([u, v], i) => ({ kind: "fix", point: `p${i + 1}`, u, v })),
    };
  };
  return {
    familyName: "Hollow block", typeName: "600 x 1400 x 900", category: "generic",
    typeParams: [], typeValues: {}, instanceParams: [], connectors: [],
    geometry: [], symbol: [], tagFields: ["mark"], source: { kind: "script", key: "showcase-g909" },
    model: {
      schema: 2, id: "hollow-block", planDisplay: "model", symbols: [], types: [], referencePlanes: [],
      sketches: [rectangle("plinth", 750, 0, 50), rectangle("block", 700, 0, 900), rectangle("opening", 500, 150, 750)],
      profiles: ["plinth", "block", "opening"].map(id => ({ id, name: id, sketch: id, outer: { edges: ["e1", "e2", "e3", "e4"] } })),
      features: [
        { kind: "extrude", id: "foot", name: "Plinth", operation: "join", profile: "plinth", start: -350, end: 350 },
        { kind: "extrude", id: "solid", name: "Block", operation: "join", profile: "block", start: -300, end: 300 },
        { kind: "extrude", id: "hole", name: "Opening", operation: "cut", profile: "opening", start: -300, end: 300 },
      ],
    },
  };
}

export const PARTS_ON_SIDE_ROOF_PANEL = "g909-roof-panel";
/** RP-1's hole: 230 mm round, in the middle of the panel. The pipe in it is 150 mm. */
export const PARTS_ON_SIDE_HOLE_MM = 230;

const fixedCircle = (id: string, radius: number): Sketch => ({
  id, name: id, plane: "base",
  points: [{ id: "center", u: 0, v: 0 }],
  entities: [{ id: "rim", kind: "circle", center: "center", radius }],
  constraints: [{ kind: "fix", point: "center", u: 0, v: 0 }],
});

/** A sloped panel with a hole for a pipe: a loft along y, cut plumb by a circle, as the kit's `loft` and `cut` write it. */
export function cutSlopedPanel(): PartTypeDefinition {
  const end = (id: string, plane: string, up: number): Sketch => {
    const corners: [number, number][] = [[-450, up], [450, up], [450, up + 50], [-450, up + 50]];
    return {
      id, name: id, plane,
      points: corners.map(([u, v], i) => ({ id: `p${i + 1}`, u, v })),
      entities: corners.map((_, i) => ({ kind: "line", id: `e${i + 1}`, a: `p${i + 1}`, b: `p${((i + 1) % 4) + 1}` })),
      constraints: corners.map(([u, v], i) => ({ kind: "fix", point: `p${i + 1}`, u, v })),
    };
  };
  return {
    familyName: "Sloped roof panel", typeName: "900 x 1200, 230 mm hole", category: "generic",
    typeParams: [], typeValues: {}, instanceParams: [], connectors: [],
    geometry: [], symbol: [], tagFields: ["mark"], source: { kind: "script", key: "showcase-g909" },
    model: {
      schema: 2, id: "cut-sloped-panel", planDisplay: "model", symbols: [], types: [],
      referencePlanes: [{ id: "low", name: "Low end", axis: "y", offset: -600 }, { id: "high", name: "High end", axis: "y", offset: 600 }],
      sketches: [end("a", "low", 0), end("b", "high", 400), fixedCircle("hole", PARTS_ON_SIDE_HOLE_MM / 2)],
      profiles: [...["a", "b"].map((id) => ({ id, name: id, sketch: id, outer: { edges: ["e1", "e2", "e3", "e4"] } })), { id: "hole", name: "Hole", sketch: "hole", outer: { edges: ["rim"] } }],
      features: [
        { kind: "loft", id: "panel", name: "Panel", operation: "join", profiles: ["a", "b"] },
        { kind: "extrude", id: "cut", name: "Pipe hole", operation: "cut", profile: "hole", start: -50, end: 500 },
      ],
    },
  };
}

/** The 150 mm pipe that stands in RP-1's hole. */
function pipeInHole(): PartTypeDefinition {
  return {
    familyName: "Vent pipe", typeName: "150 mm", category: "generic",
    typeParams: [], typeValues: {}, instanceParams: [], connectors: [],
    geometry: [{ kind: "cylinder", center: [0, 0, 400], axis: "z", radius: 75, height: 800 }], symbol: [{ kind: "circle", center: [0, 0], radius: 75 }],
    tagFields: ["mark"], source: { kind: "script", key: "showcase-g909" },
  };
}

/** A shallow panel, drawn lying on its back, with a wiring space off its top face a little longer than its housing. */
export const PARTS_ON_SIDE_PANEL_TYPE: PartTypeDefinition = {
  familyName: "Sample shallow panel", typeName: "600 x 300 x 80", category: "generic",
  typeParams: [], typeValues: {}, instanceParams: [], connectors: [],
  geometry: [{ kind: "box", center: [0, 0, 40], size: [600, 300, 80] }],
  symbol: [{ kind: "rect", center: [0, 0], size: [600, 300] }],
  tagFields: ["mark"], source: { kind: "script", key: "showcase-g909" },
  clearances: [{ id: "wiring", name: "Wiring space", purpose: "service_access", face: "top", depth: 150, height: 700 }],
};

/** Cap both ends of a straight copper pipe or a PEX pipe with a continuous turn. */
function cappedPipe(idPrefix: string, elevationMm: number, from: Vec2, to: Vec2, pexTurn?: Vec2): Command[] {
  const points = pexTurn ? [from, pexTurn, to] : [from, to];
  return [
    {
      type: "route_run", idPrefix, levelId: "L1", domain: "pipe", elevationMm,
      size: { shape: "pipe", nominalMm: pexTurn ? IN : 2 * IN, material: pexTurn ? "pex" : "copper" },
      fittings: pexTurn ? { pipe_elbow_90: { family: "pipe.water.pex_bend_90", params: { r_over_d: 8 } } } : undefined,
      system: { id: PARTS_ON_SIDE_SYSTEM, kind: "domestic_cold_water", name: "DCW (G-909)" }, points,
    },
    { type: "trim_extend_runs", mode: "axis", primaryId: `${idPrefix}-s1`, end: "start", byMm: 0, cap: true, idPrefix: `${idPrefix.replace(/pipe$/, "cap")}-start` },
    { type: "trim_extend_runs", mode: "axis", primaryId: `${idPrefix}-s${points.length - 1}`, end: "end", byMm: 0, cap: true, idPrefix: `${idPrefix.replace(/pipe$/, "cap")}-end` },
  ];
}

const RAFTER_KEY = "showcase-on-side";
const RAFTER_GUID = "3oNsIdERafter00000001q";
export const PARTS_ON_SIDE_RAFTER = `imp.${RAFTER_KEY}.${RAFTER_GUID}`;
/** RF-1 from its side, x along it and up from its underside: 2.2 m long and 200 mm deep, a 90 x 60 mm seat cut near each end. */
const RAFTER_SIDE: readonly (readonly [number, number])[] = [[0, 0], [100, 0], [100, 60], [190, 60], [190, 0], [2010, 0], [2010, 60], [2100, 60], [2100, 0], [2200, 0], [2200, 200], [0, 200]];
const RAFTER_THICK = 60;

/** The Showcase with RF-1 landed as the IFC importer lands it. Run between the other parts and the sheet. */
export function showcaseImportedRafter(model: ModelState): ModelState {
  const world = (x: number, y: number, z: number): ImportPoint => ({ ...at(x, 3800 + y), z });
  const storey = "showcase-on-side-level-1";
  const plan = planIfcImport({
    id: "showcase-on-side", label: "Framing from another tool", disciplines: ["architecture"],
    storeys: [{ sourceId: storey, name: "Level 1", elevationMm: 0 }], groups: [], unreadable: [],
    products: [{
      sourceId: RAFTER_GUID, entity: "IfcMember", physical: true, predefinedType: "RAFTER", partExportClass: { occurrence: "RAFTER", type: "RAFTER" },
      objectType: null, name: "Rafter 1", longName: null, tag: "RF-1", storeyId: storey, typeId: "3oNsIdERafterType0001q", typeName: null, hostId: null, groupIds: [],
      geometry: {
        extrusions: [{ base: RAFTER_SIDE.map(([x, z]) => world(x, 0, z)), along: { x: 0, y: RAFTER_THICK, z: 0 } }],
        bounds: { min: world(0, 0, 0), max: world(2200, RAFTER_THICK, 200) }, unread: null, boxEvidence: "extrusion",
      },
      placement: { origin: world(0, 0, 0), xAxis: { x: 1, y: 0, z: 0 }, zAxis: { x: 0, y: 0, z: 1 }, bounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 2200, y: RAFTER_THICK, z: 200 } } },
      properties: {}, overall: { width: null, height: null }, material: null, ports: [],
    }],
  }, { model, referenceId: "showcase-on-side", sourceKey: RAFTER_KEY });
  const landed = landImport(model, plan.records);
  if (!landed.model.elements[PARTS_ON_SIDE_RAFTER]) throw new Error(`showcase: RF-1 didn't land (${JSON.stringify([plan.report.classes, landed.dropped, plan.records.map((r) => r.id)])})`);
  return landed.model;
}

/** The L unit, the two sleepers, the pipe in the L's open corner, the sloping bar, the transition, the block with a pipe through it, the two turned panels and the cut roof panel with its pipe. */
export function showcasePartsOnSide(): readonly Command[] {
  return [
    { type: "place_part", partId: "g909-bar", typeId: "g909-bar-type", partType: slopingBar(), levelId: "L1", position: at(500, 600), offsetMm: 160, mark: "B-1" },
    // East of the sleepers and clear of everything: its box is x 2800 to 3400, y 500 to 1300, 150 to 400 mm up.
    { type: "place_part", partId: PARTS_ON_SIDE_TRANSITION, typeId: PARTS_ON_SIDE_TRANSITION_TYPE, partType: rectTransition(), levelId: "L1", position: at(3100, 900), offsetMm: 150, mark: "TR-1" },
    { type: "place_part", partId: "g909-l-unit", typeId: "g909-l-type", partType: PARTS_ON_SIDE_L_TYPE, levelId: "L1", position: at(2000, 0), mount: "on_side", mark: "LU-1" },
    { type: "place_part", partId: "g909-sleeper-1", typeId: "g909-sleeper-type", partType: PARTS_ON_SIDE_SLEEPER_TYPE, levelId: "L1", position: at(2600, 1500), mount: "on_side", mark: "SL-1" },
    { type: "place_part", partId: "g909-sleeper-2", typeId: "g909-sleeper-type", levelId: "L1", position: at(2600, 3500), rotationDeg: 30, mount: "on_side", mark: "SL-2" },
    // In the L's open corner: on its middle line, 400 mm up; inside its box, clear of its foot and upstand.
    ...cappedPipe(PIPE, 400, at(200, 0), at(1800, -550), at(1800, 0)),
    { type: "place_part", partId: PARTS_ON_SIDE_HOLLOW, typeId: "g909-hollow-type", partType: hollowBlock(), levelId: "L1", position: at(4300, 2400), mark: "HB-1" },
    // Through the middle of the block's opening. Past the end of the section along the parts, which would cut the block's top off.
    ...cappedPipe("g909-hollow-pipe", 450, at(3800, 2400), at(4800, 2400)),
    // East of the L and south of the block, their points 600 mm up. Past the end of the section along the parts too.
    { type: "place_part", partId: PARTS_ON_SIDE_PANELS.onSide, typeId: "g909-panel-type", partType: PARTS_ON_SIDE_PANEL_TYPE, levelId: "L1", position: at(4000, -250), offsetMm: 600, mount: "on_side", mark: "CP-1" },
    { type: "place_part", partId: PARTS_ON_SIDE_PANELS.turnedOver, typeId: "g909-panel-type", levelId: "L1", position: at(4000, 700), offsetMm: 600, mount: "turned_over", mark: "CP-2" },
    // 155 mm above both points: inside the wiring space of the type as drawn (80 to 230), clear of both as placed.
    ...cappedPipe("g909-panel-pipe", 755, at(4155, -450), at(4155, 1000)),
    // North of the block: the panel's box is x 3850 to 4750, y 3190 to 4390.
    { type: "place_part", partId: PARTS_ON_SIDE_ROOF_PANEL, typeId: "g909-roof-panel-type", partType: cutSlopedPanel(), levelId: "L1", position: at(4300, 3790), offsetMm: 200, mark: "RP-1" },
    { type: "place_part", partId: "g909-roof-pipe", typeId: "g909-roof-pipe-type", partType: pipeInHole(), levelId: "L1", position: at(4300, 3790), mark: "RP-2" },
  ];
}

/** Check just the two inside faces of LU-1, as if supplied without thickness. */
function innerFaceCheck() {
  const pt = (x: number, y: number, z: number) => ({ ...at(x, y), z });
  const [low, inside, far] = L_INNER;
  const faces = ([[low, inside], [inside, far]] as const).flatMap(([[za, ya], [zb, yb]]) => {
    const a = pt(0, ya, za), b = pt(2000, ya, za), c = pt(2000, yb, zb), d = pt(0, yb, zb);
    return [[a, b, c], [a, c, d]];
  });
  const hits = (y: number) => referenceSurfaceContacts({
    min: pt(950, y - 50, 350), max: pt(1050, y + 50, 450),
  }, faces).contacts.length;
  return `5. LU-1 INNER FACES ONLY. A 100 MM CUBE ON THE PIPE AXIS TOUCHES ${hits(0)} TRIANGLES. SHIFTED 150 MM TOWARD THE UPSTAND IT TOUCHES ${hits(150)}.`;
}

/** The plan, the sections, the 3D view and sheet G-909. Run after `showcasePartsOnSide`. */
export function showcasePartsOnSideSheet(model: ModelState): readonly Command[] {
  const ids = Object.keys(model.elements).filter((id) => (id.startsWith("g909-") || id === PARTS_ON_SIDE_RAFTER) && model.elements[id]?.kind !== "part_type" && model.elements[id]?.kind !== "mep_system");
  const show = { [PARTS_ON_SIDE_GROUP]: "show" as const };
  return [
    { type: "create_group", groupId: PARTS_ON_SIDE_GROUP, name: "G-909 Parts on their side", description: "Parts laid on their side, drawn as their own shape; shown only on G-909.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", ids, groupId: PARTS_ON_SIDE_GROUP },
    {
      type: "create_view",
      viewId: PARTS_ON_SIDE_PLAN_VIEW,
      name: "Parts on their side plan",
      viewType: "floor_plan",
      crop: { min: at(-1000, -1000), max: at(5000, 4500) },
      props: { level: "Level 1", scale: 24, discipline: "plumbing", groupDisplay: show },
    },
    {
      type: "create_view",
      viewId: PARTS_ON_SIDE_SECTION_VIEW,
      name: "Section looking along the parts",
      viewType: "section",
      crop: { min: { x: 0, y: -0.5 * FT }, max: { x: 5000, y: 3 * FT } },
      props: {
        scale: 12,
        discipline: "plumbing",
        groupDisplay: show,
        // South to north across all three at x = 1000 mm, looking west along them: each shows its own cross-section.
        section: { start: at(1000, -800), end: at(1000, 4000), depthMm: 3000, direction: 1, referencingViewId: PARTS_ON_SIDE_PLAN_VIEW },
      },
    },
    {
      type: "create_view",
      viewId: PARTS_ON_SIDE_LONG_SECTION_VIEW,
      name: "Section along the parts",
      viewType: "section",
      crop: { min: { x: 0, y: -0.5 * FT }, max: { x: 4000, y: 3 * FT } },
      props: {
        scale: 24,
        discipline: "plumbing",
        groupDisplay: show,
        // West to east, 700 mm south of the L's point, looking north: each part lying along its length.
        section: { start: at(-500, -700), end: at(3500, -700), depthMm: 4500, direction: 1, referencingViewId: PARTS_ON_SIDE_PLAN_VIEW },
      },
    },
    {
      type: "create_3d_view", viewId: PARTS_ON_SIDE_3D_VIEW, name: "Parts from the north-east", lookFrom: "north_east", projection: "orthographic", showCropBox: false,
      cropBox: { center: { ...at(2350, 1950), z: 550 }, halfSize: { x: 2650, y: 2450, z: 650 }, rotationDeg: 0 },
    },
    { type: "set_view_properties", viewId: PARTS_ON_SIDE_3D_VIEW, props: { scale: 32, discipline: "plumbing", groupDisplay: show } },
    { type: "create_sheet", sheetId: PARTS_ON_SIDE_SHEET, number: "G-909", name: "PARTS ON THEIR SIDE", discipline: "general", group: "Coordination", sortOrder: 909 },
    { type: "place_viewport", viewportId: "vp-g909-plan", sheetId: PARTS_ON_SIDE_SHEET, viewId: PARTS_ON_SIDE_PLAN_VIEW, center: { x: 220, y: 290 } },
    { type: "place_viewport", viewportId: "vp-g909-long-section", sheetId: PARTS_ON_SIDE_SHEET, viewId: PARTS_ON_SIDE_LONG_SECTION_VIEW, center: { x: 220, y: 110 } },
    { type: "place_viewport", viewportId: "vp-g909-section", sheetId: PARTS_ON_SIDE_SHEET, viewId: PARTS_ON_SIDE_SECTION_VIEW, center: { x: 580, y: 290 } },
    { type: "place_viewport", viewportId: "vp-g909-3d", sheetId: PARTS_ON_SIDE_SHEET, viewId: PARTS_ON_SIDE_3D_VIEW, center: { x: 580, y: 450 }, titleOffsetMm: { x: 50, y: -15 } },
    {
      type: "create_text_note",
      itemId: "note-g909-basis",
      ownerId: PARTS_ON_SIDE_SHEET,
      at: { x: 450, y: 120 },
      width: 250,
      textSize: 2.3,
      paragraphs: [
        { runs: [{ text: "PARTS ON THEIR SIDE", bold: true }] },
        { runs: [{ text: "1. A PART'S EXTRUSION LAID ON ITS SIDE LIES ALONG THE PART, ITS OUTLINE THE CROSS-SECTION. 3D, SECTIONS, CLASH AND EXPORTS USE THAT SHAPE, NOT ITS BOX." }] },
        { runs: [{ text: "2. LU-1: THE PEX PIPE CLEARS THE L INSIDE ITS BOX AND TURNS IN A CONTINUOUS 90° BEND AT 8 TIMES ITS OUTSIDE DIAMETER." }] },
        { runs: [{ text: "3. SL-1, SL-2: AN IFC PRISM LYING LEVEL COMES IN AS A GENERIC MODEL ON ITS SIDE, EVERY FACE CHECKED. A TILTED OR SLANTED ONE STAYS LINKED. RF-1, A LEVEL RAFTER NOTCHED OVER ITS SUPPORTS, COMES IN THE SAME WAY AND KEEPS ITS CLASS (IfcMember). ITS FILE LEFT ITS TYPE WITHOUT A NAME: UNNAMED TYPE." }] },
        { runs: [{ text: "4. B-1 RISES 700 MM ACROSS SL-1. THE BAR CLEARS THE SLEEPER EVEN THOUGH THEIR BOUNDING BOXES OVERLAP." }] },
        { runs: [{ text: innerFaceCheck() }] },
        { runs: [{ text: "6. TR-1 TAPERS FROM 800 x 100 TO 350 x 250 MM, 150 MM TO ONE SIDE. A LOFT OF TWO RECTANGLES IS JOINED CORNER TO CORNER: EACH OF ITS FOUR SIDES IS ONE FLAT FACE." }] },
        { runs: [{ text: "7. HB-1: THE PIPE RUNS THROUGH THE OPENING CUT IN THE BLOCK, CLEAR OF IT, SO NO CLASH IS REPORTED. SCRIPTS AND THE CLASH REPORT READ THE SAME SOLID." }] },
        { runs: [{ text: "8. IN 3D A PART HIDES ITS OWN FAR SIDE: LU-1'S UPSTAND HIDES THE FOOT BEHIND IT, AND HB-1'S JAMB HIDES THE FAR END OF ITS OPENING." }] },
        { runs: [{ text: "9. CP-1 IS ON ITS SIDE AND CP-2 TURNED OVER. THE WIRING SPACE DRAWN OFF THEIR TOP FACE (DASHED) TURNED WITH THEM: BESIDE CP-1, UNDER CP-2. THE PIPE OVER BOTH IS CLEAR OF IT." }] },
        { runs: [{ text: "10. RP-1 SLOPES AND HAS A 230 MM HOLE. THE 150 MM PIPE RP-2 STANDS IN THE HOLE, INSIDE THE PANEL'S BOX, SO NO CLASH IS REPORTED. THE SAVED MODEL IS CHECKED AS THE SAME SHAPE AS A PREVIEW." }] },
        { runs: [{ text: "11. SYNTHETIC DEMONSTRATION PARTS, NOT FOR CONSTRUCTION." }] },
      ],
    },
  ];
}
