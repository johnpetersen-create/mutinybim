// SPDX-License-Identifier: Apache-2.0
import { metricSectionsProblem, metricSetProblem, metricsPackage, type MetricSet, type MetricsPackage, type MetricsSectionRequest } from "../documents/metrics-package";
import { registerBuiltinExportTarget, ExportTargetError, type ExportTargetDef, type ExportTargetInput, type ExportTargetOutput } from "./target-point";

/** The bytes of a metrics package file: its JSON, two-space indented, one newline at the end. The digests inside are over its canonical form. */
export function metricsPackageJson(pkg: MetricsPackage): string {
  return `${JSON.stringify(pkg, null, 2)}\n`;
}

function fileNameOf(input: ExportTargetInput, set: MetricSet): string {
  const raw = input.fileName?.trim();
  if (raw) return raw.toLowerCase().endsWith(".json") ? raw : `${raw}.json`;
  const stem = set.id.replace(/[^A-Za-z0-9._-]+/g, "_").slice(0, 80) || "metrics";
  return `${stem}-r${input.model.revision}-metrics.json`;
}

/**
 * `metrics-json`: a metrics package (#2298) as a JSON file. Option `metrics`
 * is the metric set (`MetricSet`); optional `sections` attaches registered
 * structured sections (such as the design value ledger, #2296). The writer
 * computes both on the saved revision the host exports, so the file's digest
 * is what any party computing the same set on that revision gets.
 */
export const METRICS_JSON_TARGET: ExportTargetDef = {
  id: "metrics-json",
  label: "Metrics package (JSON)",
  extension: ".json",
  mediaType: "application/json",
  scopes: ["model"],
  write(input): ExportTargetOutput {
    const set = input.options?.metrics;
    if (set === undefined) throw new ExportTargetError("A metrics package needs its metric set: documents.exportModel(ctx, { format: \"metrics-json\", metrics: { id, metrics } }). Nothing was written.");
    const problem = metricSetProblem(set);
    if (problem) throw new ExportTargetError(`${problem}. Nothing was written.`);
    const rawSections = input.options?.sections;
    const secProblem = metricSectionsProblem(rawSections);
    if (secProblem) throw new ExportTargetError(`${secProblem}. Nothing was written.`);
    const sections = rawSections as readonly MetricsSectionRequest[] | undefined;
    const pkg = metricsPackage(input.model, set as MetricSet, sections ? { sections } : undefined);
    const computed = pkg.values.filter((v) => v.state === "computed").length;
    const missing = pkg.values.length - computed;
    const sectionCount = pkg.sections?.length ?? 0;
    const sectionText = sectionCount > 0 ? `, ${sectionCount} section${sectionCount === 1 ? "" : "s"}` : "";
    return {
      bytes: new TextEncoder().encode(metricsPackageJson(pkg)),
      fileName: fileNameOf(input, set as MetricSet),
      summary: `Metric set ${pkg.set.id} on revision ${pkg.revision}: ${computed} of ${pkg.values.length} metrics computed, ${missing} not available${sectionText}. Digest ${pkg.digest.slice(0, 23)}…`,
      warnings: pkg.values.flatMap((v) => (v.state === "not_available" ? [`${v.id}: ${v.reason}`] : [])),
      counts: { metrics: pkg.values.length, computed, not_available: missing, ...(sectionCount > 0 ? { sections: sectionCount } : {}) },
    };
  },
};

registerBuiltinExportTarget(METRICS_JSON_TARGET);
