import type { Command } from "@permitzip/bim-kernel";

/** Showcase G-034: the exercise for the hosted Files page note that says which sheets of an issued set were issued again (#2335). */
export const ISSUED_AGAIN_SHEET = "sheet-g034-issued-again";
export const ISSUED_AGAIN_NUMBER = "G-034";

/**
 * The issue history itself lives in the hosted app's file store, not in the
 * model, so the sheet cannot print it. What it prints live is what the Files
 * page matches on: the sheet number, and the revision table in the title
 * block. Renumbering the sheet or adding a revision row changes the print.
 */
export function showcaseIssuedAgainCommands(): readonly Command[] {
  return [
    { type: "create_sheet", sheetId: ISSUED_AGAIN_SHEET, number: ISSUED_AGAIN_NUMBER, name: "ISSUED AGAIN EXERCISE",
      discipline: "general", group: "Coordination", sortOrder: 819, titleBlock: "ansi_b_mutinybim",
      revisions: [{ number: "1", date: "2026-11-23", description: "Issued for coordination" }] },
    { type: "create_text_note", itemId: "note-g034-issued-again", ownerId: ISSUED_AGAIN_SHEET, at: { x: 28, y: 30 }, width: 300, textSize: 3.9,
      paragraphs: [
        { runs: [{ text: "SHOWCASE EXERCISE: ISSUED AGAIN LATER", bold: true }] },
        { runs: [{ text: "In a hosted demo, issue G-025 and G-034 together. Then run the issued-again-exercise example, approve its new revision row, and issue G-034 again under a new issue name." }] },
        { runs: [{ text: "On Files, the first set lists only G-034 as issued again, with the later set's name and date. The later set has no note. Each Download still opens its own original PDF." }] },
        { runs: [{ text: "Sets are matched by sheet number, from each issued set's own record. Printed sets and sets without a complete sheet list are left out." }] },
        { runs: [{ text: "The note changes nothing: it does not withdraw a set, change a downloaded copy or change who can open the model." }] },
      ],
    },
  ];
}
