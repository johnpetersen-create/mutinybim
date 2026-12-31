// SPDX-License-Identifier: Apache-2.0
/**
 * A metrics package for a performance-based or integrated-delivery
 * contract (#2298): the metric set the parties agreed, computed on the saved
 * revision this script opened, each value with its unit, source and state,
 * and digests both parties can compare. On Showcase, sheet G-997 prints the
 * starter set live from the model.
 *
 * A metric set is data: each metric names a read of the model and that
 * read's options. Built-in reads cover quantities, element counts, questions
 * and saved analysis results; add-on reads contributed through
 * `METRIC_READ_POINT` add EN 15978 A1-A3 embodied carbon (`carbon.embodied`),
 * measured energy performance (`mech.measured_energy`, #2297), and design
 * value decision deltas (`mech.design_value`, #2296).
 *
 * A value the model can't give is `not_available` with the reason, never
 * filled in: here the site's saved analysis EUI, strict whole-model carbon
 * coverage without missing factors, and stored measured-energy records read
 * `not_available` honestly, while scoped embodied carbon and synthetic
 * 12-month measured energy compute deterministically. The same set on the
 * same revision gives the same sha512 digest wherever it runs; the JSON file
 * is written from the saved model when the person approves the export.
 *
 * Run it: paste it to an assistant connected to the MutinyBIM tool server
 * ("run this script"), or `npm run example -- metrics-package --showcase`.
 */
import { defineScript, documents, type MetricSet } from "@permitzip/bim-script";

const months = (values: readonly number[]) =>
  Object.fromEntries(values.map((v, i) => [`2026-${String(i + 1).padStart(2, "0")}`, v]));

/** Illustrative caller-supplied A1-A3 embodied carbon factors (never stored in the model). */
const carbonSource = {
  id: "example-a1a3-2026",
  name: "Illustrative EN 15978 A1-A3 Factors (synthetic)",
  version: "2026.1",
  illustrative: true,
  factors: [
    { id: "f-concrete-slab", materialId: "architecture.concrete_slab", declaredUnit: "m3", kgCo2ePerUnit: 310, source: "Illustrative EPD", sourceVersion: "2026.1" },
    { id: "f-concrete", materialId: "architecture.concrete", declaredUnit: "m3", kgCo2ePerUnit: 310, source: "Illustrative EPD", sourceVersion: "2026.1" },
    { id: "f-gypsum", materialId: "architecture.gypsum_partition", declaredUnit: "m2", kgCo2ePerUnit: 3.4, source: "Illustrative EPD", sourceVersion: "2026.1" },
    { id: "f-stucco", materialId: "architecture.stucco_white", declaredUnit: "m2", kgCo2ePerUnit: 6.2, source: "Illustrative EPD", sourceVersion: "2026.1" },
  ],
};

/** Synthetic 12-month building utility readings for demonstration. */
const syntheticMeasured = [
  {
    meter: "EM-1 (synthetic)",
    fuel: "electricity",
    unit: "kWh",
    source: "utility-export-2026.csv (synthetic)",
    months: months([3120, 3050, 3610, 4390, 5820, 7350, 7890, 8010, 6020, 4400, 3330, 3150]),
  },
  {
    meter: "GM-1 (synthetic)",
    fuel: "natural_gas",
    unit: "therm",
    source: "gas-bills-2026.pdf (synthetic)",
    months: months([410, 350, 268, 131, 52, 12, 11, 10, 31, 128, 262, 438]),
  },
];

/** Synthetic caller-supplied degree days for opt-in weather normalization. */
const syntheticWeather = {
  baseTemp: { value: 65, unit: "degF_day" },
  source: "NOAA JFK synthetic 2026 vs TMY3",
  target: "predicted_weather",
  predictedHdd: [1010, 880, 720, 410, 145, 18, 0, 0, 42, 285, 555, 895],
  actualHdd: [1100, 930, 760, 430, 155, 20, 0, 0, 45, 305, 590, 960],
  predictedCdd: [0, 0, 0, 10, 68, 225, 380, 345, 155, 18, 0, 0],
  actualCdd: [0, 0, 0, 12, 74, 248, 420, 375, 168, 20, 0, 0],
  fuels: {
    electricity: { mode: "cooling", baseloadFraction: 0.65, coolingFraction: 0.35 },
    natural_gas: { mode: "heating", baseloadFraction: 0.15, heatingFraction: 0.85 },
  },
};

const set: MetricSet = {
  id: "starter-metrics",
  label: "Starter metrics",
  metrics: [
    { id: "slab_area", read: "quantity.total", label: "Slab plan area", kinds: ["slab"], measure: "qto.area" },
    { id: "rooms", read: "elements.count", label: "Rooms", kinds: ["room"] },
    { id: "open_questions", read: "questions.count", label: "Open questions", statuses: ["open"] },
    { id: "questions", read: "questions.count", label: "All questions" },
    { id: "site_eui", read: "analysis.value", label: "Site energy use intensity", subject: "site", analysis: "energy.annual", quantity: "site_eui" },
    { id: "embodied_carbon_strict", read: "carbon.embodied", label: "Embodied carbon A1-A3 (strict whole model)", options: { metric: "total_kgco2e", source: carbonSource } },
    { id: "embodied_carbon_partial", read: "carbon.embodied", label: "Embodied carbon A1-A3 (factored materials)", options: { metric: "total_kgco2e", source: carbonSource, allowPartial: true } },
    { id: "measured_site_eui", read: "mech.measured_energy", label: "Measured site EUI (synthetic 2026)", options: { metric: "site_eui_kwh_per_m2", predicted: "model_estimate", measured: syntheticMeasured } },
    { id: "measured_gap_pct", read: "mech.measured_energy", label: "Measured vs predicted energy gap", options: { metric: "gap_pct", predicted: "model_estimate", measured: syntheticMeasured } },
    { id: "weather_norm_eui", read: "mech.measured_energy", label: "Weather-normalized measured EUI", options: { metric: "weather_normalized_eui_kwh_per_m2", predicted: "model_estimate", measured: syntheticMeasured, weatherNormalization: syntheticWeather } },
    { id: "stored_measured_kwh", read: "mech.measured_energy", label: "Stored measured energy records", options: { metric: "total_kwh" } },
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
