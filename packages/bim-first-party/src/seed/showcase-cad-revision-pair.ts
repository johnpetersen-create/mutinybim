// SPDX-License-Identifier: Apache-2.0
import { crossCheckUnderlayPair, measuredRuns, unitSystemOf, type Command, type LengthLabel, type ModelState, type UnderlayPairChange } from "@permitzip/bim-kernel";

/**
 * G-948 (#2321): does the reissued A-101 PDF show the same changes as revision B of its DWG? The Showcase links
 * A-101 four times: revision A as a DWG and a PDF, then revision B as a DWG and a PDF (the four hidden underlays
 * placed in showcase.ts). Revision B moves grid C one foot east and adds a storage partition; its PDF was printed
 * with the grid move but before the partition was drawn.
 *
 * The table is the live answer of `crossCheckUnderlayPair` (what `documents.compareUnderlayLinework` returns as
 * `sheetCheck` when given the two sheets), computed while the seed runs. Nothing here is typed by hand.
 */
const SHEET = "sheet-g948-cad-revision-pair";
const TABLE = "view-g948-cad-revision-pair";
export const CAD_REVISION_PAIR_SHOWCASE_SHEET = SHEET;
export const CAD_REVISION_PAIR_SHOWCASE_TABLE = TABLE;

/** The four linked drawings the sheet checks: revision A and B, each as a CAD file and its PDF sheet. */
export const CAD_REVISION_PAIR_IDS = {
  before: { cad: "cad-arch-plan-l1", sheet: "cad-arch-plan-l1-pdf" },
  after: { cad: "cad-arch-plan-l1-rev-b", sheet: "cad-arch-plan-l1-rev-b-pdf" },
} as const;

const same = (a: UnderlayPairChange, b: { readonly startMm: UnderlayPairChange["startMm"]; readonly endMm: UnderlayPairChange["endMm"] }) =>
  a.startMm.x === b.startMm.x && a.startMm.y === b.startMm.y && a.endMm.x === b.endMm.x && a.endMm.y === b.endMm.y;

/** One row per added or removed line in either file, and whether the other file shows it. */
export function showcaseCadRevisionPairRows(m: ModelState, pair = crossCheckUnderlayPair(m, CAD_REVISION_PAIR_IDS, 1, 50)) {
  const units = unitSystemOf(m);
  const length = (mm: number): LengthLabel => ({ kind: "length", mm, units, prefix: "", suffix: "" });
  const coordinates = (row: Pick<UnderlayPairChange, "startMm" | "endMm">) => ({
    fromX: length(row.startMm.x), fromY: length(row.startMm.y), toX: length(row.endMm.x), toY: length(row.endMm.y),
  });
  const rows = [];
  for (const change of ["removed", "added"] as const) {
    for (const row of pair.cad[change]) {
      const missing = pair.cadOnly.some((only) => only.change === change && same(only, row));
      rows.push({ change, file: "DWG", layer: row.layer, ...coordinates(row), other: missing ? "NOT ON THE PDF" : "PDF shows it" });
    }
  }
  for (const row of pair.sheetOnly) {
    rows.push({ change: row.change, file: "PDF", layer: row.layer, ...coordinates(row), other: "NOT IN THE DWG" });
  }
  return rows;
}

/** Sheet G-948: the A-101 revision B pair cross-checked, DWG against its reissued PDF. */
export function showcaseCadRevisionPairSheet(m: ModelState): Command[] {
  const pair = crossCheckUnderlayPair(m, CAD_REVISION_PAIR_IDS, 1, 50);
  const columns = [
    { key: "change", label: "CHANGE" },
    { key: "file", label: "IN" },
    { key: "layer", label: "LAYER" },
    { key: "fromX", label: "FROM X" },
    { key: "fromY", label: "FROM Y" },
    { key: "toX", label: "TO X" },
    { key: "toY", label: "TO Y" },
    { key: "other", label: "IN THE OTHER FILE" },
  ];
  return [
    {
      type: "create_view", viewId: TABLE, name: "A-101 revision B: DWG against PDF", viewType: "schedule",
      props: {
        discipline: "architecture",
        scheduleV2: {
          name: "A-101 REVISION B: DWG AGAINST ITS PDF",
          source: { kind: "static", columns: columns.map((c) => ({ ...c })), rows: showcaseCadRevisionPairRows(m, pair) },
          columns: columns.map((c) => ({ id: c.key, kind: "field" as const, path: c.key, heading: c.label })),
          filters: [], sort: [], groups: [], grandTotals: false, itemize: true,
          presentation: { kind: "list" },
          display: { textSizeMm: 2.2, emptyText: "—" },
          footerNotes: [`Agreed ${pair.agreedCount}, DWG only ${pair.cadOnlyCount}, PDF only ${pair.sheetOnlyCount}. Stored linework only.`],
        },
      },
    },
    { type: "create_sheet", sheetId: SHEET, number: "G-948", name: "REISSUED PDF VS DWG", discipline: "general", group: "General", sortOrder: 948, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: "note-g948-cad-revision-pair", ownerId: SHEET, at: { x: 19, y: 21 }, width: 320, textSize: 2.5,
      paragraphs: [
        { runs: [{ text: "DOES THE REISSUED PDF SHOW THE SAME CHANGES AS ITS NEW DWG?", bold: true }] },
        { runs: [{ text: "A-101 is linked four times: revision A and revision B, each as a DWG and as its printed PDF (hidden on the plans). Each file is compared with its own revision A, then the DWG changes are checked against the PDF changes." }] },
        { runs: measuredRuns`Changes up to ${pair.pairToleranceMm} apart count as the same.` },
        { runs: [{ text: pair.summary }] },
        { runs: [{ text: "Example: cad-revision-pair-check. It reads the four drawings with documents.compareUnderlayLinework and its sheets option, and makes no edit. It cannot say which file is right." }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-g948-cad-revision-pair", sheetId: SHEET, viewId: TABLE, center: { x: 160, y: 120 }, title: "none" },
  ];
}
