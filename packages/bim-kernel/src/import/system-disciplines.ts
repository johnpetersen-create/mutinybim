// SPDX-License-Identifier: Apache-2.0
/** Whose work a system is, from its kind in the model or from what a linked file calls it. */
import { disciplineCovers, importedClassDisciplines, isRegisteredDiscipline } from "../disciplines/registry";
import { IFC_SYSTEM } from "../disciplines/types";
import { activeServiceRegistry, serviceById } from "../services/registry";
import { BUILTIN_CONNECTOR_IDS } from "../services/builtin";
import type { LinkedSurfaceElement, LinkedSystem } from "../surfaces/surfaces-at";
import { systemRowOf } from "./rules";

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

/** The connector an object's class says it has (`IfcPipeSegment`); null where the class doesn't say. */
function connectorOf(...classes: readonly (string | undefined)[]): string | null {
  return BUILTIN_CONNECTOR_IDS.find((id) => classes.some((name) => name?.toLowerCase().startsWith(`ifc${id}`))) ?? null;
}

/**
 * The disciplines of one system of a file: by its words, and by its
 * `IfcDistributionSystem` predefined type. Where both say, what they agree on;
 * where they don't agree, both. For a run whose `connector` is known, the kind
 * an import would give it too (`systemRowOf`), so a linked run is never left
 * out where the same one imported shows. With no connector that match isn't
 * asked: it looks for a label anywhere in the words, so a longer word that
 * holds a short label would pass for it. None for a system no service here fits. The services are the active
 * add-ons', so call it in the model's own scope.
 */
export function statedSystemDisciplines(system: LinkedSystem, connector: string | null = null): readonly string[] {
  const named = namedIn(system), typed = system.predefinedType ? importedClassDisciplines(IFC_SYSTEM, system.predefinedType) : [];
  const agreed = named.filter((own) => typed.some((id) => disciplineCovers(id, own)));
  const imported = connector === null ? null : systemRowOf({ sourceId: "", entity: "", name: system.name ?? null, objectType: system.objectType ?? null, predefinedType: system.predefinedType ?? null, memberIds: [] }, connector);
  return [...new Set([...(agreed.length > 0 ? agreed : [...named, ...typed]), ...(imported ? systemKindDisciplines(imported.id) : [])])];
}

/**
 * The systems that settle whose a linked object is, and whose that makes it:
 * the file's own system objects, else what Revit's properties name. Null when
 * any one of them isn't known: the object may be that one's, so it stays with
 * every discipline its class allows and is never left out.
 */
export function settledSystemsOf(el: Pick<LinkedSurfaceElement, "ifcClass" | "typeClass" | "systems" | "revitSystems">): { readonly systems: readonly LinkedSystem[]; readonly disciplines: readonly string[] } | null {
  const connector = connectorOf(el.typeClass, el.ifcClass);
  for (const systems of [el.systems ?? [], el.revitSystems ?? []]) {
    const each = systems.map((system) => statedSystemDisciplines(system, connector));
    if (each.length > 0 && each.every((found) => found.length > 0)) return { systems, disciplines: [...new Set(each.flat())] };
  }
  return null;
}
