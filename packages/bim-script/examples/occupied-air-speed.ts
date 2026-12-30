// SPDX-License-Identifier: Apache-2.0
import { defineScript, thermal } from "@permitzip/bim-script";

// Synthetic example. Replace the inputs with the project data before relying on the report.
export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    const viewId = "plan-m715-low";
    if (!ctx.model.find(viewId)) {
      ctx.report("Input", "Import velocity playback and select its run and occupied cells, or use Showcase M-715.");
      return;
    }
    ctx.report("Reception seats, illustrative speed limit", thermal.occupiedAirSpeed(ctx, {
      viewId, runId: "demo", limitMps: 0.2, cells: [[1, 1, 0], [2, 4, 0]],
    }));
  },
});
