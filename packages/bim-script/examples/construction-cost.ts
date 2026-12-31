// SPDX-License-Identifier: Apache-2.0
// Supply private labor and material allowances in cents per square metre.
import { cost, defineScript, documents } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {
    labor: { type: "number", label: "Labor in cents per m²", default: 0, min: 0 },
    material: { type: "number", label: "Materials in cents per m²", default: 0, min: 0 },
  },
  run(ctx, { labor, material }) {
    const { grossArea, notMeasured } = documents.designMetrics(ctx);
    const area = grossArea.total.value;
    if (!area || notMeasured.count || !(labor + material)) {
      ctx.report("Check scope and enter rates before pricing", { area, unmeasured: notMeasured.count });
      return;
    }
    ctx.report("Preliminary allowances", cost.constructionAllowances("USD", area, [
      { name: "Included work", labor, material, other: 0, unsplit: 0 },
    ]));
  },
});
