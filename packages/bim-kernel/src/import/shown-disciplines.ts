// SPDX-License-Identifier: Apache-2.0
/**
 * Whose work an element of the model is when a view shows some disciplines
 * only. An element may be several disciplines' (a floor is the architect's and
 * the engineer's), and one nothing is known of is everyone's, so that choosing
 * a discipline never drops an object nobody could place.
 *
 * Not the fading test: `disciplineDraws` says whose ink an element is in, and
 * keeps its stored discipline where its class says nothing.
 */
import { activeCategoryRegistry } from "../categories/registry";
import { elementClass } from "../categories/element-class";
import { ifcObjectDisciplines } from "../disciplines/ifc-object";
import { disciplineCovers, disciplineWriteFeature, importedClassDisciplines } from "../disciplines/registry";
import { partitionOf } from "../partition";
import type { LinkedSurfaceElement, LinkedSystem } from "../surfaces/surfaces-at";
import type { BimElement, ModelState } from "../types";
import { ifcClassOf, importedDisciplinesOf } from "./imported-disciplines";
import { importSourceOf } from "./source-of";
import { systemKindDisciplines, systemsOfLinked } from "./system-disciplines";

const EVERY: readonly string[] = Object.freeze(["all"]);
/** What a thing is stored under when nobody filed it. */
export const UNPLACED = "general";

/** The disciplines of the system a run or fitting is in; none when it has no system, or one of no known kind. */
function systemsOf(elements: ModelState["elements"], el: BimElement): readonly string[] {
  if (el.kind !== "run_segment" && el.kind !== "run_fitting") return [];
  const system = elements[el.systemId];
  return system?.kind === "mep_system" ? systemKindDisciplines(system.systemKind) : [];
}

/** The IFC class and subtype a class of ours stands for; null where the name says nothing of the object, or is only what it exports under. */
function nativeIfc(elements: ModelState["elements"], el: BimElement): { readonly entity: string; readonly subtype: string | null } | null {
  const categories = activeCategoryRegistry();
  const id = elementClass(elements, el, categories);
  // A fitting is what its runs are: its own class says only that something flows through it.
  const cls = el.kind === "run_fitting"
    ? categories.classes.listClasses().find(({ recognize }) => recognize?.elementKinds?.includes("run_segment") && recognize.where?.some((w) => w.path === "domain" && w.op === "equals" && w.value === el.domain))
    : id === null ? undefined : categories.classes.getClass(id);
  const ifc = cls?.ifc;
  return ifc && !ifc.exportOnly && ifc.entity !== "IfcBuildingElementProxy" ? { entity: ifc.entity, subtype: ifc.predefinedType ?? null } : null;
}

/**
 * Whether an element came from an IFC file, itself or by its type. A file's
 * classes and systems name no part of a discipline (fire protection, never
 * fire alarm), so any part of it might be whose the element is.
 */
export function isFromIfc(elements: ModelState["elements"], el: BimElement): boolean {
  const type = el.kind === "part" ? elements[el.typeId] : undefined;
  return (type?.kind === "part_type" && ifcClassOf(type) !== null) || importSourceOf(el) !== null;
}

/**
 * The disciplines an element belongs to, `["all"]` for every one:
 *
 * 1. a run or fitting in a known system: that system's;
 * 2. an imported object: what its IFC class and subtype say, any a class
 *    given to it here adds, and a discipline of the firm's or an add-on's that
 *    somebody filed it under, or any at all where the class says nothing;
 * 3. one drawn here: its stored discipline, and any its class adds;
 * 4. one stored under no discipline: every one.
 *
 * For the host's model. A guest's copy says less of what a file called a thing,
 * so asked there it may name fewer.
 */
export function shownDisciplinesOf(elements: ModelState["elements"], el: BimElement): readonly string[] {
  const systems = systemsOf(elements, el);
  if (systems.length > 0) return systems;
  const stored = partitionOf(el).discipline;
  const type = el.kind === "part" ? elements[el.typeId] : undefined;
  const named = type?.kind === "part_type" ? ifcClassOf(type) : null;
  if (named || importSourceOf(el)) {
    const own = named ?? nativeIfc(elements, el);
    const stated = "provenance" in el ? el.provenance?.ifcSubtype : undefined;
    const subtype = own?.subtype ?? (stated && own && stated.entity.toUpperCase() === own.entity.toUpperCase() ? stated.predefinedType : null);
    const placed = own !== null && importedClassDisciplines(own.entity, subtype).length > 0;
    const listed = placed ? ifcObjectDisciplines({ entity: own.entity, subtype }) : stored === UNPLACED ? EVERY : [stored];
    const given = "classId" in el && typeof el.classId === "string" ? nativeIfc(elements, el) : null;
    // A class a person gave it since adds whose that is, and takes nothing away.
    const adds = given && given.entity !== own?.entity ? importedClassDisciplines(given.entity, given.subtype) : [];
    if (listed.includes("all")) {
      // An import files what it can't place under none, so a discipline on it is somebody's choice, as a class given to it is.
      const chosen = [...new Set([...adds, ...(stored === UNPLACED ? [] : [stored])])];
      return chosen.length > 0 ? chosen : EVERY;
    }
    const all = [...new Set([...listed, ...adds])];
    // An import files under the disciplines every model has. Any other was somebody's choice, so it counts too.
    if (disciplineWriteFeature(stored) !== "disciplines:registry") return all;
    return [...all.filter((id) => !disciplineCovers(id, stored)), stored]; // A part of a discipline says more than the whole it is part of.
  }
  if (stored === UNPLACED) return importedDisciplinesOf(elements, el) ?? EVERY; // A guest's copy brings the answer.
  const own = el.kind === "riser_segment" ? null : nativeIfc(elements, el); // A riser's class says only that something flows in it.
  const adds = own ? importedClassDisciplines(own.entity, own.subtype) : [];
  return [...new Set([stored, ...adds])];
}

/**
 * The disciplines a linked object belongs to, `["all"]` for every one. An
 * index made before the reader told a type's class, a subtype or a system
 * answers from the object's class alone.
 */
export function linkedObjectDisciplines(el: LinkedFacts): readonly string[] {
  return linkedDisciplinesAndSystems(el).disciplines;
}

type LinkedFacts = Pick<LinkedSurfaceElement, "ifcClass" | "typeClass" | "predefinedType" | "systems" | "revitSystems">;

/** Resolve the file's system names once for both the discipline filter and its supporting facts. */
export function linkedDisciplinesAndSystems(el: LinkedFacts): { readonly disciplines: readonly string[]; readonly systems: readonly LinkedSystem[] | null } {
  const { disciplines, systems, onlyWired } = systemsOfLinked(el);
  return {
    systems,
    disciplines: ifcObjectDisciplines({ entity: el.ifcClass, typeEntity: el.typeClass ?? null, subtype: el.predefinedType ?? null, systems: disciplines, systemsKnown: systems !== null, onlyWired }),
  };
}
