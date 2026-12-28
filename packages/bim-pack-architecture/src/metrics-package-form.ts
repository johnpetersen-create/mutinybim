// SPDX-License-Identifier: Apache-2.0
import { formScheduleSupport, metricSetDigest, metricValues, metricValuesDigest, SITE_ID, type FormScheduleDef, type FormTemplate, type MetricSet, type MetricValue } from "@permitzip/bim-kernel";

/**
 * The starter metric set (#2298), drawn from the model each time the sheet
 * prints: the same reads `documents.metricsPackage` and the `metrics-json`
 * export use, so the sheet, the script and the file can't disagree. A metric
 * the model can't give says why; nothing is filled in. A firm's own set runs
 * through the script and the export.
 */
export const STARTER_METRIC_SET: MetricSet = {
  id: "starter-metrics",
  label: "Starter metrics",
  metrics: [
    { id: "slab_area", read: "quantity.total", label: "Slab plan area", kinds: ["slab"], measure: "qto.area" },
    { id: "rooms", read: "elements.count", label: "Rooms", kinds: ["room"] },
    { id: "open_questions", read: "questions.count", label: "Open questions", statuses: ["open"] },
    { id: "questions", read: "questions.count", label: "All questions" },
    { id: "site_eui", read: "analysis.value", label: "Site energy use intensity", subject: SITE_ID, analysis: "energy.annual", quantity: "site_eui" },
  ],
};

const template: FormTemplate = {
  name: "Metrics package", title: "Metrics package", header: { columns: 1, fields: [] },
  notes: [
    { mark: "1", text: "Each value is read from the model now. NOT AVAILABLE gives the reason; no value is filled in." },
    { mark: "2", text: "The values digest is sha512 over the set's digest and the values. The exported file adds the model id and revision." },
  ],
  body: { layout: "rows", columns: [
    { heading: "METRIC", value: "{metric}", widthMm: 44 },
    { heading: "READ", value: "{read}", widthMm: 26 },
    { heading: "VALUE", value: "{value}", widthMm: 30, align: "right" },
    { heading: "UNIT", value: "{unit}", widthMm: 12 },
    { heading: "SOURCE OR REASON", value: "{source}", widthMm: 96 },
  ] },
};

const valueText = (v: MetricValue) => (v.state === "computed" ? v.value.toLocaleString("en-US", { maximumFractionDigits: 3 }) : "NOT AVAILABLE");

export const METRICS_PACKAGE_FORM: FormScheduleDef = {
  kind: "architecture.metrics_package", label: template.name, template,
  readOnlyHint: "Edit the model, answer a question or save an analysis result to change a value.",
  evaluate(model, def) {
    let values: readonly MetricValue[];
    try {
      values = metricValues(model, STARTER_METRIC_SET);
    } catch (err) {
      return formScheduleSupport.empty(def, "METRICS PACKAGE", err instanceof Error ? err.message : String(err));
    }
    const rows = values.map((v) => {
      const cells: Readonly<Record<string, string>> = {
        metric: v.label, read: v.read, value: valueText(v), unit: v.state === "computed" ? v.unit : "",
        source: v.state === "computed" ? v.source : `${v.reason} (${v.source})`,
      };
      return { ids: [], value: (key: string) => cells[key] ?? "" };
    });
    const digest = metricValuesDigest(metricSetDigest(STARTER_METRIC_SET), values);
    const form = formScheduleSupport.listForm(model, def, rows);
    const computed = values.filter((v) => v.state === "computed").length;
    return {
      ...form,
      title: `${form.title} — ${STARTER_METRIC_SET.label}, ${computed} of ${values.length} computed`,
      footer: `Values digest ${digest.slice(0, 7 + 32)}… Export: documents.exportModel(ctx, { format: "metrics-json", metrics }).`,
    };
  },
};
