/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { importIfc } from "@permitzip/bim-ifc";
import { landImport } from "@permitzip/bim-kernel";
import { hostModel } from "../../bim-ifc/__tests__/i9-fixtures";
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
