// SPDX-License-Identifier: Apache-2.0
import { defineScript, thermal } from "@permitzip/bim-script";

// Synthetic example. Replace the inputs with the project data before relying on the report.
export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    if (!ctx.model.find("m404-s-101")) {
      ctx.report("Input", "Select a supply diffuser with a documented profile or use Showcase M-404.");
      return;
    }
    ctx.report("Illustrative local jets only", thermal.diffuserJets(ctx, {
      elementId: "m404-s-101", connectorId: "neck", typeId: "builtin:supply-diffuser-24@1",
      manufacturer: "Synthetic", product: "Two-way example", source: "Fictitious teaching table A",
      minM3s: 0.1, maxM3s: 0.4,
      jets: [
        { fraction: 0.5, effectiveAreaM2: 0.05, localDirection: [1,0,0] },
        { fraction: 0.5, effectiveAreaM2: 0.05, localDirection: [-1,0,0] },
      ],
    }));
  },
});
