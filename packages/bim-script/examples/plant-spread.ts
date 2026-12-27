/**
 * Which plants will grow into each other, and which will reach over the property line?
 *
 * `civil.plantSpread` draws a circle of each plant's own "Mature spread (ft)" value round it, then measures where
 * circles overlap and where they cross a parcel's outline. It never guesses a spread: a plant without one is
 * listed as unassessed. An overlap is a fact about the layout. A closed canopy may be exactly what is wanted.
 *
 * Run it: `npm run example -- plant-spread`.
 */
import { building, civil, defineScript, units } from "@permitzip/bim-script";

const ft = units.ft;
const FT = 304.8;

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    const level = building.level(ctx, { name: "Level 1", elevation: ft(0) });
    const p = (x: number, y: number) => ({ x: x * FT, y: y * FT });
    ctx.edit({ type: "create_zone", zoneId: "lot", name: "Lot 1", purpose: "civil.parcel", outline: { levelId: level, outline: [p(0, 0), p(120, 0), p(120, 80), p(0, 80)] } });

    // The spread is each tree's own value. The palm symbol only marks where it stands.
    const trees = [
      { id: "tree-1", x: 30, y: 40, spreadFt: 30 },
      { id: "tree-2", x: 50, y: 40, spreadFt: 30 }, // 20 ft apart, radii 15 + 15: they overlap by 10 ft
      { id: "tree-3", x: 75, y: 40, spreadFt: 20 }, // 25 ft from tree-2, radii 15 + 10: they touch
      { id: "tree-4", x: 112, y: 40, spreadFt: 20 }, // 8 ft from the east line, radius 10: 2 ft over it
    ];
    for (const t of trees) {
      civil.plant(ctx, { species: "royal_palm", level, at: { x: ft(t.x), y: ft(t.y) }, id: t.id });
      ctx.edit({ type: "set_element_class", elementIds: [t.id], classId: "civil.plant" });
      ctx.edit({ type: "set_element_values", elementIds: [t.id], values: { "civil.plant_spread_ft": t.spreadFt } });
    }
    civil.plant(ctx, { species: "sabal_palm", level, at: { x: ft(60), y: ft(12) }, id: "palm-1" });

    const review = civil.plantSpread(ctx);
    ctx.report("Overlaps", review.overlaps);
    ctx.report("Touching", review.touching);
    ctx.report("Over the property line", review.boundary.crossings);
    ctx.report("Unassessed", review.unassessed);
  },
});
