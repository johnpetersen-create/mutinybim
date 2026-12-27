// SPDX-License-Identifier: Apache-2.0
/**
 * Waste and full packages on a wall's face area, from the model's own gross
 * and net takeoff.
 *
 * A 5 m wall, 3 m tall, with a 1 x 2 m door: 15 m² gross, 2 m² of opening
 * deducted, 13 m² net. With 10 % waste that needs 14.3 m², and in boxes of
 * 2.88 m² that is 5 full boxes (14.4 m²), 0.1 m² of rounding.
 * `cost.areaAllowance` returns one row per gross/net pair; the script picks
 * the row its own wall is in. That row also holds any other wall of the same
 * kind and type, so in a model that already has untyped walls its totals are
 * larger than this wall's. Model quantities are not changed.
 *
 * On Showcase, sheet G-931 shows the same allowance for the acoustic partitions. The
 * editor's quantity handoff (Schedules › Quantity handoff) has the same preview.
 * Run it: `npm run example -- quantity-allowance`.
 */
import { building, cost, defineScript, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    const level = building.level(ctx, { name: "Allowance example", elevation: units.mm(0) });
    // Well clear of anything else in the model.
    const at = (x: number) => ({ x: units.mm(-420_000 + x), y: units.mm(-420_000) });
    const wall = building.wall(ctx, { level, from: at(0), to: at(5000), thickness: units.mm(200), height: units.mm(3000) });
    building.door(ctx, { wall, along: units.mm(2500), width: units.mm(1000), height: units.mm(2000), mark: "QA-1" });

    const rows = cost.areaAllowance(ctx, { waste: units.of("ratio", 10, "%"), packageArea: units.of("area", 2.88, "m2") });
    const mine = rows.find((row) => row.basis.contributors.some((c) => c.elementId === wall));
    if (!mine) throw new Error("The new wall has no gross/net face-area pair.");
    const own = mine.basis.contributors.find((c) => c.elementId === wall)!;
    ctx.report("Wall face allowance", {
      row: mine.basis.modelKey, wallGrossM2: own.grossM2, wallNetM2: own.netM2,
      rowNetM2: mine.basis.net.value, wasteM2: mine.wasteArea.value, requiredM2: mine.requiredArea.value,
      boxes: mine.packaging?.packageCount, orderM2: mine.packaging?.orderArea.value,
    });
    ctx.note({ publicNote: "Example wall and door to show a waste and full-box plan on their net face area." });
    ctx.label("Plan waste and full boxes on a wall's net face area");
  },
});
