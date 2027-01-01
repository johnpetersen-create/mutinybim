// SPDX-License-Identifier: Apache-2.0
// Run these arguments separately on the connected account. Compare the actual
// source first, then use its returned revisions and IDs for a branch preview.
// A shared source with edit access returns a report with canStage false.
// Only use bim_apply_output when the preview offers apply_with and the person approves.
import { branches, defineScript } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: {},
  parameters: {},
  run(ctx) {
    const source = "survey-example";
    const destination = "design-example";
    ctx.report("Compare hosted Main revisions", branches.reconcileModel(ctx, destination, { source }));
    // Only for handoff.action === "useSnapshot". Substitute handoff.snapshot
    // and keep the original comparison pins and decisions. Inspect before naming.
    ctx.report("Preview the retained snapshot", branches.reconcileModel(ctx, destination, {
      source, revision: 7, destination: 12, snapshot: "my-retained-copy", includeDependencies: true,
      choices: [{ id: "screen", action: "adopt" }],
    }));
    ctx.report("List tracked sources", branches.reconciliationUpdates(ctx, destination));
    ctx.report("Preview a private review marker", branches.reconcileModel(ctx, destination, {
      source, revision: 7, destination: 12, markReviewed: true,
    }));
    ctx.report("Preview stopping personal tracking", branches.reconcileModel(ctx, destination, {
      source, destination: 12, unlink: true,
    }));
    ctx.report("Review conflicts first", branches.reconcileModel(ctx, destination, {
      source, revision: 7, destination: 12, focus: "conflicts", offset: 0, limit: 10,
    }));
    ctx.report("Example review branch request", branches.reconcileModel(ctx, destination, {
      source, revision: 7, destination: 12, name: "Survey review", includeDependencies: true,
      choices: [
        { id: "datum", action: "keep", target: "level-1" },
        { id: "screen", action: "adopt" },
        { id: "post", action: "adopt", target: null },
        { id: "routing", action: "defer" },
      ],
    }));
  },
});
