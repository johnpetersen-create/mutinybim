// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, withUpgradePolicy, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { building, cost, defineScript, runScript, sliceModel, units, type ScriptDefinition, type ScriptOutput, type TileLayoutSpec } from "@permitzip/bim-script";
import { serverProtocol } from "@permitzip/bim-sync";
import { searchReference } from "../src/reference";
import example from "../examples/tile-layout";

installFirstPartyAddOns();
const empty: ModelState = { modelId: "tile-layout-kit", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
async function run(script: ScriptDefinition): Promise<ScriptOutput> {
  const slice = sliceModel(empty, script.manifest.reads, [], serverProtocol().features);
  return withUpgradePolicy(() => true, () => runScript(script, { slice, values: { sheet: "A-1142" }, scriptHash: "sha256:tile-layout-kit" }));
}

describe("cost.tileLayout", () => {
  it.each(["tile layout cut tiles", "how many floor tiles", "tile grout joint"])("is found by %s", (query) => {
    expect(searchReference(query, 5).map((h) => h.name)).toContain("cost.tileLayout");
  });

  it("runs its example: starting further in loses the thin cuts", async () => {
    const out = await run(example);
    const [corner, moved] = (out.report ?? []).map((r) => r.value);
    // 4.86 m is 8 tiles of 600 with 60 left over. A 3.12 m side is 10 rows of 300 with 120 left.
    expect(corner).toMatchObject({ smallestCutMm: 60 });
    expect(moved).toMatchObject({ narrowCuts: 0 });
  });

  it("orders two boxes for two notched ends and the two strips either side of an opening", async () => {
    const out = await run(defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run(ctx) {
      const { mm } = units;
      const p = (x: number, y: number) => ({ x: mm(x), y: mm(y) });
      const level = building.level(ctx, { name: "Floor", elevation: mm(0) });
      const target = building.floor(ctx, { level, thickness: mm(150),
        points: [p(0, 0), p(900, 0), p(900, 300), p(0, 300)], holes: [[p(250, 100), p(650, 100), p(650, 200), p(250, 200)]] });
      const t = cost.tileLayout(ctx, { target, tile: { length: mm(300), width: mm(300), joint: mm(0) }, start: p(0, 0),
        waste: units.of("ratio", 0, "%"), perBox: 3, minCut: mm(125) });
      ctx.report("Cuts", { cut: t.cut, order: t.order, boxes: t.boxes, smallest: t.smallestCutMm, narrow: t.narrowCuts });
    } }));
    expect(out.report?.[0]?.value).toEqual({ cut: 4, order: 4, boxes: 2, smallest: 100, narrow: 2 });
  });

  it("refuses missing or misspelled options in plain words", async () => {
    const asking = (spec: unknown) => defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run(ctx) { cost.tileLayout(ctx, spec as TileLayoutSpec); } });
    const good = { target: "f", tile: { length: units.mm(300), width: units.mm(300), joint: units.mm(3) }, start: { x: units.mm(0), y: units.mm(0) }, waste: units.of("ratio", 10, "%") };
    await expect(run(asking(undefined))).rejects.toThrow(/needs target, tile, start and waste/);
    await expect(run(asking({ ...good, grout: 1 }))).rejects.toThrow(/grout/);
    await expect(run(asking({ ...good, waste: units.mm(5) }))).rejects.toThrow(/waste as a ratio/);
    await expect(run(asking(good))).rejects.toThrow(/f isn't in the model/);
  });
});
