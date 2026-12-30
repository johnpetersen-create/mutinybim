// SPDX-License-Identifier: Apache-2.0
// Run with npm run example -- energy-performance. Existing spaces need no edits.
import { building, defineScript, thermal, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  notes: { publicNote: "Report annual energy performance. Add a sample office only on an empty plan." },
  run(ctx) {
    if (!ctx.model.ofKind("space").length) {
      const level = ctx.model.levels()[0]?.id ?? building.level(ctx, { name: "Level 1", elevation: units.ft(0) });
      building.space(ctx, { level, number: "101", name: "Sample office",
        outline: [[0, 0], [30, 0], [30, 20], [0, 20]].map(([x = 0, y = 0]) => ({ x: units.ft(x), y: units.ft(y) })),
      });
    }
    const report = thermal.energyPerformance(ctx);
    ctx.report("Energy performance", report);
    ctx.label(Math.round(report.totalSiteKwh) + " kWh per year");
  },
});
