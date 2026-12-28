// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, withUpgradePolicy, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { cost, defineScript, runScript, sliceModel, units, type ScriptDefinition, type ScriptOutput, type TrimStockSpec } from "@permitzip/bim-script";
import { serverProtocol } from "@permitzip/bim-sync";
import { searchReference } from "../src/reference";
import example from "../examples/trim-stock";

installFirstPartyAddOns();
const empty: ModelState = { modelId: "trim-stock-kit", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
async function run(script: ScriptDefinition): Promise<ScriptOutput> {
  const slice = sliceModel(empty, script.manifest.reads, [], serverProtocol().features);
  return withUpgradePolicy(() => true, () => runScript(script, { slice, values: { sheet: "A-1145" }, scriptHash: "sha256:trim-stock-kit" }));
}

describe("cost.trimStock", () => {
  it.each(["trim cut list", "baseboard order", "crown molding order"])("is found by %s", (query) => {
    expect(searchReference(query, 5).map((h) => h.name)).toContain("cost.trimStock");
  });

  it("runs its example: the list follows a wider door", async () => {
    const out = await run(example);
    const [before, after] = (out.report ?? []).map((r) => r.value) as { complete: boolean; trim: { trim: string; cut: string[]; leastForTheseCuts: boolean }[] }[];
    const lengths = (line?: { cut: string[] }) => (line?.cut ?? []).flatMap((c) => c.split(": ")[1]!.split(", ").map((p) => Number(p.split(" ")[2]))).sort((a, b) => b - a);
    // Inside 5800 × 3800. The 900 door leaves 1450 and 3450, the full-height opening 2 × 1400 + 1000: each with 20 added.
    expect(before?.complete).toBe(true);
    expect(lengths(before?.trim[0])).toEqual([3820, 3820, 3470, 3420, 1470, 1420]);
    expect(lengths(before?.trim[1])).toEqual([5820, 3820, 3820, 3420, 1420]);
    expect(lengths(after?.trim[0])).toEqual([3820, 3820, 3420, 3020, 1420, 1020]);
    expect(before?.trim.every((l) => l.leastForTheseCuts)).toBe(true);
  });

  it("refuses missing or misspelled options in plain words", async () => {
    const asking = (spec: unknown) => defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run(ctx) { cost.trimStock(ctx, spec as TrimStockSpec); } });
    const good = { baseboardHeight: units.mm(100), stockLengths: [units.m(4.8)], kerf: units.mm(3) };
    await expect(run(asking({ ...good, stockLengths: undefined }))).rejects.toThrow(/stockLengths must be a list/);
    await expect(run(asking({ ...good, kerf: undefined }))).rejects.toThrow(/give kerf/);
    await expect(run(asking({ ...good, stockLengths: [] }))).rejects.toThrow(/at least one stock length/);
    await expect(run(asking({ ...good, waste: 10 }))).rejects.toThrow(/waste/);
    await expect(run(asking({ ...good, kerf: units.of("ratio", 1, "%") }))).rejects.toThrow(/kerf must be a length/);
    await expect(run(asking({ stockLengths: good.stockLengths, kerf: good.kerf }))).rejects.toThrow(/baseboard height, a crown, or both/);
  });
});
