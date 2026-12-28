// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";

const FT = 304.8;
const pt = (x: number, y: number) => ({ x, y });

/** The mechanical keynote dictionary M-101 prints. */
export const KEYNOTE_TABLE_ID = "showcase:keynote_table:mechanical";
export const KEYNOTE_CHECK_SHEET = "sheet-m153";
export const KEYNOTE_CHECK_PLAN = "view-m153-studio";
/** The key whose description the M-153 copy of the dictionary words differently. */
export const KEYNOTE_CHECK_KEY = "M1";
/** What the stale copy on M-153 prints for M1. M-101 prints the current wording. */
export const KEYNOTE_STALE_M1 = "Provide manual balancing damper at branch takeoff; balance diffuser to 250 CFM.";

/**
 * M-153 (idea 15): an enlarged Level 1 mechanical plan of Design Studio 104
 * with its own keynote list. The list reads the same dictionary ID as M-101,
 * but its copy of the dictionary still words M1 the old way, so the two
 * sheets print different instructions for the same key on the same diffuser.
 * documents.checkKeynoteConsistency finds it. Run after M-101 and its keynotes.
 */
export function showcaseKeynoteConsistencySheet(): readonly Command[] {
  return [
    {
      type: "create_view",
      viewId: KEYNOTE_CHECK_PLAN,
      name: "Level 1 — Design Studio Enlarged Mechanical Plan",
      viewType: "floor_plan",
      crop: { min: pt(30 * FT, -2 * FT), max: pt(56 * FT, 16 * FT) },
      props: { level: "Level 1", scale: 24, viewTemplateId: "vt-mech-hvac" },
    },
    { type: "create_sheet", sheetId: KEYNOTE_CHECK_SHEET, number: "M-153", name: "DESIGN STUDIO KEYNOTE CROSS-CHECK", discipline: "mechanical", group: "Mechanical", sortOrder: 453 },
    { type: "place_viewport", viewportId: "vp-m153-studio", sheetId: KEYNOTE_CHECK_SHEET, viewId: KEYNOTE_CHECK_PLAN, center: { x: 260, y: 300 } },
    { type: "add_drawing_item", itemId: "ktag-m153-m1", ownerId: KEYNOTE_CHECK_PLAN, shape: "tag", points: [pt(48.5 * FT, 2.0 * FT)], tag: { elementId: "sd-1", template: "fields", fields: ["keynote"], leader: true } },
    {
      type: "add_field_block",
      itemId: "keynotes-m153",
      sheetId: KEYNOTE_CHECK_SHEET,
      at: { x: 500, y: 232 },
      textSize: 2.3,
      block: {
        template: "PLAN REFERENCE NOTES (KEYNOTES)",
        title: "PLAN REFERENCE NOTES (KEYNOTES)",
        table: {
          kind: "keynotes",
          sheetId: KEYNOTE_CHECK_SHEET,
          keyBadge: "box",
          showColumnHeaders: true,
          showGroups: true,
          graphics: { border: "box", rowDivider: "hairline", columnDivider: "hairline", headerFill: "light", titleAlign: "left", maxWidthMm: 165 },
          table: {
            id: KEYNOTE_TABLE_ID,
            revision: 1,
            name: "Mechanical Plan Reference Notes",
            keynotes: [
              { key: KEYNOTE_CHECK_KEY, text: KEYNOTE_STALE_M1, group: "Air Distribution" },
            ],
          },
        },
      },
    },
    {
      type: "create_text_note",
      itemId: "note-m153-keynote-check",
      ownerId: KEYNOTE_CHECK_SHEET,
      at: { x: 45, y: 55 },
      width: 520,
      paragraphs: [
        { runs: [{ text: "SHOWCASE: THE SAME KEYNOTE, TWO INSTRUCTIONS", bold: true }] },
        { runs: [{ text: "This enlarged plan and M-101 both tag the same Design Studio 104 supply diffuser (sd-1) with keynote M1 from the same dictionary (Mechanical Plan Reference Notes). This sheet's copy of the dictionary is stale: M-101 says to balance the diffuser to its scheduled CFM, this list says 250 CFM." }] },
        { runs: [{ text: "documents.checkKeynoteConsistency on M-101 and M-153 reports M1 with both sheets, their keynote blocks and the two texts. It compares only keys the lists print on at least two of the chosen sheets, and does not pick the right wording. The cross-sheet-keynotes script shows the check on two new sheets." }] },
      ],
    },
  ];
}
