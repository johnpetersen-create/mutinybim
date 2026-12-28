import type { BimElement, ElementId, ModelState, Vec2, ViewElement } from "../types";

/** Kinds whose leader in a section or elevation ends at their own anchor: a run on its line, a part on its outline, a floor area in its cut. */
const OWN_ANCHOR: ReadonlySet<BimElement["kind"]> = new Set(["run_segment", "run_fitting", "part", "room", "space", "drawing_item", "grid", "level"]);

/** Whether a tag's leader ends on what the view draws of this element. */
export function landsOnBody(el: BimElement): boolean {
  return !OWN_ANCHOR.has(el.kind);
}

/**
 * Where a section or elevation shows an element, nearest a point (drawing millimetres). Null: nothing of it is inside
 * the view. Undefined: the view draws no body for it, so its anchor point stands.
 */
export type DrawnTarget = (model: ModelState, view: ViewElement, elementId: ElementId, toward: Vec2) => Vec2 | null | undefined;

let registered: DrawnTarget | null = null;

/** The section drawing's answer, registered once when it loads (it imports annotation, so annotation can't import it back). */
export function registerDrawnTarget(target: DrawnTarget): void {
  registered = target;
}

export const drawnTarget: DrawnTarget = (model, view, elementId, toward) => registered?.(model, view, elementId, toward);
