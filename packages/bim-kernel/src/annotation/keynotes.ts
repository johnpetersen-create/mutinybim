import { drawingCaps } from "./drawing-caps";
import { hiddenById } from "../categories/element";
import { categoryLook } from "../categories/resolve";
import { activeCategoryRegistry, draftingCategoryId, type CategoryRegistry } from "../categories/registry";
import { annotationWindow, inAnnotationWindow, type AnnotationWindow } from "../drawing/annotation-window";
import { elementsDrawnInView } from "../drawing/element-in-crop";
import { coveredInSection, tagHostInside } from "../drawing/section-covered";
import { resolveViewElement, type DrawingItem } from "../documents";
import { activePackSet } from "../packs/scope";
import type { PackSet } from "../packs/set";
import { documentIndex, viewContentItems } from "../commands/views";
import { effectiveCrop } from "../crop";
import { readonlyElementValues, isLiveElement, recordsOfKinds } from "../store";
import { asRevision, DEFAULT_SETTINGS, type BimElement, type ElementId, type ModelState, type Sheet, type ViewElement } from "../types";
import { tagHasLeader, tagLeaderTarget, tagPrintsField, type TagSpec } from "./annotations";
import { categoryOf } from "./detailing";
import type { RenderedBlock } from "../blocks/types";
import type { KeynoteBadgeShape, SheetTableGraphics } from "../drawing/table-graphics";

/**
 * Keynotes (round 15, SH15): a short key on a drawing ("3") standing for a
 * longer note ("Provide fire damper at rated wall"), listed once per sheet.
 * One concept for every trade: any element carries its keynote as its own
 * value (`keynote`), a tag with the `keynote` field prints the key, and a
 * sheet's keynote list (a field block table of kind `keynotes`) lists only
 * the keys that appear on the views placed on it, with the words from the
 * keynote table it was given (a library `keynote_table` row, copied). Trade
 * keynote lists are library rows from add-ons or the firm, never kernel code.
 */

export const KEYNOTE_FIELD = "keynote";

export interface KeynoteRow {
  readonly key: string;
  readonly text: string;
  readonly group?: string;
}

/** A keynote table as a sheet's keynote list keeps it: the library row's id, revision and rows, copied when placed. */
export interface KeynoteTableSnapshot {
  readonly id: string;
  readonly revision: number;
  readonly name: string;
  readonly keynotes: readonly KeynoteRow[];
}

export interface KeynotesTableSpec {
  readonly kind: "keynotes";
  /** The sheet whose placed views the list reads. */
  readonly sheetId: ElementId;
  readonly table: KeynoteTableSnapshot;
  /** Default to all visible keys, including unresolved ones. A list can instead use its own visible or complete dictionary. */
  readonly keyScope?: "visible" | "visible_defined" | "all_defined";
  /** Keynote callout badge shape drawn beside each description (default `"box"`). */
  readonly keyBadge?: KeynoteBadgeShape;
  /** Print group sub-header banners from `KeynoteRow.group` (default `true`). */
  readonly showGroups?: boolean;
  /** Print `KEY | DESCRIPTION` column headers under the title (default `true`). */
  readonly showColumnHeaders?: boolean;
  /** Optional shared sheet table graphics overrides. */
  readonly graphics?: SheetTableGraphics;
}

/** The keynote an element carries ("3"), or null. */
export function keynoteOf(el: BimElement): string | null {
  const values = "values" in el ? (el.values as Readonly<Record<string, unknown>> | undefined) : undefined;
  const v = values?.[KEYNOTE_FIELD];
  if (typeof v === "string" && v.trim()) return v.trim();
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  return null;
}

/** Per model revision (the elements record): the elements that carry a keynote, found once and shared by every sheet's list. */
const carrierCache = new WeakMap<object, ReadonlySet<string>>();

function keynoteCarriers(elements: ModelState["elements"]): ReadonlySet<string> {
  const hit = carrierCache.get(elements);
  if (hit) return hit;
  const found = new Set<string>();
  for (const el of readonlyElementValues(elements)) if (isLiveElement(el) && keynoteOf(el) !== null) found.add(el.id);
  carrierCache.set(elements, found);
  return found;
}

/** Natural order: 2 before 10, M-3 before M-12. */
export function compareKeynoteKeys(a: string, b: string): number {
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });
}

/** Carrier visibility is per placed view, even when another view keeps a duplicate key on the sheet. */
function visibleCarriers(model: ModelState, view: ViewElement, ids: ReadonlySet<string>): BimElement[] {
  return elementsDrawnInView(model, view, ids);
}

/** A dedicated keynote marker follows the list. Styled and multi-field labels are independent. */
export function isDedicatedKeynoteTag(tag: TagSpec): boolean {
  return !tag.styleId && tag.template === "fields" && tag.fields?.length === 1 && tag.fields[0] === KEYNOTE_FIELD;
}

/** Independent labels retain their own visibility, including missing-host warnings. */
export function keynoteTagFilter(model: ModelState, view: ViewElement): (tag: TagSpec) => boolean {
  let visible: Set<string> | undefined;
  return tag => {
    if (!isDedicatedKeynoteTag(tag)) return true;
    if (!visible) visible = new Set(visibleCarriers(model, view, keynoteCarriers(model.elements)).map(el => el.id));
    return visible.has(tag.elementId);
  };
}

/**
 * Whether a view prints a tag placed in it: the one rule for the drawing, the plan report and the keynote list. The
 * tag's own visibility and category, the "Placed tags" switch, the annotation crop, and a keynote tag's element all have a say. A
 * plan also leaves off some tags with what they are on (`planTagDrawn`).
 */
export function placedTagFilter(model: ModelState, view: ViewElement, window: AnnotationWindow): (item: DrawingItem) => boolean {
  const keynoteShows = keynoteTagFilter(model, view);
  const placedTagsShow = categoryLook(view, "explicit_tags").visible;
  const cropped = view.props?.cropView !== false && view.props?.annotationCrop === true;
  return (item) => {
    if (hiddenById(view.props, item.id)) return false;
    const at = item.points[0];
    if (!at || (cropped && !inAnnotationWindow(window, at))) return false;
    if (!categoryLook(view, draftingCategoryId(categoryOf(item))).visible) return false;
    if (!item.tag) return true;
    if (!keynoteShows(item.tag)) return false;
    // Room and space name tags count as room labels. The switch controls every other placed tag.
    const host = placedTagsShow ? undefined : model.elements[item.tag.elementId];
    return placedTagsShow || host?.kind === "space" || host?.kind === "room";
  };
}

/** The filter for a view drawn at `scale`, on its own crop. */
export function placedTagsAt(model: ModelState, view: ViewElement, scale: number): (item: DrawingItem) => boolean {
  return placedTagFilter(model, view, annotationWindow(view, effectiveCrop(model, view, viewContentItems(model, view)), scale));
}

/** The tags a section or elevation prints without the leader they ask for, because it shows nothing of their element for one to end on. */
export function tagsWithoutLeaderEnd(model: ModelState, stored: ViewElement): DrawingItem[] {
  if (stored.viewType !== "section" && stored.viewType !== "elevation") return [];
  const tags = (documentIndex(model).itemsByOwner.get(stored.id) ?? []).filter((item) => item.shape === "tag" && !item.deleted && item.tag && tagHasLeader(model, item.tag));
  if (tags.length === 0) return [];
  const view = resolveViewElement(model.elements, stored);
  const prints = placedTagsAt(model, view, view.props?.scale ?? 48);
  return tags.filter((item) => {
    const el = item.tag && model.elements[item.tag.elementId];
    if (!item.tag || !isLiveElement(el) || !prints(item)) return false;
    return !(tagHostInside(model, view, el) ?? tagLeaderTarget(model, view, item.tag, item.points[0]));
  });
}

/** The elements whose keynote a tag prints in a section or elevation drawn at `scale`. */
function taggedWithKeynote(model: ModelState, view: ViewElement, scale: number): ReadonlySet<string> {
  const tags = (documentIndex(model).itemsByOwner.get(view.id) ?? []).filter((item) => item.shape === "tag" && item.tag && tagPrintsField(model, item.tag, KEYNOTE_FIELD));
  if (tags.length === 0) return new Set();
  const prints = placedTagsAt(model, view, scale);
  return new Set(tags.filter(prints).flatMap((item) => (item.tag ? [item.tag.elementId] : [])));
}

/** Per model revision: each sheet's keys, so its other lists, its text and its proof don't work them out again. */
const sheetKeys = new WeakMap<object, Map<string, SheetKeys>>();
interface SheetKeys {
  readonly packs: PackSet;
  readonly categories: CategoryRegistry;
  readonly connections: ModelState["connections"] | undefined;
  readonly keys: readonly string[];
}

/**
 * The keys that appear on a sheet: carried by elements its placed plans and
 * sections show (level, crop and per-view visibility). One per key, in natural
 * order.
 *
 * A section or elevation leaves off an element wholly behind others, unless a
 * tag there prints its key: the tag stays, so the list has to explain it. Only
 * a key nothing else on the sheet shows is worked out this way.
 */
export function sheetKeynoteKeys(model: Pick<ModelState, "elements"> & Partial<ModelState>, sheet: Sheet): string[] {
  const packs = activePackSet();
  const categories = activeCategoryRegistry();
  let bySheet = sheetKeys.get(model.elements);
  if (!bySheet) sheetKeys.set(model.elements, (bySheet = new Map<string, SheetKeys>()));
  const hit = bySheet.get(sheet.id);
  if (hit && hit.packs === packs && hit.categories === categories && hit.connections === model.connections) return [...hit.keys];
  const keys = keysShownOn(model, sheet);
  bySheet.set(sheet.id, { packs, categories, connections: model.connections, keys });
  return [...keys];
}

function keysShownOn(model: Pick<ModelState, "elements"> & Partial<ModelState>, sheet: Sheet): string[] {
  const keys = new Set<string>();
  const carriers = keynoteCarriers(model.elements);
  if (!carriers.size) return [];
  const state: ModelState = { modelId: "", revision: asRevision(0), connections: [], settings: DEFAULT_SETTINGS, ...model };
  const maybeCovered: { readonly view: ViewElement; readonly els: readonly BimElement[]; readonly scale: number }[] = [];
  const show = (el: BimElement) => {
    const key = keynoteOf(el);
    if (key) keys.add(key);
  };
  for (const vp of documentIndex(state).viewportsBySheet.get(sheet.id) ?? []) {
    const raw = state.elements[vp.viewId];
    if (raw?.kind !== "view" || raw.deleted) continue;
    if (!["floor_plan", "ceiling_plan", "section", "elevation"].includes(raw.viewType)) continue;
    const view = resolveViewElement(state.elements, raw);
    const els = visibleCarriers(state, view, carriers);
    if (view.viewType === "floor_plan" || view.viewType === "ceiling_plan") {
      els.forEach(show);
      continue;
    }
    const tagged = taggedWithKeynote(state, view, vp.scale);
    els.filter((el) => tagged.has(el.id)).forEach(show);
    maybeCovered.push({ view, els, scale: vp.scale });
  }
  const open = (el: BimElement) => !keys.has(keynoteOf(el) ?? "");
  for (const { view, els, scale } of maybeCovered) {
    const rest = els.filter(open);
    const covered = coveredInSection(state, view, rest, scale);
    for (const el of rest) if (open(el) && !covered(el)) show(el);
  }
  return [...keys].sort(compareKeynoteKeys);
}

/** Filter only this list. Other lists and tags on the same sheet keep their own scope. */
export function keynoteListRows(model: Pick<ModelState, "elements">, sheet: Sheet, spec: KeynotesTableSpec) {
  const byKey = new Map(spec.table.keynotes.map(row => [row.key, row]));
  if (spec.keyScope === "all_defined") return { keys: [...byKey.keys()], byKey };
  const visible = sheetKeynoteKeys(model, sheet);
  const keys = spec.keyScope === "visible_defined" ? visible.filter(key => byKey.has(key)) : visible;
  return { keys, byKey };
}

/** The sheet's keynote list as a block's text: "KEY  words" per line, grouped as the table groups them; a key the table lacks says so. */
export function renderKeynotesTable(model: Pick<ModelState, "elements">, spec: KeynotesTableSpec): RenderedBlock {
  const sheet = model.elements[spec.sheetId];
  if (sheet?.kind !== "sheet" || sheet.deleted) return { text: "This keynote list's sheet no longer exists", unresolved: ["sheet"], dependsOn: [] };
  const { keys, byKey } = keynoteListRows(model, sheet, spec);
  const missing = keys.filter((k) => !byKey.has(k));
  const lines: string[] = [];
  let group: string | undefined;
  for (const key of keys) {
    const row = byKey.get(key);
    if (row?.group && row.group !== group) {
      group = row.group;
      lines.push(drawingCaps(row.group));
    }
    lines.push(`${key}  ${row ? row.text : `(not in ${spec.table.name})`}`);
  }
  const dependsOn = [spec.sheetId, ...recordsOfKinds(model.elements, ["viewport"]).flatMap((vp) => (vp.kind === "viewport" && isLiveElement(vp) && vp.sheetId === spec.sheetId ? [vp.id, vp.viewId] : []))];
  return { text: lines.length > 0 ? lines.join("\n") : "No keynotes on this sheet yet", unresolved: missing, dependsOn };
}
