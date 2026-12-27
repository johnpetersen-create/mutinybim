// SPDX-License-Identifier: Apache-2.0
// npm run example -- layer-takeoff
import { building, cost, defineScript, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  // Every record: a wall whose door was not read would measure too large.
  reads: { all: true },
  parameters: {},
  run(ctx) {
    const { mm } = units;
    const level = ctx.model.levels()[0]?.id ?? building.level(ctx, { name: "Level 1", elevation: mm(0) });
    const at = (x: number, y: number) => ({ x: mm(250000 + x), y: mm(280000 + y) });
    const wall = (from: readonly [number, number], to: readonly [number, number], thickness: number, layerSet?: string) => building.wall(ctx, {
      level, from: at(...from), to: at(...to), thickness: mm(thickness), height: mm(3000),
      ...(layerSet ? { values: { "material.layer_set": layerSet } } : {}),
    });
    // Cedar 22, batt 140, block 90 and plaster 16: 268 mm.
    const cedar = "architecture.ext_wall_cedar_rainscreen";
    const south = wall([0, 0], [6000, 0], 268, cedar);
    const room = [south, wall([6000, 0], [6000, 4000], 268, cedar), wall([6000, 4000], [0, 4000], 268, cedar), wall([0, 4000], [0, 0], 268, cedar)];
    building.door(ctx, { wall: south, along: mm(3000), width: mm(900), height: mm(2100), mark: "LT-1" });
    const thick = wall([9000, 0], [12000, 0], 328, cedar);
    const plain = wall([9000, 3000], [12000, 3000], 150);

    ctx.report("Four walls and a door", cost.layerTakeoff(ctx, { elementIds: room }));
    ctx.report("Insulation only", cost.layerTakeoff(ctx, { elementIds: room, functions: ["insulation"] }).lines);
    const problems = cost.layerTakeoff(ctx, { elementIds: [thick, plain] });
    ctx.report("60 mm too thick for its layers", { mismatch: problems.thicknessMismatch, volumes: problems.lines.map((l) => l.nominalVolumeM3) });
    ctx.report("No layers named", problems.notMeasured);
    ctx.label("Measure the material layers of a small room");
    ctx.note({ publicNote: "Net quantities with no waste. These lines overlap the ordinary takeoff, so do not add the two." });
  },
});
