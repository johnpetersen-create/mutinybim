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
import { GUEST_SOURCE } from "../play/guest-source";
import { isRecord } from "../stored-record";
import type { BimElement, ModelState, PartTypeElement } from "../types";

const UNPLACED = "general";
const NO_SUBTYPE_WORDS = new Set(["", "NOTDEFINED", "USERDEFINED"]);

/**
 * The IFC class a type names and the subtype it states, or null when it names
 * none. A stored record can be damaged, and one bad type must not stop a
 * drawing: what isn't text where text belongs names nothing.
 */
export function ifcClassOf(type: PartTypeElement): { readonly entity: string; readonly subtype: string | null } | null {
  const definition: unknown = type.definition;
  const source = isRecord(definition) ? definition.source : undefined;
  if (!isRecord(source) || source.kind !== "ifc" || typeof source.entity !== "string") return null;
  const exported = isRecord(source.exportClass) ? source.exportClass : {};
  let subtype: string | null = null;
  for (const value of [source.predefinedType, exported.occurrence, exported.type]) {
    if (value === undefined || value === null) continue;
    if (typeof value !== "string") return null;
    if (subtype === null && !NO_SUBTYPE_WORDS.has(value.toUpperCase())) subtype = value;
  }
  return { entity: source.entity, subtype };
}

/** Whether a type is one a guest's copy holds, which says nothing of where it came from. */
function isGuestType(type: PartTypeElement): boolean {
  const definition: unknown = type.definition;
  const source = isRecord(definition) ? definition.source : undefined;
  return isRecord(source) && source.kind === GUEST_SOURCE.kind && source.libraryVersion === GUEST_SOURCE.libraryVersion;
}

/**
 * The disciplines a part stored under none belongs to by the IFC class its
 * type names (`"all"`: every one). Null for everything else: stored under a
 * discipline, its type not here or not from IFC, or of a class no discipline
 * names. Those keep their stored discipline. In a guest's copy the part itself
 * brings the answer (`drawnFor`), because its type names no class there.
 */
export function importedDisciplinesOf(elements: ModelState["elements"], el: BimElement): readonly string[] | null {
  if (el.kind !== "part" || partitionOf(el).discipline !== UNPLACED) return null;
  const type = elements[el.typeId];
  if (type?.kind !== "part_type") return null;
  return isGuestType(type) ? broughtDisciplines(el.drawnFor) : classDisciplinesOf(elements, el);
}

/** The answer a guest's part brought, or null when it is none. A record can be damaged, and one bad part must not stop a view. */
function broughtDisciplines(stored: unknown): readonly string[] | null {
  return Array.isArray(stored) && stored.length > 0 && stored.every((id) => typeof id === "string") ? stored : null;
}

/** The same from the IFC class alone, never from an answer the record holds: what a guest's copy is made from. */
export function classDisciplinesOf(elements: ModelState["elements"], el: BimElement): readonly string[] | null {
  if (el.kind !== "part" || partitionOf(el).discipline !== UNPLACED) return null;
  const type = elements[el.typeId];
  const named = type?.kind === "part_type" ? ifcClassOf(type) : null;
  const found = named ? importedClassDisciplines(named.entity, named.subtype) : [];
  return found.length > 0 ? found : null;
}

/** Every discipline whose views draw an element as their own work: the stored one, then those its IFC class adds. */
export function drawnDisciplinesOf(elements: ModelState["elements"], el: BimElement): readonly string[] {
  const stored = partitionOf(el).discipline;
  const imported = importedDisciplinesOf(elements, el);
  return imported ? [stored, ...imported] : [stored];
}

/** Whether a view of `discipline` draws an element as its own work, in ink. The one test every view, the sheet lists and the change marks read. Legends list by class (`partMatchesDiscipline`). */
export function disciplineDraws(discipline: string, elements: ModelState["elements"], el: BimElement): boolean {
  if (disciplineCovers(discipline, partitionOf(el).discipline)) return true;
  return importedDisciplinesOf(elements, el)?.some((own) => own === "all" || disciplineCovers(discipline, own)) ?? false;
}
