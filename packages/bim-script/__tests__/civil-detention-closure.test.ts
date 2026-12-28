/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, gatedRecordFeatures, asRevision, type ModelState } from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { runScript, sliceModel } from "../src";
import example from "../examples/civil-detention-closure";

installFirstPartyAddOns();
const FEATURES = [...new Set([...Object.values(PROTOCOL_FEATURES), ...gatedRecordFeatures()])];

test("detention example runs the actual script kit: valid signed residual and explicit overflow refusal and shifted chamber, zero edits", async () => {
  const model: ModelState = { modelId: "synthetic-detention", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const result = await runScript(example, { slice: sliceModel(model, example.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:detention-closure" });
  if (result.kind !== "edits") throw new Error("Expected read-only detention report");
  expect(result.steps).toBe(0);
  expect(result.report).toMatchObject([
    { label: "Modeled storage range", value: { ok: true, steps: expect.arrayContaining([expect.objectContaining({ label: "TR-55 runoff depth", detail: expect.any(String), cite: expect.any(Array) })]), values: expect.arrayContaining([expect.objectContaining({ key: "volume_balance_residual_ft3", value: expect.closeTo(0, 8) })]) } },
    { label: "Insufficient modeled storage", value: { ok: false, reason: expect.stringContaining("exceeds the modeled storage capacity") } },
    { label: "Shifted chamber numerical control", value: { ok: true, values: expect.arrayContaining([
      expect.objectContaining({ key: "max_storage_ft3", value: expect.closeTo(10.6533206835, 8) }),
      expect.objectContaining({ key: "peak_outflow_cfs", value: expect.closeTo(0.000131982547, 10) }),
      expect.objectContaining({ key: "volume_balance_residual_ft3", value: expect.closeTo(0, 8) }),
    ]) } },
  ]);
});
