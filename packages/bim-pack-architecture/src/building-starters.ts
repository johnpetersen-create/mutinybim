// SPDX-License-Identifier: Apache-2.0
import { elementLevel, formScheduleSupport, lengthText, unitSystemOf, type BimElement, type FormScheduleDef, type FormTemplate, type ModelState } from "@permitzip/bim-kernel";
import { readStoredBasis, type ValueBasis } from "@permitzip/bim-kernel/basis";
import { clip, emitNotChecked, feet, type RuleDef } from "@permitzip/bim-lint";
import { z } from "zod";

/**
 * Building-type starters (#2264): a script that builds a known type (a
 * warehouse bay, later a housing unit or a classroom) from a rule table and
 * the values a person gives, and says which one set each value.
 *
 * A rule has an id, a value and a source: the firm's standard, a code (with
 * the citation), or a rule of thumb. A value the person gives for a rule's id
 * always wins over the rule. Each element the starter writes carries one
 * stamp (`architecture.starter_trace`): for each field it set, the rule or
 * given value it came from and the value written. The stamp is all the trace
 * needs, so it reads the same in the script that wrote it, in a later script
 * and on a sheet: `readStarterTrace` compares each stamp with the element as
 * it is now, so a value someone has since changed reads "changed", and an
 * element whose field can't be read is reported, never left out.
 *
 * The kernel's value basis (`valueBasis[key]`) is where a default's
 * maturity belongs, but it has no writer until every peer advertises
 * `values:basis`. The trace says which basis each value would carry
 * (`starterValueBasis`) and stores nothing there.
 */

/** The value key each written element carries its trace under. */
export const STARTER_TRACE_KEY = "architecture.starter_trace";
/** The stamp's version. A stamp of a later version reads as unreadable here, never guessed. */
export const STARTER_TRACE_VERSION = 1;
/** Where a rule comes from: the firm's standard, a code (cited), or a rule of thumb. */
export const STARTER_RULE_SOURCES = ["firm", "code", "rule_of_thumb"] as const;
export type StarterRuleSource = (typeof STARTER_RULE_SOURCES)[number];
/** A rule id or a starter name: lower case words joined by dots or underscores (`bay.clear_height`). */
export const STARTER_ID_PATTERN = /^[a-z][a-z0-9_]*(\.[a-z0-9_]+)*$/;
/** A length read back within this many millimetres of the value written is the value written (kernels keep lengths to the millimetre). */
export const STARTER_SAME_WITHIN_MM = 0.5;

/** What a rule's value is: a length (stored in mm), a plain number, or words (a space use id). */
export type StarterValueKind = "length" | "number" | "text";

/** One rule, as the trace stores it. A length's value is in mm. */
export interface StarterRule {
  readonly id: string;
  readonly value: number | string;
  readonly kind: StarterValueKind;
  readonly source: StarterRuleSource;
  /** Where a code rule's value comes from, in our words (a table and an edition). Required for `code`. */
  readonly cite?: string;
  /** What a person calls it ("Clear height"). */
  readonly label?: string;
}

/**
 * The fields a starter can trace, and how each is read back from the element
 * as it is now. A field a kind doesn't have reads null, which the trace
 * reports as unreadable.
 */
export const STARTER_FIELDS = {
  /** A wall's length along its line. */
  length: { kind: "length", read: (el: BimElement) => (el.kind === "wall" ? Math.hypot(el.end.x - el.start.x, el.end.y - el.start.y) : null) },
  /** A wall’s nominal maximum, or the column, opening or ceiling height. This does not measure clear space below the roof. */
  height: { kind: "length", read: (el: BimElement) => (el.kind === "wall" || el.kind === "opening" ? el.height : el.kind === "column" ? (el.height ?? null) : el.kind === "ceiling" ? el.heightMm : null) },
  thickness: { kind: "length", read: (el: BimElement) => (el.kind === "wall" || el.kind === "slab" ? el.thickness : null) },
  /** An opening's width, or a column's size across. */
  width: { kind: "length", read: (el: BimElement) => (el.kind === "opening" ? el.width : el.kind === "column" ? el.size.x : null) },
  /** A column's size along its depth. */
  depth: { kind: "length", read: (el: BimElement) => (el.kind === "column" ? el.size.y : null) },
  /** A space's use id (`office_space`). */
  use: { kind: "text", read: (el: BimElement) => (el.kind === "space" ? (el.use?.useId ?? null) : null) },
} as const satisfies Readonly<Record<string, { readonly kind: StarterValueKind; read(el: BimElement): number | string | null }>>;
export type StarterField = keyof typeof STARTER_FIELDS;
export const STARTER_FIELD_NAMES = Object.keys(STARTER_FIELDS) as StarterField[];

/** One field an element's stamp records. `from` is `given` (the person's value) or `rule`. */
export interface StarterStampField {
  readonly field: StarterField;
  /** The rule id, or the id the person's value was given under. */
  readonly key: string;
  readonly from: "given" | "rule";
  /** For `from: "rule"`: the rule's source and, for a code, its citation. */
  readonly source?: StarterRuleSource;
  readonly cite?: string;
  /** The value written (mm for a length). */
  readonly value: number | string;
}

export interface StarterStamp {
  readonly v: number;
  readonly starter: string;
  readonly fields: readonly StarterStampField[];
}

const id = z.string().regex(STARTER_ID_PATTERN).max(80);
const stampSchema = z.looseObject({
  v: z.literal(STARTER_TRACE_VERSION),
  starter: id,
  fields: z.array(z.looseObject({
    field: z.enum(STARTER_FIELD_NAMES as [StarterField, ...StarterField[]]),
    key: id,
    from: z.enum(["given", "rule"]),
    source: z.enum(STARTER_RULE_SOURCES).optional(),
    cite: z.string().trim().min(3).max(200).optional(),
    value: z.union([z.number().finite(), z.string().min(1).max(200)]),
  })).min(1).max(STARTER_FIELD_NAMES.length),
}).superRefine((s, ctx) => {
  const seen = new Set<string>();
  for (const [i, f] of s.fields.entries()) {
    if (seen.has(f.field)) ctx.addIssue({ code: "custom", path: ["fields", i, "field"], message: `traces ${f.field} twice` });
    seen.add(f.field);
    if (f.from === "rule" && !f.source) ctx.addIssue({ code: "custom", path: ["fields", i, "source"], message: `${f.key} came from a rule with no source` });
    if (f.from === "given" && (f.source || f.cite)) ctx.addIssue({ code: "custom", path: ["fields", i], message: `${f.key} was given, so it has no rule source` });
    if (f.source === "code" && !f.cite) ctx.addIssue({ code: "custom", path: ["fields", i, "cite"], message: `${f.key} came from a code with no citation` });
    if ((STARTER_FIELDS[f.field].kind === "text") !== (typeof f.value === "string")) ctx.addIssue({ code: "custom", path: ["fields", i, "value"], message: `${f.field} takes ${STARTER_FIELDS[f.field].kind === "text" ? "words" : "a number"}` });
  }
});

/** Problems with a rule table, in words: an empty table, a rule with no or an unknown source, a code rule with no citation, a bad or repeated id, a value of the wrong kind. */
export function starterRuleProblems(rules: readonly unknown[]): string[] {
  const out: string[] = [];
  if (!Array.isArray(rules) || rules.length === 0) return ["A starter needs at least one rule."];
  const seen = new Set<string>();
  for (const [i, raw] of rules.entries()) {
    const r = (raw ?? {}) as Partial<Record<keyof StarterRule, unknown>>;
    const name = typeof r.id === "string" && r.id ? r.id : `Rule ${i + 1}`;
    if (typeof r.id !== "string" || !STARTER_ID_PATTERN.test(r.id) || r.id.length > 80) out.push(`${name}: a rule id is lower case words joined by dots or underscores, such as bay.clear_height.`);
    else if (seen.has(r.id)) out.push(`${name} is in the table twice.`);
    else seen.add(r.id);
    if (r.source === undefined || r.source === null || r.source === "") out.push(`${name} has no source. Say where it comes from: ${STARTER_RULE_SOURCES.join(", ")}.`);
    else if (!(STARTER_RULE_SOURCES as readonly unknown[]).includes(r.source)) out.push(`${name}'s source ${JSON.stringify(r.source)} isn't one of ${STARTER_RULE_SOURCES.join(", ")}.`);
    if (r.source === "code" && (typeof r.cite !== "string" || r.cite.trim().length < 3)) out.push(`${name} comes from a code, so it needs the citation (cite), such as the table building.spaceUses names.`);
    if (r.cite !== undefined && (typeof r.cite !== "string" || r.cite.trim().length < 3 || r.cite.length > 200)) out.push(`${name}'s citation is 3 to 200 characters.`);
    if (r.kind !== "length" && r.kind !== "number" && r.kind !== "text") out.push(`${name} has no value kind (length, number or text).`);
    else if (r.kind === "text" ? typeof r.value !== "string" || r.value.trim() === "" || r.value.length > 200 : typeof r.value !== "number" || !Number.isFinite(r.value)) out.push(`${name}'s value isn't a ${r.kind === "text" ? "word or words" : "finite number"}.`);
    else if (r.kind === "length" && (r.value as number) <= 0) out.push(`${name} is a length, so it must be more than zero.`);
  }
  return out;
}

/** The stamp's text, as stored under `STARTER_TRACE_KEY`. Throws, in words, on a stamp that wouldn't read back. */
export function encodeStarterStamp(stamp: StarterStamp): string {
  const parsed = stampSchema.safeParse(stamp);
  if (!parsed.success) throw new Error(`This starter trace can't be stored: ${parsed.error.issues.map((i) => i.message).join("; ")}.`);
  return JSON.stringify({ v: stamp.v, starter: stamp.starter, fields: stamp.fields.map((f) => ({ field: f.field, key: f.key, from: f.from, ...(f.source ? { source: f.source } : {}), ...(f.cite ? { cite: f.cite } : {}), value: f.value })) });
}

/** An element's stamp, null when it has none, or why it can't be read. */
export function readStarterStamp(el: BimElement): StarterStamp | null | { readonly problem: string } {
  const raw = (el as { values?: Readonly<Record<string, unknown>> }).values?.[STARTER_TRACE_KEY];
  if (raw === undefined) return null;
  if (typeof raw !== "string") return { problem: "its starter trace isn't text" };
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    // not skipped: returns an explicit problem record so callers report the corrupt stamp instead of dropping it
    return { problem: "its starter trace isn't valid JSON" };
  }
  const parsed = stampSchema.safeParse(json);
  if (!parsed.success) {
    const v = (json as { v?: unknown } | null)?.v;
    return { problem: typeof v === "number" && v !== STARTER_TRACE_VERSION ? `its starter trace is version ${v}, which this release doesn't read` : `its starter trace can't be read (${parsed.error.issues[0]?.message ?? "bad shape"})` };
  }
  return parsed.data;
}

/** Extend a trace without discarding earlier provenance or newer metadata. */
export function extendStarterStamp(element: BimElement, next: StarterStamp): string {
  const prior = readStarterStamp(element);
  if (!prior) return encodeStarterStamp(next);
  if ("problem" in prior) throw new Error(prior.problem);
  if (prior.starter !== next.starter) throw new Error(`This element already has a trace from ${prior.starter}. Keep that starter's trace.`);
  const updates = new Map(next.fields.map((field) => [field.field, field]));
  const fields = prior.fields.map((field) => {
    const replacement = updates.get(field.field);
    if (!replacement) return field;
    updates.delete(field.field);
    const { source: _source, cite: _cite, ...retained } = field;
    return { ...retained, ...replacement };
  });
  const merged = { ...prior, fields: [...fields, ...updates.values()] };
  const parsed = stampSchema.safeParse(merged);
  if (!parsed.success) throw new Error("The combined starter trace is invalid.");
  return JSON.stringify(parsed.data);
}

/** The value basis a traced value would carry: a person's value is selected; a firm or code rule a rule of thumb; a bare rule of thumb assumed. */
export function starterValueBasis(f: Pick<StarterStampField, "from" | "source" | "cite" | "key">): ValueBasis {
  if (f.from === "given") return { maturity: "selected", source: { kind: "person", ref: f.key } };
  if (f.source === "code") return { maturity: "rule_of_thumb", source: { kind: "code", ref: f.cite ?? f.key } };
  if (f.source === "firm") return { maturity: "rule_of_thumb", source: { kind: "firm", ref: f.key } };
  return { maturity: "assumed", source: { kind: "rule_of_thumb", ref: f.key } };
}

export type StarterTraceStatus = "as_written" | "changed" | "unreadable";

/** One traced field, written and as it is now. */
export interface StarterTraceEntry {
  readonly starter: string;
  readonly elementId: string;
  readonly elementKind: string;
  readonly field: StarterField;
  /** The rule id, or `given`, as the issue's trace shows it. */
  readonly from: string;
  readonly key: string;
  readonly source: StarterRuleSource | "given";
  readonly cite?: string;
  readonly written: number | string;
  /** The value now, or null when the field can't be read. */
  readonly now: number | string | null;
  readonly status: StarterTraceStatus;
  readonly basis: ValueBasis;
}

/** One rule (or given value) and what it set: how many fields, how many still hold it, how many changed or can't be read. */
export interface StarterTraceRow {
  readonly starter: string;
  readonly key: string;
  readonly from: "given" | "rule";
  readonly source: StarterRuleSource | "given";
  readonly cite?: string;
  readonly value: number | string;
  readonly kind: StarterValueKind;
  /** `wall.height`, … in the order first met. */
  readonly fields: readonly string[];
  readonly set: number;
  readonly asWritten: number;
  readonly changed: number;
  readonly unreadable: number;
  readonly elementIds: readonly string[];
  readonly basis: ValueBasis;
}

export interface StarterTraceRead {
  readonly entries: readonly StarterTraceEntry[];
  readonly rows: readonly StarterTraceRow[];
  /** Elements whose stamp can't be read, by id, in words. They are counted, never dropped. */
  readonly problems: readonly { readonly elementId: string; readonly problem: string }[];
  readonly totals: { readonly elements: number; readonly fields: number; readonly asWritten: number; readonly changed: number; readonly unreadable: number };
}

function same(field: StarterField, written: number | string, now: number | string): boolean {
  if (typeof written === "string" || typeof now === "string") return written === now;
  return STARTER_FIELDS[field].kind === "length" ? Math.abs(now - written) <= STARTER_SAME_WITHIN_MM : now === written;
}

/**
 * Every stamped value in these elements, compared with the element as it is
 * now, and grouped by the rule or given value that set it. `starter` keeps one
 * starter's stamps; an empty string is refused rather than read as "all".
 */
export function readStarterTrace(elements: Readonly<Record<string, BimElement>>, opts: { readonly starter?: string } = {}): StarterTraceRead {
  if (opts.starter !== undefined && !STARTER_ID_PATTERN.test(opts.starter)) throw new Error(`"${opts.starter}" isn't a starter name. Leave starter out to read every starter, or give one such as warehouse_bay.`);
  const entries: StarterTraceEntry[] = [];
  const problems: { elementId: string; problem: string }[] = [];
  const ids = Object.keys(elements).sort();
  const stamped = new Set<string>();
  for (const elementId of ids) {
    const el = elements[elementId];
    if (!el) continue;
    const stamp = readStarterStamp(el);
    if (stamp === null) continue;
    if ("problem" in stamp) {
      problems.push({ elementId, problem: stamp.problem });
      continue;
    }
    if (opts.starter !== undefined && stamp.starter !== opts.starter) continue;
    stamped.add(elementId);
    for (const f of stamp.fields) {
      const now = STARTER_FIELDS[f.field].read(el);
      const status: StarterTraceStatus = now === null ? "unreadable" : same(f.field, f.value, now) ? "as_written" : "changed";
      entries.push({
        starter: stamp.starter, elementId, elementKind: el.kind, field: f.field, from: f.from === "given" ? "given" : f.key, key: f.key,
        source: f.from === "given" || !f.source ? "given" : f.source, ...(f.cite ? { cite: f.cite } : {}), written: f.value, now, status, basis: starterValueBasis(f),
      });
    }
  }
  const groups = new Map<string, { row: Omit<StarterTraceRow, "fields" | "elementIds" | "set" | "asWritten" | "changed" | "unreadable">; fields: string[]; ids: Set<string>; n: Record<StarterTraceStatus, number> }>();
  for (const e of entries) {
    const from = e.source === "given" ? "given" : "rule";
    const k = JSON.stringify([e.starter, e.key, from, e.source, e.cite ?? null, e.written, STARTER_FIELDS[e.field].kind]);
    let g = groups.get(k);
    if (!g) {
      g = { row: { starter: e.starter, key: e.key, from, source: e.source, ...(e.cite ? { cite: e.cite } : {}), value: e.written, kind: STARTER_FIELDS[e.field].kind, basis: e.basis }, fields: [], ids: new Set(), n: { as_written: 0, changed: 0, unreadable: 0 } };
      groups.set(k, g);
    }
    const fieldName = `${e.elementKind}.${e.field}`;
    if (!g.fields.includes(fieldName)) g.fields.push(fieldName);
    g.ids.add(e.elementId);
    g.n[e.status] += 1;
  }
  const rows = [...groups.values()]
    .map(({ row, fields, ids: rowIds, n }): StarterTraceRow => ({ ...row, fields, set: n.as_written + n.changed + n.unreadable, asWritten: n.as_written, changed: n.changed, unreadable: n.unreadable, elementIds: [...rowIds] }))
    .sort((a, b) => a.starter.localeCompare(b.starter) || a.key.localeCompare(b.key) || (a.from === b.from ? 0 : a.from === "given" ? -1 : 1));
  const count = (s: StarterTraceStatus) => entries.filter((e) => e.status === s).length;
  return { entries, rows, problems, totals: { elements: stamped.size, fields: entries.length, asWritten: count("as_written"), changed: count("changed"), unreadable: count("unreadable") } };
}

/** A traced value as a sheet prints it: a length in the model's units, else as stored. */
export function starterValueText(value: number | string, kind: StarterValueKind, units: ReturnType<typeof unitSystemOf>): string {
  if (typeof value === "string") return value;
  return kind === "length" ? lengthText(value, units) : String(value);
}

const SOURCE_WORDS: Readonly<Record<StarterRuleSource | "given", string>> = { given: "GIVEN", firm: "FIRM", code: "CODE", rule_of_thumb: "RULE OF THUMB" };

const template: FormTemplate = {
  name: "Starter rule trace", title: "Starter rule trace", header: { columns: 1, fields: [] }, notes: [],
  body: { layout: "rows", columns: [
    { heading: "RULE OR GIVEN VALUE", value: "{key}", widthMm: 38, align: "left" },
    { heading: "FROM", value: "{from}", widthMm: 46, align: "left" },
    { heading: "VALUE", value: "{value}", widthMm: 22 },
    { heading: "SETS", value: "{fields}", widthMm: 46, align: "left" },
    { heading: "SET", value: "{set}", widthMm: 10 },
    { heading: "AS WRITTEN", value: "{as_written}", widthMm: 18 },
    { heading: "CHANGED", value: "{changed}", widthMm: 16 },
    { heading: "CAN'T READ", value: "{unreadable}", widthMm: 18 },
    { heading: "BASIS", value: "{basis}", widthMm: 24 },
  ] },
};

/**
 * The live rule trace (`architecture.starter_trace`): one row per rule or
 * given value, what it set, and how many of those values the model still
 * holds. Evaluated from the stamps on every revision, so editing a traced
 * wall's height moves it from AS WRITTEN to CHANGED, and undo moves it back.
 */
export const STARTER_TRACE_FORM: FormScheduleDef = {
  kind: "architecture.starter_trace", label: template.name, template,
  readOnlyHint: "Each row is read from the starter's stamps and the elements as they are now. Edit the elements to change it.",
  evaluate(model, def) {
    const units = unitSystemOf(model as Partial<ModelState>);
    const read = readStarterTrace(model.elements);
    if (read.entries.length === 0 && read.problems.length === 0) return formScheduleSupport.empty(def, "STARTER RULE TRACE", "No element in this model was written by a starter.");
    const rows = read.rows.map((r) => {
      const cells: Readonly<Record<string, string>> = {
        key: r.key,
        from: r.from === "given" ? "GIVEN BY THE PERSON" : `${SOURCE_WORDS[r.source]}${r.cite ? `: ${r.cite}` : ""}`,
        value: starterValueText(r.value, r.kind, units),
        fields: r.fields.join(", "),
        set: String(r.set), as_written: String(r.asWritten), changed: String(r.changed), unreadable: String(r.unreadable),
        basis: r.basis.maturity.replace(/_/g, " "),
      };
      return { ids: r.elementIds, value: (key: string) => cells[key] ?? "" };
    });
    const form = formScheduleSupport.listForm(model, def, rows);
    const starters = [...new Set(read.rows.map((r) => r.starter))];
    const t = read.totals;
    const footer = [
      `${t.fields} values on ${t.elements} elements: ${t.asWritten} as written, ${t.changed} changed since${t.unreadable ? `, ${t.unreadable} can't be read` : ""}.`,
      ...read.problems.map((p) => `${p.elementId}: ${p.problem}.`),
      ...read.entries.filter((e) => e.status === "unreadable").map((e) => `${e.elementId}: its ${e.field} can't be read.`),
      "Basis is what each value would carry; it isn't stored until every peer reads value bases.",
    ].join(" ");
    return { ...form, title: `${form.title} — ${starters.join(", ") || "unreadable stamps"}`, footer };
  },
};

/** Opt-in pre-issue lint rule flagging unconfirmed starter rule-of-thumb / assumed values. */
export const STARTER_ASSUMED_VALUES_RULE = "starter-assumed-values";

/** One unconfirmed value still at `rule_of_thumb` or `assumed` before issue. */
export interface UnconfirmedStarterValue {
  readonly elementId: string;
  readonly elementKind: string;
  /** The starter that stamped the element, or null for a direct `valueBasis` entry on an unstamped element. */
  readonly starter: string | null;
  readonly field: string;
  readonly key: string;
  readonly text: string;
  readonly source: StarterRuleSource | "value_basis";
  readonly cite?: string;
  readonly basis: ValueBasis;
  readonly reason: string;
}

export interface UnconfirmedStarterValuesOptions {
  /** Keep only one starter's stamped elements. An empty string is refused rather than read as all. */
  readonly starter?: string;
  /** Which starter rule sources to flag. Defaults to `["rule_of_thumb"]` (leaves `given`, `firm`, and `code` unflagged). */
  readonly sources?: readonly StarterRuleSource[];
  /** Include direct `element.valueBasis` entries whose maturity is `assumed` or `rule_of_thumb`. Defaults to `true`. */
  readonly includeValueBasis?: boolean;
}

export interface UnconfirmedStarterValuesReport {
  readonly items: readonly UnconfirmedStarterValue[];
  /** Elements whose starter stamp can't be read, by id, in words. Counted, never dropped. */
  readonly problems: readonly { readonly elementId: string; readonly problem: string }[];
  readonly totals: {
    readonly total: number;
    readonly elements: number;
    readonly byStarter: Readonly<Record<string, number>>;
    readonly bySource: Readonly<Record<string, number>>;
    readonly byMaturity: Readonly<Record<string, number>>;
  };
}

const DEFAULT_FLAGGED_SOURCES: readonly StarterRuleSource[] = ["rule_of_thumb"];

function formatRawValue(raw: unknown): string {
  if (raw === undefined || raw === null) return "(value not stored)";
  if (typeof raw === "string" || typeof raw === "number" || typeof raw === "boolean") return String(raw);
  return JSON.stringify(raw);
}

function unconfirmedReason(
  starter: string | null,
  key: string,
  source: StarterRuleSource | "value_basis",
  basis: ValueBasis,
  cite?: string,
): string {
  if (source === "value_basis") {
    const label = basis.maturity === "assumed" ? "assumed" : "rule_of_thumb";
    return `Recorded value basis for "${key}" is still ${label}; confirm before issue.`;
  }
  const where = starter ? `starter ${starter}` : "a starter";
  if (source === "rule_of_thumb") {
    return `Set by rule of thumb (${key}) in ${where}; still at its default value (${basis.maturity}) and needs confirmation before issue.`;
  }
  if (source === "code") {
    return `Set by code rule (${key}${cite ? `, ${cite}` : ""}) in ${where}; still at its default value (${basis.maturity}).`;
  }
  return `Set by firm rule (${key}) in ${where}; still at its default value (${basis.maturity}).`;
}

function sortedCounts(map: ReadonlyMap<string, number>): Readonly<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const key of [...map.keys()].sort()) out[key] = map.get(key) ?? 0;
  return out;
}

/**
 * Pre-issue check listing every value still at `assumed` or `rule_of_thumb`:
 * scans stamped starter trace fields (excluding `given`, `firm`, and `code` by
 * default, and excluding any field a person has since changed beyond
 * `STARTER_SAME_WITHIN_MM`) and any recorded `element.valueBasis` entries still
 * at `assumed` or `rule_of_thumb`. Unreadable starter stamps are reported in
 * `problems`, never dropped.
 */
export function checkUnconfirmedStarterValues(
  model: Pick<ModelState, "elements"> & Partial<ModelState>,
  opts: UnconfirmedStarterValuesOptions = {},
): UnconfirmedStarterValuesReport {
  if (opts.starter !== undefined && !STARTER_ID_PATTERN.test(opts.starter)) {
    throw new Error(`"${opts.starter}" isn't a starter name. Leave starter out to check every starter, or give one such as warehouse_bay.`);
  }
  const rawSources = opts.sources ?? DEFAULT_FLAGGED_SOURCES;
  for (const src of rawSources) {
    if (!(STARTER_RULE_SOURCES as readonly unknown[]).includes(src)) {
      throw new Error(`Unknown starter source ${JSON.stringify(src)}. Use one of ${STARTER_RULE_SOURCES.join(", ")}.`);
    }
  }
  const flaggedSources = new Set<StarterRuleSource>(rawSources);
  const includeValueBasis = opts.includeValueBasis ?? true;
  const units = unitSystemOf(model);
  const trace = readStarterTrace(model.elements, opts.starter !== undefined ? { starter: opts.starter } : {});
  const items: UnconfirmedStarterValue[] = [];
  const seen = new Set<string>();

  for (const e of trace.entries) {
    // Only still-default values are unconfirmed; values overridden by a person (`given`) or edited since (`changed`) are excluded.
    if (e.status !== "as_written") continue;
    if (e.source === "given" || !flaggedSources.has(e.source)) continue;
    const text = starterValueText(e.written, STARTER_FIELDS[e.field].kind, units);
    seen.add(`${e.elementId}\0${e.field}`);
    items.push({
      elementId: e.elementId,
      elementKind: e.elementKind,
      starter: e.starter,
      field: e.field,
      key: e.key,
      text,
      source: e.source,
      ...(e.cite ? { cite: e.cite } : {}),
      basis: e.basis,
      reason: unconfirmedReason(e.starter, e.key, e.source, e.basis, e.cite),
    });
  }

  if (includeValueBasis) {
    const ids = Object.keys(model.elements).sort();
    for (const elementId of ids) {
      const el = model.elements[elementId];
      if (!el) continue;
      const rawBasisMap = (el as { valueBasis?: Readonly<Record<string, unknown>> }).valueBasis;
      if (!rawBasisMap || typeof rawBasisMap !== "object") continue;
      const stamp = readStarterStamp(el);
      const starterName = stamp && !("problem" in stamp) ? stamp.starter : null;
      if (opts.starter !== undefined && starterName !== opts.starter) continue;
      const values = (el as { values?: Readonly<Record<string, unknown>> }).values;
      for (const paramKey of Object.keys(rawBasisMap).sort()) {
        if (seen.has(`${elementId}\0${paramKey}`)) continue;
        const basis = readStoredBasis(rawBasisMap[paramKey]);
        if (!basis || (basis.maturity !== "assumed" && basis.maturity !== "rule_of_thumb")) continue;
        const key = basis.source?.ref ?? paramKey;
        const text = formatRawValue(values?.[paramKey]);
        items.push({
          elementId,
          elementKind: el.kind,
          starter: starterName,
          field: paramKey,
          key,
          text,
          source: "value_basis",
          basis,
          reason: unconfirmedReason(starterName, key, "value_basis", basis),
        });
      }
    }
  }

  items.sort((a, b) =>
    (a.starter ?? "").localeCompare(b.starter ?? "")
    || a.elementId.localeCompare(b.elementId)
    || a.field.localeCompare(b.field)
    || a.key.localeCompare(b.key),
  );

  const byStarter = new Map<string, number>();
  const bySource = new Map<string, number>();
  const byMaturity = new Map<string, number>();
  const elementIds = new Set<string>();
  for (const item of items) {
    elementIds.add(item.elementId);
    const sKey = item.starter ?? "(none)";
    byStarter.set(sKey, (byStarter.get(sKey) ?? 0) + 1);
    bySource.set(item.source, (bySource.get(item.source) ?? 0) + 1);
    byMaturity.set(item.basis.maturity, (byMaturity.get(item.basis.maturity) ?? 0) + 1);
  }

  return {
    items,
    problems: trace.problems,
    totals: {
      total: items.length,
      elements: elementIds.size,
      byStarter: sortedCounts(byStarter),
      bySource: sortedCounts(bySource),
      byMaturity: sortedCounts(byMaturity),
    },
  };
}

function elementPointMm(el: BimElement): { readonly x: number; readonly y: number } {
  if (el.kind === "wall") return { x: (el.start.x + el.end.x) / 2, y: (el.start.y + el.end.y) / 2 };
  if (el.kind === "opening" || el.kind === "column" || el.kind === "part") return { x: el.position.x, y: el.position.y };
  if (el.kind === "slab" || el.kind === "ceiling") {
    const p = el.outline[0];
    if (p) return p;
  }
  if (el.kind === "space" && el.bounds.kind === "outline") {
    const p = el.bounds.outline[0];
    if (p) return p;
  }
  return { x: 0, y: 0 };
}

/**
 * Opt-in pre-issue lint rule (`offByDefault: true`): reports every starter
 * `rule_of_thumb` default and recorded `assumed` / `rule_of_thumb` value basis
 * that has not been overridden or edited away from its default.
 */
export const starterAssumedValuesRule: RuleDef = {
  id: STARTER_ASSUMED_VALUES_RULE,
  version: 1,
  title: "Starter rule-of-thumb or assumed value not confirmed before issue",
  pack: "architecture",
  offByDefault: true,
  rank: 1298,
  severity: "warning",
  scope: "element",
  kinds: ["wall", "opening", "column", "space", "slab", "ceiling", "part"],
  run(ctx, el) {
    const check = checkUnconfirmedStarterValues({ ...ctx.model, elements: { [el.id]: el } });
    for (const p of check.problems) {
      emitNotChecked(ctx, STARTER_ASSUMED_VALUES_RULE, el.id, `${ctx.name(el.id)} starter trace could not be checked`, p.problem);
    }
    if (check.items.length === 0) return;
    const pt = elementPointMm(el);
    const level = ctx.levelNameOf(el);
    const zMm = elementLevel(ctx.model.elements, el)?.elevationMm ?? ctx.elevationOfLevel(level) ?? 0;
    for (const item of check.items) {
      ctx.emit({
        rule: STARTER_ASSUMED_VALUES_RULE,
        severity: "warning",
        elementIds: [el.id],
        subject: `${item.field}:${item.key}`,
        message: clip(`${ctx.name(el.id)} (${item.field} = ${item.text}): ${item.reason}`, 240),
        at: { level, x_ft: feet(pt.x, 5), y_ft: feet(pt.y, 5), z_ft: feet(zMm, 5) },
      });
    }
  },
};
