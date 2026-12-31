// SPDX-License-Identifier: Apache-2.0
import {
  metricSectionsProblem,
  metricSetProblem,
  metricsPackage,
  metricsPackageSeriesIntact,
  type MetricSet,
  type MetricsPackage,
  type MetricsPackageSeries,
  type MetricsSectionRequest,
} from "../documents/metrics-package";
import { registerBuiltinExportTarget, ExportTargetError, type ExportTargetDef, type ExportTargetInput, type ExportTargetOutput } from "./target-point";

/** The bytes of a metrics package file: its JSON, two-space indented, one newline at the end. The digests inside are over its canonical form. */
export function metricsPackageJson(pkg: MetricsPackage): string {
  return `${JSON.stringify(pkg, null, 2)}\n`;
}

/** The bytes of a metrics milestone series file: its JSON, two-space indented, one newline at the end. The digests inside are over its canonical form. */
export function metricsPackageSeriesJson(series: MetricsPackageSeries): string {
  return `${JSON.stringify(series, null, 2)}\n`;
}

function fileNameOf(input: ExportTargetInput, set: MetricSet): string {
  const raw = input.fileName?.trim();
  if (raw) return raw.toLowerCase().endsWith(".json") ? raw : `${raw}.json`;
  const stem = set.id.replace(/[^A-Za-z0-9._-]+/g, "_").slice(0, 80) || "metrics";
  return `${stem}-r${input.model.revision}-metrics.json`;
}

function seriesFileNameOf(input: ExportTargetInput, series: MetricsPackageSeries): string {
  const raw = input.fileName?.trim();
  if (raw) return raw.toLowerCase().endsWith(".json") ? raw : `${raw}.json`;
  const stem = series.set.id.replace(/[^A-Za-z0-9._-]+/g, "_").slice(0, 80) || "metrics";
  const last = series.milestones[series.milestones.length - 1]?.revision ?? input.model.revision;
  return `${stem}-r${last}-metrics-series.json`;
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

/**
 * `metrics-series-json`: a metrics milestone series (#2298) as a JSON file.
 * Option `series` is an intact `MetricsPackageSeries` for this model.
 */
export const METRICS_SERIES_JSON_TARGET: ExportTargetDef = {
  id: "metrics-series-json",
  label: "Metrics milestone series (JSON)",
  extension: ".json",
  mediaType: "application/json",
  scopes: ["model"],
  write(input): ExportTargetOutput {
    const raw = input.options?.series;
    if (raw === undefined) {
      throw new ExportTargetError('A metrics milestone series export needs its series: documents.exportModel(ctx, { format: "metrics-series-json", series }). Nothing was written.');
    }
    const series = raw as MetricsPackageSeries;
    if (!metricsPackageSeriesIntact(series)) {
      throw new ExportTargetError("The metrics milestone series failed integrity checks (digest or deltas don't match). Nothing was written.");
    }
    if (series.modelId !== input.model.modelId) {
      throw new ExportTargetError(`The metrics milestone series belongs to model "${series.modelId}", not "${input.model.modelId}". Nothing was written.`);
    }
    const warnings: string[] = [];
    for (const m of series.milestones) {
      for (const v of m.package.values) {
        if (v.state === "not_available") warnings.push(`${m.label} / ${v.id}: ${v.reason}`);
      }
    }
    return {
      bytes: new TextEncoder().encode(metricsPackageSeriesJson(series)),
      fileName: seriesFileNameOf(input, series),
      summary: `Metric series ${series.set.id} across ${series.milestones.length} milestone${series.milestones.length === 1 ? "" : "s"} (${series.steps.length} step${series.steps.length === 1 ? "" : "s"}). Digest ${series.digest.slice(0, 23)}…`,
      warnings,
      counts: {
        milestones: series.milestones.length,
        steps: series.steps.length,
        metrics: series.set.metrics,
      },
    };
  },
};

registerBuiltinExportTarget(METRICS_SERIES_JSON_TARGET);
