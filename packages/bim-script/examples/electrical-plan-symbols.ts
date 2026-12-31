// SPDX-License-Identifier: Apache-2.0
// Compare the source PDF's legend, schedules and plan with the rendered sheet.
// Compare wall GFCI-M1 and floor box FB-1 on Showcase E-101. A square
// around a wall outlet may mean a floor box in the source legend.
// This report cannot see the reference or decide which symbol a project requires.
import { checks, defineScript } from "@permitzip/bim-script";

export default defineScript({
  kind: "report",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    const review = checks.clashReport(ctx, { scope: "all", onlyRules: ["electrical-plan-symbol-review", "wall-receptacle-host", "wall-control-host"], maxFindings: 20 });
    ctx.report("Electrical symbols and wall device hosts", {
      total: review.total, findings: review.findings, notChecked: review.not_checked, warning: review.warning,
    });
  },
});
