// SPDX-License-Identifier: Apache-2.0
// Run against the disposable Showcase. Replace these rows with the schedules being checked.
import { checks, defineScript } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    const cold = "domestic_cold_water";
    // The mechanical wall cap also carries the mark WC-1.
    const report = checks.partInventory(ctx, {
      category: "plumbing_fixture",
      by: "mark",
      rows: [
        { key: "L-1", quantity: 1, services: [cold, "domestic_hot_water", "sanitary"] },
        { key: "WC-1", quantity: 1, services: [cold, "sanitary"] },
        // A hypothetical water-only outlet, absent from the Showcase.
        { key: "DEMO-HOSE", quantity: 1, services: [cold] },
      ],
    });
    ctx.report("Scheduled parts and ports", report);
  },
});
