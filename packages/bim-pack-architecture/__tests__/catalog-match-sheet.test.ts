// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { asElementId, findImpactedSheets, type Command } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { CATALOG_MATCH_SHEET_ID, catalogMatchSheetSpec } from "../src";

beforeAll(() => installFirstPartyAddOns());

const OPTIONS = { catalog: "list | 2026-A | made up", records: "B-1 | Board one | project.board; B-2 | | project.board, project.tile", picks: "project.board = B-1", pickedFrom: "2026-A" };
const set = (...ids: string[]): Command => ({ type: "save_catalog_entry", entry: { type: "material_layer_set", id: "project.set", name: "Set", layers: ids.map((materialId) => ({ materialId, thicknessMm: 150 / ids.length })) } });
/** One 6 × 3 m wall of board and wool. */
function model(...more: Command[]) {
  const m = twoLevels("catalog-match-sheet");
  for (const id of ["project.board", "project.wool", "project.tile"]) m.ok({ type: "save_catalog_entry", entry: { type: "material", id, name: id.slice(8), category: "finish", color: "#aaaaaa" } });
  m.ok(set("project.board", "project.wool"));
  m.ok({ type: "create_element", elementId: "w", kind: "wall", levelId: "L1", placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } }, size: { heightMm: 3000, thicknessMm: 150 }, values: { "material.layer_set": "project.set" } });
  m.ok({ type: "create_sheet", sheetId: "s", number: "A-1", name: "PRODUCTS", discipline: "architecture" });
  m.ok({ type: "add_field_block", itemId: "b", sheetId: "s", at: { x: 20, y: 20 }, block: { template: "Products", subjectId: "w", calc: { template: CATALOG_MATCH_SHEET_ID, options: OPTIONS } } });
  for (const c of more) m.ok(c);
  return m.head;
}
const spec = (over: Record<string, unknown> = {}, of = model(), subjectId: string | null = "w") => catalogMatchSheetSpec(of, { ...(subjectId ? { subjectId: asElementId(subjectId) } : {}), options: { ...OPTIONS, ...over } });
const refused = (...args: Parameters<typeof spec>) => { const s = spec(...args); return "refused" in s ? s.refused : ""; };
const rows = (s: ReturnType<typeof spec>, i = 0) => { if ("refused" in s) throw new Error(s.refused); return s.sections?.[i]?.rows ?? []; };

describe("the catalog block", () => {
  it("prints each material's record, or what is wrong", () => {
    expect(rows(spec()).map((r) => [r[0], r[2], r[3]])).toEqual([["board", "B-1, Board one", "Chosen"], ["wool", "-", "Nothing in this catalog fits"]]);
    expect(rows(spec({ pickedFrom: "2025-Z" }))[0]?.[3]).toBe("Chosen from another revision");
    expect(rows(spec({ picks: "" }), 1)).toEqual([["board", "B-1", "Board one"], ["board", "B-2", "-"]]);
    expect(rows(spec({ picks: "project.board = B-1; project.tile = B-2" }), 1).map((r) => r[1])).toEqual(["B-2 is picked for project.tile, which none of these elements has."]);
  });

  it("lists framed materials without a solid area and leaves air gaps out", () => {
    const wall = model({ type: "save_catalog_entry", entry: { type: "material_layer_set", id: "project.set", name: "Set", layers: [
      { materialId: "project.wool", thicknessMm: 120, studSpace: true },
      { materialId: "project.tile", thicknessMm: 30, function: "air_gap" },
    ] } });
    const records = "W-1 | Wool | project.wool";
    const open = spec({ records, picks: "" }, wall);
    const picked = spec({ records, picks: "project.wool = W-1" }, wall);
    expect(rows(open)).toEqual([["wool", "-", "-", "To choose"]]);
    expect(rows(picked)).toEqual([["wool", "-", "W-1, Wool", "Chosen"]]);
    expect(rows(picked, 1)).toEqual([]);
    for (const [sheet, count] of [[open, 1], [picked, 0]] as const) {
      if ("refused" in sheet) throw new Error(sheet.refused);
      expect(sheet.inputs.find((input) => input.key === "open")?.bind).toMatchObject({ value: count });
    }
  });

  it("redraws its sheet and asks again when the wall gets another layer", () => {
    const after = model(set("project.board", "project.wool", "project.tile"));
    expect(findImpactedSheets(model(), after).map((x) => x.sheetId)).toContain("s");
    expect(rows(spec({}, after)).map((r) => r[3])).toEqual(["Chosen", "To choose", "Nothing in this catalog fits"]);
  });

  it("keeps unread elements in the open count even when every measured material has a pick", () => {
    const s = spec({ elementIds: "missing", picks: "project.board = B-1" }, model(set("project.board")));
    if ("refused" in s) throw new Error(s.refused);
    expect(s.inputs.find((i) => i.key === "open")?.bind).toEqual({ from: "typed", value: 1 });
    expect(rows(s, 1)[0]?.[1]).toContain("missing");
    expect(s.reads).toContain("missing");
  });

  it("refuses in words", () => {
    expect(refused({ catalog: "list" })).toMatch(/Give the catalog as/);
    expect(refused({ picks: 123 })).toMatch(/picks/);
    expect(refused({ elementIds: false })).toMatch(/elementIds/);
    expect(refused({ records: "B-1 | Board | , ," })).toMatch(/material/);
    expect(refused({ records: "B-1" })).toMatch(/Give each record as/);
    expect(refused({ records: "" })).toMatch(/at least one record/);
    expect(refused({ picks: "B-1" })).toMatch(/Give each pick as/);
    expect(refused({ pickedFrom: "" })).toMatch(/which revision/);
    expect(refused({ price: 4 })).toMatch(/price is not an option/);
    expect(refused({}, model(), null)).toMatch(/Place this block on a wall/);
  });
});
