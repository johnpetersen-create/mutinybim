/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { importIfc } from "@permitzip/bim-ifc";
import { asElementId, landImport, type ModelState } from "@permitzip/bim-kernel";
import { architectureAndStructure, hostModel } from "../../bim-ifc/__tests__/i9-fixtures";
import { READ, segment, start } from "../../bim-ifc/__tests__/revit-mep-fixtures";
import { defineScript, ifc, runScript, searchReference, sliceModel } from "../src";

beforeAll(() => installFirstPartyAddOns());

it.each(["file material", "selected product", "G-919"])("finds the pipe choices example for %s", (query) => {
  expect(searchReference(query, 3).map((hit) => hit.name)).toContain("ifc-pipe-choices");
});

it("reads only the requested pipe and returns detached decisions, even to local scripts", async () => {
  const t = start();
  for (const y of [0, 2000]) {
    const pipe = segment(t, "IFCPIPESEGMENT", "Drain", [0, y, 3100], [3000, y, 3000], { r: 48.26 / 2 });
    t.pset("Mechanical", [pipe.id], { "System Classification": "Sanitary", "System Name": "Sanitary 1", Material: "Plastic" });
  }
  const opts = { model: hostModel(), ...READ };
  const text = t.text();
  const group = importIfc(text, opts).report.pipeMaterialReview?.materials[0]?.products.find((p) => p.productId === "plumbing_gas.pvc_dwv_sch40");
  if (!group) throw new Error("PVC missing from review");
  const plan = importIfc(text, { ...opts, chosenPipeMaterialGroups: [group.id] });
  const { model, dropped } = landImport(opts.model, plan.records);
  expect(dropped).toEqual([]);
  const [first, other] = Object.values(model.elements).filter((e) => e.kind === "run_segment");
  if (!first || !other) throw new Error("Expected both drains to land");
  let checked = false;
  const script = defineScript({
    kind: "layout", reads: { ids: [first.id] }, parameters: {},
    run(ctx) {
      const all = ifc.importChoices(ctx);
      expect(all.map((row) => row.elementId)).toEqual([first.id]);
      expect(() => ifc.importChoices(ctx, other.id)).toThrow(/what this script reads/);
      const decision = all[0]?.choices[0];
      if (!decision) throw new Error("Expected a decision");
      Object.assign(decision, { product: "Changed locally" });
      expect(ifc.importChoices(ctx, first.id)[0]?.choices[0]?.product).toBe(group.product);
      ctx.report("Reviewed pipe", first.id);
      checked = true;
    },
  });
  await runScript(script, { slice: sliceModel(model, script.manifest.reads), values: {}, scriptHash: "sha256:ifc-choices" });
  expect(checked).toBe(true);
  expect(first.provenance?.importChoices?.[0]?.product).toBe(group.product);
});

function importedObjects() {
  const base = hostModel([]);
  const plan = importIfc(architectureAndStructure().text, {
    model: base, referenceId: "ref", sourceKey: "check", sourceId: "v1", label: "Object checks", disciplines: ["architecture", "structure"],
  });
  const { model } = landImport(base, plan.records);
  const all = Object.values(model.elements);
  const level = all.find((el) => el.kind === "level" && el.elevationMm === 0);
  const slab = all.find((el) => el.kind === "slab");
  const column = all.find((el) => el.kind === "column");
  const door = all.find((el) => el.kind === "opening");
  if (level?.kind !== "level" || !level.source || !slab || !column || door?.kind !== "opening") throw new Error("Missing imported objects");
  const storeyId = level.source.storeyId;
  const read = async (head: ModelState, id: string, extra: string[], levels = false) => {
    const script = defineScript({
      kind: "layout", reads: { ids: [id, ...extra], levels }, parameters: {},
      run(ctx) {
        const result = ifc.importChecks(ctx, id, { storeyId, slabBottomMm: -250 });
        ctx.report("Checks", result.checks.map((c) => [c.field, c.status]));
      },
    });
    const result = await runScript(script, { slice: sliceModel(head, script.manifest.reads), values: {}, scriptHash: "sha256:ifc-checks" });
    return result.report?.[0]?.value;
  };
  return { model, level, slab, column, door, read };
}

it("ifc.importChecks requires all levels for a name but accepts an explicit level ID", async () => {
  const { model, level, slab, column, read } = importedObjects();
  const other = { ...level, id: asElementId("other-level"), elevationMm: 500 };
  const both = { ...model, elements: { ...model.elements, [other.id]: other } };
  await expect(read(both, slab.id, [level.id])).rejects.toThrow(/reads.levels/);
  expect(await read(both, slab.id, [], true)).toContainEqual(["slab_bottom", "not_carried"]);
  expect(await read(both, column.id, [level.id])).toContainEqual(["storey", "preserved"]);
});

it("ifc.importChecks requires the opening's host even when all levels were read", async () => {
  const { model, door, read } = importedObjects();
  await expect(read(model, door.id, [], true)).rejects.toThrow(/host wall/);
  expect(await read(model, door.id, [door.hostId], true)).toContainEqual(["storey", "preserved"]);
});
