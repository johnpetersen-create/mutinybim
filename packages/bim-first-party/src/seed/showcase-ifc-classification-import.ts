// SPDX-License-Identifier: Apache-2.0
import {
  landImport,
  planIfcImport,
  resolveClassification,
  type Command,
  type ImportClassificationLeftOut,
  type ImportClassificationRef,
  type ImportPoint,
  type ImportProduct,
  type ModelState,
} from "@permitzip/bim-kernel";

/**
 * G-952 (#2145): classification codes read back from an IFC file. Two partitions come in through the importer as they
 * would from another tool's file, with the codes the file ties to them and to their type: MasterFormat 2018 on the
 * type, a different MasterFormat code of its own on the second wall, Uniformat II on both, and one code the file puts
 * in no list. Each wall stores its own codes, then its type's for every list it doesn't code itself, under a list
 * named from the file (`ifc:masterformat_2018`). The table lists what each wall stored, read from the model the way
 * `building.classification` reads it, and every code the import left in the linked file, with the reason its report
 * gives.
 */
const FT = 304.8;
const SHEET = "sheet-g952-ifc-classification-import";
const TABLE = "view-g952-ifc-classification-import";
export const IFC_CLASSIFICATION_IMPORT_SHOWCASE_SHEET = SHEET;
export const IFC_CLASSIFICATION_IMPORT_TABLE = TABLE;
/** The import's source key: each wall lands as `imp.<key>.<GlobalId>`. */
const SOURCE_KEY = "showcase-ifc-codes";
const G = { wall1: "0cOdEsWaLlOnE0dQX3x8v1", wall2: "0cOdEsWaLlTwO0dQX3x8v2", type: "0cOdEsPaRtItIoNtYpE0d3" } as const;
/** The two landed walls, by GlobalId. */
export const IFC_CLASSIFICATION_IMPORT_WALLS = { wall1: `imp.${SOURCE_KEY}.${G.wall1}`, wall2: `imp.${SOURCE_KEY}.${G.wall2}` } as const;
const STOREY = "0cOdEsStOrEyL1dQX3x8v1";

const MASTERFORMAT = "MasterFormat 2018";
const UNIFORMAT = "Uniformat II";
const code = (system: string | null, c: string): ImportClassificationRef => ({ system, code: c });
/** The codes the file ties to the type object, and to each wall. */
const TYPE_CODES = [code(MASTERFORMAT, "04 22 00")];
const OWN_CODES: Record<keyof typeof IFC_CLASSIFICATION_IMPORT_WALLS, readonly ImportClassificationRef[]> = {
  wall1: [code(UNIFORMAT, "C1010"), code(null, "FIELD-07")],
  wall2: [code(UNIFORMAT, "C1010"), code(MASTERFORMAT, "04 22 19")],
};

const pt = (x: number, y: number, z: number): ImportPoint => ({ x, y, z });

/** A partition as the IFC reader hands it to the importer: 12 ft long, 8 in. thick, of the CMU 200 type G-912 brings in (so no new wall type), 10 ft tall, west of the campus. */
function importedWall(key: keyof typeof IFC_CLASSIFICATION_IMPORT_WALLS, index: number): ImportProduct {
  // Well clear of the buildings, 80 m north of G-912's imported partition.
  const x0 = -200_000;
  const y0 = 330_000 + index * 3_000;
  const length = 12 * FT;
  const half = (8 * 25.4) / 2;
  const height = 10 * FT;
  const base = [pt(x0, y0 - half, 0), pt(x0 + length, y0 - half, 0), pt(x0 + length, y0 + half, 0), pt(x0, y0 + half, 0)];
  const bounds = { min: pt(x0, y0 - half, 0), max: pt(x0 + length, y0 + half, height) };
  return {
    sourceId: G[key],
    entity: "IfcWall",
    physical: true,
    predefinedType: "STANDARD",
    objectType: null,
    name: `Coded partition ${index + 1}`,
    longName: null,
    tag: `W-CODE-${index + 1}`,
    storeyId: STOREY,
    typeId: G.type,
    typeName: "CMU 200",
    hostId: null,
    groupIds: [],
    geometry: { extrusions: [{ base, along: pt(0, 0, height), rectangle: { x: length, y: 2 * half } }], bounds, unread: null },
    placement: { origin: pt(x0, y0, 0), xAxis: pt(1, 0, 0), zAxis: pt(0, 0, 1), bounds },
    properties: {},
    classifications: { own: OWN_CODES[key], type: TYPE_CODES },
    overall: { width: null, height: null },
    material: null,
    ports: [],
  };
}

export interface ShowcaseIfcClassificationImport {
  readonly model: ModelState;
  /** The codes the import left in the linked file, with the reasons its report gives. */
  readonly leftOut: readonly ImportClassificationLeftOut[];
}

/** The Showcase with the two coded partitions landed as the importer lands them. */
export function showcaseIfcClassificationImport(model: ModelState): ShowcaseIfcClassificationImport {
  const source = {
    id: "showcase-ifc-codes", label: "Coded partitions from another tool", disciplines: ["architecture"],
    storeys: [{ sourceId: STOREY, name: "Level 1", elevationMm: 0 }], groups: [], products: [importedWall("wall1", 0), importedWall("wall2", 1)], unreadable: [],
  };
  const plan = planIfcImport(source, { model, referenceId: "showcase-ifc-codes", sourceKey: SOURCE_KEY });
  for (const id of Object.values(IFC_CLASSIFICATION_IMPORT_WALLS)) {
    if (!plan.records.some((r) => r.id === id)) throw new Error(`showcase: the coded partition ${id} didn't convert (${JSON.stringify(plan.report.classes)})`);
  }
  const landed = landImport(model, plan.records);
  if (landed.dropped.length > 0) throw new Error(`showcase: the coded partitions didn't land (${JSON.stringify(landed.dropped)})`);
  return { model: landed.model, leftOut: plan.report.classification?.leftOutCodes ?? [] };
}

/** One row per code each wall stored (read from the model), then one per code left in the linked file. */
export function showcaseIfcClassificationImportRows(model: ModelState, leftOut: readonly ImportClassificationLeftOut[]): Array<Record<string, string>> {
  const tagOf = new Map<string, string>();
  const stored = Object.entries(IFC_CLASSIFICATION_IMPORT_WALLS).flatMap(([, id], i) => {
    const el = model.elements[id];
    if (!el) return [];
    const tag = `W-CODE-${i + 1}`;
    const fileId = id.slice(`imp.${SOURCE_KEY}.`.length);
    tagOf.set(fileId, tag);
    return resolveClassification(model.elements, el).map((c) => ({
      wall: tag,
      code: c.code,
      list: c.system,
      outcome: "Stored",
      why: c.system === "ifc:masterformat_2018" && c.code === TYPE_CODES[0]?.code ? "The file ties it to the wall's type; the wall has no MasterFormat code of its own" : "The file ties it to the wall",
    }));
  });
  const left = leftOut.map((c) => ({
    wall: tagOf.get(c.sourceId) ?? c.sourceId,
    code: c.code,
    list: c.list ?? "(no list)",
    outcome: "Left in the linked file",
    why: `${c.reason.charAt(0).toUpperCase()}${c.reason.slice(1)}`,
  }));
  return [...stored, ...left];
}

/** Sheet G-952: what the two partitions stored and what the import left in the file. */
export function showcaseIfcClassificationImportSheet(model: ModelState, leftOut: readonly ImportClassificationLeftOut[]): Command[] {
  const rows = showcaseIfcClassificationImportRows(model, leftOut);
  if (rows.length === 0) return [];
  const columns = [
    { key: "wall", label: "WALL" },
    { key: "code", label: "CODE" },
    { key: "list", label: "CODE LIST" },
    { key: "outcome", label: "ON IMPORT" },
    { key: "why", label: "WHY" },
  ];
  return [
    {
      type: "create_view", viewId: TABLE, name: "Classification codes from an IFC file", viewType: "schedule",
      props: {
        discipline: "general",
        scheduleV2: {
          name: "Classification codes from an IFC file",
          source: { kind: "static", columns: columns.map((c) => ({ ...c })), rows },
          columns: columns.map((c) => ({ id: c.key, kind: "field" as const, path: c.key, heading: c.label })),
          filters: [], sort: [], groups: [], grandTotals: false, itemize: true,
          presentation: { kind: "list" },
          display: { textSizeMm: 2.2, emptyText: "—" },
          footerNotes: [
            "Stored codes are read from the walls (building.classification in a script). Codes left out are the import report's, with its reasons.",
            "A list is stored under the name the file gives it: MasterFormat 2018 as ifc:masterformat_2018. A list id the file writes, or the name of a loaded list, is kept as that list.",
          ],
        },
      },
    },
    { type: "create_sheet", sheetId: SHEET, number: "G-952", name: "IFC CLASSIFICATION CODES", discipline: "general", group: "General", sortOrder: 952, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: "note-g952-ifc-classification-import", ownerId: SHEET, at: { x: 19, y: 21 }, width: 320, textSize: 2.5,
      paragraphs: [
        { runs: [{ text: "AN IFC IMPORT KEEPS THE CLASSIFICATION CODES THE FILE GIVES ITS ELEMENTS.", bold: true }] },
        { runs: [{ text: "Each converted element stores the codes the file ties to it, then its type's for every list it doesn't code itself, exactly as written. Nothing is guessed and no title is looked up. A code that can't be stored stays in the linked file, and the import report names it with the reason." }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-g952-ifc-classification-import", sheetId: SHEET, viewId: TABLE, center: { x: 210, y: 130 }, title: "none" },
  ];
}
