/**
 * @jest-environment node
 *
 * Showcase sheet G-985 (#2294): a record set check of A-101 and A-106. The
 * record holds each page's sha384 fingerprint as seeded; the sheet draws
 * both sheets again each time it prints and compares. An edit to A-101
 * changes G-985, and undo restores the identical print.
 */
import { buildSheetSceneFor, planCommit, recordSetChanges, renderFieldBlock, sceneToSvg, sheetPrintHash, withUpgradePolicy, type Changeset, type Command, type ModelState } from "@permitzip/bim-kernel";
import { createShowcaseDemoModel } from "../src/seed";
import { SHOWCASE_RECORD_SET_BLOCK_ID, SHOWCASE_RECORD_SET_SHEET_ID } from "../src/seed/showcase-record-set";

let model: ModelState;
beforeAll(() => {
  model = createShowcaseDemoModel("showcase-record-set");
}, 300_000);

const print = (m: ModelState) => sceneToSvg(buildSheetSceneFor(m, SHOWCASE_RECORD_SET_SHEET_ID, { projectName: "Showcase" })).replace(/\u00a0/g, " ");
const block = (m: ModelState) => {
  const item = m.elements[SHOWCASE_RECORD_SET_BLOCK_ID];
  if (item?.kind !== "drawing_item" || !item.block) throw new Error("missing G-985 block");
  return item.block;
};
const actor = { id: "g985-test", name: "Record set test", kind: "human" } as const;
const commit = (head: ModelState, command: Command, history: readonly Changeset[] = []) => {
  const result = withUpgradePolicy(() => true, () => planCommit(head, [], {
    idempotencyKey: `g985-${command.type}-${history.length}`, baseRevision: head.revision, actor, command,
  }, () => "2026-12-27T12:00:00.000Z", history));
  if (!result.ok) throw new Error(result.error.message);
  return result;
};

describe("Showcase G-985: record set check", () => {
  it("is one sheet with a planned as-built record set of A-101 and A-106", () => {
    expect(model.elements[SHOWCASE_RECORD_SET_SHEET_ID]).toMatchObject({ kind: "sheet", number: "G-985" });
    expect(Object.values(model.elements).filter((e) => e.kind === "sheet" && Reflect.get(e, "number") === "G-985")).toHaveLength(1);
    const table = block(model).table;
    expect(table?.kind).toBe("record_set");
    if (table?.kind !== "record_set") return;
    expect(table.record.kind).toBe("mutiny.record_set_draft");
    expect(table.record.source).toEqual({ kind: "as_built" });
    expect(table.record.sheets.map((s) => s.number)).toEqual(["A-101", "A-106"]);
    expect(table.record.projectName).toBe("Showcase");
    expect(table.record.sheets[0]!.pageFingerprint).toBe(sheetPrintHash(model, "sheet-a101", "Showcase"));
    expect(Object.getPrototypeOf(table.record)).toBe(Object.prototype);
    expect(Object.getPrototypeOf(table.record.source)).toBe(Object.prototype);
    expect(Object.getPrototypeOf(table.record.sheets)).toBe(Array.prototype);
    for (const page of table.record.sheets) expect(Object.getPrototypeOf(page)).toBe(Object.prototype);
  });

  it("prints both sheets as matching the record, unsigned because not issued", () => {
    const table = block(model).table;
    if (table?.kind !== "record_set") throw new Error("not a record set table");
    expect(recordSetChanges(model, table.record).map((s) => s.status)).toEqual(["matches", "matches"]);
    const text = renderFieldBlock(model, block(model)).text;
    expect(text).toMatch(/A-101 \| LEVEL 1 ARCHITECTURAL FLOOR PLAN .*MATCHES RECORD/);
    expect(text).toMatch(/A-106 \| ROOF PLAN .*MATCHES RECORD/);
    expect(text).toMatch(/Status: PLANNED: 2 sheets print as planned/);
    expect(print(model)).toContain("RECORD SET CHECK");
    expect(print(model)).toMatch(/>MATCHES<\/text>.*>RECORD<\/text>/);
  });

  it("draws from the model each time: an edit to A-101 changes G-985, and undo restores it exactly", () => {
    const before = print(model);
    const { model: edited, changeset } = commit(model, {
      type: "create_text_note", itemId: "note-a101-as-built", ownerId: "sheet-a101", at: { x: 60, y: 60 }, width: 80, textSize: 3,
      paragraphs: [{ runs: [{ text: "AS BUILT: partition moved 200 mm east." }] }],
    });
    const after = print(edited);
    expect(after).not.toBe(before);
    expect(renderFieldBlock(edited, block(edited)).text).toMatch(/Status: CHANGED SINCE RECORD: A-101 \(changed since record\)\./);
    const { model: restored } = commit(edited, { type: "undo", revision: changeset.revision }, [changeset]);
    expect(print(restored)).toBe(before);
  });

  it("names a deleted sheet instead of dropping it", () => {
    const { model: edited } = commit(model, { type: "delete_sheet", sheetId: "sheet-a106" });
    expect(renderFieldBlock(edited, block(edited)).text).toMatch(/A-106 \| ROOF PLAN .*SHEET DELETED/);
  });
});
