// SPDX-License-Identifier: Apache-2.0
// Run on a model that pins @permitzip/bim-pack-fire-sprinkler (MUTINYBIM_OPT_IN_ADDONS=@permitzip/bim-pack-fire-sprinkler).
// Reads the NFPA 13 space hazard summary, sprinkler head schedule, connected pipe network summary,
// and spacing/wall-distance/coverage diagnostics without modifying the model.
import { defineScript } from "@permitzip/bim-script";

export default defineScript({
  kind: "report",
  reads: { levels: true, kinds: ["room", "space", "part", "part_type", "mep_system", "run_segment", "run_fitting"] },
  parameters: {},
  run(ctx) {
    ctx.report("Fire sprinkler hazard summary", ctx.read("fire_sprinkler.hazard_summary", {}));
    ctx.report("Fire sprinkler head schedule", ctx.read("fire_sprinkler.head_schedule", {}));
    ctx.report("Fire sprinkler pipe network", ctx.read("fire_sprinkler.network_summary", {}));
    ctx.report("Fire sprinkler coverage report", ctx.read("fire_sprinkler.coverage_report", {}));
  },
});
