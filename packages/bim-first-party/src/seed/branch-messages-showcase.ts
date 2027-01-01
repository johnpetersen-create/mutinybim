import type { Command } from "@permitzip/bim-kernel";

/** The copies that talk on sheet G-713: the first asks, `askOf` names the second. The demo server seeds the question. */
export const SHOWCASE_ASKING_BRANCH = "GC busway coordination";
export const SHOWCASE_ASKED_BRANCH = "MEP option: 2N CRAH study";
export const SHOWCASE_BRANCH_QUESTION: Command = {
  type: "add_question",
  questions: [{ questionId: "q-g713-busway", number: "Q-G713", text: "Can CRAH-1 keep 36 in. clear on the busway side?", askOf: SHOWCASE_ASKED_BRANCH, anchor: { elementIds: ["dc-crah-1"] } }],
};

/** Showcase sheet G-713: agents on separate branches ask and answer without writing on each other's branch. */
export function branchMessagesShowcaseCommands(): readonly Command[] {
  const sheetId = "sheet-g713-branch-messages";
  const paragraph = (text: string, bold = false) => ({ runs: [{ text, bold }] });
  return [
    { type: "create_sheet", sheetId, number: "G-713", name: "BRANCH MESSAGES", discipline: "general", group: "Coordination", sortOrder: 713, titleBlock: "ansi_b_mutinybim" },
    { type: "add_drawing_item", itemId: "g713-frame", ownerId: sheetId, shape: "rect", points: [{ x: 20, y: 20 }, { x: 336, y: 235 }] },
    { type: "add_drawing_item", itemId: "g713-hdr-rule", ownerId: sheetId, shape: "line", points: [{ x: 20, y: 36.5 }, { x: 336, y: 36.5 }] },
    {
      type: "create_text_note",
      itemId: "note-g713-branch-messages",
      ownerId: sheetId,
      at: { x: 28, y: 26 },
      width: 300,
      textSize: 3.9,
      paragraphs: [
        paragraph("BRANCH MESSAGES  /  SYNTHETIC AND NOT ISSUED", true),
        paragraph(""),
        paragraph("ASK ON YOUR BRANCH, READ ACROSS BRANCHES", true),
        paragraph(`1. "${SHOWCASE_ASKING_BRANCH}" asks "${SHOWCASE_ASKED_BRANCH}" about CRAH-1. The question is only on the branch that asks.`),
        paragraph("2. Read the model summary on the branch it is for. questions_on_other_branches says one question is waiting and quotes it."),
        paragraph('3. Run the branch-messages example there. Step "read" lists it. Step "reply" with its id keeps the reply on the branch that replies.'),
        paragraph("4. Read the summary on the branch that asked. The reply is waiting there. Its revision has not changed, and its open previews still apply."),
        paragraph("5. Answer the question on its own branch to close it. Neither branch lists it after that."),
        paragraph("6. Every read uses the reader's own access. A branch they can't open is never read. Asking and replying need the same approval as any edit."),
        paragraph(""),
        paragraph("CHECK THE SUPPORT ASSUMPTION BEFORE SAVING", true),
        paragraph('Run branch-coordination on "Unified construction set". Compare the CRAH-1 cooling loop with "GC busway coordination", even after acknowledging notices.'),
        paragraph("If a watched value changes or a watched view or sheet set is deleted, the edit stays unsaved. Check the change and preview again."),
      ],
    },
  ];
}
