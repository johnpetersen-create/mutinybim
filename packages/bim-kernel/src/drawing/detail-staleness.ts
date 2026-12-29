import { drawingCaps } from "../annotation/drawing-caps";
import type { ViewType } from "../documents";
import { elementValues, elementsOfKind } from "../store";
import { asElementId, type BimElement, type ElementId, type ModelState, type ViewElement } from "../types";

/**
 * Drafting / detail view staleness alerts when linked model elements or
 * systems are modified or deleted. Discipline-neutral: reads only view
 * `linkedElementIds` / `linkedSystemIds` and the touched element records.
 */

export interface LinkedDetailImpact {
  readonly viewId: ElementId;
  readonly viewName: string;
  readonly viewType: ViewType;
  /** Touched/deleted element ids that triggered this alert (direct link or system member). */
  readonly matchedElementIds: readonly ElementId[];
  /** Linked system/service ids affected by the touched/deleted elements. */
  readonly matchedSystemIds: readonly ElementId[];
  /** Subset of matched element ids that were deleted. */
  readonly deletedElementIds: readonly ElementId[];
  /** Low-token staleness alert suitable for scripts, dry-runs, and review badges. */
  readonly notice: string;
}

export interface LinkedDetailImpactOptions {
  /** Element ids deleted by the change (if known). */
  readonly deletedElementIds?: readonly string[];
  /** Post-change elements map (when provided, ids absent here are also treated as deleted). */
  readonly afterElements?: Readonly<Record<string, BimElement>>;
  /** Include non-detail views that carry explicit links (default false: drafting/detail views only). */
  readonly includeAllViewTypes?: boolean;
}

type Elements = Readonly<Record<string, BimElement>>;

function systemIdsOf(el: BimElement | undefined, elements: Elements): string[] {
  if (!el) return [];
  const out = new Set<string>();
  if ("systemId" in el && typeof el.systemId === "string" && el.systemId) out.add(el.systemId);
  if (el.kind === "service_link") {
    out.add(el.id);
    const svc = el.adapter ?? el.trade;
    if (svc) out.add(svc);
    if (el.source.elementId) out.add(el.source.elementId);
  } else if (el.kind === "load_point") {
    if (el.service) out.add(el.service);
    if (el.servedBy) out.add(el.servedBy);
  } else if (el.kind === "part") {
    for (const ref of Object.values(el.links ?? {})) {
      const target = elements[ref.elementId];
      if (target && "systemId" in target && typeof target.systemId === "string" && target.systemId) {
        out.add(target.systemId);
      }
    }
    for (const linkId of Object.values(el.served ?? {})) {
      const link = elements[linkId];
      if (link?.kind === "service_link") {
        const svc = link.adapter ?? link.trade;
        if (svc) out.add(svc);
        if (link.source.elementId) out.add(link.source.elementId);
      }
    }
  }
  return [...out];
}

/**
 * Detects drafting/detail views linked to modified or deleted model elements
 * or systems (`ViewProps.linkedElementIds` / `ViewProps.linkedSystemIds`).
 */
export function linkedDetailImpacts(
  model: ModelState,
  touchedElementIds: readonly string[],
  options: LinkedDetailImpactOptions = {},
): LinkedDetailImpact[] {
  const deletedSet = new Set<string>(options.deletedElementIds ?? []);
  const touched = new Set<string>([...touchedElementIds, ...deletedSet]);
  if (touched.size === 0) return [];

  const before = model.elements;
  const after = options.afterElements;
  const includeAllViewTypes = options.includeAllViewTypes === true;

  // Precompute associated system/service ids for every touched element (before and after states).
  const systemsByElement = new Map<string, Set<string>>();
  for (const id of touched) {
    const sys = new Set<string>();
    for (const s of systemIdsOf(before[id], before)) sys.add(s);
    if (after) {
      for (const s of systemIdsOf(after[id], after)) sys.add(s);
      if (before[id] !== undefined && after[id] === undefined) deletedSet.add(id);
    }
    systemsByElement.set(id, sys);
  }

  const impacts: LinkedDetailImpact[] = [];
  for (const view of elementsOfKind(before, "view")) {
    if (view.deleted) continue;
    if (!includeAllViewTypes && view.viewType !== "detail") continue;
    const linkedElements = view.props?.linkedElementIds ?? [];
    const linkedSystems = view.props?.linkedSystemIds ?? [];
    if (linkedElements.length === 0 && linkedSystems.length === 0) continue;

    const linkedElSet = new Set<string>(linkedElements);
    const linkedSysSet = new Set<string>(linkedSystems);
    const matchedEl = new Set<ElementId>();
    const matchedSys = new Set<ElementId>();

    for (const id of touched) {
      if (linkedElSet.has(id)) matchedEl.add(asElementId(id));
      if (linkedSysSet.has(id)) {
        matchedSys.add(asElementId(id));
        matchedEl.add(asElementId(id));
      }
      const sysIds = systemsByElement.get(id);
      if (sysIds) {
        for (const sid of sysIds) {
          if (linkedSysSet.has(sid)) {
            matchedSys.add(asElementId(sid));
            matchedEl.add(asElementId(id));
          }
        }
      }
    }

    if (matchedEl.size === 0 && matchedSys.size === 0) continue;

    const matchedElementIds = [...matchedEl].sort();
    const matchedSystemIds = [...matchedSys].sort();
    const deletedElementIds = matchedElementIds.filter((id) => deletedSet.has(id));
    const parts: string[] = [];
    if (matchedElementIds.length > 0) {
      const preview = matchedElementIds.slice(0, 4).join(", ");
      const more = matchedElementIds.length > 4 ? ` +${matchedElementIds.length - 4}` : "";
      parts.push(`element(s) ${preview}${more}`);
    }
    if (matchedSystemIds.length > 0) {
      const preview = matchedSystemIds.slice(0, 4).join(", ");
      const more = matchedSystemIds.length > 4 ? ` +${matchedSystemIds.length - 4}` : "";
      parts.push(`system(s) ${preview}${more}`);
    }
    const delSuffix = deletedElementIds.length > 0 ? ` (${deletedElementIds.length} deleted)` : "";
    const notice = `Detail "${view.name}" may be stale: linked ${parts.join(" and ")} changed${delSuffix}.`;

    impacts.push({
      viewId: view.id,
      viewName: view.name,
      viewType: view.viewType,
      matchedElementIds,
      matchedSystemIds,
      deletedElementIds,
      notice,
    });
  }

  return impacts.sort((a, b) => a.viewName.localeCompare(b.viewName) || a.viewId.localeCompare(b.viewId));
}

export interface LinkedDetailRef {
  readonly viewId: ElementId;
  readonly viewName: string;
  readonly sheetId: ElementId | null;
  readonly sheetNumber: string | null;
  readonly detailNumber: string | null;
  /** Short drawing reference such as "1/P-501", or the view name when not yet placed on a sheet. */
  readonly refCode: string;
  readonly linkKind: "element" | "system";
}

export interface LinkedDetailElementRef {
  readonly elementId: ElementId;
  readonly label: string;
  readonly kind: string;
  readonly linkKind: "element" | "system";
}

/** Resolve a detail view's sheet placement ("1", "P-501") using the same numbering rule as callouts. */
function detailSheetPlacement(elements: Elements, viewId: ElementId): { readonly sheetId: ElementId | null; readonly sheetNumber: string | null; readonly detailNumber: string | null } {
  let vpSheetId: ElementId | null = null;
  for (const vp of elementsOfKind(elements, "viewport")) {
    if (!vp.deleted && vp.viewId === viewId) {
      vpSheetId = vp.sheetId;
      break;
    }
  }
  if (!vpSheetId) return { sheetId: null, sheetNumber: null, detailNumber: null };
  const sheet = elements[vpSheetId];
  if (sheet?.kind !== "sheet" || sheet.deleted) return { sheetId: null, sheetNumber: null, detailNumber: null };
  const placedIds: ElementId[] = [];
  for (const vp of elementsOfKind(elements, "viewport")) {
    if (vp.deleted || vp.sheetId !== sheet.id) continue;
    const pv = elements[vp.viewId];
    if (pv?.kind === "view" && !pv.deleted) placedIds.push(pv.id);
  }
  placedIds.sort((a, b) => sheet.viewIds.indexOf(a) - sheet.viewIds.indexOf(b));
  const idx = placedIds.indexOf(viewId);
  return {
    sheetId: sheet.id,
    sheetNumber: sheet.number,
    detailNumber: idx >= 0 ? String(idx + 1) : null,
  };
}

/** Format a tag's optional detail callout suffix: "SEE DETAIL 1/P-501" (or view name when unplaced). */
export function formatSeeDetailRef(ref: Pick<LinkedDetailRef, "detailNumber" | "sheetNumber" | "viewName">): string {
  if (ref.detailNumber && ref.sheetNumber) return `SEE DETAIL ${ref.detailNumber}/${ref.sheetNumber}`;
  return `SEE DETAIL ${drawingCaps(ref.viewName)}`;
}

/** Build a `LinkedDetailRef` for a single detail view id; null when missing or deleted. */
export function linkedDetailRefForView(elements: Elements, viewId: string, linkKind: "element" | "system" = "element"): LinkedDetailRef | null {
  const view = elements[viewId];
  if (view?.kind !== "view" || view.deleted) return null;
  const placed = detailSheetPlacement(elements, view.id);
  const refCode = placed.detailNumber && placed.sheetNumber ? `${placed.detailNumber}/${placed.sheetNumber}` : view.name;
  return {
    viewId: view.id,
    viewName: view.name,
    sheetId: placed.sheetId,
    sheetNumber: placed.sheetNumber,
    detailNumber: placed.detailNumber,
    refCode,
    linkKind,
  };
}

/** All live detail views linked to `elementId` (directly via `linkedElementIds` or via its system in `linkedSystemIds`). */
export function detailsLinkedToElement(model: Pick<ModelState, "elements">, elementId: string): LinkedDetailRef[] {
  const el = model.elements[elementId];
  if (!el || ("deleted" in el && el.deleted)) return [];
  const sysSet = new Set<string>(systemIdsOf(el, model.elements));
  if (el.kind === "mep_system") sysSet.add(el.id);
  const out: LinkedDetailRef[] = [];
  for (const view of elementsOfKind(model.elements, "view")) {
    if (view.deleted || view.viewType !== "detail") continue;
    const direct = (view.props?.linkedElementIds ?? []).some((id) => id === elementId);
    const viaSystem = !direct && (view.props?.linkedSystemIds ?? []).some((sid) => sid === elementId || sysSet.has(sid));
    if (!direct && !viaSystem) continue;
    const ref = linkedDetailRefForView(model.elements, view.id, direct ? "element" : "system");
    if (ref) out.push(ref);
  }
  return out.sort((a, b) => (a.linkKind === b.linkKind ? 0 : a.linkKind === "element" ? -1 : 1) || a.refCode.localeCompare(b.refCode, undefined, { numeric: true }) || a.viewName.localeCompare(b.viewName));
}

function readableLinkedLabel(elements: Elements, id: string): { readonly label: string; readonly kind: string } {
  const el = elements[id];
  if (!el || ("deleted" in el && el.deleted)) return { label: id, kind: "missing" };
  if (el.kind === "mep_system") return { label: el.name, kind: "system" };
  if (el.kind === "part") {
    const pt = elements[el.typeId];
    const typeName = pt?.kind === "part_type" ? pt.definition.typeName : "";
    const mark = el.mark || (pt?.kind === "part_type" ? (pt.definition.typeMark ?? "") : "");
    return { label: mark && typeName ? `${mark} — ${typeName}` : mark || typeName || el.id, kind: "part" };
  }
  if ("mark" in el && typeof el.mark === "string" && el.mark) return { label: el.mark, kind: el.kind };
  if ("name" in el && typeof el.name === "string" && el.name) return { label: el.name, kind: el.kind };
  return { label: el.id, kind: el.kind };
}

/** All model elements and systems linked to a detail view (`linkedElementIds` and `linkedSystemIds`). */
export function elementsLinkedToDetail(model: Pick<ModelState, "elements">, viewId: string): LinkedDetailElementRef[] {
  const view = model.elements[viewId];
  if (view?.kind !== "view" || view.deleted) return [];
  const out: LinkedDetailElementRef[] = [];
  const seen = new Set<string>();
  for (const id of view.props?.linkedElementIds ?? []) {
    if (seen.has(`el:${id}`)) continue;
    seen.add(`el:${id}`);
    const info = readableLinkedLabel(model.elements, id);
    out.push({ elementId: asElementId(id), label: info.label, kind: info.kind, linkKind: "element" });
  }
  for (const sid of view.props?.linkedSystemIds ?? []) {
    if (seen.has(`sys:${sid}`)) continue;
    seen.add(`sys:${sid}`);
    const info = readableLinkedLabel(model.elements, sid);
    out.push({ elementId: asElementId(sid), label: info.label, kind: info.kind, linkKind: "system" });
  }
  return out;
}

export interface LinkedDetailStaleness {
  readonly viewId: ElementId;
  readonly elementIds: readonly ElementId[];
  readonly missingIds: readonly string[];
  readonly changedElementIds: readonly string[];
  readonly changedSystemIds: readonly string[];
  readonly message: string;
}

export interface LinkedDetailStalenessOptions {
  /** Element ids modified in the current diff (optional). */
  readonly changedIds?: ReadonlySet<string>;
  /** Previous model snapshot before the current diff (optional). */
  readonly previous?: Pick<ModelState, "elements"> | null;
}

function elementMaxRevision(el: BimElement): number {
  let max = 0;
  for (const rev of Object.values(el.authoredRev ?? {})) {
    if (typeof rev === "number" && Number.isFinite(rev) && rev > max) max = rev;
  }
  if (max === 0 && typeof el.version === "number" && el.version > 0 && Object.keys(el.authoredRev ?? {}).length === 0) {
    return el.version;
  }
  return max;
}

function elementChangedSince(el: BimElement, reviewedRev: number, changed: ReadonlySet<string>): boolean {
  if (changed.has(el.id)) return true;
  return elementMaxRevision(el) > reviewedRev;
}

function elementBelongsToSystem(el: BimElement, systemId: string, elements: Elements): boolean {
  if (el.id === systemId) return true;
  return systemIdsOf(el, elements).includes(systemId);
}

/**
 * Checks whether a single drafting/detail view is stale relative to its
 * `linkedElementIds`, `linkedSystemIds`, and `lastReviewedRevision`.
 * Shared by the `linked-detail-stale` lint rule and the Project Browser UI so
 * the UI reads staleness directly from the kernel without loading `bim-lint`.
 */
export function linkedDetailStaleness(
  model: ModelState,
  view: ViewElement,
  options: LinkedDetailStalenessOptions = {},
): LinkedDetailStaleness | null {
  if (view.deleted || view.viewType !== "detail") return null;
  const linkedElements = view.props?.linkedElementIds ?? [];
  const linkedSystems = view.props?.linkedSystemIds ?? [];
  if (linkedElements.length === 0 && linkedSystems.length === 0) return null;

  const changed = options.changedIds ?? new Set<string>();
  const reviewedRev = view.props?.lastReviewedRevision;
  const missingIds: string[] = [];
  const changedElementIds: string[] = [];
  const changedSystemIds: string[] = [];

  for (const lid of linkedElements) {
    const target = model.elements[lid];
    if (!target || ("deleted" in target && target.deleted)) {
      missingIds.push(lid);
    } else if (reviewedRev !== undefined && elementChangedSince(target, reviewedRev, changed)) {
      changedElementIds.push(lid);
    } else if (reviewedRev === undefined && changed.has(lid)) {
      changedElementIds.push(lid);
    }
  }

  if (linkedSystems.length > 0) {
    const allElements = reviewedRev !== undefined || changed.size > 0 ? elementValues(model.elements) : [];
    for (const sid of linkedSystems) {
      const direct = model.elements[sid];
      if (direct && "deleted" in direct && direct.deleted) {
        missingIds.push(sid);
        continue;
      }
      if (!direct && options.previous?.elements[sid]) {
        missingIds.push(sid);
        continue;
      }
      if (reviewedRev !== undefined) {
        const stale = allElements.some(
          (candidate) => elementBelongsToSystem(candidate, sid, model.elements) && elementChangedSince(candidate, reviewedRev, changed),
        );
        if (stale) changedSystemIds.push(sid);
      } else if (changed.size > 0) {
        const impacts = linkedDetailImpacts(model, [...changed]);
        const hit = impacts.find((imp) => imp.viewId === view.id && imp.matchedSystemIds.includes(asElementId(sid)));
        if (hit) changedSystemIds.push(sid);
      }
    }
  }

  if (missingIds.length === 0 && changedElementIds.length === 0 && changedSystemIds.length === 0) return null;

  const parts: string[] = [];
  if (missingIds.length > 0) {
    parts.push(`${missingIds.length} linked target${missingIds.length === 1 ? "" : "s"} deleted (${missingIds.slice(0, 3).join(", ")})`);
  }
  if (changedElementIds.length > 0) {
    parts.push(
      `${changedElementIds.length} linked element${changedElementIds.length === 1 ? "" : "s"} changed${reviewedRev !== undefined ? ` since rev ${reviewedRev}` : ""}`,
    );
  }
  if (changedSystemIds.length > 0) {
    parts.push(
      `${changedSystemIds.length} linked system${changedSystemIds.length === 1 ? "" : "s"} changed${reviewedRev !== undefined ? ` since rev ${reviewedRev}` : ""}`,
    );
  }

  const elementIds: ElementId[] = [
    view.id,
    ...changedElementIds.filter((id) => model.elements[id] !== undefined).map(asElementId),
    ...changedSystemIds.filter((id) => model.elements[id] !== undefined).map(asElementId),
  ];

  return {
    viewId: view.id,
    elementIds,
    missingIds,
    changedElementIds,
    changedSystemIds,
    message: `Detail "${view.name}" may be stale: ${parts.join("; ")}`,
  };
}
