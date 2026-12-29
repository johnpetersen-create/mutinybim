// SPDX-License-Identifier: Apache-2.0
/** Whose work a system is, from its kind in the model or from what a linked file calls it. */
import { disciplineCovers, importedClassDisciplines, isRegisteredDiscipline } from "../disciplines/registry";
import { IFC_SYSTEM } from "../disciplines/types";
import { activeServiceRegistry, serviceById } from "../services/registry";
import type { LinkedSystem } from "../surfaces/surfaces-at";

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

/** The disciplines of the services whose whole label a system's words hold ("Unit B Domestic Cold Water"), or whose IFC object type it has. */
function namedIn({ name = "", objectType = "" }: LinkedSystem): readonly string[] {
  const words = new Set(wordsOf(`${name} ${objectType}`)), kind = objectType.trim().toLowerCase();
  const rows = activeServiceRegistry().rows.filter((row) => row.asSystem && ((kind !== "" && row.ifc.objectType?.toLowerCase() === kind) || wordsOf(row.label).every((word) => words.has(word))));
  return [...new Set(rows.flatMap((row) => systemKindDisciplines(row.id)))];
}

/**
 * The disciplines of one system of a file: by its words, and by its
 * `IfcDistributionSystem` predefined type. Where both say, what they agree on;
 * where they don't agree, both. None for a system no service here fits. The
 * services are the active add-ons', so call it in the model's own scope.
 */
export function statedSystemDisciplines(system: LinkedSystem): readonly string[] {
  const named = namedIn(system), typed = system.predefinedType ? importedClassDisciplines(IFC_SYSTEM, system.predefinedType) : [];
  if (named.length === 0 || typed.length === 0) return [...named, ...typed];
  const agreed = named.filter((own) => typed.some((id) => disciplineCovers(id, own)));
  return agreed.length > 0 ? agreed : [...new Set([...named, ...typed])];
}

/**
 * The disciplines of every system an object is in. None when any of them isn't
 * known: the object may be that one's, so it stays with every discipline its
 * class allows and is never left out.
 */
export function statedSystemsDisciplines(systems: readonly LinkedSystem[]): readonly string[] {
  const each = systems.map(statedSystemDisciplines);
  return each.some((found) => found.length === 0) ? [] : [...new Set(each.flat())];
}
