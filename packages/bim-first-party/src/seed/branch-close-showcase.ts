import type { Command } from "@permitzip/bim-kernel";

/**
 * Showcase sheet G-707: closing a finished hosted branch from a script
 * (`branches.close`, #1244). The demo server seeds the
 * "MEP test branch (carried into unified set)" copy for the walkthrough.
 */
export const SHOWCASE_CLOSABLE_BRANCH = "MEP test branch (carried into unified set)";

export function branchCloseShowcaseCommands(): readonly Command[] {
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
        paragraph("Find your open branches first under My branches in the branch menu, or choose Mine in the history graph."),
        paragraph(`1. Run the branch-close example (step "inspect"). It lists "${SHOWCASE_CLOSABLE_BRANCH}" as closable.`),
        paragraph('2. Run it with step "close", that branch as target and a reason. The preview names the branch and asks for approval.'),
        paragraph("3. Approve. The branch is closed: its history and elements stay, it is read-only, and nothing is deleted."),
        paragraph("4. Read back with branches.list(ctx): the branch reads closed. An edit on it is refused."),
        paragraph("5. Main, a merged or already-closed branch, and a branch you may not edit are refused. Closing it again is refused."),
      ],
    },
  ];
}
