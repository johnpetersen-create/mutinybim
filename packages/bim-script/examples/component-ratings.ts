// SPDX-License-Identifier: Apache-2.0
import { defineScript, documents, type ComponentCatalog } from "@permitzip/bim-script";

const source = { id: "synthetic-datasheet", revision: "01", digest: "sha256:" + "1".repeat(64), sourceLine: "Example!6" };
const conditions = { mode: "heating", ambient: { value: 7, unit: "degC" }, inletTemperature: null, pressure: null,
  installation: { environment: "exterior", orientation: "horizontal", mounting: "freestanding" } } as const;
const catalog: ComponentCatalog = { format: "mutiny-component-catalog/v1", id: "synthetic-catalog", revision: "01", variants: [
  { id: "small-variant", componentId: "example-source", modelVariant: "small", family: "heat_provider", ratings: [
    { id: "small-tested-output", source, metric: "heating_output", basis: "test", conditions,
      range: { unit: "kW", minimum: 8, typical: 9, maximum: 10 }, uncertainty: { value: 250, unit: "W" },
      testedExtent: { ambient: { lower: { value: -7, unit: "degC" }, upper: { value: 12, unit: "degC" } } } },
    { id: "small-nameplate", source: { ...source, sourceLine: "Example!7" }, metric: "real_power_input", basis: "nameplate", conditions,
      range: { unit: "kW", minimum: null, typical: 4, maximum: null } },
  ] },
] };

export default defineScript({
  kind: "layout",
  reads: {},
  parameters: {},
  run(ctx) {
    const result = documents.reviewComponentRatings({ catalog, digest: documents.componentCatalogDigest(catalog) }, {
      variantId: "small-variant", purpose: "design_comparison", conditions, metrics: ["heating_output", "real_power_input"],
    });
    ctx.report("Component measured conditions", result);
    const colder = documents.reviewComponentRatings({ catalog, digest: documents.componentCatalogDigest(catalog) }, {
      variantId: "small-variant", purpose: "design_comparison",
      conditions: { ...conditions, ambient: { value: -20, unit: "degC" } }, metrics: ["heating_output"],
    });
    ctx.report("Outside the tested extent", colder);
  },
});
