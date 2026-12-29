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
import { disciplineCovers, importedClassDisciplines } from "./registry";

/** Every discipline, in a list of disciplines (`disciplineListCovers`). */
const EVERY: readonly string[] = Object.freeze(["all"]);
const isEvery = (disciplines: readonly string[]): boolean => disciplines.length === 0 || disciplines.includes("all");

/** The classes that are a piece of a run, and so wholly its system's. */
const IN_LINE = /(?:segment|fitting|valve)$/i;

export interface IfcObjectFacts {
  /** The object's IFC class. */
  readonly entity: string;
  /** Its predefined type, its own or else its type's. */
  readonly subtype?: string | null;
  /** Its type's class (`IfcLampType`). An older file says `IfcFlowTerminal` of the object and only here what it is. */
  readonly typeEntity?: string | null;
  /** The disciplines of the systems it is in. */
  readonly systems?: readonly string[];
}

/** A type's class as the class of the objects it types (`IfcFanType` → `IfcFan`, `IfcDoorStyle` → `IfcDoor`). */
const classTyped = (typeEntity: string): string => typeEntity.replace(/(?:type|style)$/i, "");

/**
 * The disciplines an object of an IFC file belongs to; `["all"]` when the file
 * doesn't tell. In order:
 *
 * 1. Its class, or its type's where that says more (a light on a plain terminal).
 * 2. Its subtype, where it adds a discipline or leaves one.
 * 3. Its systems, where the class is several disciplines': those of them the
 *    systems name. A list of systems keeps every discipline it names. When
 *    they name none of them, a piece of the run itself is the system's (a valve
 *    in a fire main), and equipment is the system's too: being wired says that
 *    a boiler has power, not that it is nobody else's.
 * 4. Else every discipline its class is listed under.
 */
export function ifcObjectDisciplines({ entity, subtype = null, typeEntity, systems = [] }: IfcObjectFacts, set?: PackSet): readonly string[] {
  const read = (name: string, sub: string | null) => importedClassDisciplines(name, sub, set);
  const typed = typeEntity ? classTyped(typeEntity) : null;
  const byType = typed === null ? [] : read(typed, null), byClass = read(entity, null);
  // A type that says as much as the object is believed: its subtypes are the ones that fit (a pump's on a moving device).
  const name = typed !== null && !isEvery(byType) && (isEvery(byClass) || byType.length <= byClass.length) ? typed : entity;
  const listed = read(name, null), own = read(name, subtype);
  if (isEvery(own)) return EVERY;
  if (own.length === 1 || own.some((id) => !listed.includes(id)) || systems.length === 0) return own;
  const named = own.filter((id) => systems.some((system) => disciplineCovers(id, system, set) || disciplineCovers(system, id, set)));
  return named.length > 0 ? named : [...new Set(IN_LINE.test(name) ? systems : [...own, ...systems])];
}
