// SPDX-License-Identifier: Apache-2.0
import { defineScript, thermal } from "@permitzip/bim-script";

// Synthetic example. Replace the inputs with the project data before relying on the report.
export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: { spaceId: { type: "text", label: "Space ID", default: "sp-217" } },
  run(ctx, { spaceId }) {
    if (!ctx.model.find(spaceId)) {
      ctx.report("Input", "Select a sealed space with vertical walls or open Showcase and use sp-217.");
      return;
    }
    ctx.report("Review wall vertices, air volume and obstruction IDs", thermal.roomMesh(ctx, {
      spaceId, maxCellM: 0.25, maxCells: 120000,
    }));
  },
});
