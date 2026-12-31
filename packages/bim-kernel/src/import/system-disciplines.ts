// SPDX-License-Identifier: Apache-2.0
/** Whose work a system is, from its kind in the model or from what a linked file calls it. */
import { disciplinesLookingFor, importedClassDisciplines, isRegisteredDiscipline, wiringDisciplines } from "../disciplines/registry";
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

const wordsOf = (text: string): readonly string[] => text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
/** A number or a single letter tells systems of one kind apart. It says nothing of the kind. */
const MARK = /^(?:\d+|[a-z])$/;
/** Words that say where a system is or which one, never what it carries. Any other word might, so keep this short. */
const PLACE = new Set(["building", "unit", "level", "floor", "zone", "area", "system", "main", "north", "south", "east", "west"]);
/** What a file writes where it says nothing of a system's kind. */
const SAYS_NOTHING = new Set(["", "other", "undefined", "notdefined", "userdefined"]);
/** What wires carry. */
const WIRED = new Set<string>(["electric", "data", "signal"]);

interface Label { readonly text: string; readonly label: readonly string[]; readonly exact: string | undefined; readonly disciplines: readonly string[]; readonly wired: boolean }

/** The services in force that say whose a system is, by the words of their labels. */
const labels = (): readonly Label[] => activePackSet().memo("kernel.service#system-labels", () => activeServiceRegistry().rows.flatMap((row) => {
  const own = row.asSystem ? systemKindDisciplines(row.id) : [], disciplines = own.length > 0 ? [...own, ...disciplinesLookingFor(row.id)] : [];
  return disciplines.length > 0 ? [{ text: row.label.toLowerCase(), label: wordsOf(row.label), exact: row.ifc.objectType?.toLowerCase(), disciplines, wired: WIRED.has(row.medium) }] : [];
}));

/** What one text, or one IFC type, says of whose a system is. */
interface Said {
  /** The disciplines of every service that fits. */
  readonly disciplines: readonly string[];
  /** Whether it settles whose the system is. */
  readonly settled: boolean;
  /** Whether all that fits is wiring. */
  readonly wired: boolean;
}

/** Between two names in one text ("Site Water / Fire Main"). */
const BETWEEN = /[/\\;|&+]/;

/** Which way a system flows. A part that says no more goes with the names beside it ("Chilled Water Supply/Return"). */
const DIRECTION = new Set(["supply", "return"]);

/** The names in one text, by their words. */
function namesIn(text: string): readonly (readonly string[])[] {
  const parts = text.split(BETWEEN).map(wordsOf), says = parts.map((part) => part.filter((word) => !MARK.test(word) && !PLACE.has(word)));
  const ways = says.filter((part) => part.every((word) => DIRECTION.has(word))).flat();
  return parts.map((part) => [...part, ...ways]);
}

/**
 * Every service whose whole label is in the text counts. They settle it when no word is left that might say something else.
 * A label put together from both sides of a separator counts too, but may be a chance, so it explains no word.
 */
function saidBy(text: string): Said {
  const phrase = text.trim().toLowerCase();
  if (!phrase) return { disciplines: [], settled: false, wired: true };
  const words = wordsOf(phrase), rows = labels(), exact = rows.filter((row) => row.exact === phrase);
  const found = [...exact, ...rows.filter(({ label }) => label.every((word) => words.includes(word)))];
  const names = namesIn(text), whole = found.filter((row) => text.toLowerCase().includes(row.text) || names.some((name) => row.label.every((word) => name.includes(word))));
  const leftOver = words.some((word) => !MARK.test(word) && !PLACE.has(word) && !whole.some(({ label }) => label.includes(word)));
  return { disciplines: [...new Set(found.flatMap((row) => row.disciplines))], settled: exact.length > 0 || (found.length > 0 && !leftOver), wired: found.every((row) => row.wired) };
}

function saidByType(predefinedType: string): Said {
  const disciplines = importedClassDisciplines(IFC_SYSTEM, predefinedType), wirers = wiringDisciplines();
  return { disciplines, settled: disciplines.length > 0, wired: disciplines.some((id) => wirers.includes(id)) };
}

/** Whose one system of a file is. */
export interface StatedSystem {
  readonly disciplines: readonly string[];
  /** False when it may be anyone's besides. */
  readonly known: boolean;
  /** Known, and all that settles it is wiring, which says nothing of what a pipe carries. */
  readonly wired: boolean;
}

/**
 * The disciplines of one system of a file, by its name, its author's word for
 * its kind and its `IfcDistributionSystem` predefined type, all of them always.
 * It is known when one of the three settles it. A kind or type that says
 * something nobody here recognises leaves it unknown whatever the name says.
 *
 * Not the importer's match (`systemFor`), which must settle on one kind to make
 * a system of: it takes the best fit, and most labels count inside a longer
 * word too. A wrong pick here would hide the object, so only
 * whole words count and every fit is kept. The services are the active add-ons', so call it in
 * the model's own scope.
 */
export function statedSystemDisciplines({ name = "", objectType = "", predefinedType = "" }: LinkedSystem): StatedSystem {
  const kinds = [...(SAYS_NOTHING.has(predefinedType.trim().toLowerCase()) ? [] : [saidByType(predefinedType)]), ...(SAYS_NOTHING.has(objectType.trim().toLowerCase()) ? [] : [saidBy(objectType)])];
  const said = [...kinds, saidBy(name)], settling = said.filter((one) => one.settled);
  const known = settling.length > 0 && kinds.every((one) => one.settled);
  return { disciplines: [...new Set(said.flatMap((one) => one.disciplines))], known, wired: known && settling.every((one) => one.wired) };
}

/** What a linked object's systems say of whose it is. */
export interface SystemsOfObject {
  /** The disciplines of every system known here. */
  readonly disciplines: readonly string[];
  /** The systems that say so: the file's own, else what Revit's properties name. Null when it has none, or one that isn't known. */
  readonly systems: readonly LinkedSystem[] | null;
  /** Whether those are all wiring. */
  readonly onlyWired: boolean;
}

/**
 * The file's own system objects come first: where each is known, they are the
 * answer. Otherwise, or when they are only wiring, Revit's properties may
 * settle it. The disciplines of every system either of them names are kept.
 */
export function systemsOfLinked({ systems = [], revitSystems = [] }: Pick<LinkedSurfaceElement, "systems" | "revitSystems">): SystemsOfObject {
  const disciplines = new Set<string>();
  let wiring: readonly LinkedSystem[] | null = null;
  for (const list of [systems, revitSystems]) {
    const each = list.map(statedSystemDisciplines);
    for (const id of each.flatMap((one) => one.disciplines)) disciplines.add(id);
    if (each.length === 0 || !each.every((one) => one.known)) continue;
    if (!each.every((one) => one.wired)) return { disciplines: [...disciplines], systems: list, onlyWired: false };
    wiring ??= list;
  }
  return { disciplines: [...disciplines], systems: wiring, onlyWired: wiring !== null };
}
