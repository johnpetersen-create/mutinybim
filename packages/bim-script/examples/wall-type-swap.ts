/**
 * Changes a wall's type with `building.setType` and reads back what it became.
 * Two walls are drawn with the starter 4 7/8 in interior partition (124 mm).
 * The second is retyped to the starter 8 in CMU: it takes the CMU's name and
 * its 7 5/8 in (194 mm) thickness, as drawing a CMU wall would. The first
 * stays a partition for comparison. The run is one undo step.
 *
 * Run locally with `npm run example -- wall-type-swap`.
 */
import { building, defineScript, units } from "@permitzip/bim-script";

const { ft } = units;
const PARTITION = "architecture.type.interior_partition";
const CMU = "architecture.type.exterior_cmu_8";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["wall", "element_type"] },
  parameters: {},
  run(ctx) {
    const level = ctx.model.levels()[0]?.id ?? building.level(ctx, { id: "L1", name: "Level 1", elevation: ft(0) });

    // 1. Two partition walls side by side.
    const kept = building.wall(ctx, { id: "swap-partition", level, from: { x: ft(0), y: ft(-30) }, to: { x: ft(20), y: ft(-30) }, typeId: PARTITION });
    const swapped = building.wall(ctx, { id: "swap-cmu", level, from: { x: ft(0), y: ft(-36) }, to: { x: ft(20), y: ft(-36) }, typeId: PARTITION });
    const read = (id: string) => {
      const w = ctx.model.get(id);
      if (w.kind !== "wall") throw new Error(`${id} is not a wall`);
      return { type: w.wallType, thicknessMm: w.thickness };
    };
    const before = read(swapped);

    // 2. Retype the second wall to the 8 in CMU: it takes the CMU's thickness and name.
    building.setType(ctx, swapped, CMU);
    const after = read(swapped);
    if (after.thicknessMm !== 194) throw new Error(`Expected the CMU wall to be 194 mm thick, got ${after.thicknessMm} mm`);

    ctx.label("Type swap: partition to 8 in CMU");
    ctx.note({ publicNote: "Demonstrate a wall type change: a partition retyped to the 8 in CMU takes the CMU's thickness and name." });
    ctx.report("Wall type swap", { before, after, unchanged: read(kept) });
  },
});
