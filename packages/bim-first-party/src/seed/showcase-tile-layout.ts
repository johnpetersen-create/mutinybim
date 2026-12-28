// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";
import { TILE_LAYOUT_SHEET_ID } from "@permitzip/bim-pack-architecture";

export const TILE_LAYOUT_SHOWCASE_SHEET = "sheet-a1141";
export const TILE_LAYOUT_BLOCK = "calc-a1141-tile";
/** A shower room's floor, set away from the campus. */
export const TILE_LAYOUT_FLOOR = "a1141-floor";
const PLAN = "view-a1141-plan";
/** 900 ft east and 2,200 ft south of the campus corner. */
const at = (xMm: number, yMm: number) => ({ x: 274_320 + xMm, y: -670_560 + yMm });
const CORNER = at(0, 0);
/** Sizes and waste are examples, and the sheet says so. */
export const TILE = { lengthMm: 397, widthMm: 397, jointMm: 3, startXMm: CORNER.x + 150, startYMm: CORNER.y + 250, rowOffset: 0.5, wastePct: 10, perBox: 6, minCutMm: 100 };

/** A-1141: whole and cut tiles on an L-shaped floor with a duct opening. */
export function showcaseTileLayout(): readonly Command[] {
  return [
    {
      type: "create_element", kind: "slab", elementId: TILE_LAYOUT_FLOOR, levelId: "L1", size: { thicknessMm: 150 },
      placement: { kind: "area", outline: [at(0, 0), at(6100, 0), at(6100, 4200), at(2000, 4200), at(2000, 3000), at(0, 3000)], holes: [[at(4000, 1400), at(4000, 2000), at(4600, 2000), at(4600, 1400)]] },
      values: { "material.id": "architecture.ceramic_tile", mark: "TILED FLOOR" },
    },
    {
      type: "create_view", viewId: PLAN, name: "Tile layout floor plan", viewType: "floor_plan", crop: { min: at(-600, -600), max: at(6700, 4800) },
      props: { level: "Level 1", discipline: "architecture", scale: 48, detailLevel: "fine", hiddenCategories: ["grids"] },
    },
    { type: "create_sheet", sheetId: TILE_LAYOUT_SHOWCASE_SHEET, number: "A-1141", name: "TILE LAYOUT", discipline: "architecture", group: "Architectural", sortOrder: 1141, titleBlock: "ansi_b_mutinybim" },
    { type: "place_viewport", viewportId: "vp-a1141-plan", sheetId: TILE_LAYOUT_SHOWCASE_SHEET, viewId: PLAN, center: { x: 98, y: 75 }, scale: 48 },
    {
      type: "create_text_note", itemId: "note-a1141-tile", ownerId: TILE_LAYOUT_SHOWCASE_SHEET, at: { x: 22, y: 150 }, width: 145, textSize: 2.2,
      paragraphs: [
        { runs: [{ text: "A FLOOR'S TILE, LAID OUT AND COUNTED", bold: true }] },
        { runs: [{ text: "The table lays the tile over this floor each time this sheet draws. Move an edge or cut an opening and the counts change." }] },
        { runs: [{ text: "Every cut takes a new tile, so offcuts aren't used again." }] },
        { runs: [{ text: "The tile, joint, starting point, box and waste are examples. Use your product's figures." }] },
        { runs: [{ text: "Run the example tile-layout, or call cost.tileLayout(ctx, spec)." }] },
      ],
    },
    {
      type: "add_field_block", itemId: TILE_LAYOUT_BLOCK, sheetId: TILE_LAYOUT_SHOWCASE_SHEET, at: { x: 182, y: 20 }, textSize: 1.8,
      block: { template: "Tile layout", title: "TILED FLOOR: LAYOUT (LIVE)", subjectId: TILE_LAYOUT_FLOOR, calc: { template: TILE_LAYOUT_SHEET_ID, options: TILE } },
    },
  ];
}
