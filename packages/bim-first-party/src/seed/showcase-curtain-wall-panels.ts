// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";
import { CURTAIN_WALL_PANELS_SHEET_ID } from "@permitzip/bim-pack-architecture";
import { STOREFRONT_GROUP } from "./showcase-storefront";

export const PANEL_SCHEDULE_SHEET = "sheet-a1132-panes";
/** The storefront of A-1112: set-out mullions, two transoms and a door. */
export const PANEL_SCHEDULE_WALL = "showcase-mullions-wall";
export const PANEL_SCHEDULE_BLOCK = "calc-a1132-panes";
/** An example, and the sheet says so. The real figure is the frame maker's. */
const BITE_MM = 12;

/**
 * A-1132: the panes of A-1112's storefront by size, beside its elevation. The block is built from the wall each time the
 * sheet draws, so nothing on it is written here.
 */
export function showcaseCurtainWallPanels(): readonly Command[] {
  const viewId = "view-a1132-elevation";
  const placed = (x: number, y: number) => ({ x: 265_000 + x, y: 295_000 + y });
  return [
    {
      type: "create_view", viewId, name: "Storefront panes elevation", viewType: "elevation",
      crop: { min: { x: -300, y: -200 }, max: { x: 7500, y: 3600 } },
      props: {
        discipline: "architecture", groupDisplay: { [STOREFRONT_GROUP]: "show" }, scale: 48,
        section: { start: placed(0, -1500), end: placed(7200, -1500), direction: 1, depthMm: 3000 },
      },
    },
    { type: "create_sheet", sheetId: PANEL_SCHEDULE_SHEET, number: "A-1132", name: "STOREFRONT PANES", discipline: "architecture", group: "Architectural", sortOrder: 1132, titleBlock: "ansi_b_mutinybim" },
    { type: "place_viewport", viewportId: "vp-a1132-elevation", sheetId: PANEL_SCHEDULE_SHEET, viewId, center: { x: 103, y: 195 }, scale: 48 },
    {
      type: "create_text_note", itemId: "note-a1132-panes", ownerId: PANEL_SCHEDULE_SHEET, at: { x: 22, y: 20 }, width: 150, textSize: 2.4,
      paragraphs: [
        { runs: [{ text: "A STOREFRONT LISTS ITS OWN PANES", bold: true }] },
        { runs: [{ text: "The table reads the wall each time this sheet draws. Move a mullion or the door and it changes." }] },
        { runs: [{ text: "3.1 is the third bay from the wall's start, the first pane up. The elevation shows the start at the left." }] },
        { runs: [{ text: `The ${BITE_MM} mm the glass runs into the frame is an example. Take the real figure from the frame's maker.` }] },
        { runs: [{ text: "Glass strength, safety glazing and energy are not checked here." }] },
        { runs: [{ text: "Run the example storefront-panels, or call building.curtainWallPanels(ctx, wallId)." }] },
      ],
    },
    {
      type: "add_field_block", itemId: PANEL_SCHEDULE_BLOCK, sheetId: PANEL_SCHEDULE_SHEET, at: { x: 190, y: 20 }, textSize: 1.8,
      block: { template: "Storefront panes", subjectId: PANEL_SCHEDULE_WALL, title: "STOREFRONT SF-2: PANES BY SIZE (LIVE)", calc: { template: CURTAIN_WALL_PANELS_SHEET_ID, options: { glassBiteMm: BITE_MM } } },
    },
  ];
}
