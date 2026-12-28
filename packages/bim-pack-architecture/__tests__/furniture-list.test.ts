// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { findImpactedSheets, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { FURNITURE_LIST_SHEET, FURNITURE_LIST_SHEET_ID, furnitureList, parseFurnitureLines, type FurnitureList, type FurnitureListOptions } from "../src";

beforeAll(() => installFirstPartyAddOns());

const piece = (elementId: string, label: string, x: number, y: number, more: { mark?: string; typeId?: string; category?: string; size?: object; baseOffsetMm?: number } = {}) => ({
  type: "create_element", kind: "component", elementId, levelId: "G", category: more.category ?? "furniture", label, placement: { kind: "point", position: { x, y } },
  size: more.size ?? { widthMm: 500, depthMm: 500, heightMm: 800 }, ...(more.typeId ? { typeId: more.typeId } : {}), ...(more.mark ? { values: { mark: more.mark } } : {}), ...(more.baseOffsetMm ? { baseOffsetMm: more.baseOffsetMm } : {}),
});
const CHAIR = { type: "create_element_type", typeId: "chair-type", name: "Chair", forKinds: ["component"], values: { manufacturer: "Sample Co.", model: "C100" } };
/** A 6 x 4 m room with two chairs of one type and an unmarked table. A third chair stands outside it. */
function model(...more: object[]): ModelState {
  return withUpgradePolicy(() => true, () => {
    const t = twoLevels("furniture-list");
    for (const c of [
      { type: "create_level", levelId: "G", name: "Ground", elevationMm: 20_000 },
      { type: "create_space", spaces: [{ spaceId: "R", number: "101", name: "Office", levelId: "G", outline: [{ x: 0, y: 0 }, { x: 6000, y: 0 }, { x: 6000, y: 4000 }, { x: 0, y: 4000 }] }] },
      CHAIR,
      piece("c1", "Chair", 1000, 1000, { mark: "C-1", typeId: "chair-type" }), piece("c2", "Chair", 2000, 1000, { mark: "C-1", typeId: "chair-type" }), piece("c3", "Chair", 9000, 1000, { mark: "C-1", typeId: "chair-type" }),
      piece("t1", "Table", 3000, 2000, { size: { widthMm: 1600, depthMm: 800, heightMm: 740 } }),
      ...more,
    ]) t.ok(c as Command);
    return t.head;
  });
}
function list(m: ModelState, options: FurnitureListOptions = {}): FurnitureList {
  const out = furnitureList(m, options);
  if ("refused" in out) throw new Error(out.refused);
  return out;
}
const said = (l: FurnitureList) => l.problems.map((p) => [p.problem, p.ids]);

describe("furnitureList", () => {
  it("counts pieces by mark, kind, size and product, with the rooms they stand in", () => {
    const l = list(model());
    expect(l.quantity).toBe(4);
    expect(l.rows).toEqual([
      { mark: "C-1", name: "Chair", category: "furniture", product: "Sample Co. C100", sizeMm: { width: 500, depth: 500, height: 800 }, quantity: 3, ids: ["c1", "c2", "c3"], rooms: [{ spaceId: "R", number: "101", quantity: 2 }, { spaceId: null, number: null, quantity: 1 }] },
      { mark: null, name: "Table", category: "furniture", product: null, sizeMm: { width: 1600, depth: 800, height: 740 }, quantity: 1, ids: ["t1"], rooms: [{ spaceId: "R", number: "101", quantity: 1 }] },
    ]);
    expect(said(l)).toEqual([["no_mark", ["t1"]], ["no_product", ["t1"]], ["in_no_room", ["c3"]]]);
  });

  it("only accepts an explicit part ID while the chair is placed, including after undo", () => {
    const t = twoLevels("planned-chair");
    const options = { ids: ["chair"], expected: [{ mark: "C-1", quantity: 1 }] };
    const request = { options: { ids: "chair", expected: "C-1 = 1" } };
    const block = () => FURNITURE_LIST_SHEET.build(t.head, request);
    t.ok({ type: "plan_part", partId: "chair", typeId: "chair-type", levelHint: "L1", mark: "C-1",
      partType: { familyName: "Chair", typeName: "Office", category: "generic", typeParams: [], typeValues: {}, instanceParams: [], connectors: [],
        geometry: [{ kind: "box", center: [0, 0, 400], size: [500, 500, 800] }], symbol: [{ kind: "rect", center: [0, 0], size: [500, 500] }],
        tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "test" } } });
    const planned = t.head.elements.chair;
    if (planned?.kind !== "part") throw new Error("Missing planned chair");
    expect(FURNITURE_LIST_SHEET.additionalReads?.(t.head, request)(planned)).toBe(true);
    expect(FURNITURE_LIST_SHEET.additionalReads?.(t.head, { options: { ids: "other" } })(planned)).toBe(false);
    const refused = { refused: expect.stringMatching(/chair.*placed part/) };
    expect(furnitureList(t.head, options)).toEqual(refused);
    expect(block()).toEqual(refused);

    t.ok({ type: "place_planned_part", partId: "chair", levelId: "L1", position: { x: 2000, y: 3000 } });
    expect(list(t.head, options)).toMatchObject({ quantity: 1, rows: [{ mark: "C-1", ids: ["chair"] }] });
    expect(block()).not.toHaveProperty("refused");
    t.ok({ type: "undo", revision: t.head.revision });
    expect(furnitureList(t.head, options)).toEqual(refused);
    expect(block()).toEqual(refused);
  });

  it("keeps to the rooms or pieces named", () => {
    expect(list(model(), { spaceIds: ["R"] }).quantity).toBe(3);
    expect(list(model(), { ids: ["c3"] }).rows[0]).toMatchObject({ quantity: 1, rooms: [{ spaceId: null }] });
  });

  it.each([false, true])("counts a chair in the smaller enclosing room with reversed insertion order %s", reverse => {
    const source = model({ type: "create_space", spaces: [{ spaceId: "N", number: "102", name: "Nook", levelId: "G",
      outline: [{ x: 500, y: 500 }, { x: 1500, y: 500 }, { x: 1500, y: 1500 }, { x: 500, y: 1500 }] }] });
    const m = reverse ? { ...source, elements: Object.fromEntries(Object.entries(source.elements).reverse()) } : source;
    expect(list(m, { spaceIds: ["N"] })).toMatchObject({ quantity: 1, rows: [{ ids: ["c1"], rooms: [{ spaceId: "N", number: "102", quantity: 1 }] }] });
    expect(list(m, { spaceIds: ["R"] }).quantity).toBe(2);
  });

  it("finds one mark on two pieces, two marks on one piece, and a piece placed twice", () => {
    const m = model(piece("d1", "Desk", 4000, 3000, { mark: "C-1" }), piece("d2", "Desk", 5000, 3000, { mark: "D-2" }), piece("d3", "Desk", 5010, 3010, { mark: "D-2" }));
    const found = said(list(m, { ids: ["c1", "d1", "d2", "d3"] }));
    expect(found).toContainEqual(["mark_shared", ["c1", "d1"]]);
    expect(found).toContainEqual(["two_marks", ["d1", "d2", "d3"]]);
    expect(found).toContainEqual(["same_place", ["d2", "d3"]]);
  });

  it("doesn't call a wall cabinet over a base cabinet a second copy", () => {
    const size = { widthMm: 600, depthMm: 600, heightMm: 900 };
    const m = model(piece("b", "Base", 4000, 3000, { mark: "B", category: "casework", size }), piece("w", "Wall", 4000, 3000, { mark: "W", category: "casework", size, baseOffsetMm: 1400 }));
    expect(said(list(m)).map((p) => p[0])).not.toContain("same_place");
  });

  it("compares with a list: counts, products, and lines on one side only", () => {
    const m = model(piece("d1", "Desk", 4000, 3000, { mark: "D-1" }));
    const messages = list(m, { expected: [{ mark: "C-1", quantity: 4, product: "Other Co. X" }, { mark: "S-1", quantity: 1 }] }).problems.map((p) => p.message);
    expect(messages).toContain("The list has 4 of C-1. 3 are placed.");
    expect(messages).toContain("The list has Other Co. X for C-1. The model has Sample Co. C100.");
    expect(messages).toContain("The list has 1 of S-1. None is placed.");
    expect(messages).toContain("1 of D-1 is placed. The list doesn't have it.");
    expect(said(list(model(), { expected: [{ mark: "C-1", quantity: 3, product: "sample co.  c100" }] })).map((p) => p[0])).toEqual(["no_mark", "no_product", "in_no_room"]);
  });

  it("lists what a schedule leaves out", () => {
    expect(said(list(model(), { ids: ["c1", "c2"], scheduledIds: ["c1"] }))).toEqual([["not_scheduled", ["c2"]]]);
  });

  it.each([
    [{ spaceIds: ["x"] }, /x isn't a room/],
    [{ ids: ["R"] }, /R isn't furniture/],
    [{ expected: [{ mark: "A", quantity: 1 }, { mark: "A", quantity: 2 }] }, /A is on the list twice/],
    [{ expected: [{ mark: "A", quantity: 1.5 }] }, /a whole number/],
  ])("refuses %j in plain words", (options, words) => {
    const out = furnitureList(model(), options);
    expect("refused" in out ? out.refused : "").toMatch(words);
  });
});

describe("the furniture list block", () => {
  it("reads a list typed as text", () => {
    expect(parseFurnitureLines("T-1 = 1; C-1 = 4 = Sample Co. C100")).toEqual([{ mark: "T-1", quantity: 1 }, { mark: "C-1", quantity: 4, product: "Sample Co. C100" }]);
    for (const bad of ["", "T-1", "T-1 = one", "T-1 = 1 = "]) expect(parseFurnitureLines(bad)).toBeNull();
  });

  it("prints the rows, and marks the sheet when a piece or its type changes", () => {
    const out = FURNITURE_LIST_SHEET.build(model(), { options: { spaceIds: "R", expected: "C-1 = 2" } });
    if ("refused" in out) throw new Error(out.refused);
    expect(out.sections?.[0]?.rows.map((r) => [r[0], r[1], r[3], r[4], r[5]])).toEqual([["C-1", "Chair", "Sample Co. C100", "101", "2"], ["None", "Table", "Not given", "101", "1"]]);
    const sheet = [
      { type: "create_sheet", sheetId: "A1", number: "A-1", name: "Furniture", discipline: "architecture" },
      { type: "add_field_block", itemId: "b", sheetId: "A1", at: { x: 10, y: 10 }, block: { template: "Furniture", title: "FURNITURE", calc: { template: FURNITURE_LIST_SHEET_ID, options: {} } } },
    ];
    const hit = (more: object): string[] => findImpactedSheets(model(...sheet), model(...sheet, more)).map((s) => s.sheetId);
    expect(hit(piece("c4", "Chair", 2000, 3000, { mark: "C-1", typeId: "chair-type" }))).toContain("A1");
    expect(FURNITURE_LIST_SHEET.build(model(), { options: { room: "R" } })).toHaveProperty("refused");
  });
});
