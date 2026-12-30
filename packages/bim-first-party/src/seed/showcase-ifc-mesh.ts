// SPDX-License-Identifier: Apache-2.0
import {
  landImport,
  meshFileBodies,
  meshFileBodyOf,
  meshFileInfoOf,
  planIfcImport,
  primitivePlanSymbol,
  type Command,
  type ImportPoint,
  type ImportProduct,
  type ModelState,
  type PartPrimitive,
  type PartTypeDefinition,
} from "@permitzip/bim-kernel";

/**
 * G-921: objects whose shape is a free-form mesh in their IFC file come in as native parts, each shape kept exactly
 * as a mesh file beside the model. Two planters (a tapered box, given as triangles) share one file; a faceted
 * boulder has its own. A roof plate, an IfcSlab whose hip and eave edges are cut on a slant so no slab or roof record
 * holds it, comes in the same way and is written back as an IfcSlab. They can be moved, copied, deleted and scheduled; their shape can't be edited. The sheet shows
 * them in plan and in section, drawn from their files, and a table read from the mesh file records (the same data
 * `ifc.mesh` gives a script).
 *
 * The files ship with the product, so this process's `meshFileBodies` shares them with every model. The dev server
 * serves them to the editor (`/api/local/mesh-files/<digest>`). A host that builds the Showcase without them draws nothing for these parts and
 * says their files aren't loaded.
 */
const SHEET = "sheet-g921-ifc-mesh";
const TABLE = "view-g921-ifc-mesh";
const PLAN = "view-g921-ifc-mesh-plan";
const SECTION = "view-g921-ifc-mesh-section";
/** The same four on a plan drawn for another discipline: the unidentified objects stay in ink, the slab turns grey. It marks structural parts only: the slab. */
const OTHER_PLAN = "view-g921-ifc-mesh-plumbing";
export const IFC_MESH_SHOWCASE_SHEET = SHEET;
const SOURCE_KEY = "showcase-mesh";
/** North of the G-912 partition and G-914's wall and slab, clear of the buildings and the site lighting grid. */
export const IFC_MESH_X0 = -200_000;
export const IFC_MESH_Y0 = 290_000;

/**
 * A native part beside the meshes: an L-shaped plate laid on a 25 degree slope, its outline pushed square to the slope
 * (an `oriented_extrusion`, as the importer makes a sloped plate). Its plan symbol, worked out when the type is made,
 * keeps the L's inside corner open; the hull of the two ends would fill it in.
 */
export const IFC_MESH_L_PLATE_ID = "g921-l-plate";
export const IFC_MESH_L_PLATE: PartPrimitive = {
  kind: "oriented_extrusion",
  profile: [[0, 0], [2400, 0], [2400, 900], [900, 900], [900, 2400], [0, 2400]],
  z: 0, height: 200, axis: [0, -0.4226, 0.9063], material: "concrete",
};
const L_PLATE_TYPE: PartTypeDefinition = {
  familyName: "Sloped plate", typeName: "L-shaped plate 2400 × 2400 on a 25° slope", category: "generic",
  typeParams: [], typeValues: {}, instanceParams: [], connectors: [], tagFields: ["mark"],
  geometry: [IFC_MESH_L_PLATE],
  symbol: [primitivePlanSymbol(IFC_MESH_L_PLATE)],
  source: { kind: "builtin", libraryVersion: "1" },
};
export const IFC_MESH_PART_IDS = ["imp.showcase-mesh.3mEsH0PlanterA00000001", "imp.showcase-mesh.3mEsH0PlanterB00000002", "imp.showcase-mesh.3mEsH0Boulder000000003", "imp.showcase-mesh.3mEsH0RoofPlate0000004"] as const;

type V = readonly [number, number, number];

/** Each triangle's corners in turn, as one flat list of x, y and z. */
function triangleCoordinates(corners: readonly V[], triangles: readonly (readonly number[])[]): number[] {
  return triangles.flatMap((t) => t.flatMap((i) => {
    const corner = corners[i];
    if (!corner) throw new Error(`showcase: G-921 has no mesh corner ${i}`);
    return [...corner];
  }));
}

/** A planter tapering from 900 mm square at its foot to 600 mm at its top, 700 mm tall: 8 corners, 12 triangles. */
function planter(): number[] {
  const c: V[] = [[-450, -450, 0], [450, -450, 0], [450, 450, 0], [-450, 450, 0], [-300, -300, 700], [300, -300, 700], [300, 300, 700], [-300, 300, 700]];
  const tris = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]];
  return triangleCoordinates(c, tris);
}

/** A faceted boulder: an octahedron stretched to 1200 × 800 × 600 mm, standing on its lower point lifted to the ground. */
function boulder(): number[] {
  const c: V[] = [[600, 0, 300], [0, 400, 300], [-600, 0, 300], [0, -400, 300], [0, 0, 600], [0, 0, 0]];
  const tris = [[0, 1, 4], [1, 2, 4], [2, 3, 4], [3, 0, 4], [1, 0, 5], [2, 1, 5], [3, 2, 5], [0, 3, 5]];
  return triangleCoordinates(c, tris);
}

/** A piece of roof plate 1890 × 1470 mm in plan, rising 1 in 1.4, 200 mm thick plumb: its hip edge and its eave cut on a slant. */
function roofPlate(): number[] {
  const c: V[] = [[-900, -700, 0], [900, -700, 0], [300, 700, 1000], [-900, 700, 1000], [-900, -770, 150], [990, -770, 150], [360, 700, 1200], [-900, 700, 1200]];
  const tris = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]];
  return tris.flatMap((t) => t.flatMap((i) => [...(c[i] ?? [])]));
}

const pt = (x: number, y: number, z: number): ImportPoint => ({ x, y, z });

function product(sourceId: string, name: string, tag: string, at: readonly [number, number], turnDeg: number, triangles: number[], as: Partial<ImportProduct> = {}): ImportProduct {
  const a = (turnDeg * Math.PI) / 180;
  const xs = triangles.filter((_, i) => i % 3 === 0), ys = triangles.filter((_, i) => i % 3 === 1), zs = triangles.filter((_, i) => i % 3 === 2);
  const local = { min: pt(Math.min(...xs), Math.min(...ys), Math.min(...zs)), max: pt(Math.max(...xs), Math.max(...ys), Math.max(...zs)) };
  const r = Math.hypot(Math.max(-local.min.x, local.max.x), Math.max(-local.min.y, local.max.y));
  const bounds = { min: pt(at[0] - r, at[1] - r, local.min.z), max: pt(at[0] + r, at[1] + r, local.max.z) };
  return {
    sourceId,
    entity: "IfcBuildingElementProxy",
    physical: true,
    predefinedType: null,
    objectType: null,
    name,
    longName: null,
    tag,
    storeyId: "showcase-mesh-level-1",
    typeId: null,
    typeName: null,
    hostId: null,
    groupIds: [],
    geometry: { extrusions: [], bounds, unread: "a mesh", mesh: { triangles } },
    placement: { origin: pt(at[0], at[1], 0), xAxis: pt(Math.cos(a), Math.sin(a), 0), zAxis: pt(0, 0, 1), bounds: local },
    properties: {},
    overall: { width: null, height: null },
    material: null,
    ports: [],
    ...as,
  };
}

/** The Showcase with the four objects landed as the importer lands them, their mesh files kept in this process. */
export function showcaseIfcMeshParts(model: ModelState): ModelState {
  const sourceIdOf = (partId: string) => partId.slice(`imp.${SOURCE_KEY}.`.length);
  const [planterA, planterB, boulderA, roofPlateA] = IFC_MESH_PART_IDS;
  const source = {
    id: "showcase-ifc-mesh", label: "Site objects from another tool", disciplines: ["architecture"],
    storeys: [{ sourceId: "showcase-mesh-level-1", name: "Level 1", elevationMm: 0 }], groups: [], unreadable: [],
    products: [
      product(sourceIdOf(planterA), "Planter", "PL-1", [IFC_MESH_X0, IFC_MESH_Y0], 0, planter()),
      product(sourceIdOf(planterB), "Planter", "PL-2", [IFC_MESH_X0 + 2500, IFC_MESH_Y0], 45, planter()),
      product(sourceIdOf(boulderA), "Faceted boulder", "BL-1", [IFC_MESH_X0 + 5000, IFC_MESH_Y0], 30, boulder()),
      product(sourceIdOf(roofPlateA), "Roof plate", "RP-1", [IFC_MESH_X0 + 7800, IFC_MESH_Y0], 90, roofPlate(), { entity: "IfcSlab", predefinedType: "ROOF", partExportClass: { occurrence: "ROOF", type: "ROOF" } }),
    ],
  };
  const plan = planIfcImport(source, { model, referenceId: "showcase-ifc-mesh", sourceKey: SOURCE_KEY, meshFiles: true });
  const missing = IFC_MESH_PART_IDS.filter((id) => !plan.records.some((r) => r.id === id));
  if (missing.length > 0) throw new Error(`showcase: the mesh objects didn't convert (${JSON.stringify(plan.report.classes)})`);
  for (const [digest, bytes] of plan.meshFiles ?? []) {
    const why = meshFileBodies.share(digest, bytes);
    if (why) throw new Error(`showcase: a mesh file couldn't be kept (${why})`);
  }
  const landed = landImport(model, plan.records);
  if (landed.dropped.length > 0) throw new Error(`showcase: the mesh objects didn't land (${JSON.stringify(landed.dropped)})`);
  return landed.model;
}

/** Sheet G-921: one row per imported mesh object, read from its type's mesh file record. */
export function showcaseIfcMeshSheet(model: ModelState): Command[] {
  const rows = IFC_MESH_PART_IDS.flatMap((id) => {
    const part = model.elements[id];
    const type = part?.kind === "part" ? model.elements[part.typeId] : undefined;
    const body = type?.kind === "part_type" ? meshFileBodyOf(type.definition) : null;
    const info = body ? meshFileInfoOf(model.elements[body.fileId]) : null;
    if (!part || part.kind !== "part" || !info) return [];
    return [{
      mark: part.mark ?? "",
      object: type?.kind === "part_type" ? type.definition.typeName : "",
      file: `${info.digest.slice(0, 19)}…`,
      triangles: String(info.triangles),
      volume: `${(info.volumeMm3 / 1e9).toFixed(3)} m³`,
      area: `${(info.areaMm2 / 1e6).toFixed(2)} m²`,
      size: `${info.bytes} bytes`,
    }];
  });
  if (rows.length === 0) return [];
  const levelId = (model.elements[IFC_MESH_PART_IDS[0]] as { levelId?: string } | undefined)?.levelId;
  const columns = [
    { key: "mark", label: "MARK" },
    { key: "object", label: "OBJECT" },
    { key: "file", label: "MESH FILE" },
    { key: "triangles", label: "TRIANGLES" },
    { key: "volume", label: "VOLUME" },
    { key: "area", label: "SURFACE" },
    { key: "size", label: "FILE SIZE" },
  ];
  return [
    {
      type: "create_view", viewId: TABLE, name: "Imported meshes", viewType: "schedule",
      props: {
        discipline: "architecture",
        scheduleV2: {
          name: "Imported meshes",
          source: { kind: "static", columns: columns.map((col) => ({ ...col })), rows },
          columns: columns.map((col) => ({ id: col.key, kind: "field" as const, path: col.key, heading: col.label })),
          filters: [], sort: [], groups: [], grandTotals: false, itemize: true,
          presentation: { kind: "list" },
          display: { textSizeMm: 2.2, emptyText: "—" },
          footerNotes: ["Read from the mesh file records (ifc.mesh in a script). Volume and surface are measured from the mesh.", "PL-1 and PL-2 share one file: one shape, two places."],
        },
      },
    },
    // West of the planters and the section's start: the L in plan, its inside corner open.
    ...(levelId ? [{ type: "place_part", partId: IFC_MESH_L_PLATE_ID, typeId: "g921-l-plate-type", partType: L_PLATE_TYPE, levelId, position: { x: IFC_MESH_X0 - 4900, y: IFC_MESH_Y0 - 1100 }, mark: "SP-1" } as Command] : []),
    // The four objects in plan and in a section through them, drawn from their mesh files.
    {
      type: "create_view", viewId: PLAN, name: "Imported meshes plan", viewType: "floor_plan",
      crop: { min: { x: IFC_MESH_X0 - 5000, y: IFC_MESH_Y0 - 1500 }, max: { x: IFC_MESH_X0 + 9200, y: IFC_MESH_Y0 + 1500 } },
      props: { level: "Level 1", scale: 64, discipline: "architecture" },
    },
    {
      type: "create_view", viewId: SECTION, name: "Section through the imported meshes", viewType: "section",
      crop: { min: { x: 0, y: -200 }, max: { x: 11900, y: 1500 } },
      props: {
        // 3/16" = 1'-0": the section runs past the roof plate so its level mark is clear of it, and still fits the sheet.
        scale: 64, discipline: "architecture",
        // West to east through the middle of all four, looking north.
        section: { start: { x: IFC_MESH_X0 - 1000, y: IFC_MESH_Y0 }, end: { x: IFC_MESH_X0 + 10900, y: IFC_MESH_Y0 }, depthMm: 1500, direction: 1, referencingViewId: PLAN },
      },
    },
    {
      type: "create_view", viewId: OTHER_PLAN, name: "Imported meshes, plumbing plan", viewType: "floor_plan",
      crop: { min: { x: IFC_MESH_X0 - 1000, y: IFC_MESH_Y0 - 1500 }, max: { x: IFC_MESH_X0 + 8700, y: IFC_MESH_Y0 + 1500 } },
      props: { level: "Level 1", scale: 96, discipline: "plumbing", partMarkFilter: { disciplines: ["structure"] } },
    },
    { type: "create_sheet", sheetId: SHEET, number: "G-921", name: "IMPORTED MESHES", discipline: "general", group: "General", sortOrder: 921, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: "note-g921-ifc-mesh", ownerId: SHEET, at: { x: 19, y: 21 }, width: 320, textSize: 2.5,
      paragraphs: [
        { runs: [{ text: "OBJECTS SHAPED BY A MESH IN THEIR IFC FILE: NATIVE PARTS, EACH SHAPE KEPT EXACTLY AS A MESH FILE.", bold: true }] },
        { runs: [{ text: "They move, copy, delete and schedule like any part; their shape can't be edited. The file is named by its content and kept beside the model, never inside it. An IFC export writes the same triangles back. RP-1 is an IFC slab with slanted edges, which no slab or roof here holds: it is a generic model here, and an IFC slab again on export." }] },
        { runs: [{ text: "SP-1 is an L-shaped plate on a slope: its plan keeps the L's inside corner open." }] },
        { runs: [{ text: "The file calls PL-1, PL-2 and BL-1 only objects, so every discipline's plan prints them dark. RP-1 is a slab: dark on architectural and structural plans, grey on the plumbing plan, which marks only structural parts: RP-1 has its mark, the other three don't." }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-g921-ifc-mesh", sheetId: SHEET, viewId: TABLE, center: { x: 108, y: 130 }, title: "none" },
    // Its crop reaches 4 m further west, for SP-1 clear of the section mark: moved west by half of that on paper, its east edge stays where it was.
    { type: "place_viewport", viewportId: "vp-g921-plan", sheetId: SHEET, viewId: PLAN, center: { x: 208.8, y: 185 } },
    { type: "place_viewport", viewportId: "vp-g921-section", sheetId: SHEET, viewId: SECTION, center: { x: 240, y: 75 } },
    { type: "place_viewport", viewportId: "vp-g921-plumbing", sheetId: SHEET, viewId: OTHER_PLAN, center: { x: 262, y: 130 } },
  ];
}
