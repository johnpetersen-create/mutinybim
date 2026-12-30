import { elementLevel, elementsOfKind, resolveUnderlayVectors, validityOf, type BimElement, type Command, type InputRef, type ModelState } from "@permitzip/bim-kernel";

const REVIEW_KEY = "coordination.opening_review";
const OWNER = "coordination.opening_owner";
const WALL = "coordination.opening_host";
const LEVEL = "coordination.opening_level";
const DRAWING = "coordination.opening_drawing";
const RELATED = "coordination.opening_input";
const removed = (el: BimElement) => "deleted" in el && el.deleted === true;

export interface OpeningReviewSpec {
  readonly id?: string;
  readonly openingId: string;
  readonly owner: string;
  readonly decidedBy: string;
  readonly reason: string;
  readonly disposition: "proposed" | "accepted";
  readonly drawingId?: string;
  readonly relatedElementIds?: readonly string[];
  /** Records a new decision in place of this exact earlier review, without discarding history. */
  readonly replaces?: string;
}

export interface ReviewedOpeningRow {
  readonly reviewId: string;
  readonly openingId: string;
  readonly hostId: string;
  readonly levelId: string;
  readonly mark: string;
  readonly widthMm: number;
  readonly heightMm: number;
  readonly centerMm: { readonly x: number; readonly y: number };
  readonly owner: string;
  readonly decidedBy: string;
  readonly inputIds: readonly string[];
  readonly reviewedRevision: number;
}

export interface OpeningReviewSchedule {
  readonly modelRevision: number;
  readonly accepted: readonly ReviewedOpeningRow[];
  readonly withheld: readonly {
    readonly reviewId: string;
    readonly openingId: string | null;
    readonly reason: "pending" | "superseded" | "stale" | "unchecked" | "conflicting";
  }[];
}

/** Reuse the normal Storybook decision and supersession commands. No opening or permission changes. */
export function planOpeningReview(model: ModelState, id: string, spec: OpeningReviewSpec): Command {
  const opening = model.elements[spec.openingId];
  if (opening?.kind !== "opening" || removed(opening)) throw new Error("Choose an existing opening to review.");
  const wall = model.elements[opening.hostId];
  const level = wall?.kind === "wall" ? elementLevel(model.elements, wall) : undefined;
  if (wall?.kind !== "wall" || removed(wall) || !level) throw new Error("Read the opening’s wall and level before recording a review.");
  if (!spec.owner.trim() || !spec.decidedBy.trim() || !spec.reason.trim()) throw new Error("Name the opening owner, reviewer and reason.");

  const inputs: InputRef[] = [
    { key: OWNER, value: spec.owner.trim() },
    { key: WALL, elementId: wall.id },
    { key: LEVEL, elementId: level.id },
  ];
  if (spec.drawingId) {
    const drawing = model.elements[spec.drawingId];
    if (drawing?.kind !== "drawing_underlay" || drawing.levelId !== level.id) {
      throw new Error("Choose a vector drawing linked on the opening’s level.");
    }
    const resolved = resolveUnderlayVectors(model.elements, drawing);
    if (resolved.status === "missing") throw new Error(resolved.reason);
    if (resolved.status === "none") throw new Error("Choose a vector drawing linked on the opening’s level.");
    inputs.push({ key: DRAWING, elementId: drawing.id });
  }
  const pinned = new Set([opening.id, ...inputs.flatMap(({ elementId }) => elementId ? [elementId] : [])]);
  function pinRelated(dep: string) {
    if (pinned.has(dep)) return;
    pinned.add(dep);
    inputs.push({ key: RELATED, elementId: dep });
  }
  for (const dep of spec.relatedElementIds ?? []) {
    const element = model.elements[dep];
    if (!element || removed(element)) throw new Error(`The related record "${dep}" is not available. Read it before recording a review.`);
    pinRelated(element.id);
    if (element.kind === "part") {
      if (model.elements[element.typeId]?.kind !== "part_type") throw new Error(`Read the type for the related part "${dep}" before recording a review.`);
      pinRelated(element.typeId);
    }
  }
  if (inputs.length > 50) throw new Error("Choose no more than 50 inputs for this opening review.");
  const fields = {
    title: `Opening review: ${opening.mark || opening.id}`,
    value: "accepted",
    reasoning: spec.reason.trim(),
    inputs,
    decidedBy: spec.decidedBy.trim(),
    confidence: "high" as const,
  };
  if (spec.replaces) {
    const old = model.elements[spec.replaces];
    if (old?.kind !== "determination" || old.determination.subject.id !== opening.id || old.determination.key !== REVIEW_KEY || spec.disposition !== "accepted") {
      throw new Error("To replace a review, choose an earlier review of this opening and record the new acceptance.");
    }
    return { type: "supersede_determination", determinationId: spec.replaces, newDeterminationId: id, ...fields };
  }
  return {
    type: "record_determination", determinationId: id, subject: { kind: "element", id: opening.id },
    key: REVIEW_KEY, ...fields, status: spec.disposition === "accepted" ? "recorded" : "draft",
  };
}

/** Read the saved decision basis, not an unsaved preview or a guessed association to a replacement drawing. */
export function openingReviewSchedule(model: ModelState, activeDrawingIds?: readonly string[]): OpeningReviewSchedule {
  const reviews = elementsOfKind(model.elements, "determination").filter((record) => record.determination.key === REVIEW_KEY);
  const recordedCounts = new Map<string, number>();
  const active = activeDrawingIds ? new Set(activeDrawingIds) : undefined;
  for (const { determination: d } of reviews) {
    const id = d.subject.id;
    if (id && d.status === "recorded") recordedCounts.set(id, (recordedCounts.get(id) ?? 0) + 1);
  }
  const accepted: ReviewedOpeningRow[] = [];
  const withheld: OpeningReviewSchedule["withheld"][number][] = [];
  for (const { id, determination: d } of reviews) {
    const openingId = d.subject.id ?? null;
    const hold = (reason: OpeningReviewSchedule["withheld"][number]["reason"]) => withheld.push({ reviewId: id, openingId, reason });
    if (d.status === "draft") { hold("pending"); continue; }
    if (d.status === "superseded") { hold("superseded"); continue; }
    if (openingId && (recordedCounts.get(openingId) ?? 0) > 1) { hold("conflicting"); continue; }
    if (!openingId || d.status !== "recorded" || d.value !== "accepted" || !d.reliance || d.reliance.truncated) { hold("unchecked"); continue; }
    const owner = d.inputs.find((i) => i.key === OWNER)?.value;
    const hostId = d.inputs.find((i) => i.key === WALL)?.elementId;
    const levelId = d.inputs.find((i) => i.key === LEVEL)?.elementId;
    const drawingId = d.inputs.find((i) => i.key === DRAWING)?.elementId;
    const ids = [...new Set([openingId, ...d.inputs.flatMap((i) => i.elementId ? [i.elementId] : [])])].sort();
    const pinned = new Set(d.reliance.facts.map(({ id }) => String(id)));
    if (typeof owner !== "string" || !owner.trim() || !hostId || !levelId
      || ids.some((key) => !pinned.has(key) || !model.elements[key])
      || (drawingId && !active)) { hold("unchecked"); continue; }
    const opening = model.elements[openingId];
    const host = model.elements[hostId];
    const level = model.elements[levelId];
    if (opening?.kind !== "opening" || removed(opening) || opening.hostId !== hostId || host?.kind !== "wall" || removed(host)
      || elementLevel(model.elements, host)?.id !== levelId || level?.kind !== "level" || (drawingId && !active?.has(drawingId))
      || validityOf(model.elements, d.reliance).state !== "holds") { hold("stale"); continue; }
    accepted.push({
      reviewId: id, openingId, hostId, levelId, mark: opening.mark, widthMm: opening.width, heightMm: opening.height,
      centerMm: opening.position, owner, decidedBy: d.decidedBy, inputIds: ids, reviewedRevision: d.reliance.revision,
    });
  }
  const byReview = (a: { reviewId: string }, b: { reviewId: string }) => a.reviewId < b.reviewId ? -1 : a.reviewId > b.reviewId ? 1 : 0;
  return { modelRevision: model.revision, accepted: accepted.sort(byReview), withheld: withheld.sort(byReview) };
}
