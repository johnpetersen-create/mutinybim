// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";
import { LAYER_PACKAGES_SHEET_ID } from "@permitzip/bim-pack-architecture";
import { measure, measureIn } from "@permitzip/bim-units";
import { PAVILION_GROUP, placed } from "./showcase-project-materials";

export const LAYER_PACKAGES_SHOWCASE_SHEET = "sheet-a1135";
export const LAYER_PACKAGES_BLOCK = "calc-a1135-boards";
const PLAN = "view-a1135-plan";
/** The A-501 pavilion's walls, roof and tiled terrace. */
export const LAYER_PACKAGES_ELEMENTS = ["a501-wall-s", "a501-wall-e", "a501-wall-n", "a501-wall-w", "a501-roof", "a501-terrace"];
/** 4 × 8 ft boards, and a box of tile. The sizes and waste are examples, and the sheet says so. */
const BOARD_M2 = measureIn(measure("area", 4 * 8, "ft2"), "m2");
const PRODUCTS = `architecture.gypsum_partition, ${BOARD_M2}, 10; project.xps_ci, ${BOARD_M2}, 8; project.cement_tile, 0.8, 12`;

/** A-1135: the pavilion's boards and tile, counted from its layers. Only a plan and the sheet are added. */
export function showcaseLayerPackages(): readonly Command[] {
  return [
    {
      type: "create_view", viewId: PLAN, name: "Pavilion boards plan", viewType: "floor_plan", crop: { min: placed(-1.5, -3), max: placed(17, 7.5) },
      props: { level: "Level 1", discipline: "architecture", scale: 128, detailLevel: "fine", groupDisplay: { [PAVILION_GROUP]: "show" } },
    },
    { type: "create_sheet", sheetId: LAYER_PACKAGES_SHOWCASE_SHEET, number: "A-1135", name: "BOARDS BY LAYER", discipline: "architecture", group: "Architectural", sortOrder: 1135, titleBlock: "ansi_b_mutinybim" },
    { type: "place_viewport", viewportId: "vp-a1135-plan", sheetId: LAYER_PACKAGES_SHOWCASE_SHEET, viewId: PLAN, center: { x: 98, y: 75 }, scale: 128 },
    {
      type: "create_text_note", itemId: "note-a1135-boards", ownerId: LAYER_PACKAGES_SHOWCASE_SHEET, at: { x: 22, y: 150 }, width: 145, textSize: 2.2,
      paragraphs: [
        { runs: [{ text: "THE PAVILION'S BOARDS AND TILE, COUNTED FROM ITS LAYERS", bold: true }] },
        { runs: [{ text: "The table reads the four walls, the roof and the terrace each time this sheet draws. Add a window or change a wall's layers and it changes." }] },
        { runs: [{ text: "What one piece covers and the waste are examples. Use your product's figures." }] },
        { runs: [{ text: "It counts by area and doesn't lay out sheets. Laps, joints and returns at openings are not included." }] },
        { runs: [{ text: "Run the example layer-packages, or call cost.layerPackages(ctx, spec)." }] },
      ],
    },
    {
      type: "add_field_block", itemId: LAYER_PACKAGES_BLOCK, sheetId: LAYER_PACKAGES_SHOWCASE_SHEET, at: { x: 182, y: 20 }, textSize: 1.8,
      block: { template: "Boards by layer", title: "PAVILION: BOARDS, BOXES AND ROLLS (LIVE)", calc: { template: LAYER_PACKAGES_SHEET_ID, options: { products: PRODUCTS, elementIds: LAYER_PACKAGES_ELEMENTS.join(", ") } } },
    },
  ];
}
