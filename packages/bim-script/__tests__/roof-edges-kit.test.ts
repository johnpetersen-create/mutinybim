// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, withUpgradePolicy, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { cost, defineScript, runScript, sliceModel, type ScriptDefinition } from "@permitzip/bim-script";
import { serverProtocol } from "@permitzip/bim-sync";
import example from "../examples/roof-edges";

installFirstPartyAddOns();
const model: ModelState = { modelId: "roof-edges-kit", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
function run(script: ScriptDefinition) {
  const slice = sliceModel(model, script.manifest.reads, [], serverProtocol().features);
  return withUpgradePolicy(() => true, () => runScript(script, { slice, values: {}, scriptHash: "sha256:roof-edges-kit" }));
}

it("takes the one-metre opening out of the gable ridge once and follows the sloped rakes", async () => {
  const out = await run(example);
  expect(out.report?.map(r => r.value)).toContainEqual(expect.objectContaining({
    ridge: expect.closeTo(9000, 3), eave: expect.closeTo(20000, 3),
    rake: expect.closeTo(12000 * Math.hypot(1, 0.5), 3), takenOutByOpenings: expect.closeTo(1000, 3),
  }));
});

it("refuses a single string in place of a roof list", async () => {
  await expect(run(defineScript({
    kind: "layout", reads: { all: true }, parameters: {},
    run(ctx) { cost.roofEdges(ctx, { roofIds: "roof-1" } as unknown as Parameters<typeof cost.roofEdges>[1]); },
  }))).rejects.toThrow(/list of roof ids/);
});
