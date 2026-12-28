/**
 * What stands in a clear-vision triangle at a street corner. The triangle and the height band below are made-up
 * sample values: use the ones your street authority gives, and name them in `basis`. The low hedge stays under the
 * band, the wall runs through it, the palm's stored spread may reach in, and the last hedge is outside.
 */
import { building, civil, defineScript, units } from "@permitzip/bim-script";

const ft = units.ft;
const at = (x: number, y: number) => ({ x: ft(x), y: ft(y) });

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    const level = building.level(ctx, { name: "Level 1", elevation: ft(0) });
    civil.plant(ctx, { id: "low-hedge", species: "clipped_hedge", level, at: at(6, 6), length: ft(6), width: ft(2), plantHeight: units.in(24) });
    building.wall(ctx, { id: "screen-wall", level, from: at(12, 4), to: at(30, 4), thickness: units.in(8), height: ft(6) });
    civil.plant(ctx, { id: "palm", species: "royal_palm", level, at: at(-6, 10) });
    ctx.edit({ type: "set_element_class", elementIds: ["palm"], classId: "civil.plant" });
    ctx.edit({ type: "set_element_values", elementIds: ["palm"], values: { "civil.plant_height_ft": 30, "civil.plant_spread_ft": 16 } });
    civil.plant(ctx, { id: "far-hedge", species: "clipped_hedge", level, at: at(30, 30), plantHeight: ft(5) });

    ctx.report("Clear-vision triangle", civil.clearVision(ctx, {
      corner: at(0, 0),
      ends: [at(25, 0), at(0, 25)],
      band: { bottom: units.in(30), top: ft(8) },
      above: { elevation: ft(0) },
      basis: "Sample triangle and band for this example, not a rule",
    }));
  },
});
