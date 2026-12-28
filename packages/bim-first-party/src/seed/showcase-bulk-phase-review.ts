// SPDX-License-Identifier: Apache-2.0
import { previewCreationPhase, previewDemolitionPhase, type BulkReviewRow, type Command, type ModelState, type PhaseFieldReview } from "@permitzip/bim-kernel";

export const BULK_PHASE_REVIEW_SHEET = "sheet-g469-bulk-phase-review";
export const BULK_PHASE_REVIEW_VIEW = "view-g469-bulk-phase-review";
/** The Group assignment review fixture's three walls and Level 1: one eligible, one in a locked group, one already in Clearing. */
export const BULK_PHASE_REVIEW_IDS = ["group-review-eligible", "group-review-locked", "group-review-already", "L1"] as const;

const NAMES: Readonly<Record<string, string>> = {
  "group-review-eligible": "Eligible wall",
  "group-review-locked": "Wall in a locked group",
  "group-review-already": "Wall already built in Clearing",
  L1: "Level 1",
};
const STATUS: Readonly<Record<BulkReviewRow["status"], string>> = {
  eligible: "CHANGES",
  already_set: "ALREADY SET",
  locked: "LOCKED",
  unavailable: "NO PHASE",
  phase_order: "PHASE ORDER",
};

/** The drawing font has no menu arrow: "Manage › Groups" prints as "Manage > Groups". */
const printable = (text: string) => text.replace(/\u203a/g, ">").replace(/\u2026/g, "...");

function lines(field: string, review: PhaseFieldReview): { runs: { text: string; bold?: boolean }[] }[] {
  if (!review.ok) throw new Error(`showcase: the G-469 review can't run: ${review.message}`);
  return [
    { runs: [{ text: `${field} "${review.phaseName.toUpperCase()}": ${review.eligible} OF ${review.total} WOULD CHANGE`, bold: true }] },
    ...review.rows.map((row) => ({ runs: [{ text: `${STATUS[row.status]}  ${NAMES[row.id] ?? row.id}`, bold: true }, { text: row.reason ? `  ${printable(row.reason)}` : "  Only this field changes; its group and other phase stay." }] })),
    { runs: [{ text: `Command: set_element_phases on ${review.command?.ids.join(", ") ?? "nothing"}. Not applied.` }] },
  ];
}

/**
 * Sheet G-469 (#2340): a phase change on a mixed selection, reviewed one field
 * at a time like the group review. The selection is the Group assignment
 * review fixture (an eligible wall, a wall in the locked group "Review held",
 * a wall already built in Clearing) and Level 1. Built in "Clearing" and
 * Demolished in "Existing" are each reviewed as seeded: every record gets a
 * row and, when left out, the reason. Nothing is applied. The plan beside it
 * shows the three walls. `building.creationPhaseReview` and
 * `building.demolitionPhaseReview` give the same rows live; the
 * bulk-phase-review example runs both.
 */
export function showcaseBulkPhaseReview(model: ModelState): readonly Command[] {
  const ids = [...BULK_PHASE_REVIEW_IDS];
  const built = previewCreationPhase(model, ids, "phase-esc-1");
  const demolished = previewDemolitionPhase(model, ids, "phase-existing");
  return [
    { type: "create_sheet", sheetId: BULK_PHASE_REVIEW_SHEET, number: "G-469", name: "BULK PHASE REVIEW", discipline: "general", group: "General", sortOrder: 469, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: "note-g469-bulk-phase-review", ownerId: BULK_PHASE_REVIEW_SHEET, at: { x: 19, y: 20 }, width: 178, textSize: 3.1,
      paragraphs: [
        { runs: [{ text: "SHOWCASE: CHANGE A PHASE ON A MIXED SELECTION", bold: true }] },
        { runs: [{ text: "Three walls and Level 1 are selected. Each review changes one field only and leaves out what it can't change, saying why. It returns one command for the rest and saves nothing; a person applies it after reading it." }] },
        ...lines("BUILT IN", built),
        ...lines("DEMOLISHED IN", demolished),
        { runs: [{ text: "IN A SCRIPT", bold: true }] },
        { runs: [{ text: "building.creationPhaseReview(ctx, { ids, phase }) and building.demolitionPhaseReview(ctx, { ids, phase }) give these rows; phase: null clears Demolished in. The bulk-phase-review example runs both." }] },
      ],
    },
    // The Group assignment review plan's crop at half its scale, centered beside the rows.
    { type: "create_view", viewId: BULK_PHASE_REVIEW_VIEW, name: "Bulk phase review", viewType: "floor_plan", crop: { min: { x: 3100, y: 24800 }, max: { x: 9100, y: 30000 } }, props: { level: "Level 1", scale: 48, viewTemplateId: "vt-arch-plan", phaseId: "phase-esc-1", phaseFilterId: "pf-all" } },
    { type: "place_viewport", viewportId: "vp-g469-bulk-phase-review", sheetId: BULK_PHASE_REVIEW_SHEET, viewId: BULK_PHASE_REVIEW_VIEW, center: { x: 266, y: 130 }, title: "none" },
  ];
}
