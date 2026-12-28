import { documentIndex } from "../commands/views";
import { noteHasRefs, noteReferenceProblems, type LeaderReferenceProblem } from "../annotation/anchor-resolution";
import { elementsOfKind } from "../store";
import type { ModelState, ViewElement } from "../types";

/** Every note leader in a view that no longer resolves. Empty (and cheap) for a view with no referenced leaders. */
export function annotationReferenceProblems(model: ModelState, view: ViewElement): LeaderReferenceProblem[] {
  const out: LeaderReferenceProblem[] = [];
  for (const item of documentIndex(model).itemsByOwner.get(view.id) ?? []) {
    if (item.shape === "text" && item.note && noteHasRefs(item.note)) out.push(...noteReferenceProblems(model, view, item));
  }
  return out;
}

/** What stops a sheet from being printed or issued: one sentence for each view on it that has an unresolved note leader. Null when none. */
export function sheetAnnotationReferenceProblems(model: ModelState, sheetId: string): readonly string[] | null {
  const words: string[] = [];
  const seen = new Set<string>();
  for (const vp of elementsOfKind(model.elements, "viewport")) {
    if (vp.sheetId !== sheetId || vp.deleted || seen.has(vp.viewId)) continue;
    seen.add(vp.viewId);
    const view = model.elements[vp.viewId];
    if (view?.kind !== "view" || view.deleted) continue;
    const problems = annotationReferenceProblems(model, view);
    const first = problems[0];
    if (!first) continue;
    const n = problems.length;
    words.push(`View "${view.name}" has ${n} note leader${n === 1 ? "" : "s"} that no longer ${n === 1 ? "points" : "point"} at anything. ${first.message}`);
  }
  return words.length > 0 ? words : null;
}

/** Why a sheet with unresolved note leaders can't be printed or issued, or null when it can. */
export function annotationReferencePrintRefusal(problems: readonly string[] | undefined): string | null {
  if (!problems || problems.length === 0) return null;
  return `This sheet has note leaders whose target is gone or can't be placed, so it can't be printed or issued: ${problems.slice(0, 3).join(" ")}${problems.length > 3 ? ` (and ${problems.length - 3} more)` : ""} Repair the reference, detach the leader on purpose, or delete the note.`;
}

export class AnnotationReferencePrintError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AnnotationReferencePrintError";
  }
}
