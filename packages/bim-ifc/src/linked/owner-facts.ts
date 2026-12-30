// SPDX-License-Identifier: Apache-2.0
import type { LinkedSystem } from "@permitzip/bim-kernel";
import type { RevitWord } from "./revit-systems";
import { attribute, classOf, CHUNK, idOf, NAME_MAX, predefinedTypeOf, related, textOf, type ItemData, type ItemsDataConfig, type ReadItems, type StatedItem } from "./items";

/**
 * What a linked file says of whose work an object is, besides its class: its
 * type's class, its subtype and the systems it is in. Whose that makes it is
 * the kernel's to say (`linkedObjectDisciplines`); this only reads.
 */
export interface OwnerFacts {
  readonly typeClass?: string;
  readonly predefinedType?: string;
  readonly systems?: readonly LinkedSystem[];
  /** What Revit writes of its system on it and on its type, for the host to read (`revitSystems`). */
  readonly revit?: { readonly own: readonly RevitWord[]; readonly type: readonly RevitWord[] };
}

/** Each object's facts by place in `facts`: thousands of pipes say the same few things, and the index has a size limit. */
export interface OwnerIndex {
  readonly facts: readonly OwnerFacts[];
  readonly of: ReadonlyMap<number, number>;
}

/** Classes that belong to the same disciplines whatever their subtype, so only explicit system assignments need checking. */
export const SETTLED = /^IFC(?:WALL|CURTAINWALL|DOOR|WINDOW|ROOF|STAIR|RAMP|RAILING|SPACE(?!HEATER)|OPENING|BEAM|COLUMN|FOOTING|FURNI|SITE|GEOGRAPHIC)/;
/** Groups that are systems, as the importer has them. */
const SYSTEM = /^IFC(?:SYSTEM|DISTRIBUTIONSYSTEM|DISTRIBUTIONCIRCUIT|BUILDINGSYSTEM)$/;
const REVIT_SET = /^(?:PSet_Revit_)?(?:Type_)?Mechanical$/i, REVIT_WORD = /^System (?:Name|Classification|Type)$/;
const TYPE = /(?:TYPE|STYLE)$/;
/** What a script's copy of the index takes (`linkedSurfaceElementSchema`). */
const MAX_SYSTEMS = 16, MAX_SUBTYPE = 120;
/** A system the file says nothing of. It stands for the ones left out, or for the rest of a name that was cut, so what is kept never passes for all of it. */
const NOT_TOLD: LinkedSystem = {};

/** A list a script's copy takes. `cut` says that something is missing from it already. */
export const boundedSystems = (systems: readonly LinkedSystem[], cut: boolean): readonly LinkedSystem[] =>
  cut || systems.length > MAX_SYSTEMS ? [...systems.slice(0, MAX_SYSTEMS - 1), NOT_TOLD] : systems;
const isLong = (item: ItemData, key: string): boolean => {
  const value: unknown = attribute(item, key)?.value;
  return typeof value === "string" && value.trim().length > NAME_MAX;
};

const NONE = { attributes: false, relations: false } as const;
const LEAF = { attributes: true, relations: false } as const;
/** The attributes named are read of each related record too. */
const OWNER: Partial<ItemsDataConfig> = {
  attributes: ["PredefinedType", "Name", "ObjectType"], attributesDefault: false, relationsDefault: NONE,
  relations: { IsDefinedBy: LEAF, IsTypedBy: LEAF, HasAssignments: LEAF },
};

// A fire door or an electrically operated window still belongs to its
// system as well as its architectural class. Skip type and property walks.
const ASSIGNED: Partial<ItemsDataConfig> = { ...OWNER, relations: { HasAssignments: LEAF } };

const TYPE_SETS: Partial<ItemsDataConfig> = { attributes: ["Name"], attributesDefault: false, relationsDefault: NONE, relations: { HasPropertySets: LEAF } };
const SET_WORDS: Partial<ItemsDataConfig> = { attributes: ["Name", "NominalValue"], attributesDefault: false, relationsDefault: NONE, relations: { HasProperties: LEAF } };

/** A subtype that says something. */
const subtypeOf = (item: ItemData | undefined): string | undefined => {
  const value = predefinedTypeOf(item);
  return value === "USERDEFINED" || (value?.length ?? 0) > MAX_SUBTYPE ? undefined : value;
};

function systemOf(group: ItemData): LinkedSystem {
  const name = textOf(group, "Name"), predefinedType = subtypeOf(group), objectType = textOf(group, "ObjectType");
  return { ...(name ? { name } : {}), ...(predefinedType ? { predefinedType } : {}), ...(objectType ? { objectType } : {}) };
}

/** What the file says of one object, and where the rest of it is: its type and the sets Revit writes. */
interface Found { readonly facts: OwnerFacts; readonly type: number | undefined; readonly sets: readonly number[] }

const revitSets = (rows: readonly ItemData[]): number[] => rows.filter((row) => classOf(row) === "IFCPROPERTYSET" && REVIT_SET.test(textOf(row, "Name") ?? "")).flatMap((row) => idOf(row) ?? []);

function foundOf(item: ItemData | undefined, ifcClass: string): Found {
  const defined = [...related(item, "IsDefinedBy"), ...related(item, "IsTypedBy")], type = defined.find((row) => TYPE.test(classOf(row)));
  const typeClass = type && classOf(type), predefinedType = subtypeOf(item) ?? subtypeOf(type);
  const groups = related(item, "HasAssignments").filter((group) => SYSTEM.test(classOf(group)));
  // Said once each, in one order, so that objects of the same systems share their facts.
  const systems = [...new Map(groups.map((group) => systemOf(group)).map((system) => [JSON.stringify(system), system]))].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, system]) => system);
  const cut = groups.some((group) => isLong(group, "Name") || isLong(group, "ObjectType"));
  return {
    facts: {
      ...(typeClass && typeClass.replace(TYPE, "") !== ifcClass ? { typeClass } : {}),
      ...(predefinedType ? { predefinedType } : {}),
      ...(systems.length > 0 ? { systems: boundedSystems(systems, cut) } : {}),
    },
    type: type && idOf(type), sets: revitSets(defined),
  };
}

/** One read of a file, for whoever has it to answer: at once here, later in a browser, where the file is in a worker. */
interface Ask { readonly ids: number[]; readonly config: Partial<ItemsDataConfig> }
type Reading<T> = Generator<Ask, T, readonly ItemData[]>;

function* each(ids: readonly number[], config: Partial<ItemsDataConfig>, take: (id: number, item: ItemData | undefined) => void): Reading<void> {
  for (let i = 0; i < ids.length; i += CHUNK) {
    const chunk = ids.slice(i, i + CHUNK), rows = yield { ids: chunk, config };
    chunk.forEach((id, at) => take(id, rows[at]));
  }
}

/** Each set's words of a system, a set opened once however many objects share it. */
function* revitWords(sets: Iterable<number>): Reading<ReadonlyMap<number, readonly RevitWord[]>> {
  const words = new Map<number, readonly RevitWord[]>();
  yield* each([...new Set(sets)], SET_WORDS, (id, set) => {
    const name = textOf(set, "Name");
    if (!name) return;
    words.set(id, related(set, "HasProperties").flatMap((property) => {
      const word = textOf(property, "Name"), value: unknown = attribute(property, "NominalValue")?.value;
      return word && REVIT_WORD.test(word) && typeof value === "string" && value.trim() ? [{ set: name, name: word, value: value.trim().slice(0, NAME_MAX), ...(value.trim().length > NAME_MAX ? { cut: true as const } : {}) }] : [];
    }));
  });
  return words;
}

function* owners(items: readonly StatedItem[]): Reading<OwnerIndex> {
  const facts: OwnerFacts[] = [], places = new Map<string, number>(), of = new Map<number, number>();
  const unsettled = items.filter((item) => !SETTLED.test(item.ifcClass)), classes = new Map(unsettled.map((item) => [item.id, item.ifcClass]));
  const found = new Map<number, Found>();
  yield* each(unsettled.map((item) => item.id), OWNER, (id, item) => found.set(id, foundOf(item, classes.get(id) ?? "")));
  yield* each(items.filter((item) => SETTLED.test(item.ifcClass)).map((item) => item.id), ASSIGNED, (id, item) => {
    if (!item || related(item, "HasAssignments").length === 0) return;
    const match = foundOf(item, classOf(item));
    if (match.facts.systems) found.set(id, match);
  });
  // Always Revit's words too: whether the file's own systems say enough is the kernel's to judge.
  const all = [...found.values()];
  const typeSets = new Map<number, readonly number[]>();
  yield* each([...new Set(all.flatMap((row) => row.type ?? []))], TYPE_SETS, (id, type) => typeSets.set(id, revitSets(related(type, "HasPropertySets"))));
  const words = yield* revitWords([...all.flatMap((row) => row.sets), ...[...typeSets.values()].flat()]);
  for (const [id, row] of found) {
    const own = row.sets.flatMap((set) => words.get(set) ?? []);
    const type = row.type === undefined ? [] : (typeSets.get(row.type) ?? []).flatMap((set) => words.get(set) ?? []);
    const said: OwnerFacts = { ...row.facts, ...(own.length + type.length > 0 ? { revit: { own, type } } : {}) }, key = JSON.stringify(said);
    if (key === "{}") continue;
    let place = places.get(key);
    if (place === undefined) {
      place = facts.push(said) - 1;
      places.set(key, place);
    }
    of.set(id, place);
  }
  return { facts, of };
}

export function readOwners(read: ReadItems, items: readonly StatedItem[]): OwnerIndex {
  const reading = owners(items);
  let next = reading.next();
  while (!next.done) next = reading.next(read(next.value.ids, next.value.config));
  return next.value;
}

/** The same from a file that answers later. */
export async function readOwnersLater(read: (...ask: Parameters<ReadItems>) => Promise<readonly ItemData[]>, items: readonly StatedItem[]): Promise<OwnerIndex> {
  const reading = owners(items);
  let next = reading.next();
  while (!next.done) next = reading.next(await read(next.value.ids, next.value.config));
  return next.value;
}
