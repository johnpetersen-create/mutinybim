// SPDX-License-Identifier: Apache-2.0
import { CALC_OPTION_LENGTH, optionPieces, readOptionPieces } from "../blocks/option-text";
import {
  FEEDBACK_LOG_RECORD_KINDS,
  feedbackLogEntries,
  type FeedbackLogEntry,
  type FeedbackLogRecordKind,
} from "../graph/feedback-log";
import type { PackRefusal } from "../packs/points";
import type { ElementId, ModelState } from "../types";
import type { CalcSheetBuildRequest, CalcSheetTemplateRow } from "./point";
import type { CalcSheetSpec } from "./types";

/**
 * Live status-filterable feedback log schedule as a calculation block (#2261).
 *
 * Stores only its filter options (`statuses`, `kinds`, `elementIds`, optional
 * `title`) — zero cached rows. Every time a sheet draws or prints, the block
 * queries the model live via `feedbackLogEntries`, so answering a question,
 * recording or retracting a finding decision, or superseding a determination
 * updates the sheet immediately.
 *
 * Trade-neutral kernel template (no add-on required). Placed by scripts with
 * `documents.feedbackLogSchedule` or `documents.placeCalcBlock`.
 */

export const FEEDBACK_LOG_SHEET_ID = "kernel.feedback_log";

const PIECES_MAX = 20;
const VALID_KINDS = new Set<string>(FEEDBACK_LOG_RECORD_KINDS);

export interface FeedbackLogScheduleInput {
  readonly title?: string;
  readonly statuses?: readonly string[];
  readonly kinds?: readonly FeedbackLogRecordKind[];
  readonly elementIds?: readonly string[];
}

function cleanStrings(list: readonly string[] | undefined): string[] | undefined {
  if (!list || list.length === 0) return undefined;
  const cleaned = [...new Set(list.map((s) => s.trim()).filter(Boolean))];
  return cleaned.length > 0 ? cleaned : undefined;
}

/** Encode filter input into flat block options (`<= 400` chars per key). */
export function feedbackLogSheetOptions(input: FeedbackLogScheduleInput = {}): Readonly<Record<string, string>> {
  const out: Record<string, string> = {};
  if (input.title !== undefined) {
    const trimmed = input.title.trim();
    if (trimmed.length > CALC_OPTION_LENGTH) throw new Error(`title must be at most ${CALC_OPTION_LENGTH} characters`);
    if (trimmed) out.title = trimmed;
  }
  const statuses = cleanStrings(input.statuses);
  if (statuses) {
    const pieces = optionPieces("s", JSON.stringify(statuses));
    if (Object.keys(pieces).length > PIECES_MAX) throw new Error("too many status filters for one feedback log block");
    Object.assign(out, pieces);
  }
  const kinds = cleanStrings(input.kinds);
  if (kinds) {
    for (const k of kinds) {
      if (!VALID_KINDS.has(k)) throw new Error(`unknown feedback log kind "${k}"; use ${FEEDBACK_LOG_RECORD_KINDS.join(", ")}`);
    }
    out.kinds = kinds.join(",");
  }
  const elementIds = cleanStrings(input.elementIds);
  if (elementIds) {
    const pieces = optionPieces("e", JSON.stringify(elementIds));
    if (Object.keys(pieces).length > PIECES_MAX) throw new Error("too many element IDs for one feedback log block");
    Object.assign(out, pieces);
  }
  return out;
}

/** Parse and validate block options back into a `FeedbackLogScheduleInput`. */
export function feedbackLogInputFromOptions(options: Readonly<Record<string, unknown>> | undefined): FeedbackLogScheduleInput | PackRefusal {
  const o = options ?? {};
  const unknown = Object.keys(o).filter((k) => k !== "title" && k !== "kinds" && !/^[se]\d+$/.test(k));
  if (unknown.length > 0) {
    return { refused: `A feedback log schedule block takes only title, statuses, kinds, and elementIds; ${unknown.join(", ")} is not recognized.` };
  }

  let title: string | undefined;
  if (o.title !== undefined) {
    if (typeof o.title !== "string") return { refused: "Feedback log schedule title must be text." };
    const trimmed = o.title.trim();
    if (trimmed) title = trimmed;
  }

  let statuses: string[] | undefined;
  const rawStatuses = readOptionPieces(o, "s");
  if (rawStatuses !== null && typeof rawStatuses !== "string") return rawStatuses;
  if (typeof rawStatuses === "string") {
    try {
      const parsed: unknown = JSON.parse(rawStatuses);
      if (!Array.isArray(parsed) || !parsed.every((v) => typeof v === "string")) {
        return { refused: "Feedback log schedule statuses must be a list of strings." };
      }
      statuses = cleanStrings(parsed);
    } catch {
      return { refused: "Feedback log schedule statuses are unreadable." };
    }
  }

  let kinds: FeedbackLogRecordKind[] | undefined;
  if (o.kinds !== undefined) {
    if (typeof o.kinds !== "string") return { refused: "Feedback log schedule kinds must be comma-separated text." };
    const list = cleanStrings(o.kinds.split(","));
    if (list) {
      for (const k of list) {
        if (!VALID_KINDS.has(k)) {
          return { refused: `Unknown feedback log kind "${k}"; use ${FEEDBACK_LOG_RECORD_KINDS.join(", ")}.` };
        }
      }
      kinds = list as FeedbackLogRecordKind[];
    }
  }

  let elementIds: string[] | undefined;
  const rawElements = readOptionPieces(o, "e");
  if (rawElements !== null && typeof rawElements !== "string") return rawElements;
  if (typeof rawElements === "string") {
    try {
      const parsed: unknown = JSON.parse(rawElements);
      if (!Array.isArray(parsed) || !parsed.every((v) => typeof v === "string")) {
        return { refused: "Feedback log schedule elementIds must be a list of strings." };
      }
      elementIds = cleanStrings(parsed);
    } catch {
      return { refused: "Feedback log schedule elementIds are unreadable." };
    }
  }

  return {
    ...(title !== undefined ? { title } : {}),
    ...(statuses !== undefined ? { statuses } : {}),
    ...(kinds !== undefined ? { kinds } : {}),
    ...(elementIds !== undefined ? { elementIds } : {}),
  };
}

const KIND_LABELS: Readonly<Record<FeedbackLogRecordKind, string>> = {
  question: "Question",
  finding_decision: "Finding",
  determination: "Decision",
  divergence: "Divergence",
};

function printable(text: string, maxLen: number): string {
  const clean = text.replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").replace(/\|/g, "/").trim();
  if (!clean) return "-";
  return clean.length > maxLen ? `${clean.slice(0, maxLen - 3)}...` : clean;
}

function rowCells(entry: FeedbackLogEntry): string[] {
  const kindLabel = entry.kind === "question" && entry.recordType !== "question"
    ? `${KIND_LABELS.question} (${entry.recordType.replace(/_/g, " ")})`
    : KIND_LABELS[entry.kind];
  const elementsText = entry.elementLabels.length > 0 ? entry.elementLabels.slice(0, 4).join(", ") + (entry.elementLabels.length > 4 ? ` +${entry.elementLabels.length - 4}` : "") : "-";
  const day = entry.date ? entry.date.slice(0, 10) : "";
  const byDate = [entry.actor, day].filter(Boolean).join(" / ") || "-";
  return [
    printable(kindLabel, 32),
    printable(entry.label, 64),
    printable(entry.statusWords, 24),
    printable(elementsText, 40),
    printable(entry.summary, 160),
    printable(byDate, 48),
  ];
}

/** Build the live CalcSheetSpec for a feedback log schedule block on `model`. */
export function feedbackLogSheetSpec(model: Pick<ModelState, "elements">, input: FeedbackLogScheduleInput = {}): CalcSheetSpec {
  const report = feedbackLogEntries(model, {
    ...(input.statuses ? { statuses: input.statuses } : {}),
    ...(input.kinds ? { kinds: input.kinds } : {}),
    ...(input.elementIds ? { elementIds: input.elementIds } : {}),
  });

  const statusDesc = report.filter.statuses ? report.filter.statuses.join(", ") : "all statuses";
  const kindDesc = report.filter.kinds ? report.filter.kinds.map((k) => KIND_LABELS[k].toLowerCase()).join(", ") : "all record kinds";
  const scopeDesc = report.filter.elementIds ? `${report.filter.elementIds.length} element${report.filter.elementIds.length === 1 ? "" : "s"}` : "whole model";
  const breakdown = [
    `${report.byKind.question} question${report.byKind.question === 1 ? "" : "s"}`,
    `${report.byKind.finding_decision} finding decision${report.byKind.finding_decision === 1 ? "" : "s"}`,
    `${report.byKind.determination} determination${report.byKind.determination === 1 ? "" : "s"}`,
    `${report.byKind.divergence} divergence${report.byKind.divergence === 1 ? "" : "s"}`,
  ].join(", ");

  const title = input.title ?? `Feedback log (${statusDesc})`;
  const rows = report.entries.length > 0
    ? report.entries.map(rowCells)
    : [["-", "-", "-", "-", `No feedback records match status: ${statusDesc}.`, "-"]];

  const reads = new Set<ElementId>();
  for (const entry of report.entries) {
    reads.add(entry.id as ElementId);
    for (const eid of entry.elementIds) reads.add(eid as ElementId);
  }
  for (const eid of input.elementIds ?? []) reads.add(eid as ElementId);

  return {
    template: FEEDBACK_LOG_SHEET_ID,
    title,
    inputs: [{
      key: "entries",
      label: "Matching records",
      unit: "1",
      bind: { from: "typed", value: report.total },
      basis: `live filter: status=${statusDesc}; kinds=${kindDesc}; scope=${scopeDesc} (${breakdown})`,
    }],
    lookups: [],
    steps: [],
    checks: [],
    citations: [],
    sections: [{
      title: "Feedback log",
      headers: ["Kind", "Reference", "Status", "Elements", "Summary", "By / Date"],
      rows,
    }],
    result: { key: "entries", label: "Matching records" },
    reads: [...reads],
  };
}

const WATCHED_KINDS = new Set<string>(["question", "question_answer", "finding_disposition", "determination", "divergence"]);

export const FEEDBACK_LOG_SHEET: CalcSheetTemplateRow = {
  id: FEEDBACK_LOG_SHEET_ID,
  label: "Feedback log schedule",
  discipline: "general",
  additionalReads: (_model, request) => {
    const input = feedbackLogInputFromOptions(request.options);
    const named = !("refused" in input) && input.elementIds ? new Set(input.elementIds) : null;
    return (el) => WATCHED_KINDS.has(el.kind) || (named !== null && named.has(el.id));
  },
  build(model: ModelState, request: CalcSheetBuildRequest) {
    const input = feedbackLogInputFromOptions(request.options);
    if ("refused" in input) return input;
    return feedbackLogSheetSpec(model, input);
  },
};
