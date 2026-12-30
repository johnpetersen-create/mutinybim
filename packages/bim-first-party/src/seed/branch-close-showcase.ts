import type { Command } from "@permitzip/bim-kernel";

/**
 * Showcase sheet G-707: closing and reopening a hosted branch
 * (`branches.close` and `branches.reopen`). The demo server seeds the
 * "MEP test branch (carried into unified set)" copy for the walkthrough.
 */
export const SHOWCASE_CLOSABLE_BRANCH = "MEP test branch (carried into unified set)";

export function branchCloseAndReopenShowcaseCommands(): readonly Command[] {
  const sheetId = "sheet-g707-branch-close";
  const paragraph = (text: string, bold = false) => ({ runs: [{ text, bold }] });
  return [
    {
      type: "create_sheet",
      sheetId,
      number: "G-707",
      name: "SCRIPT BRANCH CLOSE",
      discipline: "general",
      group: "Coordination",
      sortOrder: 707,
      titleBlock: "ansi_b_mutinybim",
    },
    { type: "add_drawing_item", itemId: "g707-frame", ownerId: sheetId, shape: "rect", points: [{ x: 20, y: 20 }, { x: 336, y: 235 }] },
    { type: "add_drawing_item", itemId: "g707-hdr-rule", ownerId: sheetId, shape: "line", points: [{ x: 20, y: 40 }, { x: 336, y: 40 }] },
    {
      type: "create_text_note",
      itemId: "note-g707-branch-close",
      ownerId: sheetId,
      at: { x: 28, y: 26 },
      width: 300,
      textSize: 3.9,
      paragraphs: [
        paragraph("SCRIPT BRANCH CLOSE  /  SYNTHETIC AND NOT ISSUED", true),
        paragraph(""),
        paragraph("CLOSE A FINISHED BRANCH WITHOUT DELETING IT", true),
        paragraph(`1. From Main, run branch-close with step "inspect". Find "${SHOWCASE_CLOSABLE_BRANCH}".`),
        paragraph('2. Run step "close" with its ID and a reason. Check the preview and approve the close.'),
        paragraph("3. Check branches.list(ctx). The copy is closed and read-only. Nothing is deleted."),
        paragraph(""),
        paragraph("REOPEN THE SAME BRANCH FROM MAIN", true),
        paragraph('4. Run branch-reopen with step "inspect". Copy the closed branch ID and record its base revision.'),
        paragraph('5. Run step "reopen" with that ID as target. Check the name and ID before approving.'),
        paragraph("6. Check branches.list(ctx) again. The same ID is open at the original base revision."),
        paragraph("7. Open the copy. CRAH-1 still serves the Data Hall 01 test. Main keeps its original assignment."),
      ],
    },
  ];
}
