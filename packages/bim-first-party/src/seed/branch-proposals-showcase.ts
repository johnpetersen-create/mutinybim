import type { Command } from "@permitzip/bim-kernel";

/**
 * Showcase sheet G-709: a branch whose merge into Main waits for approval
 * stays in the Branch menu, marked "Merge proposed, awaiting approval", and
 * merged and closed branches stay listed with their state. The demo server
 * proposes this seeded branch for review so the menu shows the badge on a
 * real proposal. The standalone MCP host has its own proposal list.
 */
export const SHOWCASE_PROPOSED_BRANCH = "Mechanical · West hall · Condensate and chilled water coordination";

export function branchProposalsShowcaseCommands(): readonly Command[] {
  const sheetId = "sheet-g709-branch-proposals";
  const paragraph = (text: string, bold = false) => ({ runs: [{ text, bold }] });
  return [
    {
      type: "create_sheet",
      sheetId,
      number: "G-709",
      name: "BRANCH STATUS",
      discipline: "general",
      group: "Coordination",
      sortOrder: 709,
      titleBlock: "ansi_b_mutinybim",
    },
    { type: "add_drawing_item", itemId: "g709-frame", ownerId: sheetId, shape: "rect", points: [{ x: 20, y: 20 }, { x: 336, y: 235 }] },
    { type: "add_drawing_item", itemId: "g709-hdr-rule", ownerId: sheetId, shape: "line", points: [{ x: 20, y: 36.5 }, { x: 336, y: 36.5 }] },
    {
      type: "create_text_note",
      itemId: "note-g709-branch-proposals",
      ownerId: sheetId,
      at: { x: 28, y: 26 },
      width: 300,
      textSize: 3.55,
      paragraphs: [
        paragraph("BRANCH STATUS  /  SYNTHETIC AND NOT ISSUED", true),
        paragraph(""),
        paragraph("A BRANCH AWAITING MERGE APPROVAL IS NEVER LOST", true),
        paragraph(`1. Open the Branch menu. "${SHOWCASE_PROPOSED_BRANCH}" reads "Merge proposed, awaiting approval", with Review the merge proposal under it.`),
        paragraph("2. Check decisions under Merges in the Checklist. Even after approval, the proposer still needs to merge the changes. When only some parts are approved, Merge approved parts lands those and the branch stays open. Keep working on it: the next preview compares each part that landed with what landed, so another change or a deletion carries over, and only a separate edit on Main conflicts."),
        paragraph("3. Merged and closed branches stay in the menu under Merged or closed, each with its state. No branch leaves the list without saying why."),
        paragraph("4. A branch another person or agent starts or proposes appears the next time the menu opens or the page regains focus; a branch you start shows at once."),
        paragraph("5. For script status, run the branch-proposals example. A standalone server sees only its own proposals. Check Merges in the editor for the full review list."),
        paragraph("6. On a model server without merge reviews, branches.proposeMerge is refused at the preview with the editor's advice: no proposal is claimed that no one could review. This demo server reviews merges."),
        paragraph("7. On hosted MutinyBIM a pull request stopped by merge conflicts names them. Its blocker lists the first element ids, and pullRequests.conflicts(ctx) (the model-pull-requests example, step \"conflicts\") reports each element with its kind and name and the conflicting fields. Fix them on the branch; its author or the owner then submits the latest revisions. G-708 step 4 shows the same conflict answer on this demo server."),
        paragraph("8. On hosted MutinyBIM with an IFC linked to Main, run documents.renderSheet on a plan sheet on Main and on an open proposal. Both pictures draw the same halftone underlay. A private copy leaves it out, and render_note says so."),
        paragraph("9. Automatic review submissions (branch-review-rules example). Independent of unattended edits, a manager on Main can set source branch names or glob patterns with branches.setReviewRules so matching open development branches submit and update reviews automatically, keeping the same discussion, expiring outdated decisions and refreshing checks while approving or landing a merge stays separate."),
      ],
    },
  ];
}
