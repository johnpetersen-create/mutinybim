// SPDX-License-Identifier: Apache-2.0
/** One sheet as a DWG: a layout to plot, with its views at full size in model space. */
import { defineScript, documents } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: { zip: { type: "boolean", label: "Include pictures and PDF pages in a ZIP", default: false } },
  run(ctx, { zip }) {
    const saved = ctx.model.ofKind("sheet");
    const sheet = saved.find(s => s.number === (zip ? "G-075" : "P-501")) ?? saved[0];
    if (!sheet) {
      ctx.report("DWG sheet", "Save a sheet to try this example.");
      return;
    }
    documents.exportModel(ctx, { format: "dwg", scope: { sheet: sheet.id }, unit: "in", zip, fileName: sheet.number });
  },
});
