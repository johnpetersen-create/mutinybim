// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, withUpgradePolicy, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { defineScript, plumbing, runScript, sliceModel, type CombustionAirSpec, type ScriptDefinition, type ScriptOutput } from "@permitzip/bim-script";
import { serverProtocol } from "@permitzip/bim-sync";
import { searchReference } from "../src/reference";
import example from "../examples/combustion-air-review";

installFirstPartyAddOns();
const empty: ModelState = { modelId: "combustion-air-kit", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
async function run(script: ScriptDefinition): Promise<ScriptOutput> {
  const slice = sliceModel(empty, script.manifest.reads, [], serverProtocol().features);
  return withUpgradePolicy(() => true, () => runScript(script, { slice, values: { sheet: "P-130" }, scriptHash: "sha256:combustion-air-kit" }));
}

describe("plumbing.reviewCombustionAir", () => {
  it.each(["combustion air opening size", "confined space gas appliance", "louver free area water heater"])("is found by %s", (query) => {
    expect(searchReference(query, 5).map((h) => h.name)).toContain("plumbing.reviewCombustionAir");
  });

  it("runs its example: short on its own, enough with two louvers", async () => {
    const [room, louvers] = ((await run(example)).report ?? []).map((r) => r.value);
    expect(room).toEqual({ status: "short", byVolume: "short", byOpenings: "not_used", problems: ["room_too_small"] });
    expect(louvers).toEqual({ status: "enough", byVolume: "short", byOpenings: "enough", problems: [] });
  });

  it("refuses in plain words", async () => {
    const asking = (spec: unknown) => defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run(ctx) { plumbing.reviewCombustionAir(ctx, spec as CombustionAirSpec); } });
    await expect(run(asking({ space: "gone", rule: { source: "x" } }))).rejects.toThrow(/gone is not a space/);
    await expect(run(asking({ space: "gone", rules: {} }))).rejects.toThrow(/rules/);
    await expect(run(asking({ space: "gone", rule: {} }))).rejects.toThrow(/source/);
  });
});
