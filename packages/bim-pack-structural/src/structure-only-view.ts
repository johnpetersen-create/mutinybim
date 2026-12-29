// SPDX-License-Identifier: Apache-2.0
/**
 * Visibility/Graphics that leaves only the structure in a view. Set by category,
 * not by element, so it holds as the model changes: a column added later shows
 * and a duct added later does not.
 *
 * Follow the drawing categories: structural decks draw under structure,
 * even though the object classes inherit from the architectural slab.
 */
import { activeCategoryRegistry, disciplineCovers, drawnCategories, elementDiscipline, partitionOf, type CategoryRegistry, type ModelState } from "@permitzip/bim-kernel";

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

/** Labels of other trades a structural plan leaves off. Member labels, placed tags, grids and dimensions stay. */
const PLAN_HIDDEN_LABELS: ReadonlySet<string> = new Set(["opening_tags", "run_labels", "part_marks", "space_labels", "rooms", "arch.room"]);
/** What a plan needs in ink whatever its discipline. Slabs share one class with architectural floors, so the view's discipline tones each. */
const PLAN_LEFT_ALONE: ReadonlySet<string> = new Set(["arch.slab", "tags", "dimensions", "explicit_tags", "grids"]);

/** How a structural plan draws the other trades behind the structure. `mep` is every other discipline. */
export interface StructurePlanBackground {
  readonly architecture?: "halftone" | "hidden";
  readonly mep?: "halftone" | "hidden";
}

/**
 * Visibility/Graphics for a structural plan drawn for the `structure` discipline:
 * the structure in ink, architecture and MEP in halftone (runs included), and
 * their labels off.
 */
export function structurePlanCategoryOverrides(background: StructurePlanBackground = {}, categories: CategoryRegistry = activeCategoryRegistry()): Readonly<Record<string, { readonly visible?: boolean; readonly halftone?: boolean; readonly planSymbol?: boolean }>> {
  const overrides: Record<string, { visible?: boolean; halftone?: boolean; planSymbol?: boolean }> = {};
  for (const { id, discipline, source, planSymbol } of drawnCategories(categories)) {
    if (PLAN_HIDDEN_LABELS.has(id)) overrides[id] = { visible: false };
    else if (PLAN_LEFT_ALONE.has(id) || source === "drafting") continue;
    else if (discipline !== undefined && disciplineCovers("structure", discipline)) overrides[id] = { halftone: false, visible: true };
    else {
      const trade = discipline === undefined || disciplineCovers("architecture", discipline) ? background.architecture : background.mep;
      // Use physical footprints where possible. Large schematic symbols and
      // their letters would cover the structural marks we need to read.
      overrides[id] = trade === "hidden" ? { visible: false } : { halftone: true, ...(planSymbol ? { planSymbol: false } : {}) };
    }
  }
  // Ordinary floors go with the architecture; structural decks are set on their own above and stay.
  if (background.architecture === "hidden") overrides["arch.slab"] = { visible: false };
  return overrides;
}

/** Ids of the structural elements: structural classes, and slabs authored in the structure discipline. Grids don't count, nor do a connection's bolts, welds and plates. */
export function structuralElementIds(elements: ModelState["elements"]): readonly string[] {
  return Object.values(elements)
    .filter((el) => !("deleted" in el && el.deleted) && el.kind !== "grid" && el.kind !== "part" && el.partition !== undefined)
    .filter((el) => elementDiscipline(elements, el) === "structure" || (el.kind === "slab" && partitionOf(el).discipline === "structure"))
    .map((el) => el.id);
}
