// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, withUpgradePolicy, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { building, civil, defineScript, runScript, sliceModel, units, type PoolSpec, type ScriptDefinition, type ScriptOutput } from "@permitzip/bim-script";
import { serverProtocol } from "@permitzip/bim-sync";
import { searchReference } from "../src/reference";
import example from "../examples/pool";

installFirstPartyAddOns();
const empty: ModelState = { modelId: "pool-kit", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
async function run(script: ScriptDefinition): Promise<ScriptOutput> {
  const slice = sliceModel(empty, script.manifest.reads, [], serverProtocol().features);
  return withUpgradePolicy(() => true, () => runScript(script, { slice, values: { sheet: "C-137" }, scriptHash: "sha256:pool-kit" }));
}
const { ft, in: inch } = units;

describe("civil.pool and civil.poolReport", () => {
  it.each([["swimming pool with steps and a bench", "civil.pool"], ["pool volume in gallons", "civil.poolReport"]])("finds %s", (query, name) => {
    expect(searchReference(query, 5).map((h) => h.name)).toContain(name);
  });

  it("runs its example", async () => {
    const [first] = ((await run(example)).report ?? []).map((r) => r.value as { water: string; depthMm: number[]; parts: string[]; problems: string[] });
    // 12 x 14 + (14 + 18) / 2 x 4 + 20 x 18 = 592 sq ft, before its curves.
    // The 90 degree corner loses (1 - pi/4) x 36 sq ft. Two 45 degree bends of one radius, one in and one out, cancel.
    expect(Number(first?.water.split(" ")[0])).toBeCloseTo((592 - (1 - Math.PI / 4) * 36) * 0.09290304, 1);
    // 3 1/2 ft and 7 ft.
    expect(first?.depthMm).toEqual([1067, 2134]);
    expect(first?.parts.map((p) => p.split(":")[0])).toEqual(["Floor finish", "Wall finish", "Entry steps", "Deep end bench", "Coping", "Deck"]);
    expect(first?.problems).toEqual([]);
  });

  it("lays out a rectangle one depth deep", async () => {
    const out = await run(defineScript({
      kind: "layout", reads: { all: true }, parameters: {},
      run(ctx) {
        const level = building.level(ctx, { name: "Terrace", elevation: ft(0) });
        const pool = civil.pool(ctx, { name: "Lap pool", level, rectangle: { at: { x: ft(0), y: ft(0) }, length: ft(75), width: ft(10) }, waterBelow: inch(6), depth: ft(4) });
        const r = civil.poolReport(ctx, { pool });
        ctx.report("pool", { m3: r.waterVolumeM3, problems: r.problems.map((p) => p.problem) });
      },
    }));
    expect(out.report?.[0]?.value).toEqual({ m3: expect.closeTo(3000 * 0.028316846592, 6), problems: ["no_finish"] });
  });

  it("refuses in plain words", async () => {
    const asking = (spec: object) => defineScript({
      kind: "layout", reads: { all: true }, parameters: {},
      run(ctx) {
        const level = building.level(ctx, { name: "Terrace", elevation: ft(0) });
        civil.pool(ctx, { name: "P", level, waterBelow: inch(6), ...spec } as PoolSpec);
      },
    });
    const rectangle = { at: { x: ft(0), y: ft(0) }, length: ft(20), width: ft(10) };
    await expect(run(asking({ depth: ft(4) }))).rejects.toThrow(/give a rectangle or an outline/);
    await expect(run(asking({ rectangle }))).rejects.toThrow(/give one depth, or a floor/);
    await expect(run(asking({ rectangle, depth: 4 }))).rejects.toThrow(/must be a length/);
    await expect(run(asking({ rectangle, depth: ft(4), heater: true }))).rejects.toThrow(/heater/);
    await expect(run(asking({ rectangle, depth: ft(4), features: [{ kind: "bench", name: "Bench", side: 1, length: ft(12), treads: [{ run: ft(1), depth: ft(1.5) }] }] }))).rejects.toThrow(/runs past the straight part of side 1/);
  });
});
