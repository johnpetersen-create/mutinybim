// SPDX-License-Identifier: Apache-2.0
import { classificationTable, readCode, resolveClassification, type BimElement, type Command, type ModelState } from "@permitzip/bim-kernel";
import { RECORDED_IFC_CLASSIFICATION_COUNTS } from "./showcase-ifc-classification.recorded";

/**
 * G-933 (#2145): the classification codes the Showcase stores, and what an IFC export writes for them. The data hall
 * codes its equipment in `firm:csi_2018` and `firm:uniformat_ii` (the firm's own lists: nothing is bundled, so the
 * file names each list by its stored id and gives no titles). The table is read from the model the way
 * `building.classification` reads it; the counts are what an IFC export of the Showcase reported, recorded by
 * packages/bim-ifc/__tests__/classification-codes-showcase.test.ts so the seed never runs the writer.
 */
const SHEET = "sheet-g933-ifc-classification";
const TABLE = "view-g933-ifc-classification";
export const IFC_CLASSIFICATION_SHOWCASE_SHEET = SHEET;
export const IFC_CLASSIFICATION_TABLE = TABLE;
/** The coded elements the table shows: the water heater, the backflow preventer, the rooftop unit and the exhaust fan. */
export const IFC_CLASSIFICATION_ELEMENTS = ["wh-1", "rpz-1", "rtu-1", "ef-1"] as const;

function labelOf(el: BimElement): string {
  for (const key of ["mark", "tag", "name", "label", "typeName"]) {
    const v: unknown = Reflect.get(el, key);
    if (typeof v === "string" && v.trim() !== "") return `${v.trim()} (${el.id})`;
  }
  return el.id;
}

/** One row per code on each shown element, read from the model. */
export function showcaseIfcClassificationRows(model: ModelState): Array<Record<string, string>> {
  const table = classificationTable();
  return IFC_CLASSIFICATION_ELEMENTS.flatMap((id) => {
    const el = model.elements[id];
    if (!el) return [];
    return resolveClassification(model.elements, el).map((c) => {
      const read = readCode(c.system, c.code);
      const version = table.byId.get(c.system)?.version ?? null;
      return {
        element: labelOf(el),
        list: read.systemLabel,
        code: c.code,
        from: c.from === "instance" ? "Its own" : "Its type",
        ifc: `IfcClassificationReference "${c.code}"${read.label ? ` "${read.label}"` : ""} in IfcClassification "${read.systemLabel}"${version ? ` edition ${version}` : ""}, on the ${c.from === "instance" ? "element" : "type object"}`,
      };
    });
  });
}

/** Sheet G-933: the codes on four data hall elements and what an IFC export of the Showcase wrote. */
export function showcaseIfcClassificationSheet(model: ModelState): Command[] {
  const rows = showcaseIfcClassificationRows(model);
  if (rows.length === 0) return [];
  const counts = RECORDED_IFC_CLASSIFICATION_COUNTS;
  const columns = [
    { key: "element", label: "ELEMENT" },
    { key: "list", label: "CODE LIST" },
    { key: "code", label: "CODE" },
    { key: "from", label: "WHOSE CODE" },
    { key: "ifc", label: "IN THE IFC FILE" },
  ];
  return [
    {
      type: "create_view", viewId: TABLE, name: "Classification codes in an IFC export", viewType: "schedule",
      props: {
        discipline: "general",
        scheduleV2: {
          name: "Classification codes in an IFC export",
          source: { kind: "static", columns: columns.map((c) => ({ ...c })), rows },
          columns: columns.map((c) => ({ id: c.key, kind: "field" as const, path: c.key, heading: c.label })),
          filters: [], sort: [], groups: [], grandTotals: false, itemize: true,
          presentation: { kind: "list" },
          display: { textSizeMm: 2.2, emptyText: "—" },
          footerNotes: ["Read from the model (building.classification in a script). An element's own code wins over its type's in the same list."],
        },
      },
    },
    { type: "create_sheet", sheetId: SHEET, number: "G-933", name: "CLASSIFICATION CODES IN IFC", discipline: "general", group: "General", sortOrder: 933, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: "note-g933-ifc-classification", ownerId: SHEET, at: { x: 19, y: 21 }, width: 320, textSize: 2.5,
      paragraphs: [
        { runs: [{ text: "AN IFC EXPORT WRITES THE CLASSIFICATION CODES YOU STORED, SO ANOTHER TOOL CAN GROUP BY THEM.", bold: true }] },
        { runs: [{ text: "One IfcClassification per code list, one IfcClassificationReference per code, tied to each element with IfcRelAssociatesClassification. A type's code goes on its type object and an element's own code on the element. Only stored codes are written. A code's title is written only when a loaded list holds it. A list's licence note stays in MutinyBIM." }] },
        { runs: [{ text: `AN IFC EXPORT OF THIS SHOWCASE WROTE ${counts.classificationSystems} CODE LISTS, ${counts.classificationReferences} CODES AND TIED THEM TO ${counts.classifiedObjects} OBJECTS.` }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-g933-ifc-classification", sheetId: SHEET, viewId: TABLE, center: { x: 210, y: 130 }, title: "none" },
  ];
}
