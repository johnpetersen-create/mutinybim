// SPDX-License-Identifier: Apache-2.0
import { recordEvidenceRows, type Command, type ModelState } from "@permitzip/bim-kernel";

/**
 * G-019: every source one decision cites, listed by the same read behind `documents.recordEvidence(ctx, recordId)`.
 * The decision states a 950 mm clearance read from page 2 of a synthetic drawing. A synthetic clearance schedule
 * gives 900 mm in B2 and 925 mm in B3. The two cells disagree with each other and with the drawing, so each stays on
 * its own row beside the value it supports. The table is the kernel's answer at seed time: no file is opened and
 * nothing picks which source is right.
 *
 * The originals are `g19-synthetic-drawing.pdf` and `g19-synthetic-clearance-schedule.csv` in
 * packages/bim-script/examples/fixtures. The new schedule is pinned by a SHA-384 digest; the drawing keeps its
 * earlier SHA-256 pin.
 */
export const RECORD_EVIDENCE_SHEET = "sheet-g019-record-evidence";
export const RECORD_EVIDENCE_DECISION = "det-g019-clearance";
const TABLE = "view-g019-record-evidence";

export const G019_DRAWING = { assetRef: "g19-synthetic-drawing.pdf", digest: "sha256:3aa0540e0bc814c2abc5cba1f3f72d05ce1331b209602f7cffd44862d17d3b35" } as const;
export const G019_SCHEDULE = {
  assetRef: "g19-synthetic-clearance-schedule.csv",
  digest: "sha384:b5f91f51b4a9d1876c6d4c4bd533a36d0867304719b26ea4eba3a532ffd22020c202a2bbb38f45506b0847a9b98dae2f",
} as const;

/** The decision the sheet lists. The example script uses the same citations. */
export function showcaseRecordEvidenceDecision(): Command {
  const page = { kind: "pdf_page", page: 2, region: { left: 0.1, top: 0.2, right: 0.7, bottom: 0.32 } } as const;
  return {
    type: "record_determination", determinationId: RECORD_EVIDENCE_DECISION, subject: { kind: "model" },
    key: "demo.g019_clearance", title: "Synthetic clearance, with its sources", value: 950, unit: "mm",
    inputs: [
      { key: "drawing.clearance", value: 950, unit: "mm", evidence: { ...G019_DRAWING, reading: "direct", locator: page } },
      { key: "schedule.clearance", value: 900, unit: "mm", evidence: { ...G019_SCHEDULE, reading: "direct", locator: { kind: "worksheet_cells", sheet: "Clearances", range: "B2" } } },
      { key: "schedule.clearance", value: 925, unit: "mm", evidence: { ...G019_SCHEDULE, reading: "direct", locator: { kind: "worksheet_cells", sheet: "Clearances", range: "B3" } } },
    ],
    evidence: [{ ...G019_DRAWING, reading: "direct", locator: { kind: "pdf_page", page: 2 } }],
    reasoning: "Synthetic example: took the dimension read on the drawing and kept both schedule cells, which disagree, as separate inputs.",
    decidedBy: "Showcase Seed", decidedAt: "2026-12-28T00:00:00Z", confidence: "medium",
  };
}

const shortDigest = (digest: string) => `${digest.slice(0, digest.indexOf(":") + 13)}…`;

/** Sheet G-019: the decision's citations, one row each, read from the model as it stands. */
export function showcaseRecordEvidenceSheet(model: ModelState): Command[] {
  const list = recordEvidenceRows(model, RECORD_EVIDENCE_DECISION);
  const rows = list.rows.map((r) => ({
    n: String(r.n), supports: r.supports ?? "—", from: r.from === "input" ? "an input" : "the decision", asset: r.assetRef, where: r.where, digest: shortDigest(r.digest),
  }));
  const columns = [
    { key: "n", label: "#" },
    { key: "supports", label: "SUPPORTS" },
    { key: "from", label: "CITED BY" },
    { key: "asset", label: "SOURCE FILE" },
    { key: "where", label: "WHERE" },
    { key: "digest", label: "DIGEST (START)" },
  ];
  return [
    {
      type: "create_view", viewId: TABLE, name: "Sources a decision cites", viewType: "schedule",
      props: {
        discipline: "general",
        scheduleV2: {
          name: "Sources a decision cites",
          source: { kind: "static", columns: columns.map((c) => ({ ...c })), rows },
          columns: columns.map((c) => ({ id: c.key, kind: "field" as const, path: c.key, heading: c.label })),
          filters: [], sort: [], groups: [], grandTotals: false, itemize: true,
          presentation: { kind: "list" },
          display: { textSizeMm: 2.2, emptyText: "—" },
          footerNotes: [`Record ${list.recordId}, version ${list.version}. ${list.rows.length} citations, in record order. No file was opened.`],
        },
      },
    },
    { type: "create_sheet", sheetId: RECORD_EVIDENCE_SHEET, number: "G-019", name: "SOURCES A DECISION CITES", discipline: "general", group: "General", sortOrder: 19, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: "note-g019-record-evidence", ownerId: RECORD_EVIDENCE_SHEET, at: { x: 19, y: 21 }, width: 320, textSize: 2.5,
      paragraphs: [
        { runs: [{ text: "EVERY PAGE AND CELL ONE DECISION CITES, BESIDE THE VALUE EACH ONE SUPPORTS.", bold: true }] },
        { runs: [{ text: `A read-only script lists them: documents.recordEvidence(ctx, "${RECORD_EVIDENCE_DECISION}").` }] },
        { runs: [{ text: "The drawing gives 950 mm. The schedule gives 900 mm in B2 and 925 mm in B3. They disagree, so each keeps its own row. Nothing picks the right one." }] },
        { runs: [{ text: "In hosted projects, use the pdf-upload script to share a drawing before citing its file ID, digest and page. Sharing requires approval." }] },
        { runs: [{ text: "Run pdf-markup to find the page 2 review rectangle on door D104. The markup is a question, separate from the decision below." }] },
        { runs: [{ text: "Run the record-evidence example to list these four citations for a sample decision. It opens no files." }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-g019-record-evidence", sheetId: RECORD_EVIDENCE_SHEET, viewId: TABLE, center: { x: 177, y: 130 }, title: "none" },
  ];
}
