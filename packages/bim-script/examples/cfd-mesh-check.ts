// SPDX-License-Identifier: Apache-2.0
import { defineScript, thermal } from "@permitzip/bim-script";

// Synthetic example. Replace the inputs with the project data before relying on the report.
export default defineScript({
  kind: "layout",
  reads: {},
  parameters: {},
  run(ctx) {
    const base = { caseId: "reception", inletKgS: 1, outletKgS: 0.999, residuals: { p: 0.0001, U: 0.0002 } };
    ctx.report("Mesh screen", thermal.checkCfdMeshes({
      limits: { residual: 0.001, relativeImbalance: 0.01, speedDeltaMps: 0.02 },
      runs: [
        { ...base, runId: "coarse", cells: 8000, speedMps: { desk: 0.24 } },
        { ...base, runId: "fine", cells: 64000, speedMps: { desk: 0.31 } },
      ],
    }));
  },
});
