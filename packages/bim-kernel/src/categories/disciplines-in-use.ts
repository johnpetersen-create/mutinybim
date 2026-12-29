import { listDisciplines } from "../disciplines/registry";
import { IFC_IMPORT_KIND } from "../import/import-record";
import type { BimElement, ModelState } from "../types";
import { elementClass } from "./element";
import { activeCategoryRegistry, type CategoryRegistry } from "./registry";

/**
 * Which disciplines a model draws, read from each element's class: the
 * registry gives every class a discipline (`ObjectClass.discipline`), and a
 * firm or add-on class names its own. Nothing here knows a trade by name, so
 * an add-on's classes count for its discipline the moment it registers them.
 *
 * An element with no class (a type record, a viewport, an organisation row, a
 * run profile no class recognizes) is counted under `unclassified` by kind, not
 * dropped. A zero count in one discipline cannot rule out elements the
 * registry could not place.
 */

type Elements = ModelState["elements"];

/** One discipline the model draws, with how many of its elements have a class of that discipline. */
export interface DisciplineInUse {
  readonly discipline: string;
  readonly elements: number;
}

/** Elements with no class, by kind, most first. */
export interface UnclassifiedElements {
  readonly elements: number;
  readonly kinds: readonly { readonly kind: string; readonly elements: number }[];
}

export interface DisciplinesInUse {
  /** In registry order (built-in rows, then add-ons, then the firm's); a discipline the registry doesn't list comes last, by id. Only disciplines with at least one element. */
  readonly disciplines: readonly DisciplineInUse[];
  readonly unclassified: UnclassifiedElements;
}

function removed(el: BimElement): boolean {
  return "deleted" in el && el.deleted === true;
}

/** The discipline of an element's class; null when no class recognizes it (or its class names none). */
export function elementDiscipline(elements: Elements, el: BimElement, categories: CategoryRegistry = activeCategoryRegistry()): string | null {
  const cls = elementClass(elements, el, categories);
  if (cls === null) return null;
  return categories.classes.getClass(cls)?.discipline ?? null;
}

/** Every discipline with at least one element in `elements`, counted once per element; removed records (`deleted`) and the records of IFC imports are left out. */
export function disciplinesInUse(elements: Elements, categories: CategoryRegistry = activeCategoryRegistry()): DisciplinesInUse {
  const counts = new Map<string, number>();
  const unclassified = new Map<string, number>();
  let none = 0;
  for (const el of Object.values(elements)) {
    if (removed(el) || String(el.kind) === IFC_IMPORT_KIND) continue; // The record is a note about an import.
    const discipline = elementDiscipline(elements, el, categories);
    if (discipline === null) {
      none += 1;
      unclassified.set(el.kind, (unclassified.get(el.kind) ?? 0) + 1);
    } else {
      counts.set(discipline, (counts.get(discipline) ?? 0) + 1);
    }
  }
  const order = new Map(listDisciplines().map((row, i) => [row.id, i] as const));
  const rank = (id: string) => order.get(id) ?? Number.MAX_SAFE_INTEGER;
  const disciplines = [...counts]
    .map(([discipline, n]) => ({ discipline, elements: n }))
    .sort((a, b) => rank(a.discipline) - rank(b.discipline) || (a.discipline < b.discipline ? -1 : a.discipline > b.discipline ? 1 : 0));
  const kinds = [...unclassified]
    .map(([kind, n]) => ({ kind, elements: n }))
    .sort((a, b) => b.elements - a.elements || (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0));
  return { disciplines, unclassified: { elements: none, kinds } };
}
