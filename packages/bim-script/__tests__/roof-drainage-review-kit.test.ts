// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, withUpgradePolicy, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { defineScript, plumbing, runScript, sliceModel, type RoofDrainageSpec, type ScriptDefinition, type ScriptOutput } from "@permitzip/bim-script";
import { serverProtocol } from "@permitzip/bim-sync";
import { searchReference } from "../src/reference";
import example from "../examples/roof-drainage-review";

installFirstPartyAddOns();
const empty: ModelState = { modelId: "roof-drainage-kit", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
async function run(script: ScriptDefinition): Promise<ScriptOutput> {
  const slice = sliceModel(empty, script.manifest.reads, [], serverProtocol().features);
  return withUpgradePolicy(() => true, () => runScript(script, { slice, values: { sheet: "P-139" }, scriptHash: "sha256:roof-drainage-kit" }));
}

describe("plumbing.reviewRoofDrainage", () => {
  it.each(["overflow roof drain", "roof drain tributary area", "parapet scupper"])("is found by %s", (query) => {
    expect(searchReference(query, 5).map((h) => h.name)).toContain("plumbing.reviewRoofDrainage");
  });

  it("runs its example: two problems, then none, then the water behind a scupper", async () => {
    const out = await run(example);
    const [before, after, scupper] = (out.report ?? []).map((r) => r.value);
    expect(before).toMatchObject({ roofSqFt: 1200, drains: [{ mark: "RD-1", role: "primary", gpm: null }], problems: ["area_missing", "no_overflow"] });
    // 1,200 × 3 / 96.23. The overflow is 3 ft up a fall of 3.75 in. in 20 ft (0.56 in.), with a 2 in. dam.
    expect(after).toMatchObject({ drains: [{ mark: "ORD-1", role: "overflow", gpm: 37.41 }, { mark: "RD-1", role: "primary", gpm: 37.41 }], waterBeforeOverflowIn: [2.56], drainsBlocked: expect.stringMatching(/maker's rating/), problems: [] });
    // 37.41 / (2.9 × 12) to the 2/3 is 1.05 in. over a sill 5.75 in. above the low point, at 5.2 psf an inch.
    expect(scupper).toMatchObject({ drainsBlocked: { depthIn: expect.closeTo(6.8, 1), psf: expect.closeTo(35.4, 0) }, problems: [] });
  });

  it("refuses in plain words", async () => {
    const asking = (spec: unknown) => defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run(ctx) { plumbing.reviewRoofDrainage(ctx, spec as RoofDrainageSpec); } });
    await expect(run(asking({ roof: "gone" }))).rejects.toThrow(/gone is not a roof/);
    await expect(run(asking({ roof: "gone", rain: 3 }))).rejects.toThrow(/rain/);
  });
});
