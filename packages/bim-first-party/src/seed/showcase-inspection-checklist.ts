// SPDX-License-Identifier: Apache-2.0
import { checklistScheduleDefinition, type ChecklistTemplate, type Command, type ModelState } from "@permitzip/bim-kernel";

export const INSPECTION_CHECKLIST_SHEET = "sheet-g986-inspection-checklist";
export const INSPECTION_CHECKLIST_VIEW = "view-g986-inspection-checklist";

/**
 * The template G-986 prints: Level 1's dampers, four checks before the
 * ceiling closes. Illustrative wording, not copied from any standard.
 */
export const INSPECTION_CHECKLIST_TEMPLATE: ChecklistTemplate = {
  name: "Level 1 above-ceiling checklist — dampers",
  filter: { classes: ["mep.duct_accessory"], families: ["Fire damper", "Volume damper"], levels: ["Level 1"] },
  items: ["Installed as shown", "Access door within reach", "Blade moves freely", "Tagged"],
};

/**
 * G-986: an inspection checklist generated from the model. A live checklist
 * schedule (the one `documents.checklistSchedule` creates) lists every fire
 * and volume damper on Level 1, with its tag, type, room and the sheet that
 * shows it, and a box per check. The view stores the template, never rows:
 * a damper added, moved or retagged changes the print. Run after the
 * dampers and the mechanical plans are placed.
 */
export function showcaseInspectionChecklist(model: ModelState): readonly Command[] {
  const definition = checklistScheduleDefinition(model.elements, INSPECTION_CHECKLIST_TEMPLATE);
  const SHEET = INSPECTION_CHECKLIST_SHEET;
  return [
    { type: "create_view", viewId: INSPECTION_CHECKLIST_VIEW, name: definition.name, viewType: "schedule", props: { discipline: "general", scheduleV2: definition } },
    { type: "create_sheet", sheetId: SHEET, number: "G-986", name: "INSPECTION CHECKLIST", discipline: "general", group: "General", sortOrder: 986, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: "note-g986-inspection-checklist", ownerId: SHEET, at: { x: 19, y: 21 }, width: 318, textSize: 2.5,
      paragraphs: [
        { runs: [{ text: "INSPECTION CHECKLIST: LEVEL 1 DAMPERS, BEFORE THE CEILING CLOSES, READ FROM THE MODEL.", bold: true }] },
        { runs: [{ text: "One row per fire or volume damper on Level 1. Tag, type, room (found by location) and the sheet whose plan shows it come from the model each time this sheet draws; tick a box per check on paper or a tablet. NO ROOM or NO SHEET means the model has none, never a guess. The inspection checklist example reads the same dampers as one row per damper per check." }] },
        { runs: [{ text: "The checks are illustrative wording, not taken from any code or standard." }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-g986-inspection-checklist", sheetId: SHEET, viewId: INSPECTION_CHECKLIST_VIEW, center: { x: 178, y: 150 }, title: "none" },
  ];
}
