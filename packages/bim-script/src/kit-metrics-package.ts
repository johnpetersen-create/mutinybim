// SPDX-License-Identifier: Apache-2.0
import {
  metricSectionsProblem,
  metricSetProblem,
  metricsPackage,
  type MaintenanceCostSource,
  type MetricSet,
  type MetricsPackage,
  type MetricsSectionRequest,
} from "@permitzip/bim-kernel";
import {
  DESIGN_VALUE_METRICS_SECTION_ID,
  type CompareScenariosOptions,
  type DesignValueCarbonInput,
  type DesignValueDecisionInput,
  type DesignValueEnergyPrice,
} from "@permitzip/bim-pack-thermal";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { onCompleteWorking } from "./working";

/**
 * A metrics package for performance-based and integrated-delivery contracts
 * (#2298 / #2296): the agreed metric set (plus optional attached sections such
 * as a design value ledger) computed on the saved revision this script opened,
 * each value with its unit, source and state, and digests the parties can
 * compare. The same reads print on Showcase sheet G-997 and go into the
 * `metrics-json` export.
 */

/** Design value ledger options attached to a metrics package (`mech.design_value_ledger` section). */
export interface DesignValueMetricsExportSpec {
  readonly decisions: readonly DesignValueDecisionInput[];
  readonly carbon?: DesignValueCarbonInput;
  /** Energy prices: requires `showAmounts: true` to opt in to embedding amounts in a shared package. */
  readonly energyPrice?: DesignValueEnergyPrice;
  /** Maintenance rates: requires `showAmounts: true` to opt in to embedding rates in a shared package. */
  readonly maintenance?: MaintenanceCostSource;
  readonly energy?: CompareScenariosOptions;
  /** Opt in to embedding `energyPrice` and/or `maintenance` amounts in the package. Default false. */
  readonly showAmounts?: boolean;
}

export interface MetricsPackageSpec {
  /** The metric set: `{ id, label?, metrics: [{ id, read, label?, ...the read's options }] }`. */
  readonly set: MetricSet;
  /** The saved revision the parties agreed. Given: refused unless the script opened that revision. Omitted: the revision opened. */
  readonly revision?: number;
  /** Optional design value ledger to attach as a digested `mech.design_value_ledger` section (#2296). */
  readonly designValue?: DesignValueMetricsExportSpec;
  /** Optional registered `METRICS_SECTION_POINT` sections to attach to the package. */
  readonly sections?: readonly MetricsSectionRequest[];
}

const OPTIONS = knownOptionKeys<MetricsPackageSpec>({ set: true, revision: true, designValue: true, sections: true });

/** Checks a metric set before a read or an export, in the helper's words. */
export function checkedMetricSet(helper: string, set: unknown): MetricSet {
  if (set === undefined) throw new ScriptRunError(`${helper}: give the metric set as set: { id, metrics: [{ id, read, ... }] }.`);
  const problem = metricSetProblem(set);
  if (problem) throw new ScriptRunError(`${helper}: ${problem}.`);
  return set as MetricSet;
}

/** Combine explicit `sections` and shorthand `designValue` into validated `MetricsSectionRequest[]` (or undefined). */
export function checkedMetricSections(
  helper: string,
  sections: unknown,
  designValue: unknown,
): readonly MetricsSectionRequest[] | undefined {
  if (sections === undefined && designValue === undefined) return undefined;
  const combined: unknown[] = [];
  if (sections !== undefined) {
    if (!Array.isArray(sections)) throw new ScriptRunError(`${helper}: sections must be a list of { kind, options }.`);
    for (const item of sections as readonly unknown[]) combined.push(item);
  }
  if (designValue !== undefined) {
    if (designValue === null || typeof designValue !== "object" || Array.isArray(designValue)) {
      throw new ScriptRunError(`${helper}: designValue must be { decisions, carbon?, energyPrice?, maintenance?, showAmounts? }.`);
    }
    combined.push({ kind: DESIGN_VALUE_METRICS_SECTION_ID, options: designValue as Readonly<Record<string, unknown>> });
  }
  const problem = metricSectionsProblem(combined);
  if (problem) throw new ScriptRunError(`${helper}: ${problem}.`);
  return combined as readonly MetricsSectionRequest[];
}

/** `documents.metricsPackage`: the metric set (and optional attached sections) on the saved revision, with digests. Needs the whole model and no staged edits. */
export function metricsPackageRead(ctx: ScriptContext, spec: MetricsPackageSpec): MetricsPackage {
  const helper = "documents.metricsPackage";
  if (spec === null || typeof spec !== "object") throw new ScriptRunError(`${helper}(ctx, { set, revision?, designValue?, sections? }) takes the metric set as set.`);
  assertKnownOptions(spec, OPTIONS, helper);
  if (spec.revision !== undefined && (typeof spec.revision !== "number" || !Number.isInteger(spec.revision) || spec.revision < 0)) {
    throw new ScriptRunError(`${helper}: revision is a saved revision number, such as 44.`);
  }
  return onCompleteWorking(ctx, helper, (model, touched) => {
    const set = checkedMetricSet(helper, spec.set);
    const sections = checkedMetricSections(helper, spec.sections, spec.designValue);
    if (touched.length) throw new ScriptRunError(`${helper} reads a saved revision: compute the package before this script stages any edit.`);
    if (spec.revision !== undefined && spec.revision !== model.revision) {
      throw new ScriptRunError(`${helper}: this script opened revision ${model.revision}, not ${spec.revision}. Run it on revision ${spec.revision} to compute that package.`);
    }
    return metricsPackage(model, set, sections ? { sections } : undefined);
  }, `${helper} reads totals and counts across the whole model. Set reads: { all: true } and run the script again, so nothing reads as missing that the model holds.`);
}

export type { MetricDefinition, MetricReadId, MetricSet, MetricValue, MetricsPackage, MetricsPackageSection, MetricsSectionRequest } from "@permitzip/bim-kernel";
