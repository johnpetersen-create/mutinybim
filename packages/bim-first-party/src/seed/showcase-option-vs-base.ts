// SPDX-License-Identifier: Apache-2.0
import type { Command, CompareToBaseInterface } from "@permitzip/bim-kernel";
import { OPTION_VS_BASE_SHEET_ID, optionVsBaseSheetOptions, type OptionVsBaseOption } from "@permitzip/bim-pack-architecture";

/**
 * G-978: design options against the base they start from (#2353). Two
 * service layouts start from the Showcase as it stands: the west one widens
 * the main entry door D101 and renames reception for deliveries, the east one
 * renames the studio for dispatch. The table is a live calculation block: each
 * time the sheet is drawn, the base is the model as it is now and each option
 * is worked again, so an edit to a reviewed element reprints it and an undo
 * prints it as before. It lists what each option changed by field group and
 * which interface group (the receiving route, the east studio) each touches.
 * `branches.compareToBase` does the same against saved option branches.
 */

export const OPTION_VS_BASE_SHEET = "sheet-g978-option-vs-base";
export const OPTION_VS_BASE_BLOCK = "calc-g978-option-vs-base";
export const OPTION_VS_BASE_NOTE = "note-g978-option-vs-base";

export const OPTION_VS_BASE_IDS = ["sp-103", "d-101", "w-l1-s-west", "sp-104"] as const;
export const OPTION_VS_BASE_INTERFACES: readonly CompareToBaseInterface[] = [
  { id: "route", label: "Receiving route", elementIds: ["sp-103", "d-101", "w-l1-s-west"] },
  { id: "studio", label: "East studio", elementIds: ["sp-104"] },
];
export const OPTION_VS_BASE_OPTIONS: readonly OptionVsBaseOption[] = [
  {
    id: "west", title: "West service layout",
    commands: [
      { type: "set_opening_size", elementIds: ["d-101"], widthMm: 2400 },
      { type: "edit_space", spaceId: "sp-103", name: "RECEIVING & BREAK" },
    ],
  },
  {
    id: "east", title: "East service layout",
    commands: [{ type: "edit_space", spaceId: "sp-104", name: "DESIGN & DISPATCH" }],
  },
];

/** The sheet, its note and the live block. */
export function showcaseOptionVsBaseSheet(): readonly Command[] {
  return [
    { type: "create_sheet", sheetId: OPTION_VS_BASE_SHEET, number: "G-978", name: "OPTION CHANGES", discipline: "general", group: "General", sortOrder: 978, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: OPTION_VS_BASE_NOTE, ownerId: OPTION_VS_BASE_SHEET, at: { x: 19, y: 20 }, width: 120, textSize: 2.5,
      paragraphs: [
        { runs: [{ text: "SHOWCASE: DESIGN OPTIONS AGAINST THEIR BASE", bold: true }] },
        { runs: [{ text: "Two service layouts start from the same base. West widens the main entry door D101 to 2400 mm and renames reception for deliveries. East renames the studio for dispatch." }] },
        { runs: [{ text: "The table is live. The base is the model as it stands; each option is worked on it again every time the sheet draws. It lists what each option adds, removes and changes, by field group, and which interface group it touches." }] },
        { runs: [{ text: "Field groups only, never values. An element either side can't read, or one that is another kind on one side, says \"not compared\" and why. An interface group with such a member reads unresolved, never untouched." }] },
        { runs: [{ text: "Rename reception to RECEIVING & BREAK in the model and the west option no longer changes it. Undo and the sheet prints as before." }] },
        { runs: [{ text: "ON SAVED BRANCHES", bold: true }] },
        { runs: [{ text: "Save the base, branch each option from that saved revision and save each. branches.compareToBase(ctx) with reads.compareToBase compares them the same way; branches.compareToBaseMetrics(ctx) with metrics: true feeds comparable branches into energy, quantities, first cost and A1–A3 embodied carbon using your own in-memory books. A branch made from another revision, saved again since, or not yours to read is reported, not compared. See compare-to-base and compare-to-base-metrics." }] },
      ],
    },
    {
      type: "add_field_block", itemId: OPTION_VS_BASE_BLOCK, sheetId: OPTION_VS_BASE_SHEET, at: { x: 150, y: 20 }, textSize: 1.9,
      block: {
        template: "Design options against their base", title: "DESIGN OPTIONS AGAINST THEIR BASE",
        calc: { template: OPTION_VS_BASE_SHEET_ID, options: optionVsBaseSheetOptions(OPTION_VS_BASE_OPTIONS, OPTION_VS_BASE_IDS, OPTION_VS_BASE_INTERFACES) },
      },
    },
  ];
}
