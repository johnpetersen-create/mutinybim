// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";
import { RATED_CROSSING_SHEET_ID } from "@permitzip/bim-pack-architecture";

export const RATED_CROSSING_SHOWCASE_SHEET = "sheet-a1147";
/** The data center's 2-hour gallery wall, and the 2-hour core wall of the first building. */
export const SHOWCASE_RATED_HOSTS = ["w-dh-gallery", "w-l1-core"] as const;
export const FIRESTOP_NOTE_KEY = "fire.firestop_note";
/** Example notes on a sleeve and a pipe. They name no product and no listing. */
const NOTES: Readonly<Record<string, string>> = {
  "gas-opening-w-l1-core": "Example note 1",
  "dcw-main-s7": "Example note 2",
};
const PLAN = "view-a1147-plan";

export function showcaseRatedCrossings(): readonly Command[] {
  return [
    ...Object.entries(NOTES).map(([id, note]) => ({ type: "set_element_values", elementIds: [id], values: { [FIRESTOP_NOTE_KEY]: note } })),
    {
      type: "create_view", viewId: PLAN, name: "Rated gallery wall plan", viewType: "floor_plan", crop: { min: { x: 34_000, y: 13_500 }, max: { x: 57_500, y: 18_500 } },
      props: { level: "Level 1", discipline: "mechanical", scale: 192, detailLevel: "medium", phaseId: "phase-2-data-center", phaseFilterId: "pf-complete", hiddenCategories: ["grids", "part_marks", "run_labels", "electrical_devices", "lighting_fixtures"] },
    },
    { type: "create_sheet", sheetId: RATED_CROSSING_SHOWCASE_SHEET, number: "A-1147", name: "RATED CROSSINGS", discipline: "architecture", group: "Architectural", sortOrder: 1147, titleBlock: "ansi_b_mutinybim" },
    { type: "place_viewport", viewportId: "vp-a1147-plan", sheetId: RATED_CROSSING_SHOWCASE_SHEET, viewId: PLAN, center: { x: 95, y: 50 }, scale: 192 },
    {
      type: "create_text_note", itemId: "note-a1147", ownerId: RATED_CROSSING_SHOWCASE_SHEET, at: { x: 22, y: 110 }, width: 145, textSize: 2.2,
      paragraphs: [
        { runs: [{ text: "WHAT GOES THROUGH A FIRE-RATED WALL", bold: true }] },
        { runs: [{ text: "The table finds every modeled pipe, duct, conduit and tray in two 2-hour walls, the hole each goes through, and the firestop note typed for it. It reads them again each time this sheet draws." }] },
        { runs: [{ text: "The notes here are examples and name no product. A note is what someone typed. The table doesn't check it against a listing, and \"None given\" doesn't mean the hole is open on site." }] },
        { runs: [{ text: "Run the example rated-crossings, or call building.ratedCrossings(ctx, spec)." }] },
      ],
    },
    {
      type: "add_field_block", itemId: "calc-a1147", sheetId: RATED_CROSSING_SHOWCASE_SHEET, at: { x: 182, y: 20 }, textSize: 1.8,
      block: { template: "Rated crossings", title: "RATED CROSSINGS (LIVE)", calc: { template: RATED_CROSSING_SHEET_ID, options: { hostIds: SHOWCASE_RATED_HOSTS.join(", "), evidenceKey: FIRESTOP_NOTE_KEY } } },
    },
  ] as readonly Command[];
}
