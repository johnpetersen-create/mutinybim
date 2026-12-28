// SPDX-License-Identifier: Apache-2.0
import { metricSetProblem, metricsPackage, type MetricSet, type MetricsPackage } from "@permitzip/bim-kernel";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { onCompleteWorking } from "./working";

/**
 * A metrics package for performance-based and integrated-delivery contracts
 * (#2298): the agreed metric set computed on the saved revision this script
 * opened, each value with its unit, source and state, and digests the parties
 * can compare. The same reads print on Showcase sheet G-997 and go into the
 * `metrics-json` export.
 */

export interface MetricsPackageSpec {
  /** The metric set: `{ id, label?, metrics: [{ id, read, label?, ...the read's options }] }`. */
  readonly set: MetricSet;
  /** The saved revision the parties agreed. Given: refused unless the script opened that revision. Omitted: the revision opened. */
  readonly revision?: number;
}

const OPTIONS = knownOptionKeys<MetricsPackageSpec>({ set: true, revision: true });

/** Checks a metric set before a read or an export, in the helper's words. */
export function checkedMetricSet(helper: string, set: unknown): MetricSet {
  if (set === undefined) throw new ScriptRunError(`${helper}: give the metric set as set: { id, metrics: [{ id, read, ... }] }.`);
  const problem = metricSetProblem(set);
  if (problem) throw new ScriptRunError(`${helper}: ${problem}.`);
  return set as MetricSet;
}

/** `documents.metricsPackage`: the metric set on the saved revision, with its digests. Needs the whole model and no staged edits. */
export function metricsPackageRead(ctx: ScriptContext, spec: MetricsPackageSpec): MetricsPackage {
  const helper = "documents.metricsPackage";
  if (spec === null || typeof spec !== "object") throw new ScriptRunError(`${helper}(ctx, { set, revision? }) takes the metric set as set.`);
  assertKnownOptions(spec, OPTIONS, helper);
  if (spec.revision !== undefined && (typeof spec.revision !== "number" || !Number.isInteger(spec.revision) || spec.revision < 0)) {
    throw new ScriptRunError(`${helper}: revision is a saved revision number, such as 44.`);
  }
  return onCompleteWorking(ctx, helper, (model, touched) => {
    const set = checkedMetricSet(helper, spec.set);
    if (touched.length) throw new ScriptRunError(`${helper} reads a saved revision: compute the package before this script stages any edit.`);
    if (spec.revision !== undefined && spec.revision !== model.revision) {
      throw new ScriptRunError(`${helper}: this script opened revision ${model.revision}, not ${spec.revision}. Run it on revision ${spec.revision} to compute that package.`);
    }
    return metricsPackage(model, set);
  }, `${helper} reads totals and counts across the whole model. Set reads: { all: true } and run the script again, so nothing reads as missing that the model holds.`);
}

export type { MetricDefinition, MetricReadId, MetricSet, MetricValue, MetricsPackage } from "@permitzip/bim-kernel";
