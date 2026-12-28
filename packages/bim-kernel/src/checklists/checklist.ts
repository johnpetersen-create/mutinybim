// SPDX-License-Identifier: Apache-2.0
import { shownOnSheets, type ShownOnSheet } from "../drawing/sheets-showing";
import { fieldProviderRegistry } from "../fields/providers";
import { familyOf, levelOf, markOf, roomOf, roomText, typeNameOf } from "../fields/providers/spatial";
import { buildClassIndex } from "../registry/recognition";
import type { Registry } from "../registry/types";
import { elementOrder, elementsOfKind } from "../store";
import type { BimElement, Level } from "../types";

/**
 * Checklists read from the model (#2286): a template names what to look at
 * (element classes, optionally families and levels) and the checks to make
 * in plain words; the read expands it to one row per matching element per
 * check, each with the element's tag, level, room and the sheet that locates
 * it. Nothing is stored: the same template read again after an edit gives
 * the rows of the model as it is then.
 *
 * The shared checklist primitive. Inspection and quality checklists use it
 * as is; other checklists (commissioning, #2287) can build on the same
 * template and expansion. Templates are data a person or a pack supplies;
 * none ships with words copied from a standard.
 */

type Elements = Readonly<Record<string, BimElement>>;

/** What a checklist looks at. Classes are required; families and levels: omitted means no limit, an empty list takes nothing. */
export interface ChecklistFilter {
  /** One or more registered class IDs. Each includes all its subclasses. */
  readonly classes: readonly string[];
  /** Family names, case-insensitive (parts and runs have one). */
  readonly families?: readonly string[];
  /** Levels by name (case-insensitive) or id. An element on no level is reported, never quietly dropped. */
  readonly levels?: readonly string[];
}

/** A checklist template: its name, what it looks at, and the checks in plain words. */
export interface ChecklistTemplate {
  readonly name: string;
  readonly filter: ChecklistFilter;
  /** The checks, in order: "Sleeve sealed", "Access door within reach". At least one, all different. */
  readonly items: readonly string[];
}

export const CHECKLIST_NAME_MAX = 120;
export const CHECKLIST_ITEMS_MAX = 10;
export const CHECKLIST_ITEM_MAX = 60;
/** At most this many classes, families or levels in a filter (a schedule filter's own limit). */
export const CHECKLIST_FILTER_LIST_MAX = 100;
export const CHECKLIST_TEMPLATE_KEYS = Object.freeze(["name", "filter", "items"] as const satisfies readonly (keyof ChecklistTemplate)[]);
export const CHECKLIST_FILTER_KEYS = Object.freeze(["classes", "families", "levels"] as const satisfies readonly (keyof ChecklistFilter)[]);

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const quoted = (xs: readonly string[]) => xs.map((x) => `"${x}"`).join(", ");

function wordsProblem(name: string, v: unknown, required: boolean): string | null {
  if (v === undefined) return required ? `give filter.${name} as a list` : null;
  if (!Array.isArray(v) || Array.from<unknown>(v).some((x) => typeof x !== "string")) return `filter.${name} must be a list of words`;
  if (v.some((x: string) => x.trim() === "")) return `filter.${name} can't hold a blank entry`;
  if (v.length > CHECKLIST_FILTER_LIST_MAX) return `filter.${name} can hold at most ${CHECKLIST_FILTER_LIST_MAX} entries`;
  return null;
}

/**
 * The levels the filter names, by id or name (case-insensitive), in the
 * filter's order. Returns the reason when one names no level or a name is
 * shared by two levels.
 */
export function checklistLevels(elements: Elements, names: readonly string[]): readonly Level[] | string {
  const levels = elementsOfKind(elements, "level");
  const out: Level[] = [];
  for (const raw of names) {
    const want = raw.trim();
    const byId = elements[want];
    if (byId?.kind === "level") {
      if (!out.includes(byId)) out.push(byId);
      continue;
    }
    const named = levels.filter((l) => l.name.trim().toLowerCase() === want.toLowerCase());
    if (named.length > 1) return `two levels are named "${want}"; give its id (${named.map((l) => l.id).join(" or ")})`;
    const level = named[0];
    if (!level) return `"${want}" isn't a level here; the levels are ${quoted(levels.map((l) => l.name)) || "none"}`;
    if (!out.includes(level)) out.push(level);
  }
  return out;
}

/** Reject misspelled template options before reading a model or starting an edit. */
export function checklistKeysProblem(template: object): string | null {
  const unknown = Object.keys(template).filter((k) => !(CHECKLIST_TEMPLATE_KEYS as readonly string[]).includes(k));
  return unknown.length ? `${unknown.join(", ")} isn't part of a checklist; use ${CHECKLIST_TEMPLATE_KEYS.join(", ")}` : null;
}

/** Check a template against the model's classes and levels. Returns the reason it is refused, or null. */
export function checklistTemplateProblem(template: unknown, elements: Elements, registry: Pick<Registry, "getClass" | "listClasses"> = fieldProviderRegistry()): string | null {
  if (!isObject(template)) return "give the checklist as { name, filter, items }";
  const keysProblem = checklistKeysProblem(template);
  if (keysProblem) return keysProblem;
  const { name, filter, items } = template;
  if (typeof name !== "string" || name.trim() === "") return "give the checklist a name";
  if (name.trim().length > CHECKLIST_NAME_MAX) return `a checklist name is at most ${CHECKLIST_NAME_MAX} characters`;
  if (!Array.isArray(items) || Array.from<unknown>(items).some((x) => typeof x !== "string")) return "items must be a list of checks in words";
  if (items.length === 0) return "give at least one check in items";
  if (items.length > CHECKLIST_ITEMS_MAX) return `at most ${CHECKLIST_ITEMS_MAX} checks in one checklist`;
  const seen = new Set<string>();
  for (const raw of items as string[]) {
    const item = raw.trim();
    if (item === "") return "a check can't be blank";
    if (/[{}"]/.test(item)) return `"${item}": a check can't hold braces or double quotes`;
    if (item.length > CHECKLIST_ITEM_MAX) return `"${item.slice(0, 24)}…" is too long; a check is at most ${CHECKLIST_ITEM_MAX} characters`;
    const key = item.toLowerCase();
    if (seen.has(key)) return `"${item}" is listed twice`;
    seen.add(key);
  }
  if (!isObject(filter)) return "give filter as { classes, families?, levels? }";
  const extra = Object.keys(filter).filter((k) => !(CHECKLIST_FILTER_KEYS as readonly string[]).includes(k));
  if (extra.length) return `${extra.join(", ")} isn't a checklist filter; use ${CHECKLIST_FILTER_KEYS.join(", ")}`;
  const shape = wordsProblem("classes", filter.classes, true) ?? wordsProblem("families", filter.families, false) ?? wordsProblem("levels", filter.levels, false);
  if (shape) return shape;
  const classes = filter.classes as string[];
  if (classes.length === 0) return "give at least one class in filter.classes: a checklist must say what it looks at";
  const missing = classes.filter((c) => !registry.getClass(c.trim()));
  if (missing.length) {
    const tail = (c: string) => c.trim().toLowerCase().split(".").pop() ?? "";
    const near = registry.listClasses({ includeAbstract: true })
      // Use the active registry to suggest classes by ID, label or IFC entity.
      .filter((c) => missing.some((m) => tail(m).length >= 3 && [c.id, c.label, c.ifc?.entity ?? ""].some((w) => w.toLowerCase().includes(tail(m)))))
      .slice(0, 4).map((c) => c.id);
    return `${quoted(missing)} isn't a class${near.length ? `; did you mean ${near.join(", ")}?` : ""}`;
  }
  if (filter.levels !== undefined) {
    const levels = checklistLevels(elements, filter.levels as string[]);
    if (typeof levels === "string") return levels;
  }
  return null;
}

/** One element the checklist covers. */
export interface ChecklistElement {
  readonly elementId: string;
  /** Its mark; null when it has none (the print says NO TAG). */
  readonly tag: string | null;
  /** The class it was taken under (its most specific one in the filter). */
  readonly classId: string;
  /** "Fire damper: 6\" round" for a part; null when it has no type. */
  readonly type: string | null;
  readonly level: { readonly id: string; readonly name: string } | null;
  /** The room it stands in, found by location; null when none holds it. */
  readonly room: { readonly id: string; readonly label: string } | null;
  /** The first sheet that locates it (`shownOnSheets`), or null. */
  readonly sheet: ShownOnSheet | null;
  readonly sheets: readonly ShownOnSheet[];
}

/** One check on one element. */
export interface ChecklistRow {
  readonly elementId: string;
  readonly tag: string | null;
  /** The check, as the template words it. */
  readonly item: string;
  /** 1 for the template's first check. */
  readonly itemNumber: number;
  readonly levelId: string | null;
  readonly level: string | null;
  readonly roomId: string | null;
  readonly room: string | null;
  readonly sheetId: string | null;
  readonly sheet: string | null;
}

export interface ChecklistProblem {
  readonly elementId: string;
  readonly message: string;
}

export interface Checklist {
  readonly name: string;
  readonly items: readonly string[];
  /** The elements covered, in print order: level, room, tag, model order. */
  readonly elements: readonly ChecklistElement[];
  /** One row per element per check, in print order then check order. */
  readonly rows: readonly ChecklistRow[];
  /** Plain sentences: what the checklist covers and what it lacks (no room, no tag, no locating sheet). */
  readonly summary: readonly string[];
  /** Elements the filter takes that it couldn't place: one on no level while the filter names levels. Never dropped quietly. */
  readonly problems: readonly ChecklistProblem[];
  /** Parts the filter takes that aren't placed yet: they get no rows. */
  readonly notPlaced: readonly string[];
}

const COLLATOR = new Intl.Collator("en", { numeric: true, sensitivity: "base" });

function typeLabel(elements: Elements, el: BimElement): string | null {
  const family = familyOf(elements, el);
  const type = typeNameOf(elements, el);
  return family && type ? `${family}: ${type}` : (family ?? type);
}

/**
 * Expand a template over the model: one row per element the filter takes per
 * check. Elements are the class index's (the same a live schedule of those
 * classes lists), so the print (`checklistScheduleDefinition`) shows the same
 * elements in the same order. Throws with the reason when the template is refused.
 */
export function checklist(elements: Elements, template: ChecklistTemplate, registry: Registry = fieldProviderRegistry()): Checklist {
  const refused = checklistTemplateProblem(template, elements, registry);
  if (refused) throw new Error(refused);
  const filter = template.filter;
  const classes = filter.classes.map((c) => c.trim());
  const families = filter.families ? new Set(filter.families.map((f) => f.trim().toLowerCase())) : null;
  const levels = filter.levels ? new Set((checklistLevels(elements, filter.levels) as readonly Level[]).map((l) => l.id)) : null;
  const index = buildClassIndex(registry, { elements });
  const under = new Map<string, string>();
  for (const c of classes) {
    for (const el of index.elementsOf(c, { includeSubclasses: true })) if (!under.has(el.id)) under.set(el.id, c);
  }
  const covered: ChecklistElement[] = [];
  const problems: ChecklistProblem[] = [];
  const notPlaced: string[] = [];
  for (const [id, filterClass] of under) {
    const el = elements[id];
    if (!el) continue;
    if (families && !families.has((familyOf(elements, el) ?? "").trim().toLowerCase())) continue;
    const level = levelOf(elements, el);
    if (el.kind === "part" && el.planned !== undefined) {
      if (!levels || !level || levels.has(level.id)) notPlaced.push(id);
      continue;
    }
    const tag = markOf(el);
    if (levels) {
      if (!level) {
        problems.push({ elementId: id, message: `${tag ?? id}: it is on no level, so the level filter can't take or leave it` });
        continue;
      }
      if (!levels.has(level.id)) continue;
    }
    const room = roomOf(elements, el);
    const own = index.classesOf(el.id);
    const classId = own.find((c) => classes.includes(c)) ?? own[0] ?? filterClass;
    const discipline = registry.getClass(classId)?.discipline;
    const sheets = shownOnSheets(elements, el, discipline && discipline !== "general" ? discipline : null);
    covered.push({
      elementId: id,
      tag,
      classId,
      type: typeLabel(elements, el),
      level: level ? { id: level.id, name: level.name } : null,
      room: room ? { id: room.id, label: roomText(room) ?? room.id } : null,
      sheet: sheets[0] ?? null,
      sheets,
    });
  }
  // Match the live schedule even when two untagged items occupy the same room.
  const slots = elementOrder(elements);
  const key = (e: ChecklistElement) => [e.level?.name ?? "", e.room?.label ?? "", e.tag ?? ""];
  covered.sort((a, b) => {
    const ka = key(a), kb = key(b);
    for (let i = 0; i < ka.length; i++) {
      const c = COLLATOR.compare(ka[i] as string, kb[i] as string);
      if (c !== 0) return c;
    }
    return (slots.get(a.elementId) ?? Number.MAX_SAFE_INTEGER) - (slots.get(b.elementId) ?? Number.MAX_SAFE_INTEGER);
  });
  const items = template.items.map((i) => i.trim());
  const rows: ChecklistRow[] = covered.flatMap((e) => items.map((item, i) => ({
    elementId: e.elementId,
    tag: e.tag,
    item,
    itemNumber: i + 1,
    levelId: e.level?.id ?? null,
    level: e.level?.name ?? null,
    roomId: e.room?.id ?? null,
    room: e.room?.label ?? null,
    sheetId: e.sheet?.sheetId ?? null,
    sheet: e.sheet?.number ?? null,
  })));
  const n = covered.length;
  const of = (count: number, one: string, many: string) => `${count} of ${n} element${n === 1 ? "" : "s"} ${count === 1 ? one : many}.`;
  const summary: string[] = [];
  if (n === 0) summary.push("No element matches the checklist's filter.");
  else {
    summary.push(`${n} element${n === 1 ? "" : "s"} × ${items.length} check${items.length === 1 ? "" : "s"} = ${rows.length} row${rows.length === 1 ? "" : "s"}.`);
    const noRoom = covered.filter((e) => !e.room).length;
    const noTag = covered.filter((e) => !e.tag).length;
    const noSheet = covered.filter((e) => !e.sheet).length;
    if (noTag) summary.push(of(noTag, "has no tag", "have no tag"));
    if (noRoom) summary.push(of(noRoom, "is in no room", "are in no room"));
    if (noSheet) summary.push(of(noSheet, "is on no plan or detail sheet", "are on no plan or detail sheet"));
  }
  if (problems.length) summary.push(`${problems.length} element${problems.length === 1 ? " is" : "s are"} on no level and left out; see problems.`);
  if (notPlaced.length) summary.push(`${notPlaced.length} part${notPlaced.length === 1 ? " isn't" : "s aren't"} placed yet and get${notPlaced.length === 1 ? "s" : ""} no rows.`);
  problems.sort((a, b) => a.elementId.localeCompare(b.elementId));
  return { name: template.name.trim(), items, elements: covered, rows, summary, problems, notPlaced: notPlaced.sort() };
}
