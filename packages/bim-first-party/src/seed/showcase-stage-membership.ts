// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";
import { STAGE_MEMBERSHIP_SHEET_ID, stageMembershipSheetOptions } from "@permitzip/bim-kernel/calc-sheets";

/**
 * G-995: which construction stage some elements of the Showcase 4D plan are
 * in (#2350). Three erosion and sediment control elements from the E&SC
 * stages, and one silt fence with no stage.
 *
 * A live calculation block (`kernel.stage_membership`): it stores only the
 * element ids and reads their stage records each time the sheet draws or
 * prints, so moving an element to another stage, renaming or rescheduling a
 * stage, or the undo of either changes the print. It is the model as it
 * stands: saved revisions live in a model server's history, which a sheet
 * can't read while it draws. The Versions panel (select these elements) and
 * `schedule.stageAt` read the same rows at a saved revision.
 */
export const STAGE_MEMBERSHIP_SHEET = "sheet-g995-stage-membership";
export const STAGE_MEMBERSHIP_BLOCK = "block-g995-stage-membership";
/** Limit of disturbance and construction entrance (Stage 1), permanent seeding (Stage 2), a silt fence (no stage). */
export const STAGE_MEMBERSHIP_IDS = ["esc-lod-1", "esc-ce-1", "esc-ps-1", "fl-esc-sf-south"] as const;

/** Sheet G-995: what the table shows, and the live stage block. */
export function showcaseStageMembershipSheet(): Command[] {
  return [
    { type: "create_sheet", sheetId: STAGE_MEMBERSHIP_SHEET, number: "G-995", name: "SELECTED STAGES", discipline: "general", group: "Coordination", sortOrder: 995, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: "note-g995-stage-membership", ownerId: STAGE_MEMBERSHIP_SHEET, at: { x: 19, y: 21 }, width: 300, textSize: 2.5,
      paragraphs: [
        { runs: [{ text: "CONSTRUCTION STAGE OF FOUR SITE ELEMENTS", bold: true }] },
        { runs: [{ text: "The limit of disturbance and the construction entrance are built in E&SC Stage 1, the permanent seeding in Stage 2, and the south silt fence has no stage. The table reads each element's stage and the stage's name, order and planned dates each time the sheet draws or prints, so moving an element to another stage, or its undo, changes the table." }] },
        { runs: [{ text: "This is the model as it stands. Saved revisions are kept in a model server's history, which a sheet can't read while it draws. To see the stage these elements were in at a saved revision, select them and open Versions, or run the stage-at example (schedule.stageAt). Neither restores a version." }] },
      ],
    },
    {
      // Live: the block stores the element ids only, nothing it read.
      type: "add_field_block", itemId: STAGE_MEMBERSHIP_BLOCK, sheetId: STAGE_MEMBERSHIP_SHEET, at: { x: 19, y: 72 }, textSize: 2.6,
      block: {
        template: "Construction stage of elements", title: "CONSTRUCTION STAGE (LIVE FROM THE MODEL)",
        calc: { template: STAGE_MEMBERSHIP_SHEET_ID, options: { ...stageMembershipSheetOptions(STAGE_MEMBERSHIP_IDS) } },
      },
    },
  ];
}
