// SPDX-License-Identifier: Apache-2.0
import { compareSubmittalRevisions, type Command, type ModelState, type SubmittalRevisionCompareInput, type SubmittalRevisionComparison } from "@permitzip/bim-kernel";
import { DC_CRAH_UNIT } from "./showcase-data-hall-parts";
import { submittalLinesInput } from "./showcase-submittal-lines";

export const SUBMITTAL_REVISIONS_SHEET = "sheet-m157";
export const SUBMITTAL_REVISIONS_NOTE = "note-m157-submittal-revisions";
/** The date M-157 reads the two revisions at. */
export const SUBMITTAL_REVISIONS_REVIEW_DATE = "2027-02-01";

/** The busway runs SUB-26-01 is offered for, in the record's order. */
function buswayRuns(model: ModelState): string[] {
  const record = model.elements["sub-campus-26-01"] as { readonly submittal?: { readonly offeredFor?: { readonly elementIds?: readonly string[] } } } | undefined;
  return (record?.submittal?.offeredFor?.elementIds ?? []).filter((id) => id.startsWith("show-hall-busway"));
}

/**
 * SUB-26-01's two packages as the reviewer reads them (#2346). Rev 0 named
 * both CRAHs as the standard coil and billed the four busway runs. Rev 1 (the
 * bill M-156 reviews) changes CRAH-2 to the high-density coil, adds two
 * cooling distribution units nobody offered it for and drops the busway. Rev
 * 0's CRAH cut sheet had expired by the review date; Rev 1's is valid, and
 * its CDU datasheet is not valid yet. Dates are illustrative.
 */
export function submittalRevisionsInput(model: ModelState): SubmittalRevisionCompareInput {
  const rev1 = submittalLinesInput();
  const need = rev1.lines[0]?.need;
  const coverR0 = "sha384:" + "1".repeat(96);
  const coverR1 = "sha384:" + "2".repeat(96);
  const crahPage1 = "sha384:" + "3".repeat(96);
  const crahPage2 = "sha384:" + "4".repeat(96);
  const buswayPage1 = "sha384:" + "5".repeat(96);
  const cduPage1 = "sha384:" + "6".repeat(96);
  return {
    reviewDate: SUBMITTAL_REVISIONS_REVIEW_DATE,
    previous: {
      submittalId: rev1.submittalId,
      revision: "Rev 0",
      lines: [
        { id: "1", label: "CRAH-1", partIds: ["dc-crah-1"], typeId: DC_CRAH_UNIT.id, variantId: "crah-150-cw", quantity: 1, ...(need ? { need } : {}) },
        { id: "2", label: "CRAH-2", partIds: ["dc-crah-2"], typeId: DC_CRAH_UNIT.id, variantId: "crah-150-cw", quantity: 1, ...(need ? { need } : {}) },
        { id: "4", label: "4000A busway runs", partIds: buswayRuns(model), quantity: buswayRuns(model).length },
      ],
      documents: [
        { id: "crah-cut-sheet", label: "CRAH cut sheet", validUntil: "2026-12-31" },
        { id: "busway-cut-sheet", label: "Busway cut sheet", validUntil: "2027-12-31" },
      ],
      pages: [
        { documentId: "cover", page: 1, role: "cover", label: "Cover Rev 0", digest: coverR0 },
        { documentId: "crah-cut-sheet", page: 1, role: "datasheet", label: "CRAH capacity table", digest: crahPage1 },
        { documentId: "crah-cut-sheet", page: 2, role: "datasheet", label: "CRAH fan curve", digest: crahPage2 },
        { documentId: "busway-cut-sheet", page: 1, role: "datasheet", label: "Busway schedule", digest: buswayPage1 },
      ],
    },
    current: {
      submittalId: rev1.submittalId,
      revision: "Rev 1",
      lines: rev1.lines,
      ...(rev1.cover ? { cover: rev1.cover } : {}),
      documents: [
        { id: "crah-cut-sheet", label: "CRAH cut sheet", validUntil: "2027-06-30" },
        { id: "cdu-datasheet", label: "CDU datasheet", validFrom: "2027-03-01" },
      ],
      pages: [
        { documentId: "cover", page: 1, role: "cover", label: "Cover Rev 1", digest: coverR1 },
        { documentId: "crah-cut-sheet", page: 1, role: "datasheet", label: "CRAH capacity table", digest: crahPage1 },
        { documentId: "crah-cut-sheet", page: 2, role: "datasheet", label: "CRAH fan curve", digest: crahPage2 },
        { documentId: "cdu-datasheet", page: 1, role: "datasheet", label: "CDU datasheet", digest: cduPage1 },
        { documentId: "appendix", page: 1, role: "datasheet", label: "Duplicate CRAH capacity table", digest: crahPage1 },
      ],
    },
    ...(rev1.catalog ? { catalog: rev1.catalog } : {}),
    ...(rev1.condition ? { condition: rev1.condition } : {}),
  };
}

const CHANGE_WORDS = { added: "ADDED", removed: "REMOVED", changed: "CHANGED", unchanged: "UNCHANGED" } as const;
const EFFECT_WORDS = { improves: "improves", worsens: "WORSENS", mixed: "mixed", neutral: "no change in standing" } as const;
const DOC_WORDS = { valid: "valid", expired: "EXPIRED", not_yet_valid: "NOT YET VALID", no_dates: "no dates" } as const;

/** The note's text, one line per row, from the read a script gets (documents.compareSubmittalRevisions). */
export function submittalRevisionLines(r: SubmittalRevisionComparison): { readonly totals: string; readonly rows: readonly string[]; readonly documents: readonly string[]; readonly open: readonly string[] } {
  const t = r.totals;
  const rows = r.lines.map((l) => `Line ${l.id}, ${l.label}: ${CHANGE_WORDS[l.change]} · ${EFFECT_WORDS[l.effect]}${l.meaning.length > 0 ? ` (${l.meaning.join("; ")})` : ""}`);
  const documents = r.documents.map((d) => `${d.label}: ${CHANGE_WORDS[d.change]} · ${r.previous.revision} ${d.previous ? DOC_WORDS[d.previous.atReviewDate] : "not in package"} → ${r.current.revision} ${d.current ? DOC_WORDS[d.current.atReviewDate] : "not in package"}`);
  const open = [
    ...(r.noLongerBilled.length > 0 ? [`Selected, no longer billed: ${r.noLongerBilled.map((s) => s.label).join(", ")}`] : []),
    ...(r.nowBilled.length > 0 ? [`Selected, now billed: ${r.nowBilled.map((s) => s.label).join(", ")}`] : []),
    ...(r.coverDisagrees.current > r.coverDisagrees.previous ? [`The cover disagrees with the bill on ${r.coverDisagrees.current} value${r.coverDisagrees.current === 1 ? "" : "s"} in ${r.current.revision} (M-156)`] : []),
    ...(r.pageDigests ? [`Pinned pages (sha384): ${r.pageDigests.totals.unchanged} unchanged · ${r.pageDigests.totals.changed} changed · ${r.pageDigests.totals.added} added · ${r.pageDigests.totals.removed} removed · ${r.pageDigests.totals.duplicatePagesWithinCurrent} duplicate in ${r.current.revision} · ${r.pageDigests.totals.identicalGroups} identical-page group${r.pageDigests.totals.identicalGroups === 1 ? "" : "s"}`] : []),
  ];
  return {
    totals: `${r.previous.revision} → ${r.current.revision} on ${r.reviewDate}: ${t.added} added · ${t.removed} removed · ${t.changed} changed · ${t.unchanged} unchanged · ${t.worsens} worsen · ${t.improves} improve · ${t.noLongerBilled} selected no longer billed · ${t.documentsNotValid} document${t.documentsNotValid === 1 ? "" : "s"} not valid`,
    rows,
    documents,
    open,
  };
}

/** M-157: SUB-26-01's Rev 0 and Rev 1 bills compared line by line, as a note. Run after M-156. */
export function showcaseSubmittalRevisionsSheet(model: ModelState): readonly Command[] {
  const delta = compareSubmittalRevisions(model.elements, submittalRevisionsInput(model));
  const t = delta.totals;
  if (t.added !== 1 || t.removed !== 1 || t.changed !== 1 || t.unchanged !== 1 || t.worsens !== 2 || t.noLongerBilled === 0 || t.documentsNotValid !== 1) {
    throw new Error(`showcase: M-157 expects one line each added, removed, changed and unchanged, two that worsen, busway no longer billed and one document not yet valid; read ${JSON.stringify(t)}`);
  }
  const lines = submittalRevisionLines(delta);
  return [
    { type: "create_sheet", sheetId: SUBMITTAL_REVISIONS_SHEET, number: "M-157", name: "BLDG B SUBMITTAL REVISIONS", discipline: "mechanical", group: "Mechanical", sortOrder: 457 },
    {
      type: "create_text_note",
      itemId: SUBMITTAL_REVISIONS_NOTE,
      ownerId: SUBMITTAL_REVISIONS_SHEET,
      at: { x: 41, y: 58 },
      width: 640,
      paragraphs: [
        { runs: [{ text: "SUB-26-01 — REV 0 AGAINST REV 1, LINE BY LINE", bold: true }] },
        { runs: [{ text: "Both bills are read against what SUB-26-01 is offered for, the same catalog and the same design condition as M-156 (at least 150 kW cooling at 35 °C return air), so a difference is in the bills, not the scope. Lines match by their number. Each package's documents are read at the review date. Nothing here approves a revision or picks equipment." }] },
        { runs: [{ text: lines.totals, bold: true }] },
        ...lines.rows.map((text) => ({ runs: [{ text }] })),
        { runs: [{ text: "DOCUMENTS ON THE REVIEW DATE", bold: true }] },
        ...lines.documents.map((text) => ({ runs: [{ text }] })),
        { runs: [{ text: "FOR THE REVIEWER", bold: true }] },
        ...lines.open.map((text) => ({ runs: [{ text }] })),
        { runs: [{ text: "Bills, dates, catalog and ratings are illustrative. Run the example submittal-revisions, or call documents.compareSubmittalRevisions(ctx, { previous, current, reviewDate, catalog, condition })." }] },
      ],
    },
  ] as readonly Command[];
}
