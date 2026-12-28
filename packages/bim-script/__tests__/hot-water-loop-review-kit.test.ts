// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, withUpgradePolicy, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { defineScript, plumbing, runScript, sliceModel, type HotWaterLoopSpec, type ScriptDefinition, type ScriptOutput } from "@permitzip/bim-script";
import { serverProtocol } from "@permitzip/bim-sync";
import { searchReference } from "../src/reference";
import example from "../examples/hot-water-loop-review";

installFirstPartyAddOns();
const empty: ModelState = { modelId: "hot-water-loop-kit", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
async function run(script: ScriptDefinition): Promise<ScriptOutput> {
  const slice = sliceModel(empty, script.manifest.reads, [], serverProtocol().features);
  return withUpgradePolicy(() => true, () => runScript(script, { slice, values: { sheet: "P-136" }, scriptHash: "sha256:hot-water-loop-kit" }));
}

describe("plumbing.reviewHotWaterLoop", () => {
  it.each(["hot water return loop", "hot water wait time", "dead leg"])("is found by %s", (query) => {
    expect(searchReference(query, 5).map((h) => h.name)).toContain("plumbing.reviewHotWaterLoop");
  });

  it("runs its example: too far without a return, close with one", async () => {
    const [none, loop] = ((await run(example)).report ?? []).map((r) => r.value as { loop: string; outlets: { from: string; status: string }[]; problems: string[] });
    expect(none).toMatchObject({ loop: "none", problems: ["no_return", "too_far"] });
    expect(loop).toMatchObject({ loop: "complete", problems: [] });
    expect(loop?.outlets.map((o) => [o.from, o.status])).toEqual([["loop", "within"], ["loop", "within"]]);
  });

  it("refuses in plain words", async () => {
    const asking = (spec: unknown) => defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run(ctx) { plumbing.reviewHotWaterLoop(ctx, spec as HotWaterLoopSpec); } });
    await expect(run(asking({ heater: "gone" }))).rejects.toThrow(/gone is not a water heater/);
    await expect(run(asking({ heater: "gone", maxFt: 40 }))).rejects.toThrow(/maxFt/);
    await expect(run(asking({ heater: "gone", maxLength: { kind: "length", value: 3 } }))).rejects.toThrow(/source/);
  });
});
