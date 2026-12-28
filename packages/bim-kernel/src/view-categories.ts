import type { ViewCategory } from "./documents";
import { categoryOf } from "./annotation/detailing";
import { elementLook, hiddenById, partCategoryViewCategory } from "./categories/element";
import { draftingCategoryId } from "./categories/registry";
import { categoryLook } from "./categories/resolve";
import type { BimElement, ModelState, ViewElement } from "./types";

/**
 * Which view category a placed part draws under, from its part type: the
 * electrical trades get their own (devices, lighting fixtures, panels and
 * electrical equipment) so a view can switch them off and set their pens.
 * Other parts keep their earlier categories. The answer is the category
 * registry's (`categories/registry.ts`, `CLASS_VIEW_CATEGORY`); visibility
 * reads the one resolver (`categories/resolve.ts`).
 */

/** The view category of a part (by its type), or null for anything that is not a placed part. */
export function partViewCategory(model: Pick<ModelState, "elements">, el: BimElement): ViewCategory | null {
  return partCategoryViewCategory(model.elements, el);
}

/** The view switched this part's category off (Categories shown, or Visibility/Graphics). */
export function partHiddenInView(model: Pick<ModelState, "elements">, view: Pick<ViewElement, "props">, el: BimElement): boolean {
  if (el.kind !== "part") return false;
  return !elementLook(model, view, el).visible;
}

/** The view switched duct and pipe insulation off. */
export function insulationHiddenInView(view: Pick<ViewElement, "props">): boolean {
  return !categoryLook(view, "insulation").visible;
}

/** The view draws this placed annotation: not deleted, not hidden on its own, and its drafting category switched on. */
export function draftingItemShown(view: Pick<ViewElement, "props">, item: Extract<BimElement, { kind: "drawing_item" }>): boolean {
  return !item.deleted && !hiddenById(view.props, item.id) && categoryLook(view, draftingCategoryId(categoryOf(item))).visible;
}
