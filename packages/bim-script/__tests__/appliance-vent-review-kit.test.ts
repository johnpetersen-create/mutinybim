// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, withUpgradePolicy, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { defineScript, plumbing, runScript, sliceModel, type ApplianceVentSpec, type ScriptDefinition, type ScriptOutput } from "@permitzip/bim-script";
import { serverProtocol } from "@permitzip/bim-sync";
import { searchReference } from "../src/reference";
import example from "../examples/appliance-vent-review";

installFirstPartyAddOns();
const empty: ModelState = { modelId: "appliance-vent-kit", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
async function run(script: ScriptDefinition): Promise<ScriptOutput> {
  const slice = sliceModel(empty, script.manifest.reads, [], serverProtocol().features);
  return withUpgradePolicy(() => true, () => runScript(script, { slice, values: { sheet: "P-137" }, scriptHash: "sha256:appliance-vent-kit" }));
}

describe("plumbing.reviewApplianceVent", () => {
  it.each(["tankless vent length", "equivalent length direct vent", "flue slope"])("is found by %s", (query) => {
    expect(searchReference(query, 5).map((h) => h.name)).toContain("plumbing.reviewApplianceVent");
  });

  it("runs its example: a level exhaust, then one that rises", async () => {
    const [level, rising] = ((await run(example)).report ?? []).map((r) => r.value as { runs: { status: string }[]; problems: string[] });
    expect(level?.problems).toEqual(["rise_too_small"]);
    expect(rising?.problems).toEqual([]);
    expect(rising?.runs.map((x) => x.status)).toEqual(["within_limit", "within_limit"]);
  });

  it("refuses in plain words", async () => {
    const asking = (spec: unknown) => defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run(ctx) { plumbing.reviewApplianceVent(ctx, spec as ApplianceVentSpec); } });
    await expect(run(asking({ appliance: "gone", rule: { source: "x" } }))).rejects.toThrow(/gone is not a placed part/);
    await expect(run(asking({ appliance: "gone", rule: { source: "x", maxFt: 40 } }))).rejects.toThrow(/maxFt/);
    await expect(run(asking({ appliance: "gone" }))).rejects.toThrow(/rule\.source/);
  });
});
