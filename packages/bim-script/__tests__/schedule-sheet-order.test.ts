/**
 * @jest-environment node
 *
 * documents.schedule lists the sheets in set order under discipline headings,
 * and documents.scheduleFields names every field a list of sheets can show.
 */
import { DEFAULT_SETTINGS, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { defineScript, documents, runScript, sliceModel, type ScriptContext } from "../src";

const EMPTY: ModelState = { modelId: "sheet-order", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
async function run<T>(body: (ctx: ScriptContext) => T): Promise<T | undefined> {
  let out: T | undefined;
  const script = defineScript({ kind: "layout", reads: { kinds: ["sheet", "view", "viewport"] }, parameters: {}, run(ctx) { ctx.label("Index"); out = body(ctx); ctx.report("Done", true); } });
  await runScript(script, { slice: sliceModel(EMPTY, script.manifest.reads, [], []), values: {}, scriptHash: "sha256:sheet-order" });
  return out;
}

it("names the fields a list of sheets can show", async () => {
  const fields = await run((ctx) => documents.scheduleFields(ctx, "doc.sheet")[0]?.fields.map((f) => f.path));
  expect(fields).toEqual(["discipline", "set_order", "number", "name", "numbering_scope", "revision", "revision_date", "revision_description"]);
});

it("lists the sheets in set order, and takes discipline as a column", async () => {
  const rows = await run((ctx) => {
    for (const number of ["A-101", "Z-9", "G-001", "S-101"]) documents.sheet(ctx, { number, name: `Sheet ${number}` });
    const index = documents.schedule(ctx, { name: "Index", classes: ["doc.sheet"], columns: ["set_order", "number", "discipline"], sort: ["set_order"], groups: ["discipline"] });
    return documents.scheduleRows(ctx, index).rows.map((r) => r.display);
  });
  expect(rows).toEqual([["1", "G-001", "General"], ["2", "S-101", "Structural"], ["3", "A-101", "Architectural"], ["4", "Z-9", ""]].map(([set_order, number, discipline]) => ({ set_order, number, discipline })));
});
