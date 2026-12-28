// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";
import { LUMBER_ORDER_CATEGORY, LUMBER_ORDER_CLASS, LUMBER_ORDER_SHEET_ID, lumberOrderValues } from "@permitzip/bim-pack-structural";
import { RESIDENTIAL_DESIGN_GROUP, RESIDENTIAL_DESIGN_IDS } from "./showcase-residential-design";

/**
 * S-621: the lumber to buy for S-613's house, and how to cut it
 * (structural.lumberOrder): its framed walls, second floor and fire blocks,
 * in three woods that never share a stick. The pieces are the framing's own,
 * so nothing on this sheet is typed but the wood, the lengths sold and the
 * saw cut, all made up. It adds one order to S-613's house, seen only here.
 */
const FT = 304.8;
const X0 = 920_000;
const Y0 = 820_000;
const at = (xFt: number, yFt: number) => ({ x: X0 + xFt * FT, y: Y0 + yFt * FT });
const SYN = "Synthetic Showcase value";

export const LUMBER_ORDER_SHEET_S621 = "sheet-s621-lumber-order";
export const LUMBER_ORDER_GROUP = "group-s621-lumber-order";
export const LUMBER_ORDER_IDS = { order: "s621-lumber-order", plan: "view-s621-plan" } as const;
const ids = LUMBER_ORDER_IDS;
const house = RESIDENTIAL_DESIGN_IDS;

export function showcaseLumberOrder(): readonly Command[] {
  const stockIn = [96, 120, 144, 168, 192, 240];
  const r = lumberOrderValues({
    sets: [...house.wallFraming, house.floorFraming, house.fireBlocking], kerfIn: 0.125,
    materials: [
      { id: "SPF", sizes: ["2x4", "2x6", "2x10", "2x12", "4x4", "6x6"], species: "Spruce-Pine-Fir", grade: "No. 2", stockIn, source: SYN, spare: { percent: 5, source: "Synthetic" } },
      { id: "SILLS", sizes: ["2x4", "2x6"], roles: ["bottom_plate"], species: "Southern Pine", grade: "No. 2", treatment: "Preservative treated", stockIn, source: SYN },
    ],
    joined: { roles: ["bottom_plate", "top_plate", "rim_joist", "band_joist"], minPieceIn: 48, source: `${SYN}: laps per the framing details` },
  });
  if ("refused" in r) throw new Error(`S-621: ${r.refused}`);
  const sheetId = LUMBER_ORDER_SHEET_S621;
  const show = { groupDisplay: { [RESIDENTIAL_DESIGN_GROUP]: "show" as const, [LUMBER_ORDER_GROUP]: "show" as const } };
  return [
    { type: "create_element", elementId: ids.order, levelId: "L2", kind: "component", category: LUMBER_ORDER_CATEGORY, classId: LUMBER_ORDER_CLASS, placement: { kind: "point", position: at(-2.5, -12), rotationDeg: 0 }, size: { widthMm: 300, depthMm: 300 }, values: Object.fromEntries(Object.entries(r.values).filter(([, v]) => v !== null)) } as Command,
    { type: "create_group", groupId: LUMBER_ORDER_GROUP, name: "S-621 Lumber Order", description: "A synthetic lumber order for S-613's house; shown only on S-621.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", groupId: LUMBER_ORDER_GROUP, ids: [ids.order] },
    {
      type: "create_view", viewId: ids.plan, name: "The Floor Framing Ordered", viewType: "floor_plan", crop: { min: at(-3, -3), max: at(27, 19) },
      props: { ...show, hiddenElementIds: [house.connectors, house.fireBlocking, house.lateral, house.transfer], discipline: "structure", level: "Level 2", scale: 32, detailLevel: "medium" },
    } as Command,
    { type: "create_sheet", sheetId, number: "S-621", name: "LUMBER ORDER AND CUTTING PLAN", discipline: "structure", group: "Structural", sortOrder: 367.9998779296875 },
    { type: "place_viewport", viewportId: "vp-s621-plan", sheetId, viewId: ids.plan, center: { x: 172, y: 140 } },
    { type: "add_field_block", itemId: "calc-s621-order", sheetId, at: { x: 340, y: 24 }, textSize: 1.9, block: { template: "Lumber order and cutting plan", subjectId: ids.order, title: "LUMBER ORDER FOR S-613'S HOUSE (SYNTHETIC)", calc: { template: LUMBER_ORDER_SHEET_ID } } } as Command,
    {
      type: "create_text_note", itemId: "note-s621-basis", ownerId: sheetId, at: { x: 30, y: 300 }, width: 280, textSize: 2.1,
      paragraphs: [{ runs: [{ text: "WHERE THE LIST COMES FROM", bold: true }] }, ...[
        "1. THE PIECES ARE THE FRAMING'S OWN: WALLS, SECOND FLOOR AND FIRE BLOCKS. CHANGE THE FRAMING AND THE ORDER CHANGES.",
        "2. THE ENGINEER STATES THE WOOD, THE LENGTHS SOLD AND THE SAW CUT. NONE IS ASSUMED.",
        "3. TREATED SILLS NEVER SHARE A STICK WITH OTHER WOOD. ONLY THE MEMBERS THE ENGINEER NAMES ARE JOINED FROM PARTS.",
        "4. LEAST MEANS NO CUTTING PLAN FROM THESE LENGTHS BUYS LESS.",
        "MADE-UP WOOD AND LENGTHS. NOT FOR CONSTRUCTION.",
      ].map((text) => ({ runs: [{ text }] }))],
    } as Command,
  ];
}
