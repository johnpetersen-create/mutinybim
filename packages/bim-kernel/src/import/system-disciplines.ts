// SPDX-License-Identifier: Apache-2.0
/** Whose work a system is, from its kind in the model or from what a linked file calls it. */
import { importedClassDisciplines, isRegisteredDiscipline } from "../disciplines/registry";
import { IFC_SYSTEM } from "../disciplines/types";
import { activeServiceRegistry, serviceById } from "../services/registry";

/** The system kind of a run no known system carries. It says nothing of whose the run is. */
const UNKNOWN_SYSTEM = "other";

/**
 * The disciplines a system kind belongs to; none for an unknown one. Its
 * service's, and the discipline of the same name where there is one: a fire
 * alarm is wired by one trade and is another's work.
 */
export function systemKindDisciplines(kind: string): readonly string[] {
  const discipline = kind === UNKNOWN_SYSTEM ? undefined : serviceById(kind)?.discipline;
  if (!discipline) return [];
  return isRegisteredDiscipline(kind) && kind !== discipline ? [discipline, kind] : [discipline];
}

const wordsOf = (text: string): readonly string[] => text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

/**
 * The disciplines of a system as a file states it: an `IfcDistributionSystem`
 * predefined type (`CHILLEDWATER`), else words that hold a service's whole
 * label ("Unit B Domestic Cold Water"). Nothing for words no service has, so
 * the object goes on showing under every discipline its class allows.
 */
export function statedSystemDisciplines(stated: string): readonly string[] {
  const listed = importedClassDisciplines(IFC_SYSTEM, stated);
  if (listed.length > 0) return listed;
  const words = new Set(wordsOf(stated));
  return [...new Set(activeServiceRegistry().rows.filter((row) => row.asSystem && wordsOf(row.label).every((word) => words.has(word))).flatMap((row) => systemKindDisciplines(row.id)))];
}
