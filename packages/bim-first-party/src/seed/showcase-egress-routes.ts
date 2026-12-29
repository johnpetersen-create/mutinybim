// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";
import { EGRESS_ROUTE_SHEET_ID } from "@permitzip/bim-pack-architecture";

export const EGRESS_ROUTE_SHOWCASE_SHEET = "sheet-a1150";
const UP = "view-a1150-upper", DOWN = "view-a1150-lower";
/** The main building's ways out, named by hand. Widths are examples, and the two ground surfaces are set aside because they lie under the floor. */
export const EGRESS_ROUTE_OPTIONS = {
  routes: "Conference: 201 > stair-main > D107; Studio front: 104 > D104 > D107; Studio side: 104 > D104 > D105",
  widthMm: 863.6, doorWidthMm: 812.8, setAside: "gs-existing-grade, s618-undisturbed",
};

export function showcaseEgressRoutes(): readonly Command[] {
  const plan = (viewId: string, name: string, level: string, also: readonly string[] = []) => ({
    type: "create_view", viewId, name, viewType: "floor_plan", crop: { min: { x: -500, y: -500 }, max: { x: 17_800, y: 9200 } },
    props: { level, discipline: "architecture", scale: 128, showReferenceDisciplines: [], hiddenCategories: ["grids", "run_labels", "part_marks", "electrical_devices", "electrical_equipment", "lighting_fixtures", "air_terminal", "explicit_tags", ...also], showClearanceLabels: false },
  });
  return [
    plan(UP, "Egress routes, upper floor", "Level 2", ["opening_tags"]),
    plan(DOWN, "Egress routes, ground floor", "Level 1"),
    { type: "create_sheet", sheetId: EGRESS_ROUTE_SHOWCASE_SHEET, number: "A-1150", name: "EGRESS ROUTES", discipline: "architecture", group: "Architectural", sortOrder: 1150, titleBlock: "ansi_b_mutinybim" },
    { type: "place_viewport", viewportId: "vp-a1150-upper", sheetId: EGRESS_ROUTE_SHOWCASE_SHEET, viewId: UP, center: { x: 98, y: 60 }, scale: 128 },
    { type: "place_viewport", viewportId: "vp-a1150-lower", sheetId: EGRESS_ROUTE_SHOWCASE_SHEET, viewId: DOWN, center: { x: 98, y: 160 }, scale: 128 },
    {
      type: "create_text_note", itemId: "note-a1150", ownerId: EGRESS_ROUTE_SHOWCASE_SHEET, at: { x: 182, y: 190 }, width: 155, textSize: 2.2,
      paragraphs: [
        { runs: [{ text: "WAYS OUT, NAMED STOP BY STOP", bold: true }] },
        { runs: [{ text: "Someone named each route's room, doors and stair. The table walks each stretch and measures it each time this sheet draws, or says what is in the way." }] },
        { runs: [{ text: "The conference room's way out is closed by the sofa at the top of the stair. Move it and the table changes." }] },
        { runs: [{ text: "The widths are examples. No code is applied. Run the example egress-routes, or call building.egressRoutes(ctx, spec)." }] },
      ],
    },
    {
      type: "add_field_block", itemId: "calc-a1150", sheetId: EGRESS_ROUTE_SHOWCASE_SHEET, at: { x: 182, y: 20 }, textSize: 1.8,
      block: { template: "Egress routes", title: "EGRESS ROUTES (LIVE)", calc: { template: EGRESS_ROUTE_SHEET_ID, options: EGRESS_ROUTE_OPTIONS } },
    },
  ] as readonly Command[];
}
