/**
 * @jest-environment node
 *
 * `ifc.imports` lists the records IFC imports left. A script that doesn't read that kind is told what to add, instead
 * of getting an empty list, and the number of objects left is given only when the script reads the whole model.
 */
import { ifcImportRecord, landImportChunk, type ModelState } from "@permitzip/bim-kernel";
import { hostModel } from "../../bim-ifc/__tests__/i9-fixtures";
import { defineScript, ifc, runScript, sliceModel, type IfcImportRead } from "../src";

const digest = `sha384:${"ab".repeat(48)}`;

function imported(): ModelState {
  const main = hostModel();
  const source = { id: "ver-1", label: "Shell", schema: "IFC4", storeys: [], products: [], file: { digest, schema: "IFC4" } };
  const record = ifcImportRecord({ main, landed: main, source: source as unknown as Parameters<typeof ifcImportRecord>[0]["source"], referenceId: "ref", sourceKey: "v1", planned: [] });
  const landed = record && landImportChunk(main, [record]);
  if (!landed?.ok) throw new Error("the record didn't land");
  return landed.model;
}

async function read(model: ModelState, reads: object): Promise<readonly IfcImportRead[]> {
  let out: readonly IfcImportRead[] = [];
  const script = defineScript({ kind: "layout", reads, parameters: {}, run(ctx) { out = ifc.imports(ctx); ctx.report("n", out.length); } });
  await runScript(script, { slice: sliceModel(model, script.manifest.reads), values: {}, scriptHash: "sha256:imports" });
  return out;
}

it("lists the imports, with the objects left only when the whole model is read", async () => {
  expect(await read(imported(), { all: true })).toEqual([expect.objectContaining({ label: "Shell", referenceId: "ref", digest, schema: "IFC4", placement: null, objects: 0 })]);
  expect(await read(imported(), { kinds: ["ifc_import"] })).toEqual([expect.objectContaining({ digest, objects: null })]);
});

it("is empty for a model with no import, and says what to read when the script doesn't", async () => {
  expect(await read(hostModel(), { all: true })).toEqual([]);
  await expect(read(imported(), { kinds: ["wall"] })).rejects.toThrow('include "ifc_import" in reads.kinds or set reads.all to true');
});
