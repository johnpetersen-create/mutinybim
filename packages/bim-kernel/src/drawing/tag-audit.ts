// SPDX-License-Identifier: Apache-2.0
/**
 * Tag audit across the whole set (#2149, slice 1): which rows of a schedule are tagged on a placed plan that
 * prints, which printed tags point at something the schedule leaves out, and which marks repeat.
 *
 * Read-only. Only floor and ceiling plans placed on a sheet count. A placed tag counts when the plan would print it:
 * the same rule the drawing uses (`placedTagsAt`, `planTagDrawn`). A door's or window's own mark, which a plan prints
 * where no tag labels it (`openingMarksShown`), counts apart: its placement has no tag id, and rows marked only that
 * way are listed in `markedByPlanOnly`. Automatic part marks and the older model-level tags are not counted yet.
 */
import { tagPrintsMark } from "../annotation/annotations";
import { placedTagsAt } from "../annotation/keynotes";
import { documentIndex } from "../commands/views";
import { resolveViewElement, type DrawingItem, type Viewport } from "../documents";
import { fieldText } from "../fields/resolver";
import { scheduleV1ToV2 } from "../schedules/engine/v1";
import { openScheduleWithFallback } from "../schedules/engine";
import type { ScheduleDefinitionV2 } from "../schedules/definition";
import { elementClass, elementViewCategory } from "../categories/element";
import { activeClassRegistry } from "../registry";
import { SCHEDULE_CATEGORY_CLASSES } from "../registry/builtin";
import type { ClassId, ObjectClass, Registry } from "../registry/types";
import { elementsOfKind } from "../store";
import type { BimElement, ModelState, Sheet, ViewElement } from "../types";
import { elementsDrawnInView } from "./element-in-crop";
import { sheetsByNumber } from "./set-order";
import { sheetViewIds } from "./sheets-showing";
import { planCutLeavesOut, planTagDrawn } from "./view-visibility";
import { openingMarksShown } from "./views";

export interface TagAuditOptions {
  /** Schedule view ids. Their rows are what should be tagged. */
  readonly scheduleIds?: readonly string[];
  /** Categories or class ids to audit directly (uses placed schedules of that category when present, else all live elements of that category). */
  readonly categories?: readonly string[];
  /** The set to read tags on: sheet ids. Absent: every sheet. */
  readonly sheetIds?: readonly string[];
}

/** Where a mark prints: the sheet, the plan placed on it, and the tag. */
export interface TagAuditPlacement {
  readonly sheetId: string;
  readonly sheetNumber: string;
  readonly viewId: string;
  /** The placed tag; null where the plan prints the door's or window's own mark, with no tag. */
  readonly tagId: string | null;
}

export interface TagAuditRow {
  readonly elementId: string;
  /** The element's mark; null when it has none. */
  readonly mark: string | null;
  /** The schedule it is a row of. */
  readonly scheduleId: string;
  /** Every placed plan that prints its mark, by a tag or by its own mark. Empty: not found on a placed plan. */
  readonly placements: readonly TagAuditPlacement[];
}

export interface TagAuditSchedule {
  readonly scheduleId: string;
  readonly name: string;
  /** Numbers of the sheets the schedule is placed on. Empty: the schedule does not print. */
  readonly placedOn: readonly string[];
  readonly rows: number;
  /** False when a row stands for several elements (a type schedule): marks repeat there on purpose, so no duplicates are reported. */
  readonly instanceRows: boolean;
}

export interface TaggedNotScheduled {
  readonly elementId: string;
  readonly mark: string | null;
  readonly placements: readonly TagAuditPlacement[];
}

export interface DuplicateMark {
  readonly scheduleId: string;
  readonly mark: string;
  readonly elementIds: readonly string[];
}

export interface TagAuditResult {
  readonly schedules: readonly TagAuditSchedule[];
  readonly rows: readonly TagAuditRow[];
  /** Rows whose mark prints on no placed plan, by a tag or by the plan's own mark. */
  readonly scheduledNotTagged: readonly string[];
  /** Rows whose mark prints only where a plan prints a door's or window's own mark: no placed tag labels them. */
  readonly markedByPlanOnly: readonly string[];
  /** Printed marks (tags, or a plan's own door and window marks) on elements of the schedule's kind (its source, before its filters) that are no row of it. */
  readonly taggedNotScheduled: readonly TaggedNotScheduled[];
  /** One mark on more than one row of the same instance schedule. */
  readonly duplicateMarks: readonly DuplicateMark[];
  /** Rows whose element has no mark. A tag on one prints "?". */
  readonly noMark: readonly string[];
  readonly counts: {
    readonly rows: number;
    /** Rows with a placed tag that prints. Rows = tagged + markedByPlanOnly + scheduledNotTagged. */
    readonly tagged: number;
    readonly scheduledNotTagged: number;
    readonly markedByPlanOnly: number;
    readonly taggedNotScheduled: number;
    readonly duplicateMarks: number;
    readonly noMark: number;
  };
}

const PLAN_TYPES: ReadonlySet<string> = new Set(["floor_plan", "ceiling_plan"]);

function storedDefinition(view: ViewElement): ScheduleDefinitionV2 | null {
  const props = view.props;
  if (props?.scheduleV2) return props.scheduleV2.presentation.kind === "form" ? null : props.scheduleV2;
  if (props?.schedule) return scheduleV1ToV2(props.schedule);
  return null;
}

function rowElements(model: ModelState, def: ScheduleDefinitionV2, viewId: string): readonly (readonly string[])[] {
  const rows = openScheduleWithFallback(model, def, { viewId, revision: model.revision }).rows();
  return rows.rowElementIds ?? rows.elementIds.map((id) => [id]);
}

const normalizeCategoryName = (text: string): string => text.trim().toLowerCase().replace(/[\s-]+/g, "_");

function singularForms(norm: string): readonly string[] {
  const forms = [norm];
  if (norm.endsWith("ies") && norm.length > 3) forms.push(`${norm.slice(0, -3)}y`);
  if (norm.endsWith("es") && norm.length > 2) forms.push(norm.slice(0, -2));
  if (norm.endsWith("s") && norm.length > 1) forms.push(norm.slice(0, -1));
  return forms;
}

function resolveAuditCategory(raw: string, registry: Registry): ObjectClass {
  const trimmed = raw.trim();
  if (!trimmed) throw new Error("Category must be a non-empty class id or category name.");
  const classes = registry.listClasses({ includeAbstract: true });
  const exactId = registry.getClass(trimmed);
  if (exactId) return exactId;
  const lower = trimmed.toLowerCase();
  const byLowerId = classes.find((c) => c.id.toLowerCase() === lower);
  if (byLowerId) return byLowerId;

  const norm = normalizeCategoryName(trimmed);
  const forms = singularForms(norm);
  const v1Map = SCHEDULE_CATEGORY_CLASSES as Readonly<Record<string, ClassId | undefined>>;
  for (const f of forms) {
    const mapped = v1Map[f];
    if (mapped) {
      const cls = registry.getClass(mapped);
      if (cls) return cls;
    }
  }

  const matchesLabel = (c: ObjectClass): boolean => {
    const labelForms = singularForms(normalizeCategoryName(c.label));
    return forms.some((f) => labelForms.includes(f));
  };
  const matchesSuffix = (c: ObjectClass): boolean => {
    const suffix = normalizeCategoryName(c.id.split(".").pop() ?? c.id);
    return forms.some((f) => f === suffix);
  };

  const labelHits = classes.filter(matchesLabel);
  if (labelHits.length === 1 && labelHits[0]) return labelHits[0];
  const suffixHits = classes.filter(matchesSuffix);
  if (suffixHits.length === 1 && suffixHits[0]) return suffixHits[0];
  if (suffixHits.length > 1) {
    const narrowed = suffixHits.filter(matchesLabel);
    if (narrowed.length === 1 && narrowed[0]) return narrowed[0];
    throw new Error(`Category ${JSON.stringify(raw)} matches more than one class (${suffixHits.map((c) => c.id).join(", ")}). Pass the exact class id.`);
  }
  if (labelHits.length > 1) {
    throw new Error(`Category ${JSON.stringify(raw)} matches more than one class (${labelHits.map((c) => c.id).join(", ")}). Pass the exact class id.`);
  }

  const tokens = norm.split("_").filter((t) => t.length >= 2);
  const close = classes
    .filter((c) => {
      const id = c.id.toLowerCase();
      const label = normalizeCategoryName(c.label);
      return id.includes(norm) || label.includes(norm) || tokens.some((t) => id.includes(t) || label.includes(t));
    })
    .map((c) => c.id)
    .slice(0, 5);
  const hint = close.length > 0 ? ` Did you mean ${close.join(", ")}?` : "";
  throw new Error(`Unknown category ${JSON.stringify(raw)}.${hint}`);
}

function syntheticCategorySchedule(cls: ObjectClass): ScheduleDefinitionV2 {
  return {
    name: cls.label,
    source: { kind: "classes", classes: [cls.id], includeSubclasses: true },
    columns: [{ id: "mark", kind: "field", path: "mark" }],
    filters: [],
    sort: [],
    groups: [],
    grandTotals: false,
    itemize: true,
    presentation: { kind: "list" },
    display: { textSizeMm: 2.5, emptyText: "NONE" },
  };
}

function scheduleCoversAny(def: ScheduleDefinitionV2, targetClasses: ReadonlySet<ClassId>, registry: Registry): boolean {
  if (def.source.kind !== "classes") return false;
  const includeSub = def.source.includeSubclasses !== false;
  for (const id of def.source.classes) {
    if (targetClasses.has(id)) return true;
    if (includeSub) {
      for (const sub of registry.descendants(id)) {
        if (targetClasses.has(sub)) return true;
      }
    }
  }
  return false;
}

function markOf(model: ModelState, id: string): string | null {
  const el = model.elements[id] as (BimElement & { readonly mark?: unknown }) | undefined;
  const stored = el && typeof el.mark === "string" ? el.mark.trim() : "";
  if (stored) return stored;
  let read = "";
  try {
    read = fieldText(model.elements, id, "mark").trim();
  } catch {
    read = "";
  }
  return read && read !== "?" ? read : null;
}

/**
 * Every mark that prints on a placed floor or ceiling plan, by the element it labels: placed tags, and the own marks
 * a plan prints for the doors and windows among `marked` that no tag labels there.
 */
export function printedPlanMarks(model: ModelState, marked: ReadonlySet<string>, sheetIds?: readonly string[]): ReadonlyMap<string, readonly TagAuditPlacement[]> {
  const out = new Map<string, TagAuditPlacement[]>();
  const index = documentIndex(model);
  const viewports = new Map<string, Viewport[]>();
  for (const vp of elementsOfKind(model.elements, "viewport")) {
    if (vp.deleted) continue;
    const list = viewports.get(String(vp.sheetId));
    if (list) list.push(vp);
    else viewports.set(String(vp.sheetId), [vp]);
  }
  const viewIdsBySheet = new Map<string, readonly string[]>([...viewports].map(([k, v]) => [k, v.map((x) => String(x.viewId))]));
  const only = sheetIds ? new Set(sheetIds) : null;
  const sheets = sheetsByNumber((elementsOfKind(model.elements, "sheet") as readonly Sheet[]).filter((s) => !s.deleted && (!only || only.has(String(s.id)))));
  // One plan placed on several sheets prints the same marks on each; work them out once per view.
  const printsByView = new Map<string, ViewMarks>();
  for (const sheet of sheets) {
    for (const viewId of sheetViewIds(model, sheet, viewIdsBySheet)) {
      const raw = model.elements[viewId];
      if (raw?.kind !== "view" || raw.deleted || !PLAN_TYPES.has(raw.viewType)) continue;
      let printed = printsByView.get(viewId);
      if (!printed) {
        printed = marksInView(model, raw, index.itemsByOwner.get(viewId) ?? [], marked, viewports.get(String(sheet.id))?.find((vp) => String(vp.viewId) === viewId)?.scale);
        printsByView.set(viewId, printed);
      }
      const add = (hostId: string, tagId: string | null) => {
        const at: TagAuditPlacement = { sheetId: String(sheet.id), sheetNumber: sheet.number, viewId, tagId };
        const list = out.get(hostId);
        if (list) list.push(at);
        else out.set(hostId, [at]);
      };
      for (const item of printed.tags) add(String(item.tag?.elementId), String(item.id));
      for (const id of printed.ownMarks) add(id, null);
    }
  }
  return out;
}

interface ViewMarks {
  readonly tags: readonly DrawingItem[];
  readonly ownMarks: readonly string[];
}

const live = (model: ModelState, id: string): boolean => {
  const el = model.elements[id] as { deleted?: boolean } | undefined;
  return !!el && !el.deleted;
};

function marksInView(model: ModelState, raw: ViewElement, items: readonly DrawingItem[], marked: ReadonlySet<string>, scale: number | undefined): ViewMarks {
  const placed = items.filter((i) => i.shape === "tag" && !i.deleted && i.tag && live(model, i.tag.elementId));
  const view = resolveViewElement(model.elements, raw);
  // A plan prints an opening's own mark only where no tag in it labels the opening, whether or not that tag prints.
  const taggedHere = new Set(placed.map((t) => String(t.tag?.elementId)));
  const unlabelled = openingMarksShown(view) ? [...marked].filter((id) => !taggedHere.has(id) && !view.props?.openingMarks?.[id]?.hidden && live(model, id)) : [];
  const hosts = new Set([...taggedHere, ...unlabelled]);
  if (hosts.size === 0) return { tags: [], ownMarks: [] };
  const drawn = new Set(elementsDrawnInView(model, view, hosts).map((e) => String(e.id)));
  const aboveCut = planCutLeavesOut(model, view);
  const prints = placed.length > 0 ? placedTagsAt(model, view, scale ?? view.props?.scale ?? 48) : () => false;
  // A rating-only tag suppresses the automatic label just like any other tag, but supplies no mark itself.
  const tags = placed.filter((t) => t.tag && prints(t) && planTagDrawn(model.elements[t.tag.elementId], drawn, aboveCut) && tagPrintsMark(model, t.tag));
  const ownMarks = unlabelled.filter((id) => {
    if (!drawn.has(id)) return false;
    const el = model.elements[id] as BimElement;
    const isOpening = el.kind === "opening" || elementViewCategory(model.elements, el) === "doors_windows";
    return isOpening && markOf(model, id) !== null && !aboveCut?.(el);
  });
  return { tags, ownMarks };
}

/**
 * Audit the tags of one or more schedules or categories across the set (every sheet, or `sheetIds`). Every count lists
 * the element ids behind it. A row with no placement is "not found on a placed plan", not missing from the model.
 */
export function tagAudit(model: ModelState, opts: TagAuditOptions): TagAuditResult {
  const hasSchedules = (opts.scheduleIds?.length ?? 0) > 0;
  const hasCategories = (opts.categories?.length ?? 0) > 0;
  if (!hasSchedules && !hasCategories) throw new Error("tagAudit needs scheduleIds or categories.");
  if (hasSchedules && hasCategories) throw new Error("tagAudit takes scheduleIds or categories, not both.");

  const viewportSheets = new Map<string, string[]>();
  const sheetNumber = new Map<string, string>();
  for (const s of elementsOfKind(model.elements, "sheet") as readonly Sheet[]) if (!s.deleted) sheetNumber.set(String(s.id), s.number);
  for (const vp of elementsOfKind(model.elements, "viewport")) {
    if (vp.deleted) continue;
    const n = sheetNumber.get(String(vp.sheetId));
    if (n === undefined) continue;
    const list = viewportSheets.get(String(vp.viewId));
    if (list) list.push(n);
    else viewportSheets.set(String(vp.viewId), [n]);
  }
  for (const s of elementsOfKind(model.elements, "sheet") as readonly Sheet[]) {
    if (s.deleted) continue;
    for (const v of s.viewIds ?? []) {
      const list = viewportSheets.get(String(v)) ?? [];
      if (!list.includes(s.number)) list.push(s.number);
      viewportSheets.set(String(v), list);
    }
  }

  const schedules: TagAuditSchedule[] = [];
  const listedRows: { readonly elementId: string; readonly mark: string | null; readonly scheduleId: string }[] = [];
  const scheduled = new Set<string>();
  const kindOf = new Set<string>();
  const duplicateMarks: DuplicateMark[] = [];

  const recordSource = (scheduleId: string, name: string, placedOn: readonly string[], listed: readonly (readonly string[])[], instanceRows: boolean) => {
    // An element can appear on several schedules. Only the check for a missing schedule uses the union.
    const inSchedule = new Set<string>();
    const byMark = new Map<string, string[]>();
    for (const ids of listed) {
      for (const id of ids) {
        if (inSchedule.has(id)) continue;
        inSchedule.add(id);
        scheduled.add(id);
        const mark = markOf(model, id);
        listedRows.push({ elementId: id, mark, scheduleId });
        if (instanceRows && mark) {
          const el = model.elements[id];
          const category = el && (elementClass(model.elements, el) ?? elementViewCategory(model.elements, el) ?? el.kind);
          const key = JSON.stringify([category, mark.toUpperCase()]);
          const list = byMark.get(key);
          if (list) list.push(id);
          else byMark.set(key, [id]);
        }
      }
    }
    for (const ids of byMark.values()) if (ids.length > 1) duplicateMarks.push({ scheduleId, mark: markOf(model, ids[0] as string) ?? "", elementIds: ids });
    schedules.push({ scheduleId, name, placedOn, rows: listed.length, instanceRows });
  };

  if (hasSchedules) {
    for (const scheduleId of [...new Set(opts.scheduleIds)]) {
      const view = model.elements[scheduleId];
      if (view?.kind !== "view" || view.viewType !== "schedule" || view.deleted) throw new Error(`${scheduleId} is not a schedule view.`);
      const def = storedDefinition(view);
      if (!def) throw new Error(`${view.name} is a form schedule or has no definition: it lists no elements to tag.`);
      const listed = rowElements(model, def, view.id);
      for (const ids of rowElements(model, { ...def, filters: [] }, view.id)) for (const id of ids) kindOf.add(id);
      const instanceRows = def.itemize && listed.every((ids) => ids.length <= 1);
      recordSource(view.id, view.name, [...new Set(viewportSheets.get(view.id) ?? [])].sort(), listed, instanceRows);
    }
  } else {
    const registry = activeClassRegistry();
    const resolved: ObjectClass[] = [];
    const seenClass = new Set<ClassId>();
    for (const raw of opts.categories ?? []) {
      const cls = resolveAuditCategory(raw, registry);
      if (seenClass.has(cls.id)) continue;
      seenClass.add(cls.id);
      resolved.push(cls);
    }
    const placedViews = (elementsOfKind(model.elements, "view") as readonly ViewElement[])
      .filter((v) => !v.deleted && v.viewType === "schedule" && (viewportSheets.get(v.id)?.length ?? 0) > 0)
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const placedTargets = new Map<string, { readonly view: ViewElement; readonly def: ScheduleDefinitionV2; readonly allowed: Set<string> }>();
    const directCategories: { readonly cls: ObjectClass; readonly ids: readonly string[] }[] = [];

    for (const cls of resolved) {
      const targetClasses = new Set(registry.descendants(cls.id));
      const synthetic = syntheticCategorySchedule(cls);
      const categoryIds: string[] = [];
      const seenId = new Set<string>();
      for (const ids of rowElements(model, synthetic, `category:${cls.id}`)) {
        for (const id of ids) {
          kindOf.add(id);
          if (!seenId.has(id)) {
            seenId.add(id);
            categoryIds.push(id);
          }
        }
      }
      const matched: { readonly view: ViewElement; readonly def: ScheduleDefinitionV2 }[] = [];
      for (const view of placedViews) {
        const def = storedDefinition(view);
        if (def && scheduleCoversAny(def, targetClasses, registry)) matched.push({ view, def });
      }
      if (matched.length > 0) {
        for (const { view, def } of matched) {
          let entry = placedTargets.get(view.id);
          if (!entry) {
            entry = { view, def, allowed: new Set<string>() };
            placedTargets.set(view.id, entry);
          }
          for (const id of categoryIds) entry.allowed.add(id);
        }
      } else {
        directCategories.push({ cls, ids: categoryIds });
      }
    }

    for (const { view, def, allowed } of placedTargets.values()) {
      const listed = rowElements(model, def, view.id)
        .map((ids) => ids.filter((id) => allowed.has(id)))
        .filter((ids) => ids.length > 0);
      const instanceRows = def.itemize && listed.every((ids) => ids.length <= 1);
      recordSource(view.id, view.name, [...new Set(viewportSheets.get(view.id) ?? [])].sort(), listed, instanceRows);
    }
    for (const { cls, ids } of directCategories) {
      recordSource(cls.id, cls.label, [], ids.map((id) => [id]), true);
    }
  }

  const printed = printedPlanMarks(model, new Set([...kindOf, ...scheduled]), opts.sheetIds);
  const rows: TagAuditRow[] = listedRows.map((r) => ({ ...r, placements: printed.get(r.elementId) ?? [] }));
  const taggedNotScheduled: TaggedNotScheduled[] = [];
  for (const [hostId, placements] of printed) {
    if (scheduled.has(hostId) || !kindOf.has(hostId)) continue;
    taggedNotScheduled.push({ elementId: hostId, mark: markOf(model, hostId), placements });
  }
  taggedNotScheduled.sort((a, b) => (a.elementId < b.elementId ? -1 : a.elementId > b.elementId ? 1 : 0));
  const scheduledNotTagged = rows.filter((r) => r.placements.length === 0).map((r) => r.elementId);
  const markedByPlanOnly = rows.filter((r) => r.placements.length > 0 && r.placements.every((p) => p.tagId === null)).map((r) => r.elementId);
  const noMark = rows.filter((r) => r.mark === null).map((r) => r.elementId);
  return {
    schedules,
    rows,
    scheduledNotTagged,
    markedByPlanOnly,
    taggedNotScheduled,
    duplicateMarks,
    noMark,
    counts: {
      rows: rows.length,
      tagged: rows.length - scheduledNotTagged.length - markedByPlanOnly.length,
      scheduledNotTagged: scheduledNotTagged.length,
      markedByPlanOnly: markedByPlanOnly.length,
      taggedNotScheduled: taggedNotScheduled.length,
      duplicateMarks: duplicateMarks.length,
      noMark: noMark.length,
    },
  };
}
