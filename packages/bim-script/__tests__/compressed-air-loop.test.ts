/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { airRing } from "../../bim-first-party/src/seed/showcase-compressed-air";
import { asRevision, DEFAULT_SETTINGS, executeCommand, gatedRecordFeatures, withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { runScript, sliceModel } from "../src";
import example from "../examples/compressed-air-loop";

installFirstPartyAddOns();

test("the P-146 example measures the saved loop without drawing a second network", async () => {
  let model: ModelState = { modelId: "ring", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  withUpgradePolicy(() => true, () => {
    for (const command of [{ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 } as const, ...airRing()]) {
      const res = executeCommand(model, command);
      if (!res.ok) throw new Error(res.error.message);
      model = { ...res.model, revision: asRevision(model.revision + 1) };
    }
  });
  const features = [...new Set([...Object.values(PROTOCOL_FEATURES), ...gatedRecordFeatures()])];
  const result = await runScript(example, { slice: sliceModel(model, example.manifest.reads, [], features), values: {}, scriptHash: "sha256:air-ring" });
  if (result.kind !== "edits") throw new Error("Expected the ring report");
  expect(result.steps).toBe(0);
  expect(result.report?.find(r => r.label === "Total SCFM")?.value).toBeCloseTo(55, 8);
  expect(result.report?.find(r => r.label === "Maximum drop in psi")?.value).toBeCloseTo(0.239898, 5);
  expect(result.report?.find(r => r.label === "Pipe spans")?.value).toHaveLength(10);
});
