// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, withUpgradePolicy, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { building, civil, defineScript, runScript, sliceModel, units, type JunctionSpec, type ScriptDefinition, type ScriptOutput } from "@permitzip/bim-script";
import { serverProtocol } from "@permitzip/bim-sync";
import { searchReference } from "../src/reference";
import example from "../examples/road-junction";

installFirstPartyAddOns();
const empty: ModelState = { modelId: "junction-kit", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
async function run(script: ScriptDefinition): Promise<ScriptOutput> {
  const slice = sliceModel(empty, script.manifest.reads, [], serverProtocol().features);
  return withUpgradePolicy(() => true, () => runScript(script, { slice, values: { sheet: "C-130" }, scriptHash: "sha256:junction-kit" }));
}

describe("civil.junction, civil.junctionReport and civil.roadNetwork", () => {
  it.each([["join a side road to a road", "civil.junction"], ["road junction paving area", "civil.junctionReport"], ["street network of roads and junctions", "civil.roadNetwork"]])("finds %s", (query, name) => {
    expect(searchReference(query, 5).map((h) => h.name)).toContain(name);
  });

  it("runs its example", async () => {
    const [before, after] = ((await run(example)).report ?? []).map((r) => r.value as { unjoined: unknown; lanesStopAtM: number; parts: string[]; stretches: string[]; problems: string[] });
    expect(before?.unjoined).toEqual(["High Street and Well Lane touch or cross in plan with no junction."]);
    // The larger corner is 8 m, from a lane edge 3.5 m off the centreline: 45 - 3.5 - 8.
    expect(after?.lanesStopAtM).toBeCloseTo(33.5, 6);
    // 6 m wide to 8 m back, plus a square less a quarter circle at each corner.
    expect(after?.parts[0]).toContain(`${(48 + (1 - Math.PI / 4) * (36 + 64)).toFixed(2)} m²`);
    expect([...(after?.stretches ?? [])].sort()).toEqual(["High Street, 45.0 m", "High Street, 45.0 m", "Well Lane, 45.0 m"]);
    expect(after).toMatchObject({ unjoined: 0, problems: [] });
  });

  it("refuses in plain words", async () => {
    const asking = (spec: object) => defineScript({
      kind: "layout", reads: { all: true }, parameters: {},
      run(ctx) {
        const level = building.level(ctx, { name: "Road", elevation: units.m(0) });
        const line = (name: string, a: [number, number], b: [number, number]) => civil.road(ctx, { alignment: civil.alignment(ctx, { name, level, points: [a, b].map(([x, y]) => ({ x: units.m(x), y: units.m(y) })) }), name, both: [{ use: "lane", width: units.m(3) }] });
        civil.junction(ctx, { name: "Corner", through: line("A", [0, 0], [60, 0]), side: line("B", [30, -30], [30, 0]), ...spec } as JunctionSpec);
      },
    });
    await expect(run(asking({ radius: 5 }))).rejects.toThrow(/radius must be a length/);
    await expect(run(asking({ radius: units.m(5), depth: 0 }))).rejects.toThrow(/depth must be a length/);
    await expect(run(asking({}))).rejects.toThrow(/radius must be a length/);
    await expect(run(asking({ radius: { left: units.m(5) } }))).rejects.toThrow(/radius must be a length/);
    await expect(run(asking({ radius: units.m(5), speed: 30 }))).rejects.toThrow(/speed/);
    await expect(run(asking({ radius: units.m(40) }))).rejects.toThrow(/Use a smaller radius/);
    await expect(run(asking({ radius: units.m(5) }))).resolves.toBeDefined();
  });
});
