// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";
import { RECORDED_IDS_CHECKS } from "./showcase-ids-check.recorded";

/**
 * G-944 (#2146): the Showcase's IFC export checked against buildingSMART IDS 1.0 documents, as a read-only
 * script checks them with `ifc.checkIds(ctx, idsXml)`. The read runs the IFC writer, reads the file back and checks
 * property, partOf, material, classification, and XSD pattern restriction facets, while refusing an unsupported XSD
 * facet (`fractionDigits`) as NOT CHECKED rather than silently passing.
 *
 * The rows come from that read on the Showcase, recorded in `showcase-ids-check.recorded.ts` by
 * `ifc-check-ids.test.ts` (bim-script). That test runs the read again and fails when its answer differs from the
 * recording. The seed never runs the writer.
 */
const SHEET = "sheet-g944-ids-check";
const TABLE = "view-g944-ids-check";
export const IDS_CHECK_SHOWCASE_SHEET = SHEET;
export const IDS_CHECK_SHOWCASE_TABLE = TABLE;

/** One IDS 1.0 document with one door specification and the requirement given. */
function doorIds(name: string, requirement: string): string {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<ids xmlns="http://standards.buildingsmart.org/IDS">',
    `  <info><title>${name}</title></info>`,
    "  <specifications>",
    `    <specification name="${name}" ifcVersion="IFC4X3_ADD2">`,
    '      <applicability minOccurs="1" maxOccurs="unbounded">',
    "        <entity><name><simpleValue>IFCDOOR</simpleValue></name></entity>",
    "      </applicability>",
    `      <requirements>${requirement}</requirements>`,
    "    </specification>",
    "  </specifications>",
    "</ids>",
    "",
  ].join("\n");
}

const property = (set: string, name: string, value: string) =>
  `<property dataType="IFCLABEL"><propertySet><simpleValue>${set}</simpleValue></propertySet><baseName><simpleValue>${name}</simpleValue></baseName><value><simpleValue>${value}</simpleValue></value></property>`;

/** The IDS documents the sheet checks, in its order, with the requirement as the table says it. */
export const SHOWCASE_IDS_CHECKS: readonly { readonly name: string; readonly requirement: string; readonly ids: string }[] = [
  {
    name: "Every door records which way it opens",
    requirement: "MutinyBIM_Placement.OpensToward = +Y (IFCLABEL)",
    ids: doorIds("Every door records which way it opens", property("MutinyBIM_Placement", "OpensToward", "+Y")),
  },
  {
    name: "Every door is existing work",
    requirement: "MutinyBIM_Organization.Status = EXISTING (IFCLABEL)",
    ids: doorIds("Every door is existing work", property("MutinyBIM_Organization", "Status", "EXISTING")),
  },
  {
    name: "Every door sits in a storey",
    requirement: "In IFCBUILDINGSTOREY (partOf)",
    ids: doorIds("Every door sits in a storey", '<partOf relation="IFCRELCONTAINEDINSPATIALSTRUCTURE"><entity><name><simpleValue>IFCBUILDINGSTOREY</simpleValue></name></entity></partOf>'),
  },
  {
    name: "Every door carries a material",
    requirement: "Any assigned IFC material",
    ids: doorIds("Every door carries a material", "<material/>"),
  },
  {
    name: "Every door is classified",
    requirement: "A classification in Uniclass 2015",
    ids: doorIds("Every door is classified", "<classification><system><simpleValue>Uniclass 2015</simpleValue></system></classification>"),
  },
  {
    name: "Every door name matches a pattern",
    requirement: 'Name matches xs:pattern "D-[0-9]+"',
    ids: doorIds("Every door name matches a pattern", '<attribute><name><simpleValue>Name</simpleValue></name><value><xs:restriction xmlns:xs="http://www.w3.org/2001/XMLSchema" base="xs:string"><xs:pattern value="D-[0-9]+"/></xs:restriction></value></attribute>'),
  },
  {
    name: "Unsupported XSD fractionDigits facet",
    requirement: 'Name matches xs:fractionDigits "2" (unsupported)',
    ids: doorIds("Unsupported XSD fractionDigits facet", '<attribute><name><simpleValue>Name</simpleValue></name><value><xs:restriction xmlns:xs="http://www.w3.org/2001/XMLSchema" base="xs:decimal"><xs:fractionDigits value="2"/></xs:restriction></value></attribute>'),
  },
];

/** One row of the sheet's table, as the recorded read gives it. */
export type IdsCheckRow = {
  readonly ids: string;
  readonly requirement: string;
  readonly status: string;
  readonly doors: string;
  readonly result: string;
};

/** The sheet's rows, one per recorded check. */
export function showcaseIdsCheckRows(): IdsCheckRow[] {
  return RECORDED_IDS_CHECKS.rows.map((row) => ({ ...row }));
}

/** Sheet G-944: IDS documents against the Showcase's IFC export, as ifc.checkIds read them on a recorded run. */
export function showcaseIdsCheckSheet(): Command[] {
  const columns = [
    { key: "ids", label: "IDS SPECIFICATION" },
    { key: "requirement", label: "EACH IFCDOOR NEEDS" },
    { key: "status", label: "RESULT" },
    { key: "doors", label: "DOORS PASSED" },
    { key: "result", label: "WHY" },
  ];
  const { modelId, revision, schema } = RECORDED_IDS_CHECKS;
  const from = `Recorded from ifc.checkIds on model ${modelId} at revision ${revision}, against its ${schema} export.`;
  return [
    {
      type: "create_view", viewId: TABLE, name: "IDS check of the IFC export", viewType: "schedule",
      props: {
        discipline: "general",
        scheduleV2: {
          name: "IDS check of the IFC export",
          source: { kind: "static", columns: columns.map((c) => ({ ...c })), rows: showcaseIdsCheckRows() },
          columns: columns.map((c) => ({ id: c.key, kind: "field" as const, path: c.key, heading: c.label })),
          filters: [], sort: [], groups: [], grandTotals: false, itemize: true,
          presentation: { kind: "list" },
          display: { textSizeMm: 1.9, emptyText: "—" },
          footerNotes: [`${from} A check outside the supported profile is NOT CHECKED, never a pass.`],
        },
      },
    },
    { type: "create_sheet", sheetId: SHEET, number: "G-944", name: "IDS CHECK OF THE IFC EXPORT", discipline: "general", group: "General", sortOrder: 944, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: "note-g944-ids-check", ownerId: SHEET, at: { x: 19, y: 21 }, width: 320, textSize: 2.5,
      paragraphs: [
        { runs: [{ text: "CHECK THE IFC EXPORT AGAINST A CLIENT'S IDS FILE, FROM A SCRIPT.", bold: true }] },
        { runs: [{ text: "A read-only script calls ifc.checkIds(ctx, idsXml) with reads: { all: true }. It runs the same IFC writer as documents.exportModel(ctx, { format: \"ifc\" }), reads the file back and checks it against one buildingSMART IDS 1.0 document. Each failing element is named by its GlobalId and the model element it came from." }] },
        { runs: [{ text: `Checks rooted IFC4X3_ADD2 entities against Name, text property, classification, material, and partOf facets with literals or supported XSD restrictions (enumeration, pattern, bounds, length). Unsupported facets, such as xs:fractionDigits below, are not checked and say why. ${from}` }] },
        { runs: [{ text: "Example: ifc-check-ids. It leaves these doors unchanged. On a model without walls or openings it creates a sample level, wall and two doors." }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-g944-ids-check", sheetId: SHEET, viewId: TABLE, center: { x: 181, y: 136 }, title: "none" },
  ];
}
