// SPDX-License-Identifier: Apache-2.0
import { defineScript, thermal } from "@permitzip/bim-script";

// Synthetic example. Replace the inputs with the project data before relying on the report.
export default defineScript({
  kind: "layout",
  reads: {},
  parameters: {},
  run(ctx) {
    ctx.report("Reception thermostat, synthetic temperatures", thermal.rankThermostats({
      maxBiasK: 0.75,
      cases: [{ id: "summer", runId: "A", occupiedC: 24, weight: 2 }, { id: "winter", runId: "B", occupiedC: 21, weight: 1 }],
      sites: [
        { id: "partition", xyzMm: [5700, 2500, 1300], blockers: [], readingsC: { summer: 24.2, winter: 20.8 } },
        { id: "window", xyzMm: [9200, 180, 1300], blockers: ["Direct sun"], readingsC: { summer: 26, winter: 20 } },
      ],
    }));
  },
});
