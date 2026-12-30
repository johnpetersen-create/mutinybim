// SPDX-License-Identifier: Apache-2.0
import { withDefaultModelStatePacks } from "../packs/scope";
import { registerSheetLookup, registerSheetsShowingLookup } from "./sheet-lookup";
import { sheetsByNumber } from "./set-order";
import { viewRequests } from "./view-visibility";
import { elementsDrawnInView } from "./element-in-crop";
import { view3dShows } from "./views";
import { resolveViewElement } from "../documents";
import { disciplineCovers } from "../disciplines/registry";
import { disciplineDraws, importedDisciplinesOf } from "../import/imported-disciplines";
import { elementsOfKind } from "../store";
import { DEFAULT_SETTINGS, type BimElement, type ModelState, type Revision, type Sheet, type ViewElement } from "../types";

export type SheetMatchReason = "linked_detail" | "viewport_plan" | "viewport_3d" | "viewport_section" | "direct_anchor";

export interface SheetElementMatch {
  readonly sheetId: string;
  readonly sheetNumber: string;
  readonly sheetTitle: string;
  readonly viewIds: readonly string[];
  readonly matchedElementIds: readonly string[];
  readonly reasons: readonly SheetMatchReason[];
}

/** Best-effort discipline of an element from its partition metadata (trade-agnostic). */
function elementDiscipline(el: BimElement): string | null {
  if (el.partition?.discipline) return el.partition.discipline.toLowerCase();
  return null;
}

/** Best-effort system id for an element. */
function elementSystemId(el: BimElement): string | null {
  if ("systemId" in el && typeof el.systemId === "string" && el.systemId) return el.systemId;
  return null;
}

/** Does a view's discipline match an element's? */
function disciplineMatches(viewDisc: string | undefined, elements: ModelState["elements"], el: BimElement): boolean {
  const elDisc = elementDiscipline(el);
  if (!viewDisc || !elDisc) return true;
  const v = viewDisc.toLowerCase();
  const e = elDisc.toLowerCase();
  if (v === e) return true;
  if (v === "general" || v === "coordination" || v === "all") return true;
  return disciplineCovers(v, e) || disciplineDraws(v, elements, el);
}

/** View ids placed by live `viewport` elements, by sheet id: read once for a pass over many sheets. */
function viewportViewIdsBySheet(model: ModelState): ReadonlyMap<string, readonly string[]> {
  const out = new Map<string, string[]>();
  for (const vp of elementsOfKind(model.elements, "viewport")) {
    if (vp.deleted) continue;
    const list = out.get(String(vp.sheetId));
    if (list) list.push(String(vp.viewId));
    else out.set(String(vp.sheetId), [String(vp.viewId)]);
  }
  return out;
}

/** Collect every view id placed on a sheet (from `sheet.viewIds` and placed `viewport` elements). */
export function sheetViewIds(model: ModelState, sheet: Sheet, viewports: ReadonlyMap<string, readonly string[]> = viewportViewIdsBySheet(model)): string[] {
  const ids = new Set<string>();
  for (const vid of sheet.viewIds ?? []) ids.add(String(vid));
  for (const vid of viewports.get(String(sheet.id)) ?? []) ids.add(vid);
  return [...ids];
}

/** The reason a view of this type gives for an element it draws; null for views that draw no model geometry. */
function geometricReason(view: ViewElement): SheetMatchReason | null {
  if (view.props?.diagram) return null;
  if (view.viewType === "floor_plan" || view.viewType === "ceiling_plan") return "viewport_plan";
  if (view.viewType === "section" || view.viewType === "elevation") return "viewport_section";
  if (view.viewType === "three_d") return "viewport_3d";
  return null;
}

/** Explicit detail/drafting linkage: the view names the element, or its system. */
function linkedToView(view: ViewElement, el: BimElement): boolean {
  const linkedEls = view.props?.linkedElementIds;
  if (Array.isArray(linkedEls) && linkedEls.includes(String(el.id))) return true;
  const sysId = elementSystemId(el);
  const linkedSys = view.props?.linkedSystemIds;
  return !!sysId && Array.isArray(linkedSys) && linkedSys.includes(sysId);
}

/**
 * Which of `els` a placed view shows, and why. A view that links an element (or its system) shows it. Otherwise a
 * plan, section, elevation or 3D view shows an element of its own discipline (or one its discipline covers, or one the view asks for itself, by a screened run or Show only) only
 * when it would draw it: on its levels and in its range, not hidden by a group, phase, category or one-by-one
 * setting, and inside its crop or cut. A saved camera clips the solid in three dimensions (`view3dShows`);
 * plans and sections use the same crop test as printed keynotes (`elementsDrawnInView`).
 * Schedules, charts, profiles, diagrams and unlinked detail views show none.
 */
export function viewShows(model: ModelState, view: ViewElement, els: readonly BimElement[]): Map<string, SheetMatchReason> {
  const out = new Map<string, SheetMatchReason>();
  if (view.deleted) return out;
  const asked = new Set<string>();
  for (const el of els) {
    if (linkedToView(view, el)) out.set(String(el.id), "linked_detail");
    else if (disciplineMatches(view.props?.discipline, model.elements, el) || viewRequests(model.elements, view, el)) asked.add(String(el.id));
  }
  const reason = geometricReason(view);
  if (!reason || asked.size === 0) return out;
  if (view.viewType === "three_d" && view.props?.camera3d) {
    // A plan footprint can be inside the window even when the solid lies above the camera's box.
    const shows = view3dShows(model, resolveViewElement(model.elements, view));
    for (const el of els) if (asked.has(el.id) && shows(el)) out.set(el.id, reason);
  } else {
    for (const el of elementsDrawnInView(model, view, asked)) out.set(String(el.id), reason);
  }
  return out;
}

/**
 * Find every drawing sheet in `model` that shows any of `elementIds`: one of its
 * placed views would draw it (`viewShows`), a detail on it links it, or the id
 * is the sheet itself. Ordered by how directly the sheet shows it, then by the set order.
 */
export function sheetsShowingElements(model: ModelState, elementIds: readonly string[]): readonly SheetElementMatch[] {
  return withDefaultModelStatePacks(model, () => sheetsShowingInScope(model, elementIds));
}

function sheetsShowingInScope(model: ModelState, elementIds: readonly string[]): readonly SheetElementMatch[] {
  const uniqueIds = [...new Set(elementIds.filter(Boolean))];
  if (uniqueIds.length === 0) return [];

  const liveEls: BimElement[] = [];
  for (const id of uniqueIds) {
    const el = model.elements[id];
    if (el && !(el as { deleted?: boolean }).deleted) liveEls.push(el);
  }
  if (liveEls.length === 0) return [];

  const sheets = (elementsOfKind(model.elements, "sheet") as readonly Sheet[]).filter((s) => !s.deleted);
  const viewsById = new Map<string, ViewElement>();
  for (const v of elementsOfKind(model.elements, "view") as readonly ViewElement[]) {
    if (!v.deleted) viewsById.set(String(v.id), v);
  }

  const viewports = viewportViewIdsBySheet(model);
  const matches: SheetElementMatch[] = [];
  for (const sheet of sheets) {
    const matchedViews = new Set<string>();
    const matchedElements = new Set<string>();
    const reasons = new Set<SheetMatchReason>();

    // Direct match if one of the target ids IS the sheet itself
    if (uniqueIds.includes(String(sheet.id))) {
      matchedElements.add(String(sheet.id));
      reasons.add("direct_anchor");
    }

    for (const vid of sheetViewIds(model, sheet, viewports)) {
      const view = viewsById.get(vid);
      if (!view) continue;
      for (const [id, reason] of viewShows(model, view, liveEls)) {
        matchedViews.add(vid);
        matchedElements.add(id);
        reasons.add(reason);
      }
    }

    if (matchedElements.size > 0) {
      matches.push({
        sheetId: String(sheet.id),
        sheetNumber: sheet.number,
        sheetTitle: sheet.title,
        viewIds: [...matchedViews],
        matchedElementIds: [...matchedElements],
        reasons: [...reasons],
      });
    }
  }

  // Prefer specific plan/detail sheets first, then follow the set's order
  const priority = (r: readonly SheetMatchReason[]) =>
    r.includes("direct_anchor") ? 0 : r.includes("linked_detail") ? 1 : r.includes("viewport_plan") ? 2 : r.includes("viewport_section") ? 3 : 4;
  const place = new Map(sheetsByNumber(sheets).map((sheet, at) => [String(sheet.id), at]));
  return matches.sort((a, b) => priority(a.reasons) - priority(b.reasons) || (place.get(a.sheetId) ?? 0) - (place.get(b.sheetId) ?? 0));
}

/** A sheet that shows an element on a plan, a detail linked to it, or as itself. */
export interface ShownOnSheet {
  readonly sheetId: string;
  readonly number: string;
  readonly title: string;
}

const LOCATING: readonly SheetMatchReason[] = ["direct_anchor", "linked_detail", "viewport_plan"];

/**
 * The sheets that locate `el`: a plan viewport that shows it, a detail view
 * linked to it, or the sheet itself. A section or 3D view shows everything
 * of its discipline, so it never locates one element and is left out. Sheets
 * of the element's own discipline (its partition's, else `discipline`; for an
 * imported object stored under none, any its IFC class belongs to) come first, then by the usual precedence and sheet number. Empty when none does,
 * or the element is gone.
 */
export function shownOnSheets(elements: ModelState["elements"], el: BimElement, discipline?: string | null): readonly ShownOnSheet[] {
  const model: ModelState = { modelId: "sheet-lookup", revision: 0 as Revision, elements, connections: [], settings: DEFAULT_SETTINGS };
  const matches = sheetsShowingElements(model, [el.id]).filter((m) => m.reasons.some((r) => LOCATING.includes(r)));
  const own = new Set((importedDisciplinesOf(elements, el) ?? [elementDiscipline(el) ?? discipline ?? ""]).map((d) => d.trim().toLowerCase()).filter(Boolean));
  const disciplineOf = (id: string) => {
    const s = elements[id];
    return s?.kind === "sheet" ? (s.props?.discipline ?? "").trim().toLowerCase() : "";
  };
  const ranked = own.size > 0 ? [...matches.filter((m) => own.has(disciplineOf(m.sheetId))), ...matches.filter((m) => !own.has(disciplineOf(m.sheetId)))] : matches;
  return ranked.map((m) => ({ sheetId: m.sheetId, number: m.sheetNumber, title: m.sheetTitle }));
}

registerSheetLookup(shownOnSheets);
registerSheetsShowingLookup(sheetsShowingElements);
