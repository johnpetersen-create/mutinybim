// SPDX-License-Identifier: Apache-2.0
/** Apart from `element.ts`, whose look of an element asks `import/show-only.ts`, which asks this. */
import { directClassesOf } from "../registry/recognition";
import type { ClassId, Registry } from "../registry/types";
import type { BimElement, ModelState } from "../types";
import { activeCategoryRegistry, type CategoryRegistry } from "./registry";

// Recognition already caches by instance, type and system. Keep only the
// preference order here so the ribbon, schedules and graphics classify an
// unchanged placement the same way when a related record changes.
const classRanks = new WeakMap<Registry, ReadonlyMap<ClassId, { depth: number; conditions: number }>>();

/** Most specific class: deepest, then most conditions, then registry order. An assigned class wins at equal depth. */
export function elementClass(elements: ModelState["elements"], el: BimElement, categories: CategoryRegistry = activeCategoryRegistry()): ClassId | null {
  const classes = categories.classes;
  const matches = directClassesOf(classes, elements, el);
  if (matches.length < 2) return matches[0] ?? null;
  let ranks = classRanks.get(classes);
  if (!ranks) {
    ranks = new Map(classes.listClasses().map(c => [c.id, { depth: classes.ancestors(c.id).length, conditions: c.recognize?.where?.length ?? 0 }]));
    classRanks.set(classes, ranks);
  }
  let best: ClassId | null = null;
  let bestDepth = -1;
  let bestConditions = -1;
  for (const id of matches) {
    const rank = ranks.get(id);
    if (!rank) continue;
    const conditions = "classId" in el && el.classId === id ? Number.MAX_SAFE_INTEGER : rank.conditions;
    if (rank.depth < bestDepth || (rank.depth === bestDepth && conditions <= bestConditions)) continue;
    best = id;
    bestDepth = rank.depth;
    bestConditions = conditions;
  }
  return best;
}
