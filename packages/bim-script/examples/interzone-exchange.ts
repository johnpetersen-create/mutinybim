// SPDX-License-Identifier: Apache-2.0
import { defineScript, thermal } from "@permitzip/bim-script";

// Illustrative loop only. Confirm both paths and the protected zone exports before review.
export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {
    firstSpace: { type: "text", label: "First space", default: "sp-214" },
    firstCase: { type: "text", label: "First thermal case", default: "example-a" },
    nextSpace: { type: "text", label: "Next space", default: "sp-217" },
    nextCase: { type: "text", label: "Next thermal case", default: "example-b" },
  },
  run(ctx, { firstSpace, firstCase, nextSpace, nextCase }) {
    ctx.report("Review the entire closed supply loop", thermal.planInterzoneExchange(ctx, {
      rooms: [{ spaceId: firstSpace, caseId: firstCase }, { spaceId: nextSpace, caseId: nextCase }],
      maxCellM: 0.75, start: 0, intervals: 1, substeps: 900,
    }));
  },
});
