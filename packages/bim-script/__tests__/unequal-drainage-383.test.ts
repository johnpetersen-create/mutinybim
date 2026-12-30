// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, executeCommand, validateModel, withUpgradePolicy, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { runScript, sliceModel } from "@permitzip/bim-script";
import { serverProtocol } from "@permitzip/bim-sync";
import example from "../examples/unequal-drain-sizes";

installFirstPartyAddOns();

it("joins a 3 in. and a 1½ in. drain both ways without a downstream reduction", async () => {
  const empty: ModelState = { modelId: "unequal", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const out = await runScript(example, { slice: sliceModel(empty, example.manifest.reads, [], serverProtocol().features), values: {}, scriptHash: "sha256:unequal-test" });
  if (out.kind !== "edits") throw new Error("expected edits");
  let model = empty;
  for (const batch of out.batches) {
    const r = withUpgradePolicy(() => true, () => executeCommand(model, batch));
    if (!r.ok) throw new Error(r.error.message);
    model = r.model;
  }
  expect(validateModel(model)).toEqual([]);
  const reducers = Object.values(model.elements).filter((e) => e.kind === "run_fitting" && e.fittingType === "transition");
  expect(reducers).toHaveLength(2);
});
