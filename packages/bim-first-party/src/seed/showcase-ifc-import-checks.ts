// SPDX-License-Identifier: Apache-2.0
import { activeServiceRegistry, importObjectCheckRows, landImport, lengthText, levelFloorPlans, modelLevels, planIfcImport, type Command, type ImportExtrusion, type ImportFieldValue, type ImportGroup, type ImportPoint, type ImportProduct, type ImportSource, type ModelState } from "@permitzip/bim-kernel";

/**
 * G-934 (#2339): the import report's object checks. Six objects come in through the kernel's own import path
 * (`planIfcImport` → `landImport`), as the IFC reader hands them over with its object receipt on, and the sheet lists
 * what the receipt compares for each: its IFC class, its storey, its distribution system (a duct), and a plain flat
 * slab's bottom and thickness. Each check is Preserved, Changed, Unread or Not carried.
 *
 * - W-CHK-1, a wall in one explicit storey: the class is Preserved. Its storey is Not carried: the file's "Level 1"
 *   lands on the Showcase's own Level 1, matched by name and height, which carries no storey GlobalId.
 * - W-CHK-3, a hollow wall read only to its outside size, stays linked. Its reason comes from the same import receipt.
 * - W-CHK-2, an IFC2X3 IfcWallStandardCase the file puts in two storeys: its class is Changed (a wall here is
 *   registered to IfcWall, which an export writes) and its storey stays Unread.
 * - F-CHK-1, a 200 slab with its top on Level 1: bottom and thickness Preserved.
 * - F-CHK-2, a slab sunk 300 below Level 1: it keeps that offset, so its bottom and thickness are Preserved.
 * - D-CHK-1, a duct in one supply system: its system is Preserved.
 * - P-CHK-1, a copper pipe in "Domestic Hot Water Return": its system is Preserved, and it comes in as a hot water return.
 *   The name also says "Domestic hot water"; the service whose label says that and more wins.
 *
 * The plan beside the checks is the floor plan the import makes for the file's own floor (`levelFloorPlans`): asked of the six
 * objects alone, because the Showcase's Level 1 has a floor plan and so gets no second one.
 *
 * Synthetic, in its own hidden group, west of the campus and clear of every other sheet's demo.
 */
const SHEET = "sheet-g934-ifc-import-checks";
const TABLE = "view-g934-ifc-import-checks";
const PLAN = "view-g934-ifc-import-checks-plan";
const GROUP = "group-g934-ifc-import-checks";
export const IFC_IMPORT_CHECKS_SHOWCASE_SHEET = SHEET;
export const IFC_IMPORT_CHECKS_SHOWCASE_GROUP = GROUP;
/** The import's source key: each record lands as `imp.<key>.<GlobalId>`. */
const SOURCE_KEY = "showcase-ifc-checks";
/** The file's storeys and system, by GlobalId. */
export const IFC_IMPORT_CHECKS_STOREY = "0cHeCkStOrEyL1dQX3x8v1";
const STOREY_2 = "0cHeCkStOrEyL2dQX3x8v2";
export const IFC_IMPORT_CHECKS_SYSTEM = "0cHeCkSuPpLyAiRdQX3x81";
const RETURN_SYSTEM = "0cHeCkHoTrEtUrNdQX3x82";

const G = {
  wall: "0cHeCkWaLlOnE0dQX3x8v1",
  wallTwice: "0cHeCkWaLlTwIcE0dQX3x2",
  floor: "0cHeCkFlOoRsLaB0dQX3x3",
  sunken: "0cHeCkSuNkEnSlAb0dQX34",
  duct: "0cHeCkDuCtSuPpLy0dQX35",
  pipe: "0cHeCkPiPeReTuRn0dQX36",
} as const;
const id = (g: string) => `imp.${SOURCE_KEY}.${g}`;
/** The six landed objects, by name on the sheet. */
export const IFC_IMPORT_CHECKS_IDS = { wall: id(G.wall), wallTwice: id(G.wallTwice), floor: id(G.floor), sunken: id(G.sunken), duct: id(G.duct), pipe: id(G.pipe) } as const;
/** The supply system the duct lands in: kept off the Showcase's air schematics, as other demo systems are. */
export const IFC_IMPORT_CHECKS_SYSTEM_ID = id(IFC_IMPORT_CHECKS_SYSTEM);
/** The hot water return the pipe lands in: kept off the building's plumbing diagrams. */
export const IFC_IMPORT_CHECKS_RETURN_SYSTEM_ID = id(RETURN_SYSTEM);

/** Where it all is: 80 m north of G-916's rooms (clear of their 30 m margin), well west of the campus. */
export const IFC_IMPORT_CHECKS_ORIGIN = { x: -300_000, y: 400_000 } as const;
const X0 = IFC_IMPORT_CHECKS_ORIGIN.x;
const Y0 = IFC_IMPORT_CHECKS_ORIGIN.y;
// 203 (8"), the same thickness as the plain walls on campus. The study group stays out of campus quantities.
const THICK = 203;

const pt = (x: number, y: number, z: number): ImportPoint => ({ x: X0 + x, y: Y0 + y, z });

function boundsOf(points: readonly ImportPoint[]) {
  const min = { x: Math.min(...points.map((p) => p.x)), y: Math.min(...points.map((p) => p.y)), z: Math.min(...points.map((p) => p.z)) };
  const max = { x: Math.max(...points.map((p) => p.x)), y: Math.max(...points.map((p) => p.y)), z: Math.max(...points.map((p) => p.z)) };
  return { min, max };
}

/** An upright box over the plan rectangle `x0..x1` by `y0..y1` (local mm), from `z0` up to `z1`. */
function upright(x0: number, y0: number, x1: number, y1: number, z0: number, z1: number): ImportExtrusion {
  return { base: [pt(x0, y0, z0), pt(x1, y0, z0), pt(x1, y1, z0), pt(x0, y1, z0)], along: { x: 0, y: 0, z: z1 - z0 } };
}

/** A round pipe 6 m along x at `y`, `z`: one circle pushed along its line. */
function roundPipe(y: number, z: number, radius: number): ImportExtrusion {
  const base = Array.from({ length: 12 }, (_, i) => pt(0, y + radius * Math.cos((i * Math.PI) / 6), z + radius * Math.sin((i * Math.PI) / 6)));
  return { base, along: { x: 6000, y: 0, z: 0 }, circle: { centre: pt(0, y, z), radius } };
}

type Extra = Partial<Pick<ImportProduct, "verifiedStoreyId" | "verifiedSystemId" | "measuredSlabBody" | "groupIds" | "typeName" | "generalEntities" | "material">>;

function product(globalId: string, entity: string, name: string, predefinedType: string | null, body: ImportExtrusion, extra: Extra = {}): ImportProduct {
  const points = body.base.flatMap((p) => [p, { x: p.x + body.along.x, y: p.y + body.along.y, z: p.z + body.along.z }]);
  const bounds = boundsOf(points);
  const [origin] = body.base;
  if (!origin) throw new Error(`G-934: ${name} needs a body`);
  return {
    sourceId: globalId, entity, physical: true, predefinedType, objectType: null, name, longName: null, tag: name,
    storeyId: IFC_IMPORT_CHECKS_STOREY, typeId: null, typeName: null, hostId: null, groupIds: [],
    geometry: { extrusions: [body], bounds, unread: null },
    placement: { origin, xAxis: { x: 1, y: 0, z: 0 }, zAxis: { x: 0, y: 0, z: 1 }, bounds },
    properties: {}, overall: { width: null, height: null }, material: null, ports: [],
    ...extra,
  };
}

/** Six converted objects and one retained link as the IFC reader hands them over with its object receipt on (`collectObjectEvidence`). */
export function ifcImportChecksSource(): ImportSource {
  const products = [
    // Contained in Level 1 by one relationship: the reader states that storey.
    product(G.wall, "IfcWall", "W-CHK-1", "STANDARD", upright(0, -THICK / 2, 6000, THICK / 2, 0, 2800), { verifiedStoreyId: IFC_IMPORT_CHECKS_STOREY, typeName: "Wall" }),
    // An IFC2X3 IfcWallStandardCase, contained in Level 1 and in Level 2: two containments, so the reader states no storey.
    product(G.wallTwice, "IfcWallStandardCase", "W-CHK-2", "STANDARD", upright(0, 1500 - THICK / 2, 6000, 1500 + THICK / 2, 0, 2800), { typeName: "Wall", generalEntities: ["IfcWall"] }),
    // Same size as the first wall. The IFC reader recovered only the profile bounds.
    product("0cHeCkWaLlBoUnD0dQX3x7", "IfcWall", "W-CHK-3", "STANDARD",
      { ...upright(0, -1500 - THICK / 2, 6000, -1500 + THICK / 2, 0, 2800), outerBound: true }, { verifiedStoreyId: IFC_IMPORT_CHECKS_STOREY, typeName: "Wall" }),
    // 200 thick, its top on Level 1.
    product(G.floor, "IfcSlab", "F-CHK-1", "FLOOR", upright(0, 3000, 4000, 6000, -200, 0), { verifiedStoreyId: IFC_IMPORT_CHECKS_STOREY, measuredSlabBody: true }),
    // 200 thick, its top 300 below Level 1.
    product(G.sunken, "IfcSlab", "F-CHK-2", "FLOOR", upright(4500, 3000, 6500, 5000, -500, -300), { verifiedStoreyId: IFC_IMPORT_CHECKS_STOREY, measuredSlabBody: true }),
    // A 400 x 300 supply duct along x, 2.8 m up, assigned to one system.
    product(G.duct, "IfcDuctSegment", "D-CHK-1", "RIGIDSEGMENT",
      { base: [pt(0, 7800, 2650), pt(0, 8200, 2650), pt(0, 8200, 2950), pt(0, 7800, 2950)], along: { x: 6000, y: 0, z: 0 }, rectangle: { x: 300, y: 400 } },
      { verifiedStoreyId: IFC_IMPORT_CHECKS_STOREY, verifiedSystemId: IFC_IMPORT_CHECKS_SYSTEM, groupIds: [IFC_IMPORT_CHECKS_SYSTEM] }),
    // A 1 in type L copper pipe along x, 28.575 across, 2.8 m up, assigned to one system.
    product(G.pipe, "IfcPipeSegment", "P-CHK-1", "RIGIDSEGMENT", roundPipe(-3200, 2800, 28.575 / 2),
      { verifiedStoreyId: IFC_IMPORT_CHECKS_STOREY, verifiedSystemId: RETURN_SYSTEM, groupIds: [RETURN_SYSTEM], material: "Copper" }),
  ];
  const returns: ImportGroup = { sourceId: RETURN_SYSTEM, entity: "IfcDistributionSystem", name: "Domestic Hot Water Return", predefinedType: "NOTDEFINED", objectType: null, memberIds: [G.pipe] };
  const system: ImportGroup = { sourceId: IFC_IMPORT_CHECKS_SYSTEM, entity: "IfcDistributionSystem", name: "Check Supply Air", predefinedType: "AIRCONDITIONING", objectType: null, memberIds: [G.duct] };
  return {
    id: SOURCE_KEY, label: "G-934 import checks (synthetic IFC)", disciplines: ["architecture", "mechanical"],
    storeys: [{ sourceId: IFC_IMPORT_CHECKS_STOREY, name: "Level 1", elevationMm: 0 }, { sourceId: STOREY_2, name: "Level 2", elevationMm: 3500 }],
    groups: [system, returns], products, unreadable: [],
    // The reader's object receipt: on, with nothing unreadable.
    unreadableObjects: [],
  };
}

/** One row of G-934's table: one check of one object. */
export interface IfcImportCheckRow {
  readonly object: string;
  readonly entity: string;
  readonly check: string;
  readonly file: string;
  readonly landed: string;
  readonly result: string;
}

const RESULT = { preserved: "Preserved", changed: "Changed", unread: "Unread", "not-carried": "Not carried" } as const;

function shown(value: ImportFieldValue | null, missing: string): string {
  if (value === null) return missing;
  if (value.kind === "length") return lengthText(value.value, "metric");
  return String(value.value);
}

/** The Showcase with the six objects landed, and the receipt's object checks for them. */
export function showcaseIfcImportChecks(model: ModelState): { readonly model: ModelState; readonly rows: readonly IfcImportCheckRow[]; readonly linkedReason: string } {
  const plan = planIfcImport(ifcImportChecksSource(), { model, referenceId: "showcase-ifc-checks", sourceKey: SOURCE_KEY });
  for (const elementId of [...Object.values(IFC_IMPORT_CHECKS_IDS), IFC_IMPORT_CHECKS_SYSTEM_ID, IFC_IMPORT_CHECKS_RETURN_SYSTEM_ID]) {
    if (!plan.records.some((r) => r.id === elementId)) throw new Error(`G-934: ${elementId} didn't convert (${JSON.stringify(plan.report.classes)})`);
  }
  const landed = landImport(model, plan.records);
  if (landed.dropped.length > 0 || landed.dependents.length > 0) throw new Error(`G-934: the import set records aside: ${JSON.stringify([...landed.dropped, ...landed.dependents])}`);
  const order = Object.values(G) as string[];
  const rows = importObjectCheckRows(plan, landed.model)
    .sort((a, b) => order.indexOf(a.sourceId) - order.indexOf(b.sourceId))
    .flatMap((row) => (row.objectChecks ?? []).map((check) => ({
      object: row.name ?? row.sourceId,
      entity: row.entity,
      check: check.label,
      file: shown(check.sourceValue, "Not stated"),
      landed: shown(check.branchValue, "None"),
      result: RESULT[check.outcome],
    })));
  if (rows.length === 0) throw new Error("G-934: the receipt made no object checks");
  const linkedWall = plan.report.classes.find((line) => line.classId === "arch.wall")?.linked[0];
  if (plan.report.stayLinked !== 1 || linkedWall?.count !== 1) throw new Error("G-934: W-CHK-3 should stay linked");
  return { model: landed.model, rows, linkedReason: linkedWall.reason };
}

/** The `create_view` the import makes for the file's floor, asked of the six objects and the levels alone. */
export function ifcImportFloorPlan(model: ModelState): Extract<Command, { type: "create_view" }> {
  const ids = Object.values(IFC_IMPORT_CHECKS_IDS);
  const elements = Object.fromEntries([...modelLevels(model).map((l) => l.id), ...ids].flatMap((elementId) => {
    const el = model.elements[elementId];
    return el ? [[elementId, el] as const] : [];
  }));
  const [plan] = levelFloorPlans({ ...model, elements, connections: [] }, { elementIds: ids }).commands;
  if (!plan) throw new Error("G-934: the import made no floor plan of its floor");
  return plan;
}

/** What a system of the file came in as, in the service's own words. */
function cameInAs(model: ModelState, systemId: string): string {
  const system = model.elements[systemId];
  if (system?.kind !== "mep_system") throw new Error(`G-934: ${systemId} is no system`);
  return `"${system.name}" came in as: ${activeServiceRegistry().byId.get(system.systemKind)?.label ?? system.systemKind}.`;
}

/** Sheet G-934: the receipt's object checks for the six objects, a plan of them, and what the checks prove. */
export function showcaseIfcImportChecksSheet(model: ModelState, rows: readonly IfcImportCheckRow[], linkedReason: string): Command[] {
  const landed = Object.values(IFC_IMPORT_CHECKS_IDS).filter((elementId) => model.elements[elementId]);
  const columns = [
    { key: "object", label: "OBJECT" },
    { key: "entity", label: "IFC ENTITY" },
    { key: "check", label: "CHECK" },
    { key: "file", label: "THE FILE SAYS" },
    { key: "landed", label: "LANDED" },
    { key: "result", label: "RESULT" },
  ];
  const floorPlan = ifcImportFloorPlan(model);
  return [
    { type: "create_group", groupId: GROUP, name: "G-934 IFC Import Checks", description: "Two walls, two slabs, a duct and a pipe from a synthetic IFC file; shown only on G-934.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", groupId: GROUP, ids: landed },
    {
      type: "create_view", viewId: TABLE, name: "IFC import report: object checks", viewType: "schedule",
      props: {
        discipline: "general",
        scheduleV2: {
          name: "IFC import report: object checks",
          source: { kind: "static", columns: columns.map((c) => ({ ...c })), rows: rows.map((r) => ({ ...r })) },
          columns: columns.map((c) => ({ id: c.key, kind: "field" as const, path: c.key, heading: c.label })),
          filters: [], sort: [], groups: [], grandTotals: false, itemize: true,
          presentation: { kind: "list" },
          display: { textSizeMm: 2, emptyText: "—" },
          footerNotes: ["Read from the import receipt's object checks; ifc.importChecks in a script makes the same comparison for one record."],
        },
      },
    },
    // What the import makes, under this sheet's own id and name, plus the group these objects hide in elsewhere.
    { ...floorPlan, viewId: PLAN, name: "IFC import checks: plan", props: { ...floorPlan.props, groupDisplay: { [GROUP]: "show" } } },
    { type: "create_sheet", sheetId: SHEET, number: "G-934", name: "IFC IMPORT CHECKS", discipline: "general", group: "Coordination", sortOrder: 934, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: "note-g934-ifc-import-checks", ownerId: SHEET, at: { x: 19, y: 21 }, width: 290, textSize: 2.5,
      paragraphs: [
        { runs: [{ text: "DID EACH OBJECT KEEP ITS IFC CLASS, STOREY AND SYSTEM ON IMPORT?", bold: true }] },
        { runs: [{ text: "The table compares six imported objects with their source. It also checks the bottom and thickness of plain flat slabs." }] },
        { runs: [{ text: `W-CHK-3 stays linked because ${linkedReason}. Making it solid would overstate the material.` }] },
        { runs: [{ text: "Preserved: kept. Changed: another value. Unread: the file doesn't say it unambiguously (two storeys, two systems, a sloped or cut slab), so nothing is guessed from height or name. Not carried: a level matched to the storey only by name and height carries no storey GlobalId." }] },
        { runs: [{ text: `Where a system's name says two services, the one whose label says the other's and more wins. ${cameInAs(model, IFC_IMPORT_CHECKS_RETURN_SYSTEM_ID)}` }] },
        { runs: [{ text: "The receipt samples up to 60 objects per outcome. It is not a whole-file fidelity check. Run ifc-import-checks to make the same comparison with ifc.importChecks(ctx, id, file)." }] },
        { runs: [{ text: "The plan is the one the import makes for the file's Level 1: every trade, with 3 m clear round the work. A floor that already has a floor plan gets no second one; documents.floorPlans(ctx) does the same in a script." }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-g934-ifc-import-checks", sheetId: SHEET, viewId: TABLE, center: { x: 134, y: 168 }, title: "none" },
    { type: "place_viewport", viewportId: "vp-g934-ifc-import-checks-plan", sheetId: SHEET, viewId: PLAN, center: { x: 286, y: 152 }, scale: 200, title: "none" },
  ];
}
