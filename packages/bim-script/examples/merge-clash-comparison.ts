// SPDX-License-Identifier: Apache-2.0
import { checks, defineScript } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { all: true, linked: true },
  parameters: {},
  run(ctx) {
    // Model the single incoming addition from G-711 without saving it.
    const unit = ctx.model.find("dc-crah-1");
    if (!unit) {
      ctx.report("G-711 hard clashes", "Open the Showcase model to compare the incoming unit with CRAH-1.");
      return;
    }
    const id = ctx.id("review-crah") as typeof unit.id;
    const report = checks.mergeBranches(ctx, {
      base: {}, theirs: { [id]: { ...unit, id } }, changedOnTheirs: [id], changedOnOurs: [], compareClashes: "writes",
    });
    if (report.clashComparisonWarning) ctx.report("Check coverage", report.clashComparisonWarning);
    const delta = report.clashComparison;
    if (delta) ctx.report("G-711 hard clashes involving the incoming unit", {
      introduced: delta.native.introduced.map(f => f.elementIds),
      inherited: delta.native.inherited.length, resolved: delta.native.resolved.length,
      linked: delta.linked?.introduced.length ?? "Linked clashes were not compared",
      unreadLinks: delta.linkedUnread, unloadedModelIds: delta.unloadedModelIds,
    });
  },
});
