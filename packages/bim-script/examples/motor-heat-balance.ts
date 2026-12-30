// SPDX-License-Identifier: Apache-2.0
import { defineScript, thermal } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: {},
  parameters: {},
  run(ctx) {
    // Illustrative pump selection. Confirm the actual shaft duty, efficiency and final sinks with the engineer.
    const pump = { equipmentId: "P-01", source: "Example selection only", interval: "Cooling peak",
      shaftW: 10000, efficiency: 0.9, roomId: "plant", casingTo: "plant" };
    ctx.report("Casing in plant room, shaft work to water", thermal.motorHeatBalance({ ...pump, shaftTo: "water" }));
    ctx.report("Alternative with all work dissipated in the room", thermal.motorHeatBalance({ ...pump, shaftTo: "plant" }));
  },
});
