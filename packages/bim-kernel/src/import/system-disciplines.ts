// SPDX-License-Identifier: Apache-2.0
/** Whose work a system is, from its kind in the model or from what a linked file calls it. */
import { importedClassDisciplines, isRegisteredDiscipline } from "../disciplines/registry";
import { IFC_SYSTEM } from "../disciplines/types";
import { activePackSet } from "../packs/scope";
import { activeServiceRegistry, serviceById } from "../services/registry";
import type { LinkedSurfaceElement, LinkedSystem } from "../surfaces/surfaces-at";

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
/** A number or a single letter tells systems of one kind apart. It says nothing of the kind. */
const MARK = /^(?:\d+|[a-z])$/;

interface Label { readonly label: readonly string[]; readonly exact: string | undefined; readonly disciplines: readonly string[] }

/** The services in force that say whose a system is, by the words of their labels. */
const labels = (): readonly Label[] => activePackSet().memo("kernel.service#system-labels", () => activeServiceRegistry().rows.flatMap((row) => {
  const disciplines = row.asSystem ? systemKindDisciplines(row.id) : [];
  return disciplines.length > 0 ? [{ label: wordsOf(row.label), exact: row.ifc.objectType?.toLowerCase(), disciplines }] : [];
}));

/** The words of a text that none of these labels has. */
const leftOver = (words: readonly string[], found: readonly Label[]) => words.filter((word) => !MARK.test(word) && !found.some(({ label }) => label.includes(word)));

/** What a system's words say of whose it is. */
interface Said {
  /** The disciplines of every service that fits. */
  readonly disciplines: readonly string[];
  /** True when they settle it, false when they name several systems and one isn't known, null when they don't tell. */
  readonly whole: boolean | null;
}

/**
 * What one text says. Every service whose whole label is in it counts. The text is settled when each of its parts is
 * ("Main A / Main B" names two systems), and a part is when it has a label of several words, whatever else it says, or
 * labels of one word and nothing else: with other words beside it, one word may be about something else.
 */
function saidBy(text: string): Said {
  const rows = labels();
  const fits = (words: readonly string[]) => rows.filter(({ label }) => label.every((word) => words.includes(word)));
  const settled = (words: readonly string[]) => {
    const found = fits(words);
    return found.some(({ label }) => label.length > 1) || (found.length > 0 && leftOver(words, found).length === 0);
  };
  const all = wordsOf(text), named = fits(all), exact = rows.filter((row) => row.exact === text.trim().toLowerCase());
  const parts = text.split(/[/,&+]/).map(wordsOf).filter((words) => words.some((word) => !MARK.test(word)));
  // A label may hold a comma of its own.
  const oneLabel = named.some((row) => leftOver(all, [row]).length === 0);
  return {
    disciplines: [...new Set([...named, ...exact].flatMap((row) => row.disciplines))],
    whole: parts.length === 0 ? null : exact.length > 0 || oneLabel || parts.every(settled) ? true : parts.length > 1 ? false : null,
  };
}

/**
 * The disciplines of one system of a file, by its name, its author's word for
 * its kind and its `IfcDistributionSystem` predefined type, all of them always.
 * `known` when one of the three settles it and none lists a part nobody here
 * knows. A system that isn't known may be anyone's besides those it names.
 *
 * Not the importer's match (`systemFor`), which must settle on one kind to make
 * a system of: it takes the best fit, and a label found inside a longer word
 * counts. A wrong pick here would hide the object, so only whole words count
 * and every fit is kept. The services are the active add-ons', so call it in
 * the model's own scope.
 */
export function statedSystemDisciplines({ name = "", objectType = "", predefinedType }: LinkedSystem): { readonly disciplines: readonly string[]; readonly known: boolean } {
  const typed = predefinedType ? importedClassDisciplines(IFC_SYSTEM, predefinedType) : [], said = [saidBy(name), saidBy(objectType)];
  return {
    disciplines: [...new Set([...typed, ...said.flatMap((one) => one.disciplines)])],
    known: said.every(({ whole }) => whole !== false) && (typed.length > 0 || said.some(({ whole }) => whole === true)),
  };
}

/** What a linked object's systems say of whose it is. */
export interface SystemsOfObject {
  /** The disciplines of every system known here. */
  readonly disciplines: readonly string[];
  /** The systems that settle it: the file's own, else what Revit's properties name. Null when it has none, or one that isn't known. */
  readonly settledBy: readonly LinkedSystem[] | null;
}

/**
 * The file's own system objects come first: where each is known, they are the
 * answer. Otherwise Revit's properties may settle it, and the disciplines of
 * every system either of them names are kept.
 */
export function systemsOfLinked({ systems = [], revitSystems = [] }: Pick<LinkedSurfaceElement, "systems" | "revitSystems">): SystemsOfObject {
  const disciplines = new Set<string>();
  for (const list of [systems, revitSystems]) {
    const each = list.map(statedSystemDisciplines);
    for (const id of each.flatMap((one) => one.disciplines)) disciplines.add(id);
    if (each.length > 0 && each.every((one) => one.known)) return { disciplines: [...disciplines], settledBy: list };
  }
  return { disciplines: [...disciplines], settledBy: null };
}
