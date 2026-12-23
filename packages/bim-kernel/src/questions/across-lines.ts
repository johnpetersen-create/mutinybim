import { authorWords } from "../authorship/author";
import type { BimElement } from "../types";
import { questionsIn } from "./element";
import { questionOutcomeLabel } from "./outcomes";
import { QUESTION_ANSWER_KIND, QUESTION_REPLY_KIND, questionAnswersIn, questionRepliesIn } from "./records";
import { askerWords, questionThread, type QuestionThreadEntry } from "./thread";
import type { Question, QuestionExternalRef } from "./types";

/**
 * Questions on other lines of one model (Main and its branches): which are
 * news on this line, and what was said back about the questions asked here.
 *
 * Nobody writes to someone else's branch to leave a message. A question stays
 * on the line it was asked on. A reply to a question that is only on another
 * line is stored on the replier's own line, as a question answered there whose
 * `externalRefs` name the original (`questionReplyRef`). Any peer that stores
 * questions stores it. Reading compares the lines; nothing is copied.
 */

type Elements = Readonly<Record<string, BimElement>>;

/** `externalRefs` provider of a reply kept on another line than its question; `ref` is `<line id>/<question id>`. */
export const QUESTION_REPLY_TO_PROVIDER = "mutinybim.reply-to";

/** Main's line id. A branch's is its branch id. */
export const MAIN_LINE_ID = "main";

/** One line of a model, and at least its questions, answers and replies. */
export interface QuestionLine {
  readonly id: string;
  readonly name: string;
  readonly elements: Elements;
}

/** The line that reads. */
export interface ReadingLine extends QuestionLine {
  /** Questions it was started with, by id: asked on the line it came from, so a reply to one doesn't wait for this line. */
  readonly inherited?: ReadonlySet<string>;
}

type LineName = Pick<QuestionLine, "id" | "name">;

/** One answer, reply or change of state, in words. */
export interface ThreadEntryWords {
  readonly who: string;
  readonly did: string;
  readonly to?: string;
  readonly reason?: string;
  readonly text?: string;
  readonly at: string;
}

export function threadEntryWords(e: QuestionThreadEntry): ThreadEntryWords {
  if (e.kind === "answer") {
    const a = e.record.answer;
    return { who: a.author ? authorWords(a.author) : a.by, did: `answered: ${questionOutcomeLabel(a.outcome).toLowerCase()}`, text: a.text, at: a.at };
  }
  const r = e.record.reply;
  return {
    who: authorWords(r.author),
    did: r.event ? r.event.kind.replace(/_/g, " ") : r.statusChange ? `set it ${r.statusChange.to.replace(/_/g, " ")}` : "replied",
    ...(r.event?.to ? { to: r.event.to.label } : {}),
    ...(r.event?.reason ? { reason: r.event.reason } : {}),
    ...(r.text ? { text: r.text } : {}),
    at: r.at,
  };
}

export interface LineReply extends ThreadEntryWords {
  /** The line it was said on. */
  readonly line: LineName;
}

export interface LineQuestion {
  readonly id: string;
  readonly number: string;
  readonly type: string;
  /** Its status where it was read (`line`). */
  readonly status: string;
  readonly text: string;
  readonly askOf: string;
  readonly askedBy?: string;
  readonly line: LineName;
  readonly elementIds: readonly string[];
  readonly point?: Question["anchor"]["point"];
  /** `askOf` is this line's id or name. */
  readonly forThisLine: boolean;
  /** This line has the question too: what is new is the replies. */
  readonly onThisLine: boolean;
  /** Asked of this line, or a reply to a question asked on it, and nobody has replied from this line since. */
  readonly waiting: boolean;
  /** What other lines said that this line doesn't have, oldest first, the newest few. */
  readonly replies: readonly LineReply[];
  readonly earlierReplies?: number;
}

export interface LineQuestions {
  /** Waiting first, then what others ask each other, then what this line already replied to; each by number. */
  readonly questions: readonly LineQuestion[];
  /** How many there are, shown or not. */
  readonly total: number;
  readonly waiting: number;
}

export function questionReplyRef(lineId: string, questionId: string): QuestionExternalRef {
  return { provider: QUESTION_REPLY_TO_PROVIDER, ref: `${lineId}/${questionId}` };
}

/** The question a record replies to from another line, or null. A line id never holds a slash; a question id may. */
export function questionReplyTarget(q: Pick<Question, "externalRefs">): { readonly lineId: string; readonly questionId: string } | null {
  const ref = q.externalRefs?.find((r) => r.provider === QUESTION_REPLY_TO_PROVIDER)?.ref;
  const cut = ref?.indexOf("/") ?? -1;
  return ref && cut > 0 && cut < ref.length - 1 ? { lineId: ref.slice(0, cut), questionId: ref.slice(cut + 1) } : null;
}

/** Whether `askOf` names this line, by id or name. */
export function askedOfLine(askOf: string, line: LineName): boolean {
  const to = askOf.trim().toLowerCase();
  return to === line.id.toLowerCase() || to === line.name.trim().toLowerCase();
}

/** The question, answer and reply records of a line: all `questionsFromOtherLines` reads, so a host can let the rest of a model go. */
export function questionRecordsOf(elements: Elements): Elements {
  const out: Record<string, BimElement> = {};
  for (const { id } of [...questionsIn(elements), ...questionAnswersIn(elements), ...questionRepliesIn(elements)]) {
    const el = elements[id];
    if (el) out[id] = el;
  }
  return out;
}

export function isQuestionRecordKind(kind: string): boolean {
  return kind === "question" || kind === QUESTION_ANSWER_KIND || kind === QUESTION_REPLY_KIND;
}

/** The questions these answers and replies belong to, by id. */
export function questionIdsRepliedTo(elements: Elements): string[] {
  return [...new Set([...questionAnswersIn(elements).map((a) => a.answer.questionId), ...questionRepliesIn(elements).map((r) => r.reply.questionId)])];
}

const pending = (q: Question): boolean => q.status === "open" || q.status === "assumed";

interface Found {
  readonly question: Question;
  readonly line: LineName;
  readonly replies: LineReply[];
}

/**
 * What the other lines hold that this one doesn't: questions still open there
 * (and assumptions to confirm), and replies about questions still open here.
 * `others` in the order lines started, Main first: a branch carries copies of
 * what it started from, and a record counts where it is first seen. A line may
 * hold only the questions it changed. One pass over the records given.
 */
export function questionsFromOtherLines(here: ReadingLine, others: readonly QuestionLine[], limits: { readonly questions?: number; readonly replies?: number; readonly askOf?: string } = {}): LineQuestions {
  const mine = new Map(questionsIn(here.elements).map((q) => [q.id as string, q] as const));
  const found = new Map<string, Found>();
  /** The first copy of each question seen, whatever its status: a stale open copy on a later line isn't news. */
  const seen = new Set<string>();
  const seenEntries = new Set<string>();
  const linked: { readonly target: string; readonly reply: LineReply }[] = [];

  // Two lines that reply to a shared question number their records alike, so the time is part of which one it is.
  const entryKey = (id: string, at: string): string => `${id}@${at}`;
  for (const a of questionAnswersIn(here.elements)) seenEntries.add(entryKey(a.id, a.answer.at));
  for (const r of questionRepliesIn(here.elements)) seenEntries.add(entryKey(r.id, r.reply.at));
  const entriesOf = (line: QuestionLine, q: Question): LineReply[] => {
    const out: LineReply[] = [];
    for (const e of questionThread(line.elements, q.id)?.entries ?? []) {
      const key = entryKey(e.id, e.at);
      if (seenEntries.has(key)) continue;
      seenEntries.add(key);
      out.push({ ...threadEntryWords(e), line: { id: line.id, name: line.name } });
    }
    return out;
  };

  for (const line of others) {
    const name: LineName = { id: line.id, name: line.name };
    for (const q of questionsIn(line.elements)) {
      const target = questionReplyTarget(q);
      const own = mine.get(q.id);
      if (target) {
        if (own || seen.has(q.id)) continue;
        seen.add(q.id);
        const said = entriesOf(line, q);
        // An older peer keeps an answer on the question alone, with no record of who or when.
        const replies = said.length > 0 ? said : q.answer ? [{ who: askerWords(q) ?? "Someone", did: "answered", text: q.answer, at: "", line: name }] : [];
        for (const reply of replies) linked.push({ target: target.questionId, reply });
        continue;
      }
      const first = !seen.has(q.id);
      seen.add(q.id);
      if (own) {
        if (!pending(own)) continue;
        const replies = entriesOf(line, q);
        const prior = found.get(q.id);
        if (prior) prior.replies.push(...replies);
        else if (replies.length > 0) found.set(q.id, { question: q, line: name, replies });
      } else if (first) {
        if (pending(q)) found.set(q.id, { question: q, line: name, replies: entriesOf(line, q) });
      } else found.get(q.id)?.replies.push(...entriesOf(line, q));
    }
  }
  for (const { target, reply } of linked) {
    const own = mine.get(target);
    const prior = found.get(target);
    if (prior) prior.replies.push(reply);
    else if (own && pending(own)) found.set(target, { question: own, line: { id: here.id, name: here.name }, replies: [reply] });
  }

  /** When this line last spoke about each question: on its own thread, or in a reply kept here. */
  const spoke = new Map<string, string>();
  const heard = (id: string, at: string): void => {
    if (at > (spoke.get(id) ?? "")) spoke.set(id, at);
  };
  for (const q of mine.values()) {
    const target = questionReplyTarget(q);
    if (!target && !found.has(q.id)) continue;
    for (const e of questionThread(here.elements, q.id)?.entries ?? []) heard(target?.questionId ?? q.id, e.at);
    if (target && !spoke.has(target.questionId)) spoke.set(target.questionId, "");
  }

  const keep = Math.max(1, limits.replies ?? 3);
  const audience = limits.askOf?.trim().toLowerCase();
  const rows: LineQuestion[] = [];
  for (const { question: q, line, replies } of found.values()) {
    const onThisLine = mine.has(q.id);
    const forThisLine = askedOfLine(q.askOf, here);
    if (audience !== undefined && !forThisLine && !onThisLine && q.askOf.trim().toLowerCase() !== audience) continue;
    replies.sort((a, b) => a.at.localeCompare(b.at));
    const asked = askerWords(q);
    const last = spoke.get(q.id);
    const askedHere = onThisLine && !here.inherited?.has(q.id);
    rows.push({
      id: q.id,
      number: q.number,
      type: q.type,
      status: q.status,
      text: q.text,
      askOf: q.askOf,
      ...(asked ? { askedBy: asked } : {}),
      line,
      elementIds: q.anchor.elementIds,
      ...(q.anchor.point ? { point: q.anchor.point } : {}),
      forThisLine,
      onThisLine,
      waiting: (forThisLine || askedHere) && (last === undefined || last < (replies.at(-1)?.at ?? "")),
      replies: replies.slice(-keep),
      ...(replies.length > keep ? { earlierReplies: replies.length - keep } : {}),
    });
  }
  const rank = (r: LineQuestion): number => (r.waiting ? 0 : r.forThisLine ? 2 : 1);
  rows.sort((a, b) => rank(a) - rank(b) || a.number.localeCompare(b.number, "en", { numeric: true }) || a.id.localeCompare(b.id));
  return { questions: rows.slice(0, limits.questions ?? rows.length), total: rows.length, waiting: rows.filter((r) => r.waiting).length };
}
