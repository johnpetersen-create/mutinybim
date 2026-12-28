// SPDX-License-Identifier: Apache-2.0
import {
  landImport, planIfcImport, type Command, type ImportExtrusion, type ImportGroup, type ImportPoint, type ImportPort, type ImportProduct,
  type ImportSource, type ModelState,
} from "@permitzip/bim-kernel";
import { qty } from "@permitzip/bim-units";

/**
 * G-941 (#2332): a data cable tray and a busway envelope read back from an IFC4.3 file the way MutinyBIM writes them.
 *
 * Each path is two straights joined by a level 90° bend. The tray's straights are `IfcCableCarrierSegment`
 * CABLETRAYSEGMENT with an open U section; the busway's are `IfcCableSegment` BUSBARSEGMENT with a closed rectangle.
 * The tray bend is a standard carrier BEND; the busway bend is a user-defined bend envelope. Each straight's faces
 * stop half the width short of its bend's corner, as the writer trims them.
 *
 * The import recovers each straight's full axis and exact section, and each bend's corner, only when the service,
 * the IFC occurrence, the level section and both faces agree. Read through the kernel's own import path
 * (`planIfcImport` → `landImport`). Synthetic, in its own group, shown only on G-941.
 */
const SHEET = "sheet-g941-ifc-profiles";
const PLAN = "view-g941-ifc-profiles-plan";
const GROUP = "group-g941-ifc-profiles";
export const IFC_PROFILES_SHOWCASE_SHEET = SHEET;
export const IFC_PROFILES_SHOWCASE_GROUP = GROUP;
/** The import's source key: each record lands as `imp.<key>.<GlobalId>`. */
const SOURCE_KEY = "showcase-ifc-profiles";
const STOREY = "showcase-ifc-profiles-level-1";
const TRAY_SYSTEM = "2pRoFiLeTrAySyStEm0941a";
const BUSWAY_SYSTEM = "2pRoFiLeBuSwAySyStEm941";

const G = {
  trayA: "2pRoFiLeTrAyStRaIgHtA41",
  trayBend: "2pRoFiLeTrAyBeNd0dQX941",
  trayB: "2pRoFiLeTrAyStRaIgHtB41",
  buswayA: "2pRoFiLeBuSwAyStRaIgHtA",
  buswayBend: "2pRoFiLeBuSwAyBeNd0d941",
  buswayB: "2pRoFiLeBuSwAyStRaIgHtB",
} as const;
const id = (g: string) => `imp.${SOURCE_KEY}.${g}`;
export const IFC_PROFILES_TRAY_IDS = [id(G.trayA), id(G.trayB), id(G.trayBend)] as const;
export const IFC_PROFILES_BUSWAY_IDS = [id(G.buswayA), id(G.buswayB), id(G.buswayBend)] as const;
export const IFC_PROFILES_TRAY_SYSTEM_ID = id(TRAY_SYSTEM);
export const IFC_PROFILES_BUSWAY_SYSTEM_ID = id(BUSWAY_SYSTEM);
/** Every product the sheet's import lands: two straights and a bend of each path. */
export const IFC_PROFILES_IDS = [...IFC_PROFILES_TRAY_IDS, ...IFC_PROFILES_BUSWAY_IDS];

/** Far east, clear of G-937 and G-938. */
export const IFC_PROFILES_ORIGIN = { x: 780_000, y: 450_000 } as const;
const X0 = IFC_PROFILES_ORIGIN.x;
const Y0 = IFC_PROFILES_ORIGIN.y;
/** Both paths hang 3 m above Level 1. */
const Z = 3000;
/** Each path runs 6 m east to its bend, then 3 m north. */
const EAST = 6000;
const NORTH = 3000;
/** The tray's open U: 450 wide, 100 deep, 2 mm walls; the busway's envelope: 200 by 120. */
const TRAY = { width: 450, height: 100, wall: 2, y: 0 } as const;
const BUSWAY = { width: 200, height: 120, wall: null, y: 1500 } as const;
type Profile = typeof TRAY | typeof BUSWAY;

const pt = (x: number, y: number, z = Z): ImportPoint => ({ x: X0 + x, y: Y0 + y, z });
const add = (a: ImportPoint, b: ImportPoint, k = 1): ImportPoint => ({ x: a.x + k * b.x, y: a.y + k * b.y, z: a.z + k * b.z });
const EAST_DIR = { x: 1, y: 0, z: 0 };
const NORTH_DIR = { x: 0, y: 1, z: 0 };
const neg = (v: ImportPoint): ImportPoint => ({ x: -v.x, y: -v.y, z: -v.z });

/** A connection point with its own place and way, joined to `to`, as a MutinyBIM export writes one. */
function port(portId: string, name: string, at: ImportPoint, direction: ImportPoint, to: string | null, systemType: string): ImportPort {
  return {
    id: portId, name, position: at, flow: "NOTDEFINED", connectedTo: to ? [to] : [], direction,
    across: { x: -direction.y, y: direction.x, z: 0 }, domain: "electrical", systemType, size: null,
  };
}

function boundsOf(points: readonly ImportPoint[]) {
  const min = { x: Math.min(...points.map((p) => p.x)), y: Math.min(...points.map((p) => p.y)), z: Math.min(...points.map((p) => p.z)) };
  const max = { x: Math.max(...points.map((p) => p.x)), y: Math.max(...points.map((p) => p.y)), z: Math.max(...points.map((p) => p.z)) };
  return { min, max };
}

/** The section at `start`, square to `axis`: an open U (floor and two walls) for the tray, a closed rectangle for the busway. */
function section(start: ImportPoint, axis: ImportPoint, profile: Profile): ImportPoint[] {
  const across = { x: -axis.y, y: axis.x, z: 0 };
  const at = (u: number, v: number) => add(add(start, across, u - profile.width / 2), { x: 0, y: 0, z: v - profile.height / 2 });
  const { width: w, height: h, wall: t } = profile;
  return t === null
    ? [at(0, 0), at(w, 0), at(w, h), at(0, h)]
    : [at(0, 0), at(w, 0), at(w, h), at(w - t, h), at(w - t, t), at(t, t), at(t, h), at(0, h)];
}

const ORGANIZATION = { MutinyBIM_Organization: { Status: "NEW" } };
const placed = (bounds: ReturnType<typeof boundsOf>) => ({ origin: { x: 0, y: 0, z: 0 }, xAxis: EAST_DIR, zAxis: { x: 0, y: 0, z: 1 }, bounds });

interface PathSpec {
  readonly profile: Profile;
  readonly system: string;
  readonly systemType: string;
  readonly ids: { readonly a: string; readonly bend: string; readonly b: string };
  readonly segment: { readonly entity: string; readonly predefinedType: string };
  readonly bend: { readonly entity: string; readonly predefinedType: string; readonly objectType: string | null; readonly generalEntities?: readonly string[]; readonly family: string };
  readonly label: string;
}

/** Two straights and their bend: east to the corner, a level 90° turn, north from it. */
function path(spec: PathSpec): ImportProduct[] {
  const { profile, ids } = spec;
  const half = profile.width / 2;
  const corner = pt(EAST, profile.y);
  const start = pt(0, profile.y);
  const end = pt(EAST, profile.y + NORTH);
  // The writer trims each straight half the width short of the corner, where the bend's faces are.
  const aEnd = add(corner, EAST_DIR, -half);
  const bStart = add(corner, NORTH_DIR, half);
  const p = (g: string, n: string) => `${g}-${n}`;
  const mm = (n: number) => qty("length", n, "mm");
  const lengths = { MutinyBIM_Run: { width: mm(profile.width), height: mm(profile.height), ...(profile.wall === null ? {} : { openWallMm: mm(profile.wall) }) } };
  const runProps = { ...ORGANIZATION, MutinyBIM_Run: { width: profile.width, height: profile.height, ...(profile.wall === null ? {} : { openWallMm: profile.wall }) } };
  const straight = (g: string, from: ImportPoint, to: ImportPoint, axis: ImportPoint, startTo: string | null, endTo: string | null): ImportProduct => {
    const base = section(from, axis, profile);
    const body: ImportExtrusion = { base, along: add(to, from, -1) };
    const bounds = boundsOf([...base, ...base.map((q) => add(q, body.along))]);
    return {
      sourceId: g, entity: spec.segment.entity, physical: true, predefinedType: spec.segment.predefinedType, objectType: null,
      name: `${profile.width}x${profile.height} mm ${spec.label}`, longName: null, tag: null, storeyId: STOREY, typeId: null, typeName: null,
      hostId: null, groupIds: [spec.system], geometry: { extrusions: [body], bounds, unread: null }, placement: placed(bounds),
      properties: runProps, lengths, overall: { width: null, height: null }, material: null,
      ports: [port(p(g, "start"), "Start", from, neg(axis), startTo, spec.systemType), port(p(g, "end"), "End", to, axis, endTo, spec.systemType)],
    };
  };
  // The bend's box: half the width either side of the corner in plan, half the depth above and below it.
  const reach = { x: half, y: half, z: profile.height / 2 };
  const bend: ImportProduct = {
    sourceId: ids.bend, entity: spec.bend.entity, ...(spec.bend.generalEntities ? { generalEntities: spec.bend.generalEntities } : {}),
    physical: true, predefinedType: spec.bend.predefinedType, objectType: spec.bend.objectType, name: "90° elbow", longName: null, tag: null,
    storeyId: STOREY, typeId: null, typeName: null, hostId: null, groupIds: [spec.system],
    // The writer's bend body is a triangle mesh; the import rebuilds it from the registered family, not from the mesh.
    geometry: { extrusions: [], bounds: { min: add(corner, reach, -1), max: add(corner, reach) }, unread: "a mesh" },
    placement: { origin: corner, xAxis: EAST_DIR, zAxis: { x: 0, y: 0, z: 1 }, bounds: { min: neg(reach), max: reach } },
    properties: { ...ORGANIZATION, MutinyBIM_Fitting: { Family: spec.bend.family } }, fittingMake: { family: spec.bend.family, values: [] },
    overall: { width: null, height: null }, material: null,
    ports: [
      port(p(ids.bend, "a"), "a", aEnd, neg(EAST_DIR), p(ids.a, "end"), spec.systemType),
      port(p(ids.bend, "b"), "b", bStart, NORTH_DIR, p(ids.b, "start"), spec.systemType),
    ],
  };
  return [
    straight(ids.a, start, aEnd, EAST_DIR, null, p(ids.bend, "a")),
    bend,
    straight(ids.b, bStart, end, NORTH_DIR, p(ids.bend, "b"), null),
  ];
}

/** The tray and the busway as the IFC reader hands them to the importer. */
export function ifcProfilesSource(): ImportSource {
  const tray = path({
    profile: TRAY, system: TRAY_SYSTEM, systemType: "DATA", label: "Data tray 941",
    ids: { a: G.trayA, bend: G.trayBend, b: G.trayB },
    segment: { entity: "IfcCableCarrierSegment", predefinedType: "CABLETRAYSEGMENT" },
    bend: { entity: "IfcCableCarrierFitting", predefinedType: "BEND", objectType: null, generalEntities: ["IfcFlowFitting"], family: "profile.data_tray.bend" },
  });
  const busway = path({
    profile: BUSWAY, system: BUSWAY_SYSTEM, systemType: "ELECTRICAL", label: "Busway 941",
    ids: { a: G.buswayA, bend: G.buswayBend, b: G.buswayB },
    segment: { entity: "IfcCableSegment", predefinedType: "BUSBARSEGMENT" },
    bend: { entity: "IfcCableFitting", predefinedType: "USERDEFINED", objectType: "Busway bend coordination envelope", family: "profile.busway.bend" },
  });
  const group = (sourceId: string, name: string, predefinedType: string, kind: string, members: readonly ImportProduct[]): ImportGroup => ({
    sourceId, entity: "IfcDistributionSystem", name, predefinedType, objectType: null, properties: { MutinyBIM_System: { Kind: kind } },
    memberIds: members.map((m) => m.sourceId), stated: { systemKind: kind, classId: null },
  });
  return {
    id: SOURCE_KEY, label: "G-941 tray and busway profiles (synthetic IFC4.3)", disciplines: ["electrical"],
    storeys: [{ sourceId: STOREY, name: "Level 1", elevationMm: 0 }],
    groups: [group(TRAY_SYSTEM, "Data tray 941", "DATA", "electrical.data_tray", tray), group(BUSWAY_SYSTEM, "Busway 941", "ELECTRICAL", "electrical.busway_path", busway)],
    products: [...tray, ...busway], unreadable: [],
  };
}

/** The Showcase with the tray and busway landed as the importer lands them. */
export function showcaseIfcProfiles(model: ModelState): ModelState {
  const plan = planIfcImport(ifcProfilesSource(), { model, referenceId: "showcase-ifc-profiles", sourceKey: SOURCE_KEY });
  for (const elementId of [...IFC_PROFILES_IDS, IFC_PROFILES_TRAY_SYSTEM_ID, IFC_PROFILES_BUSWAY_SYSTEM_ID]) {
    if (!plan.records.some((r) => r.id === elementId)) throw new Error(`G-941: ${elementId} didn't convert (${JSON.stringify(plan.report.classes)})`);
  }
  const landed = landImport(model, plan.records);
  if (landed.dropped.length > 0 || landed.dependents.length > 0) throw new Error(`G-941: the import set records aside: ${JSON.stringify([...landed.dropped, ...landed.dependents])}`);
  return landed.model;
}

/** Sheet G-941: both paths in plan under the note, shown only here. */
export function showcaseIfcProfilesSheet(model: ModelState): Command[] {
  const landed = IFC_PROFILES_IDS.filter((elementId) => model.elements[elementId]);
  const at = (x: number, y: number) => ({ x: X0 + x, y: Y0 + y });
  return [
    { type: "create_group", groupId: GROUP, name: "G-941 Imported Tray and Busway", description: "A data cable tray and a busway envelope from a synthetic IFC4.3 file; shown only on G-941.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", groupId: GROUP, ids: landed },
    {
      type: "create_view", viewId: PLAN, name: "Imported tray and busway: plan", viewType: "floor_plan",
      crop: { min: at(-1000, -1000), max: at(EAST + 1000, BUSWAY.y + NORTH + 1000) },
      props: { level: "Level 1", scale: 50, discipline: "electrical", groupDisplay: { [GROUP]: "show" } },
    },
    { type: "create_sheet", sheetId: SHEET, number: "G-941", name: "IMPORTED TRAY AND BUSWAY", discipline: "general", group: "Coordination", sortOrder: 941, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: "note-g941-ifc-profiles", ownerId: SHEET, at: { x: 19, y: 21 }, width: 290, textSize: 2.6,
      paragraphs: [
        { runs: [{ text: "A DATA TRAY AND A BUSWAY ENVELOPE, BACK FROM IFC4.3 AS NATIVE RUNS (mm)", bold: true }] },
        { runs: [{ text: "Each path is two straights and a level 90° bend. The tray is written as cable carrier segments with an open 450x100 section and 2 mm walls; the busway as busbar segments with a closed 200x120 envelope. Each straight's faces stop half its width short of the bend's corner." }] },
        { runs: [{ text: "The import lands a straight with its full axis and exact section only when its service, its IFC class, its level section and both faces agree, and a bend only when both straights meet its trimmed faces. Otherwise the whole connected path stays linked. A part that claims to be a busway but is written as a conductor is refused." }] },
        { runs: [{ text: "Run ifc-profiles to read them with ifc.profileRun(ctx, id) and check each path with routes.reviewSelection." }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-g941-ifc-profiles-plan", sheetId: SHEET, viewId: PLAN, center: { x: 220, y: 140 }, scale: 50, title: "none" },
  ];
}
