// SPDX-License-Identifier: Apache-2.0
import { fittingMesh, flexCurve, flexRings, landImport, planIfcImport, type Command, type ImportExtrusion, type ImportGroup, type ImportIndexedMesh, type ImportPoint, type ImportPort, type ImportProduct, type ImportSource, type ModelState } from "@permitzip/bim-kernel";

/**
 * M-720 (#2332): a flex duct read back from an IFC file the way MutinyBIM writes one.
 *
 * The export writes a flex duct as a tessellated tube, marks it `FLEXIBLESEGMENT`, and writes its centreline beside the
 * tube as its own `Axis` polyline. The import makes an editable flex run from that axis only when the axis stays inside
 * the tube, starts and ends on the flex's two round connection points, and both points state the same size. Otherwise
 * the flex stays linked, with the reason, as before. At its direct join to the rigid duct, the flex's tangent there (not
 * the chord between its ends) is what has to line up.
 *
 * North of it is the same pair the way another tool writes it: no FLEXIBLESEGMENT, no axis and no place on the
 * connection points, only a type name that says flex and a tube with mitred corners. The import proves the centreline
 * from that tube: every point of its wall has to lie on one round tube between two flat ends.
 *
 * Read through the kernel's own import path (`planIfcImport` → `landImport`), as the IFC reader hands the products over.
 * Synthetic, in its own group, shown only on M-720.
 */
const SHEET = "sheet-m720-ifc-flex";
const PLAN = "view-m720-ifc-flex-plan";
const ELEVATION = "view-m720-ifc-flex-elev";
const GROUP = "group-m720-ifc-flex";
export const IFC_FLEX_SHOWCASE_SHEET = SHEET;
export const IFC_FLEX_SHOWCASE_GROUP = GROUP;
/** The import's source key: each record lands as `imp.<key>.<GlobalId>`. */
const SOURCE_KEY = "showcase-ifc-flex";
const STOREY = "showcase-ifc-flex-level-1";
const SYSTEM = "showcase-ifc-flex-supply";

const G = {
  duct: "2fLeXrIgIdDuCt0dQX3x8vU",
  flex: "2fLeXdUcTaXiS0dQX3x8vUa",
  meshDuct: "2mEsHrIgIdDuCt0dQX3x8v",
  meshFlex: "2mEsHfLeXdUcT0dQX3x8vU",
} as const;
const id = (g: string) => `imp.${SOURCE_KEY}.${g}`;
export const IFC_FLEX_ID = id(G.flex);
export const IFC_FLEX_DUCT_ID = id(G.duct);
export const IFC_FLEX_GLOBAL_ID = G.flex;
/** The flex another tool wrote as a mesh, and the rigid duct it leaves. */
export const IFC_MESH_FLEX_ID = id(G.meshFlex);
export const IFC_MESH_FLEX_DUCT_ID = id(G.meshDuct);
export const IFC_MESH_FLEX_GLOBAL_ID = G.meshFlex;
/** The supply system the import lands both pieces in: kept off the Showcase's air schematics, as other demo systems are. */
export const IFC_FLEX_SYSTEM_ID = id(SYSTEM);
/** Every product the sheet's import lands: two rigid ducts, each with its flex. */
export const IFC_FLEX_IDS = Object.values(G).map(id);

/** Far east, north of G-937. */
export const IFC_FLEX_ORIGIN = { x: 770_000, y: 470_000 } as const;
const X0 = IFC_FLEX_ORIGIN.x;
const Y0 = IFC_FLEX_ORIGIN.y;
/** The rigid duct's centre line, above Level 1. */
const Z = 3000;
/** An 8" round supply duct and the 8" flex off its east end. */
const DIAMETER = 203.2;
const DUCT_LENGTH = 3000;
/** How far north the second pair is. */
const MESH_Y = 1500;

const pt = (x: number, y: number, z: number): ImportPoint => ({ x: X0 + x, y: Y0 + y, z });
const MECHANICAL = { "System Classification": "Supply Air", "System Name": "Mechanical Supply Air 720" };

/** Where the flex leaves the duct (along +x) and where it ends, facing down into a diffuser neck 1.2 m on and 0.6 m north. */
const FLEX_START = pt(DUCT_LENGTH, 0, Z);
const FLEX_END = pt(DUCT_LENGTH + 1200, 600, Z - 500);
/** The flex's centreline as the export's Axis polyline writes it: its start, the samples along its curve, its end. */
export function ifcFlexAxis(): ImportPoint[] {
  return [FLEX_START, ...flexCurve(FLEX_START, { x: 1, y: 0, z: 0 }, FLEX_END, { x: 0, y: 0, z: 1 }, DIAMETER), FLEX_END];
}

const north = (p: ImportPoint): ImportPoint => ({ ...p, y: p.y + MESH_Y });

/** The second flex's bend points, as its mesh has them. The file states no such line. */
export function ifcMeshFlexLine(): ImportPoint[] {
  return ifcFlexAxis().map(north);
}

/** A round tube of straight pieces round `line`, mitred where they meet, with flat ends: how other tools draw a flex. */
export function mitredTube(line: readonly ImportPoint[], diameter: number, sides = 24): ImportIndexedMesh {
  const minus = (a: ImportPoint, b: ImportPoint) => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
  const dot = (a: ImportPoint, b: ImportPoint) => a.x * b.x + a.y * b.y + a.z * b.z;
  const times = (a: ImportPoint, k: number) => ({ x: a.x * k, y: a.y * k, z: a.z * k });
  const unit = (a: ImportPoint) => times(a, 1 / Math.sqrt(dot(a, a)));
  const cross = (a: ImportPoint, b: ImportPoint) => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });
  const legs = line.slice(1).map((p, i) => unit(minus(p, line[i] ?? p)));
  const [first] = legs;
  if (!first) throw new Error("A tube needs two points");
  let wide = unit(cross(first, Math.abs(first.z) > 0.9 ? { x: 1, y: 0, z: 0 } : { x: 0, y: 0, z: 1 }));
  const positionsMm: number[] = [];
  for (const [i, at] of line.entries()) {
    const before = legs[i - 1] ?? first, after = legs[i] ?? before;
    const mitre = unit(minus(before, times(after, -1)));
    const high = cross(before, wide);
    for (let j = 0; j < sides; j++) {
      const [c, s] = [Math.cos((2 * Math.PI * j) / sides) * (diameter / 2), Math.sin((2 * Math.PI * j) / sides) * (diameter / 2)];
      const out = { x: wide.x * c + high.x * s, y: wide.y * c + high.y * s, z: wide.z * c + high.z * s };
      const p = minus(out, times(before, dot(out, mitre) / dot(before, mitre)));
      positionsMm.push(at.x + p.x, at.y + p.y, at.z + p.z);
    }
    const turned = minus({ x: positionsMm[i * sides * 3] ?? 0, y: positionsMm[i * sides * 3 + 1] ?? 0, z: positionsMm[i * sides * 3 + 2] ?? 0 }, at);
    wide = unit(minus(turned, times(after, dot(turned, after))));
  }
  const last = (line.length - 1) * sides;
  const indices: number[] = [];
  for (let from = 0; from < last; from += sides) {
    for (let j = 0; j < sides; j++) {
      const [a, b] = [from + j, from + ((j + 1) % sides)];
      indices.push(a, b, a + sides, b, b + sides, a + sides);
    }
  }
  for (let j = 1; j < sides - 1; j++) indices.push(0, j + 1, j, last, last + j, last + j + 1);
  return { positionsMm, indices };
}

function boundsOf(points: readonly ImportPoint[], pad = 0) {
  const min = { x: Math.min(...points.map((p) => p.x)) - pad, y: Math.min(...points.map((p) => p.y)) - pad, z: Math.min(...points.map((p) => p.z)) - pad };
  const max = { x: Math.max(...points.map((p) => p.x)) + pad, y: Math.max(...points.map((p) => p.y)) + pad, z: Math.max(...points.map((p) => p.z)) + pad };
  return { min, max };
}

/** A rigid duct: a round tube from x 0 to `DUCT_LENGTH`, its section traced in 20 corners. */
function ductBody(y = 0): ImportExtrusion {
  const r = DIAMETER / 2;
  const centre = pt(0, y, Z);
  const base = Array.from({ length: 20 }, (_, i) => {
    const t = (i / 20) * 2 * Math.PI;
    return { x: centre.x, y: centre.y + r * Math.cos(t), z: centre.z + r * Math.sin(t) };
  });
  return { base, along: { x: DUCT_LENGTH, y: 0, z: 0 }, circle: { centre, radius: r } };
}

/** A round duct connection point with its own place, way and size, joined to `to`, as a MutinyBIM export writes one. */
function port(portId: string, name: string, at: ImportPoint, direction: ImportPoint, to: string | null): ImportPort {
  const level = Math.hypot(direction.x, direction.y) > 1e-9;
  return {
    id: portId, name, position: at, flow: "NOTDEFINED", connectedTo: to ? [to] : [], direction,
    across: level ? { x: -direction.y, y: direction.x, z: 0 } : { x: 1, y: 0, z: 0 },
    domain: "duct", systemType: "AIRCONDITIONING", size: { shape: "round", diameter: DIAMETER },
  };
}

const base = (globalId: string, name: string, bounds: ReturnType<typeof boundsOf>) => ({
  sourceId: globalId, entity: "IfcDuctSegment", physical: true, objectType: null, name, longName: null, tag: null, storeyId: STOREY,
  typeId: null, typeName: null, hostId: null, groupIds: [SYSTEM],
  placement: { origin: { x: 0, y: 0, z: 0 }, xAxis: { x: 1, y: 0, z: 0 }, zAxis: { x: 0, y: 0, z: 1 }, bounds },
  properties: { Mechanical: MECHANICAL }, overall: { width: null, height: null }, material: null,
});

/** Both pairs as the IFC reader hands them to the importer: one flex with its tube and its Axis, the other with its tube only. */
export function ifcFlexSource(): ImportSource {
  const p = (g: string, n: string) => `${g}-${n}`;
  const body = ductBody();
  const ductBounds = boundsOf(body.base.flatMap((q) => [q, { x: q.x + body.along.x, y: q.y + body.along.y, z: q.z + body.along.z }]));
  const duct: ImportProduct = {
    ...base(G.duct, "203.2 mm round Supply Air", ductBounds),
    predefinedType: "RIGIDSEGMENT",
    geometry: { extrusions: [body], bounds: ductBounds, unread: null },
    ports: [
      port(p(G.duct, "start"), "Start", pt(0, 0, Z), { x: -1, y: 0, z: 0 }, null),
      port(p(G.duct, "end"), "End", FLEX_START, { x: 1, y: 0, z: 0 }, p(G.flex, "start")),
    ],
  };
  // Keep the tube as well as the Axis so the importer can check each cross-section.
  const axis = ifcFlexAxis();
  const flexBounds = boundsOf(axis, DIAMETER / 2);
  const rings = flexRings({ start: FLEX_START, end: FLEX_END, flex: { path: axis.slice(1, -1) }, size: { shape: "round", diameter: DIAMETER } });
  const mesh = fittingMesh({ family: null, tubes: [{ rings, faceted: false }], plates: [], faces: {}, takeoffs: {} });
  const flex: ImportProduct = {
    ...base(G.flex, "203.2 mm round Supply Air flex", flexBounds),
    predefinedType: "FLEXIBLESEGMENT",
    geometry: { extrusions: [], axis, bounds: flexBounds, meshes: [{ positionsMm: mesh.positions, indices: mesh.indices }], unread: "a mesh" },
    ports: [
      port(p(G.flex, "start"), "Start", FLEX_START, { x: -1, y: 0, z: 0 }, p(G.duct, "end")),
      port(p(G.flex, "end"), "End", FLEX_END, { x: 0, y: 0, z: -1 }, null),
    ],
  };
  // Another tool's pair: connection points joined but not placed, and only the type's name says which duct is flexible.
  const unplaced = (portId: string, to: string | null): ImportPort => ({ id: portId, name: null, position: null, flow: null, connectedTo: to ? [to] : [] });
  const northBody = ductBody(MESH_Y);
  const northBounds = { min: north(ductBounds.min), max: north(ductBounds.max) };
  const meshDuct: ImportProduct = {
    ...base(G.meshDuct, "Round Duct:Taps", northBounds),
    predefinedType: "NOTDEFINED", typeName: "Round Duct:Taps",
    geometry: { extrusions: [northBody], bounds: northBounds, unread: null },
    ports: [unplaced(p(G.meshDuct, "1"), null), unplaced(p(G.meshDuct, "2"), p(G.meshFlex, "1"))],
  };
  const meshBounds = boundsOf(ifcMeshFlexLine(), DIAMETER / 2);
  const meshFlex: ImportProduct = {
    ...base(G.meshFlex, "Flex Duct Round:Flex - Round", meshBounds),
    predefinedType: "NOTDEFINED", typeName: "Flex Duct Round:Flex - Round", calledFlexible: true, statedDiameter: DIAMETER,
    geometry: { extrusions: [], bounds: meshBounds, meshes: [mitredTube(ifcMeshFlexLine(), DIAMETER)], unread: "a mesh" },
    ports: [unplaced(p(G.meshFlex, "1"), p(G.meshDuct, "2")), unplaced(p(G.meshFlex, "2"), "a terminal's connection point the file leaves unread")],
  };
  const products = [duct, flex, meshDuct, meshFlex];
  const system: ImportGroup = {
    sourceId: SYSTEM, entity: "IfcDistributionSystem", name: "Mechanical Supply Air 720", predefinedType: null, objectType: "Supply Air",
    memberIds: products.map((x) => x.sourceId), madeFrom: "the system name its pieces carry in their Revit property sets",
  };
  return { id: SOURCE_KEY, label: "M-720 flex duct (synthetic IFC)", disciplines: ["mechanical"], storeys: [{ sourceId: STOREY, name: "Level 1", elevationMm: 0 }], groups: [system], products, unreadable: [] };
}

/** The Showcase with both ducts and their flexes landed as the importer lands them. */
export function showcaseIfcFlex(model: ModelState): ModelState {
  const plan = planIfcImport(ifcFlexSource(), { model, referenceId: "showcase-ifc-flex", sourceKey: SOURCE_KEY });
  for (const elementId of [...IFC_FLEX_IDS, IFC_FLEX_SYSTEM_ID]) {
    if (!plan.records.some((r) => r.id === elementId)) throw new Error(`M-720: ${elementId} didn't convert (${JSON.stringify(plan.report.classes)})`);
  }
  const landed = landImport(model, plan.records);
  if (landed.dropped.length > 0 || landed.dependents.length > 0) throw new Error(`M-720: the import set records aside: ${JSON.stringify([...landed.dropped, ...landed.dependents])}`);
  return landed.model;
}

/** Sheet M-720: both pairs in plan, the first and in elevation, shown only here, and the note. */
export function showcaseIfcFlexSheet(model: ModelState): Command[] {
  const landed = IFC_FLEX_IDS.filter((elementId) => model.elements[elementId]);
  const at = (x: number, y: number) => ({ x: X0 + x, y: Y0 + y });
  return [
    { type: "create_group", groupId: GROUP, name: "M-720 Imported Flex Duct", description: "Two round supply ducts, each with the flex off its end, from a synthetic IFC file; shown only on M-720.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", groupId: GROUP, ids: landed },
    {
      type: "create_view", viewId: PLAN, name: "Imported flex duct: plan", viewType: "floor_plan",
      crop: { min: at(-500, -200), max: at(DUCT_LENGTH + 1800, MESH_Y + 800) },
      props: { level: "Level 1", scale: 25, discipline: "mechanical", groupDisplay: { [GROUP]: "show" } },
    },
    {
      type: "create_view", viewId: ELEVATION, name: "Imported flex duct: elevation", viewType: "elevation",
      crop: { min: { x: -500, y: 2200 }, max: { x: DUCT_LENGTH + 3100, y: 3400 } },
      props: { scale: 25, discipline: "mechanical", groupDisplay: { [GROUP]: "show" }, section: { start: at(-1000, -1500), end: at(DUCT_LENGTH + 2500, -1500), depthMm: 2400, direction: 1 } },
    },
    { type: "create_sheet", sheetId: SHEET, number: "M-720", name: "IMPORTED FLEX DUCT", discipline: "mechanical", group: "Coordination", sortOrder: 720, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: "note-m720-ifc-flex", ownerId: SHEET, at: { x: 19, y: 21 }, width: 290, textSize: 2.6,
      paragraphs: [
        { runs: [{ text: "FLEX DUCTS BACK FROM IFC AS EDITABLE FLEX RUNS (mm)", bold: true }] },
        { runs: [{ text: "South: the 8\" flex leaves the end of the 8\" round supply duct heading east and drops 500 into a diffuser neck 1200 on and 600 north. The IFC export writes it as a tube marked FLEXIBLESEGMENT, with its centreline beside the tube as its own Axis polyline." }] },
        { runs: [{ text: "The import rebuilds the flex from that axis only when the axis stays inside the tube, starts and ends on its two round connection points and both say the same size. An axis that leaves the tube or misses a connection point keeps the flex linked, with the reason. At the join to the duct, the flex's tangent there has to line up, not the chord between its ends." }] },
        { runs: [{ text: "North: the same pair as another tool writes it. Only the type's name says flex, and the file has no axis: the centreline is proven from the tube instead, every point of whose wall has to lie on one round tube between two flat ends. At each bend our outside is a little inside the file's mitred corner." }] },
        { runs: [{ text: "Run ifc-flex to read both with ifc.flex(ctx, id): its GlobalId, size, length along the curve, every point of its centreline and what each end joins." }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-m720-ifc-flex-plan", sheetId: SHEET, viewId: PLAN, center: { x: 172, y: 183 }, scale: 25, title: "none" },
    { type: "place_viewport", viewportId: "vp-m720-ifc-flex-elev", sheetId: SHEET, viewId: ELEVATION, center: { x: 160, y: 108 }, scale: 25, title: "none" },
  ];
}
