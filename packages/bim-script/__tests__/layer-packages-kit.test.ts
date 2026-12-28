// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, withUpgradePolicy, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { cost, defineScript, runScript, sliceModel, units, type LayerPackagesSpec, type ScriptDefinition, type ScriptOutput } from "@permitzip/bim-script";
import { serverProtocol } from "@permitzip/bim-sync";
import { searchReference } from "../src/reference";
import example from "../examples/layer-packages";

installFirstPartyAddOns();
const empty: ModelState = { modelId: "layer-packages-kit", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
async function run(script: ScriptDefinition): Promise<ScriptOutput> {
  const slice = sliceModel(empty, script.manifest.reads, [], serverProtocol().features);
  return withUpgradePolicy(() => true, () => runScript(script, { slice, values: { sheet: "A-1149" }, scriptHash: "sha256:layer-packages-kit" }));
}

describe("cost.layerPackages", () => {
  it.each(["how many sheets of drywall", "gypsum board count", "tile boxes"])("is found by %s", (query) => {
    expect(searchReference(query, 5).map((h) => h.name)).toContain("cost.layerPackages");
  });

  it("runs its example: a wider door takes fewer boards", async () => {
    const out = await run(example);
    const [before, after] = (out.report ?? []).map((r) => r.value) as { boards: { count: number; netM2: number }[]; noProduct: string[] }[];
    // 2 × (60 − 1.89) = 116.22. With 10% over 2.97289728, just over 43, so 44. The wider door: 2 × (60 − 5.04) = 109.92, 40.67, so 41.
    expect(before?.boards[0]?.netM2).toBeCloseTo(116.22, 6);
    expect(before?.boards[0]?.count).toBe(Math.ceil((116.22 * 1.1) / (1.2192 * 2.4384)));
    expect(after?.boards[0]?.netM2).toBeCloseTo(109.92, 6);
    expect(after?.boards[0]?.count).toBe(41);
    expect(before?.noProduct).toEqual(["Sample wool board"]);

    // Widening the original door by just 1 mm would make 43 rounded boards look sufficient.
    if (out.kind !== "edits") throw new Error("Expected a sheet in the example.");
    const block = out.batches.flatMap((b) => b.commands).find((c) => c.type === "add_field_block");
    if (block?.type !== "add_field_block") throw new Error("Missing board count block.");
    const products = block.block.calc?.options?.["products"];
    if (typeof products !== "string") throw new Error("Missing board coverage.");
    const coversM2 = Number(products.split(",")[1]);
    expect(coversM2).toBeCloseTo(1.2192 * 2.4384, 10);
    expect(Math.ceil((2 * (60 - 0.901 * 2.1) * 1.1) / coversM2)).toBe(44);
  });

  it("refuses missing or misspelled options in plain words", async () => {
    const asking = (spec: unknown) => defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run(ctx) { cost.layerPackages(ctx, spec as LayerPackagesSpec); } });
    const board = { materialId: "architecture.gypsum_partition", covers: units.of("area", 2.88, "m2"), waste: units.of("ratio", 10, "%") };
    await expect(run(asking(undefined))).rejects.toThrow(/needs products/);
    await expect(run(asking({ products: [{ ...board, size: 1 }] }))).rejects.toThrow(/size/);
    await expect(run(asking({ products: [{ ...board, covers: units.mm(5) }] }))).rejects.toThrow(/covers must be an area/);
    await expect(run(asking({ products: [{ ...board, waste: units.mm(5) }] }))).rejects.toThrow(/waste as a ratio/);
    await expect(run(asking({ products: [] }))).rejects.toThrow(/at least one product/);
  });
});
