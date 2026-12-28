// SPDX-License-Identifier: Apache-2.0
// npm run example -- layer-thickness-check
import { building, checks, defineScript, rendering, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["element_type"] },
  parameters: {},
  run(ctx) {
    const { mm } = units;
    const level = ctx.model.levels()[0]?.id ?? building.level(ctx, { name: "Level 1", elevation: mm(0) });
    // Two 13 mm boards on a 92 mm core: 118 mm.
    const layerSet = rendering.defineLayerSet(ctx, { id: "project.partition_118", name: "Partition, 118 mm", layers: [
      { material: "architecture.gypsum_partition", thickness: mm(13), function: "finish" },
      { material: "architecture.batt_insulation", thickness: mm(92), function: "insulation", studSpace: true },
      { material: "architecture.gypsum_partition", thickness: mm(13), function: "finish" },
    ] });
    const wall = (y: number, thickness: number) => building.wall(ctx, {
      level, from: { x: mm(290000), y: mm(280000 + y) }, to: { x: mm(294000), y: mm(280000 + y) },
      thickness: mm(thickness), height: mm(3000), values: { "material.layer_set": layerSet },
    });
    // 128 mm is exactly 10 mm away, so it passes. 150 mm is 32 mm away.
    const ids = [wall(0, 118), wall(2000, 128), wall(4000, 150)];
    const found = checks.clashes(ctx, { onlyRules: ["architecture.layer_thickness"], ids, scope: "all", includeLinked: false });
    ctx.report("Layers that miss the wall's thickness", found.map((f) => ({ walls: f.elementIds, message: f.message })));
    ctx.report("Figures", ids.map((id) => {
      const read = building.layers(ctx, id);
      return { id, layersMm: read?.totalMm, wallMm: read?.thicknessMm, toleranceMm: read?.toleranceMm, fits: read?.fits };
    }));
    ctx.label("Check that wall layers add up to the wall's thickness");
    ctx.note({ publicNote: "The check only reports. Correct the thickness or the layer set yourself." });
  },
});
