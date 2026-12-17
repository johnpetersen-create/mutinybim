// SPDX-License-Identifier: Apache-2.0
import { building, defineScript } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, ids: ["below-slab", "ground-west", "ground-east", "ground-occupied", "mezz-slab", "setback-slab"] },
  parameters: {},
  run(ctx) {
    ctx.label("Review areas by exact saved levels");
    ctx.report("Native level areas", building.levelAreaCoverage(ctx, { datumLevelId: "ground", levels: [
      { levelId: "below", role: "basement", slabIds: ["below-slab"], roomIds: [] },
      { levelId: "ground", role: "ordinary", slabIds: ["ground-west", "ground-east"], roomIds: ["ground-occupied"] },
      { levelId: "mezz", role: "mezzanine", slabIds: ["mezz-slab"], roomIds: [] },
      { levelId: "setback", role: "setback", slabIds: ["setback-slab"], roomIds: [] },
    ] }));
  },
});
