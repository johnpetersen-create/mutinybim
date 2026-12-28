import type { Command } from "@permitzip/bim-kernel";

/** Sheet id of the guide to reviewing an assistant's changes one by one (#2267). */
export const ASSISTANT_CHANGE_REVIEW_SHEET_ID = "sheet-g731-change-review";

/**
 * Unissued guide to the seeded "Studio phone room" proposal on the dev
 * server's review queue: step through each change, keep or drop it, and
 * apply only the kept ones (#2267).
 */
export function assistantChangeReviewShowcaseCommands(): readonly Command[] {
  const sheetId = ASSISTANT_CHANGE_REVIEW_SHEET_ID;
  const paragraph = (text: string, bold = false) => ({ runs: [{ text, bold }] });
  return [
    {
      type: "create_sheet",
      sheetId,
      number: "G-731",
      name: "ASSISTANT CHANGE REVIEW",
      discipline: "general",
      group: "Coordination",
      sortOrder: 731,
      titleBlock: "ansi_b_mutinybim",
    },
    { type: "add_drawing_item", itemId: "g731-frame", ownerId: sheetId, shape: "rect", points: [{ x: 20, y: 20 }, { x: 336, y: 235 }] },
    { type: "add_drawing_item", itemId: "g731-hdr-rule", ownerId: sheetId, shape: "line", points: [{ x: 20, y: 40 }, { x: 336, y: 40 }] },
    {
      type: "create_text_note",
      itemId: "note-g731-change-review",
      ownerId: sheetId,
      at: { x: 28, y: 26 },
      width: 300,
      textSize: 3.9,
      paragraphs: [
        paragraph("ASSISTANT CHANGE REVIEW  /  SYNTHETIC AND NOT ISSUED", true),
        paragraph(""),
        paragraph("KEEP OR DROP EACH CHANGE BEFORE IT IS APPLIED", true),
        paragraph("1. Open the review queue and choose \"Studio phone room and glazing pass\" (Fit-out Agent)."),
        paragraph("2. Step through the six changes with Previous and Next. Each one is framed in plan and 3D with its field changes."),
        paragraph("3. Keep or drop each change. The panel counts how many are kept."),
        paragraph("4. Keep door D108 but drop its new partition: Apply kept changes names the partition and refuses."),
        paragraph("5. Keep both or drop both, check the kept changes, then apply. Only the kept changes land, in one revision."),
        paragraph("6. The dropped changes go back to the agent as a note pinned to the first one."),
        paragraph("7. Scripts get the same answer: run the keep-some-changes example, or checks.partialApplyPlan(ctx, { commands, keep })."),
      ],
    },
  ];
}
