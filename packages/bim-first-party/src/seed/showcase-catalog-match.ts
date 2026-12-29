// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";
import { CATALOG_MATCH_SHEET_ID } from "@permitzip/bim-pack-architecture";
import { LAYER_PACKAGES_ELEMENTS } from "./showcase-layer-packages";
import { PAVILION_GROUP, placed } from "./showcase-project-materials";

export const CATALOG_MATCH_SHOWCASE_SHEET = "sheet-a1152";
const PLAN = "view-a1152-plan";
/** A made-up list with made-up numbers, and the sheet says so. The tile has two records and no pick, on purpose. */
export const CATALOG_MATCH_OPTIONS = {
  catalog: "sample-list | 2026-A | a made-up list for this sheet",
  records: "GB-16 | Sample gypsum board | architecture.gypsum_partition; XP-40 | Sample foam board | project.xps_ci; CT-20 | Sample cement tile, plain | project.cement_tile; CT-21 | Sample cement tile, patterned | project.cement_tile",
  picks: "architecture.gypsum_partition = GB-16; project.xps_ci = XP-40", pickedFrom: "2026-A",
  elementIds: LAYER_PACKAGES_ELEMENTS.join(", "),
};

/** A-1152: which product each of the pavilion's materials is. Only a plan and the sheet are added. */
export function showcaseCatalogMatch(): readonly Command[] {
  return [
    {
      type: "create_view", viewId: PLAN, name: "Pavilion products plan", viewType: "floor_plan", crop: { min: placed(-1.5, -3), max: placed(17, 7.5) },
      props: { level: "Level 1", discipline: "architecture", scale: 128, detailLevel: "fine", groupDisplay: { [PAVILION_GROUP]: "show" } },
    },
    { type: "create_sheet", sheetId: CATALOG_MATCH_SHOWCASE_SHEET, number: "A-1152", name: "PRODUCTS FROM A CATALOG", discipline: "architecture", group: "Architectural", sortOrder: 1152, titleBlock: "ansi_b_mutinybim" },
    { type: "place_viewport", viewportId: "vp-a1152-plan", sheetId: CATALOG_MATCH_SHOWCASE_SHEET, viewId: PLAN, center: { x: 98, y: 75 }, scale: 128 },
    {
      type: "create_text_note", itemId: "note-a1152", ownerId: CATALOG_MATCH_SHOWCASE_SHEET, at: { x: 22, y: 150 }, width: 145, textSize: 2.2,
      paragraphs: [
        { runs: [{ text: "WHICH PRODUCT EACH MATERIAL IS", bold: true }] },
        { runs: [{ text: "The table reads the materials in the pavilion's layers each time this sheet draws, and shows the product someone picked for each." }] },
        { runs: [{ text: "Nothing is picked for you. The tile has two records that fit, so it is still to choose. A material nothing fits is listed too." }] },
        { runs: [{ text: "The list and its numbers are made up. There are no prices." }] },
        { runs: [{ text: "Run the example catalog-match, or call cost.catalogMatch(ctx, spec)." }] },
      ],
    },
    {
      type: "add_field_block", itemId: "calc-a1152", sheetId: CATALOG_MATCH_SHOWCASE_SHEET, at: { x: 182, y: 20 }, textSize: 1.8,
      block: { template: "Products from a catalog", title: "PAVILION: PRODUCTS (LIVE)", calc: { template: CATALOG_MATCH_SHEET_ID, options: CATALOG_MATCH_OPTIONS } },
    },
  ];
}
