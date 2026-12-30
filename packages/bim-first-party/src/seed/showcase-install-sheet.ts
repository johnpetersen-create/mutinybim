// SPDX-License-Identifier: Apache-2.0
import type { Command, ModelState } from "@permitzip/bim-kernel";
import {
  INSTALL_SEQUENCE_SHEET_ID,
  installSequenceSheetOptions,
  installStepPictures,
  type InstallSequenceInput,
} from "@permitzip/bim-kernel/calc-sheets";

/**
 * M-730: RTU-1's install sheet (#2288). Three steps a person wrote, each
 * naming the elements it installs and a short instruction, as a live block:
 * every step's parts list is read from the model each time the sheet draws or
 * prints, and its CHECK rows list anything that doesn't add up (a step element
 * that isn't a member, a member no step names, one named twice, one deleted).
 * Beside it, one isometric per step shows the unit as it stands once that
 * step is done: earlier steps are greyed, the step's own elements are in ink
 * and hatched, so they read on a black and white print, and later steps are
 * hidden. Nothing here proposes the order.
 */
export const INSTALL_SHEET = "sheet-m730-install-rtu-1";
export const INSTALL_SHEET_BLOCK = "block-m730-install-sequence";
export const INSTALL_SHEET_VIEW_PREFIX = "view-m730-install-step-";

/** RTU-1, its supply and return drops to the first elbow under the roof, and its disconnect on the parapet. */
export const INSTALL_SHEET_INPUT: InstallSequenceInput = {
  assembly: "RTU-1",
  members: ["rtu-1", "sa-main-s1", "sa-main-f1", "ra-curb-s1", "ra-curb-f1", "disc-rtu-1"],
  steps: [
    { title: "Set the unit on its curb", elements: ["rtu-1"], note: "Lift onto the curb and check the gasket all round. Level the unit before fixing it." },
    { title: "Connect supply and return", elements: ["sa-main-s1", "sa-main-f1", "ra-curb-s1", "ra-curb-f1"], note: "Seal both curb joints. Support each drop at its elbow." },
    { title: "Mount the disconnect", elements: ["disc-rtu-1"], note: "On the east parapet, within sight of the unit. Verify the working space for the voltage and facing surface. Keep it clear." },
  ],
};

/** Sheet M-730: the live install sequence block and one picture per step. Run after RTU-1, its ducts and its disconnect are placed. */
export function showcaseInstallSheet(model: ModelState): readonly Command[] {
  const options = installSequenceSheetOptions(INSTALL_SHEET_INPUT);
  if ("refused" in options) throw new Error(`showcase: M-730 ${options.refused}`);
  const plan = installStepPictures(model, INSTALL_SHEET_INPUT, "M-730");
  if (!plan) throw new Error("showcase: M-730 needs RTU-1's elements in the model");
  const pictures = plan.steps.flatMap((step): Command[] => {
    const viewId = `${INSTALL_SHEET_VIEW_PREFIX}${step.number}`;
    const { center } = step;
    return [
      { type: "create_3d_view", viewId, name: step.name, cropBox: plan.cropBox, lookFrom: "south_west", projection: "orthographic", showCropBox: false },
      { type: "set_view_properties", viewId, props: { discipline: "mechanical", detailLevel: "fine", scale: plan.scale, ...(step.hidden.length > 0 ? { hiddenElementIds: [...step.hidden] } : {}), ...(step.greyed.length > 0 ? { halftoneElementIds: [...step.greyed] } : {}), ...(step.hatched.length > 0 ? { hatchedElementIds: [...step.hatched] } : {}) } },
      { type: "place_viewport", viewportId: `vp-m730-install-step-${step.number}`, sheetId: INSTALL_SHEET, viewId, center, scale: plan.scale },
    ];
  });
  return [
    { type: "create_sheet", sheetId: INSTALL_SHEET, number: "M-730", name: "INSTALL SHEET: RTU-1 ON ITS CURB", discipline: "mechanical", group: "Mechanical", sortOrder: 445 },
    {
      // Live: the block stores the steps a person wrote, never the parts it read.
      type: "add_field_block", itemId: INSTALL_SHEET_BLOCK, sheetId: INSTALL_SHEET, at: { x: 19, y: 30 }, textSize: 2.2,
      block: { template: "Install sequence", title: "INSTALL SEQUENCE: RTU-1 (LIVE FROM THE MODEL)", calc: { template: INSTALL_SEQUENCE_SHEET_ID, options: { ...options } } },
    },
    ...pictures,
    {
      type: "create_text_note", itemId: "note-m730-install-sheet", ownerId: INSTALL_SHEET, at: { x: 335, y: 400 }, width: 400, textSize: 2.4,
      paragraphs: [
        { runs: [{ text: "SHOWCASE: AN INSTALL SHEET PER ASSEMBLY", bold: true }] },
        { runs: [{ text: "The steps are data a person wrote: each names the elements it installs and says what to do in plain words. The parts list under each step is read from the model each time this sheet draws or prints, so resizing a duct or retyping the unit changes it." }] },
        { runs: [{ text: "Each picture shows RTU-1 once that step is done: what earlier steps put in is greyed, the step's own elements are in ink and hatched, so the step reads on a black and white print, and later steps are hidden. CHECK lists a step element that isn't part of the assembly, a member no step names, one named twice or one no longer in the model." }] },
        { runs: [{ text: "Script: documents.installSequence reads the steps; documents.installSheet makes a sheet like this one. See the install-sheet example." }] },
      ],
    },
  ];
}
