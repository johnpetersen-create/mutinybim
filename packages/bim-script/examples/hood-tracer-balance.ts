// SPDX-License-Identifier: Apache-2.0
import { defineScript, thermal } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: {},
  parameters: {},
  run(ctx) {
    // Illustrative integrated tracer measurements. Never substitute net kitchen heat from the room load table.
    const run = { hoodId: "H-1", applianceId: "F-1", interval: "Cooking peak", durationS: 60,
      source: "Synthetic hood trial", emittedG: 100, capturedG: 80, initialG: 0, finalG: 8, toleranceG: 1 };
    ctx.report("Measured escape", thermal.hoodTracerBalance({ ...run, basis: "gross_tracer", escapedG: 12 }));
    ctx.report("Unaccounted spill requires review", thermal.hoodTracerBalance({ ...run, basis: "gross_tracer", escapedG: 0 }));
  },
});
