// SPDX-License-Identifier: Apache-2.0
/**
 * Run with npm run example -- tile-layout
 * Lays 600 x 300 mm tile on a small floor with a shaft, moves the starting point to lose the thin cuts, and puts the
 * layout on a sheet as a live block. The tile, joint, waste and box size are examples. Use your product's.
 */
import { building, cost, defineScript, documents, units, type TileLayoutSpec } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: { sheet: { type: "text", label: "Number of the new sheet", default: "A-1142", maxLength: 20 } },
  run(ctx, params) {
    const { mm, m } = units;
    ctx.note({ publicNote: "Build a sample floor, lay tile on it two ways and put the better one on a new sheet." });
    const p = (x: number, y: number) => ({ x: m(x), y: m(y) });
    const level = building.level(ctx, { name: "Tile layout level", elevation: m(110) });
    const floor = building.floor(ctx, {
      level, points: [p(0, 0), p(4.86, 0), p(4.86, 3.12), p(0, 3.12)], thickness: mm(150),
      holes: [[p(3, 1.8), p(3.6, 1.8), p(3.6, 2.4), p(3, 2.4)]],
    });
    const tile = {
      target: floor, tile: { length: mm(597), width: mm(297), joint: mm(3) }, rowOffset: units.of("ratio", 50, "%"),
      waste: units.of("ratio", 10, "%"), perBox: 8, minCut: mm(75),
    };
    const tell = (title: string, start: TileLayoutSpec["start"]) => {
      const t = cost.tileLayout(ctx, { ...tile, start });
      ctx.report(title, { whole: t.full, cut: t.cut, smallestCutMm: t.smallestCutMm, narrowCuts: t.narrowCuts, order: t.order, boxes: t.boxes });
    };
    tell("Starting in the corner", p(0, 0));
    // 60 mm is left at the far edges. Starting half of that plus half a tile in puts an even cut at both sides.
    tell("Starting further in", { x: mm(130), y: mm(210) });

    const sheet = documents.sheet(ctx, { number: params.sheet, name: "TILE LAYOUT" });
    documents.placeCalcBlock(ctx, sheet, "architecture.tile_layout", { x: mm(20), y: mm(20) }, {
      title: "SAMPLE FLOOR: TILE", subjectId: floor,
      options: { lengthMm: 597, widthMm: 297, jointMm: 3, startXMm: 130, startYMm: 210, rowOffset: 0.5, wastePct: 10, perBox: 8, minCutMm: 75 },
    });
    ctx.label("Tile layout for a sample floor");
  },
});
