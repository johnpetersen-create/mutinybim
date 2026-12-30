// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, withUpgradePolicy, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { civil, defineScript, runScript, sliceModel, units, type RoadPointsSpec, type ScriptDefinition, type ScriptOutput } from "@permitzip/bim-script";
import { serverProtocol } from "@permitzip/bim-sync";
import { searchReference } from "../src/reference";
import example from "../examples/road-points";

installFirstPartyAddOns();
const empty: ModelState = { modelId: "road-points-kit", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
async function run(script: ScriptDefinition): Promise<ScriptOutput> {
  const slice = sliceModel(empty, script.manifest.reads, [], serverProtocol().features);
  return withUpgradePolicy(() => true, () => runScript(script, { slice, values: {}, scriptHash: "sha256:road-points-kit" }));
}

describe("civil.roadPoints", () => {
  it.each(["place trees along a road", "street trees station and offset"])("is found by %s", (query) => {
    expect(searchReference(query, 6).map((h) => h.name)).toContain("civil.roadPoints");
  });

  it("runs its example: no tree in the junction's opening, and the sight triangle clears once its trees are gone", async () => {
    const [trees, sight] = ((await run(example)).report ?? []).map((r) => r.value as Record<string, unknown[]>);
    // The opening is 27 ft either side of 1+50, which takes in 1+50 alone; every other tree stands.
    expect(trees?.planted).toHaveLength(8);
    expect(trees?.leftOut).toEqual([{ station: "STA 1+50.00 ft", why: "in_junction" }]);
    // 62 ft along Elm Street by 30 ft down Oak Lane: 6.8 ft deep at 0+90 and 21 ft at 1+20, and the verge is 2.5 ft in.
    expect(sight?.before).toEqual([{ id: "tree-120", status: "intrudes" }, { id: "tree-90", status: "intrudes" }]);
    expect(sight?.after).toEqual([]);
  });

  it("refuses in plain words", async () => {
    const asking = (spec: unknown) => defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run(ctx) { civil.roadPoints(ctx, spec as RoadPointsSpec); } });
    const at = [{ station: units.ft(0), offset: units.ft(0) }];
    await expect(run(asking({ road: "gone", at }))).rejects.toThrow(/There's no road gone/);
    await expect(run(asking({ road: "gone" }))).rejects.toThrow(/at or along, one of the two/);
    await expect(run(asking({ road: "gone", at, along: { offset: units.ft(0), every: units.ft(1) } }))).rejects.toThrow(/at or along, one of the two/);
    await expect(run(asking({ road: "gone", at: [{ station: 5, offset: units.ft(0) }] }))).rejects.toThrow(/station 1 must be a length/);
    await expect(run(asking({ road: "gone", at: [null] }))).rejects.toThrow(/station and offset for point 1/);
    await expect(run(asking({ road: "gone", along: { offset: units.ft(0), every: units.ft(1), from: 0 } }))).rejects.toThrow(/from must be a length/);
    await expect(run(asking({ road: "gone", along: { offset: units.ft(0), spacing: 3 } }))).rejects.toThrow(/spacing/);
  });
});
