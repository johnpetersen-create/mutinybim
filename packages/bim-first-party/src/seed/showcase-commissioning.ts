// SPDX-License-Identifier: Apache-2.0
import { SHOWCASE_FAN_CHECKLIST } from "@permitzip/bim-pack-mechanical";
import { SHOWCASE_PUMP_CHECKLIST } from "@permitzip/bim-pack-plumbing";
import { type Command, type CommissioningTemplate } from "@permitzip/bim-kernel";
import { COMMISSIONING_CHECKLIST_SHEET_ID, commissioningChecklistSheetOptions } from "@permitzip/bim-kernel/calc-sheets";

export const COMMISSIONING_SHEET = "sheet-m710-commissioning";
export const COMMISSIONING_FAN_BLOCK = "calc-m710-fans";
export const COMMISSIONING_PUMP_BLOCK = "calc-m710-pumps";

export { SHOWCASE_FAN_CHECKLIST, SHOWCASE_PUMP_CHECKLIST };

/**
 * M-710: commissioning checklists for the Showcase's fans and pumps, as two
 * live blocks. Each block stores only its template; every time the sheet draws
 * it finds the units the template is for, drops the steps a unit has nothing
 * for and reads each design target from the model. Nothing read is written at
 * seed time: change EF-1's airflow and the sheet prints the new target.
 */
export function showcaseCommissioningSheet(): readonly Command[] {
  const SHEET = COMMISSIONING_SHEET;
  const block = (itemId: string, x: number, title: string, template: CommissioningTemplate): Command => ({
    type: "add_field_block", itemId, sheetId: SHEET, at: { x, y: 56 }, textSize: 1.5,
    block: { template: title, title, calc: { template: COMMISSIONING_CHECKLIST_SHEET_ID, options: commissioningChecklistSheetOptions({ template }) } },
  });
  return [
    { type: "create_sheet", sheetId: SHEET, number: "M-710", name: "EQUIPMENT COMMISSIONING CHECKLISTS", discipline: "mechanical", group: "Mechanical", sortOrder: 710, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: "note-m710-commissioning", ownerId: SHEET, at: { x: 19, y: 20 }, width: 318, textSize: 2.4,
      paragraphs: [
        { runs: [{ text: "EQUIPMENT COMMISSIONING CHECKLISTS: FANS AND PUMPS, READ FROM THE MODEL.", bold: true }] },
        { runs: [{ text: "Each block holds one supplied template: the equipment it is for and its steps. Every time the sheet draws, it finds the units the template is for, drops the steps a unit has nothing for (no controls connector, no drive stated) and lists them with the reason, and reads each design target from the unit's type. A target the model does not hold prints MISSING; a value with no stated unit says so." }] },
        { runs: [{ text: "RTU-1's own field checklist stays with its controls (M-701). Run it: documents.commissioningChecklist reads the same rows; the commissioning-checklist example places a block like these." }] },
        { runs: [{ text: "Templates are illustrative, not any commissioning guideline's form. Targets are design values, not field results." }] },
      ],
    },
    block(COMMISSIONING_FAN_BLOCK, 19, "FAN FUNCTIONAL CHECKLIST (LIVE)", SHOWCASE_FAN_CHECKLIST),
    block(COMMISSIONING_PUMP_BLOCK, 184, "PUMP FUNCTIONAL CHECKLIST (LIVE)", SHOWCASE_PUMP_CHECKLIST),
  ];
}
