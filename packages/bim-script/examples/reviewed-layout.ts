// SPDX-License-Identifier: Apache-2.0
import { defineScript, documents } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { kinds: ["space", "part_type"] },
  parameters: { record: { type: "boolean", label: "Record on the sample model", default: false } },
  run(ctx, values) {
    const draft = documents.reviewedLayout({
      spaceId: "sp-105", label: "Print room quads", source: "E-101 • review B",
      typeIds: ["builtin:quad-receptacle@1"], count: 1, decidedBy: "Sample coordinator",
      targets: [{ use: "Plotter", x: 14400, y: 7468, toleranceMm: 250, wallId: "w-l1-print-w" }],
    });
    ctx.report("Review before design", draft);
    if (values.record) ctx.decisions.record(draft);
  },
});
