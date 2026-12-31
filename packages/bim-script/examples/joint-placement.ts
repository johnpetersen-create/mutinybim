// SPDX-License-Identifier: Apache-2.0
import { defineScript, thermal, type OptimizePlacementSpec } from "@permitzip/bim-script";

// Synthetic measurements. Survey sites and use matched project runs before reviewing any move.
export default defineScript({
  kind: "layout",
  reads: {},
  parameters: { planOnly: { type: "boolean", label: "Show required runs first", default: false } },
  run(ctx, { planOnly }) {
    const spec: OptimizePlacementSpec = {
      diffuserCount: 1, minSpacingMm: 1200, minSensorDistanceMm: 1800,
      maxSpeedMps: 0.25, toleranceK: 2, maxBiasK: 1,
      supplies: [
        { id: "east", xyzMm: [9200,3000,2700], blockers: [] },
        { id: "west", xyzMm: [6300,3000,2700], blockers: [] },
      ],
      thermostats: [
        { id: "entry", xyzMm: [5700,2500,1300], blockers: [] },
        { id: "partition", xyzMm: [8400,800,1300], blockers: [] },
      ],
      seatIds: ["desk"], cases: [{ id: "peak", targetC: 24, weight: 1 }],
      runs: planOnly ? [] : [
        { runId: "east-peak", caseId: "peak", supplyIds: ["east"],
          seats: [{ id: "desk", airC: 23, operativeC: 24.2, speedMps: 0.1 }],
          sensors: [{ id: "entry", airC: 23.9 }, { id: "partition", airC: 24.2 }] },
        { runId: "west-peak", caseId: "peak", supplyIds: ["west"],
          seats: [{ id: "desk", airC: 23, operativeC: 24.5, speedMps: 0.15 }],
          sensors: [{ id: "entry", airC: 23.1 }, { id: "partition", airC: 23.2 }] },
      ],
    };
    ctx.report("Review supply and thermostat options", thermal.optimizePlacement(spec));
  },
});
