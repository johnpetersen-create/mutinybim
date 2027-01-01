import { withDefaultModelStatePacks } from "../packs/scope";
import { cropIsOn } from "../crop";
import { elementInCrop } from "./element-in-crop";
import { classesHiddenAboveCut, elementClass, elementLook, fullInkById } from "../categories/element";
import { elementMarkText } from "../annotation/annotations";
import { documentIndex } from "../commands/views";
import { disciplineLabel } from "../disciplines/registry";
import { disciplineDraws, drawnDisciplinesOf, importedDisciplinesOf } from "../import/imported-disciplines";
import { isUnidentified, leftOutByShowOnly, showOnlyOf } from "../import/show-only";
import { shownDisciplinesOf } from "../import/shown-disciplines";
import { lengthText, unitSystemOf } from "../display-units";
import { resolveViewElement, resolveViewProps } from "../documents";
import { viewLevelNames } from "../levels";
import { PART_CATEGORY_CLASSES } from "../registry/builtin";
import { DEFAULT_PARTITION, type BimElement, type ModelState, type ViewElement } from "../types";
import { elementHeightRange, organizationDisplay, planCutHeightMm, planHeightRangeExcludes, standsAboveCut, viewFloor } from "./view-visibility";
import { planTagAnnotationFilter, planTagDrawn, planToneResolver, planAutoTopDescription, planCutLeavesOut, planElements, planHeightRange, planReachRange, leftOutOfDisciplineView, visibleViewLevelElements } from "./views";

/**
 * Why a plan draws what it draws: a read-only report for a person asking "why is roof bracing, or an MEP tag, on my
 * foundation plan?". It repeats no rule of its own. Each element's answer comes from the same tests the drawing uses
 * (`leftOutOfDisciplineView`, `elementLook`, `planViewRangeExcludes`, `visibleViewLevelElements`), and each finding
 * names a view setting a person can change, or says plainly that the setting is the reason.
 */

export type PlanVisibilityReason =
  | "drawn"
  | "another discipline's run, left out of this discipline's plan"
  | "its category is hidden in this view"
  | "its discipline isn't one this view shows only"
  | "it has no clear discipline, and this view hides those"
  | "outside the view range"
  | "above the cut plane"
  | "outside the view crop"
  | "hidden by a group, phase or hidden-element setting";

export interface PlanVisibilityElement {
  readonly id: string;
  readonly kind: string;
  readonly mark: string | null;
  /** The discipline it is stored under. */
  readonly discipline: string;
  /**
   * The disciplines whose plans draw it in ink: the stored one, and for an imported object stored under "general" those
   * its IFC class belongs to. `"all"`: every discipline's, for an object its file doesn't identify.
   */
  readonly drawnFor: readonly string[];
  readonly drawn: boolean;
  /** `halftone` is another discipline's work printed as reference; `ink` the view's own. Null when not drawn. */
  readonly tone: "ink" | "halftone" | null;
  /** True when the element stands on another level and reaches into the view's range. */
  readonly fromOtherLevel: boolean;
  readonly reason: PlanVisibilityReason;
}

export interface PlanVisibilityTag {
  readonly itemId: string;
  readonly hostId: string;
  readonly hostDrawn: boolean;
  /** Tag eligibility follows host range and keynote rules. Annotation can extend past the model crop. */
  readonly drawn: boolean;
}

export interface PlanVisibilityFinding {
  readonly code: "view_range_unset" | "equipment_below_bottom" | "view_has_no_level" | "discipline_unset" | "other_discipline_drawn" | "other_level_reaches_in" | "overhead_framing_left_out" | "overhead_parts_drawn" | "tags_on_hidden_elements" | "show_only_left_out";
  readonly severity: "setting" | "info";
  readonly message: string;
  /** The view setting that changes it. */
  readonly fix: string;
}

export interface PlanVisibilityReport {
  readonly viewId: string;
  readonly viewName: string;
  readonly level: string | null;
  readonly discipline: string | null;
  readonly range: { readonly mode: "unset" | "bounded"; readonly lowMm: number | null; readonly highMm: number | null; readonly auto: string | null };
  readonly elements: readonly PlanVisibilityElement[];
  readonly tags: readonly PlanVisibilityTag[];
  readonly findings: readonly PlanVisibilityFinding[];
}

/** Report on one plan or ceiling plan; null for a view that isn't one (or a missing id). */
export function explainPlanVisibility(model: ModelState, viewId: string): PlanVisibilityReport | null {
  return withDefaultModelStatePacks(model, () => explainInScope(model, viewId));
}

function explainInScope(model: ModelState, viewId: string): PlanVisibilityReport | null {
  const raw = model.elements[viewId];
  if (raw?.kind !== "view" || (raw.viewType !== "floor_plan" && raw.viewType !== "ceiling_plan")) return null;
  const view: ViewElement = resolveViewElement(model.elements, raw);
  const props = view.props ?? {};
  const eligible = new Set<string>(visibleViewLevelElements(model, view).map((e) => e.id));
  const inCrop = cropIsOn(view) ? elementInCrop(model, view) : null;
  const drawn = new Set<string>();
  const outside = planHeightRangeExcludes(model, view);
  const aboveCut = planCutLeavesOut(model, view);
  const reach = planReachRange(model, view);
  const candidates = planElements(model, view);
  const names = viewLevelNames(model, props.level, props.levelElevationMm);
  const standsOnLevel = (el: BimElement) => names === null || names.has((el.partition ?? DEFAULT_PARTITION).level);

  const tone = planToneResolver(model, view);
  // An imported object of this discipline can still be here only as the floor below a ceiling plan, which prints as reference.
  const isUnderlay = (el: BimElement) => outside?.(el) === true && standsOnLevel(el) && importedDisciplinesOf(model.elements, el) !== null;
  const elements: PlanVisibilityElement[] = [];
  for (const el of candidates) {
    if (el.kind === "view" || el.kind === "drawing_item") continue;
    const discipline = (el.partition ?? DEFAULT_PARTITION).discipline;
    const passesFilters = eligible.has(el.id);
    const isDrawn = passesFilters && inCrop?.(el) !== false;
    if (isDrawn) drawn.add(el.id);
    const fromOtherLevel = !standsOnLevel(el);
    elements.push({
      id: el.id,
      kind: el.kind,
      mark: markOf(el),
      discipline,
      drawnFor: drawnDisciplinesOf(model.elements, el),
      drawn: isDrawn,
      tone: isDrawn ? (isUnderlay(el) && !fullInkById(props, el.id) ? "halftone" : tone(el)) : null,
      fromOtherLevel,
      reason: isDrawn ? "drawn" : passesFilters ? "outside the view crop" : hiddenReason(model, view, el, outside, aboveCut, fromOtherLevel),
    });
  }

  const tags: PlanVisibilityTag[] = [];
  let annotationShown: ReturnType<typeof planTagAnnotationFilter> | undefined;
  let suppressed = 0;
  for (const item of documentIndex(model).itemsByOwner.get(view.id) ?? []) {
    if (!item.tag || item.deleted) continue;
    const host = model.elements[item.tag.elementId];
    const hostDrawn = drawn.has(item.tag.elementId);
    const hostAllowsTag = planTagDrawn(host, eligible, aboveCut);
    if (!hostAllowsTag) suppressed++;
    annotationShown ??= planTagAnnotationFilter(model, view);
    tags.push({ itemId: item.id, hostId: item.tag.elementId, hostDrawn, drawn: hostAllowsTag && annotationShown(item) });
  }

  const range = planHeightRange(view, 0, model);
  const length = (mm: number) => lengthText(mm, unitSystemOf(model));
  const unset = range.lowMm === null && range.highMm === null;
  const findings: PlanVisibilityFinding[] = [];
  if (!props.level) {
    findings.push({ code: "view_has_no_level", severity: "setting", message: "This plan has no level, so it draws elements from every level and no view range applies to it.", fix: "Set the plan's level." });
  } else if (unset) {
    findings.push({
      code: "view_range_unset",
      severity: "setting",
      message: `This plan sets no view range. It accepts every height on its level${reach ? ` and reaches other levels' work up to ${length(reach.highMm)} (${planAutoTopDescription(model, view) ?? "automatic top"})` : ""}.`,
      fix: `Set cutHeightMm, viewBottomMm and viewTopMm. A foundation plan might use a ${length(600)} cut, a bottom of ${length(-1500)} and a top of ${length(1200)}.`,
    });
  }
  const shownAs = organizationDisplay(model, view);
  const bottom = props.level && view.viewType === "floor_plan" ? range.lowMm : null;
  const floor = viewFloor(model, view);
  const under = bottom === null ? [] : elements.flatMap((e) => {
    const el = e.reason === "outside the view range" && e.kind === "part" ? model.elements[e.id] : undefined;
    const z = el && elementHeightRange(model, el, floor);
    return el && z && z[1] < floor + bottom && inCrop?.(el) !== false && shownAs(el).visible ? [{ name: e.mark ?? e.id, baseMm: z[0] - floor, topMm: z[1] - floor }] : [];
  });
  if (bottom !== null && under.length > 0) {
    const one = under.length === 1;
    const lowest = under.reduce((low, u) => Math.min(low, u.baseMm), Infinity);
    const locked = resolveViewProps(model.elements, raw);
    const where = locked.template && locked.lockedGroups.has("view_range") ? ` on its template ${locked.template.name}, which sets its view range` : "";
    const height = (mm: number) => (Math.abs(mm) < 1 ? "at the level" : `${length(Math.abs(mm))} ${mm < 0 ? "below" : "above"} the level`);
    const listed = under.slice(0, 5).map((u) => `${u.name} (top ${height(u.topMm)})`).join(", ");
    findings.push({
      code: "equipment_below_bottom",
      severity: "setting",
      message: `${under.length} piece${one ? "" : "s"} of equipment on this plan's level ${one ? "stands" : "stand"} wholly below its bottom, ${height(bottom)} with its depth: ${listed}${under.length > 5 ? ` and ${under.length - 5} more` : ""}.`,
      fix: `Set equipmentBelowBottom${where}: it shows ${one ? "it" : "them"} and nothing from the floors below. To show everything down there, set viewDepthMm to ${Math.ceil((props.viewBottomMm ?? 0) - lowest)}.`,
    });
  }
  if (props.level && reach && elements.some((e) => e.drawn && e.fromOtherLevel)) {
    const n = elements.filter((e) => e.drawn && e.fromOtherLevel).length;
    findings.push({ code: "other_level_reaches_in", severity: "setting", message: `${n} element${n === 1 ? "" : "s"} from other levels reach into this plan's view range.`, fix: "Lower viewTopMm (or set viewTopRef to associated_level) so the range stops at the work this plan documents." });
  }
  if (props.discipline === undefined && new Set(elements.filter((e) => e.drawn).map((e) => e.discipline)).size > 1) {
    findings.push({ code: "discipline_unset", severity: "setting", message: "This plan has no discipline, so every discipline's runs print in ink.", fix: "Set the plan's discipline (for a foundation plan, structure)." });
  }
  const alone = leftOutByShowOnlyAlone(model, view, elements).filter((e) => inCrop?.(e.el) !== false);
  const others = alone.filter((e) => e.reason === "its discipline isn't one this view shows only").length;
  if (others > 0) {
    findings.push({ code: "show_only_left_out", severity: "setting", message: `This plan shows only ${showOnlyOf(props)?.map((id) => disciplineLabel(id)).join(", ")}, and leaves out ${others} element${others === 1 ? "" : "s"} of other disciplines.`, fix: "Add their disciplines to showOnlyDisciplines, or set it to [] to show everything." });
  }
  const unclear = alone.filter((e) => e.reason === "it has no clear discipline, and this view hides those").length;
  if (unclear > 0) {
    findings.push({ code: "show_only_left_out", severity: "setting", message: `This plan leaves out ${unclear} element${unclear === 1 ? "" : "s"} with no clear discipline.`, fix: "Set showOnlyUnidentified to true to show them, or give each its discipline or class." });
  }
  const selected = props.discipline;
  const isForeign = (id: string) => {
    const el = model.elements[id];
    return selected !== undefined && el !== undefined && !disciplineDraws(selected, model.elements, el);
  };
  const foreign = elements.filter((e) => e.drawn && e.tone === "halftone" && isForeign(e.id));
  if (foreign.length > 0) {
    // An object stored under "general" is named by whose it is, where its IFC class says.
    const names = [...new Set(foreign.flatMap((e) => (e.drawnFor.length > 1 ? e.drawnFor.slice(1) : e.drawnFor)))].sort().join(", ");
    findings.push({
      code: "other_discipline_drawn",
      severity: "setting",
      message: `${foreign.length} element${foreign.length === 1 ? "" : "s"} of other disciplines (${names}) print as halftone reference. A plan keeps another discipline's equipment on purpose, and leaves out only its runs.`,
      fix: "Hide those categories in the view (hiddenCategories; `hide` in a script) or hide single elements (hiddenElementIds; `hideElements` in a script).",
    });
  }
  // Only what the setting would bring back: not framing off the crop, or hidden by a group or phase as well.
  const overhead = elements.flatMap((e) => {
    const found = e.reason === "above the cut plane" ? model.elements[e.id] : undefined;
    const el = found && inCrop?.(found) !== false && shownAs(found).visible ? found : undefined;
    const own = el && classesHiddenAboveCut().framing.get(elementClass(model.elements, el) ?? "");
    return own ? [own] : [];
  });
  if (overhead.length > 0) {
    const n = overhead.length;
    // A list already there also limits the marks, so it only grows by what is missing.
    const listed = props.showReferenceDisciplines;
    const list = listed ? [...new Set([...listed, ...overhead])] : ["all"];
    findings.push({
      code: "overhead_framing_left_out",
      severity: "setting",
      message: `${n} framing member${n === 1 ? " stands" : "s stand"} wholly above this plan's ${length(planCutHeightMm(view))} cut, so the plan leaves ${n === 1 ? "it" : "them"} out. Plans of the framing's own discipline keep it.`,
      fix: `To show it here, set showReferenceDisciplines to ${JSON.stringify(list)}. ${listed ? "That also shows its discipline's section and elevation marks, and prints the framing's sizes unless referenceLabels is set." : "The plan keeps its section and elevation marks, and prints no more labels."}`,
    });
  }
  const covers = [...classesHiddenAboveCut().covers];
  const above = view.viewType === "floor_plan" && props.level && covers.length > 0 ? standsAboveCut(model, view) : null;
  // Only a generic model nobody classed: a part of any other category overhead belongs on the plan.
  const unclassed = above ? elements.filter((e) => {
    const el = e.drawn && e.kind === "part" ? model.elements[e.id] : undefined;
    return el !== undefined && elementClass(model.elements, el) === PART_CATEGORY_CLASSES.generic && above(el);
  }).length : 0;
  if (unclassed > 0) {
    findings.push({
      code: "overhead_parts_drawn",
      severity: "info",
      message: `${unclassed} generic part${unclassed === 1 ? " stands" : "s stand"} wholly above this plan's ${length(planCutHeightMm(view))} cut and still draw${unclassed === 1 ? "s" : ""}: nothing says what ${unclassed === 1 ? "it is" : "they are"}.`,
      fix: `If ${unclassed === 1 ? "it goes" : "they go"} with what covers the building, give ${unclassed === 1 ? "it" : "them"} the class ${covers.join(" or ")} (equipment.setClass), and every plan cut below leaves ${unclassed === 1 ? "it" : "them"} out.`,
    });
  }
  if (suppressed > 0) {
    findings.push({ code: "tags_on_hidden_elements", severity: "info", message: `${suppressed} placed tag${suppressed === 1 ? "" : "s"} point at elements this plan doesn't draw, and stay off it.`, fix: "Delete them, or bring the elements into the plan's range." });
  }
  return {
    viewId: view.id,
    viewName: view.name,
    level: props.level ?? null,
    discipline: props.discipline ?? null,
    range: { mode: unset ? "unset" : "bounded", lowMm: reach?.lowMm ?? null, highMm: reach?.highMm ?? null, auto: unset ? planAutoTopDescription(model, view) : null },
    elements,
    tags,
    findings,
  };
}

/** What a plan's Show only leaves out and nothing else does: naming those disciplines brings it back. Not what stands outside the view range too, say, or is hidden by its category. */
function leftOutByShowOnlyAlone(model: ModelState, view: ViewElement, elements: readonly PlanVisibilityElement[]): { readonly el: BimElement; readonly reason: PlanVisibilityReason }[] {
  const only = showOnlyOf(view.props);
  const leftOut = only === null ? [] : elements.flatMap(({ id, reason }) => {
    const el = leftOutReasons.has(reason) ? model.elements[id] : undefined;
    return el ? [{ el, reason }] : [];
  });
  if (only === null || leftOut.length === 0) return [];
  const named = new Set([...only, ...leftOut.flatMap(({ el }) => shownDisciplinesOf(model.elements, el))]);
  named.delete("all");
  // The view's template is already in its settings, and would put its own Show only back.
  const { viewTemplateId: _template, ...props } = view.props ?? {};
  const wider = { ...view, props: { ...props, showOnlyDisciplines: [...named], showOnlyUnidentified: true } };
  const back = new Set(visibleViewLevelElements(model, wider, new Set(leftOut.map(({ el }) => el.id))).map((el) => el.id));
  return leftOut.filter(({ el }) => back.has(el.id));
}
const leftOutReasons: ReadonlySet<PlanVisibilityReason> = new Set(["its discipline isn't one this view shows only", "it has no clear discipline, and this view hides those"]);

function markOf(el: BimElement): string | null {
  const m = elementMarkText(el);
  return m ? m : null;
}

function hiddenReason(model: ModelState, view: ViewElement, el: BimElement, outside: ((el: BimElement) => boolean) | null, aboveCut: ((el: BimElement) => boolean) | null, fromOtherLevel: boolean): PlanVisibilityReason {
  if (leftOutByShowOnly(model.elements, view.props, el)) return isUnidentified(model.elements, el) ? "it has no clear discipline, and this view hides those" : "its discipline isn't one this view shows only";
  if (leftOutOfDisciplineView(view, el, model.elements)) return "another discipline's run, left out of this discipline's plan";
  if (!elementLook(model, view, el).visible) return "its category is hidden in this view";
  // Asking for another discipline's framing cannot bring back a member outside the view range.
  if (!fromOtherLevel && outside?.(el)) return "outside the view range";
  if (aboveCut?.(el)) return "above the cut plane";
  return "hidden by a group, phase or hidden-element setting";
}
