// SPDX-License-Identifier: Apache-2.0
import { landImport, planIfcImport, type Command, type ImportExtrusion, type ImportGroup, type ImportPoint, type ImportPort, type ImportProduct, type ImportSource, type ModelState } from "@permitzip/bim-kernel";

/**
 * G-938 (#2332): a pitched building drain entering a manhole's level inlet through a straight reducer, read back from
 * an IFC file the way MutinyBIM writes one.
 *
 * The route lays the reducer along the drain, so it sits on the drain's 1/4" per foot fall, not on the manhole's level
 * inlet. Both of its connection points in the file say so: the one at the manhole points down the fall, the one at the
 * drain points back up it. The importer takes that pitch only when both fitting points confirm the drain's axis and
 * meet their mates; otherwise it refuses the reducer as a turn, as before.
 *
 * Read through the kernel's own import path (`planIfcImport` → `landImport`). Synthetic, in its own group, shown only
 * on G-938.
 */
const SHEET = "sheet-g938-ifc-pitched-reducer";
const PLAN = "view-g938-ifc-pitched-reducer-plan";
const ELEVATION = "view-g938-ifc-pitched-reducer-elev";
const GROUP = "group-g938-ifc-pitched-reducer";
export const IFC_PITCHED_REDUCER_SHOWCASE_SHEET = SHEET;
export const IFC_PITCHED_REDUCER_SHOWCASE_GROUP = GROUP;
/** The import's source key: each record lands as `imp.<key>.<GlobalId>`. */
const SOURCE_KEY = "showcase-ifc-pitched-reducer";
const STOREY = "showcase-ifc-pitched-reducer-level-1";
const SYSTEM = "showcase-ifc-pitched-reducer-sanitary";

const G = {
  manhole: "2pItChDMaNhOlE0dQX3x8v",
  reducer: "2pItChDReDuCeR0dQX3x8v",
  drain: "2pItChDDrAiN0dQX3x8vUa",
} as const;
const id = (g: string) => `imp.${SOURCE_KEY}.${g}`;
export const IFC_PITCHED_REDUCER_ID = id(G.reducer);
export const IFC_PITCHED_REDUCER_DRAIN_ID = id(G.drain);
export const IFC_PITCHED_REDUCER_MANHOLE_ID = id(G.manhole);
export const IFC_PITCHED_REDUCER_SYSTEM_ID = id(SYSTEM);
/** Every product the sheet's import lands: the manhole, the reducer and the drain. */
export const IFC_PITCHED_REDUCER_IDS = Object.values(G).map(id);

/** Far east, north of G-937. */
export const IFC_PITCHED_REDUCER_ORIGIN = { x: 760_000, y: 450_000 } as const;
const X0 = IFC_PITCHED_REDUCER_ORIGIN.x;
const Y0 = IFC_PITCHED_REDUCER_ORIGIN.y;
/** The manhole inlet's centre, below Level 1's floor. */
const Z = -940;
/** The manhole: 1200 square, 630 high, its floor at `Z`; its inlet on its east face. */
const MH = { half: 600, height: 630 } as const;
/** The drain: 100 PVC, 6 m long, falling 1/4" per foot toward the manhole. */
const DRAIN_LENGTH = 6000;
const FALL = 0.25 / 12;
const INLET_MM = 152.4;
const DRAIN_MM = 101.6;

const pt = (x: number, y: number, z: number): ImportPoint => ({ x: X0 + x, y: Y0 + y, z });
const unit = (v: ImportPoint): ImportPoint => {
  const l = Math.hypot(v.x, v.y, v.z);
  return { x: v.x / l, y: v.y / l, z: v.z / l };
};
/** Down the fall, toward the manhole (west and down). */
const DOWN = unit({ x: -1, y: 0, z: -FALL });
const UP = { x: -DOWN.x, y: -DOWN.y, z: -DOWN.z };
const INLET = pt(MH.half, 0, Z);
const DRAIN_TOP = { x: INLET.x + DRAIN_LENGTH * UP.x, y: INLET.y, z: INLET.z + DRAIN_LENGTH * UP.z };

function boundsOf(points: readonly ImportPoint[]) {
  const min = { x: Math.min(...points.map((p) => p.x)), y: Math.min(...points.map((p) => p.y)), z: Math.min(...points.map((p) => p.z)) };
  const max = { x: Math.max(...points.map((p) => p.x)), y: Math.max(...points.map((p) => p.y)), z: Math.max(...points.map((p) => p.z)) };
  return { min, max };
}

/** A round pipe of `radius` from `a` along `along` (world mm), its section traced in 16 corners. */
function tube(a: ImportPoint, along: ImportPoint, radius: number): ImportExtrusion {
  const u = unit(along);
  const e1 = { x: 0, y: 1, z: 0 };
  const e2 = { x: u.y * e1.z - u.z * e1.y, y: u.z * e1.x - u.x * e1.z, z: u.x * e1.y - u.y * e1.x };
  const base = Array.from({ length: 16 }, (_, i) => {
    const t = (i / 16) * 2 * Math.PI;
    return { x: a.x + radius * (Math.cos(t) * e1.x + Math.sin(t) * e2.x), y: a.y + radius * (Math.cos(t) * e1.y + Math.sin(t) * e2.y), z: a.z + radius * (Math.cos(t) * e1.z + Math.sin(t) * e2.z) };
  });
  return { base, along, circle: { centre: a, radius } };
}

function bodyBounds(body: ImportExtrusion) {
  return boundsOf(body.base.flatMap((p) => [p, { x: p.x + body.along.x, y: p.y + body.along.y, z: p.z + body.along.z }]));
}

/** A connection point with its own place, way and size, joined to `to`, as a MutinyBIM export writes one. */
function port(portId: string, name: string, at: ImportPoint, direction: ImportPoint, diameter: number, to: string | null, flow = "NOTDEFINED"): ImportPort {
  const across = { x: -direction.y, y: direction.x, z: 0 };
  return {
    id: portId, name, position: at, flow, connectedTo: to ? [to] : [], direction,
    across: Math.hypot(across.x, across.y) > 1e-9 ? unit(across) : { x: 0, y: 1, z: 0 },
    domain: "pipe", systemType: "WASTEWATER", size: { shape: "round", diameter },
  };
}

const ORGANIZATION = { MutinyBIM_Organization: { Status: "NEW" } };
const base = (globalId: string, entity: string, name: string, bounds: ReturnType<typeof boundsOf>) => ({
  sourceId: globalId, entity, physical: true, objectType: null, name, longName: null, tag: null, storeyId: STOREY,
  typeId: null, typeName: null, hostId: null, groupIds: [SYSTEM],
  placement: { origin: { x: 0, y: 0, z: 0 }, xAxis: { x: 1, y: 0, z: 0 }, zAxis: { x: 0, y: 0, z: 1 }, bounds },
  overall: { width: null, height: null },
});

/** The manhole, the reducer and the drain as the IFC reader hands them to the importer. */
export function ifcPitchedReducerSource(): ImportSource {
  const p = (g: string, n: string) => `${g}-${n}`;
  // The manhole: a 1200 square box on its floor at Z, its level inlet on its east face pointing east.
  const mhBox: ImportExtrusion = {
    base: [pt(-MH.half, -MH.half, Z), pt(MH.half, -MH.half, Z), pt(MH.half, MH.half, Z), pt(-MH.half, MH.half, Z)],
    along: { x: 0, y: 0, z: MH.height }, rectangle: { x: 2 * MH.half, y: 2 * MH.half },
  };
  const mhBounds = bodyBounds(mhBox);
  const manhole: ImportProduct = {
    ...base(G.manhole, "IfcValve", "MH-938", mhBounds),
    predefinedType: "USERDEFINED", objectType: "Sanitary manhole", tag: "MH-938",
    placement: { origin: pt(0, 0, Z), xAxis: { x: 1, y: 0, z: 0 }, zAxis: { x: 0, y: 0, z: 1 }, bounds: { min: { x: -MH.half, y: -MH.half, z: 0 }, max: { x: MH.half, y: MH.half, z: MH.height } } },
    geometry: { extrusions: [mhBox], bounds: mhBounds, unread: null },
    properties: ORGANIZATION, material: null,
    ports: [port(p(G.manhole, "in"), "Inlet", INLET, { x: 1, y: 0, z: 0 }, INLET_MM, p(G.reducer, "a"), "SINK")],
  };
  // The reducer: both openings at the inlet, each pointing along the drain's fall, not the manhole's level inlet.
  const takeout = 120;
  const reducerBody = tube(INLET, { x: takeout * UP.x, y: 0, z: takeout * UP.z }, INLET_MM / 2);
  const reducerBounds = bodyBounds(reducerBody);
  const reducer: ImportProduct = {
    ...base(G.reducer, "IfcPipeFitting", "Reducer / increaser", reducerBounds),
    generalEntities: ["IfcFlowFitting"], predefinedType: "TRANSITION",
    // The two connection points coincide. Carry the example's physical length
    // in its fitting data so the native reducer has faces for visibility checks.
    fittingMake: {
      family: "dwv.reducer",
      values: [{ set: "Fitting", property: "Take-out", value: takeout, unit: "mm", parameter: { name: "takeout_mm", kind: "number", unit: "mm" } }],
    },
    geometry: { extrusions: [reducerBody], bounds: reducerBounds, unread: null },
    properties: ORGANIZATION, material: null,
    ports: [
      port(p(G.reducer, "a"), "a", INLET, DOWN, INLET_MM, p(G.manhole, "in")),
      port(p(G.reducer, "b"), "b", INLET, UP, DRAIN_MM, p(G.drain, "end")),
    ],
  };
  // The drain: 100 PVC from 6 m east down to the inlet.
  const drainBody = tube(DRAIN_TOP, { x: INLET.x - DRAIN_TOP.x, y: 0, z: INLET.z - DRAIN_TOP.z }, DRAIN_MM / 2 + 6.35);
  const drainBounds = bodyBounds(drainBody);
  const drain: ImportProduct = {
    ...base(G.drain, "IfcPipeSegment", "101.6 mm Sanitary", drainBounds),
    predefinedType: null,
    geometry: { extrusions: [drainBody], bounds: drainBounds, unread: null },
    properties: { ...ORGANIZATION, MutinyBIM_Run: { diameter: DRAIN_MM, material: "pvc" } },
    material: "PVC DWV, schedule 40", runSizing: { nominalMm: DRAIN_MM, material: "pvc" },
    ports: [
      port(p(G.drain, "start"), "Start", DRAIN_TOP, UP, DRAIN_MM, null),
      port(p(G.drain, "end"), "End", INLET, DOWN, DRAIN_MM, p(G.reducer, "b")),
    ],
  };
  const products = [manhole, reducer, drain];
  const system: ImportGroup = {
    sourceId: SYSTEM, entity: "IfcDistributionSystem", name: "Sanitary 938", predefinedType: "WASTEWATER", objectType: null,
    memberIds: products.map((x) => x.sourceId), stated: { systemKind: "sanitary", classId: null },
  };
  return { id: SOURCE_KEY, label: "G-938 pitched reducer (synthetic IFC)", disciplines: ["plumbing"], storeys: [{ sourceId: STOREY, name: "Level 1", elevationMm: 0 }], groups: [system], products, unreadable: [] };
}

/** The Showcase with the manhole, reducer and drain landed as the importer lands them. */
export function showcaseIfcPitchedReducer(model: ModelState): ModelState {
  const plan = planIfcImport(ifcPitchedReducerSource(), { model, referenceId: "showcase-ifc-pitched-reducer", sourceKey: SOURCE_KEY });
  for (const elementId of [...IFC_PITCHED_REDUCER_IDS, IFC_PITCHED_REDUCER_SYSTEM_ID]) {
    if (!plan.records.some((r) => r.id === elementId)) throw new Error(`G-938: ${elementId} didn't convert (${JSON.stringify(plan.report.classes)})`);
  }
  const landed = landImport(model, plan.records);
  if (landed.dropped.length > 0 || landed.dependents.length > 0) throw new Error(`G-938: the import set records aside: ${JSON.stringify([...landed.dropped, ...landed.dependents])}`);
  return landed.model;
}

/** Sheet G-938: the drain and manhole in elevation under the note, in plan below it, shown only here. */
export function showcaseIfcPitchedReducerSheet(model: ModelState): Command[] {
  const landed = IFC_PITCHED_REDUCER_IDS.filter((elementId) => model.elements[elementId]);
  const at = (x: number, y: number) => ({ x: X0 + x, y: Y0 + y });
  return [
    { type: "create_group", groupId: GROUP, name: "G-938 Imported Pitched Reducer", description: "A manhole, a straight reducer and a pitched drain from a synthetic IFC file; shown only on G-938.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", groupId: GROUP, ids: landed },
    {
      type: "create_view", viewId: PLAN, name: "Imported pitched reducer: plan", viewType: "floor_plan",
      crop: { min: at(-1000, -1000), max: at(DRAIN_LENGTH + 1000, 1000) },
      props: { level: "Level 1", scale: 50, discipline: "plumbing", groupDisplay: { [GROUP]: "show" } },
    },
    {
      type: "create_view", viewId: ELEVATION, name: "Imported pitched reducer: elevation", viewType: "elevation",
      // Projected x starts at the west end of the section, 1 m before the manhole.
      crop: { min: { x: 0, y: -1300 }, max: { x: DRAIN_LENGTH + 2000, y: 0 } },
      props: { scale: 50, discipline: "plumbing", groupDisplay: { [GROUP]: "show" }, section: { start: at(-1000, -1500), end: at(DRAIN_LENGTH + 1000, -1500), depthMm: 3000, direction: 1 } },
    },
    { type: "create_sheet", sheetId: SHEET, number: "G-938", name: "IMPORTED PITCHED REDUCER", discipline: "general", group: "Coordination", sortOrder: 938, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: "note-g938-ifc-pitched-reducer", ownerId: SHEET, at: { x: 19, y: 21 }, width: 290, textSize: 2.6,
      paragraphs: [
        { runs: [{ text: "A REDUCER PITCHED INTO A MANHOLE'S LEVEL INLET, BACK FROM IFC (mm)", bold: true }] },
        { runs: [{ text: "The 100 PVC drain falls 1/4\" per ft west into MH-938's level 150 inlet through a straight reducer. The route lays the reducer along the drain, so both of its connection points in the file point along that fall, not along the level inlet." }] },
        { runs: [{ text: "The import keeps that pitch only when both of the reducer's points say where they are and which way they face, meet the manhole and the drain, and agree with the drain's fall. A missing direction, a point turned off the drain, or one that doesn't meet its mate leaves the reducer linked as a turn, as before." }] },
        { runs: [{ text: "Run ifc-pitched-reducer to read it with ifc.fittings(ctx, id): a transition at the drain's end, with the file's GlobalId and pitchInPerFt 0.25." }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-g938-ifc-pitched-reducer-plan", sheetId: SHEET, viewId: PLAN, center: { x: 220, y: 170 }, scale: 50, title: "none" },
    { type: "place_viewport", viewportId: "vp-g938-ifc-pitched-reducer-elev", sheetId: SHEET, viewId: ELEVATION, center: { x: 220, y: 95 }, scale: 50, title: "none" },
  ];
}
