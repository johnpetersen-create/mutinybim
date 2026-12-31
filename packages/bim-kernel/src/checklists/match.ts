// SPDX-License-Identifier: Apache-2.0
import { constructionStages } from "../construction/members";
import { gridAnchorOf, gridCrossings, nearestGridCrossing } from "../datums/grid-location";
import { fieldProviderRegistry } from "../fields/providers";
import { familyOf, levelOf, liveStageIdOf, markOf } from "../fields/providers/spatial";
import type { ConstructionStageElement } from "../qto/types";
import { buildClassIndex } from "../registry/recognition";
import type { Registry } from "../registry/types";
import { elementsOfKind } from "../store";
import type { BimElement, Level } from "../types";

/**
 * Sheet-independent checklist template validation and element matching (#2286).
 * Kept free of `drawing/` imports so both `checklist` (which locates elements
 * on sheets) and `checklistRollup` / `kernel.checklist_rollup` (live
 * calculation sheet blocks) share one matcher without an import cycle.
 */

type Elements = Readonly<Record<string, BimElement>>;

/** What a checklist looks at. Classes are required; the rest: omitted means no limit, an empty list takes nothing. */
export interface ChecklistFilter {
  /** One or more registered class IDs. Each includes all its subclasses. */
  readonly classes: readonly string[];
  /** Family names, case-insensitive (parts and runs have one). */
  readonly families?: readonly string[];
  /** Levels by name (case-insensitive) or id. An element on no level is reported, never quietly dropped. */
  readonly levels?: readonly string[];
  /** Construction stages by name (case-insensitive) or id. An element in no stage is in none of them. */
  readonly stages?: readonly string[];
  /**
   * Grid locations, each a crossing of two grid lines named "1/A" (either
   * order, case-insensitive). An element is taken when the crossing nearest
   * it is one of these; one past the ends of the grid lines is at none of
   * them. One with no plan point to place it by is reported.
   */
  readonly grids?: readonly string[];
}

/** A checklist template: its name, what it looks at, and the checks in plain words. */
export interface ChecklistTemplate {
  readonly name: string;
  readonly filter: ChecklistFilter;
  /** The checks, in order. At least one, all different. */
  readonly items: readonly string[];
}

export interface ChecklistProblem {
  readonly elementId: string;
  readonly message: string;
}

export const CHECKLIST_NAME_MAX = 120;
export const CHECKLIST_ITEMS_MAX = 10;
export const CHECKLIST_ITEM_MAX = 60;
/** At most this many classes, families or levels in a filter (a schedule filter's own limit). */
export const CHECKLIST_FILTER_LIST_MAX = 100;
export const CHECKLIST_TEMPLATE_KEYS = Object.freeze(["name", "filter", "items"] as const satisfies readonly (keyof ChecklistTemplate)[]);
export const CHECKLIST_FILTER_KEYS = Object.freeze(["classes", "families", "levels", "stages", "grids"] as const satisfies readonly (keyof ChecklistFilter)[]);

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

/**
 * The construction stages the filter names, by id or name (case-insensitive),
 * in the filter's order. Returns the reason when one names no stage or a name
 * is shared by two stages.
 */
export function checklistStages(elements: Elements, names: readonly string[]): readonly ConstructionStageElement[] | string {
  const stages = constructionStages(elements);
  const out: ConstructionStageElement[] = [];
  for (const raw of names) {
    const want = raw.trim();
    const byId = stages.filter((st) => st.id === want);
    const found = byId.length ? byId : stages.filter((st) => st.stage.name.trim().toLowerCase() === want.toLowerCase());
    if (found.length > 1) return `two construction stages are named "${want}"; give its id (${found.map((st) => st.id).join(" or ")})`;
    const stage = found[0];
    if (!stage) return `"${want}" isn't a construction stage here; the stages are ${quoted(stages.map((st) => st.stage.name)) || "none"}`;
    if (!out.includes(stage)) out.push(stage);
  }
  return out;
}

/**
 * The grid crossings the filter names, as the model names them ("1/A"), in
 * the filter's order. Each is two grid labels joined by a slash, either order,
 * case-insensitive. Returns the reason when a label isn't a grid line or two
 * lines don't cross where they are drawn.
 */
export function checklistGrids(elements: Elements, names: readonly string[]): readonly string[] | string {
  const crossings = gridCrossings(elements);
  const labels = new Map<string, string>();
  for (const c of crossings) for (const l of c.labels) labels.set(l.toLowerCase(), l);
  const out: string[] = [];
  for (const raw of names) {
    const parts = raw.split("/").map((p) => p.trim());
    if (parts.length !== 2 || parts.some((p) => p === "")) return `"${raw.trim()}" isn't a grid location; name the crossing of two grid lines, like "1/A"`;
    const missing = parts.filter((p) => !labels.has(p.toLowerCase()));
    if (missing.length) {
      const known = [...new Set(labels.values())];
      return `${quoted(missing)} ${missing.length === 1 ? "isn't a grid line that crosses another" : "aren't grid lines that cross others"} here; the grid lines are ${quoted(known) || "none"}`;
    }
    const want = new Set(parts.map((p) => p.toLowerCase()));
    const hit = want.size === 2 ? crossings.find((c) => c.labels.every((l) => want.has(l.toLowerCase()))) : undefined;
    if (!hit) return `grid lines ${parts.map((p) => labels.get(p.toLowerCase())).join(" and ")} don't cross where they are drawn`;
    if (!out.includes(hit.name)) out.push(hit.name);
  }
  return out;
}

/** Reject misspelled template options before reading a model or starting an edit. */
export function checklistKeysProblem(template: object): string | null {
  const unknown = Object.keys(template).filter((k) => !(CHECKLIST_TEMPLATE_KEYS as readonly string[]).includes(k));
  return unknown.length ? `${unknown.join(", ")} isn't part of a checklist; use ${CHECKLIST_TEMPLATE_KEYS.join(", ")}` : null;
}

/** Check a template's shape without reading a model (keys, name, items and filter lists). Returns the reason it is refused, or null. */
export function checklistTemplateShapeProblem(template: unknown): string | null {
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
  const shape = wordsProblem("classes", filter.classes, true) ?? wordsProblem("families", filter.families, false) ?? wordsProblem("levels", filter.levels, false)
    ?? wordsProblem("stages", filter.stages, false) ?? wordsProblem("grids", filter.grids, false);
  if (shape) return shape;
  const classes = filter.classes as string[];
  if (classes.length === 0) return "give at least one class in filter.classes: a checklist must say what it looks at";
  return null;
}

/** Check a template against the model's classes and levels. Returns the reason it is refused, or null. */
export function checklistTemplateProblem(template: unknown, elements: Elements, registry: Pick<Registry, "getClass" | "listClasses"> = fieldProviderRegistry()): string | null {
  const shape = checklistTemplateShapeProblem(template);
  if (shape) return shape;
  const filter = (template as ChecklistTemplate).filter;
  const classes = filter.classes as string[];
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
  if (filter.stages !== undefined) {
    const stages = checklistStages(elements, filter.stages as string[]);
    if (typeof stages === "string") return stages;
  }
  if (filter.grids !== undefined) {
    const grids = checklistGrids(elements, filter.grids as string[]);
    if (typeof grids === "string") return grids;
  }
  return null;
}

export interface MatchedChecklistElement {
  readonly element: BimElement;
  readonly elementId: string;
  readonly tag: string | null;
  readonly classId: string;
  readonly level: { readonly id: string; readonly name: string } | null;
  readonly stage: { readonly id: string; readonly name: string } | null;
  readonly grid: string | null;
}

export interface ChecklistMatchResult {
  readonly name: string;
  readonly items: readonly string[];
  readonly matched: readonly MatchedChecklistElement[];
  readonly problems: readonly ChecklistProblem[];
  readonly notPlaced: readonly string[];
  readonly left: { readonly level: number; readonly grid: number };
}

/**
 * Validate `template` and return every placed element that matches its filter,
 * with its resolved class, level, construction stage, and grid crossing.
 * Shared by `checklist` and `checklistRollup` so both agree on every element.
 */
export function matchChecklistElements(
  elements: Elements,
  template: ChecklistTemplate,
  registry: Registry = fieldProviderRegistry(),
): ChecklistMatchResult {
  const refused = checklistTemplateProblem(template, elements, registry);
  if (refused) throw new Error(refused);
  const filter = template.filter;
  const classes = filter.classes.map((c) => c.trim());
  const families = filter.families ? new Set(filter.families.map((f) => f.trim().toLowerCase())) : null;
  const levels = filter.levels ? new Set((checklistLevels(elements, filter.levels) as readonly Level[]).map((l) => l.id)) : null;
  const stages = filter.stages ? new Set((checklistStages(elements, filter.stages) as readonly ConstructionStageElement[]).map((st) => st.id)) : null;
  const grids = filter.grids ? new Set(checklistGrids(elements, filter.grids) as readonly string[]) : null;
  const stageName = new Map(constructionStages(elements).map((st) => [st.id, st.stage.name] as const));
  const left = { level: 0, grid: 0 };
  const index = buildClassIndex(registry, { elements });
  const under = new Map<string, string>();
  for (const c of classes) {
    for (const el of index.elementsOf(c, { includeSubclasses: true })) if (!under.has(el.id)) under.set(el.id, c);
  }
  const matched: MatchedChecklistElement[] = [];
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
        left.level++;
        continue;
      }
      if (!levels.has(level.id)) continue;
    }
    const stageId = liveStageIdOf(elements, el);
    if (stages && (stageId === null || !stages.has(stageId))) continue;
    const at = gridAnchorOf(elements, el);
    const grid = at ? nearestGridCrossing(elements, at)?.name ?? null : null;
    if (grids) {
      if (!at) {
        problems.push({ elementId: id, message: `${tag ?? id}: it has no plan point, so the grid filter can't take or leave it` });
        left.grid++;
        continue;
      }
      if (grid === null || !grids.has(grid)) continue;
    }
    const own = index.classesOf(el.id);
    const classId = own.find((c) => classes.includes(c)) ?? own[0] ?? filterClass;
    matched.push({
      element: el,
      elementId: id,
      tag,
      classId,
      level: level ? { id: level.id, name: level.name } : null,
      stage: stageId === null ? null : { id: stageId, name: stageName.get(stageId) ?? stageId },
      grid,
    });
  }
  problems.sort((a, b) => a.elementId.localeCompare(b.elementId));
  return {
    name: template.name.trim(),
    items: template.items.map((i) => i.trim()),
    matched,
    problems,
    notPlaced: notPlaced.sort(),
    left,
  };
}
