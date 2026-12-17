/** @jest-environment node */
import { DEFAULT_SETTINGS, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { building, defineScript, runScript, sliceModel } from "../src";

it("requests every candidate part when a coincident match might be hidden by partial reads", async () => {
  const model: ModelState = { modelId: "partial", revision: 0 as Revision, settings: DEFAULT_SETTINGS, elements: {}, connections: [] };
  const script = defineScript({
    kind: "layout", reads: { levels: true, ids: ["only-known-target"] }, parameters: {},
    run(ctx) {
      building.copyToLevels(ctx, { ids: ["duct-1a"], levels: ["Level 2"], fromToken: "1a", rejoin: "coincident" });
    },
  });
  const slice = { ...sliceModel(model, script.manifest.reads), complete: undefined };
  await expect(runScript(script, { values: {}, scriptHash: "partial-copy", slice })).rejects.toThrow(/"part" to reads.kinds/);
});
