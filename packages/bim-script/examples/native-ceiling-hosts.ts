// SPDX-License-Identifier: Apache-2.0
/** Compare the four supply diffusers on Showcase M-101 with the ceilings on A-104. */
import { checks, defineScript } from "@permitzip/bim-script";

export default defineScript({
  kind: "report", reads: { all: true }, parameters: {},
  run(ctx) {
    const ids = ["sd-1", "sd-2", "sd-3", "sd-4"];
    if (!ctx.model.find("clg-l1-studio") || !ids.every(id => ctx.model.find(id))) {
      ctx.report("Open Showcase", "Use the Level 1 diffusers on M-101 and the ceiling plan on A-104.");
      return;
    }
    // The studio cloud covers the first two diffusers. A room height alone cannot host the other two.
    const report = checks.clashReport(ctx, {
      onlyRules: ["no-host"], scope: "all", ids, involving: true, includeLinked: false, detail: "full",
    });
    ctx.report("M-101 diffusers without a modeled ceiling", report);
  },
});
