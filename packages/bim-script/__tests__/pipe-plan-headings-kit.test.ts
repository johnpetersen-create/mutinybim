// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, executeCommand, ROUTING_PIPE_HEADINGS_FEATURE, validateModel, withUpgradePolicy, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { runScript, sliceModel } from "@permitzip/bim-script";
import { serverProtocol } from "@permitzip/bim-sync";
import example from "../examples/pipe-plan-headings";

installFirstPartyAddOns();
const empty: ModelState = { modelId: "pipe-plan-headings-kit", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };

it("runs the public example and replays its native edits, including reset", async () => {
  const features = serverProtocol().features;
  const out = await runScript(example, { slice: sliceModel(empty, example.manifest.reads, [], features), values: {}, scriptHash: "sha256:pipe-plan-headings-test" });
  expect(out.kind).toBe("edits");
  if (out.kind !== "edits") throw new Error("expected edits");
  let m = empty;
  for (const batch of out.batches) {
    const result = withUpgradePolicy(() => true, () => executeCommand(m, batch));
    if (!result.ok) throw new Error(result.error.message);
    m = result.model;
  }
  expect(m.elements["example-skew-water"]).toMatchObject({ design: { pipe: { planHeadings: "any" } } });
  expect(validateModel(m)).toEqual([]);
  expect(out.batches.flatMap((b) => b.commands).some((c) => c.type === "set_system_design" && c.design?.pipe?.planHeadings === null)).toBe(true);
});

it("refuses to seed the system when the peer lacks the new shape", async () => {
  const features = serverProtocol().features.filter((f) => f !== ROUTING_PIPE_HEADINGS_FEATURE);
  await expect(runScript(example, { slice: sliceModel(empty, example.manifest.reads, [], features), values: {}, scriptHash: "sha256:pipe-plan-headings-test-old" })).rejects.toThrow(/plan headings/i);
});
