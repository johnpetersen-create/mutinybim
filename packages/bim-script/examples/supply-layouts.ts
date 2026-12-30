// SPDX-License-Identifier: Apache-2.0
import { defineScript, thermal } from "@permitzip/bim-script";

// Synthetic example. Replace the inputs with the project data before relying on the report.
export default defineScript({
  kind: "layout",
  reads: {},
  parameters: {},
  run(ctx) {
    ctx.report("Supply options", thermal.rankSupplyLayouts({
      maxSpeedMps: 0.25, toleranceK: 2, probes: [{ id: "desk", caseId: "peak", targetC: 24 }],
      layouts: [
        { id: "base", blockers: [], diffusers: [{ id: "S1", xyzMm: [2100,3000,2700] }],
          observations: { desk: { runId: "base-hot", speedMps: 0.31, operativeC: 24 } } },
        { id: "east", blockers: [], diffusers: [{ id: "S1", xyzMm: [3600,3000,2700] }],
          observations: { desk: { runId: "east-hot", speedMps: 0.15, operativeC: 24.5 } } },
      ],
    }));
  },
});
