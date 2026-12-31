// SPDX-License-Identifier: Apache-2.0
import { canonicalBytes } from "../authorship/canonical";
import { contentDigestOfSync } from "../authorship/content-digest";
import { analysisResultId, analysisResultStatus, readAnalysisResult } from "../analysis/result-record";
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

/** Whether a package's digests still match its contents: false for one edited after it was made. */
export function metricsPackageIntact(pkg: MetricsPackage): boolean {
  const { digest, ...body } = pkg;
  if (sha512(body) !== digest || metricValuesDigest(pkg.set.digest, pkg.values) !== pkg.valuesDigest) return false;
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
