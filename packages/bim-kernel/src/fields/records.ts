import { authorWords } from "../authorship/author";
import { FINDING_DISPOSITION_KIND, readFindingDisposition, RETRACTED_ACTION } from "../findings/disposition";
import { readDeterminationBody } from "../graph/records";
import { isQuestion } from "../questions/element";
import type { Question } from "../questions/types";
import { questionThread } from "../questions/thread";
import type { BimElement } from "../types";
import type { FieldPathInfo, FieldResolverDef, FieldScalar } from "./resolver";

/**
 * Record fields (#2261): what a feedback log prints of a question, a
 * determination or a decision on a finding, as live field paths, so a field
 * block whose subject is one of those records reads it from the model each
 * time (answer the question, take the decision back: the sheet changes).
 *
 * `record.label` the question's number, the determination's title (else its
 * key), the decision's check ("clash-hard"); `record.status` in words;
 * `record.date` the day (YYYY-MM-DD) it was answered, decided or recorded;
 * `record.by` who asked, decided or recorded it; `record.text` the
 * question, the determination's public note (else its reasoning) or the
 * decision's reason; `record.answer` a question's answer. A path with no
 * value on the record resolves empty; other kinds aren't answered here.
 */

type Elements = Readonly<Record<string, BimElement>>;

const RECORD_KINDS = ["question", "determination", FINDING_DISPOSITION_KIND] as const;

export const RECORD_FIELD_PATHS: readonly FieldPathInfo[] = [
  { path: "record.label", label: "Record: number or title", example: "Q-14", on: "record", kinds: RECORD_KINDS },
  { path: "record.status", label: "Record: status", example: "Answered", on: "record", kinds: RECORD_KINDS },
  { path: "record.date", label: "Record: date", example: "2026-11-04", on: "record", kinds: RECORD_KINDS },
  { path: "record.by", label: "Record: by", example: "K. Example", on: "record", kinds: RECORD_KINDS },
  { path: "record.text", label: "Record: text", example: "Can the run pass under the beam?", on: "record", kinds: RECORD_KINDS },
  { path: "record.answer", label: "Record: answer", example: "Lower the run to clear the beam.", on: "record", kinds: ["question"] },
];

const PATHS = new Set(RECORD_FIELD_PATHS.map((p) => p.path));

function words(status: string): string {
  return status.replace(/[_.]/g, " ").replace(/^./, (c) => c.toUpperCase());
}

const DECISION_WORDS: Readonly<Record<string, string>> = {
  accepted_known: "Accepted",
  waived: "Waived",
  deferred_to_stage: "Deferred",
  override: "Overridden",
  [RETRACTED_ACTION]: "Taken back",
};

function day(iso: string | undefined | null): string {
  if (!iso) return "";
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(iso.trim());
  return m ? (m[1] as string) : "";
}

function text(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

function questionField(elements: Elements, q: Question, field: string): string {
  switch (field) {
    case "label":
      return text(q.number) || q.id;
    case "status":
      return words(text(q.status));
    case "text":
      return text(q.text);
    case "answer":
      return text(q.answer);
    case "by":
      return text(q.askedBy);
    case "date": {
      // The day it was answered; an open (asked again), withdrawn or declined question has none.
      if (q.status !== "answered" && q.status !== "assumed") return "";
      const answers = (questionThread(elements, q.id)?.entries ?? []).filter((e) => e.kind === "answer");
      return day(answers[answers.length - 1]?.at);
    }
    default:
      return "";
  }
}

function determinationField(el: BimElement, field: string): string {
  const read = readDeterminationBody(Reflect.get(el, "determination"));
  if (!read.ok) return "";
  const d = read.value;
  switch (field) {
    case "label":
      return text(d.title) || d.key;
    case "status":
      return words(d.status);
    case "text":
      return text(d.publicNote) || text(d.reasoning);
    case "by":
      return text(d.decidedBy);
    case "date":
      return day(d.decidedAt);
    default:
      return "";
  }
}

function decisionField(el: BimElement, field: string): string {
  const read = readFindingDisposition(Reflect.get(el, "disposition"));
  if (!read.ok) return "";
  const d = read.value;
  switch (field) {
    case "label": {
      const parts = d.findingId.split(":");
      return parts.length > 2 ? (parts[1] as string) : d.findingId;
    }
    case "status":
      return DECISION_WORDS[d.action] ?? words(d.action);
    case "text":
      return d.reason;
    case "by":
      return authorWords(d.by);
    case "date":
      return day(d.at);
    default:
      return "";
  }
}

function recordField(elements: Elements, elementId: string, path: string): { readonly value: FieldScalar; readonly text: string } | null {
  if (!PATHS.has(path)) return null;
  const el = elements[elementId];
  if (!el || ("deleted" in el && (el as { deleted?: boolean }).deleted === true)) return null;
  const field = path.slice("record.".length);
  let out: string;
  if (isQuestion(el)) out = questionField(elements, el, field);
  else if (el.kind === "determination") out = determinationField(el, field);
  else if (String(el.kind) === FINDING_DISPOSITION_KIND) out = decisionField(el, field);
  else return null;
  return { value: out === "" ? null : out, text: out };
}

/** The record fields' row of `FIELD_RESOLVER_POINT`. */
export const RECORD_FIELDS: FieldResolverDef = {
  id: "records",
  resolveRank: 30,
  listRank: 80,
  paths: RECORD_FIELD_PATHS,
  resolve: (elements, elementId, path) => recordField(elements, elementId, path),
};
