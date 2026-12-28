// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { asElementId, findImpactedSheets, type Command } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { LAYER_PACKAGES_SHEET_ID, layerPackagesSheetSpec } from "../src";

beforeAll(() => installFirstPartyAddOns());

const PRODUCTS = "project.board, 3, 0";
const set = (mm: number): Command => ({ type: "save_catalog_entry", entry: { type: "material_layer_set", id: "project.set", name: "Set", layers: [{ materialId: "project.board", thicknessMm: mm }, { materialId: "project.wool", thicknessMm: 150 - mm }] } });
/** One 6 × 3 m wall with board on one face. */
function model(...more: Command[]) {
  const m = twoLevels("layer-packages-sheet");
  for (const id of ["project.board", "project.wool"]) m.ok({ type: "save_catalog_entry", entry: { type: "material", id, name: id.slice(8), category: "finish", color: "#aaaaaa" } });
  m.ok(set(16));
  m.ok({ type: "create_element", elementId: "w", kind: "wall", levelId: "L1", placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } }, size: { heightMm: 3000, thicknessMm: 150 }, values: { "material.layer_set": "project.set" } });
  m.ok({ type: "create_sheet", sheetId: "s", number: "A-1", name: "BOARDS", discipline: "architecture" });
  m.ok({ type: "add_field_block", itemId: "b", sheetId: "s", at: { x: 20, y: 20 }, block: { template: "Boards", subjectId: "w", calc: { template: LAYER_PACKAGES_SHEET_ID, options: { products: PRODUCTS } } } });
  for (const c of more) m.ok(c);
  return m.head;
}
const spec = (options: Record<string, unknown>, subjectId: string | null = "w") => layerPackagesSheetSpec(model(), { ...(subjectId ? { subjectId: asElementId(subjectId) } : {}), options });
const refused = (...args: Parameters<typeof spec>) => { const s = spec(...args); return "refused" in s ? s.refused : ""; };

describe("the boards block", () => {
  it("prints the order, the layers with no product and the problems", () => {
    const s = spec({ products: `${PRODUCTS}; project.tile, 1, 5`, elementIds: "gone" });
    if ("refused" in s) throw new Error(s.refused);
    expect(s.sections?.map((x) => x.title)).toEqual(["Order", "Layers with no product here", "Problems"]);
    expect(s.sections?.[0]?.rows[0]).toEqual(["board", expect.anything(), expect.anything(), expect.anything(), expect.anything(), "6", expect.anything()]);
    expect(s.sections?.[2]?.rows.map((r) => r[1])).toEqual(["gone is not in the model.", "None of these elements has project.tile."]);
  });

  it("redraws its sheet when a door goes in or the layers change", () => {
    const door: Command = { type: "create_hosted", elementId: "d", kind: "opening", openingType: "door", hostId: "w", s: 3000, side: 1, size: { widthMm: 900, heightMm: 2100 } };
    for (const change of [door, set(13)]) expect(findImpactedSheets(model(), model(change)).map((x) => x.sheetId)).toContain("s");
  });

  it("refuses in words", () => {
    expect(refused({})).toMatch(/Give products as/);
    expect(refused({ products: "project.board, 3" })).toMatch(/Give products as/);
    expect(refused({ products: "project.board, three, 0" })).toMatch(/Give products as/);
    expect(refused({ products: "project.board, 0, 0" })).toMatch(/above 0/);
    expect(refused({ products: PRODUCTS, waste: 5 })).toMatch(/waste is not an option/);
    expect(refused({ products: PRODUCTS, elementIds: 4 })).toMatch(/commas between/);
    expect(refused({ products: PRODUCTS }, null)).toMatch(/Place this block on a wall/);
  });
});
