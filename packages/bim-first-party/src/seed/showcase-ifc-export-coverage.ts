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
 *
 * A second table lists what the writer does instead of writing an element as the model has it (`approximated`), by
 * kind, with the IFC classes of the Showcase elements it does that to, recorded the same way.
 */
const SHEET = "sheet-g932-ifc-export-coverage";
const TABLE = "view-g932-ifc-export-coverage";
const APPROXIMATED = "view-g932-ifc-export-approximated";
export const IFC_EXPORT_COVERAGE_SHOWCASE_SHEET = SHEET;
export const IFC_EXPORT_COVERAGE_SHOWCASE_TABLE = TABLE;
export const IFC_EXPORT_APPROXIMATED_SHOWCASE_TABLE = APPROXIMATED;

/** What the IFC writer can do instead of writing an element as the model has it, in the order the sheet lists them. */
export const IFC_APPROXIMATION_KINDS = ["proxy", "predefined_type", "placeholder_body", "no_body", "mesh", "without_recesses"] as const;

/** Each kind in words, for the sheet. */
export const IFC_APPROXIMATION_WORDS: Readonly<Record<(typeof IFC_APPROXIMATION_KINDS)[number], string>> = {
  proxy: "Written as IfcBuildingElementProxy",
  predefined_type: "Written with a predefined type the writer adjusted",
  placeholder_body: "A box, a flat body or a leg per port, not its shape",
  no_body: "Written with no body",
  mesh: "Its modelled solid written as triangles",
  without_recesses: "A wall written whole, without its recesses",
};

/** One kind of approximation on the sheet: the IFC classes of the Showcase elements the writer treats that way. */
export interface IfcApproximationRow {
  readonly kind: string;
  /** Sorted and joined with ", ", or "none". */
  readonly ifcClasses: string;
}

/** The classes the sheet shows: the building elements an estimator takes off, MEP runs, and the proxy fallback. */
export const IFC_EXPORT_COVERAGE_CLASSES = [
  "IfcWall", "IfcSlab", "IfcBeam", "IfcColumn", "IfcFooting", "IfcDoor", "IfcWindow", "IfcDuctSegment", "IfcPipeSegment", "IfcBuildingElementProxy",
] as const;

/** The four structural/architectural takeoff classes gated by `ifc-qto-coverage-check` (#2155). */
export const IFC_QTO_CHECK_CLASSES = ["IfcWall", "IfcSlab", "IfcBeam", "IfcColumn"] as const;
const QTO_CHECK_CLASS_SET: ReadonlySet<string> = new Set(IFC_QTO_CHECK_CLASSES);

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

/** The sheet's rows, one per recorded class, with the derived Qto takeoff check for walls, slabs, beams and columns. */
export function showcaseIfcExportCoverageRows(): { ifcClass: string; propertySet: string; quantitySet: string; qtoCheck: string }[] {
  return RECORDED_IFC_EXPORT_COVERAGE.rows.map((row) => ({
    ifcClass: row.ifcClass,
    propertySet: row.propertySet,
    quantitySet: row.quantitySet,
    qtoCheck: !QTO_CHECK_CLASS_SET.has(row.ifcClass)
      ? "—"
      : row.quantitySet === "every one"
        ? "PASS"
        : "FAIL — missing Qto",
  }));
}

/** The second table's rows: each kind in words, and the classes the recorded read named for it. */
export function showcaseIfcExportApproximatedRows(): { kind: string; what: string; classes: string; example: string }[] {
  return RECORDED_IFC_EXPORT_COVERAGE.approximated.map((row) => {
    const classes = row.ifcClasses === "none" ? [] : row.ifcClasses.split(", ");
    return {
      kind: row.kind,
      what: IFC_APPROXIMATION_WORDS[row.kind as keyof typeof IFC_APPROXIMATION_WORDS] ?? row.kind,
      classes: String(classes.length),
      example: classes[0] ?? "none",
    };
  });
}

/** Sheet G-932: coverage by IFC class, as ifc.exportReport read it on a recorded run. */
export function showcaseIfcExportCoverageSheet(): Command[] {
  const columns = [
    { key: "ifcClass", label: "IFC CLASS" },
    { key: "propertySet", label: "HAS A PROPERTY SET OF ITS OWN" },
    { key: "quantitySet", label: "HAS A QUANTITY SET OF ITS OWN" },
    { key: "qtoCheck", label: "TAKEOFF QTO CHECK" },
  ];
  const approximatedColumns = [
    { key: "kind", label: "KIND" },
    { key: "what", label: "WHAT THE WRITER DOES" },
    { key: "classes", label: "IFC CLASSES ON THE SHOWCASE" },
    { key: "example", label: "FIRST OF THEM" },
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
    {
      type: "create_view", viewId: APPROXIMATED, name: "IFC export approximations", viewType: "schedule",
      props: {
        discipline: "general",
        scheduleV2: {
          name: "IFC export approximations",
          source: { kind: "static", columns: approximatedColumns.map((c) => ({ ...c })), rows: showcaseIfcExportApproximatedRows() },
          columns: approximatedColumns.map((c) => ({ id: c.key, kind: "field" as const, path: c.key, heading: c.label })),
          filters: [], sort: [], groups: [], grandTotals: false, itemize: true,
          presentation: { kind: "list" },
          display: { textSizeMm: 2.2, emptyText: "—" },
          footerNotes: [`${from} Each element is named by id in approximated, with the writer's words.`],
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
        { runs: [{ text: "The second table is what the writer does instead of writing an element as the model has it, how many IFC classes of Showcase elements it does that to, and the first of them by name. The read lists each element by id in approximated; an export's answer carries the same list in its metadata, the first 100 and the total." }] },
        { runs: [{ text: "Examples: ifc-export-report (full coverage and approximations) and ifc-qto-coverage-check (checks walls, slabs, beams and columns for base quantity sets). Neither writes a file or edits the model." }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-g932-ifc-export-coverage", sheetId: SHEET, viewId: TABLE, center: { x: 160, y: 130 }, title: "none" },
    { type: "place_viewport", viewportId: "vp-g932-ifc-export-approximated", sheetId: SHEET, viewId: APPROXIMATED, center: { x: 160, y: 215 }, title: "none" },
  ];
}
