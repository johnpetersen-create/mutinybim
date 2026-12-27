import { parseJurisdiction } from "../jurisdiction";
import { registerSchemaStep, schemaSteps, stepAllowed, type SchemaStep } from "../schema-version/registry";
import type { BimElement } from "../types";
import { filterPrivateNotesFor } from "./record-bedrock";
import {
  GRAPH_DETERMINATIONS_FEATURE,
  GRAPH_REQUIREMENT_STATES_FEATURE,
  GRAPH_RULES_FEATURE,
  type DeterminationBody,
  type DeterminationElement,
  type InputRef,
  type ObservationBody,
  type ObservationElement,
  type RequirementStateBody,
  type RequirementStateElement,
  type RuleElement,
  type RuleRecord,
  KNOWN_REQUIREMENT_ANCHORS,
  KNOWN_REQUIREMENT_COMPARES,
  KNOWN_RULE_VERIFICATIONS,
} from "./types";
import { isRecord, readStored, type MayLack, type ReadResult } from "../stored-record";

/**
 * Graph records as this release reads and gates them (contract 1.4.0).
 *
 * Readers are tolerant: a field, kind, status or key this release doesn't
 * know is kept (the stored record is returned as it was, never rewritten
 * here), and a record that isn't one at all is refused with the reason.
 * Writers are strict: `determination`, `rule` and `requirement_state` records
 * are stored only when the peers advertise `graph:determinations`,
 * `graph:rules` and `graph:requirement_states`. Each feature is a gated
 * record step on its kind, so it joins `gatedRecordFeatures()` and every
 * client and server of this release advertises it. `graph:observations` has
 * no step: no peer of this release advertises it, so nothing writes one.
 *
 * The steps have no per-record upgrade (records are never rewritten in bulk),
 * and every stored graph record already reads at the step's version.
 */

const step = (kind: "determination" | "rule" | "requirement_state", feature: string): SchemaStep => ({ kind, from: 1, to: 2, name: `graph-${kind}`, feature, detect: () => false });

export const DETERMINATION_RECORD_STEP = step("determination", GRAPH_DETERMINATIONS_FEATURE);
export const DETERMINATION_EVIDENCE_STEP: SchemaStep = { kind: "determination", from: 2, to: 3, name: "determination-document-evidence", feature: "graph:document_evidence", detect: () => false };
export const RULE_RECORD_STEP = step("rule", GRAPH_RULES_FEATURE);
export const REQUIREMENT_STATE_RECORD_STEP = step("requirement_state", GRAPH_REQUIREMENT_STATES_FEATURE);

for (const s of [DETERMINATION_RECORD_STEP, DETERMINATION_EVIDENCE_STEP, RULE_RECORD_STEP, REQUIREMENT_STATE_RECORD_STEP]) {
  if (!schemaSteps(s.kind).some((x) => x.name === s.name)) registerSchemaStep(s);
}

/** Whether the command being decided may store a determination (the peers read `graph:determinations`). */
export function determinationsWritable(): boolean {
  return stepAllowed(DETERMINATION_RECORD_STEP);
}

export function determinationEvidenceWritable(): boolean {
  return stepAllowed(DETERMINATION_EVIDENCE_STEP);
}

/** Whether the command being decided may store a local rule (the peers read `graph:rules`). */
export function rulesWritable(): boolean {
  return stepAllowed(RULE_RECORD_STEP);
}

/** Whether the command being decided may store a requirement state (the peers read `graph:requirement_states`). */
export function requirementStatesWritable(): boolean {
  return stepAllowed(REQUIREMENT_STATE_RECORD_STEP);
}

// ── tolerant readers ───────────────────────────────────────────────────────

export type { ReadResult };

type Raw = Readonly<Record<string, unknown>>;

const isText = (v: unknown): v is string => typeof v === "string";
const isScalar = (v: unknown): v is number | string | boolean => typeof v === "string" || typeof v === "boolean" || (typeof v === "number" && Number.isFinite(v));
const texts = (v: unknown): v is readonly string[] => Array.isArray(v) && Array.from(v).every(isText);

function bad<T>(reason: string): ReadResult<T> {
  return { ok: false, reason };
}

function readInputs(raw: unknown): readonly InputRef[] | null {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) return null;
  const out: InputRef[] = [];
  for (const i of raw) {
    if (!isRecord(i) || !isText(i.key)) return null;
    out.push({ ...i, key: i.key } as InputRef);
  }
  return out;
}

/** A stored determination body, checked; unknown fields kept. */
export function readDeterminationBody(raw: unknown): ReadResult<DeterminationBody> {
  if (!isRecord(raw)) return bad("a determination must be an object");
  const subject = raw.subject;
  if (!isRecord(subject) || !isText(subject.kind)) return bad("a determination needs a subject with a kind");
  if (subject.id !== undefined && !isText(subject.id)) return bad("a determination's subject id must be text");
  if (!isText(raw.key) || raw.key.length === 0) return bad("a determination needs a key");
  if (!isScalar(raw.value)) return bad(`determination ${raw.key} needs a value that is a number, text or yes/no`);
  const inputs = readInputs(raw.inputs);
  if (!inputs) return bad(`determination ${raw.key} has inputs that aren't { key, … }`);
  if (!isText(raw.reasoning)) return bad(`determination ${raw.key} needs its reasoning in words`);
  if (raw.title !== undefined && !isText(raw.title)) return bad(`determination ${raw.key}'s title must be text`);
  if (raw.publicNote !== undefined && !isText(raw.publicNote)) return bad(`determination ${raw.key}'s publicNote must be text`);
  if (raw.privateNote !== undefined && !isText(raw.privateNote)) return bad(`determination ${raw.key}'s privateNote must be text`);
  if (!isText(raw.decidedBy)) return bad(`determination ${raw.key} needs who decided it`);
  if (!isText(raw.confidence) || !isText(raw.status)) return bad(`determination ${raw.key} needs a confidence and a status`);
  return { ok: true, value: { ...raw, inputs } as DeterminationBody };
}

/** Strips org/team-scoped `privateNote` before public exports, shared snapshots, or external notices. */
export function stripPrivateNotes<T extends { readonly privateNote?: string }>(record: T): Omit<T, "privateNote"> {
  if (!("privateNote" in record)) return record;
  const { privateNote: _privateNote, ...pub } = record;
  return pub;
}

/** Returns a copy of a determination record with any org-scoped `privateNote` removed for public exports/snapshots. */
export function publicDeterminationElement(el: DeterminationElement): DeterminationElement {
  if (el.determination.privateNote === undefined) return el;
  return { ...el, determination: stripPrivateNotes(el.determination) };
}

/**
 * Returns any supported record (`determination`, `rule`, `requirement_state`,
 * `question`, `question_answer`, `submittal`, `divergence`, `construction_stage`,
 * `issued_artifact`) with private notes filtered fail-closed:
 * - No `readerPartyId` → strips ALL `privateNote` and `privateNotes`.
 * - With `readerPartyId` → keeps ONLY `privateNotes` matching that party.
 */
export function withoutPrivateNote(el: BimElement, readerPartyId?: string | null): BimElement {
  return filterPrivateNotesFor(el, readerPartyId);
}

export function isDeterminationRecord(el: { readonly kind: string } | undefined): el is DeterminationElement {
  return el !== undefined && el.kind === "determination" && readDeterminationBody((el as Raw).determination).ok;
}

export function isRequirementStateRecord(el: { readonly kind: string } | undefined): el is RequirementStateElement {
  return el !== undefined && el.kind === "requirement_state" && readRequirementStateBody((el as Raw).state).ok;
}

/** Why a stored value isn't an observation body, or null. */
function observationProblem(raw: unknown): string | null {
  if (!isRecord(raw)) return "an observation must be an object";
  const subject = raw.subject;
  if (!isRecord(subject) || !isText(subject.kind)) return "an observation needs a subject with a kind";
  if (!isText(raw.observedBy) || !isText(raw.at)) return "an observation needs who observed it and when";
  if (!isText(raw.result)) return "an observation needs a result";
  if (raw.note !== undefined && !isText(raw.note)) return "an observation's note must be text";
  if (raw.attachments !== undefined && !Array.isArray(raw.attachments)) return "an observation's attachments must be a list";
  return null;
}

/**
 * A stored observation body (reserved, `graph:observations`), checked; unknown
 * fields kept. Reader only: no peer of this release advertises the feature, so
 * no command of this release writes one; a newer peer's observations survive.
 */
export function readObservationBody(raw: unknown): ReadResult<ObservationBody> {
  const read = readStored<MayLack<ObservationBody, "note" | "attachments">>(raw, observationProblem);
  return read.ok ? { ok: true, value: { note: "", attachments: [], ...read.value } } : read;
}

export function isObservationRecord(el: { readonly kind: string } | undefined): el is ObservationElement {
  return el !== undefined && el.kind === "observation" && readObservationBody((el as Raw).observation).ok;
}

/** Whether the command being decided may store an observation: never in this release (the feature is reserved). */
export function observationsWritable(): boolean {
  return false;
}

export function isRuleRecordElement(el: { readonly kind: string } | undefined): el is RuleElement {
  return el !== undefined && el.kind === "rule" && readRuleRecord((el as Raw).rule).ok;
}

/** Why a stored value isn't a requirement state, or null. */
function requirementStateProblem(raw: unknown): string | null {
  if (!isRecord(raw)) return "a requirement state must be an object";
  if (!isText(raw.requirementId) || raw.requirementId.length === 0) return "a requirement state names its requirement";
  if (!isText(raw.status)) return `the state of ${raw.requirementId} needs a status`;
  if (raw.value !== undefined && !isScalar(raw.value)) return `the state of ${raw.requirementId} has a value that isn't a number, text or yes/no`;
  if (!isText(raw.reason) || !isText(raw.by)) return `the state of ${raw.requirementId} needs a reason and who set it`;
  if (raw.publicNote !== undefined && !isText(raw.publicNote)) return `the state of ${raw.requirementId}'s publicNote must be text`;
  if (raw.privateNote !== undefined && !isText(raw.privateNote)) return `the state of ${raw.requirementId}'s privateNote must be text`;
  return null;
}

/** A stored requirement state, checked; unknown fields kept. */
export function readRequirementStateBody(raw: unknown): ReadResult<RequirementStateBody> {
  return readStored(raw, requirementStateProblem);
}

/**
 * One thing wrong with a rule: `path` is the field, dotted from the rule
 * (`citation.section`, `produces[0].unit`), `need` says what goes there, and
 * `message` is the sentence a reader that stops at the first problem gives.
 */
export interface RuleProblem {
  readonly path: string;
  readonly need: string;
  readonly message: string;
}

type Problems = RuleProblem[];

const TEXT = "text";

function applicabilityProblems(raw: unknown, id: string, out: Problems): void {
  if (raw === undefined) return;
  if (!isRecord(raw)) {
    out.push({ path: "applies", need: "an object { jurisdiction?, editions?, occupancy?, spaceUses?, classes?, when? }", message: `rule ${id}'s applicability must be an object` });
    return;
  }
  for (const k of ["jurisdiction", "editions", "occupancy", "spaceUses", "classes"] as const) {
    if (raw[k] !== undefined && !texts(raw[k])) out.push({ path: `applies.${k}`, need: "a list of text", message: `rule ${id}'s ${k} must be a list of text` });
  }
  if (raw.when !== undefined && !isText(raw.when)) out.push({ path: "applies.when", need: "a formula (text)", message: `rule ${id}'s when must be a formula` });
}

const TEMPLATE_NEEDS = {
  anchor: `text: ${KNOWN_REQUIREMENT_ANCHORS.map((a) => `"${a}"`).join(", ")}`,
  value: 'a formula (text), such as "36" or "{param.width}"',
  unit: "a unit code (text)",
  compare: `text: ${KNOWN_REQUIREMENT_COMPARES.map((c) => `"${c}"`).join(", ")}`,
} as const;

function templateProblems(raw: unknown, id: string, at: string, out: Problems): void {
  if (!isRecord(raw)) {
    out.push({ path: at, need: "a requirement { key, anchor, value, unit, compare, delivered? }", message: `rule ${id} produces something that isn't a requirement` });
    return;
  }
  const key = isText(raw.key) && raw.key.length > 0 ? raw.key : null;
  if (key === null) out.push({ path: `${at}.key`, need: TEXT, message: `rule ${id} produces a requirement with no key` });
  const named = key ?? at;
  for (const k of ["anchor", "value", "unit", "compare"] as const) if (!isText(raw[k])) out.push({ path: `${at}.${k}`, need: TEMPLATE_NEEDS[k], message: `rule ${id}'s ${named} needs ${k}` });
  if (raw.delivered !== undefined && !isText(raw.delivered)) out.push({ path: `${at}.delivered`, need: "an input key (text)", message: `rule ${id}'s ${named} delivered must be an input key` });
}

function tableProblems(raw: unknown, id: string, at: string, out: Problems): void {
  if (!isRecord(raw) || !isText(raw.id) || !texts(raw.columns) || !Array.isArray(raw.rows)) {
    out.push({ path: at, need: "a table { id, columns, rows }", message: `rule ${id} has a table that isn't { id, columns, rows }` });
    return;
  }
  const cells = (row: unknown) => Array.isArray(row) && Array.from(row).every((c) => typeof c === "string" || (typeof c === "number" && Number.isFinite(c)));
  if (!Array.from(raw.rows).every(cells)) out.push({ path: `${at}.rows`, need: "rows of numbers and labels", message: `rule ${id}'s table ${raw.id} has a row that isn't numbers and labels` });
}

function effectProblems(raw: unknown, id: string, at: string, out: Problems): void {
  if (!isRecord(raw) || !isText(raw.target) || !isText(raw.value) || !isText(raw.cause) || !isText(raw.effect)) out.push({ path: at, need: "an effect { target, effect, value, cause }", message: `rule ${id} has an effect that isn't { target, effect, value, cause }` });
}

function acceptedValueProblems(raw: unknown, id: string, at: string, out: Problems): void {
  if (!isRecord(raw) || !isText(raw.key) || !(raw.anchorId === null || isText(raw.anchorId)) || !isScalar(raw.value) || !isText(raw.reason)) {
    out.push({ path: at, need: "{ key, anchorId, value, reason, unit? }", message: `rule ${id} has an accepted value that isn't { key, anchorId, value, reason }` });
  } else if (raw.unit !== undefined && !isText(raw.unit)) {
    out.push({ path: `${at}.unit`, need: TEXT, message: `rule ${id}'s accepted value for ${raw.key} has a unit that isn't text` });
  }
}

function parameterProblems(raw: unknown, id: string, out: Problems): void {
  if (raw === undefined) return;
  if (!isRecord(raw)) {
    out.push({ path: "parameters", need: "an object", message: `rule ${id}'s parameters must be an object` });
    return;
  }
  for (const [k, v] of Object.entries(raw)) {
    const ok = typeof v === "string" || typeof v === "boolean" || (isRecord(v) && typeof v.value === "number" && Number.isFinite(v.value) && isText(v.unit));
    if (!ok) out.push({ path: `parameters.${k}`, need: "text, yes/no or { value, unit }", message: `rule ${id}'s parameter ${k} must be text, yes/no or { value, unit }` });
  }
}

/** A list field that is optional: each item checked by `item` at `<path>[i]`. */
function listProblems(raw: unknown, path: string, notList: string, out: Problems, item: (v: unknown, at: string) => void): void {
  if (raw === undefined) return;
  if (!Array.isArray(raw)) out.push({ path, need: "a list", message: notList });
  else for (const [i, v] of raw.entries()) item(v, `${path}[${i}]`);
}

/** The round 10 (C10) pin fields on a rule and its citation, when present: wrong only when malformed. */
function ruleVersionProblems(raw: Raw, c: Raw | null, id: string, out: Problems): void {
  if (raw.ruleVersion !== undefined && (!isText(raw.ruleVersion) || raw.ruleVersion.trim().length === 0 || raw.ruleVersion.length > 64)) out.push({ path: "ruleVersion", need: "short text", message: `rule ${id}'s ruleVersion must be short text ("3", "2026-11-04")` });
  if (raw.correctedAt !== undefined && !isText(raw.correctedAt)) out.push({ path: "correctedAt", need: "a date (text)", message: `rule ${id}'s correctedAt must be a date` });
  if (raw.carriedForward !== undefined) {
    const ok = Array.isArray(raw.carriedForward) && Array.from(raw.carriedForward).every((f) => isRecord(f) && isText(f.fromEdition) && (f.fromSection === undefined || isText(f.fromSection)));
    if (!ok) out.push({ path: "carriedForward", need: "a list of { fromEdition, fromSection? }", message: `rule ${id}'s carriedForward must be a list of { fromEdition, fromSection? }` });
  }
  if (c === null) return;
  if (c.jurisdictionId !== undefined && parseJurisdiction(c.jurisdictionId) === null) out.push({ path: "citation.jurisdictionId", need: "{ country, subdivision?, locality?, authority? }", message: `rule ${id}'s citation names a jurisdiction that isn't { country, subdivision?, locality?, authority? }` });
  if (c.adoptedAs !== undefined && !isText(c.adoptedAs)) out.push({ path: "citation.adoptedAs", need: TEXT, message: `rule ${id}'s citation adoptedAs must be text` });
  if (c.amendment !== undefined && !(isRecord(c.amendment) && isText(c.amendment.id) && isText(c.amendment.version))) out.push({ path: "citation.amendment", need: "{ id, version }", message: `rule ${id}'s citation amendment must be { id, version }` });
}

/** A rule's `appliesAt` (round 11), when present: wrong only when malformed. */
function appliesAtProblems(raw: unknown, id: string, out: Problems): void {
  if (raw === undefined) return;
  if (!isRecord(raw)) {
    out.push({ path: "appliesAt", need: "{ stages?, anchors? }", message: `rule ${id}'s appliesAt must be { stages?, anchors? }` });
    return;
  }
  if (raw.stages !== undefined && !texts(raw.stages)) out.push({ path: "appliesAt.stages", need: "a list of stage ids", message: `rule ${id}'s appliesAt stages must be a list of stage ids` });
  if (raw.anchors !== undefined) {
    const ok = Array.isArray(raw.anchors) && Array.from(raw.anchors).every((a) => isRecord(a) && isText(a.kind) && (a.id === null || isText(a.id)));
    if (!ok) out.push({ path: "appliesAt.anchors", need: "a list of { kind, id }", message: `rule ${id}'s appliesAt anchors must be a list of { kind, id }` });
  }
}

/**
 * Everything wrong with a rule as a source supplies it, in one pass and in
 * the order a reader checks it: each missing or malformed field by its path.
 * Empty when the rule has what the engine needs to evaluate and cite it.
 * Unknown fields are never a problem (they are kept).
 */
export function ruleRecordProblems(raw: unknown): readonly RuleProblem[] {
  if (!isRecord(raw)) return [{ path: "rule", need: "an object", message: "a rule must be an object" }];
  const out: Problems = [];
  const hasId = isText(raw.ruleId) && raw.ruleId.length > 0;
  if (!hasId) out.push({ path: "ruleId", need: TEXT, message: "a rule needs a ruleId" });
  const id = isText(raw.ruleId) && raw.ruleId.length > 0 ? raw.ruleId : "without a ruleId";
  if (!isText(raw.provider) || raw.provider.length === 0) out.push({ path: "provider", need: TEXT, message: `rule ${id} needs its provider` });
  const c = isRecord(raw.citation) ? raw.citation : null;
  for (const k of ["instrument", "edition", "section"] as const) {
    if (!isText(c?.[k])) out.push({ path: `citation.${k}`, need: TEXT, message: `rule ${id} needs a citation with instrument, edition and section` });
  }
  for (const k of ["title", "summary", "discipline"] as const) {
    if (!isText(raw[k])) out.push({ path: k, need: TEXT, message: `rule ${id} needs a title, a summary and a discipline` });
  }
  applicabilityProblems(raw.applies, id, out);
  if (!texts(raw.reads)) out.push({ path: "reads", need: "a list of input keys (text; may be empty)", message: `rule ${id}'s reads must be a list of input keys` });
  if (!Array.isArray(raw.produces)) out.push({ path: "produces", need: "a list of requirements { key, anchor, value, unit, compare } (may be empty)", message: `rule ${id}'s produces must be a list` });
  else for (const [i, t] of raw.produces.entries()) templateProblems(t, id, `produces[${i}]`, out);
  parameterProblems(raw.parameters, id, out);
  listProblems(raw.tables, "tables", `rule ${id}'s tables must be a list`, out, (t, at) => tableProblems(t, id, at, out));
  listProblems(raw.relaxes, "relaxes", `rule ${id}'s effects must be a list`, out, (e, at) => effectProblems(e, id, at, out));
  listProblems(raw.acceptedValues, "acceptedValues", `rule ${id}'s accepted values must be a list`, out, (a, at) => acceptedValueProblems(a, id, at, out));
  const v = raw.verification;
  if (!isRecord(v) || !isText(v.status)) out.push({ path: "verification.status", need: `text, as verification: { status: "proposed" } (one of ${KNOWN_RULE_VERIFICATIONS.join(", ")})`, message: `rule ${id} needs a verification status` });
  ruleVersionProblems(raw, c, id, out);
  appliesAtProblems(raw.appliesAt, id, out);
  return out;
}

/**
 * A rule as any source supplies it (a local `rule` record, an add-on row, a
 * host snapshot), checked; unknown fields kept. Refused, with the first
 * reason, when it lacks what the engine needs to evaluate or cite it
 * (`ruleRecordProblems` lists them all).
 */
export function readRuleRecord(raw: unknown): ReadResult<RuleRecord> {
  const read = readStored<MayLack<RuleRecord, "applies">>(raw, (v) => ruleRecordProblems(v)[0]?.message ?? null);
  if (!read.ok) return read;
  const rule = read.value;
  return { ok: true, value: { ...rule, applies: rule.applies ?? {}, produces: [...rule.produces] } };
}

/** The body a graph record carries, by kind, or null for any other element. */
export function graphRecordKind(el: BimElement | undefined): "determination" | "rule" | "requirement_state" | "observation" | null {
  if (!el) return null;
  return el.kind === "determination" || el.kind === "rule" || el.kind === "requirement_state" || el.kind === "observation" ? el.kind : null;
}
