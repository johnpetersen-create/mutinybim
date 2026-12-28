// SPDX-License-Identifier: Apache-2.0
/**
 * Sheet G-925: drafting from the shared view only.
 *
 * The backflow decision for RPZ-1 carries a public note and a private one. A
 * script that declares `reads: { sharedOnly: true }` reads the model the way
 * an owner or a permit reviewer sees it, even when the person running it may
 * read private notes. The sheet quotes what that script can read and counts,
 * never quotes, what the shared view leaves out. Both come from the finished
 * model, through the same projection hosts use for shares and exports.
 */
import { audienceWithheld, projectModelForAudience, type Command, type ModelState } from "@permitzip/bim-kernel";

export const SHARED_ONLY_SHEET_ID = "sheet-g925-shared-only";
const RPZ_DECISION = "det-rpz-selection";

/** Private notes the shared view leaves out of the model's decisions, as counts only. */
export function sharedOnlyDecisionNotes(m: ModelState): { readonly records: number; readonly notes: number } {
  const elements = Object.fromEntries(Object.entries(m.elements).filter(([, e]) => e.kind === "determination"));
  return audienceWithheld({ ...m, elements });
}

export function showcaseSharedOnlySheet(m: ModelState): Command[] {
  const outside = projectModelForAudience(m).elements[RPZ_DECISION];
  const decision = outside?.kind === "determination" ? outside.determination : undefined;
  // The example reads decisions only, so the sheet counts what the shared view leaves out of them.
  const withheld = sharedOnlyDecisionNotes(m);
  const notes = `${withheld.notes} private note${withheld.notes === 1 ? "" : "s"} on ${withheld.records} decision${withheld.records === 1 ? "" : "s"}`;
  return [
    { type: "create_sheet", sheetId: SHARED_ONLY_SHEET_ID, number: "G-925", name: "SHARED-VIEW DRAFTING", discipline: "general", group: "General", sortOrder: 925, titleBlock: "ansi_b_mutinybim" },
    { type: "add_drawing_item", itemId: "g925-frame", ownerId: SHARED_ONLY_SHEET_ID, shape: "rect", points: [{ x: 15, y: 15 }, { x: 345, y: 150 }] },
    {
      type: "create_text_note", itemId: "note-g925-shared-only", ownerId: SHARED_ONLY_SHEET_ID, at: { x: 22, y: 22 }, width: 315, textSize: 2.8,
      paragraphs: [
        { runs: [{ text: "DRAFT FROM THE SHARED VIEW ONLY", bold: true }] },
        { runs: [{ text: "A script that declares reads: { sharedOnly: true } reads the model as an owner or a permit reviewer sees it. The host leaves every private note out of what the script reads, even when the person running it may read them. Asking for private notes in the script changes nothing." }] },
        { runs: [{ text: "" }] },
        { runs: [{ text: "WHAT THE SCRIPT READS FOR RPZ-1", bold: true }] },
        { runs: [{ text: decision ? `${decision.value}. ${decision.publicNote ?? "No public note recorded."}` : "The RPZ-1 decision is not on this model." }] },
        { runs: [{ text: "" }] },
        { runs: [{ text: "WHAT THE SHARED VIEW LEAVES OUT", bold: true }] },
        { runs: [{ text: `${notes}. A script that reads the decisions can count them with documents.audienceWithheld. It never sees their text.` }] },
        { runs: [{ text: "" }] },
        { runs: [{ text: "Run the shared-only-draft example to draft for an outside reader. Its report lists public notes by page. For the next page pass next as start. The private-note count covers all decisions." }] },
      ],
    },
  ];
}
