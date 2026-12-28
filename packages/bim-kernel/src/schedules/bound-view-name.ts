/**
 * A schedule view bound to one subject is named for that subject when it is
 * made, by the add-on that owns the kind. Renaming the subject used to leave
 * that stored name behind, so the Views list kept the old one while the
 * schedule title, which is filled in live, already said the new one. These
 * helpers rename a view that still wears the generated name.
 *
 * A view is renamed only when the name it stores is still that subject's
 * previous name. A name someone typed is left as they wrote it.
 */
import type { BimElement, ElementId, ViewElement } from "../types";
import { elementsOfKind } from "../store";
import { fieldText } from "../fields/resolver";
import { formScheduleRow, isBoundFormKind } from "./forms/evaluate";
import type { FormScheduleDefinition } from "./forms/types";
import { availableViewName } from "../drawing/view-name";

export interface BoundScheduleViewRename {
  readonly viewId: ElementId;
  readonly name: string;
}

/** The name a new bound schedule view gets. Null when the kind does not name its view from the subject, or the subject name is blank. */
export function generatedBoundScheduleName(kind: string, equipmentName: string): string | null {
  return formScheduleRow(kind)?.viewName?.generated(equipmentName) ?? null;
}

/**
 * Schedule views of one subject whose stored name still carries `previousName`,
 * the name that subject had before this edit. A name someone typed, whose
 * token is not that previous name, is left alone. Views are taken in id order
 * and given the same "name", "name 2" sequence a new schedule uses.
 */
export function boundScheduleViewRenames(elements: Readonly<Record<string, BimElement>>, onlyElementId: string, previousName: string): readonly BoundScheduleViewRename[] {
  const views = elementsOfKind(elements, "view")
    .filter((view) => !view.deleted)
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const taken = new Set(views.map((view) => view.name.trim().toLowerCase()));
  const out: BoundScheduleViewRename[] = [];
  for (const view of views) {
    if (view.viewType !== "schedule") continue;
    const bound = bindingOf(view);
    if (!bound || bound.elementId !== onlyElementId) continue;
    if (!isBoundFormKind(bound.kind)) continue;
    const token = formScheduleRow(bound.kind)?.viewName?.equipmentIn(view.name) ?? null;
    const was = previousName.trim();
    if (!token || !was || token.toLowerCase() !== was.toLowerCase()) continue;
    const equipment = fieldText(elements, bound.elementId, "name").trim();
    if (!equipment || token.toLowerCase() === equipment.toLowerCase()) continue;
    const base = generatedBoundScheduleName(bound.kind, equipment);
    if (!base) continue;
    const previous = view.name.trim().toLowerCase();
    taken.delete(previous);
    const name = availableViewName(base, taken);
    if (!name) {
      taken.add(previous);
      continue;
    }
    taken.add(name.toLowerCase());
    if (name.toLowerCase() !== previous) out.push({ viewId: view.id, name });
  }
  return out;
}

function bindingOf(view: ViewElement): { readonly kind: string; readonly elementId: string } | null {
  const stored = view.props?.formSchedule ?? formOf(view);
  const elementId = stored?.elementId;
  const kind = stored?.kind;
  if (!elementId || !kind) return null;
  return { kind, elementId };
}

function formOf(view: ViewElement): FormScheduleDefinition | undefined {
  const presentation = view.props?.scheduleV2?.presentation;
  return presentation?.kind === "form" ? presentation.form : undefined;
}
