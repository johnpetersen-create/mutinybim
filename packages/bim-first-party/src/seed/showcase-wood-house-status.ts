// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";
import { WOOD_HOUSE_STATUS_SHEET_ID, WOOD_TAKEOFF_SHEET_ID } from "@permitzip/bim-pack-structural";
import { LUMBER_ORDER_IDS } from "./showcase-lumber-order";
import { HOUSE_IDS } from "./showcase-residential-house";

/**
 * S-639: how far S-613's and S-615's houses have got, stage by stage, and what
 * each is built from (structural.woodHouseStatus and structural.woodTakeoff).
 * One has members with no design yet; the other has a pipe and a duct cut past
 * the limit, and says so. Every block reads the house's own sets, so nothing on
 * the sheet is typed and nothing is added to the model but the sheet.
 */
export const WOOD_HOUSE_STATUS_SHEET_S639 = "sheet-s639-wood-house-status";
/** One house through its lumber order, the other through its fire blocking, which has no order yet. */
const houses = [
  { key: "s613", name: "S-613", subjectId: LUMBER_ORDER_IDS.order },
  { key: "s615", name: "S-615", subjectId: HOUSE_IDS.fireBlocking },
] as const;

export function showcaseWoodHouseStatus(): readonly Command[] {
  const sheetId = WOOD_HOUSE_STATUS_SHEET_S639;
  return [
    { type: "create_sheet", sheetId, number: "S-639", name: "WOOD HOUSE STATUS AND TAKEOFF", discipline: "structure", group: "Structural", sortOrder: 367.9999986 },
    ...houses.flatMap(({ key, name, subjectId }, i) => [
      { type: "add_field_block", itemId: `calc-s639-${key}-status`, sheetId, at: { x: 24 + 390 * i, y: 24 }, textSize: 1.8, block: { template: "Wood structure status: every stage of a house, done and open", subjectId, title: `${name}'S HOUSE, STAGE BY STAGE (SYNTHETIC)`, calc: { template: WOOD_HOUSE_STATUS_SHEET_ID } } } as Command,
      { type: "add_field_block", itemId: `calc-s639-${key}-takeoff`, sheetId, at: { x: 204 + 390 * i, y: 24 }, textSize: 1.8, block: { template: "Wood material takeoff: lumber, sheathing, connectors, anchors and fire blocking", subjectId, title: `WHAT ${name}'S HOUSE IS BUILT FROM (SYNTHETIC)`, calc: { template: WOOD_TAKEOFF_SHEET_ID } } } as Command,
    ]),
    {
      type: "create_text_note", itemId: "note-s639-basis", ownerId: sheetId, at: { x: 24, y: 480 }, width: 400, textSize: 3.2,
      paragraphs: [{ runs: [{ text: "HOW TO READ THIS SHEET", bold: true }] }, ...[
        "1. EACH STATE IS READ FROM THE SET OR CHECK THAT OWNS IT. CHANGE THE HOUSE AND THE ROW CHANGES.",
        "2. A STAGE WITH NOTHING IN IT SAYS NOT STARTED. A MEMBER WITH NO SAVED DESIGN IS NAMED, NEVER COUNTED AS PASSING.",
        "3. A PASS MEANS THE CHECKS MADE ARE WITHIN THEIR LIMITS. IT IS NOT AN APPROVAL.",
        "4. WHAT THE TAKEOFF CAN'T COUNT IS LISTED, NEVER SHOWN AS ZERO.",
        "MADE-UP LOADS, WOOD AND PRODUCTS. NOT FOR CONSTRUCTION.",
      ].map((text) => ({ runs: [{ text }] }))],
    } as Command,
  ];
}
