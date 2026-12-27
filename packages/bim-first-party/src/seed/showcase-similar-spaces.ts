// SPDX-License-Identifier: Apache-2.0
import { builtinFormTemplate, type Command } from "@permitzip/bim-kernel";

export const SIMILAR_SPACES_SHOWCASE_SHEET = "sheet-g965-similar-spaces";
export const SIMILAR_SPACES_SHOWCASE_VIEW = "view-g965-similar-spaces";
/** The query: Building B's office 219A, a room made from its walls with one door. */
export const SIMILAR_SPACES_SHOWCASE_QUERY = "sp-219a";

/** G-965 compares the campus's rooms with 219A, live from the model each time it is drawn. */
export function showcaseSimilarSpacesSheet(): Command[] {
  const kind = "architecture.similar_spaces";
  const SHEET = SIMILAR_SPACES_SHOWCASE_SHEET;
  return [
    {
      type: "create_view", viewId: SIMILAR_SPACES_SHOWCASE_VIEW, name: "Rooms like 219A", viewType: "schedule",
      props: { discipline: "architecture", formSchedule: { kind, elementId: SIMILAR_SPACES_SHOWCASE_QUERY, template: builtinFormTemplate(kind), textSizeMm: 1.8 } },
    },
    { type: "create_sheet", sheetId: SHEET, number: "G-965", name: "ROOMS LIKE THIS ONE", discipline: "general", group: "General", sortOrder: 965, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: "note-g965-similar-spaces", ownerId: SHEET, at: { x: 19, y: 21 }, width: 310, textSize: 2.5,
      paragraphs: [
        { runs: [{ text: "ROOMS LIKE THIS ONE: THE CAMPUS'S ROOMS COMPARED WITH OFFICE 219A, PROPERTY BY PROPERTY.", bold: true }] },
        { runs: [{ text: "Each room is compared on use, floor area, aspect (long side over short side of the smallest rectangle around it), ceiling height, exterior wall length and doors. Each cell gives the room's value and how close it is, 1 being the same. A property a room can't give is marked MISSING with the reason in the script read, and counts as no match. MATCH is the weighted mean, here with every weight 1; there is no hidden score." }] },
        { runs: [{ text: "Only rooms made from their walls give exterior wall length and doors. The last column lists the wall types, part types and open questions a room has that 219A hasn't. Room 219, which 219A sits inside, is left out. Run it with your own weights: building.similarSpaces (example similar-spaces)." }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-g965-similar-spaces", sheetId: SHEET, viewId: SIMILAR_SPACES_SHOWCASE_VIEW, center: { x: 176, y: 120 }, title: "none" },
  ];
}
