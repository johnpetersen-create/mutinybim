// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { builtinCalcRegistry } from "@permitzip/bim-calc";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asRevision, DEFAULT_SETTINGS } from "@permitzip/bim-kernel";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import example from "../examples/calc-reference-cases";
import { defineScript, runScript, sliceModel } from "../src";

installFirstPartyAddOns();

const model = { modelId: "references", revision: asRevision(0), settings: DEFAULT_SETTINGS, elements: {}, connections: [] };
const execute = (script: typeof example) => runScript(script, { slice: sliceModel(model, script.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "sample" });

it("the example reports the cases in the installed registry without editing the model", async () => {
  const result = await execute(example);
  expect(result).toMatchObject({ kind: "edits", steps: 0, batches: [] });
  const checked = builtinCalcRegistry().list().filter(c => c.references?.count);
  expect(result.report?.find(r => r.label === "Checked against")?.value).toEqual(
    checked.map(c => ({ calc: c.id, domain: c.domain, cases: c.references?.count, ...c.references?.kinds })),
  );
});

it("a script cannot change what the next script sees by editing a returned summary", async () => {
  const exampleId = "civil.manning_full_capacity";
  const editCopy = defineScript({
    kind: "report",
    reads: { levels: true },
    parameters: {},
    run(ctx) {
      const summary = ctx.calcs().find(c => c.id === exampleId)!.references;
      Object.assign(summary, { count: 999 });
      Object.assign(summary.kinds, { published: 999 });
      ctx.report("case", ctx.calcs().find(c => c.id === exampleId)!.references);
    },
  });
  const before = await execute(example);
  const result = await execute(editCopy);
  expect(result.report?.[0]?.value).not.toMatchObject({ count: 999 });
  expect(result.report?.[0]?.value).not.toMatchObject({ kinds: { published: 999 } });
  expect(await execute(example)).toEqual(before);
});
