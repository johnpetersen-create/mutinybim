/**
 * @jest-environment node
 *
 * A live load-summary block is part of the shared sheet scene, so the screen,
 * the PDF and the print-check digests all draw it: live text on a working
 * sheet, the frozen text on an issued copy, and an edit to the distribution it
 * summarises counts as a change to the sheet (and an unrelated edit does not).
 */
import { asElementId, buildSheetSceneFor, renderCalcBlock, sheetDependsOn, type BimElement, type ModelState } from "../src";
import { QUANTITY_CHANGE_SHEET_ID } from "../src/calc-sheets";
import { LOAD_SUMMARY_TEMPLATE, LOAD_SUMMARY_TITLE } from "../src/blocks/render";
import type { DrawingItem } from "../src/documents";
import type { ElementId } from "../src/types";
import { typeRecord, wallRecord } from "./q7-fixtures";
import { referenceBuilding } from "./fixtures/electrical-building";

const BLOCK_ID = "blk-1";
const OPTS = { projectName: "Load study" };

function sheetWithBlock(): ModelState {
  const b = referenceBuilding();
  b.ok({ type: "create_sheet", sheetId: "s1", number: "E-001", name: "Load study" });
  const sheet = b.head.elements["s1"];
  const item: DrawingItem = { id: BLOCK_ID as ElementId, version: 1, authoredRev: {}, kind: "drawing_item", ...(sheet?.partition ? { partition: sheet.partition } : {}), ownerId: "s1" as ElementId, shape: "field_block", points: [{ x: 600, y: 40 }], block: { template: LOAD_SUMMARY_TEMPLATE, title: LOAD_SUMMARY_TITLE } };
  return { ...b.head, elements: { ...b.head.elements, [BLOCK_ID]: item } };
}

function blockLines(model: ModelState, opts: Parameters<typeof buildSheetSceneFor>[2] = OPTS): string[] {
  const block = (buildSheetSceneFor(model, "s1", opts).textBlocks ?? []).find((t) => t.itemId === BLOCK_ID);
  return (block?.layout.lines ?? []).map((l) => l.pieces.map((p) => p.text).join(""));
}

describe("field blocks in the sheet scene", () => {
  it("draws the live load summary at its point, title first", () => {
    const model = sheetWithBlock();
    const block = (buildSheetSceneFor(model, "s1", OPTS).textBlocks ?? []).find((t) => t.itemId === BLOCK_ID);
    expect(block?.origin).toEqual({ x: 600, y: 40 });
    const lines = blockLines(model);
    expect(lines[0]).toBe(LOAD_SUMMARY_TITLE);
    expect(lines[1]).toBe("Total connected 72.74 kVA = 87 A at 480Y/277V");
  });

  it("an issued copy draws the text frozen at issue, not today's", () => {
    const model = sheetWithBlock();
    const lines = blockLines(model, { ...OPTS, frozenBlocks: { [BLOCK_ID]: { text: "Total connected 1 kVA", unresolved: [], dependsOn: [] } } });
    expect(lines).toEqual([LOAD_SUMMARY_TITLE, "Total connected 1 kVA"]);
  });

  it("a sheet with no block draws no block text", () => {
    const b = referenceBuilding();
    b.ok({ type: "create_sheet", sheetId: "s1", number: "E-001", name: "Load study" });
    expect(buildSheetSceneFor(b.head, "s1", OPTS).textBlocks).toEqual([]);
  });

  it("redraws a quantity change block when a room supplies a named space's area", () => {
    const model = sheetWithBlock();
    const item = model.elements[BLOCK_ID];
    if (item?.kind !== "drawing_item") throw new Error("Missing sheet block");
    const base = { version: 1, authoredRev: {}, name: "Studio", number: "101" };
    const room: BimElement = {
      ...base, kind: "room", id: asElementId("r"), areaSqM: 12,
      outline: [{ x: 0, y: 0 }, { x: 3000, y: 0 }, { x: 3000, y: 4000 }, { x: 0, y: 4000 }],
    };
    const space: BimElement = {
      ...base, kind: "space", id: asElementId("s"), origin: { kind: "drawn" }, bounds: { kind: "rooms", roomIds: [room.id] },
    };
    const calc = { template: QUANTITY_CHANGE_SHEET_ID, options: { from: "First", to: "Second", added: space.id } };
    const block = { ...item, block: { template: "Quantity change", calc } };
    const before = { ...model, elements: { ...model.elements, [BLOCK_ID]: block, r: room, s: space } };
    const after = { ...before, elements: { ...before.elements, r: { ...room, areaSqM: 20 } } };
    expect(renderCalcBlock(after, calc, undefined).text).not.toBe(renderCalcBlock(before, calc, undefined).text);
    const reads = sheetDependsOn(before, "s1", { includeMarkups: false });
    expect(reads(room.id, room)).toBe(true);
    expect(reads("other", { ...room, id: asElementId("other") })).toBe(false);
  });

  it("redraws a quantity change block when an instance of a named type changes", () => {
    const model = sheetWithBlock();
    const item = model.elements[BLOCK_ID];
    if (item?.kind !== "drawing_item") throw new Error("Missing sheet block");
    const type = typeRecord("partition", "Partition", { classification: [{ system: "firm:cost_codes", code: "W1" }] });
    const wall = wallRecord("wall", { x: 0, y: 0 }, { x: 4000, y: 0 }, { typeId: type.id });
    const calc = { template: QUANTITY_CHANGE_SHEET_ID, options: { from: "First", to: "Second", added: type.id } };
    const block = { ...item, block: { template: "Quantity change", calc } };
    const before = { ...model, elements: { ...model.elements, [BLOCK_ID]: block, partition: type, wall } };
    const reads = sheetDependsOn(before, "s1", { includeMarkups: false });
    expect(reads(wall.id, wall)).toBe(true);
    expect(reads("other", wallRecord("other", { x: 0, y: 0 }, { x: 4000, y: 0 }, { typeId: asElementId("different") }))).toBe(false);
    expect(reads("new", { ...wall, id: asElementId("new") })).toBe(true);
  });

  it("the sheet depends on the distribution the block summarises, not on unrelated elements", () => {
    const model = sheetWithBlock();
    const depends = sheetDependsOn(model, "s1");
    for (const id of ["mdp", "l1", "k1"]) expect(depends(id, model.elements[id])).toBe(true);
    expect(depends("lvl-1", model.elements["lvl-1"])).toBe(false);
  });
});
