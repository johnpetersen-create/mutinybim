// SPDX-License-Identifier: Apache-2.0
import { type Command, type Vec2 } from "@permitzip/bim-kernel";
import { PLANT_LIST_SHEET_ID } from "@permitzip/bim-pack-civil";
import { PLANTING_BED } from "./showcase-planting-layout";

/** C-124: the plants standing in the south parking island, counted and compared with a plant list. */
const FT = 304.8;
const at = (x: number, y: number): Vec2 => ({ x: x * FT, y: y * FT });
export const PLANT_LIST_SHEET = "sheet-c124-plant-list";
/** The list to compare with. It asks for two more grasses than are placed, so the sheet shows a difference. */
export const PLANT_LIST_EXPECTED = "AR-1=1, IG-3=6, MC=9";
const PLAN = "view-c124-plan";

export function showcasePlantList(): readonly Command[] {
  return [
    {
      type: "create_view", viewId: PLAN, name: "Island plant count plan", viewType: "floor_plan", crop: { min: at(12, -40), max: at(40, -10) },
      props: { level: "Level 1", scale: 96, discipline: "civil", phaseId: "phase-2-data-center", phaseFilterId: "pf-complete", hiddenCategories: ["grids", "electrical_devices", "electrical_equipment", "lighting_fixtures", "air_terminal", "run_labels"] },
    },
    { type: "create_sheet", sheetId: PLANT_LIST_SHEET, number: "C-124", name: "PLANT LIST CHECK", discipline: "civil", group: "Civil", sortOrder: 124, titleBlock: "ansi_b_mutinybim" },
    { type: "place_viewport", viewportId: "vp-c124-plan", sheetId: PLANT_LIST_SHEET, viewId: PLAN, center: { x: 95, y: 72 } },
    {
      type: "add_field_block", itemId: "block-c124", sheetId: PLANT_LIST_SHEET, at: { x: 182, y: 20 }, textSize: 1.8,
      block: { template: "Plant list", title: "SOUTH ISLAND: PLANTS (LIVE)", calc: { template: PLANT_LIST_SHEET_ID, options: { beds: PLANTING_BED, expected: PLANT_LIST_EXPECTED } } },
    },
    {
      type: "create_text_note", itemId: "note-c124", ownerId: PLANT_LIST_SHEET, at: { x: 22, y: 150 }, width: 145, textSize: 2.2,
      paragraphs: [
        { runs: [{ text: "A PLANT LIST, CHECKED AGAINST THE PLANTS", bold: true }] },
        { runs: [{ text: `The table counts the plants standing in this bed each time the sheet draws, and compares them with the list ${PLANT_LIST_EXPECTED}. That list is an example and asks for two more MC than are placed. Move, add or delete a plant and the table changes.` }] },
        { runs: [{ text: "A name, size or container a plant doesn't state stays blank and is listed. It is never taken from the drawn symbol." }] },
        { runs: [{ text: "Run the example plant-list, or call civil.plantList(ctx, spec)." }] },
      ],
    },
  ];
}
