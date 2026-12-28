import { canonicalJson, documentEvidenceOf, isDeterminationRecord, questionAt, type DocumentEvidenceAnchor, type ModelState } from "@permitzip/bim-kernel";
import { convert, isUnitCode } from "@permitzip/bim-units";

const STAGES = ["filing", "query", "response", "revised_drawing"] as const;
export type ClarificationStage = typeof STAGES[number];

export interface ClarificationEvidenceReviewSpec {
  readonly round: string;
  readonly questionId: string;
  readonly decisionIds: readonly string[];
  /** Stage membership is explicitly chosen, never inferred from filenames, dates or adjacent references. */
  readonly stages?: readonly {
    readonly stage: ClarificationStage;
    readonly recordId: string;
    readonly anchor: DocumentEvidenceAnchor;
  }[];
}

interface ClarificationClaim {
  readonly id: string;
  readonly version: number;
  readonly key: string;
  readonly subjectKind: string;
  readonly subjectId: string | null;
  readonly value: string | number | boolean;
  readonly unit?: string;
  readonly status: "anchored" | "unanchored" | "draft" | "superseded";
  readonly anchors: readonly DocumentEvidenceAnchor[];
}

export interface ClarificationEvidenceReview {
  readonly round: string;
  readonly modelRevision: number;
  readonly question: { readonly id: string; readonly version: number; readonly number: string; readonly status: string };
  readonly stages: readonly { readonly stage: ClarificationStage; readonly recordId: string; readonly status: "direct_pin" | "pending_read" | "ambiguous" | "unavailable"; readonly anchor?: DocumentEvidenceAnchor }[];
  readonly unstaged: readonly ClarificationStage[];
  readonly claims: readonly ClarificationClaim[];
  readonly unavailableDecisionIds: readonly string[];
  readonly differences: readonly { readonly leftId: string; readonly rightId: string; readonly kind: "disagreement" | "units_uncomparable" }[];
  readonly sourceBytes: "not_opened";
  readonly signatures: "not_checked";
}

const anchorKey = (a: DocumentEvidenceAnchor) => canonicalJson([a.assetRef, a.digest, a.locator]);
function exactAnchors(values: readonly unknown[]): DocumentEvidenceAnchor[] {
  const distinct = new Map<string, DocumentEvidenceAnchor>();
  for (const raw of values) {
    const anchor = documentEvidenceOf(raw);
    if (anchor) distinct.set(canonicalJson([anchorKey(anchor), anchor.reading]), anchor);
  }
  return [...distinct.values()];
}

function compareClaim(a: ClarificationClaim, b: ClarificationClaim): "same" | "disagreement" | "units_uncomparable" {
  if (a.unit === undefined && b.unit === undefined) return a.value === b.value ? "same" : "disagreement";
  if (typeof a.value !== "number" || typeof b.value !== "number" || !a.unit || !b.unit || !isUnitCode(a.unit) || !isUnitCode(b.unit)) return "units_uncomparable";
  try {
    const comparable = convert(b.value, b.unit, a.unit);
    if (!Number.isFinite(a.value) || !Number.isFinite(comparable)) return "units_uncomparable";
    const rounding = Number.EPSILON * 8 * Math.max(Math.abs(a.value), Math.abs(comparable));
    return Math.abs(a.value - comparable) <= rounding ? "same" : "disagreement";
  } catch {
    return "units_uncomparable";
  }
}

/** Reconcile only the explicitly selected native, saved records. Do not copy source content, decide, or write. */
export function clarificationEvidenceReview(model: ModelState, spec: ClarificationEvidenceReviewSpec): ClarificationEvidenceReview {
  const round = spec.round.trim();
  if (!round || round.length > 128) throw new Error("Name the clarification round in no more than 128 characters.");
  if (spec.decisionIds.length > 12 || (spec.stages?.length ?? 0) > 24) throw new Error("Select at most 12 decisions and 24 stage references for one round.");
  const q = questionAt(model.elements, spec.questionId);
  if (!q) throw new Error("Choose a question in the saved model slice.");
  const byRecord = new Map<string, readonly DocumentEvidenceAnchor[]>([[q.id, exactAnchors(q.evidence ?? [])]]);
  const claims: ClarificationClaim[] = [];
  const unavailableDecisionIds: string[] = [];
  for (const id of [...new Set(spec.decisionIds)].sort()) {
    const record = model.elements[id];
    if (!isDeterminationRecord(record) || !record.determination.links?.some((l) =>
      l.target.kind === "question" && l.target.id === q.id && !l.target.lineageId && (l.relation === "decided_from" || l.relation === "resolves"))) {
      unavailableDecisionIds.push(id);
      continue;
    }
    const d = record.determination;
    const anchors = exactAnchors([...(d.evidence ?? []), ...d.inputs.map((input) => input.evidence)]);
    byRecord.set(id, anchors);
    claims.push({
      id, version: record.version, key: d.key, subjectKind: d.subject.kind, subjectId: d.subject.id ?? null,
      value: d.value, ...(d.unit !== undefined ? { unit: d.unit } : {}),
      status: d.status === "recorded" ? (anchors.some((a) => a.reading === "direct") ? "anchored" : "unanchored")
        : d.status === "superseded" ? "superseded" : "draft",
      anchors: anchors.filter((a) => a.reading === "direct"),
    });
  }

  const claimedStages = new Set<ClarificationStage>();
  const stages: ClarificationEvidenceReview["stages"][number][] = [];
  for (const row of spec.stages ?? []) {
    const selector = documentEvidenceOf(row.anchor);
    if (!STAGES.includes(row.stage) || !selector) throw new Error("Choose a known stage and an exact asset digest and location.");
    const matches = byRecord.get(row.recordId)?.filter((a) => anchorKey(a) === anchorKey(selector)) ?? [];
    const [anchor] = matches;
    if (matches.length !== 1 || !anchor) {
      stages.push({ stage: row.stage, recordId: row.recordId, status: matches.length ? "ambiguous" : "unavailable" });
      continue;
    }
    if (anchor.reading === "direct") claimedStages.add(row.stage);
    stages.push({ stage: row.stage, recordId: row.recordId, status: anchor.reading === "direct" ? "direct_pin" : "pending_read", anchor });
  }
  const differences: ClarificationEvidenceReview["differences"][number][] = [];
  for (const [i, left] of claims.entries()) {
    if (left.status !== "anchored") continue;
    for (const right of claims.slice(i + 1)) {
      if (right.status !== "anchored" || left.key !== right.key || left.subjectKind !== right.subjectKind || left.subjectId !== right.subjectId) continue;
      const kind = compareClaim(left, right);
      if (kind !== "same") differences.push({ leftId: left.id, rightId: right.id, kind });
    }
  }
  return {
    round, modelRevision: model.revision,
    question: { id: q.id, version: q.version, number: q.number, status: q.status },
    stages, unstaged: STAGES.filter((stage) => !claimedStages.has(stage)),
    claims, unavailableDecisionIds, differences, sourceBytes: "not_opened", signatures: "not_checked",
  };
}
