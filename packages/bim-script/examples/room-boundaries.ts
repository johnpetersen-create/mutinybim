// SPDX-License-Identifier: Apache-2.0
import { defineScript, thermal } from "@permitzip/bim-script";

// Synthetic example. Replace the inputs with the project data before relying on the report.
export default defineScript({
  kind: "layout",
  reads: {},
  parameters: {},
  run(ctx) {
    const eso = [
      "7,1,S1,System Node Temperature [C] !TimeStep",
      "8,1,S1,System Node Mass Flow Rate [kg/s] !TimeStep",
      "9,1,W1,Surface Inside Face Temperature [C] !TimeStep",
      "End of Data Dictionary", "1,SUMMER,0,0,0,0", "2,1,7,21,0,15,0,15", "7,14", "8,0.3", "9,26", "End of Data",
    ].join("\n");
    ctx.report("One-way boundary transfer", thermal.mapRoomBoundaries({
      runId: "demo", eso, environment: "SUMMER", at: "07/21 14:15",
      supplies: [{ patch: "inlet", node: "S1", densityKgM3: 1.2 }], surfaces: [{ patch: "west", surface: "W1" }],
    }));
  },
});
