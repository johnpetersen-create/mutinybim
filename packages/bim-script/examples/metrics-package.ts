// SPDX-License-Identifier: Apache-2.0
/**
 * A metrics package for a performance-based or integrated-delivery
 * contract: the metric set the parties agreed, computed on the saved
 * revision this script opened, each value with its unit, source and state,
 * and digests both parties can compare. On Showcase, sheet G-997 prints the
 * starter set live from the model.
 *
 * A metric set is data: each metric names a read of the model and that
 * read's options. A value the model can't give is not_available with the
 * reason, never filled in: here the site's energy use intensity has no saved
 * run. The same set on the same revision gives the same digest wherever it
 * runs; the JSON file is written from the saved model when the person
 * approves the export.
 *
 * Run it: paste it to an assistant connected to the MutinyBIM tool server
 * ("run this script"), or `npm run example -- metrics-package --showcase`.
 */
import { defineScript, documents, type MetricSet } from "@permitzip/bim-script";

const set: MetricSet = {
  id: "starter-metrics",
  label: "Starter metrics",
  metrics: [
    { id: "slab_area", read: "quantity.total", label: "Slab plan area", kinds: ["slab"], measure: "qto.area" },
    { id: "rooms", read: "elements.count", label: "Rooms", kinds: ["room"] },
    { id: "open_questions", read: "questions.count", label: "Open questions", statuses: ["open"] },
    { id: "questions", read: "questions.count", label: "All questions" },
    { id: "site_eui", read: "analysis.value", label: "Site energy use intensity", subject: "site", analysis: "energy.annual", quantity: "site_eui" },
  ],
};

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    const pkg = documents.metricsPackage(ctx, { set });
    ctx.report("Metrics package", {
      set: pkg.set.id,
      modelId: pkg.modelId,
      revision: pkg.revision,
      setDigest: pkg.set.digest,
      valuesDigest: pkg.valuesDigest,
      digest: pkg.digest,
    });
    ctx.report("Metric values", pkg.values.map((v) => (v.state === "computed"
      ? { metric: v.id, value: v.value, unit: v.unit, source: v.source }
      : { metric: v.id, notAvailable: v.reason, source: v.source })));
    documents.exportModel(ctx, { format: "metrics-json", metrics: set, fileName: "starter-metrics.json", label: "Metrics package (JSON)" });
  },
});
