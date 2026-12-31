// SPDX-License-Identifier: Apache-2.0
/**
 * Live status-filterable feedback log query (#2261).
 *
 * Pure, trade-neutral kernel primitive reading every feedback record in the
 * model — questions (including field-verify and assumptions), finding ledger
 * decisions, determinations, and recorded divergences — with explicit status,
 * kind, and element filters. Private notes are stripped fail-closed.
 *
 * Shared by `documents.feedbackLogSchedule` (scripts) and the live
 * `kernel.feedback_log` calculation block template (sheets and PDFs).
 */
import { authorWords } from "../authorship/author";
import { RETRACTED_ACTION } from "../findings/disposition";
import { dispositionIndex } from "../findings/record";
import { findingIdSubjects, findingSourceKindOf } from "../findings/ref";
import { dispositionActionWords, dispositionInForce, dispositionStanding, MAIN_VIEW } from "../findings/standing";
import { allQuestions } from "../questions/question-index";
import { QUESTION_ANSWER_KIND, type QuestionAnswerElement } from "../questions/records";
import type { Question } from "../questions/types";
import { isLiveElement, recordsOfKinds } from "../store";
import { storedFields } from "../stored-record";
import { divergencesIn } from "../submittals/records";
import type { DivergenceElement } from "../submittals/types";
import type { BimElement, ModelState } from "../types";
import { isDeterminationRecord, withoutPrivateNote } from "./records";
import type { DeterminationElement } from "./types";

export const FEEDBACK_LOG_RECORD_KINDS = ["question", "finding_decision", "determination", "divergence"] as const;
export type FeedbackLogRecordKind = (typeof FEEDBACK_LOG_RECORD_KINDS)[number];

export interface FeedbackLogEntry {
  readonly id: string;
  readonly kind: FeedbackLogRecordKind;
  /** Specific record subtype (`"question"`, `"field_verify"`, `"assumption"`, `"lint_rule"`, `"determination"`, `"divergence"`, ...). */
  readonly recordType: string;
  readonly label: string;
  readonly status: string;
  readonly statusWords: string;
  readonly summary: string;
  readonly actor: string;
  readonly date: string;
  readonly elementIds: readonly string[];
  readonly elementLabels: readonly string[];
}

export interface FeedbackLogFilter {
  /** Include only entries whose `status` matches one of these values (case-insensitive, e.g. `"open"`, `"answered"`, `"accepted_known"`, `"waived"`, `"deferred_to_stage"`, `"active"`, `"superseded"`, `"divergence"`). Absent: all statuses. */
  readonly statuses?: readonly string[];
  /** Include only these record kinds. Absent: all four kinds. */
  readonly kinds?: readonly FeedbackLogRecordKind[];
  /** Include only entries linked to at least one of these element IDs. Absent: model-wide. */
  readonly elementIds?: readonly string[];
}

export interface FeedbackLogReport {
  readonly entries: readonly FeedbackLogEntry[];
  readonly total: number;
  readonly byKind: Readonly<Record<FeedbackLogRecordKind, number>>;
  readonly byStatus: Readonly<Record<string, number>>;
  readonly filter: {
    readonly statuses: readonly string[] | null;
    readonly kinds: readonly FeedbackLogRecordKind[] | null;
    readonly elementIds: readonly string[] | null;
  };
}

type Elements = Readonly<Record<string, BimElement>>;

function shortElementLabel(elements: Elements, id: string): string {
  const el = elements[id];
  if (!isLiveElement(el)) return id;
  const rec = storedFields(el);
  const mark = typeof rec.mark === "string" && rec.mark.trim() ? rec.mark.trim() : "";
  const number = typeof rec.number === "string" && rec.number.trim() ? rec.number.trim() : "";
  const name = typeof rec.name === "string" && rec.name.trim() ? rec.name.trim() : "";
  return mark || number || name || id;
}

function questionElementIds(q: Question): readonly string[] {
  return q.anchor && "elementIds" in q.anchor && Array.isArray(q.anchor.elementIds) ? q.anchor.elementIds.map(String) : [];
}

function determinationElementIds(d: DeterminationElement): readonly string[] {
  const subj = d.determination.subject as { readonly id?: unknown; readonly ids?: unknown };
  const out: string[] = [];
  if (typeof subj.id === "string" && subj.id) out.push(subj.id);
  if (Array.isArray(subj.ids)) for (const id of subj.ids) if (typeof id === "string" && id) out.push(id);
  return out;
}

function latestAnswerDateByQuestion(elements: Elements): ReadonlyMap<string, string> {
  const dates = new Map<string, string>();
  for (const el of recordsOfKinds(elements, [QUESTION_ANSWER_KIND])) {
    if (!isLiveElement(el)) continue;
    const ans = el as QuestionAnswerElement;
    const qid = String(ans.answer.questionId);
    const prev = dates.get(qid);
    if (!prev || ans.answer.at > prev) dates.set(qid, ans.answer.at);
  }
  return dates;
}

function formatStatusWords(status: string): string {
  if (!status) return "";
  return status.replace(/_/g, " ").replace(/^[a-z]/, (c) => c.toUpperCase());
}

/**
 * Live query over all feedback records in `model` (questions, finding ledger
 * decisions, determinations, and divergences) filtered by `status`, `kind`,
 * and/or `elementIds`. Private notes are stripped fail-closed.
 */
export function feedbackLogEntries(model: Pick<ModelState, "elements">, filter: FeedbackLogFilter = {}): FeedbackLogReport {
  const elements = model.elements;

  const normalizedStatuses = filter.statuses && filter.statuses.length > 0
    ? [...new Set(filter.statuses.map((s) => s.trim().toLowerCase()).filter(Boolean))]
    : null;
  const statusSet = normalizedStatuses ? new Set(normalizedStatuses) : null;

  const kindList = filter.kinds && filter.kinds.length > 0
    ? ([...new Set(filter.kinds)] as FeedbackLogRecordKind[])
    : null;
  const kindSet = kindList ? new Set<FeedbackLogRecordKind>(kindList) : null;

  const elementList = filter.elementIds && filter.elementIds.length > 0
    ? [...new Set(filter.elementIds.map((s) => s.trim()).filter(Boolean))]
    : null;
  const elementSet = elementList ? new Set(elementList) : null;

  const matches = (kind: FeedbackLogRecordKind, status: string, elementIds: readonly string[]): boolean => {
    if (kindSet && !kindSet.has(kind)) return false;
    if (statusSet) {
      const normalized = status.toLowerCase();
      const matched = statusSet.has(normalized) || (kind === "determination" && normalized === "recorded" && statusSet.has("active"));
      if (!matched) return false;
    }
    if (elementSet && !elementIds.some((id) => elementSet.has(id))) return false;
    return true;
  };

  const entries: FeedbackLogEntry[] = [];
  const answerDates = latestAnswerDateByQuestion(elements);

  // 1. Questions (question, field_verify, assumption, ...)
  if (!kindSet || kindSet.has("question")) {
    for (const rawQ of allQuestions(elements)) {
      const q = withoutPrivateNote(rawQ, null) as Question;
      const elementIds = questionElementIds(q);
      if (!matches("question", q.status, elementIds)) continue;
      const summary = q.answer ? `${q.text} — ${q.answer}` : q.text;
      entries.push({
        id: String(q.id),
        kind: "question",
        recordType: q.type,
        label: q.number || String(q.id),
        status: q.status,
        statusWords: formatStatusWords(q.status),
        summary,
        actor: q.askedBy ?? q.askOf ?? "",
        date: answerDates.get(String(q.id)) ?? "",
        elementIds,
        elementLabels: elementIds.map((id) => shortElementLabel(elements, id)),
      });
    }
  }

  // 2. Finding ledger decisions (every finding with a recorded disposition)
  if (!kindSet || kindSet.has("finding_decision")) {
    const dispIdx = dispositionIndex(elements);
    for (const findingId of dispIdx.byFinding.keys()) {
      const inForce = dispositionInForce(findingId, dispIdx, MAIN_VIEW);
      if (!inForce) continue;
      const d = inForce.held.disposition;
      const source = { kind: findingSourceKindOf(findingId), id: "", version: d.sourceVersion };
      const standing = dispositionStanding({ id: findingId, source }, dispIdx, MAIN_VIEW, {});
      const status = standing.state === "open" ? "open" : standing.state === "disposed" ? standing.disposition.action : standing.state;
      const statusWords = standing.state === "open"
        ? (d.action === RETRACTED_ACTION ? "Open (retracted)" : "Open")
        : standing.state === "disposed"
          ? dispositionActionWords(standing.disposition.action)
          : standing.words;
      const subjectSet = new Set<string>(findingIdSubjects(findingId, { elements }, elementSet ?? new Set()));
      for (const eid of d.elementIds ?? []) subjectSet.add(String(eid));
      const elementIds = [...subjectSet].sort();
      if (!matches("finding_decision", status, elementIds)) continue;
      entries.push({
        id: inForce.held.recordId ? String(inForce.held.recordId) : findingId,
        kind: "finding_decision",
        recordType: findingSourceKindOf(findingId),
        label: findingId,
        status,
        statusWords,
        summary: d.reason,
        actor: authorWords(d.by),
        date: d.at,
        elementIds,
        elementLabels: elementIds.map((id) => shortElementLabel(elements, id)),
      });
    }
  }

  // 3. Determinations
  if (!kindSet || kindSet.has("determination")) {
    for (const rawEl of recordsOfKinds(elements, ["determination"])) {
      if (!isLiveElement(rawEl) || !isDeterminationRecord(rawEl)) continue;
      const el = withoutPrivateNote(rawEl, null) as DeterminationElement;
      const det = el.determination;
      const elementIds = determinationElementIds(el);
      if (!matches("determination", det.status, elementIds)) continue;
      entries.push({
        id: String(el.id),
        kind: "determination",
        recordType: "determination",
        label: det.title ?? det.key,
        status: det.status,
        statusWords: formatStatusWords(det.status),
        summary: det.publicNote ?? det.reasoning ?? det.key,
        actor: det.decidedBy ?? "",
        date: det.decidedAt ?? "",
        elementIds,
        elementLabels: elementIds.map((id) => shortElementLabel(elements, id)),
      });
    }
  }

  // 4. Recorded divergences
  if (!kindSet || kindSet.has("divergence")) {
    for (const rawD of divergencesIn(elements)) {
      const d = withoutPrivateNote(rawD, null) as DivergenceElement;
      const elementIds = [...new Set((d.divergence.designBasis?.elementIds ?? []).map(String))];
      const status = "divergence";
      if (!matches("divergence", status, elementIds)) continue;
      entries.push({
        id: String(d.id),
        kind: "divergence",
        recordType: "divergence",
        label: d.divergence.approvedProduct.label,
        status,
        statusWords: "Divergence",
        summary: d.divergence.notes || d.divergence.approvedProduct.label,
        actor: d.divergence.approvedBy ?? "",
        date: d.divergence.at ?? "",
        elementIds,
        elementLabels: elementIds.map((id) => shortElementLabel(elements, id)),
      });
    }
  }

  const kindOrder: Record<FeedbackLogRecordKind, number> = { question: 0, finding_decision: 1, determination: 2, divergence: 3 };
  entries.sort((a, b) => kindOrder[a.kind] - kindOrder[b.kind] || a.label.localeCompare(b.label) || a.id.localeCompare(b.id));

  const byKind: Record<FeedbackLogRecordKind, number> = { question: 0, finding_decision: 0, determination: 0, divergence: 0 };
  const byStatus: Record<string, number> = {};
  for (const entry of entries) {
    byKind[entry.kind] += 1;
    byStatus[entry.status] = (byStatus[entry.status] ?? 0) + 1;
  }

  return {
    entries,
    total: entries.length,
    byKind,
    byStatus,
    filter: {
      statuses: normalizedStatuses,
      kinds: kindList,
      elementIds: elementList,
    },
  };
}
