// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";
import { COMPARTMENT_SHEET_ID } from "@permitzip/bim-pack-architecture";

export const COMPARTMENT_SHOWCASE_SHEET = "sheet-a1156";
/** Two compartments over rooms the data center already has: its office and break room, and the halls beside them. */
export const SHOWCASE_COMPARTMENTS = ["zone-a1156-ops", "zone-a1156-halls"] as const;
/** Example hours, and the sheet says so. */
export const COMPARTMENT_LIMITS = { wallHours: 2, openingHours: 1.5, skipOutside: true };
const PLAN = "view-a1156-plan";

export function showcaseCompartments(): readonly Command[] {
  return [
    { type: "create_zone", zoneId: SHOWCASE_COMPARTMENTS[0], name: "Operations office", purpose: "fire_area", spaceIds: ["sp-219a", "sp-219b"] },
    { type: "create_zone", zoneId: SHOWCASE_COMPARTMENTS[1], name: "Operations support", purpose: "fire_area", spaceIds: ["sp-217", "sp-218"] },
    {
      type: "create_view", viewId: PLAN, name: "Compartment plan", viewType: "floor_plan", crop: { min: { x: 62_500, y: -1500 }, max: { x: 71_500, y: 8500 } },
      props: { level: "Level 1", discipline: "architecture", scale: 96, detailLevel: "medium", phaseId: "phase-2-data-center", phaseFilterId: "pf-complete", hiddenCategories: ["grids", "part_marks", "run_labels", "electrical_devices", "lighting_fixtures"] },
    },
    { type: "create_sheet", sheetId: COMPARTMENT_SHOWCASE_SHEET, number: "A-1156", name: "FIRE COMPARTMENTS", discipline: "architecture", group: "Architectural", sortOrder: 1156, titleBlock: "ansi_b_mutinybim" },
    { type: "place_viewport", viewportId: "vp-a1156-plan", sheetId: COMPARTMENT_SHOWCASE_SHEET, viewId: PLAN, center: { x: 95, y: 82 }, scale: 96 },
    {
      type: "create_text_note", itemId: "note-a1156", ownerId: COMPARTMENT_SHOWCASE_SHEET, at: { x: 22, y: 180 }, width: 145, textSize: 2.2,
      paragraphs: [
        { runs: [{ text: "NAMED COMPARTMENTS, AND WHAT IS MODELED ROUND THEM", bold: true }] },
        { runs: [{ text: "Someone put each room in its compartment. The table reads the walls, doors and ratings each time this sheet draws. Change a wall's type and it changes." }] },
        { runs: [{ text: "The hours are examples. Use the ones from your own code analysis. Walls with no room beyond them are listed and not compared." }] },
        { runs: [{ text: "Rooms 217 and 218 were typed in as outlines, so their walls can't be told apart. The table says so instead of passing them." }] },
        { runs: [{ text: "Run the example fire-compartments, or call building.compartmentReport(ctx, spec)." }] },
      ],
    },
    {
      type: "add_field_block", itemId: "calc-a1156", sheetId: COMPARTMENT_SHOWCASE_SHEET, at: { x: 182, y: 20 }, textSize: 1.8,
      block: { template: "Compartments", title: "COMPARTMENTS (LIVE)", calc: { template: COMPARTMENT_SHEET_ID, options: { ids: SHOWCASE_COMPARTMENTS.join(", "), ...COMPARTMENT_LIMITS } } },
    },
  ] as readonly Command[];
}
