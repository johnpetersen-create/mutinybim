// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, withUpgradePolicy, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { defineScript, plumbing, runScript, sliceModel, type ScriptDefinition, type ScriptOutput, type TrapArmSpec } from "@permitzip/bim-script";
import { serverProtocol } from "@permitzip/bim-sync";
import { searchReference } from "../src/reference";
import example from "../examples/trap-arm-review";

installFirstPartyAddOns();
const empty: ModelState = { modelId: "trap-arm-kit", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
async function run(script: ScriptDefinition): Promise<ScriptOutput> {
  const slice = sliceModel(empty, script.manifest.reads, [], serverProtocol().features);
  return withUpgradePolicy(() => true, () => runScript(script, { slice, values: {}, scriptHash: "sha256:trap-arm-kit" }));
}

describe("plumbing.reviewTrapArms", () => {
  it.each(["trap arm length", "trap to vent distance"])("is found by %s", (query) => {
    expect(searchReference(query, 5).map((h) => h.name)).toContain("plumbing.reviewTrapArms");
  });

  it("distinguishes excess length, excess fall, a missing drain and a passing arm in the example", async () => {
    const { fixtures } = ((await run(example)).report ?? [])[0]?.value as { fixtures: { mark: string; status: string; lengthFt: number | null; limitFt: number | null; problems: string[] }[] };
    expect(fixtures.map((f) => [f.mark, f.status, f.lengthFt, f.limitFt])).toEqual([["S-B", "too_long", 9, 6], ["S-D", "excessive_fall", 5, 6], ["S-C", "not_known", null, null], ["S-A", "within", 4, 6]]);
    expect(fixtures[0]?.problems).toEqual(expect.arrayContaining(["trap-arm-length", "trap-arm-fall"]));
    expect(fixtures[1]?.problems).toEqual(["trap-arm-fall"]);
    expect(fixtures[3]?.problems).toEqual([]);
  });

  it("refuses in plain words", async () => {
    const asking = (spec: unknown) => defineScript({ kind: "route", reads: { all: true }, parameters: {}, run(ctx) { plumbing.reviewTrapArms(ctx, spec as TrapArmSpec); } });
    await expect(run(asking({ fixtures: ["gone"] }))).rejects.toThrow(/gone is not a plumbing fixture/);
    await expect(run(asking({ fixture: "gone" }))).rejects.toThrow(/fixture/);
  });
});
