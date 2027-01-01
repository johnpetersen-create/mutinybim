import { disciplineCovers, disciplineDef, disciplineListCovers } from "../disciplines/registry";
import { installStatusClassMap } from "../construction/install-status-filter";
import { isPlannedDate } from "../construction/stage-dates";
import { DEFAULT_CUT_HEIGHT_MM, DEFAULT_RCP_CUT_HEIGHT_MM, resolveViewProps } from "../documents";
import { modelLevels, viewFloorMm, viewLevelNames, viewModelLevel } from "../levels";
import { levelOf } from "../fields/providers/level-room";
import { disciplineDraws } from "../import/imported-disciplines";
import { showOnlyNames, showOnlyOf } from "../import/show-only";
import { withDefaultModelStatePacks } from "../packs/scope";
import { DOCUMENT_ZONE, forEachPartitionMember, partitionMembers, partitionOf } from "../partition";
import { displayContextOf, displayResolver, type DisplayContext, type DisplayResolver, type ElementDisplay } from "../organization/model";
import { phaseStandingOf, type PhaseStanding } from "../organization/standing";
import { elementValues, elementsOfKind, recordsOfKinds } from "../store";
import { type BimElement, type Level, type ModelState, type ViewElement } from "../types";
import { kindRowOf, storedField } from "../kinds";
import { classesOnOtherLevels, classOnLevels } from "../registry/class-plan-graphics-point";
import { elementKindTable } from "../registry/element-kind-point";
import { isBuildingStoryLevel, isRoofDatumLevel } from "../routing/levels-across";
import { carriesRiser } from "../routing/run-direction";
import { classesHiddenAboveCut, elementClass, elementLook, elementLookBeforeInk, fullInkById, halftoneById } from "../categories/element";
import { activeCategoryRegistry } from "../categories/registry";
import { lookTone } from "../categories/resolve";
import { componentBaseMm, componentHeightMm, keepsOwnHeight } from "../elements/component-box";
import { elementSolid, kindHasBody, roughPartHeights, type ElementSolid } from "./solids";
import { columnVerticalSpan } from "../placement/top-tie";
import { viewDrawsBox } from "../layout/view-graphics-point";

/** Non-physical context records left untouched by an installed-status filter's `other` setting. */
const STATUS_CONTEXT_KINDS: ReadonlySet<string> = new Set([
  "ifc_import", "view", "view_template", "sheet", "sheet_set", "viewport", "drawing_item",
  "tag", "dimension", "level", "part_type", "element_type", "mep_system", "organization",
  "grid", "room", "space", "space_separator", "zone", "drawing_underlay", "construction_stage",
]);

/** Wrap a base display resolver with `ctx.installStatusFilter` visibility/halftone rules (#2291). */
function withInstallStatusDisplay(
  model: Pick<ModelState, "elements">,
  ctx: DisplayContext,
  base: DisplayResolver,
): DisplayResolver {
  const filter = ctx?.installStatusFilter && isPlannedDate(ctx.installStatusFilter.on) ? ctx.installStatusFilter : null;
  const hasVisibility =
    filter !== null &&
    (filter.other === "hide" ||
      filter.other === "halftone" ||
      Object.values(filter.display ?? {}).some((m) => m === "hide" || m === "halftone"));
  if (!hasVisibility) return base;
  const statusClasses = installStatusClassMap(model.elements, filter.on);
  const applyOwn = (el: BimElement, own: ElementDisplay): ElementDisplay => {
    if (!own.visible) return own;
    const cls = statusClasses.get(el.id);
    const mode =
      cls !== undefined
        ? (filter.display?.[cls] ?? "show")
        : (STATUS_CONTEXT_KINDS.has(el.kind) ? "show" : (filter.other ?? "show"));
    if (mode === "hide") return HIDDEN;
    if (mode === "halftone") return own.dashed ? DASHED_HALFTONE : HALFTONE;
    return own;
  };
  const resolveEl = (el: BimElement): ElementDisplay => {
    const own = base(el);
    if (!own.visible) return own;
    if (el.kind === "tag") {
      const target = model.elements[el.targetId];
      return target ? applyOwn(target, own) : own;
    }
    if (el.kind === "dimension") {
      const a = model.elements[el.aId];
      const b = model.elements[el.bId];
      const da = a ? applyOwn(a, own) : own;
      const db = b ? applyOwn(b, own) : own;
      return da.visible && db.visible ? (da.halftone && db.halftone ? HALFTONE : own) : HIDDEN;
    }
    return applyOwn(el, own);
  };
  return resolveEl;
}

function savedDisplay(model: Pick<ModelState, "elements" | "connections">, ctx: DisplayContext): DisplayResolver {
  return displayResolver(model, ctx, (base) => withInstallStatusDisplay(model, ctx, base));
}

/** The view's group, phase, and saved installed-status display for each element. */
export function organizationDisplay(model: ModelState, view: Pick<ViewElement, "viewType" | "props">): DisplayResolver {
  return savedDisplay(model, displayContextOf(view));
}

/** The view discipline's default tone for an element; shared by printed and live 3D views. `elements` holds the element's type, which can say whose it is. */
export function disciplineTone(elements: ModelState["elements"], view: Pick<ViewElement, "props">, el: BimElement): "ink" | "halftone" {
  const discipline = view.props?.discipline;
  if (!discipline) return "ink";
  // A view of a parent discipline (Fire protection) keeps its children (fire alarm and the rest) in ink.
  return disciplineDraws(discipline, elements, el) ? "ink" : "halftone";
}

const SHOWN: ElementDisplay = Object.freeze({ visible: true, halftone: false, dashed: false });
const HALFTONE: ElementDisplay = Object.freeze({ ...SHOWN, halftone: true });
const DASHED_HALFTONE: ElementDisplay = Object.freeze({ ...HALFTONE, dashed: true });
const HIDDEN: ElementDisplay = Object.freeze({ ...SHOWN, visible: false });

/**
 * How a view draws an element: by its group and phase, then by the view's own
 * Visibility/Graphics (things hidden one by one, categories, tones). The one
 * answer the printed views, the live model and a guest's copy all give.
 *
 * Without `ctx`, groups and phases don't matter; without `view`, its switches
 * don't. Whoever has to know which records decided it passes `elements` to
 * read them through.
 */
export function viewElementDisplay(model: Pick<ModelState, "elements" | "connections">, ctx: DisplayContext | null, view: Pick<ViewElement, "props"> | null): (el: BimElement, elements?: ModelState["elements"]) => ElementDisplay {
  const organized = ctx ? savedDisplay(model, ctx) : null;
  return (el, elements = model.elements) => {
    const own = organized ? organized(el) : SHOWN;
    if (!own.visible || !view) return own;
    const look = elementLook({ elements }, view, el);
    if (!look.visible) return HIDDEN;
    // An explicit category tone wins; otherwise the view's discipline leaves the others as halftone context.
    if (own.halftone || lookTone(look, disciplineTone(elements, view, el)) !== "halftone") return own;
    return own.dashed ? DASHED_HALFTONE : HALFTONE;
  };
}

/**
 * What gives an element its tone in a view: a list naming it, its group or
 * phase, its category, or the view's discipline. "default" is ink nothing
 * asked for.
 */
export type ElementInkRule = "full_ink" | "halftone_elements" | "group_or_phase" | "install_status" | "category" | "discipline" | "default";

export interface ElementInk {
  /** Null: the view hides the element, so it has no tone. */
  readonly tone: "ink" | "halftone" | null;
  readonly rule: ElementInkRule | "hidden";
}

/**
 * Why a view draws an element in ink or grey, in the order the rules win. It
 * reads the view's own rules, so it doesn't report what a plan's height range
 * leaves out or a ceiling plan greys for being below the ceiling.
 */
export function elementInkIn(model: ModelState, view: ViewElement, el: BimElement): ElementInk {
  const shown = { ...view, props: resolveViewProps(model.elements, view).props };
  const ctx = displayContextOf(shown);
  const display = savedDisplay(model, ctx)(el);
  const look = elementLook(model, shown, el);
  if (!display.visible || !look.visible) return { tone: null, rule: "hidden" };
  const props = shown.props;
  if (fullInkById(props, el.id)) return { tone: "ink", rule: "full_ink" };
  if (halftoneById(props, el.id)) return { tone: "halftone", rule: "halftone_elements" };
  if (display.halftone) {
    const fromStatus = ctx.installStatusFilter && !displayResolver(model, ctx)(el).halftone;
    return { tone: "halftone", rule: fromStatus ? "install_status" : "group_or_phase" };
  }
  const { halftone } = look;
  if (halftone !== null) return { tone: halftone ? "halftone" : "ink", rule: "category" };
  return disciplineTone(model.elements, shown, el) === "halftone" ? { tone: "halftone", rule: "discipline" } : { tone: "ink", rule: "default" };
}

/** What stands in the view's phase, for the joins and cuts it draws. */
export function organizationStanding(model: ModelState, view: Pick<ViewElement, "viewType" | "props">): PhaseStanding {
  return phaseStandingOf(model, displayContextOf(view));
}

/**
 * A plan drawn for one discipline leaves out the runs (segments and fittings)
 * of every other registered discipline that isn't an underlay (the building:
 * `DisciplineDef.underlay`). Another discipline's equipment stays, halftone,
 * because the plan's own work connects to it. An element with no partition,
 * or of a discipline this model's set doesn't register, is never left out.
 * A view that sets the run's category to halftone (`categoryOverrides`) has
 * asked to see it, so it stays, and so has one whose Show only names the
 * run's discipline; both need `elements`, to classify the run.
 */
export function leftOutOfDisciplineView(view: Pick<ViewElement, "props">, el: BimElement, elements?: ModelState["elements"]): boolean {
  if (el.kind !== "run_segment" && el.kind !== "run_fitting") return false;
  const discipline = view.props?.discipline;
  const own = el.partition?.discipline;
  if (!discipline || !own || disciplineCovers(discipline, own)) return false;
  const def = disciplineDef(own);
  if (def === null || def.underlay === true) return false;
  return !elements || !asksForRun(elements, view, el);
}

function screenedRun(elements: ModelState["elements"], view: Pick<ViewElement, "props">, el: BimElement): boolean {
  if (!view.props?.categoryOverrides) return false;
  const look = elementLookBeforeInk({ elements }, view, el);
  return look.visible && look.halftone === true;
}

/** The view asks for this run whatever its own discipline is: by a halftone override, or by naming its discipline in Show only. */
function asksForRun(elements: ModelState["elements"], view: Pick<ViewElement, "props">, el: BimElement): boolean {
  return showOnlyNames(view.props, elements, el) || screenedRun(elements, view, el);
}

/** Another discipline's element this view asks for: by naming its discipline in Show only or, for a run in a plan, with a halftone. Its crop, phase and range still apply. */
export function viewRequests(elements: ModelState["elements"], view: ViewElement, el: BimElement): boolean {
  const props = view.props?.viewTemplateId ? resolveViewProps(elements, view).props : view.props;
  if (showOnlyNames(props, elements, el)) return true;
  if (el.kind !== "run_segment" && el.kind !== "run_fitting") return false;
  return (view.viewType === "floor_plan" || view.viewType === "ceiling_plan") && screenedRun(elements, { props }, el);
}

/**
 * Elements on the view's level (all of them when the view has none), read
 * through the shared partition index. The view's level matches every model
 * level on the same floor (name ignoring case and punctuation, or elevation),
 * so ductwork routed on "Level 1" draws in a plan of the linked storey "LEVEL 1".
 */
/** Model elements a view draws from: its level's (same-floor levels too), or everything when it has none. */
export function viewLevelElements(model: ModelState, view: Pick<ViewElement, "viewType" | "props">): BimElement[] {
  return levelElements(model, view);
}

/** Elements drawn in `view` (honouring view templates, discipline, category/system visibility, view range, reached elements from adjacent levels, and phase filters), by the model's own add-ons. */
export function visibleViewLevelElements(model: ModelState, rawView: Pick<ViewElement, "viewType" | "props">, onlyIds?: ReadonlySet<string>): BimElement[] {
  return withDefaultModelStatePacks(model, () => visibleInScope(model, rawView, onlyIds));
}

function visibleInScope(model: ModelState, rawView: Pick<ViewElement, "viewType" | "props">, onlyIds?: ReadonlySet<string>): BimElement[] {
  const view = rawView.props?.viewTemplateId ? { ...rawView, props: resolveViewProps(model.elements, rawView).props } : rawView;
  const drawnAs = viewElementDisplay(model, displayContextOf(view), view);
  const isPlan = view.viewType === "floor_plan" || view.viewType === "ceiling_plan";
  const outsideRange = isPlan ? planViewRangeExcludes(model, view) : null;
  const aboveCut = isPlan ? planCutLeavesOut(model, view) : null;
  // Narrow a sparse query before collecting a floor. The complete model still
  // resolves types, datums, phases and hosts for every selected record.
  const selected = onlyIds && Array.from(onlyIds, id => model.elements[id]).filter((el): el is BimElement => !!el);
  const others = isPlan ? otherLevelReach(model, view, selected).map(x => x.el) : [];
  const reached = others.length > 0 ? new Set(others.map((e) => e.id)) : null;
  const own = levelElements(model, view, selected);
  const candidates = others.length === 0 ? own : [...own, ...others];
  const seen = new Set<string>();
  const out: BimElement[] = [];
  for (const el of candidates) {
    if (seen.has(el.id)) continue;
    seen.add(el.id);
    if ("deleted" in el && el.deleted) continue;
    if (isPlan && leftOutOfDisciplineView(view, el, model.elements)) continue;
    if (!drawnAs(el).visible) continue;
    if (reached?.has(el.id) ? aboveCut?.(el) : outsideRange?.(el)) continue;
    out.push(el);
  }
  return out;
}

export function levelElements(model: ModelState, view: Pick<ViewElement, "viewType" | "props">, selected?: BimElement[]): BimElement[] {
  const names = viewLevelNames(model, view.props?.level, view.props?.levelElevationMm);
  if (!names) return selected ?? elementValues(model.elements);
  const own = selected ? selected.filter(el => names.has(partitionOf(el).level)) : partitionMembers(model, (p) => names.has(p.level));
  // Structural grids are vertical 3D datum planes that appear on every floor plan and RCP;
  // floor plans also include level-spanning elements (`KindRow.spansLevels`) from the level below.
  if (view.viewType === "floor_plan" || view.viewType === "ceiling_plan") {
    const grids = selected ? selected.filter(el => el.kind === "grid") : elementsOfKind(model.elements, "grid");
    const columns = selected ? selected.filter(el => el.kind === "column") : elementsOfKind(model.elements, "column");
    const spanningKinds = view.viewType === "floor_plan" ? elementKindTable().kinds.filter((k) => kindRowOf(k)?.spansLevels) : [];
    const spanning = selected ? selected.filter(el => spanningKinds.includes(el.kind)) : recordsOfKinds(model.elements, spanningKinds);
    // A record whose class draws on other levels too (a chase stated once, shown on every floor it passes through).
    const wide = view.viewType === "floor_plan" ? classesOnOtherLevels() : null;
    if (wide && wide.size > 0) {
      const levelIds: ReadonlySet<string> = new Set(modelLevels(model).filter((l) => names.has(l.name)).map((l) => l.id));
      const have = new Set(own.map((e) => e.id));
      for (const el of selected ?? [...elementsOfKind(model.elements, "component"), ...elementsOfKind(model.elements, "column")]) {
        if ((el.kind !== "component" && el.kind !== "column") || el.classId === undefined || !wide.has(el.classId) || have.has(el.id)) continue;
        if (classOnLevels(el.classId, el, model.elements).some((id) => levelIds.has(id))) own.push(el);
      }
    }
    if (grids.length > 0 || spanning.length > 0 || columns.length > 0) {
      const seen = new Set(own.map((e) => e.id));
      for (const g of grids) {
        if (!seen.has(g.id)) {
          own.push(g);
          seen.add(g.id);
        }
      }
      const viewLvl = viewModelLevel(model, view.props?.level);
      if (viewLvl && columns.length > 0) {
        for (const col of columns) {
          if (seen.has(col.id)) continue;
          const span = columnVerticalSpan(model.elements, col, ownFloor(model, col, 0));
          if (span.baseZMm < viewLvl.elevationMm - 1 && span.topZMm > viewLvl.elevationMm + 1) {
            own.push(col);
            seen.add(col.id);
          }
        }
      }
      if (spanning.length > 0 && viewLvl) {
        const allLevels = modelLevels(model).sort((a, b) => a.elevationMm - b.elevationMm);
        const idx = allLevels.findIndex((l) => l.id === viewLvl.id);
        // Prefer the nearest building story below (skipping non-story ceiling datums).
        let below: (typeof allLevels)[number] | undefined;
        for (let i = idx - 1; i >= 0; i--) {
          const candidate = allLevels[i];
          if (candidate && isBuildingStoryLevel(candidate)) {
            below = candidate;
            break;
          }
        }
        if (!below && idx > 0) below = allLevels[idx - 1];
        for (const el of spanning) {
          if (seen.has(el.id)) continue;
          const topLevelId = storedField(el, "topLevelId");
          const landsHere = topLevelId === viewLvl.id || (!topLevelId && below && storedField(el, "levelId") === below.id);
          if (landsHere) {
            own.push(el);
            seen.add(el.id);
          }
        }
      }
    }
  }
  return own;
}

/** Floor elevation a view draws from (the live canvas cuts from the same one); zero when nothing says. */
export function viewFloor(model: ModelState, view: Pick<ViewElement, "props">): number {
  return viewFloorMm(model, view.props?.level, view.props?.levelElevationMm) ?? 0;
}

/** The floor an element stands on in a view that spans levels (a section, a 3D view): its own level's, else the view's. */
export function ownFloor(model: ModelState, el: BimElement, fallbackMm: number): number {
  return levelOf(model.elements, el)?.elevationMm ?? fallbackMm;
}

/**
 * The heights a plan shows, absolute mm: from its bottom less the view depth
 * up to its top. Supports Revit-standard level-relative top planes:
 * - `viewTopRef: "unlimited"` -> no upper clip (`highMm: null`)
 * - `viewTopRef: "level_above"` -> next story/roof above + optional `viewTopMm` offset (default 0)
 * - `viewTopRef: "associated_level"` (or unset with `viewTopMm !== undefined`) -> `floorMm + viewTopMm`
 * - Both unset -> `highMm: null` (no top: legacy plans draw everything on their level but what `planCutLeavesOut` names; `planReachRange` uses `planAutoTopLimit`).
 */
export function planHeightRange(
  view: Pick<ViewElement, "viewType" | "props">,
  floorMm: number,
  model?: ModelState,
): { readonly lowMm: number | null; readonly highMm: number | null } {
  const props = view.props ?? {};
  const isPlan = view.viewType === "floor_plan" || view.viewType === "ceiling_plan";
  if (!isPlan) return { lowMm: null, highMm: null };
  const lowMm = props.viewBottomMm === undefined ? null : floorMm + props.viewBottomMm - (props.viewDepthMm ?? 0);
  if (props.viewTopRef === "unlimited") {
    return { lowMm, highMm: null };
  }
  if (props.viewTopRef === "level_above") {
    const refElevation = model ? planAutoTopLimit(model, floorMm).elevationMm : floorMm + STOREY_REACH_MM;
    return { lowMm, highMm: refElevation + (props.viewTopMm ?? 0) };
  }
  return {
    lowMm,
    highMm: props.viewTopMm === undefined ? null : floorMm + props.viewTopMm,
  };
}

/** Height above its level a plan is cut at. */
export function planCutHeightMm(view: Pick<ViewElement, "viewType" | "props">): number {
  return view.props?.cutHeightMm ?? (view.viewType === "ceiling_plan" ? DEFAULT_RCP_CUT_HEIGHT_MM : DEFAULT_CUT_HEIGHT_MM);
}

/** The overhead framing classes a plan leaves out: not its own discipline's, nor any it asks for in `showReferenceDisciplines` or `showOnlyDisciplines`. A plan with no discipline keeps them all. */
function framingLeftOut(props: NonNullable<ViewElement["props"]>): ReadonlySet<string> {
  const discipline = props.discipline;
  if (!discipline) return new Set();
  const only = showOnlyOf(props) ?? [], asked = [...(props.showReferenceDisciplines ?? []), ...only];
  const kept = (own: string) => disciplineCovers(own, discipline) || disciplineCovers(discipline, own) || disciplineListCovers(asked, own) || only.some((part) => disciplineCovers(own, part));
  return new Set([...classesHiddenAboveCut().framing].filter(([, own]) => !kept(own)).map(([id]) => id));
}

/**
 * What a plan leaves out because it is overhead: true when the whole body stands above the cut plane, whichever level it
 * is filed under. What the cut touches, or what lies below it, draws.
 *
 * Framing (`ObjectClass.hiddenAboveCut`: beams, posts, trusses) is left off a floor plan of another discipline. The
 * framing's own discipline and its sub-disciplines keep it, as does a plan with no discipline or one that lists the
 * framing's discipline in `showReferenceDisciplines`. Ceiling plans keep it.
 *
 * Covers (`ElementKindItem.hiddenAboveCut`: a roof, a gutter or other trim; or a class that says `"every_plan"`: the same
 * things drawn as placed parts) are left off every plan. A ceiling plan shows
 * the ceilings under the cover, so there the plane is never higher than an ordinary floor plan's cut: a roof its own
 * 9 ft cut passes through is still overhead. A floor plan of a roof level looks down on every roof filed there, a higher
 * one included. Null when nothing loaded asks, or the plan has no level to cut above.
 */
export function planCutLeavesOut(model: ModelState, rawView: Pick<ViewElement, "viewType" | "props">): ((el: BimElement) => boolean) | null {
  const ceiling = rawView.viewType === "ceiling_plan";
  if (rawView.viewType !== "floor_plan" && !ceiling) return null;
  const kinds = new Set(elementKindTable().kinds.filter((k) => kindRowOf(k)?.hiddenAboveCut));
  const { covers } = classesHiddenAboveCut();
  const view = rawView.props?.viewTemplateId ? { ...rawView, props: resolveViewProps(model.elements, rawView).props } : rawView;
  if (!view.props?.level) return null;
  const framing = ceiling ? new Set<string>() : framingLeftOut(view.props);
  if (kinds.size === 0 && covers.size === 0 && framing.size === 0) return null;
  const overhead = standsAboveCut(model, view);
  if (!overhead) return null;
  const categories = activeCategoryRegistry();
  const byClass = covers.size > 0 || framing.size > 0;
  const asks = (el: BimElement) => {
    if (kinds.has(el.kind)) return true;
    const cls = byClass ? elementClass(model.elements, el, categories) : null;
    return cls !== null && (covers.has(cls) || framing.has(cls));
  };
  return (el) => asks(el) && overhead(el);
}

/** Whether an element's whole body stands above the plane a plan leaves overhead work out from (`planCutLeavesOut`). Null for a floor plan of a roof level, which looks down on everything. */
export function standsAboveCut(model: ModelState, view: Pick<ViewElement, "viewType" | "props">): ((el: BimElement) => boolean) | null {
  const ceiling = view.viewType === "ceiling_plan";
  const level = viewModelLevel(model, view.props?.level, view.props?.levelElevationMm);
  if (!ceiling && level && isRoofDatumLevel(level)) return null;
  const cut = planCutHeightMm(view);
  const planeMm = viewFloor(model, view) + (ceiling ? Math.min(cut, DEFAULT_CUT_HEIGHT_MM) : cut);
  return (el) => {
    const z = heightRangeAgainst(model, el, ownFloor(model, el, 0), null, planeMm + REACH_EPS_MM) ?? cachedMemberHeightRange(model, el);
    return z !== null && z[0] > planeMm + REACH_EPS_MM;
  };
}

/** A part below the view range can still be drawn as a screened floor reference. */
export function screenedFloorUnderlay(model: ModelState, view: Pick<ViewElement, "viewType" | "props">, el: BimElement, floor: number): boolean {
  if (el.kind !== "part" || view.viewType !== "ceiling_plan" || !view.props?.showFloorUnderlay) return false;
  // The stored discipline alone: an imported finish the view would now draw as its own work must not leave the drawing.
  if (view.props.discipline && disciplineCovers(view.props.discipline, partitionOf(el).discipline)) return false;
  const z = elementHeightRange(model, el, floor);
  return !!z && z[1] <= floor + planCutHeightMm(view) + 1 && z[1] >= floor - 10;
}

/**
 * What a plan leaves out by height, as one test, shared by the printed plan, picking and the live
 * model so they always agree: outside its view range (`planHeightRangeExcludes`), or a cover or framing above its cut (`planCutLeavesOut`).
 */
export function planViewRangeExcludes(model: ModelState, view: Pick<ViewElement, "viewType" | "props">): ((el: BimElement) => boolean) | null {
  const range = planHeightRangeExcludes(model, view);
  const aboveCut = planCutLeavesOut(model, view);
  if (!range) return aboveCut;
  const floor = viewFloor(model, view);
  return el => !!aboveCut?.(el) || (range(el) && !screenedFloorUnderlay(model, view, el, floor));
}

/**
 * A plan's view range as one test: true when an element with a body lies wholly
 * below the view's bottom (less its depth) or wholly above its top. Null when
 * the view sets no range (every element on its levels shows). A standing piece is clipped by its box only where the
 * view's own settings draw it: a plan stored before it could draw such pieces keeps the tags it always printed.
 * With `equipmentBelowBottom`, a floor plan's own parts below the bottom stay; `otherLevelReach` never reads it, so
 * nothing comes in from the floors below.
 */
export function planHeightRangeExcludes(model: ModelState, view: Pick<ViewElement, "viewType" | "props">): ((el: BimElement) => boolean) | null {
  const floor = viewFloorMm(model, view.props?.level, view.props?.levelElevationMm) ?? 0;
  const range = planHeightRange(view, floor, model);
  if (range.lowMm === null && range.highMm === null) return null;
  const drawsBox = viewDrawsBox(view.props);
  const keepsBelow = view.viewType === "floor_plan" && view.props?.equipmentBelowBottom === true;
  return (el) => {
    const z = heightRangeAgainst(model, el, floor, range.lowMm, range.highMm) ?? cachedMemberHeightRange(model, el) ?? (drawsBox(el) ? standingBoxRange(model, el) : null);
    return z !== null && ((range.lowMm !== null && z[1] < range.lowMm && !(keepsBelow && el.kind === "part")) || (range.highMm !== null && z[0] > range.highMm));
  };
}

/** Touching a plan's range at one end is not reaching into it (a wall that stops at the floor above). */
const REACH_EPS_MM = 1;

/**
 * The automatic upper height limit of a plan view when `viewTopMm` is unset:
 * - If another building story exists above this level, stop at the lowest
 *   building story above (multi-story separation).
 * - Otherwise, if one or more roof levels exist above this level (including
 *   stepped high-bay roofs like Low Roof / High Roof), reach up to the highest
 *   roof so high-bay runs beneath a stepped roof are not silently clipped by a
 *   partial ceiling datum or lower roof.
 * - Otherwise fall back to `floor + STOREY_REACH_MM`.
 */
export function planAutoTopLimitForLevels(
  levels: readonly Level[],
  floorMm: number,
): { readonly elevationMm: number; readonly levelName: string | null } {
  let nextStory: { readonly elevationMm: number; readonly name: string } | null = null;
  let highestRoof: { readonly elevationMm: number; readonly name: string } | null = null;
  for (const l of levels) {
    if (l.elevationMm <= floorMm + REACH_EPS_MM) continue;
    if (isBuildingStoryLevel(l)) {
      if (!nextStory || l.elevationMm < nextStory.elevationMm) {
        nextStory = { elevationMm: l.elevationMm, name: l.name };
      }
    } else if (isRoofDatumLevel(l)) {
      if (!highestRoof || l.elevationMm > highestRoof.elevationMm) {
        highestRoof = { elevationMm: l.elevationMm, name: l.name };
      }
    }
  }
  if (nextStory) return { elevationMm: nextStory.elevationMm, levelName: nextStory.name };
  if (highestRoof) return { elevationMm: highestRoof.elevationMm, levelName: highestRoof.name };
  return { elevationMm: floorMm + STOREY_REACH_MM, levelName: null };
}

export function planAutoTopLimit(
  model: ModelState,
  floorMm: number,
): { readonly elevationMm: number; readonly levelName: string | null } {
  return planAutoTopLimitForLevels(modelLevels(model), floorMm);
}

/**
 * The heights a plan draws other levels' work from, absolute mm: its view
 * range where it sets one; otherwise from its floor up to the next building
 * story (or highest roof above on a top/single-story floor, else a storey's reach).
 */
export function planReachRange(model: ModelState, rawView: Pick<ViewElement, "viewType" | "props">): { readonly lowMm: number; readonly highMm: number } | null {
  const view = rawView.props?.viewTemplateId ? { ...rawView, props: resolveViewProps(model.elements, rawView).props } : rawView;
  const isPlan = view.viewType === "floor_plan" || view.viewType === "ceiling_plan";
  if (!isPlan || !view.props?.level) return null;
  const floor = viewFloorMm(model, view.props.level, view.props.levelElevationMm) ?? 0;
  const range = planHeightRange(view, floor, model);
  const auto = planAutoTopLimit(model, floor);
  const highMm = view.props?.viewTopRef === "unlimited" ? floor + STOREY_REACH_MM * 4 : (range.highMm ?? auto.elevationMm);
  return { lowMm: range.lowMm ?? floor, highMm };
}

/**
 * Elements standing on other levels that reach into a plan's height range:
 * RTUs hosted on "ROOF LOW POINT" show on the ROOF plan. Read through the
 * partition index, never the whole model: only the levels whose floor lies
 * inside the range, and the one level just below it (what stands on it rises
 * into the range), are opened; then each candidate's own heights decide,
 * read from a cache that lives as long as the element record does.
 */
export function otherLevelElementsInRange(model: ModelState, view: Pick<ViewElement, "viewType" | "props">): BimElement[] {
  return otherLevelReach(model, view).map((x) => x.el);
}

/**
 * An element's heights by its record, with what else they were read from: the
 * floor of its level (a level that moves gets a new floor) and its type's
 * record (a type made taller is a new record). Records never change in place.
 */
const HEIGHTS = new WeakMap<BimElement, { readonly floorMm: number; readonly type: BimElement | undefined; readonly z: readonly [number, number] | null }>();

function cachedHeightRange(model: ModelState, el: BimElement, floorMm: number): readonly [number, number] | null {
  const type = "typeId" in el && typeof el.typeId === "string" ? model.elements[el.typeId] : undefined;
  const held = HEIGHTS.get(el);
  if (held && held.floorMm === floorMm && held.type === type) return held.z;
  const z = elementHeightRange(model, el, floorMm);
  HEIGHTS.set(el, { floorMm, type, z });
  return z;
}

/**
 * An element's heights for one question only: whether its top is over `lowMm`, and its bottom under `highMm` (null:
 * not asked). A level can hold thousands of modeled parts, and building every solid just to learn which side of a
 * plane it stands on is most of what a plan costs to draw. So a part's rough heights answer wherever they settle both,
 * and only a part they don't settle is built. Any other element is always measured.
 */
function heightRangeAgainst(model: ModelState, el: BimElement, floorMm: number, lowMm: number | null, highMm: number | null): readonly [number, number] | null {
  const rough = roughPartHeights(model, el);
  if (rough) {
    const { bottomMm, topMm, topOverMm, bottomUnderMm } = rough;
    // Padding proves exclusion only. Thin or nearly cut-away parts may end inside
    // that margin, so use the guaranteed extents for inclusion or measure them.
    if ((lowMm !== null && topMm < lowMm) || (highMm !== null && bottomMm > highMm)) return [bottomMm, topMm];
    if ((lowMm === null || topOverMm > lowMm) && (highMm === null || bottomUnderMm < highMm)) return [bottomMm, topMm];
  }
  return cachedHeightRange(model, el, floorMm);
}

/**
 * A framing or foundation member's heights from its class body, measured from its own level's floor; null for any other
 * element or one with no body. Only the plan's own range test reads it: work on other levels still reaches into a plan
 * by `otherLevelReach`, as it always has.
 */
function memberHeightRange(model: ModelState, el: BimElement): [number, number] | null {
  if (!RANGE_CLIPPED_MEMBER_KINDS.has(el.kind)) return null;
  const solid = elementSolid(model, el, ownFloor(model, el, 0));
  return solid ? solidHeightRange(solid) : null;
}

/** Bounds in model mm, before clipping at the cut or far plane. */
export function solidHeightRange(solid: ElementSolid): [number, number] | null {
  let lo = Infinity;
  let hi = -Infinity;
  const take = (z: number) => {
    if (z < lo) lo = z;
    if (z > hi) hi = z;
  };
  for (const piece of solid.pieces) {
    for (const q of piece.r0) take(q.z);
    for (const q of piece.r1) take(q.z);
  }
  if (solid.mesh) for (let i = 2; i < solid.mesh.positions.length; i += 3) take(solid.mesh.positions[i] ?? 0);
  return Number.isFinite(lo) ? [lo, hi] : null;
}

/** A standing component's heights from the box it is drawn as in 3D, from its own level's floor; null for any other element. */
function standingBoxRange(model: ModelState, el: BimElement): readonly [number, number] | null {
  if (el.kind !== "component" || !keepsOwnHeight(el.category)) return null;
  const height = componentHeightMm(el);
  if (height === null) return null;
  const base = ownFloor(model, el, 0) + componentBaseMm(el);
  return [base, base + height];
}

const MEMBER_HEIGHTS = new WeakMap<BimElement, { readonly floorMm: number | undefined; readonly type: BimElement | undefined; readonly z: readonly [number, number] | null }>();

function cachedMemberHeightRange(model: ModelState, el: BimElement): readonly [number, number] | null {
  if (!RANGE_CLIPPED_MEMBER_KINDS.has(el.kind)) return null;
  const floorMm = levelOf(model.elements, el)?.elevationMm;
  const type = "typeId" in el && typeof el.typeId === "string" ? model.elements[el.typeId] : undefined;
  const held = MEMBER_HEIGHTS.get(el);
  if (held && held.floorMm === floorMm && held.type === type) return held.z;
  const z = memberHeightRange(model, el);
  MEMBER_HEIGHTS.set(el, { floorMm, type, z });
  return z;
}

/** The other levels whose work can reach into a plan's heights, by name, with each one's floor. */
export function otherLevelFloors(model: ModelState, view: Pick<ViewElement, "viewType" | "props">, reach = planReachRange(model, view)): ReadonlyMap<string, number> {
  const floors = new Map<string, number>();
  if (!reach) return floors;
  const own = viewLevelNames(model, view.props?.level, view.props?.levelElevationMm) ?? new Set<string>();
  const others = modelLevels(model).filter((l) => !own.has(l.name));
  let belowStory = -Infinity;
  let belowAny = -Infinity;
  for (const l of others) {
    if (l.elevationMm <= reach.lowMm + REACH_EPS_MM) {
      if (l.elevationMm > belowAny) belowAny = l.elevationMm;
      if (isBuildingStoryLevel(l) && l.elevationMm > belowStory) belowStory = l.elevationMm;
    }
  }
  // Drop to at least the nearest building story below `reach.lowMm` so an intermediate ceiling
  // datum (e.g. L1 Ceiling at 9'-0") never blocks elements hosted on the story below (Level 1)
  // that rise into this floor's under-slab / floor-plan range.
  const below = belowStory > -Infinity ? belowStory : belowAny;
  for (const l of others) if (l.elevationMm <= reach.highMm && l.elevationMm >= below) floors.set(l.name, l.elevationMm);
  return floors;
}

/** What a plan can show of any level: the kinds and component classes `levelElements` adds, and the pieces that say which way a riser goes. Read once, in the model's own pack scope. */
export function drawnOffTheirLevel(): (el: BimElement) => boolean {
  const kinds = new Set(["grid", "column", ...elementKindTable().kinds.filter((k) => kindRowOf(k)?.spansLevels)]);
  const classes = classesOnOtherLevels();
  return (el) => kinds.has(el.kind) || carriesRiser(el) || (el.kind === "component" && el.classId !== undefined && classes.has(el.classId));
}

/** Each element with the floor of the level it stands on (legacy walls and columns are placed from it). */
export function otherLevelReach(model: ModelState, view: Pick<ViewElement, "viewType" | "props">, selected?: readonly BimElement[]): Array<{ readonly el: BimElement; readonly floorMm: number }> {
  const reach = planReachRange(model, view);
  if (!reach) return [];
  const floors = otherLevelFloors(model, view, reach);
  if (floors.size === 0) return [];
  const out: Array<{ el: BimElement; floorMm: number }> = [];
  const accepts = (p: ReturnType<typeof partitionOf>) => p.zone !== DOCUMENT_ZONE && floors.has(p.level);
  const addIfReached = (el: BimElement) => {
    const floorMm = floors.get(partitionOf(el).level);
    if (floorMm === undefined) return;
    const z = heightRangeAgainst(model, el, floorMm, reach.lowMm + REACH_EPS_MM, reach.highMm - REACH_EPS_MM);
    if (z !== null && z[1] > reach.lowMm + REACH_EPS_MM && z[0] < reach.highMm - REACH_EPS_MM) out.push({ el, floorMm });
  };
  if (selected) {
    for (const el of selected) if (accepts(partitionOf(el))) addIfReached(el);
  } else {
    forEachPartitionMember(model, accepts, addIfReached);
  }
  return out;
}

/**
 * Framing and foundation members have no kind-row solid, but their class bodies state a real height. A view range
 * clips them by it, measured from their own level's floor: a brace filed under the foundation level but raised to the
 * roof is above a foundation plan's top, and a beam below its bottom is under it.
 */
const RANGE_CLIPPED_MEMBER_KINDS: ReadonlySet<string> = new Set(["beam", "column", "component"]);

/** The plan and its script report suppress the same tags: a member's when the plan doesn't draw it, a cover's or framing's when it is above the cut. Other tags retain their independent display. */
export function planTagDrawn(host: BimElement | undefined, hostsDrawn: ReadonlySet<string>, aboveCut: ReturnType<typeof planCutLeavesOut>): boolean {
  if (host && aboveCut?.(host)) return false;
  return !host || !RANGE_CLIPPED_MEMBER_KINDS.has(host.kind) || hostsDrawn.has(host.id);
}

/** Lowest and highest point of an element with a body, mm; null for drafting-like kinds that always draw on their level. */
export function elementHeightRange(model: ModelState, el: BimElement, floorMm: number): [number, number] | null {
  if (!kindHasBody(el.kind)) return null;
  const solid = elementSolid(model, el, floorMm);
  const range = solid && solidHeightRange(solid);
  if (range) return range;
  // A symbol-only part with no 3D solids still sits at its level elevation + offset, so plan view range clips it accurately.
  if (el.kind === "part" && el.planned === undefined) {
    const z = ownFloor(model, el, floorMm) + el.offsetMm;
    return [z, z];
  }
  return null;
}

/** Highest an element stands above its level's floor and still belongs to that storey (the storey's own height, generously). */
export const STOREY_REACH_MM = 40 * 304.8;
