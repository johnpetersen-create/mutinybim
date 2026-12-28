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
  const source = { id: "ver-1", label: "Shell", disciplines: [], schema: "IFC4", storeys: [{ sourceId: "S1", name: "Level 1", elevationMm: 0 }], products: [], file: { digest, schema: "IFC4" } };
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

it("tells a level the script didn't read from one that is gone", async () => {
  const model = imported();
  const { L1, ...others } = model.elements;
  if (!L1) throw new Error("no level");
  const gone: ModelState = { ...model, elements: { ...others, L1: { ...L1, deleted: true } as typeof L1 } };
  const level = async (m: ModelState, reads: object) => (await read(m, reads))[0]?.storeys;
  const at = { ifcGlobalId: "S1", levelId: "L1" };
  expect(await level(model, { all: true })).toEqual([{ ...at, levelName: "Level 1", state: "here" }]);
  expect(await level(model, { kinds: ["ifc_import"], levels: true })).toEqual([{ ...at, levelName: "Level 1", state: "here" }]);
  expect(await level(model, { kinds: ["ifc_import"] })).toEqual([{ ...at, levelName: null, state: "not read" }]);
  expect(await level(gone, { kinds: ["ifc_import"], levels: true })).toEqual([{ ...at, levelName: null, state: "gone" }]);
  expect(await level(gone, { all: true })).toEqual([{ ...at, levelName: null, state: "gone" }]);
});

it("gives null for the storeys when the import had no room to keep them, never an empty list", async () => {
  const model = imported();
  const elements = Object.fromEntries(Object.entries(model.elements).map(([id, el]) => {
    if (String(el.kind) !== "ifc_import") return [id, el];
    const { storeys: _left, ...others } = el as unknown as Record<string, unknown>;
    return [id, { ...others, leftOut: ["storeys"] }];
  })) as unknown as ModelState["elements"];
  expect((await read({ ...model, elements }, { all: true }))[0]?.storeys).toBeNull();
});

it("counts by the import's key, so two imports under one key report the same objects", async () => {
  const model = imported();
  const record = Object.values(model.elements).find((el) => String(el.kind) === "ifc_import");
  if (!record) throw new Error("no record");
  const wall = { id: "imp.v1.wall", kind: "wall", version: 0, authoredRev: {}, provenance: { ifcGlobalId: "3vB2YO$MX4xv5uCqZZG05x" } };
  const twin = { ...record, id: `${record.id}0` };
  const both = { ...model, elements: { ...model.elements, [twin.id]: twin, [wall.id]: wall } } as unknown as ModelState;
  expect((await read(both, { all: true })).map((i) => i.objects)).toEqual([1, 1]);
});
