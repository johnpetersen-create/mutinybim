// SPDX-License-Identifier: Apache-2.0
import { isUnitCode } from "@permitzip/bim-units";
import { COMPONENT_METRICS } from "../documents/component-catalog";
import { inUnit } from "../documents/component-units";
import { isReadonlyArray } from "../is-readonly-array";
import type { BimElement } from "../types";
import { supersededTargets } from "./coverage";
import {
  submittalLineReview,
  type SubmittalBillLine,
  type SubmittalLineRating,
  type SubmittalLineReview,
  type SubmittalLineReviewInput,
  type SubmittalLineReviewRow,
  type SubmittalLineSelection,
  type SubmittalSelectionNotInBill,
} from "./line-review";
import { compareSubmittalPages, indexSubmittalPages, type SubmittalPageComparison, type SubmittalPagePin } from "./page-digests";
import { submittalsIn } from "./records";
import type { SubmittalElement } from "./types";

/**
 * Submittal revision comparison (#2346, second slice): two revisions of one
 * supplier submittal, line by line, and what each change means against the
 * same selection and the same catalog ratings.
 *
 * - **Both revisions are read the same way.** Each side's bill is reviewed
 *   with `submittalLineReview` against one selection (what the current
 *   record is offered for, unless the script gives its own), one pinned
 *   catalog and one design condition, so a difference is a difference in
 *   the bills, never in the scope.
 * - **Lines match by id.** A line on only one side is added or removed; a
 *   line on both whose parts, type, variant, quantity or need differ is
 *   changed. Needs compare in the metric's own unit.
 * - **A revision is either the same record** (two bills the author reads off
 *   two packages, each with its own revision label) **or a later record
 *   that supersedes the earlier one** through a `supersedes` link, directly
 *   or along the chain.
 * - **Validity dates** of each package's documents (datasheets,
 *   certificates, quotations) are read at the review date: `valid`,
 *   `expired`, `not_yet_valid` or `no_dates`. Dates are YYYY-MM-DD and both
 *   ends count as valid. Each document also reports its `validityTransition`
 *   between revisions (for example `renewed` or `expired`).
 * - **Optional page digests** (`pages`, preferring `sha384` or `sha512`) pin
 *   each page by content digest, compare page slots across revisions
 *   (`added`, `removed`, `changed`, `unchanged`) and group byte-identical
 *   pages within and across revisions.
 *
 * Reads only. It never sets a review state, approves a revision or picks
 * equipment.
 */

type Elements = Readonly<Record<string, BimElement>>;

/** One document of a package and the dates its issuer says it is valid between. */
export interface SubmittalDocumentDates {
  /** Unique within the package; the same id on both sides is the same document. */
  readonly id: string;
  readonly label?: string;
  /** YYYY-MM-DD, inclusive. */
  readonly validFrom?: string;
  /** YYYY-MM-DD, inclusive. */
  readonly validUntil?: string;
}

/** One revision's package, as the author reads it. */
export interface SubmittalRevisionSide {
  readonly submittalId: string;
  /** The revision as the package numbers it. Absent: the record's own revision. */
  readonly revision?: string;
  readonly lines: readonly SubmittalBillLine[];
  readonly cover?: SubmittalLineReviewInput["cover"];
  readonly documents?: readonly SubmittalDocumentDates[];
  /** Optional pinned page digests (prefer sha384 or sha512) for byte-identical page grouping and cross-revision page comparison. */
  readonly pages?: readonly SubmittalPagePin[];
}

export interface SubmittalRevisionCompareInput {
  readonly previous: SubmittalRevisionSide;
  readonly current: SubmittalRevisionSide;
  /** The date the comparison is read at, YYYY-MM-DD. */
  readonly reviewDate: string;
  /** One selection for both revisions. Absent: what the current record is offered for. */
  readonly selection?: SubmittalLineReviewInput["selection"];
  readonly catalog?: SubmittalLineReviewInput["catalog"];
  readonly condition?: SubmittalLineReviewInput["condition"];
}

export type SubmittalLineChange = "added" | "removed" | "changed" | "unchanged";
export type SubmittalChangeEffect = "improves" | "worsens" | "mixed" | "neutral";
export type SubmittalDocumentStatus = "valid" | "expired" | "not_yet_valid" | "no_dates";
export type SubmittalDocumentValidityTransition =
  | "renewed"
  | "expired"
  | "became_not_yet_valid"
  | "dates_added"
  | "dates_cleared"
  | "unchanged"
  | "added"
  | "removed";

/** One field that differs between the two revisions of a line, as text. */
export interface SubmittalLineFieldChange {
  readonly field: "partIds" | "typeId" | "variantId" | "quantity" | "need";
  readonly previous: string;
  readonly current: string;
}

/** How a line stands on one side: its selection and rating statuses. */
export interface SubmittalLineStanding {
  readonly selection: Exclude<SubmittalLineSelection, "selection_not_in_bill">;
  readonly rating: SubmittalLineRating;
  readonly words: string;
}

export interface SubmittalLineDelta {
  readonly id: string;
  readonly label: string;
  readonly change: SubmittalLineChange;
  readonly fields: readonly SubmittalLineFieldChange[];
  readonly previous: SubmittalLineStanding | null;
  readonly current: SubmittalLineStanding | null;
  /** What the change does to the line's standing against the selection and its rating. */
  readonly effect: SubmittalChangeEffect;
  readonly meaning: readonly string[];
}

export interface SubmittalDocumentReading {
  readonly validFrom: string | null;
  readonly validUntil: string | null;
  readonly atReviewDate: SubmittalDocumentStatus;
}

export interface SubmittalDocumentDelta {
  readonly id: string;
  readonly label: string;
  readonly change: SubmittalLineChange;
  /** How this document's validity standing at the review date changed between revisions. */
  readonly validityTransition: SubmittalDocumentValidityTransition;
  readonly previous: SubmittalDocumentReading | null;
  readonly current: SubmittalDocumentReading | null;
}

export interface SubmittalRevisionComparison {
  readonly previous: { readonly submittalId: string; readonly revision: string };
  readonly current: { readonly submittalId: string; readonly revision: string };
  /** How the two revisions are tied: one record read twice, or a later record that supersedes the earlier one. */
  readonly link: "same_record" | "supersedes";
  readonly reviewDate: string;
  readonly selection: SubmittalLineReview["selection"];
  readonly lines: readonly SubmittalLineDelta[];
  /** Selected parts and types the previous bill left out and the current one names. */
  readonly nowBilled: readonly SubmittalSelectionNotInBill[];
  /** Selected parts and types the previous bill named and the current one leaves out. */
  readonly noLongerBilled: readonly SubmittalSelectionNotInBill[];
  readonly coverDisagrees: { readonly previous: number; readonly current: number };
  readonly documents: readonly SubmittalDocumentDelta[];
  /** Present when either revision supplies optional `pages`: page slot deltas and byte-identical page groups. */
  readonly pageDigests?: SubmittalPageComparison;
  readonly reviews: { readonly previous: SubmittalLineReview; readonly current: SubmittalLineReview };
  readonly totals: {
    readonly added: number;
    readonly removed: number;
    readonly changed: number;
    readonly unchanged: number;
    readonly improves: number;
    readonly worsens: number;
    readonly nowBilled: number;
    readonly noLongerBilled: number;
    /** Current documents not valid at the review date (expired or not yet valid). */
    readonly documentsNotValid: number;
  };
  readonly limits: readonly string[];
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

function day(v: unknown, what: string): string {
  if (typeof v !== "string" || !DATE.test(v)) throw new Error(`${what} must be a date, YYYY-MM-DD`);
  const [y, m, d] = v.split("-").map(Number) as [number, number, number];
  const t = new Date(Date.UTC(y, m - 1, d));
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== m - 1 || t.getUTCDate() !== d) throw new Error(`${what} is not a real date (${v})`);
  return v;
}

function readDocuments(side: SubmittalRevisionSide, which: string, reviewDate: string): Map<string, { label: string; reading: SubmittalDocumentReading }> {
  const out = new Map<string, { label: string; reading: SubmittalDocumentReading }>();
  if (side.documents === undefined) return out;
  if (!isReadonlyArray(side.documents)) throw new Error(`The ${which} revision's documents must be a list`);
  for (const doc of side.documents) {
    if (typeof doc?.id !== "string" || !doc.id.trim()) throw new Error(`Each of the ${which} revision's documents needs an id`);
    if (out.has(doc.id)) throw new Error(`Two of the ${which} revision's documents are both ${doc.id}`);
    const from = doc.validFrom === undefined ? null : day(doc.validFrom, `Document ${doc.id}'s validFrom`);
    const until = doc.validUntil === undefined ? null : day(doc.validUntil, `Document ${doc.id}'s validUntil`);
    if (from && until && from > until) throw new Error(`Document ${doc.id} is valid until before it is valid from`);
    const atReviewDate: SubmittalDocumentStatus = !from && !until ? "no_dates" : from && reviewDate < from ? "not_yet_valid" : until && reviewDate > until ? "expired" : "valid";
    out.set(doc.id, { label: doc.label ?? doc.id, reading: { validFrom: from, validUntil: until, atReviewDate } });
  }
  return out;
}

/** Whether `later` supersedes `earlier`, directly or along a chain of supersedes links. */
function supersedes(byId: ReadonlyMap<string, SubmittalElement>, later: string, earlier: string): boolean {
  const seen = new Set<string>([later]);
  for (const id of seen) {
    const next = byId.get(id);
    for (const target of next ? supersededTargets(next) : []) {
      if (target === earlier) return true;
      seen.add(target);
    }
  }
  return false;
}

// A part list is a set in submittalLineReview. Quote ids that would look
// like multiple parts or like a missing value in the reported fields.
function displayId(id: string | undefined, missing: string): string {
  if (id === undefined) return missing;
  return id === missing || /[",]/.test(id) ? JSON.stringify(id) : id;
}

const displayParts = (ids: readonly string[]) => ids.map((id) => displayId(id, "none")).join(", ") || "none";

function needText(line: SubmittalBillLine): string {
  const need = line.need;
  if (!need) return "none";
  const unit = Object.hasOwn(COMPONENT_METRICS, need.metric) ? COMPONENT_METRICS[need.metric] : null;
  const amount = (a: { readonly value: number; readonly unit: string } | undefined) => {
    if (!a) return null;
    if (unit && isUnitCode(a.unit) && Number.isFinite(a.value)) {
      try { return `${inUnit(a.value, a.unit, unit.kind, unit.unit)} ${unit.unit}`; } catch { /* the review names the bad unit */ }
    }
    return `${a.value} ${a.unit}`;
  };
  const least = amount(need.atLeast);
  const most = amount(need.atMost);
  return [String(need.metric), least ? `at least ${least}` : null, most ? `at most ${most}` : null].filter(Boolean).join(" ");
}

function fieldChanges(a: SubmittalBillLine, b: SubmittalBillLine): SubmittalLineFieldChange[] {
  const out: SubmittalLineFieldChange[] = [];
  const add = (field: SubmittalLineFieldChange["field"], previous: string, current: string) => { if (previous !== current) out.push({ field, previous, current }); };
  const oldParts = [...new Set(a.partIds)].sort();
  const newParts = [...new Set(b.partIds)].sort();
  if (oldParts.length !== newParts.length || oldParts.some((id, index) => id !== newParts[index])) {
    out.push({ field: "partIds", previous: displayParts(oldParts), current: displayParts(newParts) });
  }
  add("typeId", displayId(a.typeId, "none"), displayId(b.typeId, "none"));
  add("variantId", displayId(a.variantId, "not stated"), displayId(b.variantId, "not stated"));
  add("quantity", a.quantity === undefined ? "not stated" : String(a.quantity), b.quantity === undefined ? "not stated" : String(b.quantity));
  add("need", needText(a), needText(b));
  return out;
}

const PROBLEM_RATINGS: ReadonlySet<SubmittalLineRating> = new Set(["does_not_meet", "outside_tested_range", "no_rating"]);
const SELECTION_WORDS = { matches_selection: "matches the selection", not_in_selection: "is not in the selection" } as const;
const RATING_WORDS: Readonly<Record<SubmittalLineRating, string>> = {
  meets: "meets its need", does_not_meet: "does not meet its need", outside_tested_range: "is outside its tested range",
  no_rating: "has no rating", not_checked: "is not checked",
};

const RATING_PAST: Readonly<Record<SubmittalLineRating, string>> = {
  meets: "met its need", does_not_meet: "did not meet its need", outside_tested_range: "was outside its tested range",
  no_rating: "had no rating", not_checked: "was not checked",
};

function standing(row: SubmittalLineReviewRow): SubmittalLineStanding {
  return { selection: row.selection, rating: row.rating.status, words: row.rating.words };
}

function lineDelta(id: string, a: { line: SubmittalBillLine; row: SubmittalLineReviewRow } | undefined, b: { line: SubmittalBillLine; row: SubmittalLineReviewRow } | undefined): SubmittalLineDelta {
  const label = (b ?? a)?.row.label ?? id;
  const previous = a ? standing(a.row) : null;
  const current = b ? standing(b.row) : null;
  if (!a && b) {
    const problems = b.row.selection === "not_in_selection" || PROBLEM_RATINGS.has(b.row.rating.status);
    return { id, label, change: "added", fields: [], previous, current, effect: problems ? "worsens" : "neutral",
      meaning: [`Added: it ${SELECTION_WORDS[b.row.selection]} and ${RATING_WORDS[b.row.rating.status]}`] };
  }
  if (a && !b) {
    const cleared = a.row.selection === "not_in_selection";
    return { id, label, change: "removed", fields: [], previous, current, effect: cleared ? "improves" : "neutral",
      meaning: [cleared ? "Removed: it was not in the selection" : `Removed: it ${SELECTION_WORDS[a.row.selection]} before`] };
  }
  if (!a || !b) throw new Error(`Line ${id} is on neither revision`);
  const fields = fieldChanges(a.line, b.line);
  let better = 0;
  let worse = 0;
  const meaning: string[] = [];
  if (a.row.selection !== b.row.selection) {
    if (b.row.selection === "matches_selection") { better++; meaning.push("Now matches the selection"); }
    else { worse++; meaning.push("No longer matches the selection"); }
  }
  const ra = a.row.rating.status;
  const rb = b.row.rating.status;
  if (ra !== rb) {
    if (rb === "meets") better++;
    else if (ra === "meets" || (PROBLEM_RATINGS.has(rb) && !PROBLEM_RATINGS.has(ra))) worse++;
    meaning.push(`Rating ${RATING_PAST[ra]} before, now ${RATING_WORDS[rb]}`);
  }
  for (const f of fields) meaning.push(`${f.field === "partIds" ? "Parts" : f.field === "typeId" ? "Type" : f.field === "variantId" ? "Variant" : f.field === "quantity" ? "Quantity" : "Need"} ${f.previous} → ${f.current}`);
  const effect: SubmittalChangeEffect = better && worse ? "mixed" : better ? "improves" : worse ? "worsens" : "neutral";
  return { id, label, change: fields.length > 0 ? "changed" : "unchanged", fields, previous, current, effect, meaning };
}

const refKey = (s: SubmittalSelectionNotInBill) => ("partId" in s.ref ? `part:${s.ref.partId}` : `type:${s.ref.typeId}`);

function validityTransitionOf(
  previous: SubmittalDocumentReading | null,
  current: SubmittalDocumentReading | null,
): SubmittalDocumentValidityTransition {
  if (!previous && current) return "added";
  if (previous && !current) return "removed";
  if (!previous || !current) return "unchanged";
  const a = previous.atReviewDate;
  const b = current.atReviewDate;
  if (a === b) return "unchanged";
  if (a === "no_dates") return "dates_added";
  if (b === "no_dates") return "dates_cleared";
  if (b === "valid") return "renewed";
  if (b === "expired") return "expired";
  return "became_not_yet_valid";
}

/** Two revisions of one supplier submittal: added, removed and changed lines, what each change means, and document dates at the review date. */
export function compareSubmittalRevisions(elements: Elements, input: SubmittalRevisionCompareInput): SubmittalRevisionComparison {
  const reviewDate = day(input.reviewDate, "reviewDate");
  for (const [which, side] of [["previous", input.previous], ["current", input.current]] as const) {
    if (typeof side !== "object" || side === null) throw new Error(`Give the ${which} revision`);
    if (typeof side.submittalId !== "string" || !side.submittalId.trim()) throw new Error(`The ${which} revision needs its submittalId`);
    if (side.revision !== undefined && (typeof side.revision !== "string" || !side.revision.trim())) throw new Error(`The ${which} revision's label must be text`);
  }
  const records = new Map(submittalsIn(elements).map((s) => [s.id as string, s]));
  const prevRecord = records.get(input.previous.submittalId);
  const curRecord = records.get(input.current.submittalId);
  if (!prevRecord) throw new Error(`No submittal ${input.previous.submittalId} in the model`);
  if (!curRecord) throw new Error(`No submittal ${input.current.submittalId} in the model`);
  const sameRecord = prevRecord.id === curRecord.id;
  if (!sameRecord && !supersedes(records, curRecord.id, prevRecord.id)) {
    throw new Error(`${curRecord.id} does not supersede ${prevRecord.id}: link the later record with documents.linkRecords, relation "supersedes"`);
  }
  if (!sameRecord && supersedes(records, prevRecord.id, curRecord.id)) {
    throw new Error(`A supersedes cycle between ${prevRecord.id} and ${curRecord.id} makes the revision order ambiguous`);
  }
  const prevRevision = input.previous.revision ?? prevRecord.submittal.revision;
  const curRevision = input.current.revision ?? curRecord.submittal.revision;
  if (sameRecord && prevRevision === curRevision) throw new Error("Both sides are the same record and the same revision: give each side's revision label");

  // The current revision fixes the scope; the previous one is read against it.
  const shared = {
    ...(input.selection !== undefined ? { selection: input.selection } : {}),
    ...(input.catalog !== undefined ? { catalog: input.catalog } : {}),
    ...(input.condition !== undefined ? { condition: input.condition } : {}),
  };
  const side = (s: SubmittalRevisionSide) => ({
    submittalId: s.submittalId,
    lines: s.lines,
    ...(s.cover !== undefined ? { cover: s.cover } : {}),
    ...(s.pages !== undefined ? { pages: s.pages } : {}),
  });
  const current = submittalLineReview(elements, { ...side(input.current), ...shared });
  const previous = submittalLineReview(elements, { ...side(input.previous), ...shared, selection: { partIds: current.selection.partIds, typeIds: current.selection.typeIds } });

  const hasPages = input.previous.pages !== undefined || input.current.pages !== undefined;
  const pageDigests = hasPages
    ? compareSubmittalPages(
      previous.pageDigests ?? indexSubmittalPages([], "the previous revision"),
      current.pageDigests ?? indexSubmittalPages([], "the current revision"),
    )
    : undefined;

  const pair = (s: SubmittalRevisionSide, r: SubmittalLineReview) => new Map(s.lines.map((line, i) => [line.id, { line, row: r.lines[i] as SubmittalLineReviewRow }]));
  const prevLines = pair(input.previous, previous);
  const curLines = pair(input.current, current);
  const ids = [...curLines.keys(), ...[...prevLines.keys()].filter((id) => !curLines.has(id))];
  const lines = ids.map((id) => lineDelta(id, prevLines.get(id), curLines.get(id)));

  const prevMissing = new Map(previous.selectionNotInBill.map((s) => [refKey(s), s]));
  const curMissing = new Map(current.selectionNotInBill.map((s) => [refKey(s), s]));
  const nowBilled = [...prevMissing].filter(([k]) => !curMissing.has(k)).map(([, s]) => s);
  const noLongerBilled = [...curMissing].filter(([k]) => !prevMissing.has(k)).map(([, s]) => s);

  const prevDocs = readDocuments(input.previous, "previous", reviewDate);
  const curDocs = readDocuments(input.current, "current", reviewDate);
  const docIds = [...curDocs.keys(), ...[...prevDocs.keys()].filter((id) => !curDocs.has(id))];
  const documents: SubmittalDocumentDelta[] = docIds.map((id) => {
    const a = prevDocs.get(id);
    const b = curDocs.get(id);
    const change: SubmittalLineChange = !a ? "added" : !b ? "removed" : a.reading.validFrom !== b.reading.validFrom || a.reading.validUntil !== b.reading.validUntil ? "changed" : "unchanged";
    const previousReading = a?.reading ?? null;
    const currentReading = b?.reading ?? null;
    return {
      id,
      label: (b ?? a)?.label ?? id,
      change,
      validityTransition: validityTransitionOf(previousReading, currentReading),
      previous: previousReading,
      current: currentReading,
    };
  });

  const count = (pred: (l: SubmittalLineDelta) => boolean) => lines.filter(pred).length;
  return {
    previous: { submittalId: prevRecord.id, revision: prevRevision },
    current: { submittalId: curRecord.id, revision: curRevision },
    link: sameRecord ? "same_record" : "supersedes",
    reviewDate,
    selection: current.selection,
    lines,
    nowBilled,
    noLongerBilled,
    coverDisagrees: { previous: previous.totals.coverDisagrees, current: current.totals.coverDisagrees },
    documents,
    ...(pageDigests !== undefined ? { pageDigests } : {}),
    reviews: { previous, current },
    totals: {
      added: count((l) => l.change === "added"),
      removed: count((l) => l.change === "removed"),
      changed: count((l) => l.change === "changed"),
      unchanged: count((l) => l.change === "unchanged"),
      improves: count((l) => l.effect === "improves"),
      worsens: count((l) => l.effect === "worsens"),
      nowBilled: nowBilled.length,
      noLongerBilled: noLongerBilled.length,
      documentsNotValid: documents.filter((d) => d.current && (d.current.atReviewDate === "expired" || d.current.atReviewDate === "not_yet_valid")).length,
    },
    limits: [
      "Both bills are what the script states, read against one selection, catalog and design condition. Nothing is read from the submittal's files.",
      "Lines match by their id; a line renumbered between revisions reads as one removed and one added.",
      "Document dates are as the script states them, read at the review date. Nothing checks a certificate is genuine.",
      ...(pageDigests !== undefined
        ? ["Page digests are as the script states them; identical-page groups match exact recorded digests across and within revisions (use one algorithm such as sha384 or sha512)."]
        : []),
      "Reads only: it never sets a review state, approves a revision or picks equipment.",
    ],
  };
}
