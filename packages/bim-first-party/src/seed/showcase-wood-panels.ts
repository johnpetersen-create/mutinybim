// SPDX-License-Identifier: Apache-2.0
import type { Command, ModelState } from "@permitzip/bim-kernel";
import {
  WOOD_PANELS_CATEGORY, WOOD_PANELS_CLASS, WOOD_PANELS_SHEET_ID, WOOD_PURCHASE_CATEGORY, WOOD_PURCHASE_CLASS, WOOD_PURCHASE_SHEET_ID, woodPanelsValues, woodPricesValues, woodPurchaseOf, woodPurchaseValues, type WoodPricesInput,
} from "@permitzip/bim-pack-structural";
import { LUMBER_ORDER_IDS } from "./showcase-lumber-order";
import { RESIDENTIAL_DESIGN_GROUP, RESIDENTIAL_DESIGN_IDS } from "./showcase-residential-design";

/**
 * S-641 and S-642: S-613's house sheathed and priced. The panels are laid on
 * its own framing, round its door (structural.woodPanels); the list takes its
 * lumber order, those panels, the nails and its connectors and anchors
 * (structural.woodPurchase), with made-up prices. One is a quotation for an
 * older count, so the sheet shows it out of date and leaves it out.
 */
const FT = 304.8;
const at = (xFt: number, yFt: number) => ({ x: 920_000 + xFt * FT, y: 820_000 + yFt * FT });
const SYN = "Synthetic Showcase value";
export const WOOD_PANELS_SHEET_S641 = "sheet-s641-panel-layout";
export const WOOD_PURCHASE_SHEET_S642 = "sheet-s642-wood-purchase";
export const WOOD_PANELS_GROUP = "group-s641-panels";
export const WOOD_PANELS_IDS = { panels: "s641-panels", list: "s642-purchase", plan: "view-s641-floor", wall: "view-s641-south" } as const;
const ids = WOOD_PANELS_IDS;
const house = RESIDENTIAL_DESIGN_IDS;
const ok = <T>(r: { readonly values: T } | { readonly refused: string }): T => { if ("refused" in r) throw new Error(`S-641: ${r.refused}`); return r.values; };
const present = (v: Readonly<Record<string, string | null>>): Record<string, string> => Object.fromEntries(Object.entries(v).flatMap(([k, x]) => (x === null ? [] : [[k, x]])));
const outer = house.wallFraming.filter((id) => !id.endsWith("hall"));
const framing = [...house.wallFraming, house.floorFraming, house.fireBlocking];

export function showcaseWoodPanels(): readonly Command[] {
  const nailing = (fastener: string) => ({ fastener, edgeIn: 6, fieldIn: 12, edgeDistanceIn: 0.375, source: SYN });
  const panel = (name: string, thicknessIn: number) => ({ name, thicknessIn, lengthIn: 96, widthIn: 48, source: SYN });
  const spare = { percent: 5, source: SYN };
  const record = (elementId: string, category: string, classId: string, xFt: number, values: Record<string, string>): Command =>
    ({ type: "create_element", elementId, levelId: "L2", kind: "component", category, classId, placement: { kind: "point", position: at(xFt, -1), rotationDeg: 0 }, size: { widthMm: 300, depthMm: 300 }, values } as Command);
  return [
    record(ids.panels, WOOD_PANELS_CATEGORY, WOOD_PANELS_CLASS, 2, present(ok(woodPanelsValues({ applications: [
      { id: "wall sheathing", sets: outer, face: "outside", panel: panel("WALL PANEL", 0.4375), strength: "along", start: "framing", edges: "unblocked", nailing: nailing("8d common"), kerfIn: 0.125, gapIn: 0.125, spare },
      { id: "floor deck", sets: [house.floorFraming], face: "top", panel: panel("FLOOR PANEL", 0.75), strength: "across", staggerIn: 48, start: "framing", edges: "tongue_and_groove", nailing: nailing("8d ring shank"), kerfIn: 0.125, gapIn: 0.125, spare },
    ] })))),
    record(ids.list, WOOD_PURCHASE_CATEGORY, WOOD_PURCHASE_CLASS, 4, present(ok(woodPurchaseValues({
      framing, lumberOrders: [LUMBER_ORDER_IDS.order], panels: [ids.panels],
      fastening: [
        { id: "studs", joint: "Stud to plates", roles: ["stud", "king_stud", "cripple", "tee_backing", "end_stud", "corner_stud", "fire_block"], fastener: "16d common", per: "end", count: 2, source: SYN },
        { id: "jacks", joint: "Jack to king", roles: ["jack_stud"], fastener: "10d common", per: "length", everyIn: 12, source: SYN },
        { id: "plates", joint: "Plate to plate and floor", roles: ["top_plate", "bottom_plate"], fastener: "16d common", per: "length", everyIn: 16, source: SYN },
        { id: "plies", joint: "Header and trimmer plies", roles: ["header", "trimmer"], fastener: "10d common", per: "seam", everyIn: 16, rows: 2, source: SYN },
        { id: "header ends", joint: "Header and sill to king", roles: ["header", "sill"], fastener: "16d common", per: "end", count: 4, source: SYN },
        { id: "seats", joint: "Joist to plate", roles: ["joist", "trimmer"], fastener: "8d common", per: "seat", count: 3, source: SYN },
        { id: "rim", joint: "Rim and blocking", roles: ["rim_joist", "band_joist", "blocking", "tail_joist"], fastener: "16d common", per: "end", count: 3, source: SYN },
      ],
      fastenedElsewhere: [{ roles: ["post", "girder"], source: SYN }],
      fastenerAllowance: { percent: 5, source: SYN },
    })))),
    { type: "create_group", groupId: WOOD_PANELS_GROUP, name: "S-641 Panels and purchase list", description: "Synthetic panels and prices for S-613's house; shown only on S-641 and S-642.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", groupId: WOOD_PANELS_GROUP, ids: [ids.panels, ids.list] },
  ];
}

/** Run after showcaseWoodPanels: the prices name the lines the list has. */
export function showcaseWoodPanelsSheets(model: ModelState): readonly Command[] {
  const el = model.elements[ids.list];
  const lines = (el && woodPurchaseOf(model.elements, el)?.lines) ?? [];
  const row = { supplier: "SYNTHETIC LUMBER CO.", currency: "USD", source: "SYNTHETIC PRICE LIST", date: "2026-12-20" };
  const prices = lines.flatMap((l): WoodPricesInput["rows"] => {
    if (l.group === "lumber") return [{ ...row, item: l.key, unit: "bd_ft" as const, price: 0.9, kind: "list" as const }];
    if (l.group === "fasteners") return [{ ...row, item: l.key, unit: "pack" as const, perPack: 1000, price: 40, kind: "estimate" as const }];
    if (l.key.startsWith("panel/WALL")) return [{ ...row, item: l.key, unit: "ea" as const, price: 18.5, kind: "quote" as const, quoted: l.buy, validUntil: "2027-01-31" }];
    // Quoted before the layout changed.
    if (l.key.startsWith("panel/FLOOR")) return [{ ...row, item: l.key, unit: "ea" as const, price: 31, kind: "quote" as const, quoted: l.buy + 2 }];
    return [];
  });
  const show = { groupDisplay: { [RESIDENTIAL_DESIGN_GROUP]: "show" as const, [WOOD_PANELS_GROUP]: "show" as const }, hiddenElementIds: [house.connectors, house.fireBlocking, house.lateral, house.transfer], discipline: "structure" as const, scale: 32 };
  const note = (itemId: string, sheetId: string, y: number, title: string, lines: readonly string[]): Command => ({
    type: "create_text_note", itemId, ownerId: sheetId, at: { x: 24, y }, width: 250, textSize: 2.1,
    paragraphs: [{ runs: [{ text: title, bold: true }] }, ...lines.map((text) => ({ runs: [{ text }] }))],
  } as Command);
  return [
    { type: "set_element_values", elementIds: [ids.list], values: ok(woodPricesValues({ asOf: "2026-12-26", rows: prices })) } as Command,
    { type: "create_view", viewId: ids.plan, name: "Floor Panel Layout", viewType: "floor_plan", crop: { min: at(-2, -2), max: at(26, 18) }, props: { ...show, level: "Level 2", detailLevel: "medium" } } as Command,
    {
      type: "create_view", viewId: ids.wall, name: "South Wall Panel Layout", viewType: "elevation", crop: { min: { x: 0, y: -1 * FT }, max: { x: 30 * FT, y: 11 * FT } },
      props: { ...show, detailLevel: "medium", section: { start: at(-2, -3), end: at(28, -3), depthMm: 6 * FT, direction: 1 } },
    } as Command,
    { type: "create_sheet", sheetId: WOOD_PANELS_SHEET_S641, number: "S-641", name: "PANEL LAYOUT AND CUTTING PLAN", discipline: "structure", group: "Structural", sortOrder: 367.9999987 },
    { type: "place_viewport", viewportId: "vp-s641-floor", sheetId: WOOD_PANELS_SHEET_S641, viewId: ids.plan, center: { x: 166, y: 120 } },
    { type: "place_viewport", viewportId: "vp-s641-south", sheetId: WOOD_PANELS_SHEET_S641, viewId: ids.wall, center: { x: 166, y: 300 } },
    { type: "add_field_block", itemId: "calc-s641-panels", sheetId: WOOD_PANELS_SHEET_S641, at: { x: 320, y: 24 }, textSize: 2.1, block: { template: "Panel layout and cutting plan", subjectId: ids.panels, title: "PANELS FOR S-613'S HOUSE (SYNTHETIC)", calc: { template: WOOD_PANELS_SHEET_ID } } } as Command,
    note("note-s641-basis", WOOD_PANELS_SHEET_S641, 390, "HOW TO READ THIS SHEET", [
      "1. EACH NUMBER IS A PANEL: ITS ROW AND PLACE ON THE FACE, THE SAME IN THE CUTTING PLAN.",
      "2. DASHED JOINTS HAVE NO FRAMING BEHIND SOME OF THEIR LENGTH. NO FASTENERS ARE COUNTED THERE.",
      "3. CHANGE THE FRAMING OR AN OPENING AND THE PANELS, CUTS AND NAILS CHANGE.",
      "MADE-UP PANELS AND NAILING. NOT FOR CONSTRUCTION.",
    ]),
    { type: "create_sheet", sheetId: WOOD_PURCHASE_SHEET_S642, number: "S-642", name: "WOOD PURCHASE LIST", discipline: "structure", group: "Structural", sortOrder: 367.9999988 },
    { type: "add_field_block", itemId: "calc-s642-list", sheetId: WOOD_PURCHASE_SHEET_S642, at: { x: 320, y: 24 }, textSize: 2.1, block: { template: "Wood purchase list, with prices", subjectId: ids.list, title: "WHAT TO BUY FOR S-613'S HOUSE (SYNTHETIC)", calc: { template: WOOD_PURCHASE_SHEET_ID } } } as Command,
    note("note-s642-basis", WOOD_PURCHASE_SHEET_S642, 24, "HOW TO READ THIS SHEET", [
      "1. BUY IS WHOLE STICKS, PANELS AND PIECES, WITH THE SPARE STATED ALREADY IN IT.",
      "2. LIST PRICES, ESTIMATES AND SUPPLIER QUOTATIONS ARE ADDED APART.",
      "3. A LINE WITH NO PRICE, OR A QUOTATION FOR ANOTHER QUANTITY, IS LEFT OUT OF THE TOTALS AND SAYS SO.",
      "4. NAILS FOR A HANGER COME WITH THE HANGER. THE END IT HOLDS IS NOT NAILED TWICE.",
      "MADE-UP PRODUCTS AND PRICES. NOT FOR CONSTRUCTION.",
    ]),
  ];
}
