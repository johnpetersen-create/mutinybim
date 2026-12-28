// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, withUpgradePolicy, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { defineScript, plumbing, runScript, sliceModel, type ExpansionTankSpec, type ScriptDefinition, type ScriptOutput } from "@permitzip/bim-script";
import { serverProtocol } from "@permitzip/bim-sync";
import { searchReference } from "../src/reference";
import example from "../examples/expansion-tank-review";

installFirstPartyAddOns();
const empty: ModelState = { modelId: "expansion-tank-kit", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
async function run(script: ScriptDefinition): Promise<ScriptOutput> {
  const slice = sliceModel(empty, script.manifest.reads, [], serverProtocol().features);
  return withUpgradePolicy(() => true, () => runScript(script, { slice, values: { sheet: "P-138" }, scriptHash: "sha256:expansion-tank-kit" }));
}

describe("plumbing.reviewExpansionTank", () => {
  it.each(["expansion tank", "thermal expansion water heater", "tank precharge"])("is found by %s", (query) => {
    expect(searchReference(query, 5).map((h) => h.name)).toContain("plumbing.reviewExpansionTank");
  });

  it("runs its example: too small at the factory charge, enough once it is set", async () => {
    const [before, after] = ((await run(example)).report ?? []).map((r) => r.value);
    // 100 gal from 50 to 140 °F. The working is in the plumbing add-on's own test.
    expect(before).toEqual({ heatedGal: 100, growsGal: 1.7, tankGal: 5, chargedToPsi: 40, needsGal: 5.7, status: "too_small", problems: ["charge_not_fill"] });
    expect(after).toEqual({ heatedGal: 100, growsGal: 1.7, tankGal: 5, chargedToPsi: 65, needsGal: 3.9, status: "enough", problems: [] });
  });

  it("refuses in plain words", async () => {
    const asking = (spec: unknown) => defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run(ctx) { plumbing.reviewExpansionTank(ctx, spec as ExpansionTankSpec); } });
    await expect(run(asking({ tank: "gone" }))).rejects.toThrow(/gone is not an expansion tank/);
    await expect(run(asking({ tank: "gone", reliefPsi: 150 }))).rejects.toThrow(/reliefPsi/);
  });
});
