// SPDX-License-Identifier: Apache-2.0
/**
 * Look over products before they go into the model.
 *
 * Saves two sample basin types and places two of the first. Then it reviews records for products someone sent in: one
 * with its rights, size and rating sourced, one entered twice under two spellings of its SKU, one nobody has the
 * rights to, and one that would take the place of the two basins and lose their hot water port.
 *
 * The maker, SKUs, sizes and ratings are made up. In your own script, read the records from the list you keep, and
 * act only on the ones a person has settled. The review itself changes nothing.
 */
import { defineScript, rendering, units, type AssetIntakeRecord } from "@permitzip/bim-script";

const port = (id: string, systemKind: "domestic_cold_water" | "domestic_hot_water" | "sanitary", x: number, diameter: number) => ({
  id, label: id, domain: "pipe" as const, systemKind, position: [x, 0, 500] as [number, number, number], direction: [0, 0, -1] as [number, number, number], shape: "round" as const, diameter, flowDirection: "in" as const,
});
const basin = (typeName: string, connectors: ReturnType<typeof port>[]) => ({
  category: "plumbing_fixture" as const, familyName: "Sample basin", typeName, typeParams: [], typeValues: {}, instanceParams: [], tagFields: ["mark"], connectors,
  geometry: [{ kind: "box" as const, center: [0, 0, 800] as [number, number, number], size: [500, 400, 150] as [number, number, number] }], symbol: [{ kind: "rect" as const, center: [0, 0] as [number, number], size: [500, 400] as [number, number] }], source: { kind: "script" as const, key: "asset-intake" },
});

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    const level = ctx.model.levels()[0];
    if (!level) return;
    const cold = port("cold", "domestic_cold_water", -100, 12.7), hot = port("hot", "domestic_hot_water", 100, 12.7), waste = port("waste", "sanitary", 0, 31.75);
    ctx.edit({ type: "save_part_types", types: [{ typeId: "intake:basin-a@1", definition: basin("A", [cold, hot, waste]) }, { typeId: "intake:basin-b@1", definition: basin("B", [cold, waste]) }] });
    for (const n of [1, 2]) ctx.edit({ type: "place_part", partId: `intake-basin-${n}`, typeId: "intake:basin-a@1", levelId: level.id, mark: `BA-${n}`, position: { x: -120_000 + n * 1000, y: -120_000 }, offsetMm: 0 });

    const rights = { license: "Used with written permission", holder: "Sample Maker", evidence: "Letter of 2026-12-01" };
    const size = { width: units.mm(500), depth: units.mm(400), height: units.mm(150), basis: "verified" as const, source: "Data sheet A, page 2" };
    const common = { maker: "Sample Maker", revision: "3", source: "Supplier list, December" };
    const records: AssetIntakeRecord[] = [
      { ...common, sku: "SB-100", rights, size, partType: "intake:basin-a@1", ratings: [{ name: "Flow", value: "4.5 L/min", basis: "verified", source: "Data sheet A, page 3" }] },
      { ...common, sku: "SB-200", rights, size },
      { ...common, sku: "sb 200", revision: "2", rights, size },
      { ...common, sku: "SB-300", size },
      { ...common, sku: "SB-400", rights, size: { ...size, basis: "illustrative" }, partType: "intake:basin-b@1", replaces: "intake:basin-a@1" },
    ];
    const review = rendering.reviewAssetIntake(ctx, { records });
    ctx.report("Records", review.records.map((r) => ({ sku: r.sku, status: r.status, placed: r.placed.length, why: r.notes.map((n) => n.detail) })));
    ctx.report("Not checked", review.notChecked);
    ctx.note({ publicNote: "Placed two sample basins and reviewed five product records. Replaced nothing." });
  },
});
