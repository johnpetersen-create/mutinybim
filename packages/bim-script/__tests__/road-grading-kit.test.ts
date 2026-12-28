// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, withUpgradePolicy, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { civil, defineScript, runScript, sliceModel, units, type GradeRoadSpec, type ScriptDefinition, type ScriptOutput } from "@permitzip/bim-script";
import { serverProtocol } from "@permitzip/bim-sync";
import { searchReference } from "../src/reference";
import example from "../examples/road-grading";

installFirstPartyAddOns();
const empty: ModelState = { modelId: "grading-kit", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
async function run(script: ScriptDefinition): Promise<ScriptOutput> {
  const slice = sliceModel(empty, script.manifest.reads, [], serverProtocol().features);
  return withUpgradePolicy(() => true, () => runScript(script, { slice, values: { sheet: "C-132" }, scriptHash: "sha256:grading-kit" }));
}

describe("civil.roadGround and civil.gradeRoad", () => {
  it.each([["cut and fill along a road", "civil.roadGround"], ["grade a road into the ground", "civil.gradeRoad"]])("finds %s", (query, name) => {
    expect(searchReference(query, 5).map((h) => h.name)).toContain(name);
  });

  it("runs its example, and the triangles agree with the sections", async () => {
    const value = (await run(example)).report?.[0]?.value as { cutM3: string; fillM3: string; notCompared: string[]; surfaces: string[]; byTriangles: string[] };
    expect(value).toMatchObject({ notCompared: [], surfaces: ["Bank Lane subgrade: fits"] });
    const [cut, fill] = value.byTriangles.map((t) => Number(t.split(": ")[1]));
    expect(Math.abs(Number(value.cutM3) / (cut ?? NaN) - 1)).toBeLessThan(0.02);
    expect(Math.abs(Number(value.fillM3) / (fill ?? NaN) - 1)).toBeLessThan(0.02);
  });

  it("refuses in plain words", async () => {
    const asking = (spec: object) => defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run(ctx) { civil.gradeRoad(ctx, { road: "r", ground: "g", name: "Subgrade", ...spec } as GradeRoadSpec); } });
    await expect(run(asking({}))).rejects.toThrow(/There's no road r/);
    await expect(run(asking({ slope: 2 }))).rejects.toThrow(/slope/);
    await expect(run(asking({ slopes: { cut: 2, fill: 2, maxDistance: 20 } }))).rejects.toThrow(/slopes.maxDistance must be a length/);
    await expect(run(asking({ every: units.m(0.1) }))).rejects.toThrow(/everyMm/);
  });
});
