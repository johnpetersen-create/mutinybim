// SPDX-License-Identifier: Apache-2.0
/**
 * Run with npm run example -- floor-plans
 *
 * A floor plan for each floor that has something to draw and no plan yet, as
 * the IFC import makes them. With `sample` on, the script first draws a small
 * building: walls on two levels and a third level left empty.
 */
import { building, defineScript, documents, units } from "@permitzip/bim-script";

const at = (x: number, y: number) => ({ x: units.ft(x), y: units.ft(y) });

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: { sample: { type: "boolean", label: "Draw a small sample building first", default: true } },
  run(ctx, { sample }) {
    ctx.label("A floor plan for each floor");
    ctx.note({ publicNote: "Make the floor plans this model is missing, one for each floor." });
    if (sample) {
      for (const [i, name] of ["Level 1", "Level 2", "Level 3"].entries()) {
        const level = ctx.model.levels().find((l) => l.name === name)?.id ?? building.level(ctx, { name, elevation: units.ft(12 * i) });
        if (name === "Level 3") continue;
        building.walls(ctx, { level, points: [at(0, 0), at(30, 0), at(30, 20), at(0, 20)], closed: true, height: units.ft(10), thickness: units.in(8) });
      }
    }
    const { made, passedOver, strays } = documents.floorPlans(ctx);
    ctx.report("Made", made.map((plan) => plan.name));
    ctx.report("Floors without one", passedOver);
    if (strays > 0) ctx.report("Objects too far away to show", strays);
    ctx.report("Made by a second call", documents.floorPlans(ctx).made.length);
  },
});
