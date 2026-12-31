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
    // Synthetic data only. Save the object below as JSON for Add estimate → Load local price book.
    // Never paste private files into a script sent to an agent or a server.
    const sample = {
      "name": "Sample door", "currency": "USD", "effectiveDate": "2026-01-01",
      "rates": [{
        "typeId": "type-door-studio", "measure": "qto.count", "per": "ea",
        "unitRate": { "minor": 25000, "currency": "USD" },
        "provenance": { "ownedBy": { "party": "local" }, "source": "Sample", "date": "2026-01-01" }
      }]
    };
    const source = {
      id: "demo", party: { kind: "estimator", id: "local", label: sample.name },
      basis: "estimate", currency: sample.currency, effectiveDate: sample.effectiveDate,
      visibility: { kind: "party_only" as const }, rates: () => sample.rates,
    };
    const priced = cost.price(ctx, source.id, source.party.id, { sources: [source] });
    const estimate = cost.constructionEstimate(ctx, priced);
    ctx.report("Sample door D104 on Showcase A-103", estimate.summary);
    ctx.report("Private stage amounts and labor hours", estimate.stages);

    // A separate allowance scenario. Never add it to the takeoff price.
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
