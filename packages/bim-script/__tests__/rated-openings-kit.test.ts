// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, withUpgradePolicy, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { building, defineScript, runScript, sliceModel, units, type RatedOpeningsSpec, type ScriptDefinition, type ScriptOutput } from "@permitzip/bim-script";
import { serverProtocol } from "@permitzip/bim-sync";
import { searchReference } from "../src/reference";
import example from "../examples/rated-openings";

installFirstPartyAddOns();
const empty: ModelState = { modelId: "rated-openings-kit", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
async function run(script: ScriptDefinition): Promise<ScriptOutput> {
  const slice = sliceModel(empty, script.manifest.reads, [], serverProtocol().features);
  return withUpgradePolicy(() => true, () => runScript(script, { slice, values: { sheet: "A-1137" }, scriptHash: "sha256:rated-openings-kit" }));
}

describe("building.ratedOpenings", () => {
  it("defaults to a new sheet after the A-1137 room finish schedule and A-1138 example", () => {
    expect(example.manifest.parameters["sheet"]).toMatchObject({ default: "A-1139" });
  });

  it.each(["window fire rating", "openings in fire rated walls", "fire window in rated wall"])("is found by %s", (query) => {
    expect(searchReference(query, 5).map((h) => h.name)).toContain("building.ratedOpenings");
  });

  it("runs its example", async () => {
    const [first] = ((await run(example)).report ?? []).map((r) => r.value as { openings: string[]; problems: string[] });
    expect(first?.openings).toEqual(["RW-A short", "CO-1 not_known", "RD-1 enough"]);
    expect(first?.problems).toHaveLength(2);
  });

  it("selects a completed phase without changing the all-phase inventory", async () => {
    const script = defineScript({
      kind: "layout", reads: { all: true }, parameters: {},
      run(ctx) {
        const level = building.level(ctx, { name: "Study", elevation: units.mm(0) });
        building.walls(ctx, { level, height: units.ft(10), thickness: units.in(6), points: [{ x: units.ft(0), y: units.ft(0) }, { x: units.ft(30), y: units.ft(0) }], values: { "arch.fire_resistance": 1 } });
        const spec = { level, source: "Example", rows: [{ wall: "1 hr", door: "45 min" }] };
        ctx.report("walls", [
          building.ratedOpenings(ctx, spec).walls.length,
          building.ratedOpenings(ctx, { ...spec, phaseId: "phase-existing" }).walls.length,
          building.ratedOpenings(ctx, { ...spec, phaseId: "phase-new", phaseFilterId: "pf-complete" }).walls.length,
        ]);
      },
    });
    expect((await run(script)).report).toEqual([{ label: "walls", value: [1, 0, 1] }]);
  });

  it("refuses in plain words", async () => {
    const asking = (spec: unknown) => defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run(ctx) { building.ratedOpenings(ctx, spec as RatedOpeningsSpec); } });
    await expect(run(asking({ level: "gone", source: "x", rows: [{ wall: "1 hr", door: "45 min" }] }))).rejects.toThrow(/gone is not a level/);
    await expect(run(asking({ level: "gone", source: "x", table: [] }))).rejects.toThrow(/table/);
  });
});
