// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, withUpgradePolicy, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { building, civil, defineScript, runScript, sliceModel, units, type RoadSpec, type ScriptDefinition, type ScriptOutput } from "@permitzip/bim-script";
import { serverProtocol } from "@permitzip/bim-sync";
import { searchReference } from "../src/reference";
import example from "../examples/road-corridor";

installFirstPartyAddOns();
const empty: ModelState = { modelId: "road-kit", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
async function run(script: ScriptDefinition): Promise<ScriptOutput> {
  const slice = sliceModel(empty, script.manifest.reads, [], serverProtocol().features);
  return withUpgradePolicy(() => true, () => runScript(script, { slice, values: { sheet: "C-122" }, scriptHash: "sha256:road-kit" }));
}

describe("civil.alignment, civil.road and civil.roadReport", () => {
  it.each([["road centreline with stations", "civil.alignment"], ["road cross section with lanes and curbs", "civil.road"], ["road pavement quantities", "civil.roadReport"]])("finds %s", (query, name) => {
    expect(searchReference(query, 5).map((h) => h.name)).toContain(name);
  });

  it("runs its example", async () => {
    const [first] = ((await run(example)).report ?? []).map((r) => r.value as { lengthM: string; strips: string[]; levelsAt20m: string[]; problems: string[] });
    // 30 m + a quarter of a 30 m circle + 20 m.
    expect(first?.lengthM).toBe((50 + 15 * Math.PI).toFixed(2));
    // The left lane's middle runs at 28.25 m radius.
    expect(first?.strips.find((s) => s.startsWith("Lane, left"))).toContain(`${(50 + (28.25 * Math.PI) / 2).toFixed(2)} m, ${(3.5 * (50 + (28.25 * Math.PI) / 2)).toFixed(1)} m²`);
    // 140 m level + 2% of 20 m on the centreline.
    expect(first?.levelsAt20m).toContain("0.00 m: 140.400");
    expect(first?.problems).toEqual(["No depth is given for Cycle lane, right, so there's no volume."]);
  });

  it("refuses in plain words", async () => {
    const lane = { use: "lane", width: units.m(3) } as const;
    const asking = (spec: object) => defineScript({
      kind: "layout", reads: { all: true }, parameters: {},
      run(ctx) {
        const level = building.level(ctx, { name: "Road", elevation: units.m(0) });
        const alignment = civil.alignment(ctx, { name: "A", level, points: [{ x: units.m(0), y: units.m(0) }, { x: units.m(50), y: units.m(0) }] });
        civil.road(ctx, { alignment, name: "A", ...spec } as RoadSpec);
      },
    });
    await expect(run(asking({ both: [lane], left: [lane] }))).rejects.toThrow(/give both, or left and right/);
    await expect(run(asking({ both: [{ ...lane, colour: 1 }] }))).rejects.toThrow(/colour/);
    await expect(run(asking({ both: [{ ...lane, width: 3 }] }))).rejects.toThrow(/must be a length/);
    await expect(run(asking({ both: [lane], to: units.m(80) }))).rejects.toThrow(/past the end of its centreline/);
  });
});
