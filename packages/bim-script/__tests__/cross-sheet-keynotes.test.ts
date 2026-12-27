/** @jest-environment node */
import { buildSheetSceneFor, type DrawingItem, type ModelState, type Sheet } from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { commit, modelOf } from "../../bim-kernel/__tests__/q7-fixtures";
import example from "../examples/cross-sheet-keynotes";
import { defineScript, documents, runScript, sliceModel, type KeynoteConsistencyOptions, type KeynoteConsistencyReport } from "../src";

const tableId = "synthetic-cross-sheet-keynotes";
let model: ModelState;
let sheets: Sheet[];
let blocks: DrawingItem[];
let options: KeynoteConsistencyOptions;

beforeAll(async () => {
  const initial = modelOf([], "cross-sheet-witness");
  const staged = await runScript(example, { slice: sliceModel(initial, example.manifest.reads, [], Object.values(PROTOCOL_FEATURES)), values: {}, scriptHash: "keynote-witness" });
  if (staged.kind !== "edits") throw new Error("Missing synthetic sheet preview");
  model = staged.batches.reduce((head, batch) => commit(head, batch), initial);
  sheets = Object.values(model.elements).filter((it): it is Sheet => it.kind === "sheet").sort((a, b) => a.number.localeCompare(b.number));
  blocks = sheets.map((sheet) => Object.values(model.elements).find((it): it is DrawingItem =>
    it.kind === "drawing_item" && it.ownerId === sheet.id && it.block?.table?.kind === "keynotes",
  )!);
  options = { tableId, sheetIds: sheets.map((s) => s.id) };
});

async function report(head: ModelState, args = options, complete = true): Promise<KeynoteConsistencyReport> {
  const script = defineScript({
    kind: "layout",
    reads: complete ? { all: true } : { kinds: ["sheet"] },
    parameters: {},
    run(ctx) { ctx.report("Review", documents.checkKeynoteConsistency(ctx, args)); },
  });
  const result = await runScript(script, { slice: sliceModel(head, script.manifest.reads), values: {}, scriptHash: "keynote-audit" });
  if (result.kind !== "edits") throw new Error("Expected read-only report");
  expect(result.batches).toEqual([]);
  return result.report?.[0]?.value as KeynoteConsistencyReport;
}

function update(head: ModelState, block: DrawingItem, next: { caption?: string; omit?: boolean; otherTable?: boolean; keyScope?: 'visible_defined' | 'all_defined' }): ModelState {
  const inherited = block.block?.table;
  if (inherited?.kind !== "keynotes") throw new Error("Expected a native keynote list");
  return commit(head, {
    type: "edit_field_block", itemId: block.id,
    table: { ...inherited, ...(next.keyScope ? { keyScope: next.keyScope } : {}), table: { ...inherited.table,
      id: next.otherTable ? "separate-dictionary" : tableId,
      revision: 2,
      keynotes: [
        ...(next.omit ? [] : [{ key: "KS1", text: next.caption ?? "Keep the existing curb." }]),
        { key: "not-shown", text: "Unused note: " + block.id },
      ],
    } },
  });
}

it("reports the two conflicting printed values and exact native locators in stable ordering", async () => {
  const out = await report(model);
  expect(await report(model, { ...options, sheetIds: [...options.sheetIds].reverse() })).toEqual(out);
  expect(out).toMatchObject({ modelId: model.modelId, revision: model.revision, tableId, keysCompared: 1, notChecked: [] });
  expect(out.disagreements).toEqual([{ key: "KS1", occurrences: expect.arrayContaining(sheets.map((sheet, i) => ({
    sheetId: sheet.id, sheetNumber: sheet.number, blockId: blocks[i]!.id,
    keySourceSheetId: sheet.id, tableRevision: 1,
    text: i === 0 ? "Keep the existing curb." : "Replace the existing curb.",
  }))) }]);
  for (const [i, sheet] of sheets.entries()) {
    const scene = buildSheetSceneFor(model, sheet.id, { projectName: "Synthetic proof" });
    const text = scene.primitives.flatMap((it) => it.kind === "text" && it.noteId === blocks[i]!.id ? [it.text] : []).join(" ");
    expect(text).toContain(i === 0 ? "Keep the existing curb." : "Replace the existing curb.");
  }
});

it("clears the finding after an exact native correction without comparing unused dictionary rows", async () => {
  const next = update(update(model, blocks[0]!, {}), blocks[1]!, {});
  expect(await report(next)).toMatchObject({ keysCompared: 1, disagreements: [], notChecked: [] });
});

it("does not compare different table IDs and reports missing coverage", async () => {
  const next = update(model, blocks[1]!, { otherTable: true });
  expect(await report(next)).toMatchObject({ keysCompared: 0, disagreements: [], notChecked: [{ sheetId: sheets[1]!.id, reason: "no_table" }] });
});

it("does not count the renderer's missing-description marker as a conflict or a match", async () => {
  const next = update(model, blocks[1]!, { omit: true });
  expect(await report(next)).toMatchObject({ keysCompared: 0, disagreements: [], notChecked: [{ sheetId: sheets[1]!.id, blockId: blocks[1]!.id, tableRevision: 2, key: "KS1", reason: "missing_description" }] });
});

it("rejects partial reads, duplicate sheet IDs, a number in place of its ID, and a blank table ID", async () => {
  await expect(report(model, options, false)).rejects.toThrow("complete working model");
  await expect(report(model, { ...options, sheetIds: [sheets[0]!.id, sheets[0]!.id] })).rejects.toThrow("distinct live sheet IDs");
  await expect(report(model, { ...options, sheetIds: [sheets[0]!.id, sheets[1]!.number] })).rejects.toThrow("not an exact live sheet ID");
  await expect(report(model, { ...options, tableId: "" })).rejects.toThrow("exact stored ID");
});

it("distinguishes a selected sheet whose dictionary prints no keys", async () => {
  const viewports = Object.values(model.elements).filter((it) => it.kind === "viewport" && it.sheetId === sheets[1]!.id);
  expect(viewports).toHaveLength(1);
  const empty = commit(model, { type: "remove_viewport", viewportId: viewports[0]!.id });
  expect(await report(empty)).toMatchObject({
    keysCompared: 0, disagreements: [],
    notChecked: [{ sheetId: sheets[1]!.id, blockId: blocks[1]!.id, reason: "no_rendered_keys" }],
  });
});

it("compares untagged dictionary entries only when both blocks print all rows", async () => {
  const first = update(model, blocks[0]!, { keyScope: "all_defined" });
  const both = update(first, blocks[1]!, { keyScope: "all_defined" });
  expect(await report(both)).toMatchObject({ keysCompared: 2, disagreements: [{ key: "not-shown" }] });
  const filtered = update(first, blocks[1]!, { keyScope: "visible_defined" });
  expect(await report(filtered)).toMatchObject({ keysCompared: 1, disagreements: [] });
});

it("skips an empty filtered block without claiming it printed a missing-description marker", async () => {
  const head = update(model, blocks[1]!, { omit: true, keyScope: "visible_defined" });
  expect(await report(head)).toMatchObject({ keysCompared: 0, notChecked: [{ reason: "no_rendered_keys" }] });
});

it("previews two new sheets without changing existing numbers, including Showcase G-940", async () => {
  let existing = modelOf([], "occupied-keynote-numbers");
  for (const number of ["G-940", "g-941", "G-943"]) {
    existing = commit(existing, { type: "create_sheet", sheetId: "existing-" + number, number, name: "Existing " + number });
  }
  const staged = await runScript(example, { slice: sliceModel(existing, example.manifest.reads, [], Object.values(PROTOCOL_FEATURES)), values: {}, scriptHash: "occupied-keynotes" });
  if (staged.kind !== "edits") throw new Error("Missing synthetic sheet preview");
  const after = staged.batches.reduce((head, batch) => commit(head, batch), existing);
  const added = Object.values(after.elements).filter((item): item is Sheet => item.kind === "sheet" && !existing.elements[item.id]);
  expect(added.map(sheet => sheet.number).sort()).toEqual(["G-942", "G-944"]);
  for (const sheet of Object.values(existing.elements)) expect(after.elements[sheet.id]).toEqual(sheet);
});
