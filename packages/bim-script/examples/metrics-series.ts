// SPDX-License-Identifier: Apache-2.0
/**
 * Performance metrics milestone series across saved versions (#2298).
 *
 * Save versions in the Versions panel (for example "Issue 1" and "Issue 2").
 * This script declares `reads.metricsSeries` with the agreed metric set and
 * the ordered milestones: the host resolves each saved version on the model
 * server, evaluates the metric set at every milestone, computes consecutive
 * deltas (never filling gaps or treating unavailable values as zero), and
 * returns a canonical sha512 digest. Export the verified JSON series with
 * `documents.exportModel(ctx, { format: "metrics-series-json", series })`.
 *
 * On a model server without saved versions (or before both milestones are
 * saved), the script reports why in plain words.
 *
 * Run it: `npm run example -- metrics-series --showcase`
 */
import { defineScript, documents } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: {
    metricsSeries: {
      set: {
        id: "starter-metrics",
        label: "Starter metrics",
        metrics: [
          { id: "slab_area", read: "quantity.total", label: "Slab plan area", kinds: ["slab"], measure: "qto.area" },
          { id: "rooms", read: "elements.count", label: "Rooms", kinds: ["room"] },
          { id: "open_questions", read: "questions.count", label: "Open questions", statuses: ["open"] },
          { id: "questions", read: "questions.count", label: "All questions" },
          { id: "site_eui", read: "analysis.value", label: "Site energy use intensity", subject: "site", analysis: "energy.annual", quantity: "site_eui" },
        ],
      },
      milestones: ["Issue 1", "Issue 2"],
    },
  },
  parameters: {},
  run(ctx) {
    let series;
    try {
      series = documents.metricsSeries(ctx);
    } catch (err) {
      ctx.report("Metrics series", { evaluated: false, reason: err instanceof Error ? err.message : String(err) });
      return;
    }
    ctx.report("Metrics series", {
      evaluated: true,
      set: series.set.id,
      modelId: series.modelId,
      digest: series.digest,
      milestones: series.milestones.map((m) => ({ label: m.label, revision: m.revision, digest: m.package.digest })),
      steps: series.steps.map((s) => ({
        from: `${s.fromLabel} (Rev ${s.fromRevision})`,
        to: `${s.toLabel} (Rev ${s.toRevision})`,
        deltas: s.deltas.map((d) =>
          d.state === "computed"
            ? { metric: d.id, from: d.from, to: d.to, delta: d.delta, percentChange: d.percentChange, unit: d.unit }
            : { metric: d.id, notAvailable: d.reason },
        ),
      })),
    });
    documents.exportModel(ctx, { format: "metrics-series-json", series, fileName: "starter-metrics-series.json", label: "Metrics milestone series (JSON)" });
  },
});
