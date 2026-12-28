// SPDX-License-Identifier: Apache-2.0
/**
 * Run with npm run example -- layer-packages
 * Counts the boards for a small framed room, puts the count on a sheet as a live block, then widens the door.
 * The 4 x 8 ft board and the waste are examples. Use your product's size and your own allowance.
 */
import { building, cost, defineScript, documents, rendering, units } from "@permitzip/bim-script";

const BOARD = "architecture.gypsum_partition";
const WOOL = "project.sample_wool_board";

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: { sheet: { type: "text", label: "Number of the new sheet", default: "A-1149", maxLength: 20 } },
  run(ctx, params) {
    const { mm } = units;
    ctx.note({ publicNote: "Build a sample room and count the boards its walls take on a new sheet." });
    rendering.defineMaterial(ctx, { id: WOOL, name: "Sample wool board", category: "insulation", color: "#d8cfae" });
    rendering.defineLayerSet(ctx, {
      id: "project.sample_boarded_wall", name: "Sample boarded wall",
      layers: [
        { material: BOARD, thickness: mm(16), function: "finish" },
        { material: WOOL, thickness: mm(100), function: "insulation" },
        { material: BOARD, thickness: mm(16), function: "finish" },
      ],
    });
    const level = building.level(ctx, { name: "Board count level", elevation: units.m(100) });
    const p = (x: number, y: number) => ({ x: units.m(x), y: units.m(y) });
    const corners = [p(0, 0), p(6, 0), p(6, 4), p(0, 4)];
    const walls = corners.map((from, i) => building.wall(ctx, {
      level, from, to: corners[(i + 1) % 4] ?? from, thickness: mm(132), height: mm(3000), values: { "material.layer_set": "project.sample_boarded_wall" },
    }));
    const door = building.door(ctx, { wall: walls[0] ?? "", along: units.m(3), width: mm(900), height: mm(2100) });

    // Use the same unrounded coverage for the takeoff and the live block.
    const covers = units.of("area", 4 * 8, "ft2");
    const tell = (title: string) => {
      const t = cost.layerPackages(ctx, {
        elementIds: walls,
        products: [{ materialId: BOARD, covers, waste: units.of("ratio", 10, "%") }],
      });
      ctx.report(title, { boards: t.packages.map((x) => ({ count: x.count, netM2: x.areaM2, wasteM2: x.wasteM2 })), noProduct: t.unordered.map((l) => l.material), notMeasured: t.notMeasured });
    };
    tell("With a 900 mm door");

    const sheet = documents.sheet(ctx, { number: params.sheet, name: "BOARDS BY LAYER" });
    documents.placeCalcBlock(ctx, sheet, "architecture.layer_packages", { x: mm(20), y: mm(20) }, {
      title: "SAMPLE ROOM: BOARDS", options: { products: `${BOARD}, ${units.in_(covers, "m2")}, 10`, elementIds: walls.join(", ") },
    });

    // The block on the sheet follows this. Nothing on it is typed again.
    building.resizeOpening(ctx, door, { width: mm(2400) });
    tell("With a 2400 mm door");
    ctx.label("Boards for a sample room");
  },
});
