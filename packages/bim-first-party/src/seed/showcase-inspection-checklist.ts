// SPDX-License-Identifier: Apache-2.0
import { checklistScheduleDefinition, type ChecklistTemplate, type Command, type ModelState } from "@permitzip/bim-kernel";
import { CHECKLIST_ROLLUP_SHEET_ID, checklistRollupSheetOptions } from "@permitzip/bim-kernel/calc-sheets";
import { INSTALL_PROGRESS_MEP_STAGE, INSTALL_PROGRESS_ON, INSTALL_PROGRESS_SHELL_STAGE } from "./showcase-install-progress";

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

export const STAGE_GRID_CHECKLIST_SHEET = "sheet-g967-stage-grid-checklist";
export const STAGE_GRID_CHECKLIST_VIEW = "view-g967-stage-grid-checklist";

/**
 * The template G-967 prints: Building B's mechanical equipment in the 2B MEP
 * construction stage, at the crossings of grid line D3 with DC and DD.
 * Illustrative wording, not copied from any standard.
 */
export const STAGE_GRID_CHECKLIST_TEMPLATE: ChecklistTemplate = {
  name: "Building B MEP rough-in at D3/DC and D3/DD — mechanical equipment",
  filter: { classes: ["mep.mechanical_equipment"], levels: ["L1"], stages: ["stage-campus-b-mep"], grids: ["D3/DC", "D3/DD"] },
  items: ["Set as shown", "Chilled water connected", "Drain trapped", "Labelled"],
};

/**
 * G-967: the same checklist schedule narrowed to one construction stage and
 * two grid locations, the walk a foreman makes along grid line D3 while the
 * stage is under way. A grid location is the crossing of two grid lines
 * nearest the unit, where both are drawn. The view stores the stage's id
 * and the crossings' names, never rows: a unit moved to another bay, or put
 * in another stage, leaves the print. Run after Building B's MEP stage is
 * assigned.
 */
export function showcaseStageGridChecklist(model: ModelState): readonly Command[] {
  const schedule = checklistScheduleDefinition(model.elements, STAGE_GRID_CHECKLIST_TEMPLATE);
  // The data hall equipment has unbroken type names such as Magnetic-Bearing.
  // Give those words room to print in full while keeping the live checklist.
  const definition = { ...schedule, columns: schedule.columns.map(c => c.id === "type" ? { ...c, widthMm: 40 } : c) };
  const SHEET = STAGE_GRID_CHECKLIST_SHEET;
  return [
    { type: "create_view", viewId: STAGE_GRID_CHECKLIST_VIEW, name: definition.name, viewType: "schedule", props: { discipline: "general", scheduleV2: definition } },
    { type: "create_sheet", sheetId: SHEET, number: "G-967", name: "CHECKLIST BY STAGE AND GRID", discipline: "general", group: "General", sortOrder: 967, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: "note-g967-stage-grid-checklist", ownerId: SHEET, at: { x: 19, y: 21 }, width: 318, textSize: 2.5,
      paragraphs: [
        { runs: [{ text: "INSPECTION CHECKLIST BY CONSTRUCTION STAGE AND GRID LOCATION, READ FROM THE MODEL.", bold: true }] },
        { runs: [{ text: "Building B's mechanical equipment in the Phase 2B MEP stage, at grid crossings D3/DC and D3/DD. The grid location is the crossing of two grid lines nearest the unit, where both are drawn. The schedule stores the stage's id and the crossings, never rows: a unit moved to another bay or put in another stage leaves this list, and a renamed stage keeps it." }] },
        { runs: [{ text: "The checks are illustrative wording, not taken from any code or standard." }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-g967-stage-grid-checklist", sheetId: SHEET, viewId: STAGE_GRID_CHECKLIST_VIEW, center: { x: 178, y: 150 }, title: "none" },
  ];
}

export const CHECKLIST_ROLLUP_SHEET = "sheet-g968-checklist-rollup";
export const CHECKLIST_ROLLUP_BLOCK = "calc-g968-checklist-rollup";
export const CHECKLIST_ROLLUP_ON = INSTALL_PROGRESS_ON;

/**
 * The template G-968 rolls up: Building B's architectural walls and mechanical
 * equipment across its Shell and MEP construction stages, read as of
 * `CHECKLIST_ROLLUP_ON` using the same illustrative installStatus records as G-988.
 */
export const CHECKLIST_ROLLUP_TEMPLATE: ChecklistTemplate = {
  name: "Building B shell and MEP inspection rollup",
  filter: {
    classes: ["struct.beam", "struct.column", "arch.wall", "mep.mechanical_equipment"],
    stages: [INSTALL_PROGRESS_SHELL_STAGE, INSTALL_PROGRESS_MEP_STAGE],
  },
  items: ["Installed as shown", "Clearances verified", "Tagged"],
};

/**
 * G-968 (#2286, feeding #2291): a live inspection checklist rollup by level
 * and construction stage. The block stores only the template and cutoff day,
 * never counts: recording an element installed or inspected, moving it,
 * reassigning its stage, or undoing that redraws the sheet. Run after
 * `showcaseInstallProgress` has recorded Building B's illustrative status.
 */
export function showcaseChecklistRollup(): readonly Command[] {
  const SHEET = CHECKLIST_ROLLUP_SHEET;
  return [
    { type: "create_sheet", sheetId: SHEET, number: "G-968", name: "CHECKLIST ROLLUP", discipline: "general", group: "General", sortOrder: 968, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: "note-g968-checklist-rollup", ownerId: SHEET, at: { x: 19, y: 20 }, width: 318, textSize: 2.3,
      paragraphs: [
        { runs: [{ text: `INSPECTION CHECKLIST ROLLUP BY LEVEL AND CONSTRUCTION STAGE ON ${CHECKLIST_ROLLUP_ON}, READ LIVE FROM THE MODEL.`, bold: true }] },
        { runs: [{ text: "Rolls up Building B's steel framing, walls and mechanical equipment across its Shell and MEP stages: total elements, total checks, installed, inspected and not-yet-inspected counts and percents by level, by stage, and by level and stage. Counts reflect each element's recorded installed/inspected status (the illustrative records on G-988); per-check pass/fail records are not stored in the model yet." }] },
        { runs: [{ text: "The block stores only the template and day: record another element installed or inspected, or undo it, and this sheet redraws. Run it: documents.checklistRollup reads the same tables; documents.checklistRollupBlock places this live block." }] },
      ],
    },
    {
      type: "add_field_block", itemId: CHECKLIST_ROLLUP_BLOCK, sheetId: SHEET, at: { x: 19, y: 58 }, textSize: 1.5,
      block: {
        template: "Checklist rollup",
        title: `CHECKLIST ROLLUP AS OF ${CHECKLIST_ROLLUP_ON} (LIVE)`,
        calc: {
          template: CHECKLIST_ROLLUP_SHEET_ID,
          options: { ...checklistRollupSheetOptions({ template: CHECKLIST_ROLLUP_TEMPLATE, on: CHECKLIST_ROLLUP_ON }) },
        },
      },
    },
  ];
}
