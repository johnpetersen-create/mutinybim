// SPDX-License-Identifier: Apache-2.0
// Compare the source PDF's legend, schedules and plan with the rendered sheet.
// This report cannot see the reference or decide which symbol a project requires.
import { checks, defineScript } from "@permitzip/bim-script";

export default defineScript({
  kind: "report",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    const review = checks.clashReport(ctx, { scope: "all", onlyRules: ["electrical-plan-symbol-review"], maxFindings: 20 });
    ctx.report("Electrical symbols for visual review", {
      total: review.total, findings: review.findings, notChecked: review.not_checked, warning: review.warning,
    });
  },
});
