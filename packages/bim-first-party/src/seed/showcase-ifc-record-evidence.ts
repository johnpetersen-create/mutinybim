// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";
import { RECORDED_IFC_RECORD_EVIDENCE } from "./showcase-ifc-record-evidence.recorded";

/**
 * G-930: which of four chosen records an IFC export of the Showcase writes as its own object. A read-only script
 * names them in `documents.exportModel(ctx, { format: "ifc", recordEvidenceIds })` and reads
 * `metadata.record_evidence`: a wall comes back `checked` with its GlobalId, a grid line `unsupported` (it is one axis
 * of the IFC grid), a sheet `not_checked` (sheets are issued as PDFs) and an ID nothing has `not_found`.
 *
 * The rows, the wall's GlobalId, the project and the revision come from a real IFC export of the Showcase, recorded
 * in `showcase-ifc-record-evidence.recorded.ts` by `ifc-record-evidence-showcase.test.ts` (bim-ifc). That test exports
 * the Showcase again, fails if the writer's answer differs from the recording, and checks that the GlobalId is the
 * file's IfcWall. The seed only reads the recording; it never runs the writer.
 */
const SHEET = "sheet-g930-ifc-record-evidence";
const TABLE = "view-g930-ifc-record-evidence";
export const IFC_RECORD_EVIDENCE_SHOWCASE_SHEET = SHEET;

/** The records the sheet checks, in the order the script names them. */
export const IFC_RECORD_EVIDENCE_IDS = ["w-l1-core", "grid-a", "sheet-a101", "no-such-record"] as const;

/** What each record is, in words. The state, GlobalId and reason are the writer's. */
const WHAT: Readonly<Record<string, string>> = {
  "w-l1-core": "Level 1 core wall",
  "grid-a": "Grid line A",
  "sheet-a101": "Sheet A-101",
  "no-such-record": "An ID nothing has",
};

/** The sheet's rows, one per recorded writer row. */
export function showcaseIfcRecordEvidenceRows(): { id: string; what: string; state: string; globalId: string; reason: string }[] {
  return RECORDED_IFC_RECORD_EVIDENCE.rows.map((row) => ({
    id: row.id,
    what: WHAT[row.id] ?? row.id,
    state: row.state,
    globalId: row.state === "checked" ? row.globalId : "—",
    reason: row.state === "checked" ? "Its own IFC object is in the file." : row.reason,
  }));
}

/** Sheet G-930: the four records and what the IFC writer reported for each on a recorded export. */
export function showcaseIfcRecordEvidenceSheet(): Command[] {
  const columns = [
    { key: "id", label: "RECORD ID" },
    { key: "what", label: "RECORD" },
    { key: "state", label: "RECORD_EVIDENCE STATE" },
    { key: "globalId", label: "GLOBALID IN THE FILE" },
    { key: "reason", label: "WHAT THE WRITER SAYS" },
  ];
  const { project, modelId, revision } = RECORDED_IFC_RECORD_EVIDENCE;
  const from = `Recorded from an IFC export of model ${modelId} at revision ${revision}, project ${project.id}.`;
  return [
    {
      type: "create_view", viewId: TABLE, name: "IFC record evidence", viewType: "schedule",
      props: {
        discipline: "general",
        scheduleV2: {
          name: "IFC record evidence",
          source: { kind: "static", columns: columns.map((c) => ({ ...c })), rows: showcaseIfcRecordEvidenceRows() },
          columns: columns.map((c) => ({ id: c.key, kind: "field" as const, path: c.key, heading: c.label })),
          filters: [], sort: [], groups: [], grandTotals: false, itemize: true,
          presentation: { kind: "list" },
          display: { textSizeMm: 2.2, emptyText: "—" },
          footerNotes: [`${from} GlobalIds come from the project ID, so a copy in another project gets other IDs.`],
        },
      },
    },
    { type: "create_sheet", sheetId: SHEET, number: "G-930", name: "IFC RECORD EVIDENCE", discipline: "general", group: "General", sortOrder: 930, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: "note-g930-ifc-record-evidence", ownerId: SHEET, at: { x: 19, y: 21 }, width: 320, textSize: 2.5,
      paragraphs: [
        { runs: [{ text: "ASK AN IFC EXPORT WHETHER CHOSEN RECORDS ARE IN THE FILE, AND WITH WHICH GLOBALID.", bold: true }] },
        { runs: [{ text: `A read-only script names 1 to 32 exact record IDs: documents.exportModel(ctx, { format: "ifc", recordEvidenceIds: [${IFC_RECORD_EVIDENCE_IDS.map((id) => `"${id}"`).join(", ")}] }).` }] },
        { runs: [{ text: `The table is the file's metadata.record_evidence, one row per ID, in order. ${from}` }] },
        { runs: [{ text: "The bytes of the file are the same with or without it. It does not check the IFC schema, geometry, properties or links." }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-g930-ifc-record-evidence", sheetId: SHEET, viewId: TABLE, center: { x: 166, y: 130 }, title: "none" },
  ];
}
