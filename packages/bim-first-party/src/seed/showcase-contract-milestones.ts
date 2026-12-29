// SPDX-License-Identifier: Apache-2.0
import { reviewContractMilestones, type Command, type MilestonePlan, type MilestoneRegister, type MilestoneReview } from "@permitzip/bim-kernel";

export const CONTRACT_MILESTONES_SHEET = "sheet-g951-contract-milestones";
export const CONTRACT_MILESTONES_NOTE = "note-g951-contract-milestones";

/** Illustrative pins. A real register cites each document's sha384 or sha512 digest. */
const pin = (c: string) => `sha384:${c.repeat(96)}`;
const cite = (id: string, revision: string, c: string) => ({ id, revision, digest: pin(c) });

/** The chiller supply contract on the campus budget (G-901), as a milestone plan. */
export const CONTRACT_MILESTONES_PLAN: MilestonePlan = {
  scopeId: "campus-chiller-supply",
  contract: cite("CON-23-64-01", "Rev 2", "0"),
  milestones: [
    { id: "MS-1 Advance", trigger: "advance", shareBasisPoints: 1000, decision: cite("CD-014", "Rev 0", "1"), documents: ["advance payment bond"] },
    { id: "MS-2 Delivery", trigger: "delivery", shareBasisPoints: 6000, decision: cite("CD-014", "Rev 0", "1"), documents: ["delivery note", "factory test report"] },
    { id: "MS-3 Commissioning", trigger: "commissioning", shareBasisPoints: 2000, decision: cite("CD-014", "Rev 0", "1"), documents: ["commissioning certificate"] },
  ],
};

export const CONTRACT_MILESTONES_REGISTER: MilestoneRegister = {
  entries: [
    { milestoneId: "MS-1 Advance", slot: "advance payment bond", document: cite("BOND-0417", "A", "2"), receivedOn: "2026-04-02",
      review: { decision: "accepted", on: "2026-04-06", source: cite("RVW-0110", "A", "3") } },
    { milestoneId: "MS-2 Delivery", slot: "delivery note", document: cite("DN-77812", "A", "4"), receivedOn: "2026-09-14",
      review: { decision: "accepted", on: "2026-09-15", source: cite("RVW-0188", "A", "5") } },
    { milestoneId: "MS-3 Commissioning", slot: "commissioning certificate", document: cite("CX-CH-01", "A", "6"), receivedOn: "2026-11-20",
      review: { decision: "rejected", on: "2026-11-24", source: cite("RVW-0231", "A", "7") } },
  ],
};

const STATUS: Readonly<Record<MilestoneReview["rows"][number]["status"], string>> = {
  evidence_changed: "EVIDENCE CHANGED",
  rejected: "REJECTED",
  documents_missing: "DOCUMENTS MISSING",
  awaiting_decision: "AWAITING DECISION",
  accepted_evidence_recorded: "ACCEPTED EVIDENCE RECORDED",
};

/** The note text, one line per milestone, from the read a script gets (cost.reviewMilestones). */
export function contractMilestoneLines(r: MilestoneReview): { readonly totals: string; readonly rows: readonly string[] } {
  const t = r.totals;
  const rows = r.rows.map((row) => {
    const docs = row.documents.map((d) => `${d.slot}: ${d.status === "missing" ? "missing" : `${d.document?.id} ${d.document?.revision}${d.review ? `, ${d.review.decision} ${d.review.on}` : ", no review yet"}`}`).join("; ");
    return `${row.id} (${row.trigger}, ${row.shareBasisPoints / 100} % of scope): ${STATUS[row.status]}. ${docs}`;
  });
  return {
    totals: `${t.milestones} milestones · ${t.accepted_evidence_recorded} accepted evidence recorded · ${t.documents_missing} documents missing · ${t.rejected} rejected · ${t.awaiting_decision} awaiting decision · ${t.evidence_changed} evidence changed`,
    rows,
  };
}

export function showcaseContractMilestonesReview(): MilestoneReview {
  return reviewContractMilestones(CONTRACT_MILESTONES_PLAN, CONTRACT_MILESTONES_REGISTER);
}

/** G-951: which chiller supply milestones have their documents and an accepted review on record. */
export function showcaseContractMilestonesSheet(): readonly Command[] {
  const r = showcaseContractMilestonesReview();
  const statuses = r.rows.map((row) => row.status).join(",");
  if (statuses !== "accepted_evidence_recorded,documents_missing,rejected" || r.shares.overScope) {
    throw new Error(`showcase: G-951 expects one accepted, one missing and one rejected milestone within the scope; read ${statuses}`);
  }
  const lines = contractMilestoneLines(r);
  return [
    { type: "create_sheet", sheetId: CONTRACT_MILESTONES_SHEET, number: "G-951", name: "CONTRACT MILESTONE EVIDENCE", discipline: "general", group: "General", sortOrder: 951 },
    {
      type: "create_text_note",
      itemId: CONTRACT_MILESTONES_NOTE,
      ownerId: CONTRACT_MILESTONES_SHEET,
      at: { x: 41, y: 58 },
      width: 640,
      paragraphs: [
        { runs: [{ text: "CHILLER SUPPLY CONTRACT — MILESTONE DOCUMENTS", bold: true }] },
        { runs: [{ text: `${r.contract.id} ${r.contract.revision}, scope ${r.scopeId} (the chiller line on G-901). Each milestone lists the documents it needs and the review on record for each. ${r.shares.words}.` }] },
        { runs: [{ text: lines.totals, bold: true }] },
        ...lines.rows.map((text) => ({ runs: [{ text }] })),
        { runs: [{ text: "A document check, not a payment tool: no invoice is created, no milestone is marked complete and no amount is worked out. Contract, documents, reviews and dates are illustrative. Run the example contract-milestones, or call cost.reviewMilestones(plan, register)." }] },
      ],
    },
  ] as readonly Command[];
}
