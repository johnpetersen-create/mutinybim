// SPDX-License-Identifier: Apache-2.0
import { defineScript, thermal } from "@permitzip/bim-script";

// Synthetic example. Replace the inputs with the project data before relying on the report.
export default defineScript({
  kind: "layout",
  reads: {},
  parameters: {},
  run(ctx) {
    ctx.report("Tracer comparison", thermal.rankReturnSites({
      caseIds: ["summer"], maxImbalanceFraction: 0.01, minimumEffectiveness: 0.8,
      sites: [{ id: "north", xyzMm: [2000, 4500, 2600], blockers: [], cases: {
        summer: { runId: "north-1", supplyM3s: 0.25, supplyPpm: 400, occupiedPpm: 800, outlets: [{ flowM3s: 0.25, ppm: 900 }] },
      } }],
    }));
  },
});
