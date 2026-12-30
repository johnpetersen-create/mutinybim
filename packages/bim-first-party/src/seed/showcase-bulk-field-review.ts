// SPDX-License-Identifier: Apache-2.0
import { previewInstanceField, type Command, type FieldReviewRow, type InstanceFieldReview, type ModelState } from "@permitzip/bim-kernel";

export const BULK_FIELD_REVIEW_SHEET = "sheet-g476-bulk-field-review";
export const BULK_FIELD_REVIEW_VIEW = "view-g476-bulk-field-review";
export const BULK_FIELD_REVIEW_FIELD = "architecture.acoustic_rating";
/** The Group assignment review fixture's three walls and Level 1: one eligible, one in a locked group, one already rated STC 50. */
export const BULK_FIELD_REVIEW_IDS = ["group-review-eligible", "group-review-locked", "group-review-already", "L1"] as const;

/** The one value seeded for the sheet: the third wall already has the rating, so the review leaves it out. */
export const BULK_FIELD_REVIEW_SEED: readonly Command[] = [
  { type: "set_element_values", elementIds: ["group-review-already"], values: { [BULK_FIELD_REVIEW_FIELD]: "STC 50" } },
];

const NAMES: Readonly<Record<string, string>> = {
  "group-review-eligible": "Eligible wall",
  "group-review-locked": "Wall in a locked group",
  "group-review-already": "Wall already rated STC 50",
  L1: "Level 1",
};
const STATUS: Readonly<Record<FieldReviewRow["status"], string>> = {
  eligible: "CHANGES",
  already_set: "ALREADY SET",
  locked: "LOCKED",
  unavailable: "NOT FOUND",
  incompatible: "NO SUCH FIELD",
  refused: "REFUSED",
};

/** The drawing font has no menu arrow: "Manage › Groups" prints as "Manage > Groups". */
const printable = (text: string) => text.replace(/\u203a/g, ">").replace(/\u2026/g, "...");

function lines(review: InstanceFieldReview): { runs: { text: string; bold?: boolean }[] }[] {
  if (!review.ok) throw new Error(`showcase: the G-476 review can't run: ${review.message}`);
  return [
    { runs: [{ text: `${review.label.toUpperCase()} STC 50. ${review.eligible} OF ${review.total} WOULD CHANGE`, bold: true }] },
    ...review.rows.map((row) => ({ runs: [{ text: `${STATUS[row.status]}  ${NAMES[row.id] ?? row.id}.`, bold: true }, { text: row.reason ? `  ${printable(row.reason)}` : "  Only this value changes. Its type, shape, group and phases stay." }] })),
    { runs: [{ text: `Not applied. Command: set_element_values on ${review.command?.elementIds.join(", ") ?? "nothing"}.` }] },
  ];
}

/**
 * Sheet G-476 (#2340): one instance field changed on a mixed selection,
 * reviewed like the group and phase reviews (G-469). The selection is the
 * Group assignment review fixture (an eligible wall, a wall in the locked
 * group "Review held", a wall already rated STC 50 by `BULK_FIELD_REVIEW_SEED`)
 * and Level 1, which has no acoustic rating. Setting the acoustic rating to
 * STC 50 is reviewed as seeded: every record gets a row and, when left out,
 * the reason. The command was run on a copy of the model and changes only
 * that value; it is not applied. `building.bulkParameterReview` gives the
 * same rows live; the bulk-parameter-review example runs it.
 */
export function showcaseBulkFieldReview(model: ModelState): readonly Command[] {
  const review = previewInstanceField(model, [...BULK_FIELD_REVIEW_IDS], BULK_FIELD_REVIEW_FIELD, "STC 50");
  return [
    { type: "create_sheet", sheetId: BULK_FIELD_REVIEW_SHEET, number: "G-476", name: "BULK FIELD REVIEW", discipline: "general", group: "General", sortOrder: 476, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: "note-g476-bulk-field-review", ownerId: BULK_FIELD_REVIEW_SHEET, at: { x: 19, y: 20 }, width: 178, textSize: 3.1,
      paragraphs: [
        { runs: [{ text: "SHOWCASE: CHANGE ONE FIELD ON A MIXED SELECTION", bold: true }] },
        { runs: [{ text: "Three walls and Level 1 are selected. The review accepts the field only where it is registered for the record's own class, leaves out what it can't change and says why. It tries the command on a copy of the model, so it changes this value and nothing else, and saves nothing. A person applies it after reading it." }] },
        ...lines(review),
        { runs: [{ text: "IN A SCRIPT", bold: true }] },
        { runs: [{ text: "building.bulkParameterReview(ctx, { ids, field, value }) gives these rows for up to 64 records. Passing null clears each record's own value. The bulk-parameter-review example runs it." }] },
      ],
    },
    // The Group assignment review plan's crop at half its scale, centered beside the rows, as on G-469.
    { type: "create_view", viewId: BULK_FIELD_REVIEW_VIEW, name: "Bulk field review", viewType: "floor_plan", crop: { min: { x: 3100, y: 24800 }, max: { x: 9100, y: 30000 } }, props: { level: "Level 1", scale: 48, viewTemplateId: "vt-arch-plan", phaseId: "phase-esc-1", phaseFilterId: "pf-all" } },
    { type: "place_viewport", viewportId: "vp-g476-bulk-field-review", sheetId: BULK_FIELD_REVIEW_SHEET, viewId: BULK_FIELD_REVIEW_VIEW, center: { x: 266, y: 130 }, title: "none" },
  ];
}
