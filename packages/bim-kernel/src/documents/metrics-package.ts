// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { canonicalBytes } from "../authorship/canonical";
import { CONTENT_DIGEST_RE, contentDigestOfSync, parseDigest, type ContentDigest, type SignatureEnvelope } from "../authorship";
import { analysisResultId, analysisResultStatus, readAnalysisResult } from "../analysis/result-record";
import {
  RECORD_SET_ISO_TIME,
  RecordSetError,
  type RecordSetMetricsAttachment,
  type RecordSetSource,
  type RecordSetSourceInput,
} from "../drawing/record-set-format";
import {
  counterSignRecordBytes,
  signRecordBytes,
  signRecordBytesInterim,
  verifyRecordEnvelope,
  type RecordSetCounterSignInput,
  type RecordSetCounterSignatureCheck,
  type RecordSetInterimSignInput,
  type RecordSetSignInput,
  type RecordSetSigningMode,
  type RecordSetVerifyOptions,
  type RecordSignSubtle,
} from "./record-signing";
import { kindRowOf } from "../kinds/rows";
import { defineExtensionPoint } from "../packs/contract";
import { activePackSet } from "../packs/scope";
import { allQuestions, questionsWithStatus } from "../questions/question-index";
import { QUESTION_STATUSES, type QuestionStatus } from "../questions/types";
import { takeoffElementLines } from "../qto/takeoff";
import { measureDefs } from "../qto/measure";
import { isLiveElement, recordsOfKinds } from "../store";
import type { BimElement, ModelState } from "../types";

/**
 * A metrics package for performance-based and integrated-delivery contracts
 * (#2298, first slice). The parties agree a metric set up front: a list of
 * metrics, each naming an existing read of the model and its options. The
 * package computes the set on one saved revision and gives each value with
 * its unit, source and state. A value the model can't give is
 * `not_available` with the reason; nothing is filled in.
 *
 * The package carries the model id, the revision, the set's own digest and a
 * digest over the canonical result (`sha512`), so two parties running the
 * same set on the same revision get the same digest, or can see which value
 * differs. `valuesDigest` leaves the model id and revision out: two revisions
 * that give the same values share it.
 *
 * The reads are a fixed table in this slice. Each one reuses a read the
 * kernel already has: the quantity takeoff, the question index, the element
 * index and saved analysis results.
 */

/** The built-in reads a metric can name. Add-ons may contribute further reads via `METRIC_READ_POINT`. */
export const METRIC_READS = ["quantity.total", "elements.count", "questions.count", "analysis.value"] as const;
export type BuiltinMetricReadId = (typeof METRIC_READS)[number];
export type MetricReadId = BuiltinMetricReadId | (string & {});

/** One metric: its id, the read it names and that read's options, written beside it. */
export interface MetricDefinition {
  /** Unique in the set: a letter, then letters, digits, `_`, `-` or `.`. */
  readonly id: string;
  readonly read: MetricReadId;
  /** Words for a person ("Gross floor area"). Absent: the id. */
  readonly label?: string;
  /** `quantity.total`: the element kinds measured (at least one). `elements.count`: the kinds counted. */
  readonly kinds?: readonly string[];
  /** `quantity.total`: the takeoff measure key (`qto.area`, `qto.length`, `qto.volume`, `qto.count`...). */
  readonly measure?: string;
  /** `questions.count`: the statuses counted. Omitted: every question. Empty is refused. */
  readonly statuses?: readonly QuestionStatus[];
  /** `analysis.value`: the element the saved result is about. */
  readonly subject?: string;
  /** `analysis.value`: which analysis (`energy.annual`). */
  readonly analysis?: string;
  /** `analysis.value`: the value's quantity name (`site_eui`). */
  readonly quantity?: string;
  /** `analysis.value`: the value's key within the subject. Omitted: any key, when only one value matches. */
  readonly key?: string;
  /** `analysis.value`: the value's mode. Omitted: any mode, when only one value matches. */
  readonly mode?: string;
  /** Add-on metric reads (`METRIC_READ_POINT`): provider-specific plain-data options. */
  readonly options?: Readonly<Record<string, unknown>>;
}

/** A metric set: data the parties agree, by id. */
export interface MetricSet {
  readonly id: string;
  /** Words for a person. Absent: the id. */
  readonly label?: string;
  readonly metrics: readonly MetricDefinition[];
}

interface MetricBase {
  readonly id: string;
  readonly read: MetricReadId;
  readonly label: string;
  /** Where the value comes from, in words: the read, its options and what it found. */
  readonly source: string;
}
export type MetricValue =
  | (MetricBase & { readonly state: "computed"; readonly value: number; readonly unit: string })
  | (MetricBase & { readonly state: "not_available"; readonly reason: string });

/** An add-on metric read contributed at `METRIC_READ_POINT`. */
export interface MetricReadProviderDef {
  readonly id: string;
  readonly label: string;
  /** Check provider-specific options; return a plain-language reason or null. */
  problem(options: Readonly<Record<string, unknown>> | undefined, where: string): string | null;
  /** Compute one deterministic `MetricValue` on `model`. */
  evaluate(model: Pick<ModelState, "elements" | "modelId" | "revision" | "settings">, metric: MetricDefinition, base: { readonly id: string; readonly read: string; readonly label: string }): MetricValue;
}

export const METRIC_READ_POINT = defineExtensionPoint<MetricReadProviderDef>({
  id: "kernel.metric_read",
  version: 1,
  label: "Metric reads",
  idOf: (row) => row.id,
});

/** Request one attached structured section in a `MetricsPackage` (contributed at `METRICS_SECTION_POINT`). */
export interface MetricsSectionRequest {
  readonly kind: string;
  readonly options: Readonly<Record<string, unknown>>;
}

/** An attached structured section in a `MetricsPackage`, covered by both its own digest and `MetricsPackage.digest`. */
export interface MetricsPackageSection {
  readonly kind: string;
  readonly label: string;
  readonly data: unknown;
  /** `sha512:` over canonical `{ kind, label, data }`. */
  readonly digest: string;
}

/** A provider that computes a deterministic attached section for `MetricsPackage` (`METRICS_SECTION_POINT`). */
export interface MetricsSectionProviderDef {
  readonly id: string;
  readonly label: string;
  /** Check `options`; return a plain-language reason or null. */
  problem(options: Readonly<Record<string, unknown>>): string | null;
  /** Compute the deterministic section payload on `model`. */
  evaluate(model: Pick<ModelState, "elements" | "modelId" | "revision" | "settings">, options: Readonly<Record<string, unknown>>): {
    readonly label: string;
    readonly data: unknown;
    readonly warnings?: readonly string[];
  };
}

export const METRICS_SECTION_POINT = defineExtensionPoint<MetricsSectionProviderDef>({
  id: "kernel.metrics_section",
  version: 1,
  label: "Metrics package sections",
  idOf: (row) => row.id,
});

export interface MetricsPackageOptions {
  /** Optional attached structured sections computed on the same saved revision. */
  readonly sections?: readonly MetricsSectionRequest[];
}

export const METRICS_PACKAGE_FORMAT = "mutinybim.metrics-package";

/** One metric set computed on one saved revision. */
export interface MetricsPackage {
  readonly format: typeof METRICS_PACKAGE_FORMAT;
  readonly version: 1;
  readonly modelId: string;
  readonly revision: number;
  readonly set: { readonly id: string; readonly label: string; readonly digest: string; readonly metrics: number };
  readonly values: readonly MetricValue[];
  /** Optional attached sections computed on the same saved revision; omitted when none were requested. */
  readonly sections?: readonly MetricsPackageSection[];
  /** `sha512:` over the set digest and the values alone. */
  readonly valuesDigest: string;
  /** `sha512:` over everything above: the model id, the revision, the set, the values and any sections. */
  readonly digest: string;
}

export const MAX_METRICS = 100;
export const MAX_METRIC_SECTIONS = 8;
const MAX_KINDS = 20;
const MAX_UNNAMED = 10;
const ID_RE = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;
const NAME_RE = /^[A-Za-z][A-Za-z0-9_.-]*$/;

/** The options each built-in read takes, besides id, read and label. */
const READ_OPTIONS: Readonly<Record<BuiltinMetricReadId, readonly string[]>> = {
  "quantity.total": ["kinds", "measure"],
  "elements.count": ["kinds"],
  "questions.count": ["statuses"],
  "analysis.value": ["subject", "analysis", "quantity", "key", "mode"],
};
const COMMON = ["id", "read", "label"];

/** Registered add-on metric read providers in the active pack set. */
export function metricReadProviders(): readonly MetricReadProviderDef[] {
  return activePackSet().items(METRIC_READ_POINT);
}

/** Registered add-on metrics section providers in the active pack set. */
export function metricsSectionProviders(): readonly MetricsSectionProviderDef[] {
  return activePackSet().items(METRICS_SECTION_POINT);
}

const isText = (v: unknown, max: number): v is string => typeof v === "string" && v.trim().length > 0 && v.length <= max;
const words = (list: readonly string[]) => list.map((s) => JSON.stringify(s)).join(", ");

const KIND_RE = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_.]*)?$/;

function kindsProblem(where: string, kinds: unknown): string | null {
  if (!Array.isArray(kinds) || kinds.length === 0 || kinds.length > MAX_KINDS || !Array.from<unknown>(kinds).every((k) => typeof k === "string" && k.length <= 80 && KIND_RE.test(k))) {
    return `${where}: kinds is a list of 1 to ${MAX_KINDS} element kinds, such as "slab" or an add-on's "<pack>.<kind>"`;
  }
  return new Set(kinds).size === kinds.length ? null : `${where}: a kind is listed twice`;
}

function metricProblem(m: unknown, index: number): string | null {
  const at = `metric ${index + 1}`;
  if (m === null || typeof m !== "object" || Array.isArray(m)) return `${at} is not an object with id and read`;
  const rec = m as Record<string, unknown>;
  if (typeof rec.id !== "string" || !ID_RE.test(rec.id)) return `${at}: id starts with a letter and has up to 64 letters, digits, ".", "-" or "_"`;
  const where = `metric "${rec.id}"`;
  const providers = metricReadProviders();
  const provider = typeof rec.read === "string" ? providers.find((p) => p.id === rec.read) : undefined;
  const isBuiltin = typeof rec.read === "string" && (METRIC_READS as readonly string[]).includes(rec.read);
  if (!isBuiltin && !provider) {
    return `${where}: read ${JSON.stringify(rec.read)} isn't known; use ${words(METRIC_READS)}`;
  }
  if (rec.label !== undefined && !isText(rec.label, 120)) return `${where}: label is words, up to 120 characters`;
  if (provider) {
    const allowed = new Set([...COMMON, "options"]);
    const extra = Object.keys(rec).filter((k) => !allowed.has(k));
    if (extra.length) return `${where}: ${words(extra)} isn't an option of ${provider.id}; pass provider settings in "options"`;
    if (rec.options !== undefined && (rec.options === null || typeof rec.options !== "object" || Array.isArray(rec.options))) {
      return `${where}: options must be an object`;
    }
    return provider.problem(rec.options as Readonly<Record<string, unknown>> | undefined, where);
  }
  const read = rec.read as BuiltinMetricReadId;
  const allowed = new Set([...COMMON, ...READ_OPTIONS[read]]);
  const extra = Object.keys(rec).filter((k) => !allowed.has(k));
  if (extra.length) return `${where}: ${words(extra)} isn't an option of ${read}; it takes ${words(READ_OPTIONS[read])}`;
  switch (read) {
    case "quantity.total":
      if (!isText(rec.measure, 80) || !measureDefs().has(rec.measure)) {
        return `${where}: measure ${JSON.stringify(rec.measure)} isn't a takeoff measure of the add-ons in force; use a key such as "qto.area", "qto.length", "qto.volume" or "qto.count"`;
      }
      return kindsProblem(where, rec.kinds);
    case "elements.count":
      return kindsProblem(where, rec.kinds);
    case "questions.count": {
      if (rec.statuses === undefined) return null;
      const s = rec.statuses;
      if (!Array.isArray(s) || s.length === 0) return `${where}: statuses lists at least one status; leave it out to count every question`;
      if (s.length > QUESTION_STATUSES.length) return `${where}: statuses takes at most ${QUESTION_STATUSES.length} different question statuses`;
      const bad = Array.from<unknown>(s).filter((x) => !(QUESTION_STATUSES as readonly unknown[]).includes(x));
      if (bad.length) return `${where}: ${bad.map((b) => JSON.stringify(b) ?? "missing entry").join(", ")} isn't a question status; use ${words(QUESTION_STATUSES)}`;
      return new Set(s).size === s.length ? null : `${where}: a status is listed twice`;
    }
    case "analysis.value":
      if (!isText(rec.subject, 200)) return `${where}: subject is the id of the element the saved result is about`;
      if (!isText(rec.analysis, 120) || !NAME_RE.test(rec.analysis)) return `${where}: analysis is the analysis name, such as "energy.annual"`;
      if (!isText(rec.quantity, 60) || !NAME_RE.test(rec.quantity)) return `${where}: quantity is the value's quantity name, such as "site_eui"`;
      if (rec.key !== undefined && !isText(rec.key, 80)) return `${where}: key is words, up to 80 characters`;
      if (rec.mode !== undefined && (!isText(rec.mode, 40) || !NAME_RE.test(rec.mode))) return `${where}: mode is a name, such as "annual"`;
      return null;
  }
}

/** What is wrong with a metric set, in words, or null. Measure keys are checked against the add-ons in force. */
export function metricSetProblem(set: unknown): string | null {
  if (set === null || typeof set !== "object" || Array.isArray(set)) return "Give the metric set as { id, metrics }";
  const rec = set as Record<string, unknown>;
  const extra = Object.keys(rec).filter((k) => !["id", "label", "metrics"].includes(k));
  if (extra.length) return `The metric set takes id, label and metrics, not ${words(extra)}`;
  if (typeof rec.id !== "string" || !ID_RE.test(rec.id)) return "The metric set's id starts with a letter and has up to 64 letters, digits, \".\", \"-\" or \"_\"";
  if (rec.label !== undefined && !isText(rec.label, 120)) return "The metric set's label is words, up to 120 characters";
  if (!Array.isArray(rec.metrics) || rec.metrics.length === 0) return "The metric set names at least one metric";
  if (rec.metrics.length > MAX_METRICS) return `The metric set names at most ${MAX_METRICS} metrics`;
  const seen = new Set<string>();
  for (const [i, m] of rec.metrics.entries()) {
    const problem = metricProblem(m, i);
    if (problem) return problem;
    const id = (m as MetricDefinition).id;
    if (seen.has(id)) return `metric "${id}" is listed twice`;
    seen.add(id);
  }
  return null;
}

function checkedSet(set: MetricSet): MetricSet {
  const problem = metricSetProblem(set);
  if (problem) throw new Error(`${problem}.`);
  return set;
}

/** The set as data, in a fixed shape: what its digest covers. */
function canonicalSet(set: MetricSet) {
  return {
    id: set.id,
    ...(set.label !== undefined ? { label: set.label } : {}),
    metrics: set.metrics.map((m) => Object.fromEntries(Object.entries(m).filter(([, v]) => v !== undefined))),
  };
}

const sha512 = (value: unknown) => contentDigestOfSync(canonicalBytes(value), "sha512");

/**
 * The metric set's own digest (`sha512:<hex>`): the same set gives the same digest wherever it is computed, with or
 * without the add-ons it names. It digests the set as given; `metricSetProblem` says whether it can be computed.
 */
export function metricSetDigest(set: MetricSet): string {
  return sha512(canonicalSet(set));
}

type Elements = Readonly<Record<string, BimElement>>;

/** Rounded to a millionth, so the same total summed in another order prints and digests the same. */
const fixed = (v: number) => Math.round(v * 1e6) / 1e6 + 0;

function unnamed(ids: readonly string[]): string {
  const shown = ids.slice(0, MAX_UNNAMED).join(", ");
  return ids.length > MAX_UNNAMED ? `${shown} and ${ids.length - MAX_UNNAMED} more` : shown;
}

function quantityTotal(elements: Elements, m: MetricDefinition, base: Omit<MetricBase, "source">): MetricValue {
  const kinds = m.kinds ?? [];
  const measure = m.measure ?? "";
  const source = `takeoff ${measure} of ${kinds.join(", ")}`;
  const ids = recordsOfKinds(elements, kinds).filter(isLiveElement).map((el) => el.id).sort();
  if (ids.length === 0) return { ...base, source, state: "not_available", reason: `The model has no ${kinds.join(" or ")} to measure.` };
  let total = 0;
  const units = new Set<string>();
  const unmeasured: string[] = [];
  for (const id of ids) {
    const lines = takeoffElementLines(elements, id).filter((line) => line.measure.key === measure);
    if (lines.length === 0) unmeasured.push(id);
    for (const line of lines) {
      units.add(line.measure.unit);
      total += line.value;
    }
  }
  if (unmeasured.length) {
    return { ...base, source, state: "not_available", reason: `${unmeasured.length} of ${ids.length} elements give no ${measure}: ${unnamed(unmeasured)}. The total would be short.` };
  }
  const [unit] = units;
  if (units.size !== 1 || unit === undefined) return { ...base, source, state: "not_available", reason: `${measure} is in more than one unit here (${[...units].join(", ")}).` };
  return { ...base, source: `${source} (${ids.length} elements)`, state: "computed", value: fixed(total), unit };
}

function elementsCount(elements: Elements, m: MetricDefinition, base: Omit<MetricBase, "source">): MetricValue {
  const kinds = m.kinds ?? [];
  const n = recordsOfKinds(elements, kinds).filter(isLiveElement).length;
  return { ...base, source: n ? `live elements of kind ${kinds.join(", ")}` : `no live element of kind ${kinds.join(" or ")} in the model`, state: "computed", value: n, unit: "ea" };
}

function questionsCount(elements: Elements, m: MetricDefinition, base: Omit<MetricBase, "source">): MetricValue {
  const n = m.statuses ? questionsWithStatus(elements, ...m.statuses).length : allQuestions(elements).length;
  return { ...base, source: m.statuses ? `questions with status ${m.statuses.join(", ")}` : "every question", state: "computed", value: n, unit: "ea" };
}

function analysisValue(model: Pick<ModelState, "elements">, m: MetricDefinition, base: Omit<MetricBase, "source">): MetricValue {
  const { elements } = model;
  const subject = m.subject ?? "";
  const analysis = m.analysis ?? "";
  const named = `saved ${analysis} result for ${subject}, ${m.quantity}${m.key !== undefined ? ` key ${m.key}` : ""}${m.mode !== undefined ? ` mode ${m.mode}` : ""}`;
  const no = (reason: string, source = named): MetricValue => ({ ...base, source, state: "not_available", reason });
  const el = elements[subject];
  if (!el) return no(`${subject} is not in the model.`);
  if (!isLiveElement(el)) return no(`${subject} was deleted.`);
  const stored = elements[analysisResultId(subject, analysis)];
  if (!stored || !isLiveElement(stored)) return no(`No ${analysis} result is saved for ${subject}.`);
  const result = readAnalysisResult(stored);
  if (!result) return no(`The saved ${analysis} result for ${subject} can't be read.`);
  const source = `${named} (${result.engine} ${result.engineVersion}, ran ${result.ranAt})`;
  if (analysisResultStatus(model, result) !== "current") return no(`The saved ${analysis} result is out of date: what it read has changed since it ran.`, source);
  const hits = result.values.filter((v) => v.quantity === m.quantity && (m.key === undefined || v.key === m.key) && (m.mode === undefined || v.mode === m.mode));
  const [hit] = hits;
  if (!hit) return no(`The saved ${analysis} result has no ${m.quantity} value${m.key !== undefined || m.mode !== undefined ? " for that key and mode" : ""}.`, source);
  if (hits.length > 1) return no(`${hits.length} ${m.quantity} values match; name key and mode to pick one.`, source);
  if (hit.value === null) return no(`The saved result gives no ${m.quantity}: ${hit.reason ?? "not known"}.`, source);
  return { ...base, source, state: "computed", value: fixed(hit.value), unit: hit.unit };
}

/** What is wrong with a list of attached section requests, in words, or null. */
export function metricSectionsProblem(sections: unknown): string | null {
  if (sections === undefined) return null;
  if (!Array.isArray(sections)) return "sections must be a list of { kind, options }";
  if (sections.length > MAX_METRIC_SECTIONS) return `at most ${MAX_METRIC_SECTIONS} sections can be attached to one metrics package`;
  const providers = metricsSectionProviders();
  const seen = new Set<string>();
  for (const [i, entry] of sections.entries()) {
    const at = `section ${i + 1}`;
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) return `${at} must be { kind, options }`;
    const rec = entry as Record<string, unknown>;
    const extra = Object.keys(rec).filter((k) => k !== "kind" && k !== "options");
    if (extra.length) return `${at} takes kind and options, not ${words(extra)}`;
    if (typeof rec.kind !== "string" || !rec.kind.trim()) return `${at}: kind must name a registered metrics section provider`;
    const provider = providers.find((p) => p.id === rec.kind);
    if (!provider) {
      const available = providers.map((p) => p.id);
      return `${at}: section kind ${JSON.stringify(rec.kind)} isn't registered${available.length ? `; available: ${words(available)}` : ""}`;
    }
    if (seen.has(provider.id)) return `${at}: section "${provider.id}" is listed twice`;
    seen.add(provider.id);
    if (rec.options === null || typeof rec.options !== "object" || Array.isArray(rec.options)) return `${at} ("${provider.id}"): options must be an object`;
    const problem = provider.problem(rec.options as Readonly<Record<string, unknown>>);
    if (problem) return `${at} ("${provider.id}"): ${problem}`;
  }
  return null;
}

/** Each metric of the set on these elements, in the set's order. Refuses a set `metricSetProblem` refuses. */
export function metricValues(model: Pick<ModelState, "elements"> & Partial<Pick<ModelState, "modelId" | "revision" | "settings">>, set: MetricSet): readonly MetricValue[] {
  checkedSet(set);
  const providers = metricReadProviders();
  const fullModel = {
    elements: model.elements,
    modelId: model.modelId ?? "",
    revision: model.revision ?? (0 as ModelState["revision"]),
    settings: model.settings ?? ({} as ModelState["settings"]),
  };
  return set.metrics.map((m) => {
    const base = { id: m.id, read: m.read, label: m.label?.trim() || m.id };
    // A misspelling or an inactive add-on is not evidence of zero records.
    // Retain access to opaque records a model already carries without the add-on.
    const unknown = m.kinds?.filter((kind) => !kindRowOf(kind) && !recordsOfKinds(model.elements, [kind]).length);
    if (unknown?.length) return {
      ...base, source: `${m.read} of ${m.kinds?.join(", ")}`, state: "not_available",
      reason: `Unknown element kinds: ${words(unknown)}. Check the names and enabled add-ons.`,
    };
    switch (m.read) {
      case "quantity.total": return quantityTotal(model.elements, m, base);
      case "elements.count": return elementsCount(model.elements, m, base);
      case "questions.count": return questionsCount(model.elements, m, base);
      case "analysis.value": return analysisValue(model, m, base);
      default: {
        const provider = providers.find((p) => p.id === m.read);
        if (!provider) return { ...base, source: m.read, state: "not_available", reason: `Metric read "${m.read}" is not registered.` };
        return provider.evaluate(fullModel, m, base);
      }
    }
  });
}

/** The digest over the set's digest and these values alone, as `metricsPackage` gives it. */
export function metricValuesDigest(setDigest: string, values: readonly MetricValue[]): string {
  return sha512({ set: setDigest, values });
}

/** The digest over one attached section's canonical content. */
export function metricSectionDigest(section: Pick<MetricsPackageSection, "kind" | "label" | "data">): string {
  return sha512({ kind: section.kind, label: section.label, data: section.data });
}

/** The metric set computed on this revision of the model, with its digests and any attached sections. */
export function metricsPackage(
  model: Pick<ModelState, "elements" | "modelId" | "revision"> & Partial<Pick<ModelState, "settings">>,
  set: MetricSet,
  options?: MetricsPackageOptions,
): MetricsPackage {
  const secProblem = metricSectionsProblem(options?.sections);
  if (secProblem) throw new Error(`${secProblem}.`);
  const values = metricValues(model, set);
  const setDigest = metricSetDigest(set);
  const providers = metricsSectionProviders();
  const fullModel = {
    elements: model.elements,
    modelId: model.modelId,
    revision: model.revision,
    settings: model.settings ?? ({} as ModelState["settings"]),
  };
  const sections: MetricsPackageSection[] | undefined =
    options?.sections && options.sections.length > 0
      ? options.sections.map((req) => {
          const provider = providers.find((p) => p.id === req.kind);
          if (!provider) throw new Error(`Section provider "${req.kind}" is not registered.`);
          const out = provider.evaluate(fullModel, req.options);
          const sec = { kind: provider.id, label: out.label, data: out.data };
          return { ...sec, digest: metricSectionDigest(sec) };
        })
      : undefined;
  const body = {
    format: METRICS_PACKAGE_FORMAT as typeof METRICS_PACKAGE_FORMAT, version: 1 as const, modelId: model.modelId, revision: model.revision,
    set: { id: set.id, label: set.label?.trim() || set.id, digest: setDigest, metrics: set.metrics.length },
    values,
    ...(sections ? { sections } : {}),
    valuesDigest: metricValuesDigest(setDigest, values),
  };
  return { ...body, digest: sha512(body) };
}

const asDigestAlg = (alg: string): "sha256" | "sha384" | "sha512" | null =>
  alg === "sha256" || alg === "sha384" || alg === "sha512" ? alg : null;

/** Whether a package's digests still match its contents: false for one edited after it was made. */
export function metricsPackageIntact(pkg: MetricsPackage): boolean {
  if (pkg === null || typeof pkg !== "object" || pkg.format !== METRICS_PACKAGE_FORMAT || pkg.version !== 1) return false;
  if (!pkg.set || typeof pkg.set.digest !== "string" || !Array.isArray(pkg.values)) return false;
  const parsed = typeof pkg.digest === "string" ? parseDigest(pkg.digest) : null;
  const parsedValues = typeof pkg.valuesDigest === "string" ? parseDigest(pkg.valuesDigest) : null;
  const alg = parsed ? asDigestAlg(parsed.alg) : null;
  const valuesAlg = parsedValues ? asDigestAlg(parsedValues.alg) : null;
  if (!alg || !valuesAlg) return false;
  const { digest, ...body } = pkg;
  if (
    contentDigestOfSync(canonicalBytes(body), alg) !== digest ||
    contentDigestOfSync(canonicalBytes({ set: pkg.set.digest, values: pkg.values }), valuesAlg) !== pkg.valuesDigest
  ) {
    return false;
  }
  if (pkg.sections) {
    for (const s of pkg.sections) {
      if (metricSectionDigest(s) !== s.digest) return false;
    }
  }
  return true;
}

/** The ids of the values (and `section:<kind>` for attached sections) that differ between two packages of the same set, or null when the sets differ. */
export function metricsPackageDifferences(a: MetricsPackage, b: MetricsPackage): readonly string[] | null {
  if (a.set.digest !== b.set.digest) return null;
  const key = (v: MetricValue) => sha512(v);
  const diffs = a.values.filter((v, i) => !b.values[i] || key(v) !== key(b.values[i])).map((v) => v.id);
  if (a.sections || b.sections) {
    const aMap = new Map((a.sections ?? []).map((s) => [s.kind, s.digest]));
    const bMap = new Map((b.sections ?? []).map((s) => [s.kind, s.digest]));
    const kinds = [...new Set([...aMap.keys(), ...bMap.keys()])].sort();
    for (const kind of kinds) {
      if (aMap.get(kind) !== bMap.get(kind)) diffs.push(`section:${kind}`);
    }
  }
  return diffs;
}

/* -------------------------------------------------------------------------- */
/* Later Step 1 (#2298): Milestone series across saved revisions              */
/* -------------------------------------------------------------------------- */

export const METRICS_PACKAGE_SERIES_FORMAT = "mutinybim.metrics-package-series";
export const MAX_METRICS_SERIES_MILESTONES = 12;

/** One milestone input for `metricsPackageSeries`: an ordered snapshot of the model at one saved revision. */
export interface MetricsSeriesSnapshot {
  /** Milestone label (e.g. a saved version name or issue tag), unique in the series. */
  readonly label: string;
  /** Optional saved version id when resolved from saved version history. */
  readonly versionId?: string;
  /** Saved revision number; must match `model.revision`. */
  readonly revision: number;
  readonly model: Pick<ModelState, "elements" | "modelId" | "revision">;
}

/** One pre-computed milestone package input for `metricsPackageSeriesFromPackages`. */
export interface MetricsSeriesPackageEntry {
  readonly label: string;
  readonly versionId?: string;
  readonly package: MetricsPackage;
}

/** Per-metric delta between two consecutive milestones. Never fills gaps or treats missing as zero. */
export type MetricMilestoneDelta =
  | (Omit<MetricBase, "source"> & {
      readonly state: "computed";
      readonly from: number;
      readonly to: number;
      readonly delta: number;
      /** Percentage change relative to `from`, or `null` when `from === 0`. */
      readonly percentChange: number | null;
      readonly unit: string;
    })
  | (Omit<MetricBase, "source"> & {
      readonly state: "not_available";
      readonly reason: string;
    });

/** Consecutive transition between milestone `fromIndex` and `toIndex`. */
export interface MetricsSeriesStep {
  readonly fromIndex: number;
  readonly toIndex: number;
  readonly fromLabel: string;
  readonly toLabel: string;
  readonly fromRevision: number;
  readonly toRevision: number;
  readonly deltas: readonly MetricMilestoneDelta[];
}

/** One evaluated milestone inside a `MetricsPackageSeries`. */
export interface MetricsSeriesMilestone {
  readonly label: string;
  readonly versionId?: string;
  readonly revision: number;
  readonly package: MetricsPackage;
}

/** An agreed metric set evaluated across ordered saved revisions, with consecutive deltas and a canonical digest. */
export interface MetricsPackageSeries {
  readonly format: typeof METRICS_PACKAGE_SERIES_FORMAT;
  readonly version: 1;
  readonly modelId: string;
  readonly set: { readonly id: string; readonly label: string; readonly digest: string; readonly metrics: number };
  readonly milestones: readonly MetricsSeriesMilestone[];
  readonly steps: readonly MetricsSeriesStep[];
  /** `sha512:` over the canonical series body (everything except `digest`). */
  readonly digest: string;
}

function deltaBetween(fromLabel: string, toLabel: string, fromVal: MetricValue, toVal: MetricValue): MetricMilestoneDelta {
  const base = { id: toVal.id, read: toVal.read, label: toVal.label };
  if (fromVal.state === "not_available" && toVal.state === "not_available") {
    return {
      ...base,
      state: "not_available",
      reason: `Unavailable at both "${fromLabel}" (${fromVal.reason}) and "${toLabel}" (${toVal.reason}).`,
    };
  }
  if (fromVal.state === "not_available") {
    return { ...base, state: "not_available", reason: `Unavailable at "${fromLabel}": ${fromVal.reason}` };
  }
  if (toVal.state === "not_available") {
    return { ...base, state: "not_available", reason: `Unavailable at "${toLabel}": ${toVal.reason}` };
  }
  if (fromVal.unit !== toVal.unit) {
    return { ...base, state: "not_available", reason: `Units differ between "${fromLabel}" (${fromVal.unit}) and "${toLabel}" (${toVal.unit}).` };
  }
  const delta = fixed(toVal.value - fromVal.value);
  const percentChange = fromVal.value === 0 ? null : fixed(((toVal.value - fromVal.value) / Math.abs(fromVal.value)) * 100);
  return { ...base, state: "computed", from: fromVal.value, to: toVal.value, delta, percentChange, unit: toVal.unit };
}

function buildSteps(milestones: readonly MetricsSeriesMilestone[]): readonly MetricsSeriesStep[] {
  const steps: MetricsSeriesStep[] = [];
  for (let i = 1; i < milestones.length; i++) {
    const prev = milestones[i - 1];
    const curr = milestones[i];
    if (!prev || !curr) continue;
    const deltas = curr.package.values.map((toVal, idx): MetricMilestoneDelta => {
      const fromVal = prev.package.values[idx];
      if (!fromVal || fromVal.id !== toVal.id) {
        return { id: toVal.id, read: toVal.read, label: toVal.label, state: "not_available", reason: `Metric "${toVal.id}" is missing from milestone "${prev.label}".` };
      }
      return deltaBetween(prev.label, curr.label, fromVal, toVal);
    });
    steps.push({
      fromIndex: i - 1,
      toIndex: i,
      fromLabel: prev.label,
      toLabel: curr.label,
      fromRevision: prev.revision,
      toRevision: curr.revision,
      deltas,
    });
  }
  return steps;
}

const isArray = (v: unknown): v is readonly unknown[] => Array.isArray(v);

function validateMilestoneMeta(
  entries: readonly { readonly label: unknown; readonly versionId?: unknown; readonly revision: unknown; readonly modelId: unknown }[],
): { readonly modelId: string } {
  if (!isArray(entries) || entries.length === 0) {
    throw new Error("A metrics milestone series needs at least one milestone.");
  }
  if (entries.length > MAX_METRICS_SERIES_MILESTONES) {
    throw new Error(`A metrics milestone series covers at most ${MAX_METRICS_SERIES_MILESTONES} milestones; this one has ${entries.length}.`);
  }
  const seenLabels = new Set<string>();
  const seenVersionIds = new Set<string>();
  let modelId: string | null = null;
  let prevRevision = -1;
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (!entry || typeof entry !== "object") throw new Error(`Milestone ${i + 1} is not an object.`);
    if (!isText(entry.label, 120)) throw new Error(`Milestone ${i + 1}: label is words, up to 120 characters.`);
    const cleanLabel = entry.label.trim();
    if (seenLabels.has(cleanLabel)) throw new Error(`Milestone label "${cleanLabel}" is listed twice.`);
    seenLabels.add(cleanLabel);
    if (entry.versionId !== undefined) {
      if (!isText(entry.versionId, 200)) throw new Error(`Milestone "${cleanLabel}": versionId is non-empty text, up to 200 characters.`);
      const cleanVid = entry.versionId.trim();
      if (seenVersionIds.has(cleanVid)) throw new Error(`Saved version "${cleanVid}" is listed twice.`);
      seenVersionIds.add(cleanVid);
    }
    if (typeof entry.revision !== "number" || !Number.isInteger(entry.revision) || entry.revision < 0) {
      throw new Error(`Milestone "${cleanLabel}": revision must be a non-negative integer.`);
    }
    if (entry.revision < prevRevision) {
      throw new Error(`Put milestones in revision order: "${cleanLabel}" (Rev ${entry.revision}) comes before the previous milestone (Rev ${prevRevision}).`);
    }
    prevRevision = entry.revision;
    if (typeof entry.modelId !== "string" || entry.modelId.trim() === "") {
      throw new Error(`Milestone "${cleanLabel}": modelId is required.`);
    }
    if (modelId === null) modelId = entry.modelId;
    else if (entry.modelId !== modelId) {
      throw new Error(`Milestone "${cleanLabel}" is from model "${entry.modelId}", not "${modelId}". Every milestone in a series must belong to the same model.`);
    }
  }
  if (modelId === null) throw new Error("A metrics milestone series needs at least one milestone.");
  return { modelId };
}

/**
 * Assemble a milestone series from already-computed intact `MetricsPackage`s
 * belonging to the same model and metric set. Refuses tampered, duplicate,
 * out-of-order, or mismatched packages.
 */
export function metricsPackageSeriesFromPackages(entries: readonly MetricsSeriesPackageEntry[]): MetricsPackageSeries {
  if (!isArray(entries) || entries.length === 0) {
    throw new Error("A metrics milestone series needs at least one milestone.");
  }
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (!entry || typeof entry !== "object" || !entry.package || !metricsPackageIntact(entry.package)) {
      throw new Error(`Milestone ${i + 1} does not carry an intact metrics package.`);
    }
  }
  const { modelId } = validateMilestoneMeta(
    entries.map((e) => ({ label: e.label, versionId: e.versionId, revision: e.package.revision, modelId: e.package.modelId })),
  );
  const firstEntry = entries[0];
  if (!firstEntry) throw new Error("A metrics milestone series needs at least one milestone.");
  const firstSet = firstEntry.package.set;
  for (const e of entries) {
    if (e.package.set.digest !== firstSet.digest) {
      throw new Error(`Milestone "${e.label.trim()}" uses metric set "${e.package.set.id}" (${e.package.set.digest.slice(0, 19)}…), not "${firstSet.id}". Every milestone must evaluate the same metric set.`);
    }
  }
  const milestones: MetricsSeriesMilestone[] = entries.map((e) => ({
    label: e.label.trim(),
    ...(e.versionId !== undefined ? { versionId: e.versionId.trim() } : {}),
    revision: e.package.revision,
    package: e.package,
  }));
  const steps = buildSteps(milestones);
  const body = {
    format: METRICS_PACKAGE_SERIES_FORMAT as typeof METRICS_PACKAGE_SERIES_FORMAT,
    version: 1 as const,
    modelId,
    set: { ...firstSet },
    milestones,
    steps,
  };
  return { ...body, digest: sha512(body) };
}

/**
 * Evaluate `set` across an ordered list of saved-revision snapshots of the same
 * model, computing per-metric deltas between consecutive milestones without
 * ever filling gaps or treating unavailable values as zero.
 */
export function metricsPackageSeries(snapshots: readonly MetricsSeriesSnapshot[], set: MetricSet): MetricsPackageSeries {
  checkedSet(set);
  if (!isArray(snapshots) || snapshots.length === 0) {
    throw new Error("A metrics milestone series needs at least one milestone.");
  }
  for (let i = 0; i < snapshots.length; i++) {
    const s = snapshots[i];
    if (!s || typeof s !== "object" || !s.model || typeof s.model !== "object") {
      throw new Error(`Milestone ${i + 1} must provide { label, revision, model }.`);
    }
    if (s.revision !== s.model.revision) {
      throw new Error(`Milestone "${String(s.label ?? i + 1)}": declared revision ${s.revision} does not match snapshot model revision ${s.model.revision}.`);
    }
  }
  validateMilestoneMeta(snapshots.map((s) => ({ label: s.label, versionId: s.versionId, revision: s.revision, modelId: s.model.modelId })));
  const entries: MetricsSeriesPackageEntry[] = snapshots.map((s) => ({
    label: s.label.trim(),
    ...(s.versionId !== undefined ? { versionId: s.versionId.trim() } : {}),
    package: metricsPackage(s.model, set),
  }));
  return metricsPackageSeriesFromPackages(entries);
}

/**
 * Whether a milestone series's digest, every milestone package's digests, and
 * every consecutive delta still match its contents: false after any mutation.
 */
export function metricsPackageSeriesIntact(series: MetricsPackageSeries): boolean {
  if (series === null || typeof series !== "object" || series.format !== METRICS_PACKAGE_SERIES_FORMAT || series.version !== 1) return false;
  if (typeof series.modelId !== "string" || !series.set || !isArray(series.milestones) || !isArray(series.steps)) return false;
  if (series.milestones.length === 0 || series.milestones.length > MAX_METRICS_SERIES_MILESTONES) return false;
  if (series.steps.length !== series.milestones.length - 1) return false;
  const parsed = typeof series.digest === "string" ? parseDigest(series.digest) : null;
  const alg = parsed ? asDigestAlg(parsed.alg) : null;
  if (!alg) return false;
  const seenLabels = new Set<string>();
  const seenVersionIds = new Set<string>();
  let prevRevision = -1;
  for (const m of series.milestones) {
    if (!m || typeof m !== "object" || !isText(m.label, 120) || !m.package || !metricsPackageIntact(m.package)) return false;
    if (seenLabels.has(m.label)) return false;
    seenLabels.add(m.label);
    if (m.versionId !== undefined) {
      if (!isText(m.versionId, 200) || seenVersionIds.has(m.versionId)) return false;
      seenVersionIds.add(m.versionId);
    }
    if (m.revision !== m.package.revision || m.revision < prevRevision) return false;
    prevRevision = m.revision;
    if (m.package.modelId !== series.modelId || m.package.set.digest !== series.set.digest) return false;
  }
  const expectedSteps = buildSteps(series.milestones);
  if (sha512(series.steps) !== sha512(expectedSteps)) return false;
  const { digest, ...body } = series;
  return contentDigestOfSync(canonicalBytes(body), alg) === digest;
}

/* -------------------------------------------------------------------------- */
/* Later Step 2 (#2298): Formal signed metrics reports via #2294 ML-DSA-87    */
/* -------------------------------------------------------------------------- */

export const METRICS_REPORT_KIND = "mutiny.metrics_report";
export const METRICS_REPORT_FORMAT = 1;

/** Either a single-revision metrics package or a multi-revision milestone series. */
export type MetricsReportPayload = MetricsPackage | MetricsPackageSeries;

/** What the responsible person signs for a formal metrics report. Canonical bytes (`metricsReportPayload`) are signed via #2294 ML-DSA-87. */
export interface MetricsReportManifest {
  readonly kind: typeof METRICS_REPORT_KIND;
  readonly v: typeof METRICS_REPORT_FORMAT;
  readonly purpose: "record";
  readonly name: string;
  readonly source: RecordSetSource;
  readonly modelId: string;
  readonly revision: number;
  readonly issuedAt: string;
  readonly reportFormat: typeof METRICS_PACKAGE_FORMAT | typeof METRICS_PACKAGE_SERIES_FORMAT;
  readonly setId: string;
  readonly setDigest: string;
  /** `sha512:` digest of the canonical metrics package or milestone series (`payload.digest`). */
  readonly reportDigest: string;
  /** For a single metrics package: its `valuesDigest` (`sha512:`). */
  readonly valuesDigest?: string;
  /** For a milestone series: the number of milestones covered. */
  readonly milestones?: number;
}

const storedReportName = z.string().max(200).refine((name) => name.trim().length > 0);
const reportSourceSchema = z.discriminatedUnion("kind", [
  z.looseObject({ kind: z.literal("as_built") }),
  z.looseObject({ kind: z.literal("version"), name: storedReportName }),
]);
const reportDigestText = z.string().regex(CONTENT_DIGEST_RE);

export const metricsReportManifestSchema = z.looseObject({
  kind: z.literal(METRICS_REPORT_KIND),
  v: z.literal(METRICS_REPORT_FORMAT),
  purpose: z.literal("record"),
  name: storedReportName,
  source: reportSourceSchema,
  modelId: z.string().min(1).max(200),
  revision: z.number().int().min(0),
  issuedAt: z.string().regex(RECORD_SET_ISO_TIME),
  reportFormat: z.enum([METRICS_PACKAGE_FORMAT, METRICS_PACKAGE_SERIES_FORMAT]),
  setId: z.string().min(1).max(64),
  setDigest: reportDigestText,
  reportDigest: reportDigestText,
  valuesDigest: reportDigestText.optional(),
  milestones: z.number().int().min(1).max(MAX_METRICS_SERIES_MILESTONES).optional(),
});

/** Read a formal metrics report manifest from JSON. */
export function readMetricsReportManifest(value: unknown): { readonly ok: true; readonly value: MetricsReportManifest } | { readonly ok: false; readonly reason: string } {
  const parsed = metricsReportManifestSchema.safeParse(value);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return { ok: false, reason: `This isn't a metrics report manifest: ${issue?.path.join(".") || "the value"} ${issue?.message ?? "doesn't read"}.` };
  }
  return { ok: true, value: parsed.data as MetricsReportManifest };
}

function reportSourceOf(from: unknown): RecordSetSource {
  if (from === "as_built") return { kind: "as_built" };
  if (typeof from === "object" && from !== null && !Array.isArray(from)) {
    const keys = Object.keys(from);
    const version = (from as { version?: unknown }).version;
    if (keys.length === 1 && typeof version === "string" && version.trim() !== "" && version.trim().length <= 200) {
      return { kind: "version", name: version.trim() };
    }
    if ((from as { kind?: unknown }).kind === "as_built" && keys.length === 1) return { kind: "as_built" };
    if ((from as { kind?: unknown }).kind === "version" && keys.length === 2) {
      const name = (from as { name?: unknown }).name;
      if (typeof name === "string" && name.trim() !== "" && name.trim().length <= 200) return { kind: "version", name: name.trim() };
    }
  }
  throw new RecordSetError('Say where the metrics report comes from: source: "as_built", or source: { version: "<saved version name>" }.');
}

function isSeriesPayload(payload: unknown): payload is MetricsPackageSeries {
  return typeof payload === "object" && payload !== null && (payload as { format?: unknown }).format === METRICS_PACKAGE_SERIES_FORMAT;
}

function isPackagePayload(payload: unknown): payload is MetricsPackage {
  return typeof payload === "object" && payload !== null && (payload as { format?: unknown }).format === METRICS_PACKAGE_FORMAT;
}

/** Build the compact attachment record for embedding a metrics package or series into a `#2294` `RecordSetManifest`. */
export function recordSetMetricsAttachment(payload: MetricsReportPayload): RecordSetMetricsAttachment {
  if (isPackagePayload(payload)) {
    if (!metricsPackageIntact(payload)) throw new RecordSetError("The metrics package failed integrity checks and can't be attached to a record set.");
    return {
      format: METRICS_PACKAGE_FORMAT,
      setId: payload.set.id,
      setDigest: payload.set.digest,
      modelId: payload.modelId,
      revision: payload.revision,
      payloadDigest: payload.digest,
      valuesDigest: payload.valuesDigest,
    };
  }
  if (isSeriesPayload(payload)) {
    if (!metricsPackageSeriesIntact(payload)) throw new RecordSetError("The metrics milestone series failed integrity checks and can't be attached to a record set.");
    const latest = payload.milestones[payload.milestones.length - 1];
    if (!latest) throw new RecordSetError("The metrics milestone series has no milestones.");
    return {
      format: METRICS_PACKAGE_SERIES_FORMAT,
      setId: payload.set.id,
      setDigest: payload.set.digest,
      modelId: payload.modelId,
      revision: latest.revision,
      payloadDigest: payload.digest,
      milestones: payload.milestones.length,
    };
  }
  throw new RecordSetError("Attach a valid metrics package or metrics milestone series.");
}

/** Verify a `MetricsPackage` or `MetricsPackageSeries` against a `RecordSetMetricsAttachment` (used by `verifyRecordSet`). */
export function checkMetricsPayloadAgainstAttachment(payload: unknown, attachment: RecordSetMetricsAttachment): readonly string[] {
  const reasons: string[] = [];
  if (attachment.format === METRICS_PACKAGE_FORMAT) {
    if (!isPackagePayload(payload)) {
      reasons.push(`Expected a "${METRICS_PACKAGE_FORMAT}" payload to match the signed record set attachment.`);
      return reasons;
    }
    if (!metricsPackageIntact(payload)) reasons.push("The metrics package failed its internal digest check: it was altered after it was computed.");
    if (payload.modelId !== attachment.modelId) reasons.push(`Metrics package modelId "${payload.modelId}" does not match signed record "${attachment.modelId}".`);
    if (payload.revision !== attachment.revision) reasons.push(`Metrics package revision ${payload.revision} does not match signed record revision ${attachment.revision}.`);
    if (payload.set.id !== attachment.setId || payload.set.digest !== attachment.setDigest) reasons.push("Metrics package set metadata does not match the signed record.");
    if (payload.digest !== attachment.payloadDigest) reasons.push("Metrics package digest does not match the signed record.");
    if (attachment.valuesDigest !== undefined && payload.valuesDigest !== attachment.valuesDigest) reasons.push("Metrics package valuesDigest does not match the signed record.");
    return reasons;
  }
  if (!isSeriesPayload(payload)) {
    reasons.push(`Expected a "${METRICS_PACKAGE_SERIES_FORMAT}" payload to match the signed record set attachment.`);
    return reasons;
  }
  if (!metricsPackageSeriesIntact(payload)) reasons.push("The metrics milestone series failed its internal digest check: it was altered after it was computed.");
  const latest = payload.milestones[payload.milestones.length - 1];
  if (payload.modelId !== attachment.modelId) reasons.push(`Metrics series modelId "${payload.modelId}" does not match signed record "${attachment.modelId}".`);
  if (!latest || latest.revision !== attachment.revision) reasons.push(`Metrics series latest revision ${latest?.revision ?? "none"} does not match signed record revision ${attachment.revision}.`);
  if (payload.set.id !== attachment.setId || payload.set.digest !== attachment.setDigest) reasons.push("Metrics series set metadata does not match the signed record.");
  if (payload.digest !== attachment.payloadDigest) reasons.push("Metrics series digest does not match the signed record.");
  if (attachment.milestones !== undefined && payload.milestones.length !== attachment.milestones) reasons.push(`Metrics series milestone count (${payload.milestones.length}) does not match signed record (${attachment.milestones}).`);
  return reasons;
}

export interface MetricsReportManifestInput {
  readonly name: string;
  readonly source: RecordSetSourceInput | RecordSetSource;
  /** ISO 8601 date and time of the formal report issue. */
  readonly issuedAt: string;
}

/** Build a formal metrics report manifest ready for ML-DSA-87 signing. Refuses a tampered package or series. */
export function metricsReportManifest(payload: MetricsReportPayload, input: MetricsReportManifestInput): MetricsReportManifest {
  if (typeof input.name !== "string" || input.name.trim() === "" || input.name.trim().length > 200) {
    throw new RecordSetError("Name the metrics report (1-200 characters).");
  }
  if (typeof input.issuedAt !== "string" || !RECORD_SET_ISO_TIME.test(input.issuedAt)) {
    throw new RecordSetError("issuedAt must be an ISO 8601 date and time.");
  }
  const source = reportSourceOf(input.source);
  const att = recordSetMetricsAttachment(payload);
  return {
    kind: METRICS_REPORT_KIND,
    v: METRICS_REPORT_FORMAT,
    purpose: "record",
    name: input.name.trim(),
    source,
    modelId: att.modelId,
    revision: att.revision,
    issuedAt: input.issuedAt,
    reportFormat: att.format,
    setId: att.setId,
    setDigest: att.setDigest,
    reportDigest: att.payloadDigest,
    ...(att.valuesDigest !== undefined ? { valuesDigest: att.valuesDigest } : {}),
    ...(att.milestones !== undefined ? { milestones: att.milestones } : {}),
  };
}

/** The canonical bytes signed for a formal metrics report (RFC 8785). */
export function metricsReportPayload(manifest: MetricsReportManifest): Uint8Array {
  return canonicalBytes(manifest);
}

/** The `sha512:` digest of the formal metrics report's signed manifest bytes. */
export function metricsReportDigest(manifest: MetricsReportManifest): ContentDigest {
  return contentDigestOfSync(metricsReportPayload(manifest), "sha512");
}

/** Sign a formal metrics report manifest with ML-DSA-87 through the `#2294` record-set signing path. People only; refuses agents. */
export async function signMetricsReport(manifest: MetricsReportManifest, input: RecordSetSignInput, subtle?: RecordSignSubtle): Promise<SignatureEnvelope> {
  const read = readMetricsReportManifest(manifest);
  if (!read.ok) throw new RecordSetError(read.reason);
  return signRecordBytes(metricsReportPayload(read.value), input, "metrics report", subtle);
}

/** Pair an interim `es384` signature over a metrics report manifest with a mandatory host `ml-dsa-87` counter-signature. */
export async function counterSignMetricsReport(
  manifest: MetricsReportManifest,
  primaryEnvelope: unknown,
  input: RecordSetCounterSignInput,
  subtle?: RecordSignSubtle,
): Promise<SignatureEnvelope> {
  const read = readMetricsReportManifest(manifest);
  if (!read.ok) throw new RecordSetError(read.reason);
  return counterSignRecordBytes(metricsReportPayload(read.value), primaryEnvelope, input, "metrics report", subtle);
}

/** Documented CNSA 1.0 interim fallback for a metrics report: P-384 (`es384`) paired with a mandatory host `ml-dsa-87` counter-signature. */
export async function signMetricsReportInterim(
  manifest: MetricsReportManifest,
  input: RecordSetInterimSignInput,
  subtle?: RecordSignSubtle,
): Promise<SignatureEnvelope> {
  const read = readMetricsReportManifest(manifest);
  if (!read.ok) throw new RecordSetError(read.reason);
  return signRecordBytesInterim(metricsReportPayload(read.value), input, "metrics report", subtle);
}

export interface SignedMetricsReportCheck {
  readonly status: "signed" | "unsigned" | "broken" | "unverifiable";
  readonly alg: string | null;
  readonly signingMode: RecordSetSigningMode | null;
  readonly signer: { readonly subject: string; readonly displayName?: string } | null;
  readonly keyId: string | null;
  readonly signedAt: string | null;
  readonly counterSignature: RecordSetCounterSignatureCheck | null;
  readonly manifestDigest: string | null;
  readonly reportDigest: string | null;
  readonly payloadIntact: boolean;
  readonly payloadMatchesManifest: boolean;
  readonly reasons: readonly string[];
}

/**
 * Verify a signed metrics package or milestone series against its formal report
 * manifest and `#2294` ML-DSA-87 (or interim `es384+ml-dsa-87`) envelope.
 * Fails closed on any 1-byte mutation to a metric value, revision, digest, or
 * manifest field.
 */
export async function verifySignedMetricsPackage(
  payload: unknown,
  manifest: unknown,
  envelope: unknown,
  options: RecordSetVerifyOptions = {},
): Promise<SignedMetricsReportCheck> {
  const empty = {
    alg: null,
    signingMode: null,
    signer: null,
    keyId: null,
    signedAt: null,
    counterSignature: null,
    manifestDigest: null,
    reportDigest: null,
    payloadIntact: false,
    payloadMatchesManifest: false,
  };
  const read = readMetricsReportManifest(manifest);
  if (!read.ok) return { status: "broken", ...empty, reasons: [read.reason] };
  const m = read.value;
  const attachment: RecordSetMetricsAttachment = {
    format: m.reportFormat,
    setId: m.setId,
    setDigest: m.setDigest,
    modelId: m.modelId,
    revision: m.revision,
    payloadDigest: m.reportDigest,
    ...(m.valuesDigest !== undefined ? { valuesDigest: m.valuesDigest } : {}),
    ...(m.milestones !== undefined ? { milestones: m.milestones } : {}),
  };
  const payloadIntact = m.reportFormat === METRICS_PACKAGE_FORMAT
    ? isPackagePayload(payload) && metricsPackageIntact(payload)
    : isSeriesPayload(payload) && metricsPackageSeriesIntact(payload);
  const payloadReasons = checkMetricsPayloadAgainstAttachment(payload, attachment);
  const payloadMatchesManifest = payloadReasons.length === 0;
  const envCheck = await verifyRecordEnvelope(metricsReportPayload(m), envelope, options, "metrics report");
  const reasons = [...payloadReasons, ...envCheck.reasons];
  const status = !payloadIntact || !payloadMatchesManifest ? "broken" : envCheck.status;
  return {
    status,
    alg: envCheck.alg,
    signingMode: envCheck.signingMode,
    signer: envCheck.signer,
    keyId: envCheck.keyId,
    signedAt: envCheck.signedAt,
    counterSignature: envCheck.counterSignature,
    manifestDigest: envCheck.manifestDigest,
    reportDigest: m.reportDigest,
    payloadIntact,
    payloadMatchesManifest,
    reasons,
  };
}
