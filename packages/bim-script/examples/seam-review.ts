// SPDX-License-Identifier: Apache-2.0
/**
 * npm run example -- seam-review --showcase
 * The middle line in the A-103 wall detail is two matching partitions.
 * Review the shared seam before deciding whether the split is intentional.
 * No findings can also mean the geometry or build-up was unsupported.
 */
import { checks, defineScript } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    ctx.report("Continuous roof and wall surfaces", checks.clashReport(ctx, {
      onlyRules: ["architecture.continuous_surface_split"],
      detail: "full",
      includeLinked: false,
    }));
  },
});
