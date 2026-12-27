// SPDX-License-Identifier: Apache-2.0
/**
 * npm run example -- room-split --showcase
 * On Showcase A-101 a wall with a door divides spaces 103 and 104.
 * Expect no question. Two unmarked adjoining 3 m squares on a continuous
 * slab would give one informational question with a 3 m crossing.
 */
import { checks, defineScript } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    ctx.report("Review the split", checks.openSpaceBoundaries(ctx, {
      slabId: "slab-l1-main", spaceIds: ["sp-103", "sp-104"],
    }));
  },
});
