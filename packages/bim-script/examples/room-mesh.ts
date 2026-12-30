// SPDX-License-Identifier: Apache-2.0
import { defineScript, thermal } from "@permitzip/bim-script";

// Synthetic example. Replace the inputs with the project data before relying on the report.
export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    if (!ctx.model.find("sp-217")) {
      ctx.report("Input", "Select a sealed rectangular space or open Showcase and use sp-217.");
      return;
    }
    ctx.report("Rectangular domain preflight", thermal.roomMesh(ctx, {
      spaceId: "sp-217", maxCellM: 0.25, maxCells: 120000,
    }));
  },
});
