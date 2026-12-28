import { authorWords } from "../authorship/author";
import { elementCoordinationTrace, sheetsShowingElements, type ElementCoordinationTrace, type SheetElementMatch } from "../graph/coordination-trace";
import { linksOfRecord } from "../graph/record-bedrock";
import { isDeterminationRecord } from "../graph/records";
import type { DeterminationElement } from "../graph/types";
import { activePackSet, withModelStatePacks } from "../packs/scope";
import { allQuestions } from "../questions/question-index";
import type { Question } from "../questions/types";
import { isLiveElement, recordsOfKinds } from "../store";
import type { ModelState } from "../types";
import { RETRACTED_ACTION, type FindingDisposition } from "./disposition";
import { dispositionIndex, type DispositionIndex } from "./record";
import { findingSourceKindOf, type FindingRef } from "./ref";
import "./sources/builtin";
import { FINDING_SOURCE_POINT, type FindingSourceRow } from "./sources/point";
import { dispositionActionWords, dispositionInForce, dispositionStanding, MAIN_VIEW, type LineageView, type StandingOptions } from "./standing";

/**
 * The finding ledger as a trace (#2261): for some elements, each finding
 * about them and where it stands on this copy (open, accepted, waived,
 * deferred, overridden), who decided, when and why, and the questions and
 * determinations it links to. Read only: deciding stays a person's act
 * (`record_finding_disposition`).
 *
 * Three ways a finding reaches the list: a source in the set in force
 * reports it now; a host producer's findings are given (the script's clash
 * check: `lint_rule`); or only a decision on it is on file, and the finding id
 * names one of the elements (`lint_rule:clash-hard:<a>|<b>`). The last kind
 * says whether its source was read on this run (`found: false`: it was, and
 * the finding is gone) or not (`found: null`), so a decision on a clash nobody
 * re-checked never reads as a clash that went away.
 *
 * Links. A record links to a finding three ways, each named in `how`:
 * `cited`: the decision's reason names the question's number or id, or the
 * determination's id, as a whole word ("accepted per RFI Q-14");
 * `linked`: the question or determination has a typed link whose target is
 * `{ kind: "finding", id: <finding id> }`; `answers`: a determination with a
 * typed link to a question the finding cites or links (it answers it).
 */

export const FINDING_LINK_TARGET_KIND = "finding";

export type FindingLinkHow = "cited" | "linked" | "answers";

export interface FindingRecordLink {
  readonly kind: "question" | "determination";
  readonly id: string;
  /** The question's number, or the determination's title (else its key). */
  readonly label: string;
  /** The question's status, or the determination's. */
  readonly status: string;
  readonly how: FindingLinkHow;
}

export interface FindingTraceDecision {
  readonly action: string;
  /** "Accepted", "Waived", "Deferred", "Overridden". */
  readonly words: string;
  readonly reason: string;
  /** The person, as they name themselves. */
  readonly decidedBy: string;
  /** ISO 8601. */
  readonly decidedAt: string;
  /** The copy it was decided on. */
  readonly lineageId: string;
  /** Decided on an ancestor copy and inherited at the fork. */
  readonly inherited: boolean;
  /** The check's version it was decided against. */
  readonly sourceVersion: string;
}

interface LinkedOccurrence {
  readonly linked: readonly { readonly modelId: string; readonly globalId: string }[];
  readonly words: string;
}

export interface FindingTraceEntry {
  readonly findingId: string;
  /** `lint_rule`, `question`, `requirement`, an add-on's row id. */
  readonly sourceKind: string;
  /** The check within the source (a lint rule id), when a source reported the finding. */
  readonly rule: string | null;
  readonly severity: string | null;
  readonly words: string | null;
  /** When linked files reuse a GlobalId, all clashes sharing this decision id, in check order. */
  readonly linkedOccurrences?: readonly LinkedOccurrence[];
  /** What it is about: the finding's subjects, or the model ids its id names when only a decision is on file. */
  readonly subjects: readonly string[];
  /** True: reported on this read. False: its source was read and no longer reports it. Null: its source wasn't read. */
  readonly found: boolean | null;
  /** "open", the action in force ("accepted_known", "waived", "deferred_to_stage", "override", an add-on's), "earlier_version" or "lapsed". */
  readonly standing: string;
  readonly standingWords: string;
  /** The decision the standing reads from; null when nobody decided, or the last decision was taken back. */
  readonly decision: FindingTraceDecision | null;
  /** When the finding is open again because the last decision was taken back: who, when, why. */
  readonly retracted: { readonly by: string; readonly at: string; readonly reason: string } | null;
  readonly links: { readonly questions: readonly FindingRecordLink[]; readonly determinations: readonly FindingRecordLink[] };
}

export interface FindingTraceSpec {
  /** Findings about any of these. Absent: every finding read and every decision on file. */
  readonly elementIds?: readonly string[];
  /** Source rows of the set in force to read, by id. Absent: all of them. */
  readonly sources?: readonly string[];
  /** Findings a host producer already computed (the script's clash check). */
  readonly findings?: readonly (FindingRef & { readonly linked?: LinkedOccurrence["linked"] })[];
  /** The source kinds `findings` covers in full for these elements (["lint_rule"]), so a decision on one they don't hold reads `found: false`. */
  readonly givenSources?: readonly string[];
  /** A host may have checked only part of a source. Attempted checks still appear in sourcesRead. */
  readonly coversFinding?: (findingId: string, subjects: readonly string[]) => boolean;
  /** Only findings that still need someone (open, re-opened by a new check version, or a lapsed deferral). */
  readonly open?: boolean;
  readonly lineage?: LineageView;
  readonly standing?: StandingOptions;
}

export interface FindingTrace {
  readonly entries: readonly FindingTraceEntry[];
  /** The source rows read on this run, and the given sources. */
  readonly sourcesRead: readonly string[];
  /** The elements asked about (deduplicated), or null for every finding. */
  readonly elementIds: readonly string[] | null;
  /** Asked-about ids the model doesn't have (deleted ones too): decisions naming them are still listed. */
  readonly missingElementIds: readonly string[];
  /** Stored decisions this release can't read, model wide: kept as stored, counted here rather than dropped. */
  readonly unreadableDecisions: number;
}

/** The finding source rows of the set in force on this model, by id. */
export function findingSourceIds(model: ModelState): readonly string[] {
  return setRows(model).map((r) => r.id);
}

function setRows(model: ModelState): readonly FindingSourceRow[] {
  return withModelStatePacks(model, () => activePackSet().items(FINDING_SOURCE_POINT));
}

/** The model ids a finding id names: the parts of its local id (`<rule>:<a>|<b>`) that are elements in the model, or in `alsoIds`. */
export function findingIdSubjects(findingId: string, model: Pick<ModelState, "elements">, alsoIds: ReadonlySet<string> = new Set()): string[] {
  const at = findingId.indexOf(":");
  if (at < 0) return [];
  const local = findingId.slice(at + 1);
  const lint = findingId.slice(0, at) === "lint_rule";
  const rule = local.indexOf(":");
  // Long lint IDs have a truncated suffix and hash. Even a valid prefix
  // could be the start of a longer id, so never infer local references.
  if (lint && (rule < 1 || /^.{150}#[0-9a-f]{1,8}$/.test(local))) return [];
  // An empty first place: what the finding is about didn't fit, so the ids that follow would name the wrong thing.
  if (lint && local[rule + 1] === "|") return [];
  const out = new Set<string>();
  for (const part of lint ? local.slice(rule + 1).split("|") : [local]) {
    if (!part || (lint && (part.startsWith("linked:") || part.startsWith("subject:")))) continue;
    if (Object.hasOwn(model.elements, part) || alsoIds.has(part)) out.add(part);
  }
  return [...out].sort();
}

/** What a decision is about: the ids its finding id names, and the elements stored with it, that are in the model or in `alsoIds`. */
function decisionSubjects(findingId: string, decision: FindingDisposition, model: Pick<ModelState, "elements">, alsoIds: ReadonlySet<string>): string[] {
  const out = new Set(findingIdSubjects(findingId, model, alsoIds));
  for (const id of decision.elementIds ?? []) if (Object.hasOwn(model.elements, id) || alsoIds.has(id)) out.add(id);
  return [...out].sort();
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Whether `text` names `word` as a whole word (not inside a longer id or number: "Q-1" is not in "Q-12"). */
export function namesWord(text: string, word: string): boolean {
  const w = word.trim();
  if (!w) return false;
  return new RegExp(`(?<![A-Za-z0-9_-])${escapeRegExp(w)}(?![A-Za-z0-9_-])`).test(text);
}

function absent(spec: FindingTraceSpec, read: ReadonlySet<string>, id: string, subjects: readonly string[]): false | null {
  if (!read.has(findingSourceKindOf(id)) || spec.coversFinding?.(id, subjects) === false) return null;
  return false;
}

function sameCopy(target: { readonly lineageId?: string }, lineage: string): boolean {
  return target.lineageId === undefined || target.lineageId === lineage;
}

interface LinkIndex {
  readonly lineage: string;
  readonly questions: readonly Question[];
  readonly questionById: ReadonlyMap<string, Question>;
  readonly determinations: readonly DeterminationElement[];
  readonly determinationById: ReadonlyMap<string, DeterminationElement>;
  /** Finding id -> records with a typed link to it. */
  readonly toFinding: ReadonlyMap<string, readonly { readonly kind: "question" | "determination"; readonly id: string }[]>;
  /** Question id -> determinations with a typed link to it. */
  readonly answering: ReadonlyMap<string, readonly string[]>;
}

const linkIndexes = new WeakMap<object, LinkIndex>();

function linkIndex(model: Pick<ModelState, "elements">, lineage: string): LinkIndex {
  const hit = linkIndexes.get(model.elements);
  if (hit?.lineage === lineage) return hit;
  const questions = allQuestions(model.elements);
  const determinations = recordsOfKinds(model.elements, ["determination"]).filter((el): el is DeterminationElement => isLiveElement(el) && isDeterminationRecord(el));
  const toFinding = new Map<string, { readonly kind: "question" | "determination"; readonly id: string }[]>();
  const answering = new Map<string, string[]>();
  const push = <T>(map: Map<string, T[]>, key: string, value: T) => {
    const list = map.get(key);
    if (list) list.push(value);
    else map.set(key, [value]);
  };
  for (const q of questions) {
    const el = model.elements[q.id];
    if (!el) continue;
    for (const l of linksOfRecord(el)) if (sameCopy(l.target, lineage) && l.target.kind === FINDING_LINK_TARGET_KIND) push(toFinding, l.target.id, { kind: "question", id: q.id });
  }
  for (const d of determinations) {
    for (const l of linksOfRecord(d)) {
      if (!sameCopy(l.target, lineage)) continue;
      if (l.target.kind === FINDING_LINK_TARGET_KIND) push(toFinding, l.target.id, { kind: "determination", id: d.id });
      else if (l.target.kind === "question") push(answering, l.target.id, d.id);
    }
  }
  const built: LinkIndex = {
    lineage,
    questions,
    questionById: new Map(questions.map((q) => [q.id as string, q])),
    determinations,
    determinationById: new Map(determinations.map((d) => [d.id as string, d])),
    toFinding,
    answering,
  };
  linkIndexes.set(model.elements, built);
  return built;
}

function questionLink(q: Question, how: FindingLinkHow): FindingRecordLink {
  return { kind: "question", id: q.id, label: q.number || q.id, status: q.status, how };
}

function determinationLink(d: DeterminationElement, how: FindingLinkHow): FindingRecordLink {
  return { kind: "determination", id: d.id, label: d.determination.title ?? d.determination.key, status: d.determination.status, how };
}

function byId(a: { readonly id: string }, b: { readonly id: string }): number {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** The questions and determinations one finding links to, given the decision whose reason may cite them (the one in force, or the one taken back). */
function linksFor(findingId: string, reason: string | null, links: LinkIndex): FindingTraceEntry["links"] {
  const questions = new Map<string, FindingRecordLink>();
  const determinations = new Map<string, FindingRecordLink>();
  if (reason) {
    for (const q of links.questions) if (namesWord(reason, q.number) || namesWord(reason, q.id)) questions.set(q.id, questionLink(q, "cited"));
    for (const d of links.determinations) if (namesWord(reason, d.id)) determinations.set(d.id, determinationLink(d, "cited"));
  }
  for (const r of links.toFinding.get(findingId) ?? []) {
    if (r.kind === "question") {
      const q = links.questionById.get(r.id);
      if (q && !questions.has(q.id)) questions.set(q.id, questionLink(q, "linked"));
    } else {
      const d = links.determinationById.get(r.id);
      if (d && !determinations.has(d.id)) determinations.set(d.id, determinationLink(d, "linked"));
    }
  }
  for (const qid of questions.keys()) {
    for (const did of links.answering.get(qid) ?? []) {
      const d = links.determinationById.get(did);
      if (d && !determinations.has(d.id)) determinations.set(d.id, determinationLink(d, "answers"));
    }
  }
  return { questions: [...questions.values()].sort(byId), determinations: [...determinations.values()].sort(byId) };
}

function decisionOf(d: FindingDisposition, inherited: boolean): FindingTraceDecision {
  return { action: d.action, words: dispositionActionWords(d.action), reason: d.reason, decidedBy: authorWords(d.by), decidedAt: d.at, lineageId: d.scope.lineageId, inherited, sourceVersion: d.sourceVersion };
}

function entryFor(findingId: string, ref: FindingRef | null, found: boolean | null, subjects: readonly string[], index: DispositionIndex, view: LineageView, options: StandingOptions, links: LinkIndex): FindingTraceEntry {
  const inForce = dispositionInForce(findingId, index, view);
  const d = inForce?.held.disposition ?? null;
  // A decision on a finding nobody reported this run reads against its own version.
  const source = ref?.source ?? { kind: findingSourceKindOf(findingId), id: "", version: d?.sourceVersion ?? "" };
  const s = dispositionStanding({ id: findingId, source }, index, view, options);
  const retracted = d && d.action === RETRACTED_ACTION ? { by: authorWords(d.by), at: d.at, reason: d.reason } : null;
  const standing = s.state === "open" ? "open" : s.state === "disposed" ? s.disposition.action : s.state;
  const standingWords = s.state === "open" ? (retracted ? "Open: the decision was taken back" : "Open") : s.state === "disposed" ? dispositionActionWords(s.disposition.action) : s.words;
  return {
    findingId,
    sourceKind: ref?.source.kind ?? findingSourceKindOf(findingId),
    rule: ref?.source.id ?? null,
    severity: ref?.severity ?? null,
    words: ref?.words ?? null,
    subjects,
    found,
    standing,
    standingWords,
    decision: s.state === "open" ? null : decisionOf(s.disposition, s.state === "disposed" ? s.inherited : (inForce?.inherited ?? false)),
    retracted,
    links: linksFor(findingId, d ? d.reason : null, links),
  };
}

/** The finding ledger for some elements (or all), with each finding's standing and links. See the module comment. */
export function findingTrace(model: ModelState, spec: FindingTraceSpec = {}): FindingTrace {
  const view = spec.lineage ?? MAIN_VIEW;
  const options = spec.standing ?? {};
  const asked = spec.elementIds ? [...new Set(spec.elementIds.filter((id) => id.length > 0))] : null;
  const askedSet = asked ? new Set(asked) : null;
  const missingElementIds = asked ? asked.filter((id) => !isLiveElement(model.elements[id])) : [];
  const wanted = spec.sources ? new Set(spec.sources) : null;
  const rows = setRows(model).filter((r) => wanted === null || wanted.has(r.id));
  const read = new Set<string>(rows.map((r) => r.id));
  for (const s of spec.givenSources ?? []) read.add(s);

  const refs = new Map<string, FindingRef>();
  const ctx = { model, lineageId: view.lineageId };
  for (const row of rows) {
    let found: readonly FindingRef[];
    try {
      found = row.all(ctx);
    } catch (err) {
      console.error(`[bim-kernel/findings] the "${row.id}" source failed to read for the finding trace`, err);
      throw err;
    }
    for (const f of found) refs.set(f.id, f);
  }
  // The check distinguishes linked files, but the saved decision id only names
  // their GlobalIds. Keep one standing and one set of links for that id.
  const occurrences = new Map<string, LinkedOccurrence[]>();
  for (const f of spec.findings ?? []) {
    refs.set(f.id, f);
    if (!f.linked?.length) continue;
    const group = occurrences.get(f.id) ?? [];
    group.push({ linked: f.linked.map(({ modelId, globalId }) => ({ modelId, globalId })), words: f.words });
    occurrences.set(f.id, group);
  }

  const about = (subjects: readonly string[]) => askedSet === null || subjects.some((s) => askedSet.has(s));
  const index = dispositionIndex(model.elements);
  const links = linkIndex(model, view.lineageId);
  const entries: FindingTraceEntry[] = [];
  const seen = new Set<string>();
  for (const f of refs.values()) {
    if (!about(f.subjects)) continue;
    seen.add(f.id);
    const entry = entryFor(f.id, f, true, f.subjects, index, view, options, links);
    const group = occurrences.get(f.id);
    entries.push(group && group.length > 1
      ? { ...entry, words: `${group.length} linked clashes share this finding ID. See linkedOccurrences for each source.`, linkedOccurrences: group }
      : entry);
  }
  for (const findingId of index.byFinding.keys()) {
    if (seen.has(findingId)) continue;
    const current = dispositionInForce(findingId, index, view);
    if (!current) continue;
    const subjects = decisionSubjects(findingId, current.held.disposition, model, askedSet ?? new Set());
    if (!about(subjects)) continue;
    seen.add(findingId);
    entries.push(entryFor(findingId, null, absent(spec, read, findingId, subjects), subjects, index, view, options, links));
  }
  const kept = spec.open === true ? entries.filter((e) => e.standing === "open" || e.standing === "earlier_version" || e.standing === "lapsed") : entries;
  kept.sort((a, b) => (a.findingId < b.findingId ? -1 : a.findingId > b.findingId ? 1 : 0));
  return { entries: kept, sourcesRead: [...read].sort(), elementIds: asked, missingElementIds, unreadableDecisions: index.unreadable };
}

export interface CoordinationTraceWithFindings extends ElementCoordinationTrace {
  /** Findings about these elements, with standing and links (`findingTrace`). */
  readonly findings: readonly FindingTraceEntry[];
  /** The finding sources read for `findings`. */
  readonly findingSourcesRead: readonly string[];
  readonly unreadableDecisions: number;
}

/** `elementCoordinationTrace` with the findings about the same elements. */
export function coordinationTraceWithFindings(model: ModelState, elementIds: readonly string[], spec: Omit<FindingTraceSpec, "elementIds"> = {}): CoordinationTraceWithFindings {
  const trace = elementCoordinationTrace(model, elementIds);
  const findings = findingTrace(model, { ...spec, elementIds });
  return { ...trace, findings: findings.entries, findingSourcesRead: findings.sourcesRead, unreadableDecisions: findings.unreadableDecisions };
}

export type DecisionReachTarget = { readonly questionId: string } | { readonly determinationId: string };

export interface DecisionReach {
  readonly record: FindingRecordLink;
  /** Live elements it touches: what the record points at, what the records linked to it point at, and the findings' subjects. */
  readonly elements: readonly string[];
  /** Ids it touches that the model no longer has. */
  readonly missingElementIds: readonly string[];
  /** Findings whose decision cites it, or that it (or a record it links) links to. */
  readonly findings: readonly FindingTraceEntry[];
  /** For a determination: the questions it links to. For a question: none (itself). */
  readonly questions: readonly FindingRecordLink[];
  /** For a question: the determinations that link to it. For a determination: the others that link the same questions. */
  readonly determinations: readonly FindingRecordLink[];
  readonly sheets: readonly SheetElementMatch[];
  readonly findingSourcesRead: readonly string[];
}

function questionElementIds(q: Question): string[] {
  return q.anchor && "elementIds" in q.anchor && Array.isArray(q.anchor.elementIds) ? q.anchor.elementIds.map(String) : [];
}

function determinationElementIds(d: DeterminationElement): string[] {
  const subj = d.determination.subject as { readonly kind?: string; readonly id?: string; readonly ids?: readonly string[] };
  const out: string[] = [];
  if (typeof subj.id === "string" && subj.id) out.push(subj.id);
  if (Array.isArray(subj.ids)) for (const id of subj.ids) if (typeof id === "string" && id) out.push(id);
  return out;
}

/**
 * Everything one question or determination reached: "what else did that
 * decision touch?" Null when the model has no such question or determination.
 * One hop: the records it links and the records that link it, never a chain.
 */
export function decisionReach(model: ModelState, target: DecisionReachTarget, spec: Omit<FindingTraceSpec, "elementIds" | "open"> = {}): DecisionReach | null {
  const links = linkIndex(model, (spec.lineage ?? MAIN_VIEW).lineageId);
  const trace = findingTrace(model, { ...spec, sources: spec.sources ?? [] });
  const touched = new Set<string>();
  let record: FindingRecordLink;
  let questions: FindingRecordLink[] = [];
  let determinations: FindingRecordLink[] = [];
  let findings: FindingTraceEntry[];
  if ("questionId" in target) {
    const q = links.questionById.get(target.questionId);
    if (!q) return null;
    record = questionLink(q, "linked");
    for (const id of questionElementIds(q)) touched.add(id);
    determinations = (links.answering.get(q.id) ?? []).flatMap((did) => {
      const d = links.determinationById.get(did);
      if (!d) return [];
      for (const id of determinationElementIds(d)) touched.add(id);
      return [determinationLink(d, "answers")];
    });
    findings = trace.entries.filter((e) => e.links.questions.some((l) => l.id === q.id));
  } else {
    const d = links.determinationById.get(target.determinationId);
    if (!d) return null;
    record = determinationLink(d, "linked");
    for (const id of determinationElementIds(d)) touched.add(id);
    const qids = new Set<string>();
    for (const l of linksOfRecord(d)) {
      if (!sameCopy(l.target, links.lineage) || l.target.kind !== "question") continue;
      const q = links.questionById.get(l.target.id);
      if (!q || qids.has(q.id)) continue;
      qids.add(q.id);
      questions.push(questionLink(q, "linked"));
      for (const id of questionElementIds(q)) touched.add(id);
    }
    questions = questions.sort(byId);
    const others = new Map<string, FindingRecordLink>();
    for (const qid of qids) {
      for (const did of links.answering.get(qid) ?? []) {
        const o = links.determinationById.get(did);
        if (o && o.id !== d.id && !others.has(o.id)) others.set(o.id, determinationLink(o, "answers"));
      }
    }
    determinations = [...others.values()].sort(byId);
    findings = trace.entries.filter((e) => e.links.determinations.some((l) => l.id === d.id));
  }
  // A finding the record (or a record it links) links to by a typed link, that no source reported and nobody decided.
  const near = new Set<string>([record.id, ...questions.map((r) => r.id), ...determinations.map((r) => r.id)]);
  const reported = new Map(trace.entries.map((e) => [e.findingId, e]));
  const listed = new Set(findings.map((f) => f.findingId));
  const read = new Set(trace.sourcesRead);
  const index = dispositionIndex(model.elements);
  for (const [findingId, from] of links.toFinding) {
    if (listed.has(findingId) || !from.some((r) => near.has(r.id))) continue;
    const existing = reported.get(findingId);
    if (existing) {
      findings.push(existing);
      continue;
    }
    const subjects = findingIdSubjects(findingId, model);
    findings.push(entryFor(findingId, null, absent(spec, read, findingId, subjects), subjects, index, spec.lineage ?? MAIN_VIEW, spec.standing ?? {}, links));
  }
  findings.sort((a, b) => (a.findingId < b.findingId ? -1 : a.findingId > b.findingId ? 1 : 0));
  for (const f of findings) for (const s of f.subjects) touched.add(s);
  const all = [...touched].sort();
  const elements = all.filter((id) => isLiveElement(model.elements[id]));
  const missingElementIds = all.filter((id) => !isLiveElement(model.elements[id]));
  return { record, elements, missingElementIds, findings, questions, determinations, sheets: sheetsShowingElements(model, elements), findingSourcesRead: trace.sourcesRead };
}
