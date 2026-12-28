/** @jest-environment node */
import { DEFAULT_SETTINGS, executeCommand, sheetTitleBlock, type ModelState, type Revision, type Sheet } from "@permitzip/bim-kernel";
import example from "../examples/sheet-matching-set";
import { documents, runScript, sliceModel, units } from "../src";

const strip = documents.titleBlockDefinition({ stripWidth: units.mm(80), slots: [{ kind: "graphic", texts: [{ field: "sheet_number", x: 10, y: 34, capMm: 10 }] }] });

function apply(model: ModelState, commands: readonly Parameters<typeof executeCommand>[1][]): ModelState {
  return commands.reduce((m, command) => {
    const done = executeCommand(m, command);
    if (!done.ok) throw new Error(done.error.message);
    return done.model;
  }, model);
}

async function addSheet(model: ModelState): Promise<Sheet> {
  const out = await runScript(example, { slice: sliceModel(model, example.manifest.reads), values: {}, scriptHash: "sha256:sheet-matching-set" });
  if (out.kind !== "edits") throw new Error(`Expected edits, got ${JSON.stringify(out)}`);
  const next = apply(model, out.batches);
  return Object.values(next.elements).find((e): e is Sheet => e.kind === "sheet" && e.number === "G-NEXT")!;
}

const empty: ModelState = { modelId: "sheet-matching-set", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };

test("the example's sheet prints with the title block the set uses most", async () => {
  const row = { id: "studio:strip", revision: 1, name: "Sample Studio strip", definition: strip };
  const set = apply(empty, [
    { type: "create_sheet", sheetId: "g1", number: "G-001", name: "Cover", titleBlock: "iso_a1_mutinybim" },
    { type: "create_sheet", sheetId: "a1", number: "A-101", name: "Plan", titleBlockRow: row },
    { type: "create_sheet", sheetId: "a2", number: "A-102", name: "Plan", titleBlockRow: row },
  ]);
  expect(sheetTitleBlock(await addSheet(set))).toMatchObject({ source: "library", rowId: "studio:strip" });
});

test("a model with no sheets still gets the built-in ARCH D", async () => {
  expect(sheetTitleBlock(await addSheet(empty))).toMatchObject({ source: "built_in", name: "arch_d_mutinybim" });
});
