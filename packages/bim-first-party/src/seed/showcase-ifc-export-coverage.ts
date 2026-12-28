// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";
import { RECORDED_IFC_EXPORT_COVERAGE } from "./showcase-ifc-export-coverage.recorded";

/**
 * G-932 (#2155): which IFC classes an export of the Showcase gives property and quantity sets of their own, as a
 * read-only script reads it with `ifc.exportReport(ctx)` before any file is written. The read runs the IFC writer,
 * drops the bytes and keeps the writer's report: its counts, entities, what it leaves out, and coverage by class.
 *
 * The rows come from that read on the Showcase, recorded in `showcase-ifc-export-coverage.recorded.ts` by
 * `ifc-export-report.test.ts` (bim-script). That test runs the read again and fails when the writer's answer differs
 * from the recording. Each cell says "every one", "some" or "none", not a count, so adding elements of a class
 * already covered doesn't change the sheet; a change to what the writer attaches does. The seed never runs the writer.
 */
const SHEET = "sheet-g932-ifc-export-coverage";
const TABLE = "view-g932-ifc-export-coverage";
export const IFC_EXPORT_COVERAGE_SHOWCASE_SHEET = SHEET;
export const IFC_EXPORT_COVERAGE_SHOWCASE_TABLE = TABLE;

/** The classes the sheet shows: the building elements an estimator takes off, MEP runs, and the proxy fallback. */
export const IFC_EXPORT_COVERAGE_CLASSES = [
  "IfcWall", "IfcSlab", "IfcBeam", "IfcColumn", "IfcFooting", "IfcDoor", "IfcWindow", "IfcDuctSegment", "IfcPipeSegment", "IfcBuildingElementProxy",
] as const;

/** "every one", "some" or "none" of a class's elements: how the sheet says a share. */
export type IfcCoverageShare = "every one" | "some" | "none";

export interface IfcCoverageRow {
  readonly ifcClass: string;
  readonly propertySet: IfcCoverageShare;
  readonly quantitySet: IfcCoverageShare;
}

/** How the sheet says `n` of `of`. */
export function coverageShare(n: number, of: number): IfcCoverageShare {
  return n <= 0 ? "none" : n >= of ? "every one" : "some";
}

/** The sheet's rows, one per recorded class. */
export function showcaseIfcExportCoverageRows(): { ifcClass: string; propertySet: string; quantitySet: string }[] {
  return RECORDED_IFC_EXPORT_COVERAGE.rows.map((row) => ({ ifcClass: row.ifcClass, propertySet: row.propertySet, quantitySet: row.quantitySet }));
}

/** Sheet G-932: coverage by IFC class, as ifc.exportReport read it on a recorded run. */
export function showcaseIfcExportCoverageSheet(): Command[] {
  const columns = [
    { key: "ifcClass", label: "IFC CLASS" },
    { key: "propertySet", label: "HAS A PROPERTY SET OF ITS OWN" },
    { key: "quantitySet", label: "HAS A QUANTITY SET OF ITS OWN" },
  ];
  const { modelId, revision, schema } = RECORDED_IFC_EXPORT_COVERAGE;
  const from = `Recorded from ifc.exportReport on model ${modelId} at revision ${revision}, schema ${schema}.`;
  return [
    {
      type: "create_view", viewId: TABLE, name: "IFC export coverage", viewType: "schedule",
      props: {
        discipline: "general",
        scheduleV2: {
          name: "IFC export coverage",
          source: { kind: "static", columns: columns.map((c) => ({ ...c })), rows: showcaseIfcExportCoverageRows() },
          columns: columns.map((c) => ({ id: c.key, kind: "field" as const, path: c.key, heading: c.label })),
          filters: [], sort: [], groups: [], grandTotals: false, itemize: true,
          presentation: { kind: "list" },
          display: { textSizeMm: 2.2, emptyText: "—" },
          footerNotes: [`${from} Sets on an element's type are not counted.`],
        },
      },
    },
    { type: "create_sheet", sheetId: SHEET, number: "G-932", name: "IFC EXPORT COVERAGE", discipline: "general", group: "General", sortOrder: 932, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: "note-g932-ifc-export-coverage", ownerId: SHEET, at: { x: 19, y: 21 }, width: 320, textSize: 2.5,
      paragraphs: [
        { runs: [{ text: "READ WHAT AN IFC EXPORT WOULD WRITE, FROM A SCRIPT, BEFORE ANY FILE IS WRITTEN.", bold: true }] },
        { runs: [{ text: "A read-only script calls ifc.exportReport(ctx) with reads: { all: true }. It runs the same IFC writer as documents.exportModel(ctx, { format: \"ifc\" }), drops the file and keeps the report: schema, counts, entities by name, what is left out and why, and coverage by IFC class." }] },
        { runs: [{ text: `The table is that coverage for ten classes: whether every element of the class, some or none carries a property set and a quantity set of its own. ${from}` }] },
        { runs: [{ text: "Example: ifc-export-report. It writes no file and makes no edit." }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-g932-ifc-export-coverage", sheetId: SHEET, viewId: TABLE, center: { x: 160, y: 130 }, title: "none" },
  ];
}
