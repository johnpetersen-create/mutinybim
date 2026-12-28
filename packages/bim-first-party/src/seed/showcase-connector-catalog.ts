// SPDX-License-Identifier: Apache-2.0
import type { Command, ModelState } from "@permitzip/bim-kernel";
import {
  adoptedProduct, CONNECTOR_CATALOG_CATEGORY, CONNECTOR_CATALOG_CLASS, CONNECTOR_CATALOG_SHEET_ID, CONNECTOR_CATEGORY, CONNECTOR_CLASS, CONNECTOR_COMPARISON_SHEET_ID, compareConnectors, connectorCatalogValues, connectorOptions, connectorPoints,
  connectorRecordsFromCsv, connectorSettingValues, type ConnectorCatalog, type ConnectorConnection, type ConnectorProduct,
} from "@permitzip/bim-pack-structural";
import { RESIDENTIAL_DESIGN_GROUP, RESIDENTIAL_DESIGN_IDS } from "./showcase-residential-design";

/**
 * S-654: a maker's connector table kept as a catalog, its hangers compared on
 * the hung headers and tail joists of S-613's floor, and the ones copied and
 * chosen (structural.connectorCatalog, compareConnectors, adoptConnector).
 *
 * The maker, its document and every value are made up. It adds a catalog and
 * a second connector set to S-613's house, seen only here.
 */
const FT = 304.8;
const X0 = 920_000;
const Y0 = 820_000;
const at = (xFt: number, yFt: number) => ({ x: X0 + xFt * FT, y: Y0 + yFt * FT });
const SYN = "Synthetic Showcase value";

export const CONNECTOR_CATALOG_SHOWCASE_SHEET = "sheet-s654-connector-catalog";
export const CONNECTOR_CATALOG_GROUP = "group-s654-connector-catalog";
export const CONNECTOR_CATALOG_IDS = { catalog: "s654-catalog", set: "s654-connectors", plan: "view-s654-plan" } as const;
const ids = CONNECTOR_CATALOG_IDS;
const house = RESIDENTIAL_DESIGN_IDS;

const TABLE = `model,use,basis,direction,capacity_lb,duration,sg,width_min_in,width_max_in,depth_min_in,depth_max_in,skew_max_deg,slope_max_deg,fasteners,restrictions,page,compared_on
SYN-A210,joist_hanger,asd,down,640,1,0.42,1.5,1.6,7.25,9.25,0,0,8 x 10d common into header; 4 x 10d x 1-1/2 into joist,,p. 12,2026-01-15
SYN-A210,joist_hanger,asd,up,310,1.6,0.42,,,,,,,,,,
SYN-A210H,joist_hanger,asd,down,980,1,0.5,1.5,1.6,7.25,9.25,0,0,14 x 10d common into header; 6 x 10d x 1-1/2 into joist,,p. 12
SYN-B210-2,joist_hanger,asd,down,1450,1,0.42,3,3.1,7.25,9.25,0,0,14 x 16d common into header; 6 x 16d common into joist,,p. 14,2026-01-15
SYN-C210-2,joist_hanger,asd,down,1900,1,0.42,3,3.1,7.25,9.25,0,0,18 x 16d common into header; 8 x 16d common into joist,Header at least 3 in. thick,p. 15,2026-01-15
SYN-D45,joist_hanger,asd,down,560,1,0.42,1.5,1.6,7.25,9.25,45,30,10 x 10d common into header; 4 x 10d x 1-1/2 into joist,,p. 18,2026-01-15
SYN-E50,joist_hanger,asd,down,50,1,0.42,1.5,1.6,5.5,9.25,0,0,4 x 10d common into header; 2 x 10d x 1-1/2 into joist,,p. 11,2026-01-15
`;

const ok = (r: { readonly values: Readonly<Record<string, string | null>> } | { readonly refused: string }): Record<string, string> => {
  if ("refused" in r) throw new Error(`S-654: ${r.refused}`);
  return Object.fromEntries(Object.entries(r.values).flatMap(([k, v]) => (v === null ? [] : [[k, v]])));
};
function catalog(): ConnectorCatalog {
  const read = connectorRecordsFromCsv(TABLE);
  if ("refusedFile" in read || read.refused.length) throw new Error("S-654: its table can't be read");
  return { source: { maker: "Synthetic Connector Co.", document: "Synthetic report 0000", revision: "Rev A, 2026-01", obtained: { how: "typed_from_document", statement: "Made up for this sheet; no maker's values" } }, records: read.records };
}
const scope = { gravityTransfer: house.transfer, duration: { floor_live: 1, roof_live: 1.25, snow: 1.15, lateral: 1.6, source: "NDS Table 2.3.2" } };
const values = (library: Readonly<Record<string, ConnectorProduct>>, connections: readonly ConnectorConnection[]) => ok(connectorSettingValues({ scope, library, connections }));
const component = (elementId: string, category: string, classId: string, y: number, v: Record<string, string>): Command =>
  ({ type: "create_element", elementId, levelId: "L2", kind: "component", category, classId, placement: { kind: "point", position: at(-2.5, y), rotationDeg: 0 }, size: { widthMm: 300, depthMm: 300 }, values: v } as Command);

export function showcaseConnectorCatalog(): readonly Command[] {
  return [component(ids.catalog, CONNECTOR_CATALOG_CATEGORY, CONNECTOR_CATALOG_CLASS, -9, ok(connectorCatalogValues(catalog()))), component(ids.set, CONNECTOR_CATEGORY, CONNECTOR_CLASS, -10, values({}, []))];
}

/** The connections on the floor as it now is; then, for each, the first record that passes copied and chosen, as the kit does it. */
export function showcaseConnectorCatalogChoices(m: ModelState): readonly Command[] {
  const el = m.elements[ids.set];
  if (!el) throw new Error("S-654: no connector set");
  const hung = connectorPoints(m.elements, el).filter((p) => p.hung).map((p) => { const [, key = "", end = ""] = p.id.split("/"); return { key, end, double: (p.widthIn ?? 0) > 2 }; });
  const sg = { value: 0.42, source: `${SYN}: SPF` };
  const tails = (end: "a" | "b") => hung.filter((p) => !p.double && p.end === end).map((p) => p.key);
  const connections: ConnectorConnection[] = [
    { id: "H1", at: { framing: house.floorFraming, members: [...new Set(hung.filter((p) => p.double).map((p) => p.key))], end: "both" }, sg },
    ...(["a", "b"] as const).flatMap((end): ConnectorConnection[] => (tails(end).length ? [{ id: `H2${end}`, at: { framing: house.floorFraming, members: tails(end), end }, sg }] : [])),
  ];
  const having = (v: Record<string, string>): ModelState => ({ ...m, elements: { ...m.elements, [ids.set]: { ...el, values: v } as typeof el } });
  const setIn = (s: ModelState) => s.elements[ids.set] ?? el;
  const placed = having(values({}, connections));
  const picks = connections.map((c) => compareConnectors(placed.elements, setIn(placed), c.id, [ids.catalog])?.find((r) => r.fits)?.model ?? "");
  const library = Object.fromEntries(picks.map((name) => {
    const product = adoptedProduct(ids.catalog, catalog(), name);
    if (!product) throw new Error("S-654: no record passes");
    return [name, product];
  }));
  const copied = having(values(library, connections));
  return [{ type: "set_element_values", elementIds: [ids.set], values: values(library, connections.map((c, i) => {
    const signature = connectorOptions(copied.elements, setIn(copied), c.id)?.find((o) => o.productId === picks[i])?.signature;
    return { ...c, product: picks[i] ?? "", ...(signature ? { chosenFor: signature } : {}) };
  })) } as Command];
}

export function showcaseConnectorCatalogSheet(): readonly Command[] {
  const sheetId = CONNECTOR_CATALOG_SHOWCASE_SHEET;
  const show = { groupDisplay: { [RESIDENTIAL_DESIGN_GROUP]: "show" as const, [CONNECTOR_CATALOG_GROUP]: "show" as const } };
  const block = (itemId: string, x: number, y: number, template: string, subjectId: string, title: string, calc: string, textSize: number): Command =>
    ({ type: "add_field_block", itemId, sheetId, at: { x, y }, textSize, block: { template, subjectId, title, calc: { template: calc } } } as Command);
  return [
    { type: "create_group", groupId: CONNECTOR_CATALOG_GROUP, name: "S-654 Connector Catalog", description: "A made-up maker's connector catalog and a connector set that copies from it, on S-613's floor; shown only on S-654.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", groupId: CONNECTOR_CATALOG_GROUP, ids: [ids.catalog, ids.set] },
    {
      type: "create_view", viewId: ids.plan, name: "Hung Ends and the Hangers Chosen", viewType: "floor_plan", crop: { min: at(-3, -3), max: at(27, 19) },
      props: { ...show, hiddenElementIds: [house.connectors, house.fireBlocking, house.lateral, house.transfer], discipline: "structure", level: "Level 2", scale: 32, detailLevel: "medium" },
    } as Command,
    { type: "create_sheet", sheetId, number: "S-654", name: "CONNECTOR CATALOG AND COMPARISON", discipline: "structure", group: "Structural", sortOrder: 367.99999896 },
    { type: "place_viewport", viewportId: "vp-s654-plan", sheetId, viewId: ids.plan, center: { x: 168, y: 140 } },
    block("calc-s654-catalog", 24, 268, "Connector catalog records and uses", ids.catalog, "CATALOG RECORDS AS ENTERED (SYNTHETIC)", CONNECTOR_CATALOG_SHEET_ID, 2.1),
    block("calc-s654-compare", 340, 24, "Wood connectors compared", ids.set, "HANGERS COMPARED ON EACH CONNECTION (SYNTHETIC)", CONNECTOR_COMPARISON_SHEET_ID, 2.1),
    {
      type: "create_text_note", itemId: "note-s654-basis", ownerId: sheetId, at: { x: 556, y: 24 }, width: 200, textSize: 2.6,
      paragraphs: [{ runs: [{ text: "A MAKER'S VALUES, AS THE ENGINEER ENTERS THEM", bold: true }] }, ...[
        "1. A CATALOG NAMES ITS DOCUMENT, REVISION AND THE TERMS THE PROJECT HAS THE VALUES ON. NONE COMES WITH THE PROGRAM.",
        "2. A VALUE COUNTS ONLY FOR THE LOAD DURATION AND WOOD IT IS PUBLISHED FOR. NONE IS SCALED.",
        "3. A CONDITION THE MODEL CAN'T CHECK KEEPS A PRODUCT FROM PASSING UNTIL THE ENGINEER SAYS IT IS MET.",
        "4. EACH RECORD SAYS WHEN ITS VALUES WERE COMPARED WITH THE DOCUMENT, OR THAT THEY WERE NOT.",
        "5. A RECORD IS COPIED, THEN CHOSEN. A NEW REVISION SWAPS NOTHING: PRODUCTS IN USE ARE FLAGGED UNTIL COPIED AND CHOSEN AGAIN.",
        "MADE-UP MAKER, DOCUMENT AND VALUES. NOT FOR CONSTRUCTION.",
      ].map((text) => ({ runs: [{ text }] }))],
    } as Command,
  ];
}
