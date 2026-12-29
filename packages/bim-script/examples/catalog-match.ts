// SPDX-License-Identifier: Apache-2.0
/**
 * Run with npm run example -- catalog-match
 * Matches a sample wall's materials to a product list. The list and its numbers are made up. Use the one your supplier gave you.
 */
import { building, cost, defineScript, documents, rendering, units, type CatalogPick, type ProductCatalog } from "@permitzip/bim-script";

const BOARD = "architecture.gypsum_partition";
const WOOL = "project.sample_catalog_wool";
const LIST: ProductCatalog = {
  id: "sample-list", revision: "2026-A", source: "a made-up list for this example",
  records: [
    { id: "GB-16", name: "Sample board 16 mm", fits: [BOARD] },
    { id: "GB-16X", name: "Sample board 16 mm, dense", fits: [BOARD] },
  ],
};

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: { sheet: { type: "text", label: "Number of the new sheet", default: "A-1153", maxLength: 20 } },
  run(ctx, params) {
    const { mm, m } = units;
    ctx.note({ publicNote: "Build a sample wall and match its materials to a made-up product list." });
    rendering.defineMaterial(ctx, { id: WOOL, name: "Sample catalog wool", category: "insulation", color: "#d8cfae" });
    rendering.defineLayerSet(ctx, {
      id: "project.sample_catalog_wall", name: "Sample catalog wall",
      layers: [{ material: BOARD, thickness: mm(16), function: "finish" }, { material: WOOL, thickness: mm(100), function: "insulation" }, { material: BOARD, thickness: mm(16), function: "finish" }],
    });
    const level = building.level(ctx, { name: "Catalog sample level", elevation: m(130) });
    const wall = building.wall(ctx, { level, from: { x: m(0), y: m(0) }, to: { x: m(5), y: m(0) }, thickness: mm(132), height: m(3), values: { "material.layer_set": "project.sample_catalog_wall" } });

    const tell = (title: string, catalog: ProductCatalog, picks: readonly CatalogPick[]) => {
      const read = cost.catalogMatch(ctx, { elementIds: [wall], catalogs: [catalog], picks });
      ctx.report(title, read.matches.map((x) => ({ material: x.name, areaM2: x.areaM2, status: x.status, record: x.record?.citation.sourceLine ?? null, candidates: x.candidates.map((c) => c.record) })));
    };
    tell("Nothing picked", LIST, []);
    const pick: CatalogPick = { component: BOARD, catalog: LIST.id, record: "GB-16", revision: LIST.revision };
    tell("Board picked", LIST, [pick]);
    // The supplier sends a new list. The old pick is kept, and marked for another look.
    tell("Against a newer list", { ...LIST, revision: "2026-B" }, [pick]);

    const sheet = documents.sheet(ctx, { number: params.sheet, name: "PRODUCTS FROM A CATALOG" });
    documents.placeCalcBlock(ctx, sheet, "architecture.catalog_match", { x: mm(20), y: mm(20) }, {
      subjectId: wall, title: "SAMPLE WALL: PRODUCTS",
      options: {
        catalog: [LIST.id, LIST.revision, LIST.source].join(" | "), records: LIST.records.map((r) => [r.id, r.name, r.fits.join(", ")].join(" | ")).join("; "),
        picks: `${BOARD} = GB-16`, pickedFrom: LIST.revision,
      },
    });
    ctx.label("Match a wall to a product list");
  },
});
