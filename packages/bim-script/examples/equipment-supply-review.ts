// SPDX-License-Identifier: Apache-2.0
import { defineScript, electrical } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    // Compare actual part IDs. A circuit number by itself cannot tell us which load it serves.
    ctx.report("Fan and candidate connections", electrical.reviewEquipmentSupply(ctx, {
      sourceId: "lp-1",
      equipmentId: "ef-1",
      candidateIds: ["disc-ef-1", "rec-105"],
    }));
  },
});
