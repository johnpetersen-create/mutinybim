// SPDX-License-Identifier: Apache-2.0
/** Reads the native MDP tree represented on E-201. No physical switching,
 * voltage, protection, equipment rating or energized-state claim. */
import { defineScript } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    ctx.report("Positive modeled path from MDP", ctx.read("electrical.supply_path", {
      sourceId: "mdp",
      loadIds: ["rtu-1", "hp-1"],
    }));
  },
});
