// SPDX-License-Identifier: Apache-2.0
import { defineScript, thermal } from "@permitzip/bim-script";

// Append the returned fragment to the active copy's editor address.
// Check the selected room on shared air loops. Review mesh and time sensitivity before release.
// Only a human operator in the editor can approve a run and publish a field.
export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {
    spaceId: { type: "text", label: "Space ID", default: "sp-217" },
    start: { type: "number", label: "First minute of the day (zero based)", default: 0 },
    intervals: { type: "number", label: "Consecutive minutes, 1–48", default: 2 },
    withTurbulence: { type: "boolean", label: "Model turbulent airflow", default: false },
    withHumidity: { type: "boolean", label: "Measure zone humidity and dew point", default: false },
    withSolar: { type: "boolean", label: "Include solar gains and closed glazing", default: false },
  },
  run(ctx, { spaceId, start, intervals, withTurbulence, withHumidity, withSolar }) {
    ctx.report("Review the room study in Thermal and Loads", thermal.proposeRoomStudy(ctx, {
      spaceId, start, intervals, withTurbulence, withHumidity, withSolar,
    }));
  },
});
