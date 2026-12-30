// SPDX-License-Identifier: Apache-2.0
// Run npm run example -- showcase-snapshot --showcase to inspect the private walk.
import { defineScript, rendering } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Checked the private guest walk before preparing a release." },
  reads: { all: true },
  parameters: {},
  run(ctx) {
    const { revision, startViewId, records, shapes, omitted } = rendering.showcaseSnapshot(ctx);
    ctx.report("Private walk preview", { revision, startViewId, records, shapes, omitted });
  },
});
