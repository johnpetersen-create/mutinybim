// SPDX-License-Identifier: Apache-2.0
// Run these arguments separately on the connected account. Compare the actual
// source first, then use its returned revisions and IDs for a branch preview.
// Apply only the approved preview's apply_with.args with bim_apply_output.
import { branches, defineScript } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: {},
  parameters: {},
  run(ctx) {
    const source = "survey-example";
    const destination = "design-example";
    ctx.report("Compare hosted Main revisions", branches.reconcileModel(ctx, destination, { source }));
    ctx.report("Example review branch request", branches.reconcileModel(ctx, destination, {
      source, revision: 7, destination: 12, name: "Survey review",
      choices: [
        { id: "datum", action: "keep", target: "level-1" },
        { id: "screen", action: "adopt" },
        { id: "post", action: "adopt", target: null },
        { id: "routing", action: "defer" },
      ],
    }));
  },
});
