// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, withUpgradePolicy, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { cost, defineScript, runScript, sliceModel, units, type RunInsulationSpec, type ScriptDefinition, type ScriptOutput } from "@permitzip/bim-script";
import { serverProtocol } from "@permitzip/bim-sync";
import { searchReference } from "../src/reference";
import example from "../examples/run-insulation";

installFirstPartyAddOns();
const empty: ModelState = { modelId: "run-insulation-kit", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
async function run(script: ScriptDefinition): Promise<ScriptOutput> {
  const slice = sliceModel(empty, script.manifest.reads, [], serverProtocol().features);
  return withUpgradePolicy(() => true, () => runScript(script, { slice, values: {}, scriptHash: "sha256:run-insulation-kit" }));
}

describe("cost.runInsulation", () => {
  it.each(["duct insulation takeoff", "pipe insulation length"])("is found by %s", (query) => {
    expect(searchReference(query, 6).map((h) => h.name)).toContain("cost.runInsulation");
  });

  it("runs its example", async () => {
    const [lines, left] = ((await run(example)).report ?? []).map((r) => r.value);
    expect(lines).toMatchObject([{ kind: "liner", thicknessMm: 25, lengthM: 10, onMetalM2: 18, exposedM2: 16, orderM2: 19.8 }, { kind: "wrap", centrelineM: 7 }]);
    // The straight pieces stop at the elbow, so its share isn't in the length or the area.
    const wrap = (lines as { lengthM: number; onMetalM2: number }[])[1];
    expect(wrap?.lengthM).toBeLessThan(6.7);
    expect(wrap?.lengthM).toBeGreaterThan(6);
    expect(wrap?.onMetalM2).toBeCloseTo((wrap?.lengthM ?? 0) * Math.PI * 0.25, 2);
    expect(left).toEqual({ bare: [{ system: "Study supply", lengthM: 4 }], fittings: [{ type: "elbow", count: 1 }] });
  });

  it("refuses in plain words", async () => {
    const asking = (spec: unknown, reads: ScriptDefinition["manifest"]["reads"] = { all: true }) => defineScript({ kind: "layout", reads, parameters: {}, run(ctx) { cost.runInsulation(ctx, spec as RunInsulationSpec); } });
    await expect(run(asking({ waste: units.mm(3) }))).rejects.toThrow(/waste as a ratio/);
    await expect(run(asking({ waste: units.of("ratio", 2000, "%") }))).rejects.toThrow(/0 to 1000 %/);
    await expect(run(asking({ systems: ["gone"] }))).rejects.toThrow(/"gone" isn't a system/);
    await expect(run(asking({ price: 4 }))).rejects.toThrow(/price/);
  });
});
