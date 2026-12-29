/**
 * How each element shows in the live model for the open view: its group and
 * phase, then the view's Visibility/Graphics switches for its category line
 * (`viewElementDisplay`), the same answer the printed drawing reads. A
 * category switched off is not drawn or picked; one set to halftone draws
 * see-through.
 */
import { phaseStandingOf, isPlannedDate, leftOutOfDisciplineView, planViewRangeExcludes, plannedPhaseAt, plannedStateResolver, resolveViewProps, viewElementDisplay, type BimElement, type DisplayContext, type ElementDisplay, type ModelState, type PhaseStanding, type ViewElement } from "@permitzip/bim-kernel";

/** The open view, as far as its Visibility/Graphics switches go. */
export type CategoryView = Pick<ViewElement, "props"> & { readonly id?: string; readonly viewType?: ViewElement["viewType"] };

/** Each view as its template last left it, for as long as both are the same records. */
const templatedViews = new WeakMap<CategoryView, { readonly template: BimElement | undefined; readonly view: CategoryView }>();

/**
 * The view with its view template applied, as its printed drawing reads it. The live model reads this, never the stored
 * view's own settings. The same view and template give the same object: each element's look is remembered by the view's
 * settings object (`elementLook`), so a new one per draw would work every look out again.
 */
export function templatedView(model: Pick<ModelState, "elements">, view: CategoryView | null): CategoryView | null {
  const id = view?.props?.viewTemplateId;
  if (!view || !id) return view;
  const template = model.elements[id];
  const known = templatedViews.get(view);
  if (known && known.template === template) return known.view;
  const resolved = resolveViewProps(model.elements, view);
  const shown = resolved.template ? { ...view, props: resolved.props } : view;
  templatedViews.set(view, { template, view: shown });
  return shown;
}

const HIDDEN: ElementDisplay = { visible: false, halftone: false, dashed: false };

function playbackDateOf(ctx: DisplayContext | null): string | null {
  return ctx?.plannedDate && isPlannedDate(ctx.plannedDate) ? ctx.plannedDate : null;
}

/** The display choices with the phase 4D playback has reached, when it follows the linked phases. */
function shownContextOf(model: ModelState, ctx: DisplayContext | null): DisplayContext | null {
  const plannedDate = playbackDateOf(ctx);
  const playbackPhase = plannedDate && ctx?.followPlannedPhase === true ? plannedPhaseAt(model, plannedDate) : null;
  return ctx && playbackPhase ? { ...ctx, phaseId: playbackPhase.id } : ctx;
}

/** What stands in the phase the live model shows, so its walls join and are cut as the printed view's are. Undefined for the free model: everything stands. */
export function liveStandingOf(model: ModelState, ctx: DisplayContext | null): PhaseStanding | undefined {
  const shown = shownContextOf(model, ctx);
  return shown ? phaseStandingOf(model, shown) : undefined;
}

/**
 * Null when nothing narrows the live model (no open view and no display
 * choices). With a 4D playback date (`ctx.plannedDate`), work planned to
 * start later hides and work under way draws halftone. Follow the latest
 * linked phase only when explicitly selected for this playback session.
 *
 * `view` is the open view with its template applied (`templatedView`).
 * A view drawn for one discipline fades the others, as its sheet does.
 * `walking`: someone stands in the building, so nothing around them fades for
 * that. A view that wants something see-through in a walk too says so with a
 * halftone in `categoryOverrides` or `groupDisplay`, or with its phase filter.
 */
export function liveDisplayOf(model: ModelState, ctx: DisplayContext | null, view: CategoryView | null, walking = false): ((el: BimElement) => ElementDisplay) | null {
  const plannedDate = playbackDateOf(ctx);
  const shown = shownContextOf(model, ctx);
  const lookView = view?.props ? (walking ? { props: { ...view.props, discipline: undefined } } : view) : null;
  const planned = plannedDate ? plannedStateResolver(model.elements, plannedDate) : null;
  if (!shown && !lookView && !planned) return null;
  const drawnAs = viewElementDisplay(model, shown, lookView);
  if (!planned) return (el) => drawnAs(el);
  return (el) => {
    const d = drawnAs(el);
    if (!d.visible) return d;
    const state = planned(el);
    if (state === "not-started") return HIDDEN;
    return state === "in-progress" && !d.halftone ? { ...d, halftone: true } : d;
  };
}

/**
 * In plan, the live model leaves out what the plan's printed drawing leaves
 * out, by the same tests: work wholly above the view's top or below its
 * bottom, and a roof above its cut (`planViewRangeExcludes`), and, on a plan drawn for one discipline,
 * other disciplines' runs (`leftOutOfDisciplineView`). Null when not
 * shown as a plan, for a non-plan view (drawn before the viewer leaves plan),
 * or when the view leaves nothing out.
 */
export function liveViewRangeExcludes(model: ModelState, view: CategoryView | null, asPlan: boolean): ((el: BimElement) => boolean) | null {
  if (!asPlan || !view?.props) return null;
  // During a transition the camera can still be in plan mode for a non-plan view.
  if (view.viewType !== undefined && view.viewType !== "floor_plan" && view.viewType !== "ceiling_plan") return null;
  const range = planViewRangeExcludes(model, { viewType: view.viewType === "ceiling_plan" ? "ceiling_plan" : "floor_plan", props: view.props });
  if (!view.props.discipline) return range;
  return (el) => leftOutOfDisciplineView(view, el, model.elements) || (range?.(el) ?? false);
}
