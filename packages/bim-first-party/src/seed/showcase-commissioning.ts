// SPDX-License-Identifier: Apache-2.0
import { SHOWCASE_FAN_CHECKLIST } from "@permitzip/bim-pack-mechanical";
import { SHOWCASE_PUMP_CHECKLIST } from "@permitzip/bim-pack-plumbing";
import { type Command, type CommissioningTemplate } from "@permitzip/bim-kernel";
import {
  COMMISSIONING_CHECKLIST_SHEET_ID,
  COMMISSIONING_SUMMARY_SHEET_ID,
  commissioningChecklistSheetOptions,
  commissioningSummarySheetOptions,
} from "@permitzip/bim-kernel/calc-sheets";

export const COMMISSIONING_SHEET = "sheet-m710-commissioning";
export const COMMISSIONING_FAN_BLOCK = "calc-m710-fans";
export const COMMISSIONING_PUMP_BLOCK = "calc-m710-pumps";
export const COMMISSIONING_SUMMARY_SHEET = "sheet-m713-commissioning-summary";
export const COMMISSIONING_SUMMARY_BLOCK = "calc-m713-summary";

export { SHOWCASE_FAN_CHECKLIST, SHOWCASE_PUMP_CHECKLIST };

/**
 * M-710 & M-713 (#2287):
 * - M-710: commissioning checklists for the Showcase's fans and pumps as two
 *   live blocks. Each block stores only its template; every time the sheet
 *   draws it finds the units the template is for, drops steps a unit has
 *   nothing for, reads each design target live, and evaluates any recorded
 *   field results against the current target and tolerance.
 * - M-713: commissioning summary grouped by system (connected runs, electrical
 *   feeders, and Unassigned), pure counts only, read live from the model.
 *
 * Illustrative field results are recorded on EF-1 (passing within +/-10%
 * tolerance) and RP-1 (failing out of tolerance) so both sheets demonstrate
 * live target/tolerance evaluation and system-level progress counts.
 */
export function showcaseCommissioningSheet(): readonly Command[] {
  const SHEET = COMMISSIONING_SHEET;
  const SUMMARY = COMMISSIONING_SUMMARY_SHEET;
  const block = (itemId: string, x: number, title: string, template: CommissioningTemplate): Command => ({
    type: "add_field_block", itemId, sheetId: SHEET, at: { x, y: 56 }, textSize: 1.5,
    block: { template: title, title, calc: { template: COMMISSIONING_CHECKLIST_SHEET_ID, options: commissioningChecklistSheetOptions({ template }) } },
  });
  return [
    // Illustrative field test records (never design values; targets remain live from the model).
    {
      type: "record_commissioning_result",
      elementId: "ef-1",
      templateId: SHOWCASE_FAN_CHECKLIST.id,
      stepKey: "installed",
      status: "pass",
      recordedBy: "TAB Crew (illustrative)",
      recordedOn: "2026-12-20",
    },
    {
      type: "record_commissioning_result",
      elementId: "ef-1",
      templateId: SHOWCASE_FAN_CHECKLIST.id,
      stepKey: "airflow",
      status: "pass",
      measured: 295,
      unit: "cfm",
      tolerance: { percent: 10 },
      recordedBy: "TAB Crew (illustrative)",
      recordedOn: "2026-12-20",
    },
    {
      type: "record_commissioning_result",
      elementId: "rp-1",
      templateId: SHOWCASE_PUMP_CHECKLIST.id,
      stepKey: "installed",
      status: "pass",
      recordedBy: "Cx Agent (illustrative)",
      recordedOn: "2026-12-21",
    },
    {
      type: "record_commissioning_result",
      elementId: "rp-1",
      templateId: SHOWCASE_PUMP_CHECKLIST.id,
      stepKey: "flow",
      status: "fail",
      measured: 3.5,
      unit: "gpm",
      tolerance: { percent: 10 },
      recordedBy: "Cx Agent (illustrative)",
      recordedOn: "2026-12-21",
      note: "Flow below design; check balancing valve and strainer",
    },
    { type: "create_sheet", sheetId: SHEET, number: "M-710", name: "EQUIPMENT COMMISSIONING CHECKLISTS", discipline: "mechanical", group: "Mechanical", sortOrder: 710, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: "note-m710-commissioning", ownerId: SHEET, at: { x: 19, y: 20 }, width: 318, textSize: 2.3,
      paragraphs: [
        { runs: [{ text: "EQUIPMENT COMMISSIONING CHECKLISTS: FANS AND PUMPS, READ LIVE FROM THE MODEL.", bold: true }] },
        { runs: [{ text: "Each block holds one supplied template: the equipment it is for and its steps. Every time the sheet draws, it finds the units the template is for, drops steps a unit has nothing for, reads each design target live from the model, and compares any recorded field measurements against the current target and tolerance." }] },
        { runs: [{ text: "Illustrative field results are recorded on EF-1 (295 cfm, PASS within +/-10%) and RP-1 (3.5 gpm, FAIL out of tolerance). See M-713 for the live commissioning summary by system, and G-970 / schedule.assetRegister for handover commissioning status." }] },
        { runs: [{ text: "Templates and recorded measurements are illustrative, not any commissioning guideline's form." }] },
      ],
    },
    block(COMMISSIONING_FAN_BLOCK, 19, "FAN FUNCTIONAL CHECKLIST (LIVE)", SHOWCASE_FAN_CHECKLIST),
    block(COMMISSIONING_PUMP_BLOCK, 184, "PUMP FUNCTIONAL CHECKLIST (LIVE)", SHOWCASE_PUMP_CHECKLIST),
    // M-713: live commissioning summary grouped by system.
    { type: "create_sheet", sheetId: SUMMARY, number: "M-713", name: "COMMISSIONING SUMMARY", discipline: "mechanical", group: "Mechanical", sortOrder: 713, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: "note-m713-commissioning-summary", ownerId: SUMMARY, at: { x: 19, y: 20 }, width: 318, textSize: 2.4,
      paragraphs: [
        { runs: [{ text: "COMMISSIONING SUMMARY BY SYSTEM: LIVE STEP COUNTS FROM CONNECTED RUNS AND FEEDERS.", bold: true }] },
        { runs: [{ text: "This live block stores only the fan and pump templates. On every draw, it groups covered equipment by each connected duct/pipe system and electrical feeder chain, placing unlinked units in Unassigned so no unit is ever dropped." }] },
        { runs: [{ text: "Pure counts only: Tested % counts (Pass + Fail) / Steps, never a fabricated pass grade. Failed and out-of-tolerance steps are reported separately. Run documents.commissioningSummary or documents.recordCommissioningResult in a script to inspect or record results." }] },
      ],
    },
    {
      type: "add_field_block",
      itemId: COMMISSIONING_SUMMARY_BLOCK,
      sheetId: SUMMARY,
      at: { x: 19, y: 56 },
      textSize: 2.0,
      block: {
        template: "COMMISSIONING SUMMARY BY SYSTEM (LIVE)",
        title: "COMMISSIONING SUMMARY BY SYSTEM (LIVE)",
        calc: {
          template: COMMISSIONING_SUMMARY_SHEET_ID,
          options: commissioningSummarySheetOptions({ templates: [SHOWCASE_FAN_CHECKLIST, SHOWCASE_PUMP_CHECKLIST] }),
        },
      },
    },
  ];
}
