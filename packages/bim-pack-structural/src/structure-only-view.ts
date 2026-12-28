// SPDX-License-Identifier: Apache-2.0
/**
 * Visibility/Graphics that leaves only the structure in a view. Set by category,
 * not by element, so it holds as the model changes: a column added later shows
 * and a duct added later does not.
 *
 * Follow the drawing categories: structural decks draw under structure,
 * even though the object classes inherit from the architectural slab.
 */
import { activeCategoryRegistry, disciplineCovers, drawnCategories, type CategoryRegistry } from "@permitzip/bim-kernel";

export function structureOnlyCategoryOverrides(categories: CategoryRegistry = activeCategoryRegistry()): Readonly<Record<string, { readonly visible: boolean }>> {
  const structural = (id: string): boolean => {
    const discipline = categories.get(id)?.discipline;
    return discipline !== undefined && disciplineCovers("structure", discipline);
  };
  const drawn = drawnCategories(categories);
  const overrides: Record<string, { visible: boolean }> = {};
  for (const { id } of drawn) if (!structural(id)) overrides[id] = { visible: false };
  // A structural class under a hidden parent (struct.wall under walls) needs its own answer.
  for (const { id } of drawn) if (structural(id) && categories.lineage(id).some((parent) => parent in overrides)) overrides[id] = { visible: true };
  return overrides;
}
