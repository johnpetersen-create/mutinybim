// SPDX-License-Identifier: Apache-2.0
/**
 * Whose work an object of an IFC file is, from what the file says of it. One
 * rule for every reader of a file: a script's linked objects, and an imported
 * object in the model (`shownDisciplinesOf`).
 *
 * It answers "might this be theirs?", so it errs towards more: an object the
 * file says nothing of, or of a class no discipline here names, is every
 * discipline's. How dark a view draws an imported object asks another question
 * (`disciplineDraws`), where a class nobody names keeps its stored discipline.
 */
import type { PackSet } from "../packs/set";
import { disciplineCovers, importedClassDisciplines, unknownSystemDisciplines, wiringDisciplines } from "./registry";

/** Every discipline, in a list of disciplines (`disciplineListCovers`). */
const EVERY: readonly string[] = Object.freeze(["all"]);
const isEvery = (disciplines: readonly string[]): boolean => disciplines.length === 0 || disciplines.includes("all");

/** The classes that are a piece of a run. */
const IN_LINE = /(?:segment|fitting|valve)$/i;

export interface IfcObjectFacts {
  /** The object's IFC class. */
  readonly entity: string;
  /** Its predefined type, its own or else its type's. */
  readonly subtype?: string | null;
  /** Its type's class (`IfcLampType`). An older file says `IfcFlowTerminal` of the object and only here what it is. */
  readonly typeEntity?: string | null;
  /** The disciplines of every system it is in that is known here. */
  readonly systems?: readonly string[];
  /** Whether those are all its systems. False when one isn't known, and for an object in none. */
  readonly systemsKnown?: boolean;
  /** Whether those systems are all wiring. */
  readonly onlyWired?: boolean;
}

/** A type's class as the class of the objects it types (`IfcFanType` → `IfcFan`, `IfcDoorStyle` → `IfcDoor`). */
const classTyped = (typeEntity: string): string => typeEntity.replace(/(?:type|style)$/i, "");

/**
 * The disciplines an object of an IFC file belongs to; `["all"]` when the file
 * doesn't tell. Its class names some: its own, or its type's where that says
 * more (a light on a plain terminal), with its subtype. Its systems name others.
 *
 * - It belongs to both. A system never takes a discipline away from equipment:
 *   the one its class names may still be who looks after it.
 * - Only a piece of a run that several disciplines draw is its systems' alone,
 *   and only when every one of them is known.
 * - Wiring settles nothing of an object that isn't wiring itself: a valve with
 *   a motor on a power system is still whoever's its pipe is.
 * - With a system that isn't known, or none, it also belongs to those whose own
 *   pieces often come that way (`ImportedClass.unknownSystem`).
 */
export function ifcObjectDisciplines({ entity, subtype = null, typeEntity, systems = [], systemsKnown = false, onlyWired = false }: IfcObjectFacts, set?: PackSet): readonly string[] {
  const read = (name: string) => importedClassDisciplines(name, null, set);
  const typed = typeEntity ? classTyped(typeEntity) : null;
  const byType = typed === null ? [] : read(typed), byClass = read(entity);
  // A type that says as much as the object is believed: its subtypes are the ones that fit (a pump's on a moving device).
  const name = typed !== null && !isEvery(byType) && (isEvery(byClass) || byType.length <= byClass.length) ? typed : entity;
  const own = importedClassDisciplines(name, subtype, set);
  if (isEvery(own)) return EVERY;
  const wirers = onlyWired ? wiringDisciplines(set) : [];
  if (systemsKnown && systems.length > 0 && (!onlyWired || own.every((id) => wirers.includes(id)))) return IN_LINE.test(name) && own.length > 1 ? systems : [...new Set([...own, ...systems])];
  return [...new Set([...own, ...systems, ...unknownSystemDisciplines(name, subtype, set)])];
}

/**
 * Whether an object of an IFC file may be a discipline's, by the disciplines it
 * belongs to. A file seldom says which part of a discipline an object is, so one
 * of the whole may be any part's, and one of a part is the whole's too.
 */
export function mayBeDisciplines(wanted: string, disciplines: readonly string[], set?: PackSet): boolean {
  return disciplines.some((own) => own === "all" || disciplineCovers(wanted, own, set) || disciplineCovers(own, wanted, set));
}
