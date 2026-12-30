// SPDX-License-Identifier: Apache-2.0
import { defineScript, thermal } from "@permitzip/bim-script";

// Synthetic example. Replace the inputs with the project data before relying on the report.
export default defineScript({
  kind: "layout",
  reads: {},
  parameters: {},
  run(ctx) {
    ctx.report("Combined sensor coverage", thermal.planSensorCoverage({
      maxPpmError: 50, maxRhPointError: 3, runIds: ["lunch","evening"],
      targets: [{ id: "desk", samples: [[850,48],[600,42]] }, { id: "table", samples: [[910,50],[620,44]] }],
      sites: [{ id: "column", xyzMm: [2500,3100,1300], blockers: [], samples: [[880,49],[610,43]] }],
    }));
  },
});
