// SPDX-License-Identifier: Apache-2.0
import {
  metricSectionsProblem,
  metricSetDigest,
  metricSetProblem,
  metricsPackage,
  metricsPackageSeriesFromPackages,
  metricsPackageSeriesIntact,
  verifySignedMetricsPackage,
  type MaintenanceCostSource,
  type MetricSet,
  type MetricsPackage,
  type MetricsPackageSeries,
  type MetricsSectionRequest,
  type MetricsSeriesPackageEntry,
  type MlDsa87PublicKey,
  type P384PublicKey,
  type SignedMetricsReportCheck,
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
import { onCompleteWorking, workingSlice } from "./working";

/**
 * A metrics package and milestone series for performance-based and
 * integrated-delivery contracts (#2298 / #2296): the agreed metric set (plus
 * optional attached sections such as a design value ledger) computed on one
 * saved revision or across ordered saved versions, each value with its unit,
 * source and state, consecutive deltas without gap-filling, and digests the
 * parties can compare or sign formally through the #2294 ML-DSA-87 record-set
 * flow. The same reads print on Showcase sheet G-997 and go into `metrics-json`
 * and `metrics-series-json` exports.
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

export type MetricsSeriesMilestoneRef =
  | string
  | number
  | { readonly label: string; readonly at: string | number };

export interface MetricsSeriesSpec {
  /**
   * Direct package comparison mode: compare already-computed intact `MetricsPackage`s
   * in order without requiring `reads.metricsSeries` history on the host.
   */
  readonly packages?: readonly MetricsSeriesPackageEntry[];
  /**
   * Optional assertion when reading a host-resolved series from `reads.metricsSeries`:
   * verifies the returned series matches this metric set.
   */
  readonly set?: MetricSet;
}

const SERIES_OPTIONS = knownOptionKeys<MetricsSeriesSpec>({ packages: true, set: true });

/**
 * `documents.metricsSeries`: read an ordered milestone series of the agreed
 * metric set with consecutive deltas (never gap-filled) and a canonical sha512
 * digest. Either reads the host-resolved saved-version series declared in
 * `reads.metricsSeries`, or assembles a series directly from intact
 * `MetricsPackage`s passed in `spec.packages`.
 */
export function metricsSeriesRead(ctx: ScriptContext, spec?: MetricsSeriesSpec): MetricsPackageSeries {
  const helper = "documents.metricsSeries";
  if (spec !== undefined && (spec === null || typeof spec !== "object" || Array.isArray(spec))) {
    throw new ScriptRunError(`${helper}(ctx, { packages? | set? }) takes an optional options object.`);
  }
  if (spec !== undefined) assertKnownOptions(spec, SERIES_OPTIONS, helper);
  if (spec?.packages !== undefined) {
    if (spec.set !== undefined) {
      checkedMetricSet(helper, spec.set);
    }
    let series: MetricsPackageSeries;
    try {
      series = metricsPackageSeriesFromPackages(spec.packages);
    } catch (err) {
      throw new ScriptRunError(`${helper}: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (spec.set !== undefined && series.set.digest !== metricSetDigest(spec.set)) {
      throw new ScriptRunError(`${helper}: the packages use metric set "${series.set.id}", not "${spec.set.id}".`);
    }
    return series;
  }
  const slice = workingSlice(ctx, helper);
  const declared = slice?.reads.metricsSeries;
  if (!declared) {
    throw new ScriptRunError(
      `${helper}: declare reads: { metricsSeries: { set, milestones } } so the host resolves the saved versions before the script runs, or pass { packages } to compare existing packages directly.`,
    );
  }
  const read = slice?.metricsSeries;
  if (!read) {
    throw new ScriptRunError(`${helper}: this host didn't read saved versions for metricsSeries. Run the script through a model server that keeps saved versions (the Versions panel).`);
  }
  if ("refused" in read) throw new ScriptRunError(`${helper}: ${read.refused}`);
  if (!metricsPackageSeriesIntact(read)) {
    throw new ScriptRunError(`${helper}: the host's metrics milestone series failed integrity verification.`);
  }
  if (spec?.set !== undefined) {
    checkedMetricSet(helper, spec.set);
    if (read.set.digest !== metricSetDigest(spec.set)) {
      throw new ScriptRunError(`${helper}: reads.metricsSeries evaluated set "${read.set.id}", not "${spec.set.id}".`);
    }
  }
  return read;
}

export interface SignedMetricsVerifyInput {
  /** The ML-DSA-87 public keys to trust, each bound to one person. Omitted or empty: the signature reads unverifiable. */
  readonly trustedKeys?: readonly MlDsa87PublicKey[];
  /** Trusted interim P-384 public keys, used when verifying an `es384` envelope paired with an `ml-dsa-87` counter-signature. */
  readonly trustedInterimKeys?: readonly P384PublicKey[];
  /** Trusted ML-DSA-87 counter-signing public keys (defaults to `trustedKeys` when omitted). */
  readonly trustedCounterSignKeys?: readonly MlDsa87PublicKey[];
}

const VERIFY_SIGNED_KEYS = new Set(["trustedKeys", "trustedInterimKeys", "trustedCounterSignKeys"]);

/**
 * `documents.verifySignedMetricsPackage`: verify a formally signed metrics
 * package or milestone series against its `#2294` ML-DSA-87 (or interim
 * `es384+ml-dsa-87`) report manifest and signature envelope. Scripts never
 * hold private keys and never sign; only people sign on the host.
 */
export async function verifySignedMetricsPackageRead(
  payload: unknown,
  manifest: unknown,
  envelope: unknown,
  options: SignedMetricsVerifyInput = {},
): Promise<SignedMetricsReportCheck> {
  const helper = "documents.verifySignedMetricsPackage";
  if (options === null || typeof options !== "object" || Array.isArray(options)) {
    throw new ScriptRunError(`${helper}: options must be an object ({ trustedKeys, trustedInterimKeys, trustedCounterSignKeys }).`);
  }
  const unknown = Object.keys(options).filter((k) => !VERIFY_SIGNED_KEYS.has(k));
  if (unknown.length > 0) {
    throw new ScriptRunError(`${helper}: ${unknown.join(", ")} isn't an option; use trustedKeys, trustedInterimKeys or trustedCounterSignKeys.`);
  }
  if (options.trustedKeys !== undefined && !Array.isArray(options.trustedKeys)) {
    throw new ScriptRunError(`${helper}: trustedKeys must be a list of { subject, keyId, publicKey }.`);
  }
  if (options.trustedInterimKeys !== undefined && !Array.isArray(options.trustedInterimKeys)) {
    throw new ScriptRunError(`${helper}: trustedInterimKeys must be a list of { subject, keyId, publicKey }.`);
  }
  if (options.trustedCounterSignKeys !== undefined && !Array.isArray(options.trustedCounterSignKeys)) {
    throw new ScriptRunError(`${helper}: trustedCounterSignKeys must be a list of { subject, keyId, publicKey }.`);
  }
  return verifySignedMetricsPackage(payload, manifest, envelope ?? null, {
    ...(options.trustedKeys ? { trustedKeys: options.trustedKeys } : {}),
    ...(options.trustedInterimKeys ? { trustedInterimKeys: options.trustedInterimKeys } : {}),
    ...(options.trustedCounterSignKeys ? { trustedCounterSignKeys: options.trustedCounterSignKeys } : {}),
  });
}

export type {
  MetricDefinition,
  MetricMilestoneDelta,
  MetricReadId,
  MetricSet,
  MetricValue,
  MetricsPackage,
  MetricsPackageSection,
  MetricsPackageSeries,
  MetricsReportManifest,
  MetricsReportPayload,
  MetricsSectionRequest,
  MetricsSeriesMilestone,
  MetricsSeriesPackageEntry,
  MetricsSeriesSnapshot,
  MetricsSeriesStep,
  SignedMetricsReportCheck,
} from "@permitzip/bim-kernel";
