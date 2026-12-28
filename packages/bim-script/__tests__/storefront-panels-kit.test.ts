// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, withUpgradePolicy, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { building, defineScript, runScript, sliceModel, units, type CurtainWallPanelsSpec, type ScriptDefinition, type ScriptOutput } from "@permitzip/bim-script";
import { serverProtocol } from "@permitzip/bim-sync";
import { searchReference } from "../src/reference";
import example from "../examples/storefront-panels";

installFirstPartyAddOns();
const empty: ModelState = { modelId: "storefront-panels", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
async function run(script: ScriptDefinition): Promise<ScriptOutput> {
  const slice = sliceModel(empty, script.manifest.reads, [], serverProtocol().features);
  return withUpgradePolicy(() => true, () => runScript(script, { slice, values: { sheet: "A-1133" }, scriptHash: "sha256:storefront-panels" }));
}

describe("building.curtainWallPanels", () => {
  it.each(["glass schedule", "curtain wall panel schedule", "glazing takeoff"])("is found by %s", (query) => {
    expect(searchReference(query, 5).map((h) => h.name)).toContain("building.curtainWallPanels");
  });

  it("runs its example: the panes follow a moved mullion", async () => {
    const out = await run(example);
    const [before, after] = (out.report ?? []).map((r) => r.value) as { sizes: string[]; panes: string[]; clearAreaM2: number }[];
    // End bay 1800 − 25 − 50. Beside the door 3050 − 1825. Over it 1000 wide.
    expect(before?.sizes.slice(0, 3)).toEqual(["G1: 2 at 1725 x 2325, glass 1749 x 2349 mm", "G2: 2 at 1725 x 825, glass 1749 x 849 mm", "G3: 2 at 1225 x 2325, glass 1249 x 2349 mm"]);
    expect(after?.sizes[0]).toBe("G1: 1 at 1425 x 2325, glass 1449 x 2349 mm");
    expect(after?.clearAreaM2).toBeCloseTo(before?.clearAreaM2 ?? NaN, 9);
  });

  it("refuses another wall, a missing one and a bad bite in plain words", async () => {
    const asking = (id: string | null, spec?: unknown) => defineScript({
      kind: "layout", reads: { all: true }, parameters: {},
      run(ctx) {
        const level = building.level(ctx, { name: "L", elevation: units.mm(0) });
        const wall = building.wall(ctx, { level, from: { x: units.m(0), y: units.m(0) }, to: { x: units.m(4), y: units.m(0) }, height: units.m(3), thickness: units.mm(200) });
        building.curtainWallPanels(ctx, id ?? wall, spec as CurtainWallPanelsSpec);
      },
    });
    await expect(run(asking(null))).rejects.toThrow(/is not a storefront or curtain wall/);
    await expect(run(asking("gone"))).rejects.toThrow(/no element "gone"/);
    await expect(run(asking(null, { glassBite: units.mm(200) }))).rejects.toThrow(/0 to 100 mm/);
    await expect(run(asking(null, { bite: units.mm(12) }))).rejects.toThrow(/bite/);
  });
});
