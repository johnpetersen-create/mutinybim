// SPDX-License-Identifier: Apache-2.0
/**
 * Whose work an element is when a view is drawn.
 *
 * An element's stored discipline answers that, with one exception: an import
 * files an object it can't place as "general", which no discipline's view
 * counts as its own, so the object printed grey everywhere. Its type still
 * holds the IFC class it came with, and the registry says which disciplines
 * draw that class. The type decides, not an import record: a copy on another
 * level has no record and is the same object. The stored discipline never
 * changes: approvals, merges, clash checks, queries and exports go on reading
 * it.
 */
import { disciplineCovers, importedClassDisciplines } from "../disciplines/registry";
import { partitionOf } from "../partition";
import type { BimElement, ModelState } from "../types";

const UNPLACED = "general";
const statesNothing = (value: string | null | undefined): boolean => !value || value === "NOTDEFINED" || value === "USERDEFINED";

/** Whether an element takes its disciplines from the IFC class its type names, if any: a part filed under none. */
function takesFromClass(el: BimElement): el is Extract<BimElement, { kind: "part" }> {
  return el.kind === "part" && partitionOf(el).discipline === UNPLACED;
}

/**
 * The disciplines a part stored under none belongs to by the IFC class its
 * type names (`"all"`: every one). Null for everything else: stored under a
 * discipline, its type not here or not from IFC, or of a class no discipline
 * names. Those keep their stored discipline.
 */
export function importedDisciplinesOf(elements: ModelState["elements"], el: BimElement): readonly string[] | null {
  if (!takesFromClass(el)) return null;
  const type = elements[el.typeId];
  if (type?.kind !== "part_type" || type.definition.source.kind !== "ifc") return null;
  const { entity, predefinedType, exportClass } = type.definition.source;
  const subtype = [predefinedType, exportClass?.occurrence, exportClass?.type].find((value) => !statesNothing(value)) ?? null;
  const found = importedClassDisciplines(entity, subtype);
  return found.length > 0 ? found : null;
}

/** Whether the disciplines of a part stored under none can't be read because its type isn't among `elements` (a partial read). */
export function importedTypeMissing(elements: ModelState["elements"], el: BimElement): boolean {
  return takesFromClass(el) && elements[el.typeId] === undefined;
}

/** Every discipline whose views draw an element as their own work: the stored one, then those its IFC class adds. */
export function drawnDisciplinesOf(elements: ModelState["elements"], el: BimElement): readonly string[] {
  const stored = partitionOf(el).discipline;
  const imported = importedDisciplinesOf(elements, el);
  return imported ? [stored, ...imported] : [stored];
}

/** Whether a view of `discipline` draws an element as its own work, in ink. The one test every view, sheet list and legend reads. */
export function disciplineDraws(discipline: string, elements: ModelState["elements"], el: BimElement): boolean {
  if (disciplineCovers(discipline, partitionOf(el).discipline)) return true;
  return importedDisciplinesOf(elements, el)?.some((own) => own === "all" || disciplineCovers(discipline, own)) ?? false;
}
