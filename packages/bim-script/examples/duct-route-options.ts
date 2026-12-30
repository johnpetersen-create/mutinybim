// SPDX-License-Identifier: Apache-2.0
import { defineScript, mechanical, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "route",
  reads: { all: true, linked: true },
  parameters: {
    elementId: { type: "text", label: "Duct segment ID", default: "s627-square-s1", maxLength: 200 },
  },
  run(ctx, values) {
    if (!ctx.model.find(values.elementId)) {
      ctx.report("Missing input", "Set the duct segment ID to an element in this model or run the example on Showcase.");
      return;
    }
    // S-627. These are example rates in dollars and a trial flow, not project defaults.
    const result = mechanical.compareDuctRoutes(ctx, {
      search: { run: values.elementId, clearance: units.in(1) },
      cfm: 60, equivalentLengthPerBend: units.ft(10),
      costs: { perFt: 22, perBend: 65, perHole: 30 }, rankBy: "cost",
    });
    ctx.report("Supply detours at 60 CFM", {
      status: result.search.status, reason: result.search.message, limits: result.limits,
      options: result.options.map((o) => ({ geometryRank: o.route.rank, feet: o.lengthFt, bends: o.route.bends,
        dollars: o.estimatedCost, lossInWc: o.estimatedLossInWc })),
      rejected: result.search.rejected.map((r) => r.reasons), notChecked: result.search.notChecked,
    });
  },
});
