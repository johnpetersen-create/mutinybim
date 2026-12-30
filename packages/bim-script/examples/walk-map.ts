// SPDX-License-Identifier: Apache-2.0
/** Inspect the floor plan shown in the corner during Walk. Run with npm run example -- walk-map --showcase. */
import { defineScript, rendering, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {
    height: { type: "number", default: 0, label: "Elevation at your feet above project zero (m)" },
  },
  run(ctx, { height }) {
    ctx.report("Whole-building Walk starts (mm)", [0, 1].map(place => rendering.walkStart(ctx, place)));
    const plan = rendering.walkMap(ctx, units.m(height));
    ctx.report("Walk map", plan ? {
      floor: plan.name, elevationMm: plan.elevationMm, boundsMm: plan.bounds,
      slabs: plan.floors.length, rooms: plan.rooms.length, wallRuns: plan.walls.length,
    } : "No floor plan in this model.");
  },
});
